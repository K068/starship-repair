import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { gzip as gzipCb } from 'node:zlib';
import { promisify } from 'node:util';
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
  type VoiceTokenResultPayload,
} from '@starship/shared';
import { buildFallbackReport, generateBattleReport } from './aiService.js';
import { BotSimulator } from './botSimulator.js';
import { GameEngine } from './gameEngine.js';
import { RoomError, RoomManager } from './roomManager.js';
import { genUserSig, toVoiceRoomId, toVoiceUserId } from './voiceToken.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const gzipAsync = promisify(gzipCb);

dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

const PORT = Number(process.env.PORT || 3001);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const GAME_TIME_SCALE = Number(process.env.GAME_TIME_SCALE || 1);

/* ── 语音（TRTC）──────────────────────────────────────────────
   没配这两个环境变量就不提供语音功能：前端拿到 enabled=false 会隐藏语音入口，
   游戏本体完全不受影响。密钥只在服务端用，绝不下发。 */
const TRTC_SDK_APP_ID = Number(process.env.TRTC_SDK_APP_ID || 0);
const TRTC_SECRET_KEY = String(process.env.TRTC_SECRET_KEY || '');
const VOICE_ENABLED = Number.isInteger(TRTC_SDK_APP_ID) && TRTC_SDK_APP_ID > 0 && TRTC_SECRET_KEY.length > 0;
/** 凭证有效期：一局 120 秒，给 2 小时足够覆盖一局 + 结算页复盘 */
const VOICE_SIG_EXPIRE_SEC = 7200;
/** 只有这些阶段才签发语音凭证：大厅 / 准备阶段不进频道，避免白烧时长 */
const VOICE_PHASES: ReadonlyArray<RoomState['phase']> = ['BRIEFING', 'PLAYING', 'RESULT'];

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
  // 静态资源缓存 + gzip。
  // 之前每个请求都读盘并明文回传，339KB 的 JS 在移动网络上要传很久；
  // 这里按「文件路径 + mtime」缓存压缩结果，重复请求直接命中内存。
  // 只用 Node 内置 zlib，不引新依赖。
  const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json']);
  const gzipCache = new Map<string, { mtimeMs: number; body: Buffer }>();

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
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const acceptEncoding = String(request.headers['accept-encoding'] || '');
    const wantGzip = acceptEncoding.includes('gzip') && COMPRESSIBLE.has(ext);

    if (!wantGzip) {
      return reply.type(mime).send(await readFile(targetFile));
    }

    const info = await stat(targetFile);
    const cached = gzipCache.get(targetFile);
    let body: Buffer;
    if (cached && cached.mtimeMs === info.mtimeMs) {
      body = cached.body;
    } else {
      body = await gzipAsync(await readFile(targetFile));
      gzipCache.set(targetFile, { mtimeMs: info.mtimeMs, body });
    }

    return reply
      .type(mime)
      .header('content-encoding', 'gzip')
      .header('vary', 'accept-encoding')
      .header('cache-control', ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable')
      .send(body);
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

function broadcastRoomState(room: RoomState, now = gameEngine.getRoomNow(room.roomId)): void {
  roomManager.bumpStateVersion(room);
  for (const player of room.players) {
    if (!player.isConnected || !player.socketId) {
      continue;
    }
    const view = roomManager.buildClientView(
      room,
      player.clientId,
      now,
      gameEngine.getTimeScale(),
    );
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
      const result = room.result;
      void generateBattleReport(room)
        .catch(() => buildFallbackReport(room))
        .then((report) => {
          if (room.phase !== 'RESULT' || !room.result || room.result !== result || roomManager.getRoom(room.roomId) !== room) {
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

  socket.on(SOCKET_EVENTS.VOICE_TOKEN, (payload) => {
    const reply = (result: VoiceTokenResultPayload): void => {
      socket.emit(SOCKET_EVENTS.VOICE_TOKEN_RESULT, result);
    };

    if (!VOICE_ENABLED) {
      reply({ enabled: false, ok: false, reason: 'NOT_CONFIGURED' });
      return;
    }

    try {
      const roomId = String(payload?.roomId || '');
      const room = roomManager.getRoom(roomId);
      if (!room) {
        reply({ enabled: true, ok: false, reason: 'ROOM_NOT_FOUND' });
        return;
      }

      // 身份一律按 socket 反查：谁连的这个 socket 就是谁。
      // payload 里的任何身份字段都不可信（与对局事件同一原则）。
      const player = room.players.find((p) => p.socketId === socket.id && p.isConnected);
      if (!player) {
        reply({ enabled: true, ok: false, reason: 'PLAYER_NOT_FOUND' });
        return;
      }

      // 只在对局中发凭证：进了频道就在烧时长（纯语音 1 分钟扣 1 分钟额度），
      // 大厅等人 / 准备阶段挂着三台手机纯属白烧。
      // 结算页保留，方便复盘吐槽；回到大厅或重开一局前前端会退频道。
      if (!VOICE_PHASES.includes(room.phase)) {
        reply({ enabled: true, ok: false, reason: 'NOT_IN_GAME' });
        return;
      }

      const userId = toVoiceUserId(player.clientId);
      const userSig = genUserSig(TRTC_SDK_APP_ID, TRTC_SECRET_KEY, userId, VOICE_SIG_EXPIRE_SEC);

      reply({
        enabled: true,
        ok: true,
        sdkAppId: TRTC_SDK_APP_ID,
        userId,
        userSig,
        voiceRoomId: toVoiceRoomId(room.roomId),
      });
    } catch (err) {
      fastify.log.error({ err }, 'voice token failed');
      reply({ enabled: true, ok: false, reason: 'SIGN_FAILED' });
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
