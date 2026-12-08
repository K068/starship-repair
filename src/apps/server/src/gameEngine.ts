import {
  BLACKOUT_DURATION_MS,
  BLACKOUT_POWER_THRESHOLD,
  BRIEFING_DURATION_MS,
  GAME_DURATION_SEC,
  MAX_OVERCLOCK_LEVEL,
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
  type PlayerRole,
  type RoomState,
  type RuleBranchEvaluation,
} from '@starship/shared';
import { createInitialStats, RoomError, type RoomManager } from './roomManager.js';
import {
  ACTION_LABELS,
  CATEGORY_LABELS,
  COLOR_LABELS,
  ICON_LABELS,
  corruptManualRule,
  createCalibrationCrisisData,
  evaluateRuleCondition,
  generateMatchData,
  getRuleBranchLabel,
  shufflePanelControls,
} from './ruleGenerator.js';

const TICK_SIM_MS = 500;
const POWER_RECOVERY_PER_TICK = 1.5;
const NORMAL_WRONG_POWER_COST = 25;
const DOUBLE_WRONG_POWER_COST = 45;
const WRONG_OP_HEALTH_COST = 5;
const ACT3_TIMEOUT_MS = 15000;
/** Two taps on the same control within this window count as the manual's "连按 2 次". */
const DOUBLE_TAP_WINDOW_MS = 450;

/** Rating is based on the whole crew's mistakes, not just victory and final HP. */
export function computeRatingForRoom(room: RoomState, victory: boolean): GameRating {
  if (!victory) return 'F';

  let wrongOps = 0;
  let blackoutsCaused = 0;
  let delayTotal = 0;
  let delaySamples = 0;

  for (const player of room.players) {
    const stats = player.stats;
    wrongOps += stats.wrongOps;
    blackoutsCaused += stats.blackoutsCaused;
    if (stats.syncHoldCount > 0) {
      delayTotal += stats.syncDelayAvgMs;
      delaySamples += 1;
    }
  }
  // Timeouts and missed syncs are crew-wide events mirrored into every player's
  // stats; take one representative value to avoid triple-counting them.
  const crisisTimeouts = Math.max(...room.players.map((p) => p.stats.crisisTimeouts), 0);
  const missedSyncs = Math.max(...room.players.map((p) => p.stats.missedSyncs), 0);

  const avgDelayMs = delaySamples > 0 ? delayTotal / delaySamples : 0;
  const penalties =
    wrongOps * 2 +
    blackoutsCaused * 4 +
    crisisTimeouts * 4 +
    missedSyncs * 6 +
    Math.min(10, avgDelayMs / 500) +
    Math.max(0, room.elapsedSec - 105);
  // A/C contributions count toward S: a silent radar or an idle handbook is not a flawless run.
  const radar = room.players.find((player) => player.role === 'radar');
  const manual = room.players.find((player) => player.role === 'manual');
  const radarContributions =
    (radar?.stats.radarAnnouncements ?? 0) +
    (radar?.stats.radarDenoise ?? 0) +
    (radar?.stats.radarStabilize ?? 0);
  const manualContributions =
    (manual?.stats.manualLookups ?? 0) + (manual?.stats.manualCranks ?? 0);
  const allRolesContributed = radarContributions >= 1 && manualContributions >= 1;
  const score = room.shipHealth - penalties;
  const flawless =
    wrongOps === 0 &&
    blackoutsCaused === 0 &&
    crisisTimeouts === 0 &&
    missedSyncs === 0 &&
    room.shipHealth >= 95 &&
    room.elapsedSec <= 105 &&
    allRolesContributed;

  if (flawless && score >= 92) return 'S';
  if (score >= 75) return 'A';
  if (score >= 55) return 'B';
  return 'C';
}

export interface GameEngineCallbacks {
  onStateChanged: (room: RoomState, simNow: number) => void;
  onSfxTrigger: (
    roomId: string,
    payload: GameSfxTriggerPayload,
    targetRole?: PlayerRole,
  ) => void;
  onGameEnded?: (room: RoomState) => void;
}

export interface GameEngineOptions {
  timeScale?: number;
}

interface RoomRuntime {
  timer: NodeJS.Timeout | null;
  simNow: number;
  elapsedMs: number;
  briefingEndsAt: number | null;
  nextCrisisAt: number;
  nextSecondCrisisAt: number;
  act2DisruptTriggered: boolean;
  radarGlitchTriggered: boolean;
  act2CalibrationTriggered: boolean;
  act3CalibrationTriggered: boolean;
  act3FakeRuleTriggered: boolean;
  corruptedRuleId: string | null;
  corruptedRuleSpawned: boolean;
  sync1Triggered: boolean;
  sync2Triggered: boolean;
  finalWarpTriggered: boolean;
  lastRuleId: string | null;
  syncFirstHoldRecorded: Set<string>;
  /** Control and time of the operator's last lone tap, kept for double-tap merging. */
  pendingDoubleTap: { controlId: string; at: number } | null;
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

  getTimeScale(): number {
    return this.timeScale;
  }

  startGame(roomId: string, clientId: string, skipBriefing = false): RoomState {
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

    room.act = 1;
    room.elapsedSec = 0;
    room.remainingSec = GAME_DURATION_SEC;
    room.panelLayoutVersion = 1;
    room.lastOperationFeedback = null;
    room.shipHealth = 100;
    room.sharedPower = 100;
    room.manualBlackoutUntil = null;
    room.radarNoiseLevel = 0;
    room.radarStabilizeCooldownUntil = null;
    room.comboCount = 0;
    room.overclockLevel = 0;
    room.panelControls = panelControls;
    room.manualRules = manualRules;
    room.activeCrises = [];
    room.activeDisrupt = null;
    room.radarAlerts = [];
    room.syncWindow = null;
    room.actionLogs = [];
    room.result = null;
    room.phase = skipBriefing ? 'PLAYING' : 'BRIEFING';
    room.briefingEndsAt = skipBriefing ? null : startNow + BRIEFING_DURATION_MS;
    room.briefingDismissedBy = [];
    room.updatedAt = startNow;

    for (const player of room.players) {
      player.isHoldingSync = false;
      player.stats = createInitialStats();
    }

    const runtime: RoomRuntime = {
      timer: null,
      simNow: startNow,
      elapsedMs: 0,
      briefingEndsAt: room.briefingEndsAt,
      nextCrisisAt: startNow,
      nextSecondCrisisAt: startNow + 6000,
      act2DisruptTriggered: false,
      radarGlitchTriggered: false,
      act2CalibrationTriggered: false,
      act3CalibrationTriggered: false,
      act3FakeRuleTriggered: false,
      corruptedRuleId: null,
      corruptedRuleSpawned: false,
      sync1Triggered: false,
      sync2Triggered: false,
      finalWarpTriggered: false,
      lastRuleId: null,
      syncFirstHoldRecorded: new Set<string>(),
      pendingDoubleTap: null,
    };

    this.runtimes.set(room.roomId, runtime);
    if (skipBriefing) {
      this.spawnSequenceCrisis(room, runtime);
    }

    const realIntervalMs = Math.max(25, Math.round(TICK_SIM_MS / this.timeScale));
    runtime.timer = setInterval(() => {
      this.tick(room.roomId);
    }, realIntervalMs);

    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message: skipBriefing
        ? '🚀 拼夕夕号强行点火起飞！第 1 幕：点火磨合'
        : '📋 3 秒赛前简报：雷达看图报警，手册查分支，操作手听指令；故障倒计时暂未开始。',
    });
    this.callbacks.onStateChanged(room, runtime.simNow);

    return room;
  }

  private tryBeginPlaying(
    room: RoomState,
    runtime: RoomRuntime,
    reason: 'all ready' | 'briefing timeout',
  ): void {
    if (room.phase !== 'BRIEFING') return;
    room.phase = 'PLAYING';
    room.briefingEndsAt = null;
    runtime.briefingEndsAt = null;
    room.updatedAt = runtime.simNow;
    this.spawnSequenceCrisis(room, runtime);
    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message:
        reason === 'all ready'
          ? '🚀 全员已确认简报，第 1 幕抢修开始！'
          : '🚀 简报结束，第 1 幕点火磨合开始！',
    });
  }

  dismissBriefing(roomId: string, clientId: string): RoomState {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'BRIEFING') {
      throw new RoomError('INVALID_PHASE', '当前不在赛前简报阶段');
    }
    const caller = this.requirePlayer(room, clientId);
    this.roomManager.dismissBriefing(room.roomId, clientId, room);
    const connectedHumans = room.players.filter(
      (player) => !player.isBot && player.isConnected,
    );
    const allConnectedHumansReady = connectedHumans.every((player) =>
      room.briefingDismissedBy.includes(player.clientId),
    );
    if (
      allConnectedHumansReady &&
      !caller.isBot &&
      runtime.simNow < (runtime.briefingEndsAt ?? runtime.simNow)
    ) {
      this.tryBeginPlaying(room, runtime, 'all ready');
    }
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
      return;
    }

    const player = this.requirePlayer(room, clientId);
    if (player.role !== 'operator') {
      throw new RoomError('ROLE_NOT_ALLOWED', '只有操作手（B）可以操作控制台开关');
    }

    const control = room.panelControls.find((item) => item.id === controlId);
    if (!control) {
      throw new RoomError('INVALID_CONTROL', `控件 ${controlId} 不存在`);
    }

    // A person double-tapping sends two plain taps; the browser cannot report the
    // second one as a double tap without the first being judged. Merge instead.
    const wantsDoubleTap = room.activeCrises.some(
      (crisis) =>
        crisis.kind === 'sequence' &&
        crisis.steps[crisis.currentStepIndex]?.controlId === controlId &&
        crisis.steps[crisis.currentStepIndex]?.actionType === 'double_tap',
    );
    const pendingTap = runtime.pendingDoubleTap;
    runtime.pendingDoubleTap = null;
    // Pressing anything else ends the wait: the held-back tap counts as a plain tap.
    if (pendingTap && !(actionType === 'tap' && wantsDoubleTap)) {
      const held = room.panelControls.find((item) => item.id === pendingTap.controlId);
      const operator = room.players.find((item) => item.role === 'operator');
      if (held) this.judgeOperation(room, runtime, player, held, 'tap');
    }
    if (actionType === 'tap' && wantsDoubleTap) {
      if (
        pendingTap?.controlId === controlId &&
        runtime.simNow - pendingTap.at <= DOUBLE_TAP_WINDOW_MS
      ) {
        actionType = 'double_tap';
      } else {
        runtime.pendingDoubleTap = { controlId, at: runtime.simNow };
        this.callbacks.onStateChanged(room, runtime.simNow);
        return;
      }
    }

    this.judgeOperation(room, runtime, player, control, actionType);
  }

  /** Settle a lone tap whose double-tap window has closed; called from the tick. */
  private settlePendingTap(room: RoomState, runtime: RoomRuntime): void {
    const pending = runtime.pendingDoubleTap;
    if (!pending || runtime.simNow - pending.at <= DOUBLE_TAP_WINDOW_MS) return;
    runtime.pendingDoubleTap = null;
    if (room.phase !== 'PLAYING') return;
    const control = room.panelControls.find((item) => item.id === pending.controlId);
    const operator = room.players.find((player) => player.role === 'operator');
    if (!control || !operator) return;
    this.judgeOperation(room, runtime, operator, control, 'tap');
  }

  private judgeOperation(
    room: RoomState,
    runtime: RoomRuntime,
    player: Player,
    control: RoomState['panelControls'][number],
    actionType: ActionType,
  ): void {
    if (control.controlType === 'toggle') {
      control.state = 'on';
    }

    const sequenceCrises = room.activeCrises
      .filter((crisis) => crisis.kind === 'sequence')
      .sort((a, b) => a.deadlineAt - b.deadlineAt);

    if (sequenceCrises.length === 0) {
      this.callbacks.onSfxTrigger(room.roomId, { type: 'click' });
      return;
    }

    const matchedCrisis = sequenceCrises.find((crisis) => {
      const expected = crisis.steps[crisis.currentStepIndex];
      return (
        expected !== undefined &&
        expected.controlId === control.id &&
        expected.actionType === actionType
      );
    });

    if (matchedCrisis) {
      player.stats.correctOps += 1;
      matchedCrisis.currentStepIndex += 1;
      room.lastOperationFeedback = {
        crisisId: matchedCrisis.crisisId,
        callSign: matchedCrisis.callSign,
        correct: true,
        stepIndex: matchedCrisis.currentStepIndex,
        totalSteps: matchedCrisis.steps.length,
        at: runtime.simNow,
      };
      const manualPlayer = room.players.find((item) => item.role === 'manual');
      if (manualPlayer) manualPlayer.stats.manualLookups += 1;
      this.appendLog(
        room,
        runtime,
        'OP_CORRECT',
        player,
        `【${matchedCrisis.callSign}】正确执行 ${COLOR_LABELS[control.color]}${ICON_LABELS[control.icon]}（${ACTION_LABELS[actionType]}）第 ${matchedCrisis.currentStepIndex}/${matchedCrisis.steps.length} 步`,
      );
      if (matchedCrisis.currentStepIndex < matchedCrisis.steps.length) {
        this.callbacks.onSfxTrigger(room.roomId, {
          type: 'click',
          message: `✅ ${matchedCrisis.callSign} 第 ${matchedCrisis.currentStepIndex} 步完成，继续下一步！`,
        });
      }

      if (matchedCrisis.currentStepIndex >= matchedCrisis.steps.length) {
        room.activeCrises = room.activeCrises.filter(
          (item) => item.crisisId !== matchedCrisis.crisisId,
        );
        this.appendLog(
          room,
          runtime,
          'CRISIS_RESOLVED',
          player,
          `排除 ${matchedCrisis.callSign} ${CATEGORY_LABELS[matchedCrisis.category]} ${matchedCrisis.ruleTitle} 故障`,
        );
        this.callbacks.onSfxTrigger(room.roomId, {
          type: 'click',
          message: `🔧 ${matchedCrisis.callSign} 故障已排除！`,
        });

        this.applyCleanSolveCombo(room, runtime, player);

        if (
          room.act === 4 &&
          !runtime.finalWarpTriggered &&
          room.activeCrises.length === 0 &&
          matchedCrisis.steps.length === 3
        ) {
          this.triggerSyncWindow(room, runtime, {
            syncIndex: 3,
            isFinalWarp: true,
            baseRequiredHoldMs: 2000,
            durationMs: 7000,
            damageOnFail: 100,
          });
        } else if (room.activeCrises.length === 0) {
          runtime.nextCrisisAt = runtime.simNow + 1800;
        }
      }

      room.updatedAt = runtime.simNow;
      this.callbacks.onStateChanged(room, runtime.simNow);
      return;
    }

    // Wrong operation
    player.stats.wrongOps += 1;
    room.comboCount = 0;
    const wrongTarget = sequenceCrises[0];
    room.lastOperationFeedback = {
      crisisId: wrongTarget?.crisisId ?? '',
      callSign: wrongTarget?.callSign ?? 'ALPHA',
      correct: false,
      stepIndex: wrongTarget?.currentStepIndex ?? 0,
      totalSteps: wrongTarget?.steps.length ?? 0,
      at: runtime.simNow,
    };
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
      message: `⚡ 操作失误！连击中断，电力 -${powerCost}%，船体 -${WRONG_OP_HEALTH_COST}%`,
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
        message: '🔌 电力过低！手册端陷入黑屏，快手摇发电！',
      });
    }

    room.updatedAt = runtime.simNow;

    if (room.shipHealth <= 0) {
      this.finishGame(room, runtime, false, 'SHIP_EXPLODED');
      return;
    }

    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  handleRadarDenoise(roomId: string, clientId: string): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING') {
      return;
    }
    const player = this.requirePlayer(room, clientId);
    if (player.role !== 'radar') {
      throw new RoomError('ROLE_NOT_ALLOWED', '只有雷达员（A）可以执行雷达去噪');
    }
    if (room.radarNoiseLevel <= 0) {
      return;
    }

    room.radarNoiseLevel = Math.max(0, room.radarNoiseLevel - 25);
    player.stats.radarDenoise += 1;
    if (room.radarNoiseLevel === 0) {
      if (room.activeDisrupt?.type === 'RADAR_GLITCH') {
        room.activeDisrupt = null;
      }
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'click',
        message: '📡 雷达信号干扰已清除！',
      });
    } else {
      this.callbacks.onSfxTrigger(room.roomId, { type: 'click' });
    }

    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  handleRadarStabilize(roomId: string, clientId: string): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING') {
      throw new RoomError('INVALID_PHASE', '当前阶段无法释放稳压技能');
    }

    const player = this.requirePlayer(room, clientId);
    if (player.role !== 'radar') {
      throw new RoomError('ROLE_NOT_ALLOWED', '只有雷达员（A）可以使用紧急稳压');
    }
    if (
      room.radarStabilizeCooldownUntil !== null &&
      runtime.simNow < room.radarStabilizeCooldownUntil
    ) {
      throw new RoomError('SKILL_COOLDOWN', '紧急稳压仍在冷却中');
    }
    if (room.sharedPower < 20) {
      throw new RoomError('LOW_POWER', '共享电力不足 20%，无法释放紧急稳压');
    }
    if (room.activeCrises.length === 0) {
      throw new RoomError('NO_ACTIVE_CRISIS', '当前没有进行中的故障');
    }

    room.sharedPower = Math.max(0, Number((room.sharedPower - 20).toFixed(1)));
    room.radarStabilizeCooldownUntil = runtime.simNow + 15000;
    for (const crisis of room.activeCrises) {
      crisis.deadlineAt += 4000;
    }
    player.stats.radarStabilize += 1;

    this.appendLog(
      room,
      runtime,
      'RADAR_STABILIZE',
      player,
      '启动紧急稳压，所有故障倒计时 +4 秒（消耗 20% 电力）',
    );
    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'sync_ok',
      message: '🛡️ 雷达员启动紧急稳压！故障倒计时 +4s！',
    });

    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  handleManualCrank(roomId: string, clientId: string): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING') {
      return;
    }

    const player = this.requirePlayer(room, clientId);
    if (player.role !== 'manual') {
      throw new RoomError('ROLE_NOT_ALLOWED', '只有手册员（C）可以摇动应急发电机');
    }
    if (room.manualBlackoutUntil === null || runtime.simNow >= room.manualBlackoutUntil) {
      return;
    }

    room.manualBlackoutUntil -= 600;
    room.sharedPower = Math.min(100, Number((room.sharedPower + 4).toFixed(1)));
    player.stats.manualCranks += 1;

    if (room.manualBlackoutUntil <= runtime.simNow) {
      room.manualBlackoutUntil = null;
      this.appendLog(room, runtime, 'MANUAL_CRANK', player, '手摇发电提前恢复手册供电');
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'sync_ok',
        message: '⚡ 手册员手摇发电成功，提前恢复照明！',
      });
    } else {
      this.callbacks.onSfxTrigger(room.roomId, { type: 'click' });
    }

    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  handleCalibrateAdjust(roomId: string, clientId: string, delta: number): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING') {
      return;
    }

    const player = this.requirePlayer(room, clientId);
    if (player.role !== 'operator') {
      throw new RoomError('ROLE_NOT_ALLOWED', '只有操作手（B）可以调节校准阀门');
    }

    const calCrisis = room.activeCrises.find(
      (crisis) => crisis.kind === 'calibration' && crisis.calibration,
    );
    if (!calCrisis?.calibration) {
      return;
    }

    const safeDelta = Number.isFinite(delta) ? Math.max(-15, Math.min(15, Math.round(delta))) : 0;
    if (safeDelta === 0) return;

    const cal = calCrisis.calibration;
    cal.currentValue = Math.max(0, Math.min(100, cal.currentValue + safeDelta));
    cal.inZone = cal.currentValue >= cal.targetMin && cal.currentValue <= cal.targetMax;

    this.callbacks.onSfxTrigger(room.roomId, { type: 'click' });
    room.updatedAt = runtime.simNow;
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
    room.briefingEndsAt = null;
    room.briefingDismissedBy = [];
    room.act = 1;
    room.elapsedSec = 0;
    room.remainingSec = GAME_DURATION_SEC;
    room.panelLayoutVersion = 1;
    room.lastOperationFeedback = null;
    room.shipHealth = 100;
    room.sharedPower = 100;
    room.manualBlackoutUntil = null;
    room.radarNoiseLevel = 0;
    room.radarStabilizeCooldownUntil = null;
    room.comboCount = 0;
    room.overclockLevel = 0;
    room.panelControls = [];
    room.manualRules = [];
    room.activeCrises = [];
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

    runtime.simNow += TICK_SIM_MS;

    this.settlePendingTap(room, runtime);

    const briefingRemainingMs =
      room.briefingEndsAt === null ? 0 : room.briefingEndsAt - runtime.simNow;
    if (room.phase === 'BRIEFING') {
      const allHumanPlayersReady = room.players
        .filter((player) => !player.isBot && player.isConnected)
        .every((player) => room.briefingDismissedBy.includes(player.clientId));
      if (
        (allHumanPlayersReady && briefingRemainingMs > 0) ||
        (runtime.briefingEndsAt !== null && runtime.simNow >= runtime.briefingEndsAt)
      ) {
        this.tryBeginPlaying(room, runtime, allHumanPlayersReady ? 'all ready' : 'briefing timeout');
      } else if (room.phase === 'BRIEFING') {
        room.updatedAt = runtime.simNow;
        this.callbacks.onStateChanged(room, runtime.simNow);
        return;
      }
    }

    const activeTickMs =
      Math.min(TICK_SIM_MS, Math.max(0, TICK_SIM_MS - briefingRemainingMs));
    runtime.elapsedMs += activeTickMs;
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
      room.radarStabilizeCooldownUntil !== null &&
      runtime.simNow >= room.radarStabilizeCooldownUntil
    ) {
      room.radarStabilizeCooldownUntil = null;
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
        2: '☄️ 第 2 幕：小行星带！条件规则与盲调校准来袭',
        3: '⚠️ 第 3 幕：信任危机！真假手册与双线并发警报',
        4: '🔥 第 4 幕：曲速跃迁！极限并发抢修',
      };
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'alarm',
        message: actMessages[nextAct],
      });
    }

    // Act 2 disrupt at 33s
    if (room.elapsedSec >= 33 && !runtime.act2DisruptTriggered) {
      runtime.act2DisruptTriggered = true;
      this.triggerAct2Disrupt(room, runtime);
    }

    // Act 3 fake manual rule at 62s (ONLY radar sees the secret alert!)
    if (room.elapsedSec >= 62 && !runtime.act3FakeRuleTriggered) {
      runtime.act3FakeRuleTriggered = true;
      this.triggerAct3FakeRule(room, runtime);
    }

    // Act 3 guaranteed RADAR_GLITCH at 68s if not yet triggered
    if (room.elapsedSec >= 68 && !runtime.radarGlitchTriggered && room.phase === 'PLAYING') {
      runtime.radarGlitchTriggered = true;
      room.radarNoiseLevel = 100;
      this.appendLog(room, runtime, 'DISRUPT_TRIGGERED', undefined, 'AI 干扰：雷达雪花屏开启');
      this.callbacks.onSfxTrigger(
        room.roomId,
        {
          type: 'alarm',
          message: '📡 警告：雷达遭受强电磁雪花干扰！请狂点去噪按钮！',
        },
        'radar',
      );
    }

    // Sync windows
    if (room.elapsedSec >= 53 && !runtime.sync1Triggered && room.phase === 'PLAYING') {
      runtime.sync1Triggered = true;
      this.triggerSyncWindow(room, runtime, {
        syncIndex: 1,
        isFinalWarp: false,
        baseRequiredHoldMs: 1500,
        durationMs: 7000,
        damageOnFail: 20,
      });
    } else if (room.elapsedSec >= 88 && !runtime.sync2Triggered && room.phase === 'PLAYING') {
      runtime.sync2Triggered = true;
      this.triggerSyncWindow(room, runtime, {
        syncIndex: 2,
        isFinalWarp: false,
        baseRequiredHoldMs: 1500,
        durationMs: 7000,
        damageOnFail: 25,
      });
    } else if (room.elapsedSec >= 113 && !runtime.finalWarpTriggered && room.phase === 'PLAYING') {
      this.triggerSyncWindow(room, runtime, {
        syncIndex: 3,
        isFinalWarp: true,
        baseRequiredHoldMs: 2000,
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
        this.recordSyncOutcome(room, true);
        this.clearAllSyncHold(room);

        if (isFinal) {
          this.finishGame(room, runtime, true, 'WARP_SUCCESS');
          return;
        }

        room.shipHealth = Math.min(100, room.shipHealth + 10);
        room.sharedPower = Math.min(100, room.sharedPower + 30);
        room.syncWindow = null;
        room.phase = 'PLAYING';
        runtime.nextCrisisAt = runtime.simNow + 1800;
        runtime.nextSecondCrisisAt = runtime.simNow + 5500;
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
        this.recordSyncOutcome(room, false);
        this.clearAllSyncHold(room);

        if (isFinal) {
          this.finishGame(room, runtime, false, 'WARP_TIMEOUT');
          return;
        }

        room.shipHealth = Math.max(0, room.shipHealth - dmg);
        room.syncWindow = null;
        room.phase = 'PLAYING';
        runtime.nextCrisisAt = runtime.simNow + 1800;
        runtime.nextSecondCrisisAt = runtime.simNow + 5500;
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
      // 1. Update blind calibration hold progress
      const solvedCalIds: string[] = [];
      for (const crisis of room.activeCrises) {
        if (crisis.kind !== 'calibration' || !crisis.calibration) continue;
        const cal = crisis.calibration;
        cal.inZone = cal.currentValue >= cal.targetMin && cal.currentValue <= cal.targetMax;
        if (cal.inZone) {
          cal.holdAccumulatedMs += TICK_SIM_MS;
        } else {
          cal.holdAccumulatedMs = Math.max(0, cal.holdAccumulatedMs - 250);
        }
        cal.progress = Math.min(1, Number((cal.holdAccumulatedMs / cal.requiredHoldMs).toFixed(3)));
        if (cal.holdAccumulatedMs >= cal.requiredHoldMs) {
          solvedCalIds.push(crisis.crisisId);
        }
      }

      if (solvedCalIds.length > 0) {
        room.activeCrises = room.activeCrises.filter(
          (crisis) => !solvedCalIds.includes(crisis.crisisId),
        );
        const operator = room.players.find((p) => p.role === 'operator');
        this.appendLog(
          room,
          runtime,
          'CALIBRATION_SOLVED',
          operator,
          '双人盲调校准完成！',
        );
        this.callbacks.onSfxTrigger(room.roomId, {
          type: 'sync_ok',
          message: '🎯 曲速压力盲调校准完成！',
        });
        this.applyCleanSolveCombo(room, runtime, operator);
        if (room.activeCrises.length === 0) {
          runtime.nextCrisisAt = runtime.simNow + 1800;
        }
      }

      // 2. Check crisis timeouts
      const expired = room.activeCrises.filter((crisis) => runtime.simNow >= crisis.deadlineAt);
      if (expired.length > 0) {
        const expiredIds = new Set(expired.map((c) => c.crisisId));
        room.activeCrises = room.activeCrises.filter((c) => !expiredIds.has(c.crisisId));
        const totalDmg = expired.reduce((sum, c) => sum + c.damageOnFail, 0);
        room.shipHealth = Math.max(0, room.shipHealth - totalDmg);
        room.comboCount = 0;
        for (const player of room.players) {
          player.stats.crisisTimeouts += expired.length;
        }

        for (const c of expired) {
          this.appendLog(
            room,
            runtime,
            'CRISIS_TIMEOUT',
            undefined,
            `${c.ruleTitle} 故障超时未修，船体 -${c.damageOnFail}`,
          );
        }
        if (room.activeCrises.length === 0) {
          runtime.nextCrisisAt = runtime.simNow + 1800;
        }
        this.callbacks.onSfxTrigger(room.roomId, {
          type: 'error',
          message: `🚨 抢修超时！连击归零，船体 -${totalDmg}%`,
        });

        if (room.shipHealth <= 0) {
          this.finishGame(room, runtime, false, 'SHIP_EXPLODED');
          return;
        }
      }

      // 3. Spawn blind calibration in Act 2 (40s) and Act 3 (76s)
      const hasCalibration = room.activeCrises.some((c) => c.kind === 'calibration');
      if (
        room.act === 2 &&
        room.elapsedSec >= 40 &&
        !runtime.act2CalibrationTriggered &&
        !hasCalibration &&
        room.activeCrises.length < 2
      ) {
        runtime.act2CalibrationTriggered = true;
        this.spawnCalibrationCrisis(room, runtime);
      } else if (
        room.act === 3 &&
        room.elapsedSec >= 76 &&
        !runtime.act3CalibrationTriggered &&
        !hasCalibration &&
        room.activeCrises.length < 2
      ) {
        runtime.act3CalibrationTriggered = true;
        this.spawnCalibrationCrisis(room, runtime);
      }

      // 4. Spawn sequence crises (up to 2 concurrent in Act 3 >= 72s & Act 4)
      const allowDual = (room.act === 3 && room.elapsedSec >= 72) || room.act === 4;
      if (room.activeCrises.length === 0 && runtime.simNow >= runtime.nextCrisisAt) {
        this.spawnSequenceCrisis(room, runtime);
        runtime.nextSecondCrisisAt = runtime.simNow + 4500;
      } else if (
        allowDual &&
        room.activeCrises.length === 1 &&
        runtime.simNow >= runtime.nextSecondCrisisAt
      ) {
        this.spawnSequenceCrisis(room, runtime);
        runtime.nextSecondCrisisAt = runtime.simNow + 8000;
      }
    }

    if (room.elapsedSec >= GAME_DURATION_SEC) {
      this.finishGame(room, runtime, false, 'WARP_TIMEOUT');
      return;
    }

    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  private recordSyncOutcome(room: RoomState, success: boolean): void {
    for (const player of room.players) {
      if (success) {
        player.stats.successfulSyncs += 1;
      } else {
        player.stats.missedSyncs += 1;
      }
    }
  }

  private computeAct(elapsedSec: number): GameAct {
    if (elapsedSec < 25) return 1;
    if (elapsedSec < 60) return 2;
    if (elapsedSec < 95) return 3;
    return 4;
  }

  private getSyncHoldTargetMs(room: RoomState, baseMs: number): number {
    const cappedLevel = Math.min(MAX_OVERCLOCK_LEVEL, room.overclockLevel);
    const discount = Math.min(300, cappedLevel * 100);
    return Math.max(1200, baseMs - discount);
  }

  private applyCleanSolveCombo(
    room: RoomState,
    runtime: RoomRuntime,
    actor: Player | undefined,
  ): void {
    room.comboCount += 1;
    if (room.comboCount % 3 !== 0 || room.overclockLevel >= MAX_OVERCLOCK_LEVEL) {
      return;
    }
    room.overclockLevel += 1;
    // Diminishing repairs keep repeated perfect runs from producing guaranteed 100 HP.
    const healthGain = Math.max(2, 6 - room.overclockLevel);
    const powerGain = Math.max(5, 12 - room.overclockLevel * 2);
    room.shipHealth = Math.min(100, room.shipHealth + healthGain);
    room.sharedPower = Math.min(100, Number((room.sharedPower + powerGain).toFixed(1)));
    this.appendLog(
      room,
      runtime,
      'OVERCLOCK',
      actor,
      `达成 ${room.comboCount} 连击超频 Lv.${room.overclockLevel}，船体 +${healthGain}%，电力 +${powerGain}%`,
    );
    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'sync_ok',
      message: `🔥 连击 x${room.comboCount} 触发超频 Lv.${room.overclockLevel}！船体 +${healthGain}%，电力 +${powerGain}%！`,
    });
  }

  private spawnSequenceCrisis(room: RoomState, runtime: RoomRuntime): void {
    const stepTarget = room.act === 1 ? 1 : room.act === 4 ? 3 : 2;
    const timeoutMs =
      room.act === 1 ? 14000 : room.act === 2 ? 16000 : room.act === 3 ? ACT3_TIMEOUT_MS : 18000;
    const damageOnFail = room.act === 4 ? 25 : 20;

    const activeRuleIds = new Set(room.activeCrises.map((c) => c.ruleId));
    let chosenRule: ManualRule | undefined;

    if (
      room.act === 3 &&
      runtime.act3FakeRuleTriggered &&
      !runtime.corruptedRuleSpawned &&
      runtime.corruptedRuleId &&
      !activeRuleIds.has(runtime.corruptedRuleId)
    ) {
      chosenRule = room.manualRules.find((rule) => rule.ruleId === runtime.corruptedRuleId);
      if (chosenRule) {
        runtime.corruptedRuleSpawned = true;
      }
    }

    if (!chosenRule) {
      const candidates = room.manualRules.filter(
        (rule) => rule.steps.length === stepTarget && !activeRuleIds.has(rule.ruleId),
      );
      const pool =
        candidates.length > 0
          ? candidates
          : room.manualRules.filter((rule) => !activeRuleIds.has(rule.ruleId));
      const nonRepeating = pool.filter((rule) => rule.ruleId !== runtime.lastRuleId);
      const finalPool = nonRepeating.length > 0 ? nonRepeating : pool;
      chosenRule = finalPool[Math.floor(Math.random() * finalPool.length)];
    }

    runtime.lastRuleId = chosenRule.ruleId;

    let resolvedSteps = chosenRule.steps;
    let branch: RuleBranchEvaluation | undefined;
    if (chosenRule.condition) {
      const redInTopRow = room.panelControls.some(
        (ctrl) => ctrl.position < 4 && ctrl.color === 'red',
      );
      const snapshot = {
        shipHealth: room.shipHealth,
        sharedPower: room.sharedPower,
        redInTopRow,
      };
      const condMatches = evaluateRuleCondition(chosenRule.condition.type, {
        shipHealth: snapshot.shipHealth,
        sharedPower: snapshot.sharedPower,
        panelControls: room.panelControls,
      });
      if (!condMatches) {
        resolvedSteps = chosenRule.condition.altSteps;
      }
      branch = {
        type: chosenRule.condition.type,
        description: chosenRule.condition.description,
        branch: condMatches ? 'primary' : 'alternate',
        label: getRuleBranchLabel(chosenRule.condition, condMatches),
        evaluatedAt: runtime.simNow,
        snapshot,
      };
    }

    const callSign = room.activeCrises.some((crisis) => crisis.callSign === 'ALPHA')
      ? 'BRAVO'
      : 'ALPHA';
    const crisis: ActiveCrisis = {
      crisisId: nextId('crisis'),
      callSign,
      kind: 'sequence',
      ruleId: chosenRule.ruleId,
      ruleNumber: chosenRule.ruleNumber,
      ruleTitle: chosenRule.title,
      category: chosenRule.category,
      visualCue: chosenRule.visualCue,
      steps: resolvedSteps,
      currentStepIndex: 0,
      startedAt: runtime.simNow,
      deadlineAt: runtime.simNow + timeoutMs,
      damageOnFail,
      branch,
    };

    room.activeCrises.push(crisis);
    this.appendLog(
      room,
      runtime,
      'CRISIS_SPAWNED',
      undefined,
      `第 ${room.act} 幕刷出 ${callSign} 故障：${CATEGORY_LABELS[chosenRule.category]} ${chosenRule.title}（${resolvedSteps.length} 步）`,
    );
    const radarPlayer = room.players.find((item) => item.role === 'radar');
    if (radarPlayer) radarPlayer.stats.radarAnnouncements += 1;
  }

  private spawnCalibrationCrisis(room: RoomState, runtime: RoomRuntime): void {
    const calibration = createCalibrationCrisisData();
    const callSign = room.activeCrises.some((crisis) => crisis.callSign === 'ALPHA')
      ? 'BRAVO'
      : 'ALPHA';
    const crisis: ActiveCrisis = {
      crisisId: nextId('cal'),
      callSign,
      kind: 'calibration',
      ruleId: 'calibration',
      ruleNumber: 0,
      ruleTitle: '曲速压力盲调',
      category: 'engine',
      visualCue: {
        icon: 'wave',
        waveColor: 'blue',
        gaugeLabel: 'PRESSURE SYNC',
        gaugeLevel: 'high',
      },
      steps: [],
      currentStepIndex: 0,
      startedAt: runtime.simNow,
      deadlineAt: runtime.simNow + 18000,
      damageOnFail: 20,
      calibration,
    };

    room.activeCrises.push(crisis);
    this.appendLog(
      room,
      runtime,
      'CRISIS_SPAWNED',
      undefined,
      `触发 ${callSign} 双人盲调校准（目标区间 ${calibration.targetMin}..${calibration.targetMax}）`,
    );
    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message: `🎛️ ${callSign} 紧急盲调校准！雷达员快指挥操作手左右调压！`,
    });
  }

  private triggerAct2Disrupt(room: RoomState, runtime: RoomRuntime): void {
    const roll = Math.random();
    if (roll < 0.34) {
      room.panelControls = shufflePanelControls(room.panelControls);
      room.panelLayoutVersion += 1;
      const version = room.panelLayoutVersion;
      room.activeDisrupt = {
        type: 'SHUFFLE_PANEL',
        label: `面板洗牌 · 布局 V${version}`,
        description: `布局 V${version} 已生效并持续到本局结束；涉及第一排颜色的条件题，请重新问 B！`,
        startedAt: runtime.simNow,
        expiresAt: null,
      };
      this.appendLog(room, runtime, 'DISRUPT_TRIGGERED', undefined, `AI 捣乱触发：操作面板洗牌（布局 V${version}）`);
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'alarm',
        message: `🔀 警告：操作面板位置已打乱，布局 V${version}！请重新确认第一排颜色！`,
      });
      return;
    }

    if (roll < 0.67) {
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
      return;
    }

    runtime.radarGlitchTriggered = true;
    room.radarNoiseLevel = 100;
    room.activeDisrupt = {
      type: 'RADAR_GLITCH',
      label: '雷达雪花',
      description: 'AI 干扰雷达频段！雷达员需狂点去噪按钮恢复视野！',
      startedAt: runtime.simNow,
      expiresAt: null,
    };
    this.appendLog(room, runtime, 'DISRUPT_TRIGGERED', undefined, 'AI 捣乱触发：雷达雪花干扰');
    this.callbacks.onSfxTrigger(
      room.roomId,
      {
        type: 'alarm',
        message: '📡 警告：雷达信号被雪花干扰遮蔽，快点击去噪！',
      },
      'radar',
    );
  }

  private triggerAct3FakeRule(room: RoomState, runtime: RoomRuntime): void {
    const activeIds = new Set(room.activeCrises.map((c) => c.ruleId));
    const cleanTwoStep = room.manualRules.filter(
      (rule) => rule.steps.length === 2 && !rule.condition && !activeIds.has(rule.ruleId),
    );
    const twoStepFallback = room.manualRules.filter(
      (rule) => rule.steps.length === 2 && !rule.condition,
    );
    const pool =
      cleanTwoStep.length > 0
        ? cleanTwoStep
        : twoStepFallback.length > 0
          ? twoStepFallback
          : room.manualRules;

    const targetRule = pool[Math.floor(Math.random() * pool.length)];

    const { corruptedSteps, alertMessage } = corruptManualRule(targetRule, room.panelControls);
    targetRule.isCorrupted = true;
    targetRule.corruptedSteps = corruptedSteps;
    runtime.corruptedRuleId = targetRule.ruleId;

    room.activeDisrupt = {
      type: 'FAKE_MANUAL_RULE',
      label: '假手册篡改',
      description: `绝密：AI 已暗中篡改【${CATEGORY_LABELS[targetRule.category]} · ${targetRule.title}】手册！`,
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
      `AI 暗中篡改了 ${targetRule.title} 手册，仅雷达端收到绝密警告`,
    );
    // Only Radar A gets the tamper alert SFX so Manual C stays genuinely fooled!
    this.callbacks.onSfxTrigger(
      room.roomId,
      {
        type: 'alarm',
        message: '🕵️ 雷达绝密密报：AI 已暗中篡改手册，快按红框警告指挥！',
      },
      'radar',
    );
  }

  private triggerSyncWindow(
    room: RoomState,
    runtime: RoomRuntime,
    params: {
      syncIndex: 1 | 2 | 3;
      isFinalWarp: boolean;
      baseRequiredHoldMs: number;
      durationMs: number;
      damageOnFail: number;
    },
  ): void {
    if (params.isFinalWarp) {
      runtime.finalWarpTriggered = true;
    }

    room.phase = 'SYNC_RELEASE';
    room.activeCrises = [];
    this.clearAllSyncHold(room);
    runtime.syncFirstHoldRecorded.clear();

    const requiredHoldMs = this.getSyncHoldTargetMs(room, params.baseRequiredHoldMs);
    room.syncWindow = {
      active: true,
      syncIndex: params.syncIndex,
      isFinalWarp: params.isFinalWarp,
      requiredHoldMs,
      baseRequiredHoldMs: params.baseRequiredHoldMs,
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
        ? `开启终极曲速同步点火（全员同时按住 ${(requiredHoldMs / 1000).toFixed(1)}s）`
        : `开启第 ${params.syncIndex} 次全员同步泄压（全员同时按住 ${(requiredHoldMs / 1000).toFixed(1)}s）`,
    );

    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message: params.isFinalWarp
        ? '🚀 终极曲速点火！全员同时长按点火按钮！'
        : '🆘 紧急同步泄压！全员同时长按按钮！',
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
    room.activeCrises = [];
    room.syncWindow = null;
    room.manualBlackoutUntil = null;
    room.radarNoiseLevel = 0;
    room.updatedAt = runtime.simNow;

    const rating = computeRatingForRoom(room, victory);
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
