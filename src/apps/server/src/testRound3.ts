import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { io, type Socket } from 'socket.io-client';
import {
  BRIEFING_DURATION_MS,
  GAME_DURATION_SEC,
  MAX_OVERCLOCK_LEVEL,
  SOCKET_EVENTS,
  type ClientRoomView,
  type ClientToServerEvents,
  type GameSfxTriggerPayload,
  type RoomState,
  type ServerToClientEvents,
} from '@starship/shared';
import {
  LLM_TIMEOUT_MS,
  buildUserPrompt,
  generateBattleReport,
  parseAndValidateReport,
} from './aiService.js';
import { computeRatingForRoom } from './gameEngine.js';
import { createInitialStats, RoomError, RoomManager } from './roomManager.js';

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

function testRatingAndOverclockCap(): void {
  const perfect = createSampleRoom();
  perfect.shipHealth = 100;
  perfect.elapsedSec = 100;
  for (const player of perfect.players) {
    player.stats = createInitialStats();
  }
  perfect.players.find((p) => p.role === 'radar')!.stats.radarReports = 2;
  perfect.players.find((p) => p.role === 'manual')!.stats.manualLookups = 2;
  assert.equal(computeRatingForRoom(perfect, true), 'S', 'Flawless fast victory earns S');
  const passiveCrew = createSampleRoom();
  passiveCrew.shipHealth = 100;
  passiveCrew.elapsedSec = 100;
  for (const player of passiveCrew.players) {
    player.stats = createInitialStats();
  }
  assert.equal(
    computeRatingForRoom(passiveCrew, true),
    'A',
    'S requires measurable radar and handbook contributions',
  );

  const sloppy = createSampleRoom();
  sloppy.shipHealth = 100;
  sloppy.elapsedSec = 115;
  sloppy.players[1].stats.wrongOps = 7;
  sloppy.players[1].stats.blackoutsCaused = 2;
  for (const player of sloppy.players) {
    player.stats.crisisTimeouts = 2;
    player.stats.emergenciesFailed = 1;
  }
  const sloppyRating = computeRatingForRoom(sloppy, true);
  assert.ok(
    ['B', 'C'].includes(sloppyRating),
    `100 HP with repeated mistakes must not earn S/A, got ${sloppyRating}`,
  );
  assert.equal(computeRatingForRoom(sloppy, false), 'F', 'Defeat always earns F');
  assert.equal(MAX_OVERCLOCK_LEVEL, 3, 'Overclock cap must remain Lv.3');
  console.log('[r3] Test -1 (Rating penalties & overclock cap) passed');
}

function createSampleRoom(): RoomState {
  const now = Date.now();
  return {
    roomId: 'TEST',
    phase: 'RESULT',
      difficulty: 'standard', training: null, winStreak: 0,
    act: 4,
    elapsedSec: 102,
    remainingSec: GAME_DURATION_SEC - 102,
    panelLayoutVersion: 1,
    lastOperationFeedback: null,
    shipHealth: 55,
    sharedPower: 75,
    manualBlackoutUntil: null,
    radarNoiseLevel: 0,
    radarStabilizeCooldownUntil: null,
    comboCount: 2,
    overclockLevel: 1,
    briefingEndsAt: null,
    briefingDismissedBy: [],
    stateVersion: 1,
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
        isHoldingEmergency: false,
        stats: {
          ...createInitialStats(),
          radarReports: 2,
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
        isHoldingEmergency: false,
        stats: {
          ...createInitialStats(),
          correctOps: 9,
          wrongOps: 3,
          blackoutsCaused: 1,
          emergenciesDone: 2,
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
        isHoldingEmergency: false,
        stats: {
          ...createInitialStats(),
          manualLookups: 3,
        },
      },
    ],
    panelControls: [],
    manualRules: [],
    activeCrises: [],
    activeDisrupt: null,
    radarAlerts: [],
    route: null,
    emergency: null,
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
        type: 'EMERGENCY_SUCCESS',
        detail: '应急手柄已稳住',
      },
      {
        id: 'l3',
        timestamp: now,
        elapsedSec: 102,
        type: 'GAME_END',
        detail: '曲速点火成功，拼夕夕号顺利完成曲速跃迁！（评级 B）',
      },
    ],
    result: {
      victory: true,
      reason: '曲速点火成功，拼夕夕号顺利完成曲速跃迁！',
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

function testStrictReportValidationAndDesensitization(sampleRoom: RoomState): void {
  const prompt = buildUserPrompt(sampleRoom);
  assert.ok(!prompt.includes('老王'), 'LLM prompt must not include player names');
  assert.ok(!prompt.includes('阿伟'), 'LLM prompt must not include player names');
  assert.ok(!prompt.includes('AI-手册君'), 'LLM prompt must not include player names');
  assert.ok(!prompt.includes('触发 C 端停电黑屏'), 'LLM prompt must not include raw action logs');
  assert.ok(prompt.includes('radarAnnouncements') === false, 'Use readable labels, not raw keys');
  assert.ok(prompt.includes('通报='), 'Aggregated role contributions must be present');

  const valid = JSON.stringify({
    headline: '船长笑不动了',
    shipFate: '破船勉强跃迁，友情继续漏水。',
    awards: sampleRoom.players.map((p) => ({
      role: p.role,
      title: '塑料英雄',
      roast: '数据很真实，操作很抽象。',
    })),
  });
  const parsed = parseAndValidateReport(valid, sampleRoom);
  assert.equal(parsed.generatedBy, 'llm');
  assert.equal(parsed.awards.length, 3);
  assert.deepEqual(
    parsed.awards.map((a) => a.role),
    sampleRoom.players.map((p) => p.role),
  );

  const invalidCases = [
    JSON.stringify({ headline: 'x', shipFate: 'y', awards: [] }),
    JSON.stringify({
      headline: 'x',
      shipFate: 'y',
      awards: [
        { role: 'radar', title: 'A', roast: 'R' },
        { role: 'radar', title: 'A', roast: 'R' },
        { role: 'manual', title: 'A', roast: 'R' },
      ],
    }),
    JSON.stringify({
      headline: 'x',
      shipFate: 'y',
      awards: [
        { role: 'radar', title: 'A'.repeat(13), roast: 'R' },
        { role: 'operator', title: 'A', roast: 'R' },
        { role: 'manual', title: 'A', roast: 'R' },
      ],
    }),
    'not json',
  ];
  for (const raw of invalidCases) {
    assert.equal(
      parseAndValidateReport(raw, sampleRoom).generatedBy,
      'fallback',
      `Invalid LLM payload must fall back: ${raw.slice(0, 80)}`,
    );
  }
  console.log('[r3] Test 0.5 (Strict report validation & prompt desensitization) passed');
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

    // Switch human to radar via room:select_role (swaps with bot if needed) so Bot B operates controls
    socket.emit(SOCKET_EVENTS.ROOM_SELECT_ROLE, {
      roomId,
      clientId: 'human-captain',
      role: 'radar',
    });
    await waitFor(() => latestView?.selfRole === 'radar', 'human selected radar role');

    socket.emit(SOCKET_EVENTS.ROOM_TOGGLE_READY, { roomId, clientId: 'human-captain' });
    await waitFor(
      () => latestView?.players.every((p) => p.isReady),
      'all players ready',
    );

    socket.emit(SOCKET_EVENTS.ROOM_START_GAME, {
      roomId,
      clientId: 'human-captain',
    });
    await waitFor(() => latestView?.phase === 'BRIEFING', 'briefing shown before bot game');
    assert.equal(latestView?.activeCrises.length, 0, 'No crisis may start during briefing');
    socket.emit(SOCKET_EVENTS.ROOM_DISMISS_BRIEFING, {
      roomId,
      clientId: 'human-captain',
    });
    await waitFor(() => latestView?.phase === 'PLAYING', 'bot game started after briefing');

    // The human is the radar here, so they do the radar's job by hand: report each
    // fault, broadcast the correction for a tampered line, and hold the ignition
    // button with the bots. Bots are the manual and the operator.
    const reported = new Set<string>();
    const corrected = new Set<string>();
    const heldIgnitions = new Set<string>();
    const answeredDirectives = new Set<string>();
    const announcedCodes = new Set<string>();
    let heldSince: number | null = null;
    let lastTapAt = 0;
    let lastCodeAt = 0;
    const radarHelper = setInterval(() => {
      if (!latestView || latestView.phase !== 'PLAYING') return;
      for (const crisis of latestView.activeCrises) {
        if (crisis.kind !== 'sequence') continue;
        const tampered = crisis.tampered === true;
        if (!crisis.reported && !reported.has(crisis.crisisId)) {
          reported.add(crisis.crisisId);
          socket!.emit(SOCKET_EVENTS.GAME_RADAR_REPORT, {
            roomId,
            clientId: 'human-captain',
            crisisId: crisis.crisisId,
          });
        }
        if (tampered && !crisis.corrected && !corrected.has(crisis.crisisId)) {
          corrected.add(crisis.crisisId);
          socket!.emit(SOCKET_EVENTS.GAME_RADAR_CORRECTION, {
            roomId,
            clientId: 'human-captain',
            crisisId: crisis.crisisId,
          });
        }
      }
      // Directives aimed at the human radar: hold, tap, or pass the code on.
      const event = latestView.emergency;
      if (event) {
        if (event.kind === 'HOLD' && event.targetRole === 'radar') {
          const key = `hold:${event.id}`;
          if (!answeredDirectives.has(key)) {
            answeredDirectives.add(key);
            socket!.emit(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_START, {
              roomId,
              clientId: 'human-captain',
            });
          }
        } else if (event.kind === 'TAPS' && event.targetRole === 'radar') {
          if (event.tapsDone < event.requiredTaps && Date.now() - lastTapAt > 90) {
            lastTapAt = Date.now();
            socket!.emit(SOCKET_EVENTS.GAME_EMERGENCY_TAP, {
              roomId,
              clientId: 'human-captain',
            });
          }
        } else if (event.stage === 'code') {
          if (
            event.holderRole === 'radar' &&
            !event.codeAnnounced &&
            !announcedCodes.has(event.id)
          ) {
            announcedCodes.add(event.id);
            socket!.emit(SOCKET_EVENTS.GAME_EMERGENCY_ANNOUNCE_CODE, {
              roomId,
              clientId: 'human-captain',
            });
          } else if (event.entererRole === 'radar' && event.code && event.codeAnnounced) {
            const next = event.code[event.entered.length];
            if (next && Date.now() - lastCodeAt > 90) {
              lastCodeAt = Date.now();
              socket!.emit(SOCKET_EVENTS.GAME_EMERGENCY_CODE_INPUT, {
                roomId,
                clientId: 'human-captain',
                color: next,
              });
            }
          }
        }
      }
      // The finale needs all three hands on the ignition button at once.
      const ignition = latestView.emergency;
      if (ignition?.kind === 'IGNITION' && ignition.stage === 'hold') {
        if (!heldIgnitions.has(ignition.id)) {
          heldIgnitions.add(ignition.id);
          heldSince = Date.now();
          socket!.emit(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_START, {
            roomId,
            clientId: 'human-captain',
          });
        }
      } else if (heldSince !== null) {
        heldSince = null;
        socket!.emit(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_END, {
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
        30000,
      );
    } finally {
      clearInterval(radarHelper);
    }

    assert.equal(errors.length, 0, `Unexpected errors: ${JSON.stringify(errors)}`);
    const botShoutouts = sfxMessages.filter((m) => m.message?.startsWith('🤖['));
    assert.ok(botShoutouts.length >= 2, 'Expected bot shoutout SFX messages');
    const leakedSecretShoutouts = botShoutouts.filter(
      (m) =>
        m.message?.includes('真实第 1 步') ||
        m.message?.includes('切勿听信手册') ||
        m.message?.includes('绝密警报'),
    );
    assert.equal(
      leakedSecretShoutouts.length,
      0,
      `Bot radar must not broadcast the true-step secret: ${JSON.stringify(leakedSecretShoutouts)}`,
    );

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

function testRoleScopedViewsAndRoomLeave(): void {
  const manager = new RoomManager();
  const { room } = manager.createRoom('host', 'Host', 's-host', 'radar');
  manager.joinRoom(room.roomId, 'operator', 'Operator', 's-op', 'operator');
  manager.addBot(room.roomId, 'host');
  const manualBot = room.players.find((player) => player.isBot);
  assert.ok(manualBot);
  room.phase = 'PLAYING';

  room.activeDisrupt = {
    type: 'FAKE_MANUAL_RULE',
    label: '假手册篡改',
    description: '绝密：AI 已暗中篡改手册',
    startedAt: 1,
    expiresAt: null,
  };
  room.actionLogs = [
    {
      id: 'secret',
      timestamp: 1,
      elapsedSec: 1,
      type: 'DISRUPT_TRIGGERED',
      detail: 'AI 已篡改手册，仅雷达端收到绝密警告',
    },
    {
      id: 'crisis',
      timestamp: 2,
      elapsedSec: 2,
      type: 'CRISIS_SPAWNED',
      detail: '刷出故障：引擎舱 CORE-01【红色闪电】',
    },
  ];

  const radarView = manager.buildClientView(room, 'host');
  const operatorView = manager.buildClientView(room, 'operator');
  const manualView = manager.buildClientView(room, manualBot.clientId);
  assert.equal(radarView.actionLogs.length, 2, 'Radar sees full logs');
  assert.equal(operatorView.actionLogs.length, 2, 'Operator sees a sanitized tamper log');
  assert.equal(
    operatorView.actionLogs.some((log) => log.detail.includes('绝密')),
    false,
    'Operator tamper log must not expose exact rule details',
  );
  assert.equal(manualView.actionLogs.length, 0, 'Manual does not receive spoiler logs');
  assert.equal(operatorView.activeDisrupt?.description, '手册数据有异常，以 A 的口述校正为准。');
  assert.equal(manualView.activeDisrupt, null, 'Manual must not see fake-manual disrupt');
  assert.ok(
    [radarView, operatorView, manualView].every(
      (view) => !('socketId' in (view.players[0] as object)),
    ),
    'socketId must never appear in a client view',
  );

  room.phase = 'LOBBY';
  const { room: afterLeave } = manager.leaveRoom(room.roomId, 'host');
  assert.ok(afterLeave);
  assert.equal(afterLeave.players.length, 1, 'Leaving host must remove all bots');
  assert.equal(afterLeave.players[0].isHost, true, 'Host role migrates to remaining human');
  assert.equal(manager.getSocketBinding('s-host'), undefined, 'Socket binding is cleaned up');

  const { room: emptyRoom } = manager.leaveRoom(room.roomId, 'operator');
  assert.equal(emptyRoom, null, 'Last player leaving deletes the room');
  assert.equal(manager.getRoomCount(), 0, 'No ghost room remains in memory');

  const { room: timedOutRoom } = manager.createRoom('solo', 'Solo', 's-solo', 'radar');
  timedOutRoom.phase = 'BRIEFING';
  timedOutRoom.briefingEndsAt = Date.now() + BRIEFING_DURATION_MS;
  manager.dismissBriefing(timedOutRoom.roomId, 'solo', timedOutRoom);
  assert.deepEqual(
    timedOutRoom.briefingDismissedBy,
    ['solo'],
    'Briefing dismissal is recorded once',
  );
  manager.dismissBriefing(timedOutRoom.roomId, 'solo', timedOutRoom);
  assert.deepEqual(
    timedOutRoom.briefingDismissedBy,
    ['solo'],
    'Repeated briefing dismissal is idempotent',
  );
  timedOutRoom.phase = 'LOBBY';
  assert.throws(
    () => manager.leaveRoom(timedOutRoom.roomId, 'missing'),
    (err: unknown) => err instanceof RoomError && err.code === 'PLAYER_NOT_FOUND',
  );
  console.log('[r3] Test -2 (Role-scoped views & room leave/briefing cleanup) passed');
}

function testRoleSelectionAndRandomDefault(): void {
  const manager = new RoomManager();

  // 1. Without preferredRole, host role should be randomly distributed (not hardcoded to 1 role)
  const observedHostRoles = new Set<string>();
  for (let i = 0; i < 40; i += 1) {
    const { player } = manager.createRoom(`rand_${i}`, `P${i}`, `sock_${i}`);
    observedHostRoles.add(player.role);
  }
  assert.ok(
    observedHostRoles.size >= 2,
    `Expected random default roles across 40 rooms, got only: ${Array.from(observedHostRoles).join(',')}`,
  );

  // 2. Preferred role on create & join + selectRole free/bot-swap/human-taken
  const { room } = manager.createRoom('u1', 'Alice', 's1', 'operator');
  assert.equal(room.players[0].role, 'operator');

  const { player: p2 } = manager.joinRoom(room.roomId, 'u2', 'Bob', 's2', 'manual');
  assert.equal(p2.role, 'manual');

  // Switch u2 to unoccupied 'radar'
  manager.selectRole(room.roomId, 'u2', 'radar');
  assert.equal(p2.role, 'radar');

  // Trying to take u1's human-occupied 'operator' must fail with ROLE_TAKEN
  assert.throws(
    () => manager.selectRole(room.roomId, 'u2', 'operator'),
    (err: unknown) => err instanceof RoomError && err.code === 'ROLE_TAKEN',
  );

  // Add bot (takes remaining 'manual'), then u1 swaps with bot to become 'manual'
  const { bot } = manager.addBot(room.roomId, 'u1');
  assert.equal(bot.role, 'manual');
  manager.selectRole(room.roomId, 'u1', 'manual');
  assert.equal(room.players[0].role, 'manual');
  assert.equal(bot.role, 'operator');

  console.log('[r3] Test 0 (Random default & role selection/swap) passed');
}

async function main(): Promise<void> {
  testRoleSelectionAndRandomDefault();
  testRoleScopedViewsAndRoomLeave();
  const sampleRoom = createSampleRoom();
  testRatingAndOverclockCap();
  testStrictReportValidationAndDesensitization(sampleRoom);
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
