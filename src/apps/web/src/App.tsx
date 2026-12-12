import { solo, type SoloFields } from './solo.ts';
import { RoutePanel } from './Route.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BLACKOUT_POWER_THRESHOLD,
  DIFFICULTIES,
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
import { Shell, Hud } from './ui.tsx';
import { RadarEnd } from './ends/RadarEnd.tsx';
import { OperatorEnd } from './ends/OperatorEnd.tsx';
import { ManualEnd } from './ends/ManualEnd.tsx';
import { Portal } from './screens/Portal.tsx';
import { TrainingPanel } from './Training.tsx';
import { Lobby } from './screens/Lobby.tsx';
import { Result } from './screens/Result.tsx';
import { clearRoomFromURL, roomIdFromURL } from './scan.ts';
import { installPressFeedback } from './press.ts';
import { ACT_LABEL } from './labels.ts';
import { VoiceButton } from './VoiceButton.tsx';
import { joinVoice, leaveVoice } from './voice.ts';
import {
  installUiSound,
  playLocal,
  playServer,
  setBgmMode,
  setMuted,
  setWantBgm,
  startBgm,
  getMix, applyMix, defaultMix,
} from './audio.ts';

function SoundSettings({ muted }: { muted: boolean }) {
  const [mix, update] = useState(getMix);
  const change = (value: typeof mix) => {
    applyMix(value);
    update(value);
  };
  return (
    <details
      style={{ textAlign: 'center' }}
      onToggle={(e) => {
        if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' });
      }}
    >
      <summary className="btn sm ghost" style={{ display: 'inline-flex' }}>音量设置</summary>
      <div className="plate small strong" style={{ marginTop: 10 }}>
        {(['music', 'effects'] as const).map((key) => (
          <label key={key} className="row" style={{ gap: 10, minHeight: 44 }}>
            {key === 'music' ? '配乐' : '音效'}
            <input
              aria-label={key === 'music' ? '配乐音量' : '音效音量'}
              type="range" min={0} max={100} step={5} value={mix[key]}
              style={{ flex: 1, minWidth: 0, accentColor: 'var(--yellow)', height: 32 }}
              onChange={(e) => change({ ...mix, [key]: e.currentTarget.valueAsNumber })}
            />
            <span style={{ minWidth: '5ch' }}>{mix[key]}%</span>
          </label>
        ))}
        <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
          <button className="btn sm ghost" disabled={muted || !mix.effects} onClick={() => playLocal('ready')}>试听音效</button>
          <button className="btn sm ghost" onClick={() => change(defaultMix)}>恢复默认</button>
        </div>
        <div className="tiny" style={{ marginTop: 8 }}>
          {muted ? '游戏已静音，打开声音后可试听' : solo ? '调整音乐和操作音效' : '仅调整本机游戏声音，不影响队友语音'}
        </div>
      </div>
    </details>
  );
}

const STORAGE_CLIENT_ID = 'starship_client_id';
const STORAGE_NAME = 'starship_player_name';
const STORAGE_ROOM_ID = solo ? 'starship_solo_room' : 'starship_room_id';

function getOrCreateClientId(): string {
  const existing = sessionStorage.getItem(STORAGE_CLIENT_ID);
  if (existing) return existing;
  const generated = `cli_${Math.random().toString(36).slice(2, 10)}`;
  sessionStorage.setItem(STORAGE_CLIENT_ID, generated);
  return generated;
}

function sameVisibleState(before: ClientRoomView, after: ClientRoomView) {
  for (const field of Object.keys(after) as (keyof ClientRoomView)[]) {
    if (field === 'stateVersion' || field === 'serverNow' || field === 'serverSentAt') continue;
    if (before[field] !== after[field]) return false;
  }
  return true;
}

export default function App() {
  const [clientId] = useState<string>(() => getOrCreateClientId());
  const [playerName] = useState<string>(
    () => sessionStorage.getItem(STORAGE_NAME) || `船员${clientId.slice(-3)}`,
  );
  const [connected, setConnected] = useState(false);
  const [joined, setJoined] = useState(false);
  const [view, setView] = useState<(ClientRoomView & SoloFields) | null>(null);
  const [stale, setStale] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [shake, setShake] = useState<'' | 'shake' | 'shake2'>('');
  const [autoJoinRoomId, setAutoJoinRoomId] = useState<string>(() => roomIdFromURL());
  /* 门户页：主机进来先看规则和二维码，点按钮才进大厅；扫码进来的人直接进玩家界面 */
  const [showPortal, setShowPortal] = useState<boolean>(
    () => !solo && !roomIdFromURL() && !sessionStorage.getItem(STORAGE_ROOM_ID),
  );
  const leavingRef = useRef(false);
  const [joinFailed, setJoinFailed] = useState(false);
  const pendingJoinRef = useRef<string | null>(null);
  const autoCreatedRef = useRef(false);

  const socketRef = useRef<TypedSocket | null>(null);
  const playerNameRef = useRef(playerName);
  playerNameRef.current = playerName;

  useEffect(() => {

    installUiSound();
    installPressFeedback();
  }, []);

  /* 背景音乐跟着阶段换编曲：大厅铺底 → 对局加脉冲与鼓点 → 结算收掉 */
  useEffect(() => {
    if (!view) return;
    const mode = view.phase === 'LOBBY' ? 'lobby' : view.phase === 'RESULT' ? 'result' : 'play';
    setBgmMode(mode, view.act, view.shipHealth, view.emergency?.kind, view.result?.victory);
    startBgm();
  }, [view?.phase, view?.act, view?.shipHealth, view?.emergency?.kind, view?.result?.victory]);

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

    let awaitingRoom = false;
    let latest: ClientRoomView | null = null;
    let resyncing = false;
    let heartbeat: number | undefined;
    let stalled = false;
    function markStale(value: boolean) {
      if (value !== stalled) {
        stalled = value;
        setStale(value);
      }
    }
    function clearState() {
      latest = pending = null;
      resyncing = false;
      window.clearTimeout(heartbeat);
      markStale(false);
    }
    socket.on('connect', () => {
      awaitingRoom = true;
      setConnected(true);
      setErrorMsg(null);
      // Do not rejoin a room we were already leaving if its acknowledgement was lost.
      if (leavingRef.current) {
        sessionStorage.removeItem(STORAGE_ROOM_ID);
        setView(null);
      }
      leavingRef.current = false;
      const pending = pendingJoinRef.current;
      if (pending) {
        pendingJoinRef.current = null;
        sessionStorage.removeItem(STORAGE_ROOM_ID);
        setView(null);
        setShowPortal(false);
        autoCreatedRef.current = true;
        socket.emit(SOCKET_EVENTS.ROOM_JOIN, {
          roomId: pending,
          clientId,
          playerName: playerNameRef.current.trim() || '船员',
        });
        return;
      }
      // With no confirmed seat, recover via the portal.
      if (!sessionStorage.getItem(STORAGE_ROOM_ID) && !roomIdFromURL()) {
        autoCreatedRef.current = false;
        setJoinFailed(false);
        setShowPortal(!solo);
      }
      // An explicit invitation takes priority over the previous session.
      if (roomIdFromURL()) {
        sessionStorage.removeItem(STORAGE_ROOM_ID);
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
      clearState();
      setConnected(false);
      setJoined(false);
      // 断线后语音频道也要退，否则重连回来会挂着旧房间的音频
      if (!solo) void leaveVoice();
    });

    socket.on(SOCKET_EVENTS.ROOM_JOINED, ({ roomId }) => {
      clearState();
      sessionStorage.setItem(STORAGE_ROOM_ID, roomId);
      setErrorMsg(null);
      awaitingRoom = false;
      setJoinFailed(false);
      setJoined(true);
    });

    // Apply every patch in network order, even when several arrive in one animation frame.
    // Only presentation is coalesced. Reconnects and role changes begin with a fresh snapshot.
    let pending: ClientRoomView | null = null;
    let rafId: number | null = null;
    const flushState = () => {
      rafId = null;
      if (pending) setView(pending);
      pending = null;
    };
    const accept = (state: ClientRoomView) => {
      const previous = latest;
      latest = state;
      window.clearTimeout(heartbeat);
      markStale(false);
      if (state.phase === 'PLAYING' || state.phase === 'BRIEFING') {
        const staleMs = STATE_STALE_MS + STATE_BROADCAST_INTERVAL_MS / Math.max(1, state.serverTimeScale);
        heartbeat = window.setTimeout(() => markStale(true), staleMs);
      }
      // Clock-only heartbeat. Some screens display tenths, while others display whole seconds.
      if (previous && state.phase === 'PLAYING' && state.selfRole !== 'radar' &&
          !state.emergency && !state.operatorCalibration && !state.lastOperationFeedback &&
          !state.isManualBlackout && sameVisibleState(previous, state)) return;
      pending = state;
      if (document.hidden) {
        if (rafId !== null) cancelAnimationFrame(rafId);
        flushState();
      } else if (rafId === null) {
        rafId = requestAnimationFrame(flushState);
      }
    };
    socket.on(SOCKET_EVENTS.GAME_STATE_UPDATE, ({ state }) => {
      if (state.roomId !== sessionStorage.getItem(STORAGE_ROOM_ID) || state.selfClientId !== clientId) return;
      resyncing = false;
      accept(state);
    });
    socket.on(SOCKET_EVENTS.GAME_STATE_PATCH, ({ roomId, baseVersion, changes }) => {
      if (resyncing || roomId !== sessionStorage.getItem(STORAGE_ROOM_ID)) return;
      if (!latest || latest.roomId !== roomId || latest.stateVersion !== baseVersion) {
        resyncing = true;
        socket.emit(SOCKET_EVENTS.GAME_STATE_RESYNC);
        return;
      }
      accept({ ...latest, ...changes });
    });

    // 音效只保留船体真的出事的反馈（操作失误 / 断电 / 爆炸 / 胜利）。
    // 通报、完成一步、稳压成功这类状态提示不再上屏也不发声，交给队内语音。
    socket.on(SOCKET_EVENTS.GAME_SFX_TRIGGER, (payload) => {
      playServer(payload.type as SfxType);
      if (payload.type === 'error') kick('shake');
      if (payload.type === 'explosion') kick('shake2');
    });

    socket.on(SOCKET_EVENTS.ROOM_LEFT, ({ roomId }) => {
      if (roomId !== sessionStorage.getItem(STORAGE_ROOM_ID)) return;
      clearState();
      leavingRef.current = false;
      sessionStorage.removeItem(STORAGE_ROOM_ID);
      setView(null);
      setJoined(false);
      setErrorMsg(null);
      const code = pendingJoinRef.current;
      pendingJoinRef.current = null;
      setShowPortal(!code);
      autoCreatedRef.current = !!code;
      awaitingRoom = true;
      if (code) socket.emit(SOCKET_EVENTS.ROOM_JOIN, {
        roomId: code, clientId, playerName: playerNameRef.current.trim() || '船员',
      });
    });
    socket.on(SOCKET_EVENTS.GAME_ERROR, ({ message }) => {
      setErrorMsg(message);
      leavingRef.current = false;
      pendingJoinRef.current = null;
      if (awaitingRoom || !sessionStorage.getItem(STORAGE_ROOM_ID)) {
        clearState();
        setView(null);
        sessionStorage.removeItem(STORAGE_ROOM_ID);
        autoCreatedRef.current = true;
        setJoinFailed(true);
      }
    });

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      socket.off(SOCKET_EVENTS.ROOM_LEFT);
      socket.off('connect');
      socket.off('disconnect');
      socket.off(SOCKET_EVENTS.ROOM_JOINED);
      window.clearTimeout(heartbeat);
      socket.off(SOCKET_EVENTS.GAME_STATE_UPDATE);
      socket.off(SOCKET_EVENTS.GAME_STATE_PATCH);
      socket.off(SOCKET_EVENTS.GAME_SFX_TRIGGER);
      socket.off(SOCKET_EVENTS.GAME_ERROR);
      if (!solo) void leaveVoice();
    };
  }, [clientId]);

  const selfPlayer = useMemo(
    () => view?.players.find((p) => p.clientId === clientId) ?? null,
    [view, clientId],
  );
  const isHost = selfPlayer?.isHost ?? false;

  /* Socket.IO 的 emit 是重载签名，泛型转发会掉类型；这里统一收口成宽松签名 */
  type EmitFn = (event: keyof ClientToServerEvents, payload: unknown) => void;
  const emit = useCallback<EmitFn>((event, payload) => {
    const socket = socketRef.current;
    if (socket?.connected) (socket.emit as unknown as EmitFn)(event, payload);
  }, []);

  const voiceRoom = !solo && connected && joined && !showPortal ? view?.roomId : undefined;
  useEffect(() => {
    if (!voiceRoom || !socketRef.current) return;
    joinVoice(socketRef.current, voiceRoom);
    return leaveVoice;
  }, [voiceRoom]);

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
    if (code === view?.roomId) {
      setShowPortal(false);
      return;
    }
    leaveRoom(code);
  };

  const leaveRoom = (nextCode: string | null = null) => {
    if (!view || !connected || leavingRef.current) return;
    leavingRef.current = true;
    pendingJoinRef.current = nextCode;
    emit(SOCKET_EVENTS.ROOM_LEAVE, { roomId: view.roomId, clientId });
  };

  const exitToPortal = () => leaveRoom();

  /* ── 对局操作：服务端按当前连接校验身份，payload 里的 clientId 只用于核对 ── */
  const roomId = view?.roomId;
  const send = useCallback((event: keyof ClientToServerEvents, payload: Record<string, unknown>) => {
    if (roomId) emit(event, { roomId, clientId, ...payload });
  }, [roomId, clientId, emit]);
  const operate = useCallback((controlId: string, actionType: string) =>
    send(SOCKET_EVENTS.GAME_OPERATE_CONTROL, { controlId, actionType }), [send]);
  const denoise = () => { playLocal('purge'); send(SOCKET_EVENTS.GAME_RADAR_DENOISE, {}); };
  const stabilize = () => { playLocal('power'); send(SOCKET_EVENTS.GAME_RADAR_STABILIZE, {}); };
  const crank = () => { playLocal('ratchet'); send(SOCKET_EVENTS.GAME_MANUAL_CRANK, {}); };
  const calibrate = (delta: number) => send(SOCKET_EVENTS.GAME_CALIBRATE_ADJUST, { delta });
  const emergencyHoldStart = () => send(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_START, {});
  const emergencyHoldEnd = () => send(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_END, {});
  const emergencyTap = () => send(SOCKET_EVENTS.GAME_EMERGENCY_TAP, {});
  const emergencyCodeInput = (color: ControlColor) =>
    send(SOCKET_EVENTS.GAME_EMERGENCY_CODE_INPUT, { color });
  const emergencyAnnounce = () => send(SOCKET_EVENTS.GAME_EMERGENCY_ANNOUNCE_CODE, {});
  const radarReport = (crisisId: string) => { playLocal('report'); send(SOCKET_EVENTS.GAME_RADAR_REPORT, { crisisId }); };
  const radarCorrect = (crisisId: string) => { playLocal('correct'); send(SOCKET_EVENTS.GAME_RADAR_CORRECTION, { crisisId }); };
  const dismissBriefing = () => send(SOCKET_EVENTS.ROOM_DISMISS_BRIEFING, {});

  const [muted, setMutedState] = useState(false);
  const toggleMute = () => {
    const next = !muted;
    setMutedState(next);
    setMuted(next);
    if (!next) {
      setWantBgm(true);
      startBgm();
    }
  };

  /* ── 外壳状态 ── */
  const playing =
    !view?.training && (view?.phase === 'PLAYING' || view?.phase === 'BRIEFING');

  const hullTag = useRef<HTMLSpanElement>(null);
  const lastHull = useRef<number | undefined>(undefined);
  useEffect(() => {
    const before = lastHull.current;
    const hp = playing ? view?.shipHealth : undefined;
    lastHull.current = hp;
    if (hp === undefined || before === undefined || hp === before ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    hullTag.current?.animate?.([
      { backgroundColor: hp < before ? 'var(--red)' : 'var(--green)', color: '#fff' },
      {},
    ], { duration: 550, easing: 'ease-out' });
  }, [playing, view?.shipHealth]);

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
      overlay={!solo && <VoiceButton />}
    >
      {/* 顶栏 */}
      {view && !showPortal ? (
        <Hud
          role={view.selfRole}
          wave={playing ? ACT_LABEL[view.act] : undefined}
          clock={
            playing
              ? view.emergency?.kind === 'IGNITION'
                ? remainSec(view.emergency.deadlineAt, view.serverNow)
                : view.remainingSec
              : undefined
          }
          tags={
            <>
              <span className="tag mono">{solo ? '单人航行' : view.roomId}</span>
              {playing && (
                <span ref={hullTag} aria-label={`船体 ${view.shipHealth}% 电力 ${view.sharedPower}%`} className={view.shipHealth <= 30 ? 'tag red' : view.shipHealth <= 60 ? 'tag hl' : 'tag'}>
                  {view.shipHealth <= 30 ? '危急' : view.shipHealth <= 60 ? '受损' : '船体'} {Math.round(view.shipHealth)}% · 电力 {Math.round(view.sharedPower)}%
                </span>
              )}
              {view.activeDisrupt && view.phase === 'PLAYING' && (
                <span className="tag red">{view.activeDisrupt.label}</span>
              )}
              {!connected && <span className="tag red">正在重连</span>}
              {!solo && playing && stale && connected && <span className="tag red">连接不稳定</span>}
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

      {/* 建房 / 扫码加入的等待态 */}
      {!view && joinFailed && (
        <div className="plate center">
          <p>未能进入房间，请返回首页重新输入房间号。</p>
          <button type="button" className="btn" disabled={!connected} onClick={() => {
            setErrorMsg(null);
            setJoinFailed(false);
            setShowPortal(!solo);
            emit(SOCKET_EVENTS.ROOM_CREATE, { clientId, playerName: playerNameRef.current.trim() || '船长' });
          }}>返回首页 · 重新建房或加入</button>
        </div>
      )}
      {!view && !joinFailed && (
        <div className="plate center" style={{ padding: '34px 12px' }}>
          <div className="strong">正在创建房间…</div>
          <div className="tiny muted" style={{ marginTop: 6 }}>
            {connected ? '正在分配房间号' : '正在连接服务器'}
          </div>
        </div>
      )}

      {/* 门户页：规则 + 二维码。主机停在这里，队友扫码直接进下面的玩家界面 */}
      {!solo && view && showPortal && view.phase === 'LOBBY' && (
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
          onDifficulty={difficulty => send(SOCKET_EVENTS.DIFFICULTY, { difficulty })}
          onTrain={() => send(SOCKET_EVENTS.TRAIN, { action: 'begin' })}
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
      {view?.training && !showPortal && (
        <TrainingPanel solo={solo} view={view} key={view.training.id + view.training.step}
          send={action => send(SOCKET_EVENTS.TRAIN, { action, id: view.training?.id, step: view.training?.step })} />
      )}
      {view && !showPortal && !view.training && view.phase === 'BRIEFING' && (
        <div className="plate center" style={{ padding: '26px 14px' }}>
          <div className="kicker">赛前简报</div>
          <div className="strong" style={{ fontSize: 19, marginTop: 6 }}>
            {ROLE_META[view.selfRole].title}
          </div>
          <div className="small" style={{ margin: '10px 0', lineHeight: 1.7 }}>
            {ROLE_META[view.selfRole].desc}
          </div>
          <div className="row wrap tiny" style={{ justifyContent: 'center', gap: 6 }}>
            <span className="tag">{DIFFICULTIES[view.difficulty].duration} 秒 · 四幕</span>
            <span className="tag">A 报线索</span>
            <span className="tag">C 查手册</span>
            <span className="tag">B 听令操作</span>
            <span className="tag">船体归零就失败</span>
            {view.route && <span className="tag">{view.route.name} · 加时接力 {view.route.legs.map(leg => ROLE_META[leg.role].code).join(' → ')} · 错过不扣血</span>}
          </div>
          <div className="tiny muted" style={{ marginTop: 12 }}>
            {view.briefingDismissedBy.includes(clientId)
              ? '等队友读完…'
              : '点「开始抢修」确认；全员确认或 3 秒后自动开始'}
          </div>
          <button
            type="button"
            className="btn"
            style={{ marginTop: 12 }}
            disabled={view.briefingDismissedBy.includes(clientId)}
            onClick={dismissBriefing}
          >
            {view.briefingDismissedBy.includes(clientId) ? '✅ 已确认' : '开始抢修'}
          </button>
        </div>
      )}

      {view && !showPortal && view.phase === 'PLAYING' && (
        <RoutePanel view={view} choose={(route, choice) => {
          playLocal('code');
          send(SOCKET_EVENTS.GAME_ROUTE, { id: route.id, step: route.passes.length, choice });
        }} />
      )}

      {solo && playing && view && view.orders && (
        <div className="screen strong small" role="status">{view.orders}</div>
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
          transmit={view.transmit ? rule => { setErrorMsg(null); view.transmit?.(rule); } : undefined}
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
          onRematch={(quick) =>
            emit(SOCKET_EVENTS.ROOM_REMATCH, {
              roomId: view.roomId,
              clientId,
              rotateRoles: true, quick,
            })
          }
          onLeave={solo ? () => send(SOCKET_EVENTS.ROOM_REMATCH, { rotateRoles: false }) : exitToPortal}
        />
      )}

      {/* 底部工具：margin-top:auto 把它压到外壳底部。结算页已有「返回大厅」，不重复放。 */}
      {view && !showPortal && view.phase !== 'RESULT' && (
        <div className="row" style={{ justifyContent: 'center', gap: 8, marginTop: 'auto' }}>
          {!solo && <button type="button" className="btn sm ghost" disabled={!connected || view.phase !== 'LOBBY'} onClick={exitToPortal}>
            退出房间
          </button>}
          <button
            type="button"
            className="btn sm ghost"
            onClick={toggleMute}
            aria-pressed={muted}
            title={muted ? '打开声音' : '静音'}
          >
            {muted ? '🔇 静音' : '🔊 声音'}
          </button>
        </div>
      )}

      {!showPortal && view?.phase === 'LOBBY' && <SoundSettings muted={muted} />}

      <div className="beian">
        <a href="https://beian.miit.gov.cn" target="_blank" rel="noreferrer" />
      </div>
    </Shell>
  );
}
