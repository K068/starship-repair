import assert from 'node:assert/strict';
import {
  GAME_DURATION_SEC,
  type PlayerRole,
  type RoomState,
} from '@starship/shared';
import { computeRatingForRoom, GameEngine } from './gameEngine.js';
import { createInitialStats, RoomManager } from './roomManager.js';
import { buildUserPrompt } from './aiService.js';

/**
 * P3 failure-path tests. They use the engine and room manager only; no server is started.
 * The engine advances its own simulated clock on a real timer, so tests wait on wall-clock
 * time with a short poll. Every room gets a fresh engine and is stopped when the test ends.
 */

const POLL_MS = 5;

interface Fixture {
  room: RoomState;
  engine: GameEngine;
  manager: RoomManager;
}

function makeFixture(): Fixture {
  const manager = new RoomManager();
  const { room } = manager.createRoom('a', 'radar-name', 's-a', 'radar');
  manager.joinRoom(room.roomId, 'b', 'operator-name', 's-b', 'operator');
  manager.joinRoom(room.roomId, 'c', 'manual-name', 's-c', 'manual');
  const engine = new GameEngine(
    manager,
    {
      onStateChanged: () => undefined,
      onSfxTrigger: () => undefined,
    },
    { timeScale: 20 },
  );
  for (const player of room.players) {
    player.isReady = true;
  }
  return { room, engine, manager };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(predicate: () => boolean, label: string): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > 20000) {
      throw new Error(`Timed out waiting for: ${label}`);
    }
    await sleep(POLL_MS);
  }
}

/** Advance the match without any human input. */
async function runSilently(fixture: Fixture, stopWhen: () => boolean, label: string): Promise<void> {
  fixture.engine.startGame(fixture.room.roomId, 'a', true);
  try {
    await until(stopWhen, label);
  } finally {
    fixture.engine.stopAll();
  }
}

/* 0. Two quick plain taps on one button count as the manual's "连按 2 次". */
async function testDoubleTapMerging(): Promise<void> {
  const { room, engine } = makeFixture();
  try {
    engine.startGame(room.roomId, 'a', true);
    const crisis = room.activeCrises[0];
    const button = room.panelControls.find((control) => control.controlType === 'button')!;
    const operator = room.players.find((p) => p.role === 'operator')!;

    // 1) A lone tap on a double-tap step is held back for a moment, then costs.
    crisis.steps[0].actionType = 'double_tap';
    crisis.steps[0].controlId = button.id;
    engine.handleOperateControl(room.roomId, 'b', button.id, 'tap');
    assert.equal(room.lastOperationFeedback, null, 'The first tap of a pair must not be judged');
    assert.equal(operator.stats.wrongOps, 0);
    // Wait for the settle, then look at the log rather than the live power meter,
    // which keeps recovering while the match runs.
    await until(() => operator.stats.wrongOps === 1, 'lone tap settles as a mistake');
    assert.ok(
      room.actionLogs.some((log) => log.type === 'OP_WRONG' && log.detail.includes('电力 -25')),
      'A settled lone tap costs the usual power',
    );

    // 2) Two quick taps on one button complete a double-tap step.
    crisis.currentStepIndex = 0;
    room.comboCount = 0;
    engine.handleOperateControl(room.roomId, 'b', button.id, 'tap');
    engine.handleOperateControl(room.roomId, 'b', button.id, 'tap');
    assert.equal(crisis.currentStepIndex, 1, 'Two taps become one double tap');
    assert.equal(operator.stats.correctOps, 1);

    // 3) A plain-tap step is judged on the first press, with no waiting.
    await until(() => room.activeCrises.length > 0, 'a fresh crisis');
    const fresh = room.activeCrises[0];
    fresh.currentStepIndex = 0;
    fresh.steps[0].actionType = 'tap';
    fresh.steps[0].controlId = button.id;
    engine.handleOperateControl(room.roomId, 'b', button.id, 'tap');
    assert.equal(fresh.currentStepIndex, 1, 'A plain tap step completes at once');
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Double-tap merging passed');
}

/* 1. An ignored crisis times out and costs hull. */
async function testCrisisTimeout(): Promise<void> {
  const { room, engine } = makeFixture();
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.players[0].stats.crisisTimeouts >= 1, 'crisis timeout');
    assert.equal(room.shipHealth, 80, 'One Act 1 timeout costs 20 hull');
    assert.equal(room.comboCount, 0);
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Crisis timeout passed');
}

/* 2. Nobody warps at the end of the 120s clock. */
async function testWarpTimeout(): Promise<void> {
  const { room, engine } = makeFixture();
  try {
    engine.startGame(room.roomId, 'a', true);
    // An idle crew explodes long before 120s; keep the hull up to reach the clock.
    await until(
      () => {
        room.shipHealth = 100;
        return room.phase === 'RESULT';
      },
      'match end',
    );
    assert.equal(room.result?.victory, false);
    assert.equal(room.result?.reason, '倒计时结束未能完成曲速点火，飞船漂流解体！');
    assert.equal(room.elapsedSec, GAME_DURATION_SEC);
  } finally {
    engine.stopAll();
  }
  console.log('[p3] 120s warp timeout passed');
}

/* 3. A wrong operation with 5 hull left ends the game. */
async function testShipExploded(): Promise<void> {
  const { room, engine } = makeFixture();
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.activeCrises.length > 0, 'first crisis');
    room.shipHealth = 5;
    const expected = room.activeCrises[0].steps[0];
    const other = room.panelControls.find(
      (control) => control.id !== expected.controlId,
    )!;
    engine.handleOperateControl(room.roomId, 'b', other.id, expected.actionType);
    assert.equal(room.phase, 'RESULT');
    assert.equal(room.result?.victory, false);
    assert.equal(room.result?.reason, '船体耐久归零，拼夕夕号在宇宙中解体爆炸！');
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Ship exploded passed');
}

/* 4. Holding the sync button alone cannot pass the window. */
async function testSyncFailure(): Promise<void> {
  const { room, engine } = makeFixture();
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.phase === 'SYNC_RELEASE', 'first sync window');
    const hullBefore = room.shipHealth;
    engine.handleSyncHoldStart(room.roomId, 'b');
    await until(() => room.phase === 'PLAYING', 'sync window to close');
    assert.equal(room.players[0].stats.missedSyncs, 1);
    assert.equal(hullBefore - room.shipHealth, 20, 'First failed sync costs 20 hull');
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Sync failure passed');
}

/* 5. A player who drops mid-match can reclaim the same seat. */
function testReconnect(): void {
  const { room, manager } = makeFixture();
  room.phase = 'PLAYING';
  const dropped = manager.handleDisconnect('s-b');
  assert.ok(dropped);
  assert.equal(dropped.player.isConnected, false);
  assert.equal(dropped.player.role, 'operator');
  const back = manager.joinRoom(room.roomId, 'b', 'B again', 's-b2');
  assert.equal(back.reconnected, true);
  assert.equal(back.player.isConnected, true);
  assert.equal(back.player.socketId, 's-b2');
  assert.equal(back.player.role, 'operator', 'Reconnecting keeps the seat and role');
  room.phase = 'LOBBY';
  manager.leaveRoom(room.roomId, 'b');
  manager.leaveRoom(room.roomId, 'c');
  const last = manager.leaveRoom(room.roomId, 'a');
  assert.equal(last.room, null, 'The room is deleted when the last player leaves');
  assert.equal(manager.getRoomCount(), 0);
  console.log('[p3] Mid-match reconnect and room cleanup passed');
}

/* 6. Wrong operations drain power, cut the handbook, and cost the operator stats. */
async function testWrongOperation(): Promise<void> {
  const { room, engine } = makeFixture();
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.activeCrises.length > 0, 'first crisis');
    const expected = room.activeCrises[0].steps[0];
    const other = room.panelControls.find(
      (control) => control.id !== expected.controlId,
    )!;
    const powerBefore = room.sharedPower;
    room.sharedPower = 40;
    engine.handleOperateControl(room.roomId, 'b', other.id, expected.actionType);
    assert.equal(room.shipHealth, 95);
    assert.ok(room.sharedPower <= powerBefore - 24, 'Wrong op costs about 25 power');
    assert.equal(room.manualBlackoutUntil === null, false, 'Low power blacks out the handbook');
    assert.equal(room.players.find((p) => p.role === 'operator')!.stats.wrongOps, 1);
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Wrong operation penalties passed');
}

/* 7. Ratings react to each failure type. */
function testRatingPenalties(): void {
  const { room } = makeFixture();
  room.shipHealth = 100;
  room.elapsedSec = 100;
  for (const player of room.players) {
    player.stats = {
      ...createInitialStats(),
      radarAnnouncements: 3,
      manualLookups: 3,
    };
  }
  assert.equal(computeRatingForRoom(room, true), 'S');
  const radar = room.players.find((p) => p.role === 'radar')!;
  radar.stats.radarAnnouncements = 0;
  radar.stats.radarDenoise = 0;
  radar.stats.radarStabilize = 0;
  assert.equal(computeRatingForRoom(room, true), 'A', 'An idle radar cannot earn S');
  radar.stats.radarAnnouncements = 3;
  const operator = room.players.find((p) => p.role === 'operator')!;
  operator.stats.wrongOps = 1;
  assert.equal(computeRatingForRoom(room, true), 'A', 'One wrong op costs two points');
  operator.stats.wrongOps = 0;
  operator.stats.blackoutsCaused = 1;
  assert.equal(computeRatingForRoom(room, true), 'A');
  operator.stats.blackoutsCaused = 0;
  for (const player of room.players) {
    player.stats.crisisTimeouts = 1;
  }
  assert.equal(computeRatingForRoom(room, true), 'A');
  for (const player of room.players) {
    player.stats.crisisTimeouts = 0;
    player.stats.missedSyncs = 1;
  }
  // One missed sync costs 6 points; 100 - 6 is still an A, so start lower to see it.
  room.shipHealth = 80;
  for (const player of room.players) {
    player.stats.missedSyncs = 0;
  }
  assert.equal(computeRatingForRoom(room, true), 'A');
  for (const player of room.players) {
    player.stats.missedSyncs = 1;
  }
  assert.equal(computeRatingForRoom(room, true), 'B', 'One missed sync costs six points');
  room.shipHealth = 40;
  assert.equal(computeRatingForRoom(room, true), 'C', 'Low hull earns C');
  assert.equal(computeRatingForRoom(room, false), 'F', 'A defeat is always F');
  console.log('[p3] Rating penalties passed');
}

/* 8. The battle report prompt never contains a nickname. */
function testPromptHasNoNames(): void {
  const { room } = makeFixture();
  room.players[0].name = 'ZZSECRETNAME';
  const prompt = buildUserPrompt(room);
  assert.equal(prompt.includes('ZZSECRETNAME'), false);
  assert.equal(prompt.includes('radar-name'), false);
  console.log('[p3] Battle report prompt has no nicknames passed');
}

/* 9. Every mix of 1 or 2 humans with bots keeps one player per role and finishes a match. */
async function testHumanBotMixes(): Promise<void> {
  const mixes: PlayerRole[][] = [
    ['radar'],
    ['operator'],
    ['manual'],
    ['radar', 'operator'],
    ['radar', 'manual'],
    ['operator', 'manual'],
  ];
  for (const humans of mixes) {
    const manager = new RoomManager();
    const first = humans[0];
    const { room } = manager.createRoom('solo', 'solo-name', 's-solo', first);
    if (humans.length === 2) {
      manager.joinRoom(room.roomId, 'second', 'second-name', 's-second', humans[1]);
    }
    for (let i = 0; i < 3 - humans.length; i += 1) {
      manager.addBot(room.roomId, 'solo');
    }
    const engine = new GameEngine(
      manager,
      { onStateChanged: () => undefined, onSfxTrigger: () => undefined },
      { timeScale: 20 },
    );
    for (const player of room.players) {
      if (!player.isBot) player.isReady = true;
    }
    try {
      engine.startGame(room.roomId, 'solo', true);
      await until(() => room.phase === 'RESULT', 'bot-filled match');
      assert.equal(
        new Set(room.players.map((p) => p.role)).size,
        3,
        `three distinct roles for humans ${humans.join('+')}`,
      );
      assert.equal(room.players.length, 3);
    } finally {
      engine.stopAll();
    }
  }
  console.log('[p3] 1- and 2-human matches with bots passed');
}

async function main(): Promise<void> {
  await testDoubleTapMerging();
  await testCrisisTimeout();
  await testWarpTimeout();
  await testShipExploded();
  await testSyncFailure();
  testReconnect();
  await testWrongOperation();
  testRatingPenalties();
  testPromptHasNoNames();
  await testHumanBotMixes();
  console.log('ALL P3 TESTS PASSED');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
