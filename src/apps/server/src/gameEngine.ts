import {
  BLACKOUT_DURATION_MS,
  BLACKOUT_POWER_THRESHOLD,
  GAME_DURATION_SEC,
  MAX_PLAYERS,
  type ActionLog,
  type ActionLogType,
  type ActionType,
  type ActiveCrisis,
  type GameAct,
  type GameRating,
  type GameSfxTriggerPayload,
  type ManualRule,
  type Player,
  type RoomState,
} from '@starship/shared';
import { createInitialStats, RoomError, type RoomManager } from './roomManager.js';
import {
  ACTION_LABELS,
  COLOR_LABELS,
  ICON_LABELS,
  corruptManualRule,
  generateMatchData,
  shufflePanelControls,
} from './ruleGenerator.js';

const TICK_SIM_MS = 500;
const POWER_RECOVERY_PER_TICK = 1.5;
const NORMAL_WRONG_POWER_COST = 25;
const DOUBLE_WRONG_POWER_COST = 45;
const WRONG_OP_HEALTH_COST = 5;

export interface GameEngineCallbacks {
  onStateChanged: (room: RoomState, simNow: number) => void;
  onSfxTrigger: (roomId: string, payload: GameSfxTriggerPayload) => void;
  onGameEnded?: (room: RoomState) => void;
}

export interface GameEngineOptions {
  timeScale?: number;
}

interface RoomRuntime {
  timer: NodeJS.Timeout | null;
  simNow: number;
  elapsedMs: number;
  nextCrisisAt: number;
  act2DisruptTriggered: boolean;
  act3FakeRuleTriggered: boolean;
  corruptedRuleId: string | null;
  corruptedRuleSpawned: boolean;
  sync1Triggered: boolean;
  sync2Triggered: boolean;
  finalWarpTriggered: boolean;
  lastRuleId: string | null;
  syncFirstHoldRecorded: Set<string>;
}

let seqCounter = 0;
function nextId(prefix: string): string {
  seqCounter += 1;
  return `${prefix}_${Date.now()}_${seqCounter}`;
}

export class GameEngine {
  private readonly runtimes = new Map<string, RoomRuntime>();
  private readonly timeScale: number;

  constructor(
    private readonly roomManager: RoomManager,
    private readonly callbacks: GameEngineCallbacks,
    options: GameEngineOptions = {},
  ) {
    const rawScale = options.timeScale ?? 1;
    this.timeScale = Number.isFinite(rawScale)
      ? Math.min(20, Math.max(1, rawScale))
      : 1;
  }

  getRoomNow(roomId: string): number {
    const runtime = this.runtimes.get(roomId.trim().toUpperCase());
    return runtime ? runtime.simNow : Date.now();
  }

  startGame(roomId: string, clientId: string): RoomState {
    const room = this.requireRoom(roomId);
    if (room.phase !== 'LOBBY') {
      throw new RoomError('INVALID_PHASE', '当前房间不在大厅状态，无法开始游戏');
    }

    const caller = this.requirePlayer(room, clientId);
    if (!caller.isHost) {
      throw new RoomError('NOT_HOST', '只有房主可以开始游戏');
    }
    if (room.players.length < MAX_PLAYERS) {
      throw new RoomError(
        'NOT_ENOUGH_PLAYERS',
        `需要 ${MAX_PLAYERS} 名玩家才能起飞（当前 ${room.players.length}/${MAX_PLAYERS}）`,
      );
    }
    if (!room.players.every((player) => player.isReady)) {
      throw new RoomError('PLAYERS_NOT_READY', '还有队友未准备就绪');
    }

    this.stopRoomTimer(room.roomId);

    const { panelControls, manualRules } = generateMatchData();
    const startNow = Date.now();

    room.phase = 'PLAYING';
    room.act = 1;
    room.elapsedSec = 0;
    room.remainingSec = GAME_DURATION_SEC;
    room.shipHealth = 100;
    room.sharedPower = 100;
    room.manualBlackoutUntil = null;
    room.panelControls = panelControls;
    room.manualRules = manualRules;
    room.activeCrisis = null;
    room.activeDisrupt = null;
    room.radarAlerts = [];
    room.syncWindow = null;
    room.actionLogs = [];
    room.result = null;
    room.updatedAt = startNow;

    for (const player of room.players) {
      player.isHoldingSync = false;
      player.stats = createInitialStats();
    }

    const runtime: RoomRuntime = {
      timer: null,
      simNow: startNow,
      elapsedMs: 0,
      nextCrisisAt: startNow,
      act2DisruptTriggered: false,
      act3FakeRuleTriggered: false,
      corruptedRuleId: null,
      corruptedRuleSpawned: false,
      sync1Triggered: false,
      sync2Triggered: false,
      finalWarpTriggered: false,
      lastRuleId: null,
      syncFirstHoldRecorded: new Set<string>(),
    };

    this.runtimes.set(room.roomId, runtime);
    this.spawnCrisisForAct(room, runtime);

    const realIntervalMs = Math.max(25, Math.round(TICK_SIM_MS / this.timeScale));
    runtime.timer = setInterval(() => {
      this.tick(room.roomId);
    }, realIntervalMs);

    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message: '🚀 拼夕夕号强行点火起飞！第 1 幕：点火磨合',
    });
    this.callbacks.onStateChanged(room, runtime.simNow);

    return room;
  }

  handleOperateControl(
    roomId: string,
    clientId: string,
    controlId: string,
    actionType: ActionType,
  ): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING') {
      throw new RoomError('INVALID_PHASE', '当前阶段无法操作控制台');
    }

    const player = this.requirePlayer(room, clientId);
    if (player.role !== 'operator') {
      throw new RoomError('ROLE_NOT_ALLOWED', '只有操作手（B）可以操作控制台开关');
    }

    const control = room.panelControls.find((item) => item.id === controlId);
    if (!control) {
      throw new RoomError('INVALID_CONTROL', `控件 ${controlId} 不存在`);
    }

    if (control.controlType === 'toggle') {
      control.state = 'on';
    }

    if (!room.activeCrisis) {
      this.callbacks.onSfxTrigger(room.roomId, { type: 'click' });
      return;
    }

    const expected = room.activeCrisis.steps[room.activeCrisis.currentStepIndex];
    const isCorrect =
      expected !== undefined &&
      expected.controlId === controlId &&
      expected.actionType === actionType;

    if (isCorrect) {
      player.stats.correctOps += 1;
      room.activeCrisis.currentStepIndex += 1;
      this.appendLog(room, runtime, 'OP_CORRECT', player, `正确执行 ${COLOR_LABELS[control.color]}${ICON_LABELS[control.icon]}（${ACTION_LABELS[actionType]}）`);

      if (room.activeCrisis.currentStepIndex >= room.activeCrisis.steps.length) {
        const solvedRuleNum = room.activeCrisis.ruleNumber;
        this.appendLog(
          room,
          runtime,
          'CRISIS_RESOLVED',
          player,
          `排除规则 #${solvedRuleNum} 故障`,
        );
        room.activeCrisis = null;
        this.callbacks.onSfxTrigger(room.roomId, {
          type: 'click',
          message: '🔧 故障已排除！',
        });

        if (room.act === 4 && !runtime.finalWarpTriggered) {
          this.triggerSyncWindow(room, runtime, {
            syncIndex: 3,
            isFinalWarp: true,
            requiredHoldMs: 2000,
            durationMs: 7000,
            damageOnFail: 100,
          });
        } else {
          runtime.nextCrisisAt = runtime.simNow + 2000;
        }
      } else {
        this.callbacks.onSfxTrigger(room.roomId, { type: 'click' });
      }

      room.updatedAt = runtime.simNow;
      this.callbacks.onStateChanged(room, runtime.simNow);
      return;
    }

    // Wrong operation
    player.stats.wrongOps += 1;
    const powerCost =
      room.activeDisrupt?.type === 'DOUBLE_POWER_COST'
        ? DOUBLE_WRONG_POWER_COST
        : NORMAL_WRONG_POWER_COST;

    room.sharedPower = Math.max(0, Number((room.sharedPower - powerCost).toFixed(1)));
    room.shipHealth = Math.max(0, room.shipHealth - WRONG_OP_HEALTH_COST);

    this.appendLog(
      room,
      runtime,
      'OP_WRONG',
      player,
      `误操作 ${COLOR_LABELS[control.color]}${ICON_LABELS[control.icon]}（${ACTION_LABELS[actionType]}），电力 -${powerCost}，船体 -${WRONG_OP_HEALTH_COST}`,
    );

    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'error',
      message: `⚡ 操作失误！电力 -${powerCost}%，船体 -${WRONG_OP_HEALTH_COST}%`,
    });

    if (room.sharedPower < BLACKOUT_POWER_THRESHOLD) {
      room.manualBlackoutUntil = runtime.simNow + BLACKOUT_DURATION_MS;
      player.stats.blackoutsCaused += 1;
      this.appendLog(
        room,
        runtime,
        'BLACKOUT_TRIGGERED',
        player,
        `电力跌破 ${BLACKOUT_POWER_THRESHOLD}%，触发 C 端停电黑屏 3 秒`,
      );
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'blackout',
        message: '🔌 电力过低！手册端陷入 3 秒黑屏！',
      });
    }

    room.updatedAt = runtime.simNow;

    if (room.shipHealth <= 0) {
      this.finishGame(room, runtime, false, 'SHIP_EXPLODED');
      return;
    }

    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  handleSyncHoldStart(roomId: string, clientId: string): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    const player = this.requirePlayer(room, clientId);

    if (!runtime || room.phase !== 'SYNC_RELEASE' || !room.syncWindow?.active) {
      return;
    }

    if (!player.isHoldingSync) {
      player.isHoldingSync = true;
      if (!runtime.syncFirstHoldRecorded.has(player.clientId)) {
        runtime.syncFirstHoldRecorded.add(player.clientId);
        const delayMs = Math.max(0, runtime.simNow - room.syncWindow.startedAt);
        player.stats.syncHoldCount += 1;
        player.stats.syncDelayTotalMs += delayMs;
        player.stats.syncDelayAvgMs = Math.round(
          player.stats.syncDelayTotalMs / player.stats.syncHoldCount,
        );
        this.appendLog(
          room,
          runtime,
          'SYNC_HOLD',
          player,
          `响应同步长按（延迟 ${delayMs}ms）`,
        );
      }
      this.syncHoldingPlayerIds(room);
      room.updatedAt = runtime.simNow;
      this.callbacks.onStateChanged(room, runtime.simNow);
    }
  }

  handleSyncHoldEnd(roomId: string, clientId: string): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    const player = this.requirePlayer(room, clientId);

    if (!runtime || room.phase !== 'SYNC_RELEASE' || !room.syncWindow?.active) {
      player.isHoldingSync = false;
      return;
    }

    if (player.isHoldingSync) {
      player.isHoldingSync = false;
      this.syncHoldingPlayerIds(room);
      room.updatedAt = runtime.simNow;
      this.callbacks.onStateChanged(room, runtime.simNow);
    }
  }

  handlePlayerDisconnect(room: RoomState): void {
    if (room.syncWindow?.active) {
      this.syncHoldingPlayerIds(room);
    }
  }

  rematch(roomId: string, clientId: string, rotateRoles = true): RoomState {
    const room = this.requireRoom(roomId);
    if (room.phase !== 'RESULT') {
      throw new RoomError('INVALID_PHASE', '仅在结算阶段可发起重开');
    }

    const caller = this.requirePlayer(room, clientId);
    if (!caller.isHost) {
      throw new RoomError('NOT_HOST', '只有房主可以发起再来一局');
    }

    this.stopRoomTimer(room.roomId);
    this.runtimes.delete(room.roomId);

    if (rotateRoles) {
      this.roomManager.rotateRoles(room);
    }

    const now = Date.now();
    room.phase = 'LOBBY';
    room.act = 1;
    room.elapsedSec = 0;
    room.remainingSec = GAME_DURATION_SEC;
    room.shipHealth = 100;
    room.sharedPower = 100;
    room.manualBlackoutUntil = null;
    room.panelControls = [];
    room.manualRules = [];
    room.activeCrisis = null;
    room.activeDisrupt = null;
    room.radarAlerts = [];
    room.syncWindow = null;
    room.actionLogs = [];
    room.result = null;
    room.updatedAt = now;

    for (const player of room.players) {
      player.isHoldingSync = false;
      player.isReady = player.isBot;
      player.stats = createInitialStats();
    }

    this.callbacks.onStateChanged(room, now);
    return room;
  }

  stopAll(): void {
    for (const roomId of this.runtimes.keys()) {
      this.stopRoomTimer(roomId);
    }
    this.runtimes.clear();
  }

  private tick(roomId: string): void {
    const room = this.roomManager.getRoom(roomId);
    const runtime = this.runtimes.get(roomId);
    if (!room || !runtime || room.phase === 'RESULT' || room.phase === 'LOBBY') {
      this.stopRoomTimer(roomId);
      return;
    }

    runtime.elapsedMs += TICK_SIM_MS;
    runtime.simNow += TICK_SIM_MS;
    room.elapsedSec = Math.floor(runtime.elapsedMs / 1000);
    room.remainingSec = Math.max(0, GAME_DURATION_SEC - room.elapsedSec);
    room.sharedPower = Math.min(
      100,
      Number((room.sharedPower + POWER_RECOVERY_PER_TICK).toFixed(1)),
    );

    if (room.manualBlackoutUntil !== null && runtime.simNow >= room.manualBlackoutUntil) {
      room.manualBlackoutUntil = null;
    }

    if (
      room.activeDisrupt &&
      room.activeDisrupt.expiresAt !== null &&
      runtime.simNow >= room.activeDisrupt.expiresAt
    ) {
      room.activeDisrupt = null;
    }

    const nextAct = this.computeAct(room.elapsedSec);
    if (nextAct !== room.act) {
      room.act = nextAct;
      const actMessages: Record<GameAct, string> = {
        1: '第 1 幕：点火磨合',
        2: '☄️ 第 2 幕：小行星带！双步故障来袭',
        3: '⚠️ 第 3 幕：信任危机！警惕系统篡改',
        4: '🔥 第 4 幕：曲速跃迁！最后冲刺',
      };
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'alarm',
        message: actMessages[nextAct],
      });
    }

    // Act 2 disrupt at 35s
    if (room.elapsedSec >= 35 && !runtime.act2DisruptTriggered) {
      runtime.act2DisruptTriggered = true;
      this.triggerAct2Disrupt(room, runtime);
    }

    // Act 3 fake manual rule at 62s
    if (room.elapsedSec >= 62 && !runtime.act3FakeRuleTriggered) {
      runtime.act3FakeRuleTriggered = true;
      this.triggerAct3FakeRule(room, runtime);
    }

    // Sync window triggers
    if (room.elapsedSec >= 53 && !runtime.sync1Triggered && room.phase === 'PLAYING') {
      runtime.sync1Triggered = true;
      this.triggerSyncWindow(room, runtime, {
        syncIndex: 1,
        isFinalWarp: false,
        requiredHoldMs: 1500,
        durationMs: 7000,
        damageOnFail: 20,
      });
    } else if (room.elapsedSec >= 88 && !runtime.sync2Triggered && room.phase === 'PLAYING') {
      runtime.sync2Triggered = true;
      this.triggerSyncWindow(room, runtime, {
        syncIndex: 2,
        isFinalWarp: false,
        requiredHoldMs: 1500,
        durationMs: 7000,
        damageOnFail: 25,
      });
    } else if (room.elapsedSec >= 113 && !runtime.finalWarpTriggered && room.phase === 'PLAYING') {
      this.triggerSyncWindow(room, runtime, {
        syncIndex: 3,
        isFinalWarp: true,
        requiredHoldMs: 2000,
        durationMs: 7000,
        damageOnFail: 100,
      });
    }

    if (room.phase === 'SYNC_RELEASE' && room.syncWindow) {
      this.syncHoldingPlayerIds(room);

      if (room.syncWindow.holdingPlayerIds.length === MAX_PLAYERS) {
        room.syncWindow.holdAccumulatedMs += TICK_SIM_MS;
        room.syncWindow.progress = Math.min(
          1,
          Number((room.syncWindow.holdAccumulatedMs / room.syncWindow.requiredHoldMs).toFixed(3)),
        );
      }

      if (room.syncWindow.holdAccumulatedMs >= room.syncWindow.requiredHoldMs) {
        const isFinal = room.syncWindow.isFinalWarp;
        this.appendLog(
          room,
          runtime,
          'SYNC_SUCCESS',
          undefined,
          isFinal ? '终极曲速点火成功！' : `第 ${room.syncWindow.syncIndex} 次同步泄压成功`,
        );
        this.clearAllSyncHold(room);

        if (isFinal) {
          this.finishGame(room, runtime, true, 'WARP_SUCCESS');
          return;
        }

        room.shipHealth = Math.min(100, room.shipHealth + 10);
        room.sharedPower = Math.min(100, room.sharedPower + 30);
        room.syncWindow = null;
        room.phase = 'PLAYING';
        runtime.nextCrisisAt = runtime.simNow + 2000;
        this.callbacks.onSfxTrigger(room.roomId, {
          type: 'sync_ok',
          message: '✅ 同步泄压成功！船体 +10%，电力 +30%',
        });
      } else if (runtime.simNow >= room.syncWindow.deadlineAt) {
        const isFinal = room.syncWindow.isFinalWarp;
        const dmg = room.syncWindow.damageOnFail;
        this.appendLog(
          room,
          runtime,
          'SYNC_FAIL',
          undefined,
          isFinal ? '终极曲速点火超时' : `第 ${room.syncWindow.syncIndex} 次同步泄压失败，船体 -${dmg}`,
        );
        this.clearAllSyncHold(room);

        if (isFinal) {
          this.finishGame(room, runtime, false, 'WARP_TIMEOUT');
          return;
        }

        room.shipHealth = Math.max(0, room.shipHealth - dmg);
        room.syncWindow = null;
        room.phase = 'PLAYING';
        runtime.nextCrisisAt = runtime.simNow + 2000;
        this.callbacks.onSfxTrigger(room.roomId, {
          type: 'error',
          message: `💥 同步泄压失败！船体 -${dmg}%`,
        });

        if (room.shipHealth <= 0) {
          this.finishGame(room, runtime, false, 'SHIP_EXPLODED');
          return;
        }
      }
    } else if (room.phase === 'PLAYING') {
      if (room.activeCrisis && runtime.simNow >= room.activeCrisis.deadlineAt) {
        const failedRuleNum = room.activeCrisis.ruleNumber;
        const dmg = room.activeCrisis.damageOnFail;
        room.shipHealth = Math.max(0, room.shipHealth - dmg);
        this.appendLog(
          room,
          runtime,
          'CRISIS_TIMEOUT',
          undefined,
          `规则 #${failedRuleNum} 故障超时未修，船体 -${dmg}`,
        );
        room.activeCrisis = null;
        runtime.nextCrisisAt = runtime.simNow + 2000;
        this.callbacks.onSfxTrigger(room.roomId, {
          type: 'error',
          message: `🚨 抢修超时！船体 -${dmg}%`,
        });

        if (room.shipHealth <= 0) {
          this.finishGame(room, runtime, false, 'SHIP_EXPLODED');
          return;
        }
      }

      if (!room.activeCrisis && runtime.simNow >= runtime.nextCrisisAt) {
        this.spawnCrisisForAct(room, runtime);
      }
    }

    if (room.elapsedSec >= GAME_DURATION_SEC) {
      this.finishGame(room, runtime, false, 'WARP_TIMEOUT');
      return;
    }

    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  private computeAct(elapsedSec: number): GameAct {
    if (elapsedSec < 25) return 1;
    if (elapsedSec < 60) return 2;
    if (elapsedSec < 95) return 3;
    return 4;
  }

  private spawnCrisisForAct(room: RoomState, runtime: RoomRuntime): void {
    const stepTarget = room.act === 1 ? 1 : room.act === 4 ? 3 : 2;
    const timeoutMs =
      room.act === 1 ? 14000 : room.act === 2 ? 16000 : room.act === 3 ? 15000 : 18000;
    const damageOnFail = room.act === 4 ? 25 : 20;

    let chosenRule: ManualRule | undefined;

    if (
      room.act === 3 &&
      runtime.act3FakeRuleTriggered &&
      !runtime.corruptedRuleSpawned &&
      runtime.corruptedRuleId
    ) {
      chosenRule = room.manualRules.find((rule) => rule.ruleId === runtime.corruptedRuleId);
      if (chosenRule) {
        runtime.corruptedRuleSpawned = true;
      }
    }

    if (!chosenRule) {
      const candidates = room.manualRules.filter((rule) => rule.steps.length === stepTarget);
      const pool = candidates.length > 0 ? candidates : room.manualRules;
      const nonRepeating = pool.filter((rule) => rule.ruleId !== runtime.lastRuleId);
      const finalPool = nonRepeating.length > 0 ? nonRepeating : pool;
      chosenRule = finalPool[Math.floor(Math.random() * finalPool.length)];
    }

    runtime.lastRuleId = chosenRule.ruleId;

    const crisis: ActiveCrisis = {
      crisisId: nextId('crisis'),
      ruleId: chosenRule.ruleId,
      ruleNumber: chosenRule.ruleNumber,
      visualCue: chosenRule.visualCue,
      steps: chosenRule.steps,
      currentStepIndex: 0,
      startedAt: runtime.simNow,
      deadlineAt: runtime.simNow + timeoutMs,
      damageOnFail,
    };

    room.activeCrisis = crisis;
    this.appendLog(
      room,
      runtime,
      'CRISIS_SPAWNED',
      undefined,
      `第 ${room.act} 幕刷出故障：规则 #${chosenRule.ruleNumber}（${chosenRule.steps.length} 步）`,
    );
  }

  private triggerAct2Disrupt(room: RoomState, runtime: RoomRuntime): void {
    const useShuffle = Math.random() < 0.5;
    if (useShuffle) {
      room.panelControls = shufflePanelControls(room.panelControls);
      room.activeDisrupt = {
        type: 'SHUFFLE_PANEL',
        label: '面板洗牌',
        description: 'AI 捣乱！操作面板所有控件位置已重新洗牌！',
        startedAt: runtime.simNow,
        expiresAt: runtime.simNow + 6000,
      };
      this.appendLog(room, runtime, 'DISRUPT_TRIGGERED', undefined, 'AI 捣乱触发：操作面板洗牌');
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'alarm',
        message: '🔀 警告：操作面板位置已被 AI 打乱！',
      });
      return;
    }

    const remainingAct2Ms = Math.max(2000, (60 - room.elapsedSec) * 1000);
    room.activeDisrupt = {
      type: 'DOUBLE_POWER_COST',
      label: '耗电翻倍',
      description: 'AI 捣乱！按错控件耗电翻倍（-45），请谨慎操作！',
      startedAt: runtime.simNow,
      expiresAt: runtime.simNow + remainingAct2Ms,
    };
    this.appendLog(room, runtime, 'DISRUPT_TRIGGERED', undefined, 'AI 捣乱触发：耗电翻倍');
    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message: '⚡ 警告：本幕误操作耗电翻倍！',
    });
  }

  private triggerAct3FakeRule(room: RoomState, runtime: RoomRuntime): void {
    const twoStepRules = room.manualRules.filter((rule) => rule.steps.length === 2);
    const pool = twoStepRules.length > 0 ? twoStepRules : room.manualRules;
    const preferred = pool.filter((rule) => rule.ruleId !== room.activeCrisis?.ruleId);
    const targetPool = preferred.length > 0 ? preferred : pool;
    const targetRule = targetPool[Math.floor(Math.random() * targetPool.length)];

    const { corruptedSteps, alertMessage } = corruptManualRule(targetRule, room.panelControls);
    targetRule.isCorrupted = true;
    targetRule.corruptedSteps = corruptedSteps;
    runtime.corruptedRuleId = targetRule.ruleId;

    room.activeDisrupt = {
      type: 'FAKE_MANUAL_RULE',
      label: '假手册篡改',
      description: `AI 劫持了第 ${targetRule.ruleNumber} 条手册！雷达端已收到真实指令警告。`,
      startedAt: runtime.simNow,
      expiresAt: null,
      targetRuleNumber: targetRule.ruleNumber,
    };

    room.radarAlerts.push({
      id: nextId('alert'),
      severity: 'critical',
      message: alertMessage,
      createdAt: runtime.simNow,
      targetRuleNumber: targetRule.ruleNumber,
    });

    this.appendLog(
      room,
      runtime,
      'DISRUPT_TRIGGERED',
      undefined,
      `AI 篡改了规则 #${targetRule.ruleNumber} 的手册内容，仅雷达端收到真实警告`,
    );
    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message: '🕵️ 信任危机！AI 篡改了部分手册，请听从雷达员指挥！',
    });
  }

  private triggerSyncWindow(
    room: RoomState,
    runtime: RoomRuntime,
    params: {
      syncIndex: 1 | 2 | 3;
      isFinalWarp: boolean;
      requiredHoldMs: number;
      durationMs: number;
      damageOnFail: number;
    },
  ): void {
    if (params.isFinalWarp) {
      runtime.finalWarpTriggered = true;
    }

    room.phase = 'SYNC_RELEASE';
    room.activeCrisis = null;
    this.clearAllSyncHold(room);
    runtime.syncFirstHoldRecorded.clear();

    room.syncWindow = {
      active: true,
      syncIndex: params.syncIndex,
      isFinalWarp: params.isFinalWarp,
      requiredHoldMs: params.requiredHoldMs,
      startedAt: runtime.simNow,
      deadlineAt: runtime.simNow + params.durationMs,
      holdingPlayerIds: [],
      holdAccumulatedMs: 0,
      progress: 0,
      damageOnFail: params.damageOnFail,
    };

    this.appendLog(
      room,
      runtime,
      'SYNC_START',
      undefined,
      params.isFinalWarp
        ? '开启终极曲速同步点火（全员同时按住 2.0s）'
        : `开启第 ${params.syncIndex} 次全员同步泄压（全员同时按住 1.5s）`,
    );

    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message: params.isFinalWarp
        ? '🚀 终极曲速点火！全员同时长按点火按钮 2 秒！'
        : '🆘 紧急同步泄压！全员同时长按按钮 1.5 秒！',
    });
  }

  private finishGame(
    room: RoomState,
    runtime: RoomRuntime,
    victory: boolean,
    reason: 'WARP_SUCCESS' | 'SHIP_EXPLODED' | 'WARP_TIMEOUT',
  ): void {
    this.stopRoomTimer(room.roomId);
    this.clearAllSyncHold(room);

    room.phase = 'RESULT';
    room.activeCrisis = null;
    room.syncWindow = null;
    room.manualBlackoutUntil = null;
    room.updatedAt = runtime.simNow;

    const rating = this.computeRating(victory, room.shipHealth);
    const reasonText =
      reason === 'WARP_SUCCESS'
        ? '全员同步点火成功，拼夕夕号顺利完成曲速跃迁！'
        : reason === 'SHIP_EXPLODED'
          ? '船体耐久归零，拼夕夕号在宇宙中解体爆炸！'
          : '倒计时结束未能完成曲速点火，飞船漂流解体！';

    room.result = {
      victory,
      reason: reasonText,
      rating,
      finalHealth: room.shipHealth,
      elapsedSec: room.elapsedSec,
      reportStatus: 'pending',
      report: null,
    };

    this.appendLog(room, runtime, 'GAME_END', undefined, `${reasonText}（评级 ${rating}）`);
    this.callbacks.onSfxTrigger(room.roomId, {
      type: victory ? 'victory' : 'explosion',
      message: reasonText,
    });
    this.callbacks.onStateChanged(room, runtime.simNow);
    this.callbacks.onGameEnded?.(room);
  }

  private computeRating(victory: boolean, health: number): GameRating {
    if (!victory) return 'F';
    if (health >= 85) return 'S';
    if (health >= 65) return 'A';
    if (health >= 40) return 'B';
    return 'C';
  }

  private syncHoldingPlayerIds(room: RoomState): void {
    if (!room.syncWindow) return;
    room.syncWindow.holdingPlayerIds = room.players
      .filter((player) => player.isHoldingSync && (player.isBot || player.isConnected))
      .map((player) => player.clientId);
  }

  private clearAllSyncHold(room: RoomState): void {
    for (const player of room.players) {
      player.isHoldingSync = false;
    }
    if (room.syncWindow) {
      room.syncWindow.holdingPlayerIds = [];
    }
  }

  private appendLog(
    room: RoomState,
    runtime: RoomRuntime,
    type: ActionLogType,
    actor: Player | undefined,
    detail: string,
  ): void {
    const entry: ActionLog = {
      id: nextId('log'),
      timestamp: runtime.simNow,
      elapsedSec: room.elapsedSec,
      type,
      actorClientId: actor?.clientId,
      actorName: actor?.name,
      actorRole: actor?.role,
      detail,
    };
    room.actionLogs.push(entry);
  }

  private stopRoomTimer(roomId: string): void {
    const runtime = this.runtimes.get(roomId);
    if (runtime?.timer) {
      clearInterval(runtime.timer);
      runtime.timer = null;
    }
  }

  private requireRoom(roomId: string): RoomState {
    const room = this.roomManager.getRoom(roomId);
    if (!room) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${roomId.trim().toUpperCase()} 不存在`);
    }
    return room;
  }

  private requirePlayer(room: RoomState, clientId: string): Player {
    const player = room.players.find((item) => item.clientId === clientId);
    if (!player) {
      throw new RoomError('PLAYER_NOT_FOUND', '玩家不在该房间内');
    }
    return player;
  }
}
