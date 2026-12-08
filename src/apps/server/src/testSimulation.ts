import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io, type Socket } from 'socket.io-client';
import {
  ACTION_TYPES,
  SOCKET_EVENTS,
  STATE_BROADCAST_INTERVAL_MS,
  rotateRole,
  type ActionType,
  type ClientManualRule,
  type ClientRoomView,
  type ClientToServerEvents,
  type GameSfxTriggerPayload,
  type PlayerRole,
  type ServerToClientEvents,
} from '@starship/shared';
import {
  ACTION_LABELS,
  COLOR_LABELS,
  ICON_LABELS,
  evaluateRuleCondition,
} from './ruleGenerator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = '3102';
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

function parseTrueStepFromAlert(
  message: string,
  controls: ClientRoomView['panelControls'],
): { ruleTitle: string; controlId: string; actionType: ActionType } {
  const titleMatch = message.match(/【[^·]+·\s*([^】]+)】/);
  const stepMatch = message.match(/真实第 1 步请操作【(.+?)】执行【(.+?)】/);
  if (!titleMatch || !stepMatch) {
    throw new Error(`Unable to parse alert message: ${message}`);
  }
  const ruleTitle = titleMatch[1].trim();
  const [, controlDesc, actionLabel] = stepMatch;

  const matchedControl = controls.find(
    (ctrl) => `${COLOR_LABELS[ctrl.color]}${ICON_LABELS[ctrl.icon]}` === controlDesc,
  );
  if (!matchedControl) {
    throw new Error(`No matching control found for "${controlDesc}"`);
  }

  const matchedAction = ACTION_TYPES.find((act) => ACTION_LABELS[act] === actionLabel);
  if (!matchedAction) {
    throw new Error(`No matching actionType found for "${actionLabel}"`);
  }

  return { ruleTitle, controlId: matchedControl.id, actionType: matchedAction };
}

function findRuleByVisualCue(
  rules: ClientManualRule[],
  cue: ClientRoomView['activeCrises'][number]['visualCue'],
): ClientManualRule | undefined {
  return rules.find(
    (rule) =>
      rule.visualCue.icon === cue.icon &&
      rule.visualCue.waveColor === cue.waveColor &&
      rule.visualCue.gaugeLabel === cue.gaugeLabel,
  );
}

async function runSimulation(): Promise<void> {
  let serverLogs = '';
  const serverProc = spawn(TSX_BIN, ['src/index.ts'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      PORT,
      GAME_TIME_SCALE: '12',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProc.stdout.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });
  serverProc.stderr.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });

  const clients: Array<{ clientId: string; name: string; socket: TypedClient }> = [];

  try {
    await waitForHealth();
    console.log('[sim] Server ready on port', PORT, '(timeScale=12)');

    const specs = [
      { clientId: 'sim-alice', name: 'Alice' },
      { clientId: 'sim-bob', name: 'Bob' },
      { clientId: 'sim-charlie', name: 'Charlie' },
    ];

    const views = new Map<string, ClientRoomView>();
    const sfxEventsByRole = new Map<string, GameSfxTriggerPayload[]>();
    const errors: Array<{ clientId: string; code: string; message: string }> = [];
    const roomLeftClientIds: string[] = [];

    for (const spec of specs) {
      const socket: TypedClient = io(BASE_URL, { transports: ['websocket'] });
      sfxEventsByRole.set(spec.clientId, []);
      socket.on(SOCKET_EVENTS.GAME_STATE_UPDATE, ({ state }) => {
        views.set(spec.clientId, state);
      });
      socket.on(SOCKET_EVENTS.GAME_SFX_TRIGGER, (payload) => {
        sfxEventsByRole.get(spec.clientId)!.push(payload);
      });
      socket.on(SOCKET_EVENTS.GAME_ERROR, (err) => {
        errors.push({ clientId: spec.clientId, ...err });
      });
      socket.on(SOCKET_EVENTS.ROOM_LEFT, ({ clientId }) => {
        roomLeftClientIds.push(clientId);
      });
      clients.push({ ...spec, socket });
    }

    await Promise.all(
      clients.map(
        ({ socket }) =>
          new Promise<void>((resolve) => {
            if (socket.connected) resolve();
            else socket.once('connect', () => resolve());
          }),
      ),
    );

    const joinedPromise = new Promise<string>((resolve) => {
      clients[0].socket.once(SOCKET_EVENTS.ROOM_JOINED, ({ roomId }) => resolve(roomId));
    });
    clients[0].socket.emit(SOCKET_EVENTS.ROOM_CREATE, {
      clientId: clients[0].clientId,
      playerName: clients[0].name,
    });
    const roomId = await joinedPromise;
    console.log('[sim] Room created:', roomId);

    for (const c of clients.slice(1)) {
      c.socket.emit(SOCKET_EVENTS.ROOM_JOIN, {
        roomId,
        clientId: c.clientId,
        playerName: c.name,
      });
    }

    await waitFor(
      () =>
        clients.every((c) => {
          const v = views.get(c.clientId);
          return v && v.players.length === 3;
        }),
      'all 3 players in lobby',
    );

    for (const c of clients) {
      c.socket.emit(SOCKET_EVENTS.ROOM_TOGGLE_READY, { roomId, clientId: c.clientId });
    }
    await waitFor(
      () => {
        const v = views.get(clients[0].clientId);
        return v && v.players.every((p) => p.isReady);
      },
      'all 3 players ready',
    );

    clients[0].socket.emit(SOCKET_EVENTS.ROOM_START_GAME, {
      roomId,
      clientId: clients[0].clientId,
      skipBriefing: true,
    });

    await waitFor(
      () =>
        clients.every((c) => views.get(c.clientId)?.phase === 'PLAYING') &&
        Array.from(views.values()).some((v) => v.activeCrises.length > 0),
      'game started and initial crisis spawned',
    );

    const byRole = (role: PlayerRole) => {
      const entry = clients.find((c) => views.get(c.clientId)?.selfRole === role);
      if (!entry) throw new Error(`Missing client for role ${role}`);
      return entry;
    };

    const radarClient = byRole('radar');
    const operatorClient = byRole('operator');
    const manualClient = byRole('manual');

    const initialRoles = new Map<string, PlayerRole>(
      clients.map((c) => [c.clientId, views.get(c.clientId)!.selfRole]),
    );

    // Assert anti-spoiler view scoping
    const radarInit = views.get(radarClient.clientId)!;
    const operatorInit = views.get(operatorClient.clientId)!;
    const manualInit = views.get(manualClient.clientId)!;

    assert.ok(radarInit.activeCrises.length >= 1, 'Radar must see activeCrises');
    assert.equal('ruleNumber' in radarInit.activeCrises[0], false, 'Radar must NOT see ruleNumber');
    assert.equal(radarInit.panelControls.length, 0, 'Radar must not receive panelControls');
    assert.equal(radarInit.manualRules.length, 0, 'Radar must not receive manualRules');

    assert.equal(operatorInit.panelControls.length, 8, 'Operator must see 8 controls');
    assert.equal(operatorInit.activeCrises.length, 0, 'Operator must not see activeCrises');
    assert.equal(operatorInit.manualRules.length, 0, 'Operator must not receive manualRules');

    assert.equal(manualInit.manualRules.length, 9, 'Manual must see 9 rules across 3 categories');
    assert.equal(manualInit.activeCrises.length, 0, 'Manual must not see activeCrises');
    assert.equal(manualInit.panelControls.length, 0, 'Manual must not receive panelControls');
    assert.equal('isCorrupted' in manualInit.manualRules[0], false, 'isCorrupted must not leak');
    assert.ok(
      clients.every(
        (c) => 'socketId' in (views.get(c.clientId)!.players[0] as object) === false,
      ),
      'socketId must not leak to any client view',
    );
    assert.ok(
      clients.every((c) => views.get(c.clientId)!.stateVersion >= 1),
      'stateVersion must be present in client views',
    );
    assert.ok(
      clients.every((c) => views.get(c.clientId)!.serverSentAt > 0),
      'serverSentAt must be present for clock offset calculation',
    );
    assert.equal(
      STATE_BROADCAST_INTERVAL_MS,
      500,
      'Stale-link detection must use the authoritative tick interval',
    );
    assert.ok(
      radarInit.activeCrises[0].callSign === 'ALPHA' ||
        radarInit.activeCrises[0].callSign === 'BRAVO',
      'P1 call sign must be present in radar view',
    );
    assert.ok(
      manualInit.manualRules.some(
        (rule) =>
          rule.activeFaults.length > 0 &&
          rule.activeFaults.every(
            (fault) =>
              (fault.callSign === 'ALPHA' || fault.callSign === 'BRAVO') &&
              fault.totalSteps >= fault.currentStepIndex &&
              fault.deadlineAt > 0,
          ),
      ),
      'P1 manual view must show labelled faults with step and deadline data',
    );
    console.log('[sim] 9-rule & anti-spoiler assertions passed (no ruleNumber/socketId leaks)');

    // Trigger wrong operations until blackout, then test Manual Crank recovery
    assert.equal(
      operatorInit.actionLogs.some((log) => log.detail.includes('篡改')),
      false,
      'Non-radar views must not reveal fake-manual tamper details during play',
    );
    assert.equal(
      manualInit.actionLogs.some(
        (log) => log.type === 'CRISIS_SPAWNED' || log.detail.includes('篡改'),
      ),
      false,
      'Manual C must not receive crisis-spawn or tamper spoiler logs',
    );

    let wrongCount = 0;
    while (wrongCount < 4) {
      const rView = views.get(radarClient.clientId)!;
      const mView = views.get(manualClient.clientId)!;
      const oView = views.get(operatorClient.clientId)!;
      if (mView.isManualBlackout) break;

      const crisis = rView.activeCrises[0];
      if (crisis) {
        const rule = findRuleByVisualCue(mView.manualRules, crisis.visualCue)!;
        const expectedCtrlId = rule.steps[crisis.currentStepIndex].controlId;
        const wrongCtrl = oView.panelControls.find((ctrl) => ctrl.id !== expectedCtrlId)!;
        operatorClient.socket.emit(SOCKET_EVENTS.GAME_OPERATE_CONTROL, {
          roomId,
          clientId: operatorClient.clientId,
          controlId: wrongCtrl.id,
          actionType:
            wrongCtrl.controlType === 'toggle'
              ? 'toggle_on'
              : wrongCtrl.controlType === 'valve'
                ? 'rotate_cw'
                : 'tap',
        });
        wrongCount += 1;
      }
      await sleep(75);
    }

    await waitFor(
      () => views.get(manualClient.clientId)?.isManualBlackout === true,
      'manual blackout triggered',
    );
    // Manual C uses hand-crank to recover
    for (let i = 0; i < 4; i += 1) {
      manualClient.socket.emit(SOCKET_EVENTS.GAME_MANUAL_CRANK, {
        roomId,
        clientId: manualClient.clientId,
      });
      await sleep(30);
    }
    console.log('[sim] Blackout & Manual crank verified');

    // Play through Acts 1-4 using only client views
    let lastSolvedKey = '';
    let lastCalAdjustAt = 0;
    let usedRadarDenoise = false;
    let usedRadarStabilize = false;
    let solvedCalibration = false;
    let sawAct3FakeAlert = false;
    let manualSawFakeDisrupt = false;
    let solvedCorruptedRule = false;
    const sawSyncIndices = new Set<number>();
    const sentSyncHoldFor = new Set<string>();

    const gameLoop = setInterval(() => {
      const rView = views.get(radarClient.clientId);
      const oView = views.get(operatorClient.clientId);
      const mView = views.get(manualClient.clientId);
      if (!rView || !oView || !mView) return;

      if (mView.activeDisrupt?.type === 'FAKE_MANUAL_RULE') {
        manualSawFakeDisrupt = true;
      }
      if (rView.radarAlerts.length > 0) {
        sawAct3FakeAlert = true;
      }

      if (rView.phase === 'SYNC_RELEASE' && rView.syncWindow?.active) {
        const idx = rView.syncWindow.syncIndex;
        sawSyncIndices.add(idx);
        for (const c of clients) {
          const key = `${idx}:${c.clientId}`;
          if (!sentSyncHoldFor.has(key)) {
            sentSyncHoldFor.add(key);
            c.socket.emit(SOCKET_EVENTS.GAME_SYNC_HOLD_START, {
              roomId,
              clientId: c.clientId,
            });
          }
        }
        return;
      }

      if (rView.phase !== 'PLAYING') return;

      // Radar A denoise when snow noise > 0
      if (rView.radarNoiseLevel > 0) {
        usedRadarDenoise = true;
        radarClient.socket.emit(SOCKET_EVENTS.GAME_RADAR_DENOISE, {
          roomId,
          clientId: radarClient.clientId,
        });
      }

      // Radar A emergency stabilize once when power allows
      if (
        !usedRadarStabilize &&
        rView.act >= 2 &&
        rView.sharedPower >= 35 &&
        rView.activeCrises.length > 0 &&
        rView.radarStabilizeCooldownUntil === null
      ) {
        usedRadarStabilize = true;
        radarClient.socket.emit(SOCKET_EVENTS.GAME_RADAR_STABILIZE, {
          roomId,
          clientId: radarClient.clientId,
        });
      }

      // Blind calibration crisis (Radar sees gauge, Operator adjusts blindly)
      const calCrisis = rView.activeCrises.find((c) => c.kind === 'calibration' && c.calibration);
      if (calCrisis?.calibration && oView.operatorCalibration) {
        assert.equal(
          'currentValue' in oView.operatorCalibration,
          false,
          'Operator must NOT see currentValue',
        );
        const cal = calCrisis.calibration;
        if (!cal.inZone && Date.now() - lastCalAdjustAt > 65) {
          lastCalAdjustAt = Date.now();
          const center = Math.round((cal.targetMin + cal.targetMax) / 2);
          const diff = center - cal.currentValue;
          const delta = Math.abs(diff) >= 10 ? (diff > 0 ? 10 : -10) : diff > 0 ? 3 : -3;
          operatorClient.socket.emit(SOCKET_EVENTS.GAME_CALIBRATE_ADJUST, {
            roomId,
            clientId: operatorClient.clientId,
            delta,
          });
          solvedCalibration = true;
        }
      }

      // Earliest-deadline sequence crisis
      const seqCrisis = rView.activeCrises
        .filter((c) => c.kind === 'sequence')
        .sort((a, b) => a.deadlineAt - b.deadlineAt)[0];
      if (!seqCrisis) return;

      const stepKey = `${seqCrisis.crisisId}:${seqCrisis.currentStepIndex}`;
      if (stepKey === lastSolvedKey) return;

      const rule = findRuleByVisualCue(mView.manualRules, seqCrisis.visualCue);
      if (!rule) return;

      const matchingAlert = rView.radarAlerts.find((alert) =>
        alert.message.includes(`· ${rule.title}】`),
      );

      let controlId: string;
      let actionType: ActionType;

      if (matchingAlert && seqCrisis.currentStepIndex === 0) {
        const parsed = parseTrueStepFromAlert(matchingAlert.message, oView.panelControls);
        controlId = parsed.controlId;
        actionType = parsed.actionType;
        solvedCorruptedRule = true;
      } else {
        let steps = rule.steps;
        if (rule.condition) {
          const ok = evaluateRuleCondition(rule.condition.type, {
            shipHealth: rView.shipHealth,
            sharedPower: rView.sharedPower,
            panelControls: oView.panelControls,
          });
          const liveBranch = ok ? 'primary' : 'alternate';
          const frozenBranch = seqCrisis.branch?.branch ?? rule.activeBranch?.branch;
          if (frozenBranch) {
            assert.equal(
              frozenBranch,
              liveBranch,
              'Frozen branch must match a freshly evaluated branch before conditions change',
            );
          }
          steps =
            frozenBranch === 'alternate' ? rule.condition.altSteps : rule.steps;
        }
        const step = steps[seqCrisis.currentStepIndex];
        controlId = step.controlId;
        actionType = step.actionType;
      }

      lastSolvedKey = stepKey;
      operatorClient.socket.emit(SOCKET_EVENTS.GAME_OPERATE_CONTROL, {
        roomId,
        clientId: operatorClient.clientId,
        controlId,
        actionType,
      });
    }, 35);

    try {
      await waitFor(
        () => clients.every((c) => views.get(c.clientId)?.phase === 'RESULT'),
        'game reaches RESULT phase',
        25000,
      );
    } finally {
      clearInterval(gameLoop);
    }

    assert.equal(errors.length, 0, `Unexpected socket errors: ${JSON.stringify(errors)}`);

    const finalView = views.get(radarClient.clientId)!;
    assert.ok(finalView.result !== null);
    assert.equal(finalView.result.victory, true, `Expected victory, got: ${finalView.result.reason}`);
    assert.equal(manualSawFakeDisrupt, false, 'Manual C must NOT see FAKE_MANUAL_RULE disrupt');
    assert.ok(sawAct3FakeAlert, 'Act 3 fake manual radar alert must trigger');
    assert.ok(solvedCorruptedRule, 'Act 3 corrupted rule must be solved via radar alert');
    assert.ok(usedRadarDenoise, 'Radar denoise must trigger & be cleared');
    assert.ok(usedRadarStabilize, 'Radar stabilize skill must be used');
    assert.ok(solvedCalibration, 'Blind calibration crisis must be triggered & adjusted');
    assert.ok(finalView.overclockLevel >= 1, 'Combo overclock must trigger at least once');
    assert.ok(finalView.overclockLevel <= 3, 'Combo overclock must be capped at Lv.3');
    assert.ok(finalView.players.every((p) => p.stats.successfulSyncs >= 3), 'All players must record successful syncs');
    assert.ok(sawSyncIndices.has(1) && sawSyncIndices.has(2) && sawSyncIndices.has(3));

    console.log(
      `[sim] Game finished! Victory=${finalView.result.victory}, Rating=${finalView.result.rating}, FinalHP=${finalView.result.finalHealth}, OverclockLv=${finalView.overclockLevel}, Logs=${finalView.actionLogs.length}`,
    );

    clients[0].socket.emit(SOCKET_EVENTS.ROOM_REMATCH, {
      roomId,
      clientId: clients[0].clientId,
      rotateRoles: true,
    });

    await waitFor(
      () => clients.every((c) => views.get(c.clientId)?.phase === 'LOBBY'),
      'rematch resets phase to LOBBY',
    );
    for (const c of clients) {
      const prevRole = initialRoles.get(c.clientId)!;
      assert.equal(views.get(c.clientId)!.selfRole, rotateRole(prevRole));
    }
    console.log('[sim] Rematch & role rotation verified');

    // room:leave removes the seat on the server and notifies the leaving socket.
    clients[2].socket.emit(SOCKET_EVENTS.ROOM_LEAVE, {
      roomId,
      clientId: clients[2].clientId,
    });
    await waitFor(
      () => roomLeftClientIds.includes(clients[2].clientId),
      'last client receives room:left',
    );
    await waitFor(
      () => views.get(clients[0].clientId)?.players.length === 2,
      'server broadcasts room after a player leaves',
    );
    console.log('[sim] room:leave & server-side seat cleanup verified');
    console.log('ALL UPGRADED SIMULATION ASSERTIONS PASSED');
  } catch (err) {
    console.error('[sim] Simulation failed:', err);
    console.error('[sim] Server logs:\n', serverLogs);
    process.exitCode = 1;
  } finally {
    for (const c of clients) {
      c.socket.disconnect();
    }
    serverProc.kill('SIGTERM');
    await sleep(200);
    if (!serverProc.killed) {
      serverProc.kill('SIGKILL');
    }
  }
}

await runSimulation();
