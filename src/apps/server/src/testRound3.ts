import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { io, type Socket } from 'socket.io-client';
import {
  GAME_DURATION_SEC,
  SOCKET_EVENTS,
  type ClientRoomView,
  type ClientToServerEvents,
  type GameSfxTriggerPayload,
  type RoomState,
  type ServerToClientEvents,
} from '@starship/shared';
import { LLM_TIMEOUT_MS, generateBattleReport } from './aiService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

const PORT = '3103';
const BASE_URL = `http://127.0.0.1:${PORT}`;
const SERVER_DIR = path.resolve(__dirname, '..');
const TSX_BIN = path.resolve(SERVER_DIR, 'node_modules/.bin/tsx');

type TypedClient = Socket<ServerToClientEvents, ClientToServerEvents>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(timeoutMs = 25000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error('Server health check timed out');
}

function waitFor<T>(
  predicate: () => T | undefined | false,
  label: string,
  timeoutMs = 25000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const value = predicate();
      if (value) {
        clearInterval(timer);
        resolve(value);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for: ${label}`));
      }
    }, 30);
  });
}

function createSampleRoom(): RoomState {
  const now = Date.now();
  return {
    roomId: 'TEST',
    phase: 'RESULT',
    act: 4,
    elapsedSec: 102,
    remainingSec: GAME_DURATION_SEC - 102,
    shipHealth: 55,
    sharedPower: 75,
    manualBlackoutUntil: null,
    players: [
      {
        clientId: 'p1',
        socketId: 's1',
        name: '老王',
        role: 'radar',
        isHost: true,
        isReady: true,
        isBot: false,
        isConnected: true,
        isHoldingSync: false,
        stats: {
          correctOps: 0,
          wrongOps: 0,
          blackoutsCaused: 0,
          syncHoldCount: 3,
          syncDelayTotalMs: 2400,
          syncDelayAvgMs: 800,
        },
      },
      {
        clientId: 'p2',
        socketId: 's2',
        name: '阿伟',
        role: 'operator',
        isHost: false,
        isReady: true,
        isBot: false,
        isConnected: true,
        isHoldingSync: false,
        stats: {
          correctOps: 9,
          wrongOps: 3,
          blackoutsCaused: 1,
          syncHoldCount: 3,
          syncDelayTotalMs: 2700,
          syncDelayAvgMs: 900,
        },
      },
      {
        clientId: 'p3',
        socketId: 's3',
        name: 'AI-手册君',
        role: 'manual',
        isHost: false,
        isReady: true,
        isBot: true,
        isConnected: true,
        isHoldingSync: false,
        stats: {
          correctOps: 0,
          wrongOps: 0,
          blackoutsCaused: 0,
          syncHoldCount: 3,
          syncDelayTotalMs: 2400,
          syncDelayAvgMs: 800,
        },
      },
    ],
    panelControls: [],
    manualRules: [],
    activeCrisis: null,
    activeDisrupt: null,
    radarAlerts: [],
    syncWindow: null,
    actionLogs: [
      {
        id: 'l1',
        timestamp: now - 60000,
        elapsedSec: 32,
        type: 'BLACKOUT_TRIGGERED',
        actorClientId: 'p2',
        actorName: '阿伟',
        actorRole: 'operator',
        detail: '电力跌破 30%，触发 C 端停电黑屏 3 秒',
      },
      {
        id: 'l2',
        timestamp: now - 20000,
        elapsedSec: 82,
        type: 'SYNC_SUCCESS',
        detail: '第 2 次同步泄压成功',
      },
      {
        id: 'l3',
        timestamp: now,
        elapsedSec: 102,
        type: 'GAME_END',
        detail: '全员同步点火成功，拼夕夕号顺利完成曲速跃迁！（评级 B）',
      },
    ],
    result: {
      victory: true,
      reason: '全员同步点火成功，拼夕夕号顺利完成曲速跃迁！',
      rating: 'B',
      finalHealth: 55,
      elapsedSec: 102,
      reportStatus: 'pending',
      report: null,
    },
    createdAt: now - 102000,
    updatedAt: now,
  };
}

async function testNoKeyFallback(sampleRoom: RoomState): Promise<void> {
  const start = Date.now();
  const report = await generateBattleReport(sampleRoom, { apiKey: '' });
  const elapsed = Date.now() - start;

  assert.equal(report.generatedBy, 'fallback');
  assert.ok(elapsed < 100, `Expected < 100ms, got ${elapsed}ms`);
  assert.ok(report.headline.length > 0);
  assert.ok(report.shipFate.length > 0);
  assert.equal(report.awards.length, 3);
  console.log(`[r3] Test 1 (No API Key fallback) passed in ${elapsed}ms: "${report.headline}"`);
}

async function testTimeoutFallback(sampleRoom: RoomState): Promise<void> {
  const pendingSockets = new Set<import('node:net').Socket>();
  const stubServer = http.createServer((_req, res) => {
    // Intentionally stall longer than timeoutMs to test abort & fallback
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      }
    }, 8000);
    res.on('close', () => clearTimeout(timer));
  });

  stubServer.on('connection', (sock) => {
    pendingSockets.add(sock);
    sock.on('close', () => pendingSockets.delete(sock));
  });

  await new Promise<void>((resolve) => stubServer.listen(0, '127.0.0.1', () => resolve()));
  const address = stubServer.address();
  assert.ok(address && typeof address === 'object');

  try {
    const start = Date.now();
    const report = await generateBattleReport(sampleRoom, {
      apiKey: 'fake-test-key',
      baseURL: `http://127.0.0.1:${address.port}/v1`,
      model: 'mock-model',
      timeoutMs: 800,
    });
    const elapsed = Date.now() - start;

    assert.equal(report.generatedBy, 'fallback');
    assert.ok(elapsed < 1500, `Timeout fallback took too long: ${elapsed}ms`);
    assert.equal(report.awards.length, 3);
    console.log(`[r3] Test 2 (Hard timeout fallback) passed in ${elapsed}ms`);
  } finally {
    for (const sock of pendingSockets) {
      sock.destroy();
    }
    await new Promise<void>((resolve) => stubServer.close(() => resolve()));
  }
}

async function testLiveLlmIfConfigured(sampleRoom: RoomState): Promise<void> {
  const apiKey = process.env.LLM_API_KEY?.trim();
  if (!apiKey) {
    console.log('[r3] Test 3 (Live LLM API) skipped (LLM_API_KEY not set)');
    return;
  }

  const start = Date.now();
  const report = await generateBattleReport(sampleRoom, { timeoutMs: LLM_TIMEOUT_MS });
  const elapsed = Date.now() - start;

  assert.ok(report.headline.length > 0);
  assert.ok(report.shipFate.length > 0);
  assert.equal(report.awards.length, 3);
  console.log(
    `[r3] Test 3 (Live LLM API) completed in ${elapsed}ms via ${report.generatedBy}: "${report.headline}"`,
  );
  for (const award of report.awards) {
    console.log(`     - [${award.role}] ${award.playerName}: ${award.title} -> ${award.roast}`);
  }
}

async function testBotEndToEnd(): Promise<void> {
  let serverLogs = '';
  const serverProc = spawn(TSX_BIN, ['src/index.ts'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      PORT,
      GAME_TIME_SCALE: '12',
      LLM_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProc.stdout.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });
  serverProc.stderr.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });

  let socket: TypedClient | undefined;

  try {
    await waitForHealth();

    let latestView: ClientRoomView | undefined;
    const sfxMessages: GameSfxTriggerPayload[] = [];
    const errors: Array<{ code: string; message: string }> = [];

    socket = io(BASE_URL, { transports: ['websocket'] });
    socket.on(SOCKET_EVENTS.GAME_STATE_UPDATE, ({ state }) => {
      latestView = state;
    });
    socket.on(SOCKET_EVENTS.GAME_SFX_TRIGGER, (payload) => {
      sfxMessages.push(payload);
    });
    socket.on(SOCKET_EVENTS.GAME_ERROR, (err) => {
      errors.push(err);
    });

    await new Promise<void>((resolve) => {
      if (socket!.connected) resolve();
      else socket!.once('connect', () => resolve());
    });

    const joinedPromise = new Promise<string>((resolve) => {
      socket!.once(SOCKET_EVENTS.ROOM_JOINED, ({ roomId }) => resolve(roomId));
    });
    socket.emit(SOCKET_EVENTS.ROOM_CREATE, {
      clientId: 'human-captain',
      playerName: 'Captain',
    });
    const roomId = await joinedPromise;

    // Add 2 bots, remove 1, add 1 back -> verify add/remove lifecycle
    socket.emit(SOCKET_EVENTS.ROOM_ADD_BOT, { roomId, clientId: 'human-captain' });
    socket.emit(SOCKET_EVENTS.ROOM_ADD_BOT, { roomId, clientId: 'human-captain' });
    await waitFor(
      () =>
        latestView?.players.length === 3 &&
        latestView.players.filter((p) => p.isBot && p.isReady).length === 2,
      '2 bots added and ready',
    );

    socket.emit(SOCKET_EVENTS.ROOM_REMOVE_BOT, { roomId, clientId: 'human-captain' });
    await waitFor(() => latestView?.players.length === 2, '1 bot removed');

    socket.emit(SOCKET_EVENTS.ROOM_ADD_BOT, { roomId, clientId: 'human-captain' });
    await waitFor(() => latestView?.players.length === 3, 'bot re-added to 3/3');

    socket.emit(SOCKET_EVENTS.ROOM_TOGGLE_READY, { roomId, clientId: 'human-captain' });
    await waitFor(
      () => latestView?.players.every((p) => p.isReady),
      'all players ready',
    );

    socket.emit(SOCKET_EVENTS.ROOM_START_GAME, { roomId, clientId: 'human-captain' });
    await waitFor(() => latestView?.phase === 'PLAYING', 'bot game started');

    // Human ONLY helps hold sync during SYNC_RELEASE; bots handle radar, manual & controls
    const sentSync = new Set<number>();
    const syncHelper = setInterval(() => {
      if (
        latestView?.phase === 'SYNC_RELEASE' &&
        latestView.syncWindow?.active &&
        !sentSync.has(latestView.syncWindow.syncIndex)
      ) {
        sentSync.add(latestView.syncWindow.syncIndex);
        socket!.emit(SOCKET_EVENTS.GAME_SYNC_HOLD_START, {
          roomId,
          clientId: 'human-captain',
        });
      }
    }, 30);

    try {
      await waitFor(
        () =>
          latestView?.phase === 'RESULT' &&
          latestView.result?.reportStatus === 'ready' &&
          latestView.result.report !== null,
        'game finishes and battle report ready',
        25000,
      );
    } finally {
      clearInterval(syncHelper);
    }

    assert.equal(errors.length, 0, `Unexpected errors: ${JSON.stringify(errors)}`);
    const botShoutouts = sfxMessages.filter((m) => m.message?.startsWith('🤖['));
    assert.ok(botShoutouts.length >= 2, 'Expected bot shoutout SFX messages');

    const report = latestView!.result!.report!;
    assert.equal(report.generatedBy, 'fallback');
    assert.equal(report.awards.length, 3);
    console.log(
      `[r3] Test 4 (1 Human + 2 AI Bots E2E) passed! Victory=${latestView!.result!.victory}, Rating=${latestView!.result!.rating}, BotShoutouts=${botShoutouts.length}, ReportHeadline="${report.headline}"`,
    );
  } catch (err) {
    console.error('[r3] Test 4 failed:', err);
    console.error('[r3] Server logs:\n', serverLogs);
    throw err;
  } finally {
    socket?.disconnect();
    serverProc.kill('SIGTERM');
    await sleep(200);
    if (!serverProc.killed) {
      serverProc.kill('SIGKILL');
    }
  }
}

async function main(): Promise<void> {
  const sampleRoom = createSampleRoom();
  await testNoKeyFallback(sampleRoom);
  await testTimeoutFallback(sampleRoom);
  await testLiveLlmIfConfigured(sampleRoom);
  await testBotEndToEnd();
  console.log('ALL ROUND 3 TESTS PASSED');
}

try {
  await main();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
