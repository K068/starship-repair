import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BLACKOUT_POWER_THRESHOLD,
  GAME_DURATION_SEC,
  STATE_BROADCAST_INTERVAL_MS,
  STATE_STALE_MS,
  SOCKET_EVENTS,
  type ClientRoomView,
  type ClientToServerEvents,
  type ControlColor,
  type GameAct,
  type PlayerRole,
  type SfxType,
} from '@starship/shared';
import { getSocket, type TypedSocket } from './net.ts';
import { ROLE_META, remainSec } from './meta.ts';
import { Shell, Hud, Feed } from './ui.tsx';
import { RadarEnd } from './ends/RadarEnd.tsx';
import { OperatorEnd } from './ends/OperatorEnd.tsx';
import { ManualEnd } from './ends/ManualEnd.tsx';
import { Portal } from './screens/Portal.tsx';
import { Lobby } from './screens/Lobby.tsx';
import { Result } from './screens/Result.tsx';
import { clearRoomFromURL, initScanHost, roomIdFromURL } from './scan.ts';
import { installPressFeedback } from './press.ts';
import { ACT_LABEL } from './labels.ts';
import { VoiceButton } from './VoiceButton.tsx';
import { installVoiceCleanup, getVoiceStatus, joinVoice, leaveVoice } from './voice.ts';
import {
  installUiSound,
  playLocal,
  playServer,
  setBgmMode,
  setMuted,
  setWantBgm,
  startBgm,
  isMuted,
} from './audio.ts';

const STORAGE_CLIENT_ID = 'starship_client_id';
const STORAGE_NAME = 'starship_player_name';
const STORAGE_ROOM_ID = 'starship_room_id';

interface FeedItem {
  id: number;
  at: string;
  message: string;
}

function getOrCreateClientId(): string {
  const existing = sessionStorage.getItem(STORAGE_CLIENT_ID);
  if (existing) return existing;
  const generated = `cli_${Math.random().toString(36).slice(2, 10)}`;
  sessionStorage.setItem(STORAGE_CLIENT_ID, generated);
  return generated;
}

export default function App() {
  const [clientId] = useState<string>(() => getOrCreateClientId());
  const [playerName] = useState<string>(
    () => sessionStorage.getItem(STORAGE_NAME) || `船员${clientId.slice(-3)}`,
  );
  const [connected, setConnected] = useState(false);
  const [joined, setJoined] = useState(false);
  const [view, setView] = useState<ClientRoomView | null>(null);
  /** Wall-clock arrival of the last authoritative state; used to spot a stalled link. */
  const stateReceivedAtRef = useRef(Date.now());
  /** Latest room state, readable from event handlers that run outside the render. */
  const latestViewRef = useRef<ClientRoomView | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feeds, setFeeds] = useState<FeedItem[]>([]);
  const [shake, setShake] = useState<'' | 'shake' | 'shake2'>('');
  const [autoJoinRoomId, setAutoJoinRoomId] = useState<string>(() => roomIdFromURL());
  /* 门户页：主机进来先看规则和二维码，点按钮才进大厅；扫码进来的人直接进玩家界面 */
  const [showPortal, setShowPortal] = useState<boolean>(
    () => !roomIdFromURL() && !sessionStorage.getItem(STORAGE_ROOM_ID),
  );
  const pendingJoinRef = useRef<string | null>(null);
  const autoCreatedRef = useRef(false);
  /** 此刻是否应该待在语音频道里（对局中 = true）。凭证响应回来时按它判断要不要真进 */
  const voiceWantedRef = useRef(false);

  const socketRef = useRef<TypedSocket | null>(null);
  const playerNameRef = useRef(playerName);
  playerNameRef.current = playerName;

  useEffect(() => {
    void initScanHost();
    installUiSound();
    installPressFeedback();
    installVoiceCleanup();
  }, []);

  /* 背景音乐跟着阶段换编曲：大厅铺底 → 对局加脉冲与鼓点 → 结算收掉 */
  useEffect(() => {
    if (!view) return;
    const mode = view.phase === 'LOBBY' ? 'lobby' : view.phase === 'RESULT' ? 'result' : 'play';
    setBgmMode(mode);
    startBgm(mode);
  }, [view?.phase]);

  useEffect(() => {
    sessionStorage.setItem(STORAGE_NAME, playerName);
  }, [playerName]);

  const kick = (kind: 'shake' | 'shake2') => {
    setShake(kind);
    window.setTimeout(() => setShake(''), kind === 'shake2' ? 480 : 220);
  };

  useEffect(() => {
    const socket = getSocket();
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      setErrorMsg(null);
      /* 手动输码加入：leaveRoom 触发的重连到这里，把待加入的房间号发出去 */
      const pending = pendingJoinRef.current;
      if (pending) {
        pendingJoinRef.current = null;
        socket.emit(SOCKET_EVENTS.ROOM_JOIN, {
          roomId: pending,
          clientId,
          playerName: playerNameRef.current.trim() || '船员',
        });
        return;
      }
      const saved = sessionStorage.getItem(STORAGE_ROOM_ID);
      if (saved) {
        socket.emit(SOCKET_EVENTS.ROOM_JOIN, {
          roomId: saved,
          clientId,
          playerName: playerNameRef.current.trim() || '重连船员',
        });
      }
    });

    socket.on('disconnect', () => {
      setConnected(false);
      setJoined(false);
      // 断线后语音频道也要退，否则重连回来会挂着旧房间的音频
      void leaveVoice();
    });

    socket.on(SOCKET_EVENTS.ROOM_JOINED, ({ roomId }) => {
      sessionStorage.setItem(STORAGE_ROOM_ID, roomId);
      setErrorMsg(null);
      setJoined(true);
      // 注意：这里不再请求语音凭证。进了频道就在烧时长，
      // 大厅等人时挂着三台手机纯属白烧 —— 改由下面的「阶段驱动」effect 在开局后才进。
    });

    socket.on(SOCKET_EVENTS.VOICE_TOKEN_RESULT, (result) => {
      if (!result.enabled || !result.ok || !result.userSig) return;
      // 凭证在路上的时候可能已经回大厅 / 退房了，这时绝不能再进频道
      if (!voiceWantedRef.current) return;
      void joinVoice({
        sdkAppId: result.sdkAppId!,
        userId: result.userId!,
        userSig: result.userSig,
        voiceRoomId: result.voiceRoomId!,
      });
    });

    // 服务端每 100ms 推一次全量状态。直接 setView 会让整棵组件树每秒重渲染 10 次，
    // 手机上就是持续掉帧。这里做两层削峰：
    //   1. 同一帧内的多次推送合并成一次（rAF）；
    //   2. 内容没变就不 setState（倒计时/压力值每个 tick 都在变，这条只在静止时生效）。
    let pending: ClientRoomView | null = null;
    let rafId: number | null = null;
    const flushState = () => {
      rafId = null;
      const next = pending;
      pending = null;
      if (!next) return;
      // Our state carries a fresh clock sample on every push, so compare the
      // version plus the simulated time instead of serialising the whole object.
      setView((prev) =>
        prev && prev.stateVersion === next.stateVersion && prev.serverNow === next.serverNow
          ? prev
          : next,
      );
    };
    socket.on(SOCKET_EVENTS.GAME_STATE_UPDATE, ({ state }) => {
      pending = state;
      stateReceivedAtRef.current = Date.now();
      latestViewRef.current = state;
      // Backgrounded tabs pause requestAnimationFrame; on a phone whose screen
      // locked mid-match that would freeze the whole board. Apply pushes direct.
      if (document.visibilityState === 'hidden') {
        flushState();
        return;
      }
      if (rafId === null) rafId = requestAnimationFrame(flushState);
    });

    socket.on(SOCKET_EVENTS.GAME_SFX_TRIGGER, (payload) => {
      playServer(payload.type as SfxType);
      if (payload.type === 'error') kick('shake');
      if (payload.type === 'explosion') kick('shake2');
      if (payload.message) {
        // Label the line with match time, not the phone clock: three phones rarely agree.
        const at = `${Math.floor(latestViewRef.current?.elapsedSec ?? 0)}s`;
        setFeeds((prev) => [
          { id: Date.now() + Math.random(), at, message: payload.message! },
          ...prev.slice(0, 4),
        ]);
      }
    });

    socket.on(SOCKET_EVENTS.GAME_ERROR, ({ message }) => setErrorMsg(message));

    return () => {
      socket.off('connect');
      socket.off('disconnect');
      socket.off(SOCKET_EVENTS.ROOM_JOINED);
      socket.off(SOCKET_EVENTS.VOICE_TOKEN_RESULT);
      socket.off(SOCKET_EVENTS.GAME_STATE_UPDATE);
      socket.off(SOCKET_EVENTS.GAME_SFX_TRIGGER);
      socket.off(SOCKET_EVENTS.GAME_ERROR);
      void leaveVoice();
    };
  }, [clientId]);

  const selfPlayer = useMemo(
    () => view?.players.find((p) => p.clientId === clientId) ?? null,
    [view, clientId],
  );
  const isHost = selfPlayer?.isHost ?? false;

  /* Socket.IO 的 emit 是重载签名，泛型转发会掉类型；这里统一收口成宽松签名 */
  type EmitFn = (event: keyof ClientToServerEvents, payload: unknown) => void;
  const emit: EmitFn = (event, payload) => {
    (socketRef.current?.emit as unknown as EmitFn | undefined)?.(event, payload);
  };

  /* ── 语音频道跟着对局阶段走：开局才进，回大厅就退 ──
     进了 TRTC 频道就在按分钟扣额度（纯语音 1 分钟扣 1 分钟），
     大厅等人时三台手机全挂着，纯粹白烧钱。
     结算页保留 —— 复盘吐槽比看结算数字重要，那几十秒不值几个钱。 */
  const inVoicePhase =
    view?.phase === 'BRIEFING' ||
    view?.phase === 'PLAYING' ||
    view?.phase === 'RESULT';
  const voiceTriesRef = useRef(0);

  useEffect(() => {
    voiceWantedRef.current = inVoicePhase;
    if (!inVoicePhase) {
      voiceTriesRef.current = 0;
      void leaveVoice();
      return;
    }
    // 必须等 room:joined 回来再要凭证：服务端按 socket 反查房间成员，
    // 重连后 socket.id 变了但服务端还没认领，此刻要凭证会被判 PLAYER_NOT_FOUND
    if (!joined || !view) return;
    const st = getVoiceStatus().state;
    if (st === 'loading' || st === 'ready' || st === 'speaking') {
      voiceTriesRef.current = 0;
      return;
    }
    // 浏览器不支持 / 已明确失败：不重试，免得每局都去撞一次麦克风权限
    if (st === 'unsupported' || st === 'error') return;
    if (voiceTriesRef.current >= 3) return;

    voiceTriesRef.current += 1;
    const roomId = view.roomId;
    emit(SOCKET_EVENTS.VOICE_TOKEN, { roomId });

    // 凭证事件万一丢了（socket 丢包 / 刚好撞上服务端阶段切换），2.5s 后还停在 idle 就再要一次
    const timer = window.setTimeout(() => {
      if (!voiceWantedRef.current) return;
      if (getVoiceStatus().state !== 'idle') return;
      if (voiceTriesRef.current >= 3) return;
      voiceTriesRef.current += 1;
      socketRef.current?.emit(SOCKET_EVENTS.VOICE_TOKEN, { roomId });
    }, 2500);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inVoicePhase, joined, view?.roomId]);

  /* 扫码进房：连上后自动加入一次 */
  useEffect(() => {
    if (!connected || !autoJoinRoomId || view) return;
    const code = autoJoinRoomId;
    // 必须同步置位：setAutoJoinRoomId('') 会让下面的自动建房 effect 在
    // room:joined 回来之前就满足条件，导致扫码端又新建一间房、队友进不来。
    autoCreatedRef.current = true;
    setAutoJoinRoomId('');
    clearRoomFromURL();
    socketRef.current?.emit(SOCKET_EVENTS.ROOM_JOIN, {
      roomId: code,
      clientId,
      playerName: playerNameRef.current.trim() || '船员',
    });
  }, [connected, autoJoinRoomId, view, clientId]);

  /* 主机进来自动建房：门户页要立刻有房间号和二维码可扫 */
  useEffect(() => {
    if (!connected || view || autoJoinRoomId || autoCreatedRef.current) return;
    if (sessionStorage.getItem(STORAGE_ROOM_ID)) return; // 有存档，走重连
    autoCreatedRef.current = true;
    emit(SOCKET_EVENTS.ROOM_CREATE, {
      clientId,
      playerName: playerNameRef.current.trim() || '船长',
    });
  }, [connected, view, autoJoinRoomId, clientId]);

  /* ── 房间操作 ── */
  const joinByCode = (rawCode: string) => {
    const code = rawCode.trim().toUpperCase();
    if (!code) {
      setErrorMsg('请输入 4 位房间号');
      return;
    }
    setErrorMsg(null);
    setShowPortal(false);
    autoCreatedRef.current = true; // 阻止重连后再次自动建房
    pendingJoinRef.current = code;
    leaveRoom();
  };

  const leaveRoom = () => {
    // Tell the server first so the seat is freed and an empty room is deleted.
    if (view) {
      emit(SOCKET_EVENTS.ROOM_LEAVE, { roomId: view.roomId, clientId });
    }
    sessionStorage.removeItem(STORAGE_ROOM_ID);
    setView(null);
    setFeeds([]);
    void leaveVoice();
    socketRef.current?.disconnect();
    socketRef.current?.connect();
  };

  /* 退出到门户页：清掉自动建房标记，重连后重新开一间，队友扫新码 */
  const exitToPortal = () => {
    leaveRoom();
    autoCreatedRef.current = false;
    setShowPortal(true);
  };

  /* ── 对局操作：服务端按当前连接校验身份，payload 里的 clientId 只用于核对 ── */
  const send = (event: keyof ClientToServerEvents, payload: Record<string, unknown>) => {
    if (!view) return;
    emit(event, { roomId: view.roomId, clientId, ...payload });
  };
  const operate = (controlId: string, actionType: string) =>
    send(SOCKET_EVENTS.GAME_OPERATE_CONTROL, { controlId, actionType });
  const denoise = () => send(SOCKET_EVENTS.GAME_RADAR_DENOISE, {});
  const stabilize = () => send(SOCKET_EVENTS.GAME_RADAR_STABILIZE, {});
  const crank = () => send(SOCKET_EVENTS.GAME_MANUAL_CRANK, {});
  const calibrate = (delta: number) => send(SOCKET_EVENTS.GAME_CALIBRATE_ADJUST, { delta });
  const emergencyHoldStart = () => send(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_START, {});
  const emergencyHoldEnd = () => send(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_END, {});
  const emergencyTap = () => send(SOCKET_EVENTS.GAME_EMERGENCY_TAP, {});
  const emergencyCodeInput = (color: ControlColor) =>
    send(SOCKET_EVENTS.GAME_EMERGENCY_CODE_INPUT, { color });
  const emergencyAnnounce = () => send(SOCKET_EVENTS.GAME_EMERGENCY_ANNOUNCE_CODE, {});
  const radarReport = (crisisId: string) => send(SOCKET_EVENTS.GAME_RADAR_REPORT, { crisisId });
  const radarCorrect = (crisisId: string) => send(SOCKET_EVENTS.GAME_RADAR_CORRECTION, { crisisId });
  const dismissBriefing = () => send(SOCKET_EVENTS.ROOM_DISMISS_BRIEFING, {});

  const [muted, setMutedState] = useState(false);
  const toggleMute = () => {
    const next = !muted;
    setMutedState(next);
    setMuted(next);
    if (!next) {
      setWantBgm(true);
      startBgm(view?.phase === 'LOBBY' ? 'lobby' : view?.phase === 'RESULT' ? 'result' : 'play');
    }
  };

  /* ── 外壳状态 ── */
  const playing =
    view?.phase === 'PLAYING' || view?.phase === 'BRIEFING';
  // In play the server pushes state every 500ms (simulated). Longer silence means a bad link.
  const staleMs =
    STATE_STALE_MS + STATE_BROADCAST_INTERVAL_MS / Math.max(1, view?.serverTimeScale ?? 1);
  const stale = playing && nowTick - stateReceivedAtRef.current > staleMs;

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [playing]);

  const crit =
    !!view &&
    playing &&
    (view.shipHealth <= 30 || view.sharedPower < BLACKOUT_POWER_THRESHOLD);

  return (
    <Shell
      role={view?.selfRole}
      crit={crit}
      win={view?.phase === 'RESULT' && !!view.result?.victory}
      shake={shake}
    >
      {/* 语音开关：服务端没配 TRTC 时组件自己返回 null，不占位 */}
      <VoiceButton />

      {/* 顶栏 */}
      {view && !showPortal ? (
        <Hud
          role={view.selfRole}
          wave={playing ? ACT_LABEL[view.act] : undefined}
          clock={
            playing
              ? view.emergency?.kind === 'IGNITION'
                ? remainSec(view.emergency.deadlineAt, view.serverNow)
                : GAME_DURATION_SEC - view.elapsedSec
              : undefined
          }
          tags={
            <>
              <span className="tag mono">{view.roomId}</span>
              {playing && (
                <span className="tag">
                  船体 {Math.round(view.shipHealth)}% · 电力 {Math.round(view.sharedPower)}%
                </span>
              )}
              {view.activeDisrupt && view.phase === 'PLAYING' && (
                <span className="tag red">{view.activeDisrupt.label}</span>
              )}
              {!connected && <span className="tag red">断线重连中</span>}
              {stale && connected && <span className="tag red">连接不稳定</span>}
            </>
          }
        />
      ) : (
        <div className="hud">
          <span className="no">错位视野</span>
          <span className="tag">星际破船抢修队</span>
          <span className={`tag${connected ? '' : ' red'}`} style={{ marginLeft: 'auto' }}>
            {connected ? '已连线' : '连接中'}
          </span>
        </div>
      )}

      {errorMsg && (
        <div className="alert row between">
          <span>⚠️ {errorMsg}</span>
          <button type="button" className="btn sm ghost" onClick={() => setErrorMsg(null)}>
            关闭
          </button>
        </div>
      )}

      <Feed items={feeds} />

      {/* 建房 / 扫码加入的等待态 */}
      {!view && (
        <div className="plate center" style={{ padding: '34px 12px' }}>
          <div className="strong">正在准备房间…</div>
          <div className="tiny muted" style={{ marginTop: 6 }}>
            {connected ? '服务端正在分配房间号' : '正在连接服务器'}
          </div>
        </div>
      )}

      {/* 门户页：规则 + 二维码。主机停在这里，队友扫码直接进下面的玩家界面 */}
      {view && showPortal && view.phase === 'LOBBY' && (
        <Portal
          view={view}
          connected={connected}
          onEnterLobby={() => setShowPortal(false)}
          onJoinByCode={joinByCode}
        />
      )}

      {/* 玩家界面 · 大厅 */}
      {view && !showPortal && view.phase === 'LOBBY' && (
        <Lobby
          view={view}
          clientId={clientId}
          isHost={isHost}
          onSelectRole={(role: PlayerRole | 'random') =>
            emit(SOCKET_EVENTS.ROOM_SELECT_ROLE, { roomId: view.roomId, clientId, role })
          }
          onToggleReady={() => {
            const self = view.players.find((p) => p.clientId === clientId);
            playLocal(self?.isReady ? 'uiBack' : 'ready');
            emit(SOCKET_EVENTS.ROOM_TOGGLE_READY, { roomId: view.roomId, clientId });
          }}
          onAddBot={() => {
            playLocal('ui');
            emit(SOCKET_EVENTS.ROOM_ADD_BOT, { roomId: view.roomId, clientId });
          }}
          onRemoveBot={() => {
            playLocal('uiBack');
            emit(SOCKET_EVENTS.ROOM_REMOVE_BOT, { roomId: view.roomId, clientId });
          }}
          onStart={() => {
            playLocal('ignite');
            emit(SOCKET_EVENTS.ROOM_START_GAME, { roomId: view.roomId, clientId });
          }}
        />
      )}

      {/* 赛前简报：所有人读过再开局，最多 3 秒 */}
      {view && !showPortal && view.phase === 'BRIEFING' && (
        <div className="plate center" style={{ padding: '26px 14px' }}>
          <div className="kicker">赛前简报</div>
          <div className="strong" style={{ fontSize: 19, marginTop: 6 }}>
            {ROLE_META[view.selfRole].title}
          </div>
          <div className="small" style={{ margin: '10px 0', lineHeight: 1.7 }}>
            {ROLE_META[view.selfRole].desc}
          </div>
          <div className="row wrap tiny" style={{ justifyContent: 'center', gap: 6 }}>
            <span className="tag">120 秒 · 四幕</span>
            <span className="tag">A 报故障代号</span>
            <span className="tag">C 查手册念步骤</span>
            <span className="tag">B 照口令操作</span>
            <span className="tag">危急时完成应急指令</span>
          </div>
          <div className="tiny muted" style={{ marginTop: 12 }}>
            {view.briefingDismissedBy.includes(clientId)
              ? '等队友读完…'
              : '读完后点下面按钮，全体确认或 3 秒后自动开始'}
          </div>
          <button
            type="button"
            className="btn"
            style={{ marginTop: 12 }}
            disabled={view.briefingDismissedBy.includes(clientId)}
            onClick={dismissBriefing}
          >
            {view.briefingDismissedBy.includes(clientId) ? '✅ 已确认' : '读完了，开始抢修'}
          </button>
        </div>
      )}

      {/* 对局：三端各自的主界面 */}
      {view && !showPortal && playing && view.selfRole === 'radar' && (
        <RadarEnd
          view={view}
          onDenoise={denoise}
          onStabilize={stabilize}
          onReport={radarReport}
          onCorrect={radarCorrect}
          onEmergencyHoldStart={emergencyHoldStart}
          onEmergencyHoldEnd={emergencyHoldEnd}
          onEmergencyTap={emergencyTap}
          onEmergencyCodeInput={emergencyCodeInput}
          onEmergencyAnnounce={emergencyAnnounce}
        />
      )}

      {view && !showPortal && playing && view.selfRole === 'operator' && (
        <OperatorEnd
          view={view}
          onOperate={operate}
          onCalibrate={calibrate}
          onEmergencyHoldStart={emergencyHoldStart}
          onEmergencyHoldEnd={emergencyHoldEnd}
          onEmergencyTap={emergencyTap}
          onEmergencyCodeInput={emergencyCodeInput}
          onEmergencyAnnounce={emergencyAnnounce}
        />
      )}

      {view && !showPortal && playing && view.selfRole === 'manual' && (
        <ManualEnd
          view={view}
          onCrank={crank}
          onEmergencyHoldStart={emergencyHoldStart}
          onEmergencyHoldEnd={emergencyHoldEnd}
          onEmergencyTap={emergencyTap}
          onEmergencyCodeInput={emergencyCodeInput}
          onEmergencyAnnounce={emergencyAnnounce}
        />
      )}

      {/* 结算 */}
      {view && !showPortal && view.phase === 'RESULT' && (
        <Result
          view={view}
          isHost={isHost}
          onRematch={() =>
            emit(SOCKET_EVENTS.ROOM_REMATCH, {
              roomId: view.roomId,
              clientId,
              rotateRoles: true,
            })
          }
          onLeave={exitToPortal}
        />
      )}

      {/* 底部工具：margin-top:auto 把它压到外壳底部。结算页已有「返回大厅」，不重复放。 */}
      {view && !showPortal && view.phase !== 'RESULT' && (
        <div className="row" style={{ justifyContent: 'center', gap: 8, marginTop: 'auto' }}>
          <button type="button" className="btn sm ghost" onClick={exitToPortal}>
            退出房间
          </button>
          <button
            type="button"
            className="btn sm ghost"
            onClick={toggleMute}
            aria-pressed={muted}
            title={muted ? '打开声音' : '静音'}
          >
            {muted ? '🔇 静音中' : '🔊 声音开'}
          </button>
        </div>
      )}

      <div className="beian">
        <a href="https://beian.miit.gov.cn" target="_blank" rel="noreferrer" />
      </div>
    </Shell>
  );
}
