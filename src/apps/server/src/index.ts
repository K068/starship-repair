import { makeStatePatch } from './statePatch.js';
import { installVoice, leaveVoice } from './voice.js';
import { serveGame } from './staticFiles.js';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import dotenv from 'dotenv';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { Server, type Socket } from 'socket.io';
import {
  SOCKET_EVENTS,
  type ClientToServerEvents,
  type ClientRoomView,
  type GameSfxTriggerPayload,
  type PlayerRole,
  type RoomState,
  type ServerToClientEvents,
} from '@starship/shared';
import { BotSimulator } from './botSimulator.js';
import { GameEngine } from './gameEngine.js';
import { RoomError, RoomManager } from './roomManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

const { version } = createRequire(import.meta.url)('../package.json');
const PORT = Number(process.env.PORT || 3001);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const GAME_TIME_SCALE = Number(process.env.GAME_TIME_SCALE || 1);

const fastify = Fastify({ logger: true });
const roomManager = new RoomManager();

await fastify.register(cors, {
  origin: CORS_ORIGIN === '*' ? true : CORS_ORIGIN.split(',').map((item) => item.trim()),
});

fastify.get('/health', async () => ({
  ok: true,
  service: 'starship-repair-server',
  version,
  rooms: roomManager.getRoomCount(),
  timestamp: Date.now(),
}));

/* ── 扫码进房支持 ──────────────────────────────────────────────
   房主如果用 127.0.0.1 / localhost 打开页面，二维码里写的就是回环地址，
   手机扫了会指向手机自己 → 死链。前端拿到 ips 后把码换成本机局域网 IP。
   public=true 表示已经在 HTTPS 域名 / 反代后面，此时内网 IP 毫无意义，
   前端应原样使用 location.origin。 */
const PUBLIC_ORIGIN = String(process.env.PUBLIC_ORIGIN || '')
  .replace(/[^a-zA-Z0-9.:/-]/g, '')
  .slice(0, 200);

function lanIPs(): string[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((item): item is os.NetworkInterfaceInfo =>
      Boolean(item && item.family === 'IPv4' && !item.internal),
    )
    .map((item) => item.address);
}

function isProxied(headers: Record<string, unknown>): boolean {
  return Boolean(
    headers['x-forwarded-proto'] || headers['x-forwarded-for'] || headers['cf-connecting-ip'],
  );
}

fastify.get('/lanips', async (request) => ({
  ips: lanIPs(),
  port: PORT,
  publicOrigin: PUBLIC_ORIGIN || null,
  public: Boolean(PUBLIC_ORIGIN || isProxied(request.headers as Record<string, unknown>)),
}));

await serveGame(fastify, path.resolve(__dirname, '../../web/dist'));

const io = new Server<ClientToServerEvents, ServerToClientEvents>(fastify.server, {
  cors: {
    origin: CORS_ORIGIN === '*' ? true : CORS_ORIGIN.split(',').map((item) => item.trim()),
  },
});

let gameEngine: GameEngine;
let botSimulator: BotSimulator | undefined;

function emitSfx(
  roomId: string,
  payload: GameSfxTriggerPayload,
  targetRole?: PlayerRole,
): void {
  const resolvedTarget = targetRole ?? payload.targetRole;
  if (!resolvedTarget) {
    if (payload.sensitive) {
      fastify.log.warn(
        { roomId, type: payload.type },
        'Dropped sensitive SFX with no recipient role',
      );
      return;
    }
    io.to(roomId).emit(SOCKET_EVENTS.GAME_SFX_TRIGGER, payload);
    return;
  }
  const scopedPayload: GameSfxTriggerPayload = {
    ...payload,
    targetRole: resolvedTarget,
  };
  const room = roomManager.getRoom(roomId);
  if (!room) return;
  for (const player of room.players) {
    if (player.role === resolvedTarget && !player.isBot && player.isConnected && player.socketId) {
      io.to(player.socketId).emit(SOCKET_EVENTS.GAME_SFX_TRIGGER, scopedPayload);
    }
  }
}

type ClientSocket = Socket<ClientToServerEvents, ServerToClientEvents>;
// Baselines are scoped to a connection. Never diff a role's private fields against another seat.
const baselines = new WeakMap<ClientSocket, ClientRoomView>();

function sendState(
  socket: ClientSocket, room: RoomState, id: string, now: number,
  players?: ClientRoomView['players'],
): void {
  const compact = socket.handshake.auth?.statePatches === 1;
  const state = roomManager.buildClientView(room, id, now, gameEngine.getTimeScale(), !compact, players);
  const previous = baselines.get(socket);
  const patch = previous && makeStatePatch(previous, state);
  if (patch) socket.emit(SOCKET_EVENTS.GAME_STATE_PATCH, patch);
  else socket.emit(SOCKET_EVENTS.GAME_STATE_UPDATE, { state });

  // Lobby transitions and scoreboards are rare. Don't retain a full history between matches.
  if (compact && (room.phase === 'PLAYING' || room.phase === 'BRIEFING')) baselines.set(socket, state);
  else baselines.delete(socket);
}

function broadcastRoomState(room: RoomState, now = gameEngine.getRoomNow(room.roomId)): void {
  roomManager.bumpStateVersion(room);
  const players = roomManager.projectPlayers(room);
  for (const player of room.players) {
    if (!player.isConnected || !player.socketId) continue;
    const socket = io.sockets.sockets.get(player.socketId);
    if (socket) sendState(socket, room, player.clientId, now, players);
  }
}

gameEngine = new GameEngine(
  roomManager,
  {
    onStateChanged: (room, simNow) => {
      broadcastRoomState(room, simNow);
      botSimulator?.onRoomStateChanged(room);
    },
    onSfxTrigger: emitSfx,
  },
  { timeScale: GAME_TIME_SCALE },
);

botSimulator = new BotSimulator(roomManager, gameEngine, emitSfx, {
  timeScale: GAME_TIME_SCALE,
});

function requireSocketBinding(
  socket: Socket<ClientToServerEvents, ServerToClientEvents>,
  roomId: string,
  clientId: string,
): void {
  const normalizedRoomId = roomId.trim().toUpperCase();
  const binding = roomManager.getSocketBinding(socket.id);
  if (
    !binding ||
    binding.roomId !== normalizedRoomId ||
    binding.clientId !== clientId
  ) {
    throw new RoomError('UNAUTHORIZED', '身份校验失败，请重新进房');
  }
}

function emitSocketError(
  socket: Socket<ClientToServerEvents, ServerToClientEvents>,
  err: unknown,
): void {
  if (err instanceof RoomError) {
    socket.emit(SOCKET_EVENTS.GAME_ERROR, {
      code: err.code,
      message: err.message,
    });
    return;
  }

  const message = err instanceof Error ? err.message : '服务器内部错误';
  socket.emit(SOCKET_EVENTS.GAME_ERROR, {
    code: 'INTERNAL_ERROR',
    message,
  });
}

// A reconnect invalidates the previous disconnect's grace period.
const disconnectTimers = new WeakMap<RoomState['players'][number], NodeJS.Timeout>();

io.on('connection', (socket) => {
  fastify.log.info({ socketId: socket.id }, 'Client connected');

  socket.on(SOCKET_EVENTS.GAME_STATE_RESYNC, () => {
    const binding = roomManager.getSocketBinding(socket.id);
    if (!binding) return;
    const room = roomManager.getRoom(binding.roomId);
    if (!room) return;
    baselines.delete(socket);
    sendState(socket, room, binding.clientId, gameEngine.getRoomNow(room.roomId));
  });

  socket.on(SOCKET_EVENTS.ROOM_CREATE, (payload) => {
    try {
      const { room, player } = roomManager.createRoom(
        payload.clientId,
        payload.playerName,
        socket.id,
        payload.preferredRole,
      );
      baselines.delete(socket);
      void socket.join(room.roomId);
      socket.emit(SOCKET_EVENTS.ROOM_JOINED, {
        roomId: room.roomId,
        playerId: player.clientId,
      });
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_JOIN, (payload) => {
    try {
      const { room, player, reconnected, replacedSocketId } = roomManager.joinRoom(
        payload.roomId,
        payload.clientId,
        payload.playerName,
        socket.id,
        payload.preferredRole,
      );
      baselines.delete(socket);
      void socket.join(room.roomId);
      socket.emit(SOCKET_EVENTS.ROOM_JOINED, {
        roomId: room.roomId,
        playerId: player.clientId,
      });
      if (replacedSocketId) {
        leaveVoice(replacedSocketId);
        const previous = io.sockets.sockets.get(replacedSocketId);
        if (previous) {
          baselines.delete(previous);
          void previous.leave(room.roomId);
          previous.emit(SOCKET_EVENTS.ROOM_LEFT, { roomId: room.roomId, clientId: player.clientId });
        }
      }
      if (reconnected) {
        botSimulator?.resumeHuman(room, player);
        clearTimeout(disconnectTimers.get(player));
        disconnectTimers.delete(player);
        fastify.log.info(
          { roomId: room.roomId, clientId: player.clientId },
          'Player reconnected to room',
        );
      }
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_TOGGLE_READY, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      const room = roomManager.toggleReady(payload.roomId, payload.clientId);
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_SELECT_ROLE, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      const room = roomManager.selectRole(payload.roomId, payload.clientId, payload.role);
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_ADD_BOT, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      const { room } = roomManager.addBot(payload.roomId, payload.clientId);
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_REMOVE_BOT, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      const { room } = roomManager.removeBot(payload.roomId, payload.clientId);
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.DIFFICULTY, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.setDifficulty(payload.roomId, payload.clientId, payload.difficulty);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.TRAIN, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.train(payload.roomId, payload.clientId, payload.action, payload.id, payload.step);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_START_GAME, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.startGame(payload.roomId, payload.clientId, payload.skipBriefing ?? false);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_LEAVE, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      const { room } = roomManager.leaveRoom(payload.roomId, payload.clientId);
      baselines.delete(socket);
      leaveVoice(socket.id);
      void socket.leave(payload.roomId.trim().toUpperCase());
      socket.emit(SOCKET_EVENTS.ROOM_LEFT, {
        roomId: payload.roomId.trim().toUpperCase(),
        clientId: payload.clientId,
      });
      if (room) broadcastRoomState(room);
      else disposeRoom(payload.roomId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_DISMISS_BRIEFING, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.dismissBriefing(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_REMATCH, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.rematch(
        payload.roomId,
        payload.clientId,
        payload.rotateRoles ?? true,
        payload.quick === true,
      );
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_OPERATE_CONTROL, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleOperateControl(
        payload.roomId,
        payload.clientId,
        payload.controlId,
        payload.actionType,
      );
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_RADAR_DENOISE, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleRadarDenoise(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_RADAR_STABILIZE, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleRadarStabilize(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_MANUAL_CRANK, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleManualCrank(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_CALIBRATE_ADJUST, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleCalibrateAdjust(payload.roomId, payload.clientId, payload.delta);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_START, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleEmergencyHoldStart(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_END, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleEmergencyHoldEnd(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_ROUTE, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleRoute(payload.roomId, payload.clientId, payload.id, payload.step, payload.choice);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_EMERGENCY_TAP, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleEmergencyTap(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_EMERGENCY_CODE_INPUT, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleEmergencyCodeInput(payload.roomId, payload.clientId, payload.color);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_EMERGENCY_ANNOUNCE_CODE, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleEmergencyAnnounceCode(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_RADAR_REPORT, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleRadarReport(payload.roomId, payload.clientId, payload.crisisId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_RADAR_CORRECTION, (payload) => {
    try {
      requireSocketBinding(socket, payload.roomId, payload.clientId);
      gameEngine.handleRadarCorrection(payload.roomId, payload.clientId, payload.crisisId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  installVoice(socket, roomManager);
  socket.on('disconnect', () => {
    if (stopping) return;
    const result = roomManager.handleDisconnect(socket.id);
    if (result) {
      fastify.log.info(
        { roomId: result.room.roomId, clientId: result.player.clientId },
        'Player disconnected',
      );
      gameEngine.handlePlayerDisconnect(result.room);
      const { room, player } = result;
      if (room.phase === 'PLAYING' || room.phase === 'BRIEFING') {
        setTimeout(() => {
          if (disconnectTimers.get(player) !== timer || player.isConnected ||
              !room.players.includes(player) || roomManager.getRoom(room.roomId) !== room ||
              (room.phase !== 'PLAYING' && room.phase !== 'BRIEFING')) return;
          botSimulator?.substitute(room, player);
          emitSfx(room.roomId, { type: 'alarm', message: '队友掉线，AI 临时接管，重连后交还操作' });
        }, 3000).unref();
      }
      const expire = () => {
        if (roomManager.getRoom(room.roomId) !== room || player.isConnected || !room.players.includes(player)) return;
        if (room.phase !== 'LOBBY' && room.phase !== 'RESULT') {
          disconnectTimers.set(player, setTimeout(expire, 5000).unref());
          return;
        }
        const remaining = roomManager.leaveRoom(room.roomId, player.clientId).room;
        if (remaining) broadcastRoomState(remaining);
        else disposeRoom(room.roomId);
      };
      const timer = setTimeout(expire, 30000).unref();
      disconnectTimers.set(player, timer);
      broadcastRoomState(result.room);
    }
  });
});

function disposeRoom(id: string): void {
  gameEngine.disposeRoom(id);
  botSimulator?.cleanupRoom(id);
}

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  botSimulator?.stopAll();
  gameEngine.stopAll();
  io.disconnectSockets(true);
  await fastify.close();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});

try {
  await fastify.listen({ port: PORT, host: '0.0.0.0' });
  fastify.log.info(`Server listening on http://0.0.0.0:${PORT}`);
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
