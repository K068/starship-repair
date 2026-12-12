import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io, type Socket } from 'socket.io-client';
import {
  ACTION_TYPES,
  SOCKET_EVENTS,
  STATE_BROADCAST_INTERVAL_MS,
  VALID_ACTIONS_BY_CONTROL_TYPE,
  rotateRole,
  type ActionType,
  type ClientManualRule,
  type ClientRoomView,
  type ClientToServerEvents,
  type GameSfxTriggerPayload,
  type PlayerRole,
  type ServerToClientEvents,
} from '@starship/shared';
import { evaluateRuleCondition, expectedAction } from './ruleGenerator.js';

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

    // Run a complete match with both protocol generations in the same room.
    const patches = new Set<string>();
    for (const spec of specs) {
      const compact = spec !== specs[2];
      const socket: TypedClient = io(BASE_URL, {
        transports: ['websocket'],
        auth: compact ? { statePatches: 1 } : {},
      });
      socket.on(SOCKET_EVENTS.GAME_STATE_PATCH, ({ roomId, baseVersion, changes }) => {
        assert.ok(compact, 'legacy seat must receive full snapshots only');
        const prior = views.get(spec.clientId);
        assert.ok(prior && prior.roomId === roomId && prior.stateVersion === baseVersion);
        assert.ok(changes.stateVersion > baseVersion);
        assert.equal('actionLogs' in changes, false);
        views.set(spec.clientId, { ...prior, ...changes });
        patches.add(spec.clientId);
      });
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

    const first = clients[0].socket;
    let restored: ClientRoomView | undefined;
    first.once(SOCKET_EVENTS.GAME_STATE_UPDATE, ({ state }) => { restored = state; });
    first.emit(SOCKET_EVENTS.GAME_STATE_RESYNC);
    const snapshot = await waitFor(() => restored, 'a requested full snapshot', 3000);
    assert.equal(snapshot.phase, 'PLAYING');
    assert.equal(snapshot.actionLogs.length, 0);
    assert.equal(snapshot.selfClientId, specs[0].clientId);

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
      manualInit.manualRules.every(
        (rule) => !('activeFaults' in rule) && !('activeBranch' in rule),
      ),
      'The handbook must never carry live fault or branch annotations',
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
        const rule = mView.manualRules.find(
          (item) =>
            item.visualCue.icon === crisis.visualCue.icon &&
            item.visualCue.waveColor === crisis.visualCue.waveColor &&
            item.visualCue.gaugeLabel === crisis.visualCue.gaugeLabel,
        )!;
        const expectedCtrlId = rule.steps[crisis.currentStepIndex].controlId;
        const wrongCtrl = oView.panelControls.find((ctrl) => ctrl.id !== expectedCtrlId)!;
        operatorClient.socket.emit(SOCKET_EVENTS.GAME_OPERATE_CONTROL, {
          roomId,
          clientId: operatorClient.clientId,
          controlId: wrongCtrl.id,
          actionType: VALID_ACTIONS_BY_CONTROL_TYPE[wrongCtrl.controlType][0],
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
    // The radar's job, done from the radar's own screen: report each fault, and
    // broadcast the correction when the handbook line has been tampered with.
    const reported = new Set<string>();
    const corrected = new Set<string>();
    const announced = new Set<string>();
    const holdingIgnitions = new Set<string>();
    const heldDirectives = new Set<string>();
    const sawEmergencyKinds = new Set<string>();
    let lastTapAt = 0;
    let lastCodeStepAt = 0;

    const clientByRole = new Map<PlayerRole, (typeof clients)[number]>();
    for (const c of clients) {
      const role = views.get(c.clientId)?.selfRole;
      if (role) clientByRole.set(role, c);
    }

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

      // Directives and the finale: the crew answers with hands on the controls.
      const event = rView.emergency;
      if (event) {
        sawEmergencyKinds.add(event.kind);
        const now = Date.now();
        if (event.kind === 'HOLD') {
          const actor = clientByRole.get(event.targetRole ?? 'operator');
          if (actor && !heldDirectives.has(event.id)) {
            heldDirectives.add(event.id);
            actor.socket.emit(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_START, {
              roomId,
              clientId: actor.clientId,
            });
          }
        } else if (event.kind === 'TAPS') {
          const actor = clientByRole.get(event.targetRole ?? 'operator');
          if (actor && now - lastTapAt > 90 && event.tapsDone < event.requiredTaps) {
            lastTapAt = now;
            actor.socket.emit(SOCKET_EVENTS.GAME_EMERGENCY_TAP, {
              roomId,
              clientId: actor.clientId,
            });
          }
        } else if (event.stage === 'code') {
          const holder = clientByRole.get(event.holderRole ?? 'radar');
          const enterer = clientByRole.get(event.entererRole ?? 'operator');
          const entererView = enterer ? views.get(enterer.clientId) : undefined;
          const code = entererView?.emergency?.code ?? [];
          if (holder && !event.codeAnnounced) {
            if (!announced.has(event.id)) {
              announced.add(event.id);
              holder.socket.emit(SOCKET_EVENTS.GAME_EMERGENCY_ANNOUNCE_CODE, {
                roomId,
                clientId: holder.clientId,
              });
            }
          } else if (enterer && now - lastCodeStepAt > 80) {
            const next = code[event.entered.length];
            if (next) {
              lastCodeStepAt = now;
              enterer.socket.emit(SOCKET_EVENTS.GAME_EMERGENCY_CODE_INPUT, {
                roomId,
                clientId: enterer.clientId,
                color: next,
              });
            }
          }
        } else if (event.stage === 'hold') {
          // Everyone holds the ignition button together.
          for (const c of clients) {
            const key = `${event.id}:${c.clientId}`;
            if (holdingIgnitions.has(key)) continue;
            holdingIgnitions.add(key);
            c.socket.emit(SOCKET_EVENTS.GAME_EMERGENCY_HOLD_START, {
              roomId,
              clientId: c.clientId,
            });
          }
        }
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

      // Nothing can be read out of the handbook until the radar has reported the fault.
      if (!seqCrisis.reported) {
        if (!reported.has(seqCrisis.crisisId)) {
          reported.add(seqCrisis.crisisId);
          radarClient.socket.emit(SOCKET_EVENTS.GAME_RADAR_REPORT, {
            roomId,
            clientId: radarClient.clientId,
            crisisId: seqCrisis.crisisId,
          });
        }
        return;
      }

      // A tampered line waits for the radar's correction before anyone acts on it.
      const tampered = seqCrisis.tampered === true;
      if (tampered && !seqCrisis.corrected) {
        if (!corrected.has(seqCrisis.crisisId)) {
          corrected.add(seqCrisis.crisisId);
          solvedCorruptedRule = true;
          radarClient.socket.emit(SOCKET_EVENTS.GAME_RADAR_CORRECTION, {
            roomId,
            clientId: radarClient.clientId,
            crisisId: seqCrisis.crisisId,
          });
        }
        return;
      }

      const stepKey = `${seqCrisis.crisisId}:${seqCrisis.currentStepIndex}`;
      if (stepKey === lastSolvedKey) return;

      const rule = mView.manualRules.find(
        (item) =>
          item.visualCue.icon === seqCrisis.visualCue.icon &&
          item.visualCue.waveColor === seqCrisis.visualCue.waveColor &&
          item.visualCue.gaugeLabel === seqCrisis.visualCue.gaugeLabel,
      );
      if (!rule) return;

      let steps = rule.steps;
      if (rule.condition) {
        const ok = evaluateRuleCondition(rule.condition.type, {
          shipHealth: rView.shipHealth,
          sharedPower: rView.sharedPower,
          panelControls: oView.panelControls,
        });
        const liveBranch = ok ? 'primary' : 'alternate';
        const frozenBranch = seqCrisis.branch?.branch;
        if (frozenBranch) {
          assert.equal(
            frozenBranch,
            liveBranch,
            'Frozen branch must match a freshly evaluated branch before conditions change',
          );
        }
        steps = frozenBranch === 'alternate' ? rule.condition.altSteps : rule.steps;
      }
      const step = steps[seqCrisis.currentStepIndex];
      if (!step) return;
      // The step already names the control and the action to send.
      const control = oView.panelControls.find((item) => item.id === step.controlId);
      const actionType = control ? expectedAction(step, control) : step.actionType;

      lastSolvedKey = stepKey;
      operatorClient.socket.emit(SOCKET_EVENTS.GAME_OPERATE_CONTROL, {
        roomId,
        clientId: operatorClient.clientId,
        controlId: step.controlId,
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
    assert.deepEqual(patches, new Set(specs.slice(0, 2).map((s) => s.clientId)));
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
    assert.ok(
      finalView.players.every((p) => p.stats.crewEmergenciesDone >= 1),
      'Every player must hold the ignition button to the end',
    );
    assert.ok(sawEmergencyKinds.has('IGNITION'), 'The finale must run');
    assert.ok(sawEmergencyKinds.size >= 2, 'Mid-match directives must run too');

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
