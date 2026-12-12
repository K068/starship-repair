import { applyRouteBonus } from './route.js';
import assert from 'node:assert/strict';
import {
  ALL_ROLES,
  DIFFICULTIES,
  BRIEFING_DURATION_MS,
  GAME_DURATION_SEC,
  MAX_OVERCLOCK_LEVEL,
  OPERATION_FEEDBACK_DURATION_MS,
  STATE_BROADCAST_INTERVAL_MS,
  rotateRole,
  type ActiveCrisis,
  type PlayerRole,
  type Player,
  type RoomState,
} from '@starship/shared';
import { computeRatingForRoom, GameEngine } from './gameEngine.js';
import { createInitialStats, RoomError, RoomManager } from './roomManager.js';
import { createMatchPlan, evaluateRuleCondition, generateMatchData } from './ruleGenerator.js';

function makeRoom(phase: RoomState['phase'] = 'PLAYING'): RoomState {
  const manager = new RoomManager();
  const { room } = manager.createRoom('a', 'A', 's-a', 'radar');
  manager.joinRoom(room.roomId, 'b', 'B', 's-b', 'operator');
  manager.joinRoom(room.roomId, 'c', 'C', 's-c', 'manual');
  room.phase = phase;
  return room;
}

function makeConditionalCrisis(
  room: RoomState,
  branch: 'primary' | 'alternate',
  now = 1000,
): ActiveCrisis {
  const { panelControls, manualRules } = generateMatchData();
  room.panelControls = panelControls;
  room.manualRules = manualRules;
  const rule = manualRules.find((item) => item.condition);
  assert.ok(rule?.condition);
  const condition = rule.condition;
  const matches = evaluateRuleCondition(condition.type, {
    shipHealth: room.shipHealth,
    sharedPower: room.sharedPower,
    panelControls,
  });
  const selected = branch === 'primary' ? matches : !matches;
  return {
    crisisId: 'crisis_test',
    callSign: 'ALPHA' as const,
    kind: 'sequence',
    ruleId: rule.ruleId,
    ruleNumber: rule.ruleNumber,
    ruleTitle: rule.title,
    category: rule.category,
    visualCue: rule.visualCue,
    steps: selected ? rule.steps : condition.altSteps,
    currentStepIndex: 0,
    startedAt: now,
    deadlineAt: now + 10000,
    damageOnFail: 20,
    reported: true,
    corrected: false,
    branch: {
      type: condition.type,
      description: condition.description,
      branch,
      label: `锁定 ${branch}`,
      evaluatedAt: now,
      snapshot: {
        shipHealth: room.shipHealth,
        sharedPower: room.sharedPower,
        redInTopRow: panelControls.some((c) => c.position < 4 && c.color === 'red'),
      },
    },
  };
}

function testFrozenBranchProjection(): void {
  for (let seed = 0; seed < 30; seed += 1) {
    const room = makeRoom();
    const crisis = makeConditionalCrisis(room, seed % 2 === 0 ? 'primary' : 'alternate');
    room.activeCrises = [crisis];
    const manager = new RoomManager();
    // buildClientView is stateless with respect to the manager's own room map.
    const radarView = manager.buildClientView(room, 'a');
    const manualView = manager.buildClientView(room, 'c');
    const activeRule = manualView.manualRules.find((rule) => rule.ruleId === crisis.ruleId);
    assert.ok(activeRule);
    assert.equal(radarView.activeCrises[0].branch?.branch, crisis.branch?.branch);
    assert.equal(
      'activeBranch' in activeRule,
      false,
      'The handbook must not receive the live branch',
    );
    assert.equal(
      'activeFaults' in activeRule,
      false,
      'The handbook must not receive live fault annotations',
    );
    assert.equal('steps' in radarView.activeCrises[0], false, 'Radar view omits solution steps');

    // Simulate HUD values changing after spawn; the radar's frozen branch must not move.
    room.shipHealth = room.shipHealth > 60 ? 20 : 100;
    room.sharedPower = room.sharedPower >= 60 ? 10 : 100;
    const afterRadar = manager.buildClientView(room, 'a');
    assert.equal(
      afterRadar.activeCrises[0].branch?.snapshot.shipHealth,
      crisis.branch?.snapshot.shipHealth,
    );
  }
  console.log('[p0] Frozen radar branch and annotation-free handbook passed (30 matches)');
}

function testBotHandbookIsolation(): void {
  const room = makeRoom();
  const crisis = makeConditionalCrisis(room, 'alternate');
  room.activeCrises = [crisis];
  room.actionLogs = [
    {
      id: 'secret',
      timestamp: 1,
      elapsedSec: 62,
      type: 'DISRUPT_TRIGGERED',
      detail: 'AI 已篡改 CORE-01 手册，仅雷达端收到绝密警告',
    },
  ];
  const manager = new RoomManager();
  const radarView = manager.buildClientView(room, 'a');
  const operatorView = manager.buildClientView(room, 'b');
  const manualView = manager.buildClientView(room, 'c');
  assert.equal(radarView.actionLogs.length, 1);
  assert.equal(operatorView.actionLogs.length, 1);
  assert.equal(manualView.actionLogs.length, 0);
  assert.ok(
    !operatorView.actionLogs.some((log) => log.detail.includes('绝密')),
    'Operator must never receive the exact true-step secret via logs',
  );
  assert.ok(
    !manualView.actionLogs.some((log) => log.detail.includes('CORE-01')),
    'Manual must never receive the corrupted rule identity via logs',
  );
  console.log('[p0] Bot handbook role isolation passed');
}

function testBriefingAndRatingBoundaries(): void {
  assert.equal(BRIEFING_DURATION_MS, 3000);
  assert.equal(MAX_OVERCLOCK_LEVEL, 3);
  const room = makeRoom('BRIEFING');
  room.briefingEndsAt = Date.now() + BRIEFING_DURATION_MS;
  assert.equal(room.activeCrises.length, 0, 'Briefing starts without a crisis');
  assert.equal(room.elapsedSec, 0, 'Briefing does not consume the 120s match clock');
  assert.equal(room.remainingSec, GAME_DURATION_SEC);

  room.phase = 'RESULT';
  room.shipHealth = 100;
  room.elapsedSec = 100;
  for (const player of room.players) {
    player.stats = createInitialStats();
  }
  assert.equal(
    computeRatingForRoom(room, true),
    'A',
    'A/C contributions are required for a flawless S',
  );
  room.players.find((p) => p.role === 'radar')!.stats.radarReports = 1;
  room.players.find((p) => p.role === 'manual')!.stats.manualLookups = 1;
  assert.equal(computeRatingForRoom(room, true), 'S');
  room.players[1].stats.wrongOps = 1;
  assert.notEqual(computeRatingForRoom(room, true), 'S', 'One wrong op cannot earn S');
  assert.equal(computeRatingForRoom(room, false), 'F');
  console.log('[p0] Briefing and rating boundaries passed');
}

function testSocketBindingAuthorization(): void {
  const manager = new RoomManager();
  const { room } = manager.createRoom('host', 'Host', 's-host', 'radar');
  assert.deepEqual(manager.getSocketBinding('s-host'), {
    roomId: room.roomId,
    clientId: 'host',
  });
  assert.equal(manager.getSocketBinding('s-impostor'), undefined);
  room.phase = 'PLAYING';
  assert.throws(
    () => manager.leaveRoom(room.roomId, 'host'),
    (err: unknown) => err instanceof RoomError && err.code === 'INVALID_PHASE',
  );
  console.log('[p0] Socket binding and in-game leave guard passed');
}

const BOT_LABEL_BY_ROLE: Record<PlayerRole, string> = {
  radar: 'AI-雷达鸭',
  operator: 'AI-电工侠',
  manual: 'AI-手册君',
};

function testClientClockConsistency(): void {
  const manager = new RoomManager();
  const { room } = manager.createRoom('host', 'Host', 's-host', 'radar');
  const now = Date.now() - 5000;
  const view = manager.buildClientView(room, 'host', now, 4);
  assert.equal(view.serverNow, now);
  assert.equal(view.serverSentAt, now);
  assert.equal(view.serverTimeScale, 4);
  console.log('[p0] Client clock fields share one server-clock sample passed');
}

async function testP1FeedbackAndCallSigns(): Promise<void> {
  const manager = new RoomManager();
  const sfx: string[] = [];
  const clock = { now: 0 };
  const engine = new GameEngine(
    manager,
    {
      onStateChanged: (_room, simNow) => {
        clock.now = simNow;
      },
      onSfxTrigger: (_roomId, payload) => {
        if (payload.message) sfx.push(payload.message);
      },
    },
    { timeScale: 12 },
  );
  const { room } = manager.createRoom('a', 'A', 's-a', 'radar');
  manager.joinRoom(room.roomId, 'b', 'B', 's-b');
  manager.joinRoom(room.roomId, 'c', 'C', 's-c');
  for (const [clientId, role] of [
    ['a', 'radar'],
    ['b', 'operator'],
    ['c', 'manual'],
  ] as const) {
    const player = room.players.find((item) => item.clientId === clientId)!;
    const occupant = room.players.find(
      (item) => item.clientId !== clientId && item.role === role,
    );
    if (occupant) {
      occupant.role = player.role;
      player.role = role;
    } else {
      player.role = role;
    }
  }
  room.players[1].isReady = true;
  room.players[2].isReady = true;
  room.players[0].isReady = true;
  engine.startGame(room.roomId, 'a', true);
  assert.equal(room.panelLayoutVersion, 1);

  // The first fault lands on the next tick rather than at the starting gun.
  for (let waited = 0; room.activeCrises.length === 0 && waited < 2000; waited += 20) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(room.activeCrises.length, 1, 'A fault appears shortly after the start');
  assert.equal(room.activeCrises[0].callSign, 'ALPHA');

  const crisis = room.activeCrises[0];
  const radarView = manager.buildClientView(room, 'a', clock.now);
  let manualView = manager.buildClientView(room, 'c', clock.now);
  assert.equal(radarView.activeCrises[0]?.callSign, 'ALPHA');
  assert.equal(radarView.activeCrises[0]?.isPriority, false);
  assert.equal(radarView.lastOperationFeedback, null);
  // The handbook never carries live fault state, before or after a radar report.
  assert.equal(crisis.reported, false);
  const exposesLiveState = (rules: typeof manualView.manualRules): boolean =>
    rules.some((rule) => 'activeFaults' in rule || 'activeBranch' in rule);
  assert.equal(exposesLiveState(manualView.manualRules), false);

  engine.handleRadarReport(room.roomId, 'a', crisis.crisisId);
  assert.equal(room.players.find((p) => p.role === 'radar')!.stats.radarReports, 1);
  manualView = manager.buildClientView(room, 'c', clock.now);
  assert.equal(exposesLiveState(manualView.manualRules), false);

  const step = crisis.steps[0];
  engine.handleOperateControl(room.roomId, 'b', step.controlId, step.actionType);
  assert.equal(room.lastOperationFeedback?.correct, true);
  assert.equal(room.lastOperationFeedback?.callSign, 'ALPHA');
  assert.ok(room.players.find((p) => p.role === 'manual')!.stats.manualLookups >= 1);
  assert.ok(sfx.some((message) => message.includes('ALPHA')));
  const operatorView = manager.buildClientView(room, 'b', clock.now);
  assert.equal(operatorView.lastOperationFeedback?.callSign, 'ALPHA');
  assert.equal(operatorView.lastOperationFeedback?.correct, true);
  assert.equal(operatorView.panelLayoutVersion, 1);
  assert.equal(
    STATE_BROADCAST_INTERVAL_MS,
    500,
    'Client stale threshold must account for the authoritative broadcast interval',
  );
  assert.equal(
    OPERATION_FEEDBACK_DURATION_MS,
    1000,
    'Transient B-side feedback must have a bounded simulated lifetime',
  );
  const alpha: ActiveCrisis = { ...crisis, currentStepIndex: 0, reported: true };
  const bravo: ActiveCrisis = {
    ...crisis,
    crisisId: 'crisis_bravo',
    callSign: 'BRAVO',
    currentStepIndex: 0,
    reported: true,
    deadlineAt: crisis.deadlineAt - 1000,
  };
  room.activeCrises = [alpha, bravo];
  const dualRadarView = manager.buildClientView(room, 'a', clock.now);
  assert.equal(dualRadarView.activeCrises[0]?.isPriority, false);
  assert.equal(dualRadarView.activeCrises[1]?.callSign, 'BRAVO');
  assert.equal(dualRadarView.activeCrises[1]?.isPriority, true);
  const urgentFault = manager
    .buildClientView(room, 'a', clock.now)
    .activeCrises.find((item) => item.crisisId === 'crisis_bravo');
  assert.equal(urgentFault?.deadlineAt, bravo.deadlineAt);
  engine.stopAll();
  console.log('[p0] P1 call signs, feedback and role contributions passed');
}

/** The radar's cipher must be unpressable: no cue colour or shape exists on B's console. */
function testCipherIsSeparateFromConsole(): void {
  for (let seed = 0; seed < 50; seed += 1) {
    const { panelControls, manualRules } = generateMatchData();
    const consoleColors = new Set<string>(panelControls.map((control) => control.color));
    const consoleIcons = new Set<string>(panelControls.map((control) => control.icon));
    const cues = manualRules.map(
      (rule) => `${rule.visualCue.waveColor}|${rule.visualCue.icon}`,
    );

    for (const controlType of ['button', 'toggle', 'valve'] as const) {
      const colors = panelControls
        .filter((control) => control.controlType === controlType)
        .map((control) => control.color);
      assert.equal(
        new Set(colors).size,
        colors.length,
        `Colours must be unique inside the ${controlType} zone`,
      );
    }

    assert.equal(new Set(cues).size, manualRules.length, 'Every rule must have a unique cue');
    for (const rule of manualRules) {
      assert.equal(
        consoleColors.has(rule.visualCue.waveColor),
        false,
        `Cue colour ${rule.visualCue.waveColor} must not exist on the operator console`,
      );
      assert.equal(
        consoleIcons.has(rule.visualCue.icon),
        false,
        `Cue shape ${rule.visualCue.icon} must not exist on the operator console`,
      );
      for (const step of rule.steps) {
        assert.ok(
          panelControls.some((control) => control.id === step.controlId),
          'Every manual step must point at a real console control',
        );
      }
    }
  }
  console.log('[p0] Radar cipher is disjoint from the console passed (50 matches)');
}

function testBotNamesFollowRotatedRoles(): void {
  const manager = new RoomManager();
  const { room } = manager.createRoom('host', 'Host', 's-host', 'radar');
  manager.addBot(room.roomId, 'host');
  manager.addBot(room.roomId, 'host');
  const initial: Array<Pick<Player, 'role' | 'name' | 'isBot'>> = room.players.map(
    (player) => ({
      role: player.role,
      name: player.name,
      isBot: player.isBot,
    }),
  );

  manager.rotateRoles(room);
  assert.deepEqual(
    new Set(room.players.map((player) => player.role)),
    new Set(ALL_ROLES),
    'Rotation must keep exactly one player per role',
  );
  for (const [index, player] of room.players.entries()) {
    assert.equal(player.role, rotateRole(initial[index].role));
    if (player.isBot) {
      assert.equal(player.name, BOT_LABEL_BY_ROLE[player.role]);
      assert.notEqual(player.name, initial[index].name, 'Bot labels must follow their new role');
    } else {
      assert.equal(player.name, initial[index].name, 'Human names must not change');
    }
  }
  console.log('[p0] Bot labels follow rematch role rotation passed');
}

function testRouteRelay() {
  const manager = new RoomManager();
  const engine = new GameEngine(manager, { onStateChanged() {}, onSfxTrigger() {} });
  const { room } = manager.createRoom('a', 'A', 's-a', 'radar');
  manager.joinRoom(room.roomId, 'b', 'B', 's-b', 'operator');
  manager.joinRoom(room.roomId, 'c', 'C', 's-c', 'manual');
  const start = () => {
    for (const player of room.players) player.isReady = true;
    engine.startGame(room.roomId, 'a', true);
    return room.route!;
  };
  try {
    const route = start();
    const act = (client: string, step: number, choice: number) =>
      engine.handleRoute(room.roomId, client, route.id, step, choice);
    for (const [step, leg] of route.legs.entries()) {
      const pilot = room.players.find(player => player.role === leg.role)!;
      const other = room.players.find(player => player !== pilot)!;
      const choice = leg.inputs.indexOf(route.signal);
      assert.equal(manager.buildClientView(room, other.clientId).route!.legs[step].inputs.length, 0);
      act(other.clientId, step, choice);
      act(pilot.clientId, step, -1);
      assert.equal(route.passes.length, step);
      assert.equal(route.mistakes, 0);
      act(pilot.clientId, step, choice);
      act(pilot.clientId, step, choice);
      assert.equal(route.passes.length, step + 1);
    }
    assert.equal(route.status, 'complete');
    for (let i = 0; i <= route.charges; i++) {
      const fault = makeConditionalCrisis(room, 'primary');
      const before = fault.deadlineAt;
      applyRouteBonus(route, fault);
      assert.equal(fault.deadlineAt - before, i < route.charges ? route.seconds * 1000 : 0);
    }
    room.phase = 'RESULT';
    engine.rematch(room.roomId, 'a', true);
    assert.equal(room.route, null);
    const fresh = start();
    assert.notEqual(fresh.id, route.id);
    const first = fresh.legs[0];
    const client = room.players.find(player => player.role === first.role)!.clientId;
    const right = first.inputs.indexOf(fresh.signal);
    act(client, 0, right);
    assert.equal(fresh.passes.length, 0);
    engine.handleRoute(room.roomId, client, fresh.id, 0, (right + 1) % 3);
    assert.equal(fresh.deadline, 14);
    room.elapsedSec = fresh.deadline;
    engine.handleRoute(room.roomId, client, fresh.id, 0, right);
    assert.equal(fresh.status, 'expired');
    assert.equal(fresh.passes.length, 0);
    assert.equal(room.shipHealth, 100);
  } finally {
    engine.disposeRoom(room.roomId);
  }
  console.log('[p0] Route isolation, relay, reward cap, rematch and expiry passed');
}

function testCrewProgression() {
  for (let trial = 0; trial < 50; trial++) {
    for (const mode of ['easy', 'standard', 'crazy'] as const) {
      const plan = createMatchPlan(mode);
      const tamper = plan.disrupts.filter(d => d.type === 'FAKE_MANUAL_RULE');
      assert.equal(tamper.length, { easy: 0, standard: 1, crazy: 2 }[mode]);
      assert.ok(plan.ignitionAtSec + 16 <= DIFFICULTIES[mode].duration);
      assert.ok(plan.disrupts.some(d => ['STATIC', 'ZERO_G', 'LOW_POWER'].includes(d.type)));
      assert.ok(plan.disrupts.every((d, i) => d.atSec >= plan.actStarts[0] &&
        d.atSec < plan.ignitionAtSec && (!i || d.atSec > plan.disrupts[i - 1].atSec)));
    }
  }

  const manager = new RoomManager();
  const engine = new GameEngine(manager, { onStateChanged() {}, onSfxTrigger() {} });
  const { room, player } = manager.createRoom('a', 'A', 's-a', 'radar');
  const id = room.roomId;
  manager.joinRoom(id, 'b', 'B', 's-b', 'operator');
  manager.toggleReady(id, 'a');
  assert.throws(() => engine.setDifficulty(id, 'b', 'easy'), RoomError);
  engine.setDifficulty(id, 'a', 'easy');
  assert.equal(player.isReady, false);
  room.winStreak = 2;
  engine.train(id, 'a', 'begin');
  const t = room.training!;
  engine.train(id, 'b', 'report', t.id, 0);
  engine.train(id, 'a', 'report', 'old', 0);
  assert.equal(t.step, 0);
  engine.train(id, 'a', 'report', t.id, 0);
  assert.equal(t.step, 1);
  engine.train(id, 'a', 'exit', t.id);
  assert.equal(room.phase, 'LOBBY');
  assert.equal(room.players.length, 2);
  assert.equal(room.winStreak, 2);
  manager.addBot(id, 'a');
  manager.toggleReady(id, 'a');
  manager.toggleReady(id, 'b');
  engine.startGame(id, 'a', true);
  engine.setDifficulty(id, 'a', 'crazy');
  assert.equal(room.difficulty, 'easy');
  assert.equal(room.remainingSec, 90);
  engine.stopAll();
  console.log('[v2.5] Plans, difficulty selection, isolated drills and stale inputs passed');
}

testCrewProgression();
testRouteRelay();
testFrozenBranchProjection();
testBotHandbookIsolation();
testBriefingAndRatingBoundaries();
testSocketBindingAuthorization();
testClientClockConsistency();
testCipherIsSeparateFromConsole();
testBotNamesFollowRotatedRoles();

async function main(): Promise<void> {
  await testP1FeedbackAndCallSigns();
  console.log('ALL P0 UNIT TESTS PASSED');
}

void main();
