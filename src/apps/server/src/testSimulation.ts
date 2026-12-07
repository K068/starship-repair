import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io, type Socket } from 'socket.io-client';
import {
  ACTION_TYPES,
  SOCKET_EVENTS,
  rotateRole,
  type ActionType,
  type ClientRoomView,
  type ClientToServerEvents,
  type GameSfxTriggerPayload,
  type PlayerRole,
  type ServerToClientEvents,
} from '@starship/shared';
import { ACTION_LABELS, COLOR_LABELS, ICON_LABELS } from './ruleGenerator.js';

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
  timeoutMs = 20000,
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
): { controlId: string; actionType: ActionType } {
  const match = message.match(/真实第 1 步请操作【(.+?)】执行【(.+?)】/);
  if (!match) {
    throw new Error(`Unable to parse alert message: ${message}`);
  }
  const [, controlDesc, actionLabel] = match;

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

  return { controlId: matchedControl.id, actionType: matchedAction };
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
    const sfxEvents: GameSfxTriggerPayload[] = [];
    const errors: Array<{ clientId: string; code: string; message: string }> = [];

    for (const spec of specs) {
      const socket: TypedClient = io(BASE_URL, { transports: ['websocket'] });
      socket.on(SOCKET_EVENTS.GAME_STATE_UPDATE, ({ state }) => {
        views.set(spec.clientId, state);
      });
      socket.on(SOCKET_EVENTS.GAME_SFX_TRIGGER, (payload) => {
        if (spec.clientId === 'sim-alice') {
          sfxEvents.push(payload);
        }
      });
      socket.on(SOCKET_EVENTS.GAME_ERROR, (err) => {
        errors.push({ clientId: spec.clientId, ...err });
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

    // 1. Create & join room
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

    // 2. Toggle ready & start game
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
    });

    await waitFor(
      () =>
        clients.every((c) => views.get(c.clientId)?.phase === 'PLAYING') &&
        Array.from(views.values()).some((v) => v.activeCrisis !== null),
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

    assert.ok(radarInit.activeCrisis !== null, 'Radar must see activeCrisis');
    assert.equal(radarInit.panelControls.length, 0, 'Radar must not receive panelControls');
    assert.equal(radarInit.manualRules.length, 0, 'Radar must not receive manualRules');

    assert.equal(operatorInit.panelControls.length, 8, 'Operator must see 8 controls');
    assert.equal(operatorInit.activeCrisis, null, 'Operator must not see activeCrisis');
    assert.equal(operatorInit.manualRules.length, 0, 'Operator must not receive manualRules');

    assert.equal(manualInit.manualRules.length, 6, 'Manual must see 6 rules');
    assert.equal(manualInit.activeCrisis, null, 'Manual must not see activeCrisis');
    assert.equal(manualInit.panelControls.length, 0, 'Manual must not receive panelControls');
    assert.equal('isCorrupted' in manualInit.manualRules[0], false, 'isCorrupted must not leak');
    assert.equal(
      'corruptedSteps' in manualInit.manualRules[0],
      false,
      'corruptedSteps must not leak',
    );
    console.log('[sim] Role-scoped anti-spoiler assertions passed');

    // 3. Deliberately trigger wrong operations until sharedPower < 30 & C blacks out
    let blackoutTriggerCount = 0;
    while (blackoutTriggerCount < 4) {
      const rView = views.get(radarClient.clientId)!;
      const mView = views.get(manualClient.clientId)!;
      const oView = views.get(operatorClient.clientId)!;
      if (mView.isManualBlackout) break;

      const crisis = rView.activeCrisis;
      if (crisis) {
        const rule = mView.manualRules.find((r) => r.ruleNumber === crisis.ruleNumber)!;
        const expectedCtrlId = rule.steps[crisis.currentStepIndex].controlId;
        const wrongCtrl = oView.panelControls.find((ctrl) => ctrl.id !== expectedCtrlId)!;
        operatorClient.socket.emit(SOCKET_EVENTS.GAME_OPERATE_CONTROL, {
          roomId,
          clientId: operatorClient.clientId,
          controlId: wrongCtrl.id,
          actionType: wrongCtrl.controlType === 'toggle' ? 'toggle_on' : wrongCtrl.controlType === 'valve' ? 'rotate_cw' : 'tap',
        });
        blackoutTriggerCount += 1;
      }
      await sleep(80);
    }

    await waitFor(
      () =>
        views.get(manualClient.clientId)?.isManualBlackout === true &&
        sfxEvents.some((e) => e.type === 'blackout'),
      'manual blackout triggered',
    );
    console.log('[sim] Wrong-operation blackout verified');

    // 4. Play through Acts 1-4 automatically using only client views
    let lastSolvedKey = '';
    let sawAct2Disrupt = false;
    let sawAct3FakeAlert = false;
    let solvedCorruptedRule = false;
    const sawSyncIndices = new Set<number>();
    const sentSyncHoldFor = new Set<string>();

    const gameLoop = setInterval(() => {
      const rView = views.get(radarClient.clientId);
      const oView = views.get(operatorClient.clientId);
      const mView = views.get(manualClient.clientId);
      if (!rView || !oView || !mView) return;

      if (
        rView.activeDisrupt?.type === 'SHUFFLE_PANEL' ||
        rView.activeDisrupt?.type === 'DOUBLE_POWER_COST'
      ) {
        sawAct2Disrupt = true;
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

      if (rView.phase === 'PLAYING' && rView.activeCrisis) {
        const crisis = rView.activeCrisis;
        const stepKey = `${crisis.crisisId}:${crisis.currentStepIndex}`;
        if (stepKey === lastSolvedKey) return;

        const rule = mView.manualRules.find((r) => r.ruleNumber === crisis.ruleNumber);
        if (!rule) return;

        const alertForRule = rView.radarAlerts.find(
          (alert) => alert.targetRuleNumber === crisis.ruleNumber,
        );

        let controlId: string;
        let actionType: ActionType;

        if (alertForRule && crisis.currentStepIndex === 0) {
          const parsed = parseTrueStepFromAlert(alertForRule.message, oView.panelControls);
          controlId = parsed.controlId;
          actionType = parsed.actionType;
          solvedCorruptedRule = true;
        } else {
          const step = rule.steps[crisis.currentStepIndex];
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
      }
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
    assert.ok(finalView.result !== null, 'Result must exist');
    assert.equal(finalView.result.victory, true, `Expected victory, got: ${finalView.result.reason}`);
    assert.ok(['S', 'A', 'B', 'C'].includes(finalView.result.rating));
    assert.ok(sawAct2Disrupt, 'Act 2 disrupt must have triggered');
    assert.ok(sawAct3FakeAlert, 'Act 3 fake manual radar alert must have triggered');
    assert.ok(solvedCorruptedRule, 'Act 3 corrupted rule must have been solved via radar alert');
    assert.ok(sawSyncIndices.has(1), 'Sync #1 must have occurred');
    assert.ok(sawSyncIndices.has(2), 'Sync #2 must have occurred');
    assert.ok(sawSyncIndices.has(3), 'Final Warp Sync #3 must have occurred');

    const opFinalPlayer = finalView.players.find((p) => p.clientId === operatorClient.clientId)!;
    assert.ok(opFinalPlayer.stats.wrongOps >= 1, 'Operator must have recorded wrongOps');
    assert.ok(opFinalPlayer.stats.blackoutsCaused >= 1, 'Operator must have caused blackout');
    assert.ok(opFinalPlayer.stats.correctOps >= 1, 'Operator must have recorded correctOps');
    assert.ok(finalView.actionLogs.length > 0, 'actionLogs must be populated');
    assert.ok(
      sfxEvents.some((e) => e.type === 'victory'),
      'Victory SFX must be emitted',
    );

    console.log(
      `[sim] Game finished! Victory=${finalView.result.victory}, Rating=${finalView.result.rating}, FinalHP=${finalView.result.finalHealth}, Elapsed=${finalView.result.elapsedSec}s, Logs=${finalView.actionLogs.length}`,
    );

    // 5. Rematch with forced role rotation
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
      const newRole = views.get(c.clientId)!.selfRole;
      assert.equal(
        newRole,
        rotateRole(prevRole),
        `Expected ${c.name} role to rotate ${prevRole} -> ${rotateRole(prevRole)}, got ${newRole}`,
      );
    }
    console.log('[sim] Rematch & role rotation verified (radar -> operator -> manual -> radar)');
    console.log('ALL ROUND 2 SIMULATION ASSERTIONS PASSED');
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
