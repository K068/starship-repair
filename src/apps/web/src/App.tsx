import { useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  ALL_ROLES,
  MANUAL_CATEGORIES,
  SOCKET_EVENTS,
  VALID_ACTIONS_BY_CONTROL_TYPE,
  type ActionType,
  type ClientRoomView,
  type ClientToServerEvents,
  type ManualCategory,
  type PlayerRole,
  type ServerToClientEvents,
  type SfxType,
} from '@starship/shared';
import {
  ACT_NAMES,
  ACTION_LABELS,
  CATEGORY_META,
  COLOR_META,
  CONTROL_TYPE_LABELS,
  ICON_META,
  ROLE_META,
  playSfx,
} from './constants.ts';

type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

interface FeedItem {
  id: number;
  type: SfxType;
  message: string;
  at: string;
}

const STORAGE_CLIENT_ID = 'starship_client_id';
const STORAGE_NAME = 'starship_player_name';
const STORAGE_ROOM_ID = 'starship_room_id';

function getOrCreateClientId(): string {
  const existing = sessionStorage.getItem(STORAGE_CLIENT_ID);
  if (existing) return existing;
  const generated = `cli_${Math.random().toString(36).slice(2, 10)}`;
  sessionStorage.setItem(STORAGE_CLIENT_ID, generated);
  return generated;
}

export default function App() {
  const [clientId] = useState<string>(() => getOrCreateClientId());
  const [playerName, setPlayerName] = useState<string>(
    () => sessionStorage.getItem(STORAGE_NAME) || `船员${clientId.slice(-3)}`,
  );
  const [joinRoomId, setJoinRoomId] = useState<string>(
    () => sessionStorage.getItem(STORAGE_ROOM_ID) || '',
  );
  const [preferredRole, setPreferredRole] = useState<PlayerRole | 'random'>('random');
  const [connected, setConnected] = useState(false);
  const [roomView, setRoomView] = useState<ClientRoomView | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feeds, setFeeds] = useState<FeedItem[]>([]);
  const [syncLocked, setSyncLocked] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [manualTab, setManualTab] = useState<ManualCategory>('engine');

  const socketRef = useRef<TypedSocket | null>(null);
  const playerNameRef = useRef(playerName);
  playerNameRef.current = playerName;

  useEffect(() => {
    sessionStorage.setItem(STORAGE_NAME, playerName);
  }, [playerName]);

  useEffect(() => {
    const socket: TypedSocket = io({
      autoConnect: true,
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      setErrorMsg(null);
      const savedRoomId = sessionStorage.getItem(STORAGE_ROOM_ID);
      if (savedRoomId) {
        socket.emit(SOCKET_EVENTS.ROOM_JOIN, {
          roomId: savedRoomId,
          clientId,
          playerName: playerNameRef.current.trim() || '重连船员',
        });
      }
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on(SOCKET_EVENTS.ROOM_JOINED, ({ roomId }) => {
      sessionStorage.setItem(STORAGE_ROOM_ID, roomId);
      setJoinRoomId(roomId);
      setErrorMsg(null);
    });

    socket.on(SOCKET_EVENTS.GAME_STATE_UPDATE, ({ state }) => {
      setRoomView(state);
      if (state.phase !== 'SYNC_RELEASE') {
        setSyncLocked(false);
      }
    });

    socket.on(SOCKET_EVENTS.GAME_SFX_TRIGGER, (payload) => {
      playSfx(payload.type);
      if (payload.message) {
        const nowLabel = new Date().toLocaleTimeString('zh-CN', { hour12: false });
        setFeeds((prev) => [
          {
            id: Date.now() + Math.random(),
            type: payload.type,
            message: payload.message!,
            at: nowLabel,
          },
          ...prev.slice(0, 2),
        ]);
      }
    });

    socket.on(SOCKET_EVENTS.GAME_ERROR, (err) => {
      setErrorMsg(`[${err.code}] ${err.message}`);
      if (err.code === 'ROOM_NOT_FOUND' || err.code === 'GAME_ALREADY_STARTED') {
        sessionStorage.removeItem(STORAGE_ROOM_ID);
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [clientId]);

  const selfPlayer = useMemo(
    () => roomView?.players.find((p) => p.clientId === clientId) ?? null,
    [roomView, clientId],
  );
  const isHost = selfPlayer?.isHost ?? false;

  const createRoom = () => {
    setErrorMsg(null);
    socketRef.current?.emit(SOCKET_EVENTS.ROOM_CREATE, {
      clientId,
      playerName: playerName.trim() || '船长',
      preferredRole: preferredRole === 'random' ? undefined : preferredRole,
    });
  };

  const joinRoom = () => {
    setErrorMsg(null);
    const code = joinRoomId.trim().toUpperCase();
    if (!code) {
      setErrorMsg('请输入 4 位房间号');
      return;
    }
    socketRef.current?.emit(SOCKET_EVENTS.ROOM_JOIN, {
      roomId: code,
      clientId,
      playerName: playerName.trim() || '船员',
      preferredRole: preferredRole === 'random' ? undefined : preferredRole,
    });
  };

  const selectLobbyRole = (role: PlayerRole | 'random') => {
    if (!roomView) return;
    setErrorMsg(null);
    socketRef.current?.emit(SOCKET_EVENTS.ROOM_SELECT_ROLE, {
      roomId: roomView.roomId,
      clientId,
      role,
    });
  };

  const leaveRoomLocal = () => {
    sessionStorage.removeItem(STORAGE_ROOM_ID);
    setRoomView(null);
    setFeeds([]);
    setSyncLocked(false);
    socketRef.current?.disconnect();
    socketRef.current?.connect();
  };

  const toggleReconnectTest = () => {
    const sock = socketRef.current;
    if (!sock) return;
    if (sock.connected) {
      sock.disconnect();
    } else {
      sock.connect();
    }
  };

  const operateControl = (controlId: string, actionType: ActionType) => {
    if (!roomView) return;
    socketRef.current?.emit(SOCKET_EVENTS.GAME_OPERATE_CONTROL, {
      roomId: roomView.roomId,
      clientId,
      controlId,
      actionType,
    });
  };

  const radarDenoise = () => {
    if (!roomView) return;
    socketRef.current?.emit(SOCKET_EVENTS.GAME_RADAR_DENOISE, {
      roomId: roomView.roomId,
      clientId,
    });
  };

  const radarStabilize = () => {
    if (!roomView) return;
    socketRef.current?.emit(SOCKET_EVENTS.GAME_RADAR_STABILIZE, {
      roomId: roomView.roomId,
      clientId,
    });
  };

  const manualCrank = () => {
    if (!roomView) return;
    socketRef.current?.emit(SOCKET_EVENTS.GAME_MANUAL_CRANK, {
      roomId: roomView.roomId,
      clientId,
    });
  };

  const calibrateAdjust = (delta: number) => {
    if (!roomView) return;
    socketRef.current?.emit(SOCKET_EVENTS.GAME_CALIBRATE_ADJUST, {
      roomId: roomView.roomId,
      clientId,
      delta,
    });
  };

  const startSyncHold = () => {
    if (!roomView) return;
    socketRef.current?.emit(SOCKET_EVENTS.GAME_SYNC_HOLD_START, {
      roomId: roomView.roomId,
      clientId,
    });
  };

  const endSyncHold = () => {
    if (!roomView) return;
    setSyncLocked(false);
    socketRef.current?.emit(SOCKET_EVENTS.GAME_SYNC_HOLD_END, {
      roomId: roomView.roomId,
      clientId,
    });
  };

  const toggleSyncLock = () => {
    if (!roomView) return;
    if (syncLocked) {
      endSyncHold();
    } else {
      setSyncLocked(true);
      startSyncHold();
    }
  };

  const blackoutRemainingSec =
    roomView?.isManualBlackout && roomView.manualBlackoutUntil
      ? Math.max(1, Math.ceil((roomView.manualBlackoutUntil - roomView.serverNow) / 1000))
      : 0;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Status Bar */}
      <header className="border-b border-slate-800 bg-slate-900/90 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2.5">
          <span
            className={`inline-block w-2.5 h-2.5 rounded-full ${
              connected ? 'bg-emerald-400' : 'bg-rose-500 animate-pulse'
            }`}
          />
          <span className="font-bold text-sm text-amber-400">星际破船抢修队 · 联机测试台</span>
          <span className="font-mono text-slate-400">ID:{clientId.slice(-6)}</span>
          {roomView && (
            <span className="px-2 py-0.5 rounded bg-slate-800 font-mono text-amber-300">
              房间 {roomView.roomId}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleReconnectTest}
            className="px-2.5 py-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
          >
            {connected ? '模拟断线' : '点击重连'}
          </button>
          {roomView && (
            <button
              type="button"
              onClick={leaveRoomLocal}
              className="px-2.5 py-1 rounded border border-rose-800 bg-rose-950/60 hover:bg-rose-900/60 text-rose-200 cursor-pointer"
            >
              退出房间
            </button>
          )}
        </div>
      </header>

      {/* Error & Live SFX/Bot Shoutout Banner */}
      <div className="max-w-3xl w-full mx-auto px-4 pt-3 space-y-2">
        {errorMsg && (
          <div className="rounded-lg border border-rose-500/60 bg-rose-950/80 px-3 py-2 text-xs text-rose-200 flex items-center justify-between">
            <span>⚠️ {errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-rose-300 underline ml-3 cursor-pointer"
            >
              关闭
            </button>
          </div>
        )}
        {feeds.length > 0 && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 space-y-1">
            {feeds.map((item, idx) => (
              <div
                key={item.id}
                className={`text-xs font-mono ${idx === 0 ? 'text-amber-300 font-semibold' : 'text-slate-400'}`}
              >
                <span className="text-slate-500 mr-1.5">[{item.at}]</span>
                {item.message}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Main Workspace */}
      <main className="flex-1 max-w-3xl w-full mx-auto p-4 space-y-4">
        {/* 1. HOME SCREEN */}
        {!roomView && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 space-y-5 mt-4">
            <div>
              <h1 className="text-xl font-bold">拼夕夕号 · 登船大厅</h1>
              <p className="text-xs text-slate-400 mt-1">
                每个浏览器标签页使用独立的 <code className="text-amber-300">sessionStorage</code>{' '}
                身份，可开 3 个标签页自测三人局，也可在局内点击「添加 AI 补位」单人试玩。
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-slate-400 block">你的船员昵称</label>
              <input
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                maxLength={20}
                placeholder="输入昵称"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-slate-400 block">
                首选角色（不指定则随机分配，进房后也可在大厅切换）
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() => setPreferredRole('random')}
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold cursor-pointer text-left ${
                    preferredRole === 'random'
                      ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                      : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div>🎲 随机分配</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">默认选项</div>
                </button>
                {ALL_ROLES.map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => setPreferredRole(role)}
                    className={`rounded-xl border px-3 py-2 text-xs font-semibold cursor-pointer text-left ${
                      preferredRole === role
                        ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                        : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div>{ROLE_META[role].short}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {role === 'radar' ? '看故障/密报' : role === 'operator' ? '按 8 个开关' : '查动态手册'}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                disabled={!connected}
                onClick={createRoom}
                className="rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold py-3 px-4 text-sm cursor-pointer"
              >
                🚀 创建新房间（房主）
              </button>

              <div className="flex gap-2">
                <input
                  value={joinRoomId}
                  onChange={(e) => setJoinRoomId(e.target.value.toUpperCase())}
                  maxLength={4}
                  placeholder="4位房间号"
                  className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-mono uppercase focus:outline-none focus:border-sky-400"
                />
                <button
                  type="button"
                  disabled={!connected}
                  onClick={joinRoom}
                  className="rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 font-bold px-4 text-sm cursor-pointer"
                >
                  加入
                </button>
              </div>
            </div>
          </section>
        )}

        {/* 2. LOBBY SCREEN */}
        {roomView && roomView.phase === 'LOBBY' && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
              <div>
                <div className="text-xs text-slate-400">房间号（发给队友或其它标签页加入）</div>
                <div className="text-3xl font-black font-mono tracking-widest text-amber-400">
                  {roomView.roomId}
                </div>
              </div>
              <div className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${ROLE_META[roomView.selfRole].badgeClass}`}>
                你的本局角色：{ROLE_META[roomView.selfRole].title}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>自由切换本局角色（可与 AI 机器人自动互换）</span>
                <button
                  type="button"
                  onClick={() => selectLobbyRole('random')}
                  className="text-amber-300 hover:text-amber-200 underline cursor-pointer"
                >
                  🎲 随机换一个
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {ALL_ROLES.map((role) => {
                  const occupant = roomView.players.find(
                    (p) => p.clientId !== clientId && p.role === role,
                  );
                  const isMine = roomView.selfRole === role;
                  const takenByHuman = Boolean(occupant && !occupant.isBot);
                  return (
                    <button
                      key={role}
                      type="button"
                      disabled={isMine || takenByHuman}
                      onClick={() => selectLobbyRole(role)}
                      className={`rounded-xl border p-3 text-left transition ${
                        isMine
                          ? 'border-amber-400 bg-amber-500/15 text-amber-100'
                          : takenByHuman
                            ? 'border-slate-800 bg-slate-950/40 text-slate-500 opacity-60 cursor-not-allowed'
                            : 'border-slate-700 bg-slate-950/80 hover:border-amber-400/70 text-slate-200 cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs font-bold">
                        <span>{ROLE_META[role].title}</span>
                        <span className="text-[11px] font-normal">
                          {isMine
                            ? '当前角色'
                            : occupant
                              ? occupant.isBot
                                ? `与 ${occupant.name} 互换`
                                : `被 ${occupant.name} 占用`
                              : '空闲可选'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1 leading-snug">
                        {ROLE_META[role].desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs text-slate-400">
                船员列表（{roomView.players.length} / 3）
              </div>
              <div className="grid gap-2">
                {roomView.players.map((player) => (
                  <div
                    key={player.clientId}
                    className="rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 flex items-center justify-between"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm">{player.name}</span>
                      {player.clientId === clientId && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                          我
                        </span>
                      )}
                      {player.isHost && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                          房主
                        </span>
                      )}
                      {player.isBot && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300">
                          AI 机器人
                        </span>
                      )}
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded border ${ROLE_META[player.role].badgeClass}`}
                      >
                        {ROLE_META[player.role].short}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className={player.isConnected ? 'text-emerald-400' : 'text-rose-400'}>
                        {player.isConnected ? '在线' : '离线'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded font-semibold ${
                          player.isReady
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {player.isReady ? '已准备' : '未准备'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-2.5 pt-2">
              <button
                type="button"
                onClick={() =>
                  socketRef.current?.emit(SOCKET_EVENTS.ROOM_TOGGLE_READY, {
                    roomId: roomView.roomId,
                    clientId,
                  })
                }
                className={`rounded-xl px-4 py-2.5 text-sm font-bold cursor-pointer ${
                  selfPlayer?.isReady
                    ? 'bg-slate-700 hover:bg-slate-600 text-slate-100'
                    : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                }`}
              >
                {selfPlayer?.isReady ? '取消准备' : '✅ 准备就绪'}
              </button>

              {isHost && (
                <>
                  <button
                    type="button"
                    disabled={roomView.players.length >= 3}
                    onClick={() =>
                      socketRef.current?.emit(SOCKET_EVENTS.ROOM_ADD_BOT, {
                        roomId: roomView.roomId,
                        clientId,
                      })
                    }
                    className="rounded-xl border border-violet-500/50 bg-violet-950/60 hover:bg-violet-900/60 disabled:opacity-40 px-3.5 py-2.5 text-sm text-violet-200 cursor-pointer"
                  >
                    🤖 + 添加 AI 补位
                  </button>
                  <button
                    type="button"
                    disabled={!roomView.players.some((p) => p.isBot)}
                    onClick={() =>
                      socketRef.current?.emit(SOCKET_EVENTS.ROOM_REMOVE_BOT, {
                        roomId: roomView.roomId,
                        clientId,
                      })
                    }
                    className="rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 px-3.5 py-2.5 text-sm text-slate-200 cursor-pointer"
                  >
                    - 移除 AI
                  </button>
                  <button
                    type="button"
                    disabled={
                      roomView.players.length < 3 || !roomView.players.every((p) => p.isReady)
                    }
                    onClick={() =>
                      socketRef.current?.emit(SOCKET_EVENTS.ROOM_START_GAME, {
                        roomId: roomView.roomId,
                        clientId,
                      })
                    }
                    className="ml-auto rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-black px-5 py-2.5 text-sm cursor-pointer"
                  >
                    🚀 点火起飞（开始）
                  </button>
                </>
              )}
            </div>
          </section>
        )}

        {/* 3. PLAYING & SYNC_RELEASE SCREEN */}
        {roomView && (roomView.phase === 'PLAYING' || roomView.phase === 'SYNC_RELEASE') && (
          <section className="space-y-4">
            {/* Shared HUD */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-lg bg-slate-800 text-xs font-bold text-amber-300">
                    {ACT_NAMES[roomView.act]}
                  </span>
                  <span
                    className={`px-2.5 py-1 rounded-lg border text-xs font-bold ${ROLE_META[roomView.selfRole].badgeClass}`}
                  >
                    {ROLE_META[roomView.selfRole].title}
                  </span>
                  <span className="px-2 py-1 rounded-lg bg-slate-800/80 text-xs font-mono text-orange-300">
                    🔥 连击 x{roomView.comboCount}
                  </span>
                  {roomView.overclockLevel > 0 && (
                    <span className="px-2 py-1 rounded-lg bg-violet-500/20 border border-violet-400/40 text-xs font-mono text-violet-200">
                      ⚡ 超频 Lv.{roomView.overclockLevel}
                    </span>
                  )}
                </div>
                <div
                  className={`text-2xl font-black font-mono ${
                    roomView.remainingSec <= 25 ? 'text-rose-400 animate-pulse' : 'text-slate-100'
                  }`}
                >
                  {roomView.remainingSec}s
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-slate-400">🛡️ 船体耐久</span>
                    <span className="font-mono font-bold">{roomView.shipHealth}%</span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        roomView.shipHealth <= 30 ? 'bg-rose-500' : 'bg-emerald-400'
                      }`}
                      style={{ width: `${roomView.shipHealth}%` }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-slate-400">⚡ 共享电力（低于 30% 手册黑屏）</span>
                    <span className="font-mono font-bold">{roomView.sharedPower}%</span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        roomView.sharedPower < 30 ? 'bg-rose-500 animate-pulse' : 'bg-amber-400'
                      }`}
                      style={{ width: `${roomView.sharedPower}%` }}
                    />
                  </div>
                </div>
              </div>

              {roomView.activeDisrupt && (
                <div className="rounded-lg border border-rose-500/60 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
                  <strong className="mr-1.5">👾 AI 捣乱 [{roomView.activeDisrupt.label}]：</strong>
                  {roomView.activeDisrupt.description}
                </div>
              )}
            </div>

            {/* SYNC_RELEASE Urgent Panel */}
            {roomView.phase === 'SYNC_RELEASE' && roomView.syncWindow && (
              <div className="rounded-2xl border-2 border-rose-500 bg-rose-950/50 p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-black text-rose-200">
                      {roomView.syncWindow.isFinalWarp
                        ? '🚀 终极曲速点火！全员同时长按！'
                        : `🆘 紧急同步泄压 #${roomView.syncWindow.syncIndex}`}
                    </h2>
                    <p className="text-xs text-rose-300 mt-0.5">
                      当前按住人数：{roomView.syncWindow.holdingPlayerIds.length} / 3 · 剩余窗口{' '}
                      {Math.max(
                        0,
                        Math.ceil((roomView.syncWindow.deadlineAt - roomView.serverNow) / 1000),
                      )}
                      s
                    </p>
                  </div>
                  <div className="text-xl font-black font-mono text-amber-300">
                    {Math.round(roomView.syncWindow.progress * 100)}%
                  </div>
                </div>

                <div className="h-3 rounded-full bg-slate-900 overflow-hidden border border-rose-500/40">
                  <div
                    className="h-full bg-amber-400 transition-all"
                    style={{ width: `${Math.round(roomView.syncWindow.progress * 100)}%` }}
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  {roomView.players.map((p) => (
                    <span
                      key={p.clientId}
                      className={`text-xs px-2.5 py-1 rounded-full border ${
                        roomView.syncWindow!.holdingPlayerIds.includes(p.clientId)
                          ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                          : 'bg-slate-900 border-slate-700 text-slate-400'
                      }`}
                    >
                      {p.name}：{roomView.syncWindow!.holdingPlayerIds.includes(p.clientId) ? '按住中' : '未按住'}
                    </span>
                  ))}
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onPointerDown={startSyncHold}
                    onPointerUp={endSyncHold}
                    onPointerLeave={endSyncHold}
                    onPointerCancel={endSyncHold}
                    className={`flex-1 min-w-[200px] py-4 rounded-xl font-black text-base select-none cursor-pointer transition ${
                      selfPlayer?.isHoldingSync
                        ? 'bg-emerald-500 text-slate-950 scale-[0.99]'
                        : 'bg-rose-500 hover:bg-rose-400 text-white'
                    }`}
                  >
                    {selfPlayer?.isHoldingSync ? '⚡ 正在充能（保持按住）' : '👇 按住我不要松手！'}
                  </button>
                  <button
                    type="button"
                    onClick={toggleSyncLock}
                    className={`px-4 py-3 rounded-xl border text-xs font-semibold cursor-pointer ${
                      syncLocked
                        ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                        : 'border-slate-600 bg-slate-900 text-slate-300'
                    }`}
                  >
                    {syncLocked ? '🔓 解除锁定长按' : '🔒 锁定长按（单人多标签测试）'}
                  </button>
                </div>
              </div>
            )}

            {/* ROLE A: RADAR */}
            {roomView.phase === 'PLAYING' && roomView.selfRole === 'radar' && (
              <div className="space-y-3">
                {roomView.radarAlerts.length > 0 && (
                  <div className="rounded-2xl border-2 border-rose-500 bg-rose-950/70 p-4 space-y-2">
                    <div className="text-xs font-bold uppercase tracking-wider text-rose-300">
                      🕵️ 雷达绝密防篡改警报（仅你可见，手册员 C 不知情！）
                    </div>
                    {roomView.radarAlerts.map((alert) => (
                      <div key={alert.id} className="text-sm font-bold text-rose-100">
                        {alert.message}
                      </div>
                    ))}
                  </div>
                )}

                {roomView.radarNoiseLevel > 0 && (
                  <div className="rounded-2xl border-2 border-amber-400 bg-amber-950/70 p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-black text-amber-200">
                        📡 雷达遭受电磁雪花干扰（当前干扰度：{roomView.radarNoiseLevel}%）
                      </div>
                      <div className="text-xs text-amber-300 mt-0.5">
                        干扰度 ≥ 50% 时图标与波纹颜色会被遮蔽，快连续点击去噪！
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={radarDenoise}
                      className="rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black px-4 py-2.5 text-sm cursor-pointer active:scale-95"
                    >
                      🧹 狂点去噪（-25%）
                    </button>
                  </div>
                )}

                <div className="rounded-2xl border border-cyan-500/40 bg-slate-900/80 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-cyan-300 font-bold">
                      📡 实时故障雷达（请向手册员 C 口述【分舱 + 图标 + 颜色 + 仪表】）
                    </div>
                    {(() => {
                      const cdLeft = roomView.radarStabilizeCooldownUntil
                        ? Math.max(
                            0,
                            Math.ceil((roomView.radarStabilizeCooldownUntil - roomView.serverNow) / 1000),
                          )
                        : 0;
                      const disabled =
                        cdLeft > 0 ||
                        roomView.sharedPower < 20 ||
                        roomView.activeCrises.length === 0;
                      return (
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={radarStabilize}
                          className="rounded-lg border border-cyan-400/50 bg-cyan-950/70 hover:bg-cyan-900/70 disabled:opacity-40 px-3 py-1.5 text-xs font-bold text-cyan-200 cursor-pointer"
                        >
                          {cdLeft > 0
                            ? `🛡️ 紧急稳压冷却 (${cdLeft}s)`
                            : '🛡️ 紧急稳压（全故障 +4s / 耗电20%）'}
                        </button>
                      );
                    })()}
                  </div>

                  {roomView.activeCrises.length > 0 ? (
                    <div className="space-y-3">
                      {roomView.activeCrises.map((crisis) => {
                        const isMasked = roomView.radarNoiseLevel >= 50;
                        const remainSec = Math.max(
                          0,
                          Math.ceil((crisis.deadlineAt - roomView.serverNow) / 1000),
                        );
                        if (crisis.kind === 'calibration' && crisis.calibration) {
                          const cal = crisis.calibration;
                          return (
                            <div
                              key={crisis.crisisId}
                              className="rounded-xl border-2 border-sky-400/60 bg-slate-950/90 p-4 space-y-3"
                            >
                              <div className="flex items-center justify-between">
                                <div className="text-sm font-black text-sky-300">
                                  🎛️ 双人盲调校准（操作手 B 看不到数值，快喊左/右！）
                                </div>
                                <span className="font-mono font-black text-lg text-rose-400">
                                  {remainSec}s
                                </span>
                              </div>
                              <div className="relative h-7 rounded-lg bg-slate-900 border border-slate-700 overflow-hidden">
                                <div
                                  className="absolute top-0 bottom-0 bg-emerald-500/35 border-x border-emerald-400"
                                  style={{
                                    left: `${cal.targetMin}%`,
                                    width: `${cal.targetMax - cal.targetMin}%`,
                                  }}
                                />
                                <div
                                  className={`absolute top-0 bottom-0 w-2 -ml-1 transition-all ${
                                    cal.inZone ? 'bg-emerald-300' : 'bg-amber-400'
                                  }`}
                                  style={{ left: `${cal.currentValue}%` }}
                                />
                              </div>
                              <div className="flex flex-wrap items-center justify-between text-xs font-mono">
                                <span>
                                  当前值：<strong className="text-amber-300">{cal.currentValue}</strong> ·
                                  目标绿区：<strong className="text-emerald-300">{cal.targetMin} ~ {cal.targetMax}</strong>
                                </span>
                                <span className={cal.inZone ? 'text-emerald-300 font-bold' : 'text-amber-300'}>
                                  {cal.inZone
                                    ? `✅ 已入区！稳住 (${Math.round(cal.progress * 100)}%)`
                                    : cal.currentValue < cal.targetMin
                                      ? '👉 偏低，喊操作手往右 (+)'
                                      : '👈 偏高，喊操作手往左 (-)'}
                                </span>
                              </div>
                            </div>
                          );
                        }

                        return (
                          <div
                            key={crisis.crisisId}
                            className="rounded-xl border border-slate-800 bg-slate-950/90 p-4 space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="flex items-center gap-3">
                                <span className="text-4xl">
                                  {isMasked ? '📺' : ICON_META[crisis.visualCue.icon].emoji}
                                </span>
                                <div>
                                  <div className="text-base font-black flex flex-wrap items-center gap-2">
                                    <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-cyan-200">
                                      {CATEGORY_META[crisis.category].emoji} {CATEGORY_META[crisis.category].label}
                                    </span>
                                    <span
                                      className={`text-xs px-2 py-0.5 rounded font-bold ${
                                        isMasked
                                          ? 'bg-slate-700 text-slate-300'
                                          : COLOR_META[crisis.visualCue.waveColor].badgeClass
                                      }`}
                                    >
                                      {isMasked
                                        ? '信号雪花遮蔽'
                                        : `${COLOR_META[crisis.visualCue.waveColor].label}波纹`}
                                    </span>
                                    <span>
                                      {isMasked ? '???' : `${ICON_META[crisis.visualCue.icon].label}警报`}
                                    </span>
                                  </div>
                                  <div className="text-xs text-slate-300 font-mono mt-0.5">
                                    仪表：{isMasked ? '???' : crisis.visualCue.gaugeLabel} ·
                                    当前血量 {roomView.shipHealth}% / 电力 {roomView.sharedPower}%
                                  </div>
                                </div>
                              </div>
                              <div className="text-right">
                                <div className="text-xs text-slate-400">故障倒计时</div>
                                <div className="text-2xl font-black font-mono text-rose-400">
                                  {remainSec}s
                                </div>
                              </div>
                            </div>
                            <div className="rounded-lg bg-slate-900/90 border border-slate-800 px-3 py-2 flex items-center justify-between text-xs">
                              <span>
                                修复进度：第 {crisis.currentStepIndex} / {crisis.totalSteps} 步
                              </span>
                              <span className="text-rose-300">超时惩罚：-{crisis.damageOnFail}% 船体</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-6 text-center text-sm text-slate-400">
                      雷达扫描中，下一波故障即将到达…
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ROLE B: OPERATOR */}
            {roomView.phase === 'PLAYING' && roomView.selfRole === 'operator' && (
              <div className="space-y-3">
                {roomView.operatorCalibration && (
                  <div className="rounded-2xl border-2 border-sky-400 bg-sky-950/50 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-sm font-black text-sky-200">
                          🎛️ {roomView.operatorCalibration.label}（你看不到目标值，听雷达员 A 喊左/右！）
                        </div>
                        <div className="text-xs text-sky-300 mt-0.5">
                          剩余时间{' '}
                          {Math.max(
                            0,
                            Math.ceil((roomView.operatorCalibration.deadlineAt - roomView.serverNow) / 1000),
                          )}
                          s · {roomView.operatorCalibration.inZone ? '✅ 雷达反馈：已入区，停住别动！' : '⏳ 尚未校准到位'}
                        </div>
                      </div>
                      <div className="text-lg font-black font-mono text-amber-300">
                        {Math.round(roomView.operatorCalibration.progress * 100)}%
                      </div>
                    </div>
                    <div className="h-2.5 rounded-full bg-slate-900 overflow-hidden">
                      <div
                        className="h-full bg-emerald-400 transition-all"
                        style={{ width: `${Math.round(roomView.operatorCalibration.progress * 100)}%` }}
                      />
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      {[-10, -3, 3, 10].map((delta) => (
                        <button
                          key={delta}
                          type="button"
                          onClick={() => calibrateAdjust(delta)}
                          className="rounded-xl border border-sky-400/50 bg-slate-900 hover:bg-slate-800 py-2.5 text-sm font-black text-sky-200 cursor-pointer active:scale-95"
                        >
                          {delta > 0 ? `+${delta} 往右` : `${delta} 往左`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="rounded-2xl border border-amber-500/40 bg-slate-900/80 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="text-xs text-amber-300 font-bold">
                      🎛️ 8 键工业控制台（按队友指挥执行；前 4 个为第一排）
                    </div>
                    <div className="text-[11px] text-slate-400">按错：-25% 电力，-5% 船体</div>
                  </div>
                  <div className="space-y-3">
                    {[
                      { label: '第一排（1~4 号位）', items: roomView.panelControls.slice(0, 4) },
                      { label: '第二排（5~8 号位）', items: roomView.panelControls.slice(4, 8) },
                    ].map((row) => (
                      <div key={row.label} className="space-y-1.5">
                        <div className="text-[11px] font-mono text-slate-400">{row.label}</div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          {row.items.map((ctrl) => {
                            const color = COLOR_META[ctrl.color];
                            const icon = ICON_META[ctrl.icon];
                            const validActions = VALID_ACTIONS_BY_CONTROL_TYPE[ctrl.controlType];
                            return (
                              <div
                                key={ctrl.id}
                                className={`rounded-xl border-2 p-3 flex flex-col justify-between gap-2.5 ${color.cardClass}`}
                              >
                                <div className="flex items-center justify-between">
                                  <span className="text-2xl">{icon.emoji}</span>
                                  <span className={`text-[11px] px-1.5 py-0.5 rounded font-bold ${color.badgeClass}`}>
                                    {color.label}
                                  </span>
                                </div>
                                <div className="text-xs text-slate-200 font-semibold">
                                  {icon.label} · {CONTROL_TYPE_LABELS[ctrl.controlType]}
                                </div>
                                <div className="flex flex-col gap-1.5">
                                  {validActions.map((act) => (
                                    <button
                                      key={act}
                                      type="button"
                                      onClick={() => operateControl(ctrl.id, act)}
                                      className="w-full rounded-lg bg-slate-950/80 hover:bg-slate-900 border border-slate-700 py-1.5 text-xs font-bold text-slate-100 cursor-pointer active:scale-95"
                                    >
                                      {ACTION_LABELS[act]}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* ROLE C: MANUAL */}
            {roomView.phase === 'PLAYING' && roomView.selfRole === 'manual' && (
              <div className="relative rounded-2xl border border-emerald-500/40 bg-slate-900/80 p-4 space-y-3 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-emerald-300 font-bold">
                    📖 拼夕夕号应急维修手册（共 9 条规则，按分舱翻页查找）
                  </div>
                  <div className="flex gap-1.5">
                    {MANUAL_CATEGORIES.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setManualTab(cat)}
                        className={`px-3 py-1 rounded-lg text-xs font-bold cursor-pointer border ${
                          manualTab === cat
                            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                            : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {CATEGORY_META[cat].emoji} {CATEGORY_META[cat].label}
                      </button>
                    ))}
                  </div>
                </div>

                {roomView.isManualBlackout && (
                  <div className="absolute inset-0 z-20 bg-slate-950/95 flex flex-col items-center justify-center p-6 text-center space-y-4">
                    <div className="text-4xl">🔌</div>
                    <div className="text-lg font-black text-rose-400">电力跌破 30% · 手册断电黑屏！</div>
                    <div className="text-sm text-slate-300 font-mono">
                      预计 {blackoutRemainingSec} 秒后自动恢复（可手摇提前通电）
                    </div>
                    <button
                      type="button"
                      onClick={manualCrank}
                      className="rounded-2xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black px-6 py-3.5 text-sm cursor-pointer active:scale-95"
                    >
                      ⚡ 狂点手摇发电！（-0.6s 黑屏 / +4% 电力）
                    </button>
                  </div>
                )}

                <div className="grid sm:grid-cols-1 gap-3">
                  {roomView.manualRules
                    .filter((rule) => rule.category === manualTab)
                    .map((rule) => (
                      <div
                        key={rule.ruleId}
                        className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-mono font-bold text-amber-300">
                            {rule.title}
                          </span>
                          <span className="text-slate-200 font-semibold">
                            {ICON_META[rule.visualCue.icon].emoji}{' '}
                            {COLOR_META[rule.visualCue.waveColor].label}波 ·{' '}
                            {ICON_META[rule.visualCue.icon].label} ·{' '}
                            {rule.visualCue.gaugeLabel}
                          </span>
                        </div>

                        {rule.condition ? (
                          <div className="space-y-2 text-xs">
                            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-2 space-y-1.5">
                              <div className="text-emerald-300 font-semibold">
                                ✅ 若「{rule.condition.description}」：
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {rule.steps.map((step, idx) => (
                                  <div
                                    key={`${rule.ruleId}_t_${idx}`}
                                    className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 flex items-center gap-1"
                                  >
                                    <span className="text-slate-400 font-mono">{idx + 1}.</span>
                                    <span>{ICON_META[step.icon].emoji}</span>
                                    <span className="font-semibold">
                                      {COLOR_META[step.color].label}
                                      {ICON_META[step.icon].label}
                                    </span>
                                    <span className="text-amber-300">
                                      [{ACTION_LABELS[step.actionType]}]
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                            <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-2 space-y-1.5">
                              <div className="text-amber-300 font-semibold">❌ 否则：</div>
                              <div className="flex flex-wrap gap-1.5">
                                {rule.condition.altSteps.map((step, idx) => (
                                  <div
                                    key={`${rule.ruleId}_f_${idx}`}
                                    className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 flex items-center gap-1"
                                  >
                                    <span className="text-slate-400 font-mono">{idx + 1}.</span>
                                    <span>{ICON_META[step.icon].emoji}</span>
                                    <span className="font-semibold">
                                      {COLOR_META[step.color].label}
                                      {ICON_META[step.icon].label}
                                    </span>
                                    <span className="text-amber-300">
                                      [{ACTION_LABELS[step.actionType]}]
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {rule.steps.map((step, idx) => (
                              <div
                                key={`${rule.ruleId}_${idx}`}
                                className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs flex items-center gap-1"
                              >
                                <span className="text-slate-400 font-mono">{idx + 1}.</span>
                                <span>{ICON_META[step.icon].emoji}</span>
                                <span className="font-semibold">
                                  {COLOR_META[step.color].label}
                                  {ICON_META[step.icon].label}
                                </span>
                                <span className="text-amber-300">
                                  [{ACTION_LABELS[step.actionType]}]
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* 4. RESULT SCREEN */}
        {roomView && roomView.phase === 'RESULT' && roomView.result && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 space-y-5">
            <div
              className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 ${
                roomView.result.victory
                  ? 'border-emerald-500/50 bg-emerald-950/40'
                  : 'border-rose-500/50 bg-rose-950/40'
              }`}
            >
              <div>
                <div className="text-xl font-black">
                  {roomView.result.victory ? '🎉 曲速跃迁成功！' : '💥 拼夕夕号原地爆炸！'}
                </div>
                <div className="text-xs text-slate-300 mt-1">{roomView.result.reason}</div>
              </div>
              <div className="text-right">
                <div className="text-3xl font-black text-amber-400 font-mono">
                  评级 {roomView.result.rating}
                </div>
                <div className="text-xs text-slate-400 font-mono">
                  剩余血量 {roomView.result.finalHealth}% · 耗时 {roomView.result.elapsedSec}s
                </div>
              </div>
            </div>

            {/* AI Battle Report */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-amber-300 uppercase tracking-wider">
                  🤖 AI 毒舌塑料友谊战报
                </span>
                {roomView.result.report && (
                  <span className="text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                    来源：{roomView.result.report.generatedBy}
                  </span>
                )}
              </div>

              {roomView.result.reportStatus === 'pending' || !roomView.result.report ? (
                <div className="py-4 text-center text-sm text-slate-400 animate-pulse">
                  AI 船长正在翻看监控录像写吐槽（4 秒超时自动兜底）…
                </div>
              ) : (
                <div className="space-y-3">
                  <div>
                    <div className="text-lg font-black text-slate-100">
                      “{roomView.result.report.headline}”
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {roomView.result.report.shipFate}
                    </div>
                  </div>
                  <div className="grid sm:grid-cols-3 gap-2.5">
                    {roomView.result.report.awards.map((award) => (
                      <div
                        key={`${award.role}_${award.playerName}`}
                        className="rounded-xl border border-slate-800 bg-slate-900 p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-slate-200">{award.playerName}</span>
                          <span className="text-slate-400">{ROLE_META[award.role].short}</span>
                        </div>
                        <div className="text-sm font-black text-amber-300">{award.title}</div>
                        <p className="text-xs text-slate-400 leading-relaxed">{award.roast}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Action Logs Toggle */}
            <div>
              <button
                type="button"
                onClick={() => setShowLogs((prev) => !prev)}
                className="text-xs text-slate-400 hover:text-slate-200 underline cursor-pointer"
              >
                {showLogs ? '收起对局操作日志' : `查看对局操作日志（${roomView.actionLogs.length} 条）`}
              </button>
              {showLogs && (
                <div className="mt-2 max-h-44 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 space-y-1 text-[11px] font-mono text-slate-400">
                  {roomView.actionLogs.map((log) => (
                    <div key={log.id}>
                      [{log.elapsedSec}s] {log.actorName ? `${log.actorName}: ` : ''}
                      {log.detail}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-3 pt-1">
              {isHost && (
                <button
                  type="button"
                  onClick={() =>
                    socketRef.current?.emit(SOCKET_EVENTS.ROOM_REMATCH, {
                      roomId: roomView.roomId,
                      clientId,
                      rotateRoles: true,
                    })
                  }
                  className="rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black px-5 py-2.5 text-sm cursor-pointer"
                >
                  🔄 再来一局（强制轮岗）
                </button>
              )}
              <button
                type="button"
                onClick={leaveRoomLocal}
                className="rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2.5 text-sm text-slate-200 cursor-pointer"
              >
                返回大厅首页
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
