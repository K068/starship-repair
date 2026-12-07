import { useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  SOCKET_EVENTS,
  VALID_ACTIONS_BY_CONTROL_TYPE,
  type ActionType,
  type ClientRoomView,
  type ClientToServerEvents,
  type ServerToClientEvents,
  type SfxType,
} from '@starship/shared';
import {
  ACT_NAMES,
  ACTION_LABELS,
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
  const [connected, setConnected] = useState(false);
  const [roomView, setRoomView] = useState<ClientRoomView | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feeds, setFeeds] = useState<FeedItem[]>([]);
  const [syncLocked, setSyncLocked] = useState(false);
  const [showLogs, setShowLogs] = useState(false);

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
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 rounded-lg bg-slate-800 text-xs font-bold text-amber-300">
                    {ACT_NAMES[roomView.act]}
                  </span>
                  <span
                    className={`px-2.5 py-1 rounded-lg border text-xs font-bold ${ROLE_META[roomView.selfRole].badgeClass}`}
                  >
                    {ROLE_META[roomView.selfRole].title}
                  </span>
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
                      🕵️ 雷达绝密防篡改警报（仅你可见）
                    </div>
                    {roomView.radarAlerts.map((alert) => (
                      <div key={alert.id} className="text-sm font-bold text-rose-100">
                        {alert.message}
                      </div>
                    ))}
                  </div>
                )}

                <div className="rounded-2xl border border-cyan-500/40 bg-slate-900/80 p-5">
                  <div className="text-xs text-cyan-300 font-bold mb-3">
                    📡 实时故障雷达（口述图标/颜色与规则编号给手册员 C）
                  </div>
                  {roomView.activeCrisis ? (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <span className="text-4xl">
                            {ICON_META[roomView.activeCrisis.visualCue.icon].emoji}
                          </span>
                          <div>
                            <div className="text-lg font-black flex items-center gap-2">
                              <span
                                className={`text-xs px-2 py-0.5 rounded font-bold ${
                                  COLOR_META[roomView.activeCrisis.visualCue.waveColor].badgeClass
                                }`}
                              >
                                {COLOR_META[roomView.activeCrisis.visualCue.waveColor].label}波纹
                              </span>
                              <span>
                                {ICON_META[roomView.activeCrisis.visualCue.icon].label}警报
                              </span>
                            </div>
                            <div className="text-xs text-slate-300 font-mono mt-0.5">
                              仪表：{roomView.activeCrisis.visualCue.gaugeLabel} · 对应手册{' '}
                              <span className="text-amber-300 font-bold">
                                #{roomView.activeCrisis.ruleNumber}
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-xs text-slate-400">故障倒计时</div>
                          <div className="text-2xl font-black font-mono text-rose-400">
                            {Math.max(
                              0,
                              Math.ceil(
                                (roomView.activeCrisis.deadlineAt - roomView.serverNow) / 1000,
                              ),
                            )}
                            s
                          </div>
                        </div>
                      </div>

                      <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-3.5 py-2.5 flex items-center justify-between text-xs">
                        <span>
                          当前修复进度：第 {roomView.activeCrisis.currentStepIndex} /{' '}
                          {roomView.activeCrisis.totalSteps} 步
                        </span>
                        <span className="text-rose-300">
                          超时惩罚：-{roomView.activeCrisis.damageOnFail}% 船体
                        </span>
                      </div>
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
              <div className="rounded-2xl border border-amber-500/40 bg-slate-900/80 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-xs text-amber-300 font-bold">
                    🎛️ 8 键工业控制台（按队友指挥执行动作）
                  </div>
                  <div className="text-[11px] text-slate-400">按错：-25% 电力，-5% 船体</div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {roomView.panelControls.map((ctrl) => {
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
            )}

            {/* ROLE C: MANUAL */}
            {roomView.phase === 'PLAYING' && roomView.selfRole === 'manual' && (
              <div className="relative rounded-2xl border border-emerald-500/40 bg-slate-900/80 p-4 space-y-3 overflow-hidden">
                <div className="text-xs text-emerald-300 font-bold">
                  📖 拼夕夕号应急维修手册（根据雷达员 A 报出的特征查找对应操作）
                </div>

                {roomView.isManualBlackout && (
                  <div className="absolute inset-0 z-20 bg-slate-950/95 flex flex-col items-center justify-center p-6 text-center space-y-2">
                    <div className="text-4xl">🔌</div>
                    <div className="text-lg font-black text-rose-400">电力跌破 30% · 手册断电黑屏！</div>
                    <div className="text-sm text-slate-300 font-mono">
                      预计 {blackoutRemainingSec} 秒后恢复供电…
                    </div>
                  </div>
                )}

                <div className="grid sm:grid-cols-2 gap-3">
                  {roomView.manualRules.map((rule) => (
                    <div
                      key={rule.ruleId}
                      className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono font-bold text-amber-300">
                          #{rule.ruleNumber} {rule.title}
                        </span>
                        <span className="text-slate-300">
                          {ICON_META[rule.visualCue.icon].emoji}{' '}
                          {COLOR_META[rule.visualCue.waveColor].label}波 ·{' '}
                          {rule.visualCue.gaugeLabel}
                        </span>
                      </div>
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
