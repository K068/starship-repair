import { mock } from 'node:test';
import { createEmergencyRuntime, setHold, startIgnition, tickEmergency, type EmergencyHost } from './engineEmergency.js';
import assert from 'node:assert/strict';
import {
  VALID_ACTIONS_BY_CONTROL_TYPE,
  type PlayerRole,
  type RoomState,
} from '@starship/shared';
import { computeRatingForRoom, GameEngine } from './gameEngine.js';
import { createInitialStats, RoomManager } from './roomManager.js';
import type { MatchPlan } from './ruleGenerator.js';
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

/** No surprises: one fault at a time, no directives, and a long clock. */
const QUIET_PLAN: MatchPlan = {
  actStarts: [40, 70, 100],
  calibrationAt: [],
  disrupts: [],
  emergencies: [],
  ignitionAtSec: 115,
  crisisTimeoutMs: [60000, 60000, 60000, 60000],
  crisisSteps: [1, 1, 1, 1],
};

function makeFixture(plan?: MatchPlan): Fixture {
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
    { timeScale: 20, plan },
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

async function testDoubleTapMerging(): Promise<void> {
  const { room, engine } = makeFixture(QUIET_PLAN);
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.activeCrises.length > 0, 'first crisis');
    const crisis = room.activeCrises[0];
    const button = room.panelControls.find((control) => control.controlType === 'button')!;
    const operator = room.players.find((p) => p.role === 'operator')!;
    const doubleStep = {
      controlId: button.id,
      color: button.color,
      icon: button.icon,
      controlType: 'button' as const,
      actionType: 'double_tap' as const,
    };

    // 1) A lone tap on a double-tap step is held back for a moment, then costs.
    crisis.steps = [doubleStep];
    crisis.currentStepIndex = 0;
    engine.handleOperateControl(room.roomId, 'b', button.id, 'tap');
    assert.equal(room.lastOperationFeedback, null, 'The first tap of a pair must not be judged');
    assert.equal(operator.stats.wrongOps, 0);
    // Wait for the settle, then look at the log rather than the live power meter,
    // which keeps recovering while the match runs.
    await until(() => operator.stats.wrongOps === 1, 'lone tap settles as a mistake');
    assert.ok(
      room.actionLogs.some((log) => log.type === 'OP_WRONG' && log.detail.includes('电力 -20')),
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
    fresh.steps = [{ ...doubleStep, actionType: 'tap' }];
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

/* 2. An idle crew never wins: the finale does not run itself. */
async function testIdleCrewLoses(): Promise<void> {
  const { room, engine } = makeFixture();
  try {
    engine.startGame(room.roomId, 'a', true);
    // An idle crew would explode long before the finale; keep the hull up to get there.
    await until(() => {
      room.shipHealth = 100;
      return room.phase === 'RESULT';
    }, 'match end');
    assert.equal(room.result?.victory, false);
    assert.ok(
      room.result?.reason.includes('点火') || room.result?.reason.includes('超时'),
      'An idle crew loses to the ignition or the clock',
    );
    assert.ok(room.elapsedSec >= 60, 'The match runs most of its length before it ends');
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Idle crew cannot win passed');
}

/* 3. A wrong operation with 5 hull left ends the game. */
async function testShipExploded(): Promise<void> {
  const { room, engine } = makeFixture(QUIET_PLAN);
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.activeCrises.length > 0, 'first crisis');
    room.shipHealth = 5;
    const expected = room.activeCrises[0].steps[0];
    const original = room.panelControls.find((control) => control.id === expected.controlId)!;
    // Same kind of control: every kind of control only accepts its own actions.
    const other = room.panelControls.find(
      (control) => control.controlType !== 'button' && control.id !== original.id,
    )!;
    engine.handleOperateControl(room.roomId, 'b', other.id, VALID_ACTIONS_BY_CONTROL_TYPE[other.controlType][0]);
    assert.equal(room.phase, 'RESULT');
    assert.equal(room.result?.victory, false);
    assert.equal(room.result?.reason, '船体归零，拼夕夕号解体');
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Ship exploded passed');
}

/* 4. Directives: one nobody answers costs hull; one answered in time pays out.
 *    The crew's real faults keep ticking throughout, so the board stays calm here. */
const EMERGENCY_PLAN: MatchPlan = {
  ...QUIET_PLAN,
  emergencies: [{ atSec: 2, kind: 'HOLD', targetRole: 'operator', holderRole: 'radar' }],
};

async function testEmergencyTimeout(): Promise<void> {
  const { room, engine } = makeFixture(EMERGENCY_PLAN);
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.emergency?.kind === 'HOLD', 'a directive');
    assert.equal(room.emergency?.targetRole, 'operator');
    const hullBefore = room.shipHealth;
    await until(() => room.emergency === null, 'directive to expire');
    assert.equal(room.shipHealth, hullBefore - 10, 'A missed directive costs 10 hull');
    assert.equal(
      room.players.find((p) => p.role === 'operator')!.stats.emergenciesFailed,
      1,
      'The named player carries the miss',
    );
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Directive timeout passed');
}

async function testEmergencyHold(): Promise<void> {
  const { room, engine } = makeFixture(EMERGENCY_PLAN);
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.emergency?.kind === 'HOLD', 'a directive');
    const hullBefore = room.shipHealth;
    engine.handleEmergencyHoldStart(room.roomId, 'b');
    await until(() => room.emergency === null, 'the hold to complete');
    assert.equal(room.shipHealth, hullBefore, 'A directive answered in time costs nothing');
    assert.equal(
      room.players.find((p) => p.role === 'operator')!.stats.emergenciesDone,
      1,
      'The named player gets the credit',
    );
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Directive hold passed');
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

async function testHardware(): Promise<void> {
  const { room, engine } = makeFixture(QUIET_PLAN);
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.activeCrises.length > 0, 'hardware crisis');
    const crisis = room.activeCrises[0];
    crisis.steps = room.panelControls.flatMap((control) =>
      (['guard', 'lever', 'cable'].includes(control.controlType)
        ? VALID_ACTIONS_BY_CONTROL_TYPE[control.controlType]
        : []
      ).map((actionType) => ({
        controlId: control.id,
        color: control.color,
        icon: control.icon,
        controlType: control.controlType,
        actionType,
      })),
    );
    assert.equal(crisis.steps.length, 4);
    for (const step of crisis.steps) {
      const before = crisis.currentStepIndex;
      engine.handleOperateControl(room.roomId, 'b', step.controlId, 'tap');
      assert.equal(crisis.currentStepIndex, before);
      engine.handleOperateControl(room.roomId, 'b', step.controlId, step.actionType);
      assert.equal(crisis.currentStepIndex, before + 1);
    }
    assert.ok(!room.activeCrises.includes(crisis));
    assert.equal(room.players.find((p) => p.role === 'operator')!.stats.wrongOps, 0);
  } finally {
    engine.stopAll();
  }
  console.log('[p3] Guard, both lever positions and cable resolved a live fault');
}

/* 6. Wrong operations drain power, cut the handbook, and cost the operator stats. */
async function testWrongOperation(): Promise<void> {
  const { room, engine } = makeFixture(QUIET_PLAN);
  try {
    engine.startGame(room.roomId, 'a', true);
    await until(() => room.activeCrises.length > 0, 'first crisis');
    const expected = room.activeCrises[0].steps[0];
    const original = room.panelControls.find((control) => control.id === expected.controlId)!;
    const other = room.panelControls.find(
      (control) => control.controlType !== 'button' && control.id !== original.id,
    )!;
    room.sharedPower = 40;
    engine.handleOperateControl(room.roomId, 'b', other.id, VALID_ACTIONS_BY_CONTROL_TYPE[other.controlType][0]);
    assert.equal(room.shipHealth, 95);
    assert.ok(room.sharedPower <= 20.5, 'A wrong op costs 20 power');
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
      radarReports: 1,
      manualLookups: 3,
    };
  }
  assert.equal(computeRatingForRoom(room, true), 'S');
  const radar = room.players.find((p) => p.role === 'radar')!;
  radar.stats.radarReports = 0;
  radar.stats.radarDenoise = 0;
  radar.stats.radarStabilize = 0;
  assert.equal(computeRatingForRoom(room, true), 'A', 'An idle radar cannot earn S');
  radar.stats.radarReports = 1;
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
  }
  // Two missed directives cost ten points: 100 stays an A, 70 falls to a B.
  operator.stats.emergenciesFailed = 2;
  assert.equal(computeRatingForRoom(room, true), 'A');
  room.shipHealth = 70;
  assert.equal(computeRatingForRoom(room, true), 'B', 'Missed directives reach the score');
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

async function testInputBoundaries(): Promise<void> {
  for (const gap of [449, 450, 451]) {
    const { room, engine } = makeFixture(QUIET_PLAN);
    try {
      engine.startGame(room.roomId, 'a', true);
      await until(() => room.activeCrises.length > 0, 'a double-tap target');
      const crisis = room.activeCrises[0];
      const button = room.panelControls.find(c => c.controlType === 'button')!;
      crisis.steps = [{
        controlId: button.id, color: button.color, icon: button.icon,
        controlType: 'button', actionType: 'double_tap',
      }];
      let now = 1000;
      const clock = mock.method(performance, 'now', () => now);
      try {
        engine.handleOperateControl(room.roomId, 'b', button.id, 'tap');
        now += gap;
        engine.handleOperateControl(room.roomId, 'b', button.id, 'tap');
        assert.equal(crisis.currentStepIndex, gap <= 450 ? 1 : 0);
        assert.equal(room.players.find(p => p.role === 'operator')!.stats.wrongOps, gap > 450 ? 1 : 0);
      } finally {
        clock.mock.restore();
      }
    } finally {
      engine.stopAll();
    }
  }
  console.log('[p3] Double tap at 449, 450 and 451 ms passed');
}

function testContinuousHold(): void {
  const { room } = makeFixture(QUIET_PLAN);
  const runtime = createEmergencyRuntime();
  const host: EmergencyHost = {
    simNow: 0, holdNow: 0, log() {}, announce() {}, damage: () => true, reward() {},
    close: () => { room.emergency = null; },
  };
  startIgnition(room, host);
  const event = room.emergency!;
  event.stage = 'hold';
  const hold = (index: number, down: boolean, holdNow: number) => {
    const p = room.players[index];
    setHold(room, { ...host, holdNow }, runtime, p.role, p.clientId, down);
  };
  const tick = (holdNow: number) => tickEmergency(room, { ...host, holdNow }, runtime);
  hold(0, true, 0);
  hold(1, true, 0);
  hold(2, true, 250);
  assert.equal(tick(1750), 'running');
  assert.equal(event.progress, 0.75);
  hold(1, false, 1800);
  assert.equal(event.progress, 0);
  hold(1, true, 1810);
  assert.equal(tick(3809), 'running');
  assert.equal(tick(3810), 'ignited');
  console.log('[p3] Continuous ignition hold restart passed');
}

async function main(): Promise<void> {
  testContinuousHold();
  await testInputBoundaries();
  await testDoubleTapMerging();
  await testCrisisTimeout();
  await testIdleCrewLoses();
  await testShipExploded();
  await testEmergencyTimeout();
  await testEmergencyHold();
  testReconnect();
  await testHardware();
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
