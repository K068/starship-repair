/**
 * 实时语音（腾讯云 TRTC）。
 *
 * 设计要点：
 *  1. SDK 走动态 import，不进主包 —— trtc-sdk-v5 未压缩 37MB，必须按需加载。
 *  2. 全局单例：一个页面只有一个语音会话，离开房间时统一清理。
 *  3. 进频道后默认静音 —— 三台手机同时外放开麦会互相串音，
 *     且这个游戏本来就靠"点一下开麦说一句"来控制节奏。
 *  4. 只做音频，不碰视频：省流量、省电，也避免摄像头权限弹窗。
 *  5. 任何失败都降级成"没有语音"，绝不影响游戏本体。
 */

export type VoiceState =
  | 'idle'       // 未进频道
  | 'loading'    // 正在加载 SDK / 进频道
  | 'ready'      // 已进频道，当前静音
  | 'speaking'   // 已进频道，麦克风开
  | 'unsupported'// 浏览器不支持（如 iOS 微信 < 14.3）
  | 'error';     // 进频道失败

export interface VoiceStatus {
  state: VoiceState;
  /** state 为 unsupported / error 时的原因，给用户看的短句 */
  reason?: string;
  /** 远端正在说话的用户数 */
  speakingCount: number;
  /** 远端说话者 id 列表（用于 UI 指示） */
  speakingIds: string[];
  /** 远端已进频道人数 */
  remoteCount: number;
}

export interface VoiceCredentials {
  sdkAppId: number;
  userId: string;
  userSig: string;
  voiceRoomId: number;
}

type Listener = (status: VoiceStatus) => void;

/** 音量超过这个值算"在说话"（SDK 音量范围 0-100） */
const SPEAKING_THRESHOLD = 18;
/** 超过这个时间没收到音量事件就认为没人说话（音量事件间隔约 1s） */
const SPEAKING_TIMEOUT_MS = 2500;

let TRTCClass: any = null;
let client: any = null;
let status: VoiceStatus = {
  state: 'idle',
  speakingCount: 0,
  speakingIds: [],
  remoteCount: 0,
};
let listeners = new Set<Listener>();
let remoteUsers = new Set<string>();
let speakingTimers = new Map<string, ReturnType<typeof setTimeout>>();
let volumeHandler: ((ev: any) => void) | null = null;
let errorHandler: ((ev: any) => void) | null = null;
let kickedHandler: (() => void) | null = null;
let enterHandler: ((ev: any) => void) | null = null;
let exitHandler: ((ev: any) => void) | null = null;
let currentCreds: VoiceCredentials | null = null;
/**
 * 进房序号。joinVoice 内部有多个 await（加载 37MB SDK 可能要几秒），
 * 期间如果调用方已经要求退出（回大厅 / 离开房间），等 await 回来后
 * 必须放弃后续动作，否则会留下一个"幽灵进房"——客户端在频道里，
 * 但状态是 idle、按钮也不显示，永久白烧时长。
 * leaveVoice 递增序号即可作废所有进行中的 joinVoice。
 */
let joinSeq = 0;

function emit(): void {
  const snapshot: VoiceStatus = {
    ...status,
    speakingIds: [...status.speakingIds],
  };
  listeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {
      // 单个订阅者出错不能影响其他人
    }
  });
}

function patch(next: Partial<VoiceStatus>): void {
  status = { ...status, ...next };
  emit();
}

export function subscribeVoice(fn: Listener): () => void {
  listeners.add(fn);
  try {
    fn({ ...status, speakingIds: [...status.speakingIds] });
  } catch {
    // ignore
  }
  return () => {
    listeners.delete(fn);
  };
}

export function getVoiceStatus(): VoiceStatus {
  return { ...status, speakingIds: [...status.speakingIds] };
}

function friendlyError(err: any): string {
  const code = err?.code ?? err?.errCode;
  const msg = String(err?.message || err || '');
  if (code === 0x1001 || /not.*support/i.test(msg)) return '当前浏览器不支持语音';
  if (/permission|denied|notallowed/i.test(msg)) return '未获得麦克风权限';
  if (/device.*not.*found|notfound/i.test(msg)) return '未找到麦克风';
  if (/usersig|sig.*invalid|expired/i.test(msg)) return '语音凭证无效，请重进房间';
  if (/network|timeout|connect/i.test(msg)) return '语音网络连接失败';
  return '语音启动失败';
}

/** 加载 SDK（带缓存，已加载过就不再拉） */
async function loadSdk(): Promise<any> {
  if (TRTCClass) return TRTCClass;

  const mod: any = await import('trtc-sdk-v5');

  // trtc-sdk-v5 是 CJS/UMD 打包，Vite 压缩后导出名会变成混淆字段，
  // 实测结构是 mod.t.default（两层嵌套），且工厂方法叫 create 而不是 createClient。
  // 所以不能假设固定路径 —— 逐层展开找「有 create 或 createClient 的那个」。
  const seen = new Set<unknown>();
  const queue: unknown[] = [mod, (globalThis as any)?.TRTC];
  const candidates: unknown[] = [];

  while (queue.length > 0 && candidates.length < 40) {
    const cur = queue.shift();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    if (typeof cur !== 'object' && typeof cur !== 'function') continue;
    candidates.push(cur);
    for (const key of Object.getOwnPropertyNames(cur)) {
      if (key === 'prototype' || key === 'caller' || key === 'arguments') continue;
      let val: unknown;
      try {
        val = (cur as any)[key];
      } catch {
        continue;
      }
      if (val && (typeof val === 'object' || typeof val === 'function') && !seen.has(val)) {
        queue.push(val);
      }
    }
  }

  for (const c of candidates) {
    const obj = c as any;
    if (typeof obj?.create === 'function' || typeof obj?.createClient === 'function') {
      TRTCClass = obj;
      return TRTCClass;
    }
  }

  throw new Error('TRTC SDK 加载异常：找不到 create / createClient');
}

function clearSpeakingTimers(): void {
  speakingTimers.forEach((t) => clearTimeout(t));
  speakingTimers.clear();
}

function markSpeaking(userId: string): void {
  const prev = speakingTimers.get(userId);
  if (prev) clearTimeout(prev);
  speakingTimers.set(
    userId,
    setTimeout(() => {
      speakingTimers.delete(userId);
      const next = status.speakingIds.filter((id) => id !== userId);
      if (next.length !== status.speakingIds.length) {
        patch({ speakingIds: next, speakingCount: next.length });
      }
    }, SPEAKING_TIMEOUT_MS),
  );

  if (!status.speakingIds.includes(userId)) {
    const next = [...status.speakingIds, userId];
    patch({ speakingIds: next, speakingCount: next.length });
  }
}

/** 挂载 SDK 事件；重复调用前先卸载，避免重复订阅 */
function bindEvents(trtc: any): void {
  unbindEvents(trtc);

  volumeHandler = (ev: any) => {
    const list: Array<{ userId: string; volume: number }> = ev?.result ?? [];
    for (const item of list) {
      if (!item?.userId || item.userId === currentCreds?.userId) continue;
      if (item.volume >= SPEAKING_THRESHOLD) markSpeaking(item.userId);
    }
  };

  enterHandler = (ev: any) => {
    if (ev?.userId) {
      remoteUsers.add(ev.userId);
      patch({ remoteCount: remoteUsers.size });
    }
  };

  exitHandler = (ev: any) => {
    if (ev?.userId) {
      remoteUsers.delete(ev.userId);
      const timer = speakingTimers.get(ev.userId);
      if (timer) clearTimeout(timer);
      speakingTimers.delete(ev.userId);
      const next = status.speakingIds.filter((id) => id !== ev.userId);
      patch({
        remoteCount: remoteUsers.size,
        speakingIds: next,
        speakingCount: next.length,
      });
    }
  };

  errorHandler = (ev: any) => {
    // 进频道后的运行时错误：降级成静音可用，不整体退出，
    // 免得正玩到一半突然没声音又没提示
    patch({ reason: friendlyError(ev) });
  };

  kickedHandler = () => {
    void leaveVoice();
    patch({ state: 'error', reason: '语音连接被断开' });
  };

  // 事件名从 SDK 的 EVENT 表取；压缩后若取不到就用官方固定字面量兜底。
  const EV = trtc?.EVENT ?? {};
  const E = {
    AUDIO_VOLUME: EV.AUDIO_VOLUME ?? 'audio-volume',
    REMOTE_USER_ENTER: EV.REMOTE_USER_ENTER ?? 'remote-user-enter',
    REMOTE_USER_EXIT: EV.REMOTE_USER_EXIT ?? 'remote-user-exit',
    ERROR: EV.ERROR ?? 'error',
    KICKED_OUT: EV.KICKED_OUT ?? 'kicked-out',
  };

  client.on(E.AUDIO_VOLUME, volumeHandler);
  client.on(E.REMOTE_USER_ENTER, enterHandler);
  client.on(E.REMOTE_USER_EXIT, exitHandler);
  client.on(E.ERROR, errorHandler);
  client.on(E.KICKED_OUT, kickedHandler);
}

function unbindEvents(trtc: any): void {
  if (!client) return;
  const EV = trtc?.EVENT ?? {};
  const E = {
    AUDIO_VOLUME: EV.AUDIO_VOLUME ?? 'audio-volume',
    REMOTE_USER_ENTER: EV.REMOTE_USER_ENTER ?? 'remote-user-enter',
    REMOTE_USER_EXIT: EV.REMOTE_USER_EXIT ?? 'remote-user-exit',
    ERROR: EV.ERROR ?? 'error',
    KICKED_OUT: EV.KICKED_OUT ?? 'kicked-out',
  };
  try {
    if (volumeHandler) client.off(E.AUDIO_VOLUME, volumeHandler);
    if (enterHandler) client.off(E.REMOTE_USER_ENTER, enterHandler);
    if (exitHandler) client.off(E.REMOTE_USER_EXIT, exitHandler);
    if (errorHandler) client.off(E.ERROR, errorHandler);
    if (kickedHandler) client.off(E.KICKED_OUT, kickedHandler);
  } catch {
    // SDK 已销毁时 off 会抛，忽略
  }
  volumeHandler = null;
  errorHandler = null;
  kickedHandler = null;
  enterHandler = null;
  exitHandler = null;
}

/**
 * 进语音频道。默认静音。
 * 失败时把状态置为 unsupported / error 并返回 false，绝不抛给调用方。
 */
export async function joinVoice(creds: VoiceCredentials): Promise<boolean> {
  // 已经在同一个语音房间里且状态正常：不重复进（幂等）
  if (
    client &&
    currentCreds?.voiceRoomId === creds.voiceRoomId &&
    (status.state === 'ready' || status.state === 'speaking')
  ) {
    return true;
  }

  const mySeq = ++joinSeq;
  let staleLogged = false;
  const stale = (): boolean => {
    const isStale = mySeq !== joinSeq;
    if (isStale && !staleLogged) {
      staleLogged = true;
      console.info('[voice] 放弃过期的进房请求（已退房/回大厅）');
    }
    return isStale;
  };

  // 换房间：先把旧的退干净（用内部 teardown，不递增序号，否则会把自己作废）
  if (client) await teardown();

  patch({ state: 'loading', reason: undefined, speakingIds: [], speakingCount: 0, remoteCount: 0 });
  currentCreds = creds;

  try {
    const TRTC = await loadSdk();
    if (stale()) return false;

    // 能力检测：iOS 微信 < 14.3 这类环境拉流可以、推流不行。
    // isSupported 是静态方法，但压缩后可能挂在别处，找不到就跳过（不阻断进房）。
    try {
      if (typeof TRTC.isSupported === 'function') {
        const supported = await TRTC.isSupported();
        if (stale()) return false;
        if (!supported) {
          patch({ state: 'unsupported', reason: '当前浏览器不支持语音' });
          currentCreds = null;
          return false;
        }
      }
    } catch (err) {
      console.warn('[voice] isSupported 检测异常，继续尝试进房:', err);
    }

    // SDK 工厂方法在 5.x 里叫 create（4.x 叫 createClient），两个都试
    const create = typeof TRTC.create === 'function' ? TRTC.create.bind(TRTC)
      : typeof TRTC.createClient === 'function' ? TRTC.createClient.bind(TRTC)
      : null;
    if (!create) throw new Error('TRTC SDK 缺少 create 方法');

    client = create({ mode: 'rtc', useStringRoomId: false });
    bindEvents(TRTC);
    if (stale()) {
      await teardown();
      return false;
    }

    await client.enterRoom({
      sdkAppId: creds.sdkAppId,
      userId: creds.userId,
      userSig: creds.userSig,
      roomId: creds.voiceRoomId,
      autoReceiveAudio: true,
      autoReceiveVideo: false,
    });
    if (stale()) {
      await teardown();
      return false;
    }

    // 只开音频；mute:'microphone' = 关麦但保留音量检测，
    // 这样即使自己静音也能让队友看到"谁在说话"
    await client.startLocalAudio({
      publish: true,
      mute: 'microphone',
      muteKeepVolumeDetection: true,
      option: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (stale()) {
      await teardown();
      return false;
    }

    // 每秒回调一次音量，用于"谁在说话"指示
    client.enableAudioVolumeEvaluation?.(1000);

    remoteUsers.clear();
    patch({ state: 'ready', remoteCount: 0, speakingIds: [], speakingCount: 0 });
    console.info('[voice] 已进频道', creds.voiceRoomId);
    return true;
  } catch (err) {
    // 把原始异常打出来，否则线上排查只能看到「语音启动失败」四个字
    console.warn('[voice] joinVoice failed:', err);
    const msg = friendlyError(err);
    const unsupported = /不支持/.test(msg);
    try {
      unbindEvents(TRTCClass);
      await client?.exitRoom?.();
      client?.destroy?.();
    } catch {
      // ignore
    }
    client = null;
    currentCreds = null;
    if (stale()) {
      // 已经是过期请求：调用方早就要求退出了，别把状态改成 error 吓人
      await teardown();
      return false;
    }
    patch({ state: unsupported ? 'unsupported' : 'error', reason: msg });
    return false;
  }
}

/** 开麦 / 关麦切换。返回切换后的状态。 */
export async function toggleMic(): Promise<VoiceState> {
  if (!client) return status.state;
  if (status.state !== 'ready' && status.state !== 'speaking') return status.state;

  const wantMute = status.state === 'speaking';
  try {
    await client.updateLocalAudio({ mute: wantMute ? 'microphone' : false });
    patch({ state: wantMute ? 'ready' : 'speaking' });
  } catch (err) {
    patch({ reason: friendlyError(err) });
  }
  return status.state;
}

/** 真正退出频道并清干净本地状态（不动作废序号，供 joinVoice 内部换房复用） */
async function teardown(): Promise<void> {
  clearSpeakingTimers();
  remoteUsers.clear();
  if (client) {
    try {
      unbindEvents(TRTCClass);
      await client.stopLocalAudio?.();
      await client.exitRoom?.();
      client.destroy?.();
    } catch {
      // 退出失败也要把本地状态清干净，否则下次进房会拿到脏 client
    }
  }
  client = null;
  currentCreds = null;
  status = {
    state: 'idle',
    speakingCount: 0,
    speakingIds: [],
    remoteCount: 0,
  };
  emit();
}

export async function leaveVoice(): Promise<void> {
  // 递增序号：作废所有还在 await 中的 joinVoice，防止"幽灵进房"继续白烧时长
  joinSeq++;
  // 本来就不在频道里（client 还没建出来、状态也不是 loading）就别白跑一趟：
  // 退房 / 断线 / effect 重跑会多次调用到这里，每次都 emit 会让订阅者白白重渲染
  if (!client && status.state === 'idle') return;
  await teardown();
  console.info('[voice] 已退出频道');
}

/** 页面卸载 / 切后台时的兜底清理 */
export function installVoiceCleanup(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('pagehide', () => {
    void leaveVoice();
  });
}
