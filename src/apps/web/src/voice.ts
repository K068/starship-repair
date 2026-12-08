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
  TRTCClass = mod.default ?? mod.TRTC ?? mod;
  if (!TRTCClass || typeof TRTCClass.isSupported !== 'function') {
    throw new Error('TRTC SDK 加载异常');
  }
  return TRTCClass;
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

  client.on(trtc.EVENT.AUDIO_VOLUME, volumeHandler);
  client.on(trtc.EVENT.REMOTE_USER_ENTER, enterHandler);
  client.on(trtc.EVENT.REMOTE_USER_EXIT, exitHandler);
  client.on(trtc.EVENT.ERROR, errorHandler);
  client.on(trtc.EVENT.KICKED_OUT, kickedHandler);
}

function unbindEvents(trtc: any): void {
  if (!client) return;
  try {
    if (volumeHandler) client.off(trtc.EVENT.AUDIO_VOLUME, volumeHandler);
    if (enterHandler) client.off(trtc.EVENT.REMOTE_USER_ENTER, enterHandler);
    if (exitHandler) client.off(trtc.EVENT.REMOTE_USER_EXIT, exitHandler);
    if (errorHandler) client.off(trtc.EVENT.ERROR, errorHandler);
    if (kickedHandler) client.off(trtc.EVENT.KICKED_OUT, kickedHandler);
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
  if (status.state === 'loading') return false;
  if (client && currentCreds?.voiceRoomId === creds.voiceRoomId) return true;

  // 换房间：先把旧的退干净
  if (client) await leaveVoice();

  patch({ state: 'loading', reason: undefined, speakingIds: [], speakingCount: 0, remoteCount: 0 });
  currentCreds = creds;

  try {
    const TRTC = await loadSdk();

    // 能力检测：iOS 微信 < 14.3 这类环境拉流可以、推流不行
    const supported = await TRTC.isSupported();
    if (!supported) {
      patch({ state: 'unsupported', reason: '当前浏览器不支持语音' });
      currentCreds = null;
      return false;
    }

    client = TRTC.createClient({ mode: 'rtc', useStringRoomId: false });
    bindEvents(TRTC);

    await client.enterRoom({
      sdkAppId: creds.sdkAppId,
      userId: creds.userId,
      userSig: creds.userSig,
      roomId: creds.voiceRoomId,
      autoReceiveAudio: true,
      autoReceiveVideo: false,
    });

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

    // 每秒回调一次音量，用于"谁在说话"指示
    client.enableAudioVolumeEvaluation?.(1000);

    remoteUsers.clear();
    patch({ state: 'ready', remoteCount: 0, speakingIds: [], speakingCount: 0 });
    return true;
  } catch (err) {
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

export async function leaveVoice(): Promise<void> {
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

/** 页面卸载 / 切后台时的兜底清理 */
export function installVoiceCleanup(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('pagehide', () => {
    void leaveVoice();
  });
}
