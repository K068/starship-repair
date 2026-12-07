import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { Server, type Socket } from 'socket.io';
import {
  SOCKET_EVENTS,
  type ClientToServerEvents,
  type GameSfxTriggerPayload,
  type PlayerRole,
  type RoomState,
  type ServerToClientEvents,
} from '@starship/shared';
import { generateBattleReport } from './aiService.js';
import { BotSimulator } from './botSimulator.js';
import { GameEngine } from './gameEngine.js';
import { RoomError, RoomManager } from './roomManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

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
  rooms: roomManager.getRoomCount(),
  timestamp: Date.now(),
}));

const WEB_DIST_DIR = path.resolve(__dirname, '../../web/dist');
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

if (existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
  fastify.setNotFoundHandler(async (request, reply) => {
    const rawUrl = (request.raw.url || '/').split('?')[0];
    if (
      (request.method !== 'GET' && request.method !== 'HEAD') ||
      rawUrl.startsWith('/socket.io')
    ) {
      return reply.code(404).send({ error: 'Not Found' });
    }

    const relativePath = rawUrl === '/' ? 'index.html' : rawUrl.replace(/^\/+/, '');
    const candidate = path.resolve(WEB_DIST_DIR, relativePath);
    let targetFile = path.join(WEB_DIST_DIR, 'index.html');

    if (candidate.startsWith(WEB_DIST_DIR)) {
      try {
        const info = await stat(candidate);
        if (info.isFile()) {
          targetFile = candidate;
        }
      } catch {
        // Fallback to index.html for SPA routes
      }
    }

    const ext = path.extname(targetFile).toLowerCase();
    const content = await readFile(targetFile);
    return reply
      .type(MIME_TYPES[ext] || 'application/octet-stream')
      .send(content);
  });
}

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
  if (!targetRole) {
    io.to(roomId).emit(SOCKET_EVENTS.GAME_SFX_TRIGGER, payload);
    return;
  }
  const room = roomManager.getRoom(roomId);
  if (!room) return;
  for (const player of room.players) {
    if (player.role === targetRole && player.isConnected && player.socketId) {
      io.to(player.socketId).emit(SOCKET_EVENTS.GAME_SFX_TRIGGER, payload);
    }
  }
}

function broadcastRoomState(room: RoomState, now = gameEngine.getRoomNow(room.roomId)): void {
  for (const player of room.players) {
    if (!player.isConnected || !player.socketId) {
      continue;
    }
    const view = roomManager.buildClientView(room, player.clientId, now);
    io.to(player.socketId).emit(SOCKET_EVENTS.GAME_STATE_UPDATE, { state: view });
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
    onGameEnded: (room) => {
      void generateBattleReport(room).then((report) => {
        if (room.phase !== 'RESULT' || !room.result) {
          return;
        }
        room.result.report = report;
        room.result.reportStatus = 'ready';
        room.updatedAt = Date.now();
        fastify.log.info(
          { roomId: room.roomId, generatedBy: report.generatedBy },
          'AI battle report ready',
        );
        broadcastRoomState(room);
      });
    },
  },
  { timeScale: GAME_TIME_SCALE },
);

botSimulator = new BotSimulator(roomManager, gameEngine, emitSfx, {
  timeScale: GAME_TIME_SCALE,
});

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

io.on('connection', (socket) => {
  fastify.log.info({ socketId: socket.id }, 'Client connected');

  socket.on(SOCKET_EVENTS.ROOM_CREATE, (payload) => {
    try {
      const { room, player } = roomManager.createRoom(
        payload.clientId,
        payload.playerName,
        socket.id,
        payload.preferredRole,
      );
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
      const { room, player, reconnected } = roomManager.joinRoom(
        payload.roomId,
        payload.clientId,
        payload.playerName,
        socket.id,
        payload.preferredRole,
      );
      void socket.join(room.roomId);
      socket.emit(SOCKET_EVENTS.ROOM_JOINED, {
        roomId: room.roomId,
        playerId: player.clientId,
      });
      if (reconnected) {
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
      const room = roomManager.toggleReady(payload.roomId, payload.clientId);
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_SELECT_ROLE, (payload) => {
    try {
      const room = roomManager.selectRole(payload.roomId, payload.clientId, payload.role);
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_ADD_BOT, (payload) => {
    try {
      const { room } = roomManager.addBot(payload.roomId, payload.clientId);
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_REMOVE_BOT, (payload) => {
    try {
      const { room } = roomManager.removeBot(payload.roomId, payload.clientId);
      broadcastRoomState(room);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_START_GAME, (payload) => {
    try {
      gameEngine.startGame(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.ROOM_REMATCH, (payload) => {
    try {
      gameEngine.rematch(
        payload.roomId,
        payload.clientId,
        payload.rotateRoles ?? true,
      );
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_OPERATE_CONTROL, (payload) => {
    try {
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
      gameEngine.handleRadarDenoise(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_RADAR_STABILIZE, (payload) => {
    try {
      gameEngine.handleRadarStabilize(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_MANUAL_CRANK, (payload) => {
    try {
      gameEngine.handleManualCrank(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_CALIBRATE_ADJUST, (payload) => {
    try {
      gameEngine.handleCalibrateAdjust(payload.roomId, payload.clientId, payload.delta);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_SYNC_HOLD_START, (payload) => {
    try {
      gameEngine.handleSyncHoldStart(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on(SOCKET_EVENTS.GAME_SYNC_HOLD_END, (payload) => {
    try {
      gameEngine.handleSyncHoldEnd(payload.roomId, payload.clientId);
    } catch (err) {
      emitSocketError(socket, err);
    }
  });

  socket.on('disconnect', () => {
    const result = roomManager.handleDisconnect(socket.id);
    if (result) {
      fastify.log.info(
        { roomId: result.room.roomId, clientId: result.player.clientId },
        'Player disconnected',
      );
      gameEngine.handlePlayerDisconnect(result.room);
      broadcastRoomState(result.room);
    }
  });
});

async function shutdown(): Promise<void> {
  botSimulator?.stopAll();
  gameEngine.stopAll();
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
