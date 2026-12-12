import { buildReport } from './battleReport.js';
import { applyRouteBonus, createRoute, expireRoute, relay } from './route.js';
import {
  BLACKOUT_DURATION_MS,
  BLACKOUT_POWER_THRESHOLD,
  BRIEFING_DURATION_MS,
  ALL_ROLES, DRILL, DIFFICULTIES, type Difficulty,
  MAX_OVERCLOCK_LEVEL,
  MAX_PLAYERS,
  type ActionLog,
  type ActionLogType,
  type ActionType,
  type ActiveCrisis,
  type ControlColor,
  type GameAct,
  type GameRating,
  type GameSfxTriggerPayload,
  type ManualRule,
  type Player,
  type PlayerRole,
  type RoomState,
  type RuleBranchEvaluation,
  CONTROL_COLORS,
  type ControlItem,
  type DisruptType,
  VALID_ACTIONS_BY_CONTROL_TYPE,
} from '@starship/shared';
import { createInitialStats, RoomError, type RoomManager } from './roomManager.js';
import {
  ACTION_LABELS,
  CATEGORY_LABELS,
  COLOR_LABELS,
  CONTROL_TYPE_LABELS,
  corruptManualRule,
  createCalibrationCrisisData,
  createMatchPlan,
  describeStep,
  evaluateRuleCondition,
  expectedAction,
  generateMatchData,
  getRuleBranchLabel,
  randomInt,
  shufflePanelControls,
  type MatchPlan,
} from './ruleGenerator.js';
import {
  announceCode,
  createEmergencyRuntime,
  inputCode,
  setHold,
  startEmergency,
  startIgnition,
  tap,
  tickEmergency,
  type EmergencyHost,
  type EmergencyRuntime,
} from './engineEmergency.js';

const TICK_SIM_MS = 500;
const POWER_RECOVERY_PER_TICK = 1.5;
const NORMAL_WRONG_POWER_COST = 20;
const DOUBLE_WRONG_POWER_COST = 40;

/** Two taps on the same control within this window count as the manual's "连按 2 次". */
const DOUBLE_TAP_WINDOW_MS = 450;

/** Rating is based on the whole crew's mistakes, not just victory and final HP. */
export function computeRatingForRoom(room: RoomState, victory: boolean): GameRating {
  if (!victory) return 'F';

  let wrongOps = 0;
  let blackoutsCaused = 0;
  let emergenciesFailed = 0;

  for (const player of room.players) {
    const stats = player.stats;
    wrongOps += stats.wrongOps;
    blackoutsCaused += stats.blackoutsCaused;
    emergenciesFailed += stats.emergenciesFailed + stats.crewEmergenciesFailed;
  }
  // Timeouts are crew-wide events mirrored into every player's stats; take one
  // representative value to avoid triple-counting them.
  const crisisTimeouts = Math.max(...room.players.map((p) => p.stats.crisisTimeouts), 0);

  const penalties =
    wrongOps * 2 + blackoutsCaused * 4 + crisisTimeouts * 4 + emergenciesFailed * 5;
  // A/C contributions count toward S: a silent radar or an idle handbook is not a flawless run.
  const radar = room.players.find((player) => player.role === 'radar');
  const manual = room.players.find((player) => player.role === 'manual');
  const radarContributions =
    (radar?.stats.radarReports ?? 0) +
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
    emergenciesFailed === 0 &&
    room.shipHealth >= 95 &&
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
  /** Fixed plan for tests; drawn at random when omitted. */
  plan?: MatchPlan;
}

interface RoomRuntime {
  timer: NodeJS.Timeout | null;
  simNow: number;
  elapsedMs: number;
  briefingEndsAt: number | null;
  nextCrisisAt: number;
  nextSecondCrisisAt: number;
  plan: MatchPlan;
  /** How many planned disruptions, calibrations and directives have fired. */
  firedDisrupts: number;
  firedCalibrations: number;
  firedEmergencies: number;
  ignitionTriggered: boolean;
  corruptedRuleId: string | null;
  corruptedRuleSpawned: boolean;
  lastRuleId: string | null;
  /** Control and time of the operator's last lone tap, kept for double-tap merging. */
  pendingDoubleTap: { controlId: string; at: number } | null;
  emergency: EmergencyRuntime;
}

let seqCounter = 0;
function nextId(prefix: string): string {
  seqCounter += 1;
  return `${prefix}_${Date.now()}_${seqCounter}`;
}

export class GameEngine {
  private readonly runtimes = new Map<string, RoomRuntime>();
  private readonly timeScale: number;
  /** Draws the match plan; tests pass a fixed one. */
  private readonly planFactory: (difficulty: Difficulty) => MatchPlan;

  constructor(
    private readonly roomManager: RoomManager,
    private readonly callbacks: GameEngineCallbacks,
    options: GameEngineOptions = {},
  ) {
    const rawScale = options.timeScale ?? 1;
    this.timeScale = Number.isFinite(rawScale)
      ? Math.min(20, Math.max(1, rawScale))
      : 1;
    this.planFactory = options.plan ? () => options.plan! : createMatchPlan;
  }

  getRoomNow(roomId: string): number {
    const runtime = this.runtimes.get(roomId.trim().toUpperCase());
    return runtime ? runtime.simNow : Date.now();
  }

  getTimeScale(): number {
    return this.timeScale;
  }

  private drills = new Map<string, ReturnType<typeof setInterval>>();

  setDifficulty(roomId: string, clientId: string, difficulty: Difficulty) {
    const room = this.requireRoom(roomId);
    if (room.phase !== 'LOBBY' || typeof difficulty !== 'string' ||
        !Object.prototype.hasOwnProperty.call(DIFFICULTIES, difficulty)) return;
    if (!this.requirePlayer(room, clientId).isHost) throw new RoomError('NOT_HOST', '只有房主能改难度');
    if (room.difficulty === difficulty) return;
    room.difficulty = difficulty;
    room.remainingSec = DIFFICULTIES[difficulty].duration;
    for (const player of room.players) player.isReady = player.isBot;
    room.updatedAt = Date.now();
    this.callbacks.onStateChanged(room, room.updatedAt);
  }

  train(roomId: string, clientId: string, action: string, id?: string, step?: number) {
    const room = this.requireRoom(roomId);
    const player = this.requirePlayer(room, clientId);
    const t = room.training;
    if (action === 'begin' && room.phase === 'LOBBY') {
      if (!player.isHost) throw new RoomError('NOT_HOST', '只有房主能开始练习');
      this.beginDrill(room);
      return;
    }
    if (!t || id !== t.id) return;
    if (action === 'exit') return this.endDrill(room);
    if (t.completed || step !== t.step) return;
    const task = DRILL[t.step];
    if (task) {
      if (task.role !== player.role || action !== task.action) return;
      t.step++;
    } else if (action === 'down' && !t.holding.includes(player.role)) {
      t.holding.push(player.role);
    } else if (action === 'up') {
      t.holding = t.holding.filter(r => r !== player.role);
      this.holdStarts.delete(room.roomId);
    } else return;
    room.updatedAt = Date.now();
    this.callbacks.onStateChanged(room, room.updatedAt);
  }

  private holdStarts = new Map<string, number>();

  private beginDrill(room: RoomState) {
    room.phase = 'BRIEFING';
    const t: NonNullable<RoomState['training']> = {
      id: nextId('practice'), step: 0, holding: [], completed: false,
    };
    room.training = t;
    const start = Date.now();
    room.updatedAt = start;
    let sent = start;
    const assisted = new Set<Player['role']>();
    const timer = setInterval(() => {
      const now = Date.now();
      if (now - start >= 120000) return this.endDrill(room);
      if (t.completed) return;
      const task = DRILL[t.step];
      const automated = (role: Player['role']) =>
        !room.players.some(p => p.role === role && p.isConnected && !p.isBot);
      let changed = false;
      if (task && automated(task.role) && now - room.updatedAt >= (t.step < 4 ? 2300 : 950)) {
        t.step++;
        changed = true;
      } else if (!task) {
        for (const role of ALL_ROLES) {
          if (automated(role)) {
            assisted.add(role);
            if (!t.holding.includes(role)) {
              t.holding.push(role);
              changed = true;
            }
          } else if (assisted.delete(role)) {
            t.holding = t.holding.filter(r => r !== role);
            this.holdStarts.delete(room.roomId);
            changed = true;
          }
        }
        if (t.holding.length === 3) {
          const since = this.holdStarts.get(room.roomId) ?? now;
          this.holdStarts.set(room.roomId, since);
          if (now - since >= 2000) t.completed = changed = true;
        }
      }
      if (changed) room.updatedAt = now;
      if (changed || now - sent >= 500) {
        this.callbacks.onStateChanged(room, now);
        sent = now;
      }
    }, 100);
    this.drills.set(room.roomId, timer);
    this.callbacks.onStateChanged(room, start);
  }

  private endDrill(room: RoomState) {
    this.clearDrill(room.roomId);
    room.training = null;
    room.phase = 'LOBBY';
    room.updatedAt = Date.now();
    this.callbacks.onStateChanged(room, room.updatedAt);
  }

  private clearDrill(roomId: string) {
    clearInterval(this.drills.get(roomId));
    this.drills.delete(roomId);
    this.holdStarts.delete(roomId);
  }

  startGame(roomId: string, clientId: string, skipBriefing = false): RoomState {
    const room = this.requireRoom(roomId);
    if (room.phase !== 'LOBBY') {
      throw new RoomError('INVALID_PHASE', '现在不能开始游戏');
    }

    const caller = this.requirePlayer(room, clientId);
    if (!caller.isHost) {
      throw new RoomError('NOT_HOST', '只有房主能开始游戏');
    }
    if (room.players.length < MAX_PLAYERS) {
      throw new RoomError(
        'NOT_ENOUGH_PLAYERS',
        `还差 ${MAX_PLAYERS - room.players.length} 人才能起飞`,
      );
    }
    if (!room.players.every((player) => player.isReady && (player.isConnected || player.isBot))) {
      throw new RoomError('PLAYERS_NOT_READY', '还有队友没准备');
    }

    this.stopRoomTimer(room.roomId);

    const { panelControls, manualRules } = generateMatchData();
    const startNow = Date.now();

    room.act = 1;
    room.elapsedSec = 0;
    room.remainingSec = DIFFICULTIES[room.difficulty].duration;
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
    room.emergency = null;
    room.route = createRoute(nextId('route'));
    room.actionLogs = [];
    room.result = null;
    room.phase = skipBriefing ? 'PLAYING' : 'BRIEFING';
    room.briefingEndsAt = skipBriefing ? null : startNow + BRIEFING_DURATION_MS;
    room.briefingDismissedBy = [];
    room.updatedAt = startNow;

    for (const player of room.players) {
      player.isHoldingEmergency = false;
      player.stats = createInitialStats();
    }

    const runtime: RoomRuntime = {
      timer: null,
      simNow: startNow,
      elapsedMs: 0,
      briefingEndsAt: room.briefingEndsAt,
      nextCrisisAt: startNow,
      nextSecondCrisisAt: startNow + 6000,
      plan: this.planFactory(room.difficulty),
      firedDisrupts: 0,
      firedCalibrations: 0,
      firedEmergencies: 0,
      ignitionTriggered: false,
      corruptedRuleId: null,
      corruptedRuleSpawned: false,
      lastRuleId: null,
      pendingDoubleTap: null,
      emergency: createEmergencyRuntime(),
    };

    this.runtimes.set(room.roomId, runtime);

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
    runtime.nextCrisisAt = runtime.simNow + 1500;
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
      throw new RoomError('INVALID_PHASE', '现在不在赛前简报');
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
      throw new RoomError('ROLE_NOT_ALLOWED', '只有操作手 B 能操作控件');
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
    const now = performance.now();
    const pending = runtime.pendingDoubleTap;
    runtime.pendingDoubleTap = null;
    const candidate = actionType === 'tap' && wantsDoubleTap;
    if (candidate && pending?.controlId === controlId && now - pending.at <= DOUBLE_TAP_WINDOW_MS) {
      actionType = 'double_tap';
    } else {
      if (pending) {
        const held = room.panelControls.find(item => item.id === pending.controlId);
        if (held) this.judgeOperation(room, runtime, player, held, 'tap');
        if (room.phase !== 'PLAYING') return;
      }
      if (candidate) {
        runtime.pendingDoubleTap = { controlId, at: now };
        this.callbacks.onStateChanged(room, runtime.simNow);
        return;
      }
    }

    this.judgeOperation(room, runtime, player, control, actionType);
  }

  /** Settle a lone tap whose double-tap window has closed; called from the tick. */
  private settlePendingTap(room: RoomState, runtime: RoomRuntime): void {
    const pending = runtime.pendingDoubleTap;
    if (!pending || performance.now() - pending.at <= DOUBLE_TAP_WINDOW_MS) return;
    runtime.pendingDoubleTap = null;
    if (room.phase !== 'PLAYING') return;
    const control = room.panelControls.find((item) => item.id === pending.controlId);
    const operator = room.players.find((player) => player.role === 'operator');
    if (!control || !operator) return;
    this.judgeOperation(room, runtime, operator, control, 'tap');
  }

  /** Judge one operation on the console. A tap that might be half of a double
   *  tap reaches here only once it has been settled. */
  private judgeOperation(
    room: RoomState,
    runtime: RoomRuntime,
    player: Player,
    control: ControlItem,
    actionType: ActionType,
  ): void {
    // Each kind of control takes only its own actions.
    if (!VALID_ACTIONS_BY_CONTROL_TYPE[control.controlType].includes(actionType)) return;

    // A switch moves even when no fault asks for it.
    if (control.controlType === 'toggle') {
      control.state = actionType === 'toggle_on' ? 'on' : 'off';
    }

    const sequenceCrises = room.activeCrises
      .filter((crisis) => crisis.kind === 'sequence')
      .sort((a, b) => a.deadlineAt - b.deadlineAt);

    if (sequenceCrises.length === 0) {
      this.callbacks.onSfxTrigger(room.roomId, { type: 'click' });
      room.updatedAt = runtime.simNow;
      this.callbacks.onStateChanged(room, runtime.simNow);
      return;
    }

    const matchedCrisis = sequenceCrises.find((crisis) => {
      const expected = crisis.steps[crisis.currentStepIndex];
      return (
        expected !== undefined &&
        expected.controlId === control.id &&
        expectedAction(expected, control) === actionType
      );
    });

    if (matchedCrisis) {
      this.acceptStep(room, runtime, player, matchedCrisis, actionType);
      return;
    }

    this.rejectOperation(room, runtime, player, control, actionType, sequenceCrises[0]);
  }

  /** The operation matched the next step of a fault. */
  private acceptStep(
    room: RoomState,
    runtime: RoomRuntime,
    player: Player,
    crisis: ActiveCrisis,
    actionType: ActionType,
  ): void {
    player.stats.correctOps += 1;
    crisis.currentStepIndex += 1;
    // Doing the first step right proves the crew knows about the fault.
    crisis.reported = true;
    const stepIndex = crisis.currentStepIndex;
    const stepDone = crisis.steps[stepIndex - 1];
    const manualPlayer = room.players.find((item) => item.role === 'manual');
    if (manualPlayer) manualPlayer.stats.manualLookups += 1;
    room.lastOperationFeedback = {
      feedbackId: nextId('feedback'),
      controlId: stepDone.controlId,
      crisisId: crisis.crisisId,
      callSign: crisis.callSign,
      correct: true,
      stepIndex,
      totalSteps: crisis.steps.length,
      at: runtime.simNow,
    };
    this.appendLog(
      room,
      runtime,
      'OP_CORRECT',
      player,
      `${crisis.callSign} 第 ${stepIndex}/${crisis.steps.length} 步 · ${describeStep(stepDone)}`,
    );
    if (stepIndex < crisis.steps.length) {
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'click',
        message: `✅ ${crisis.callSign} 第 ${stepIndex} 步完成，继续下一步！`,
      });
    } else {
      room.activeCrises = room.activeCrises.filter((item) => item.crisisId !== crisis.crisisId);
      this.appendLog(
        room,
        runtime,
        'CRISIS_RESOLVED',
        player,
        `${crisis.callSign} ${CATEGORY_LABELS[crisis.category]} ${crisis.ruleTitle} 已排除`,
      );
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'click',
        message: `🔧 ${crisis.callSign} 故障已排除！`,
      });
      this.applyCleanSolveCombo(room, runtime, player);
      if (room.activeCrises.length === 0) {
        runtime.nextCrisisAt = runtime.simNow + randomInt(1500, 3500);
      }
    }

    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  /** The operation was not what any fault was waiting for. */
  private rejectOperation(
    room: RoomState,
    runtime: RoomRuntime,
    player: Player,
    control: ControlItem,
    actionType: ActionType,
    wrongTarget: ActiveCrisis | undefined,
  ): void {
    player.stats.wrongOps += 1;
    room.comboCount = 0;
    room.lastOperationFeedback = {
      feedbackId: nextId('feedback'),
      controlId: control.id,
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
    const WRONG_OP_HEALTH_COST = DIFFICULTIES[room.difficulty].damage;
    room.shipHealth = Math.max(0, room.shipHealth - WRONG_OP_HEALTH_COST);

    this.appendLog(
      room,
      runtime,
      'OP_WRONG',
      player,
      `误操作：${COLOR_LABELS[control.color]}${CONTROL_TYPE_LABELS[control.controlType]} ${ACTION_LABELS[actionType]}，电力 -${powerCost}，船体 -${WRONG_OP_HEALTH_COST}`,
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
        `电力低于 ${BLACKOUT_POWER_THRESHOLD}%，C 的手册黑屏 3 秒`,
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
      throw new RoomError('ROLE_NOT_ALLOWED', '只有雷达员 A 能去噪');
    }
    if (room.radarNoiseLevel <= 0) {
      return;
    }

    room.radarNoiseLevel = Math.max(0, room.radarNoiseLevel - 25);
    player.stats.radarDenoise += 1;
    if (room.radarNoiseLevel === 0) {
      if (room.activeDisrupt?.type === 'RADAR_GLITCH' || room.activeDisrupt?.type === 'STATIC') {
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
      throw new RoomError('INVALID_PHASE', '现在不能使用紧急稳压');
    }

    const player = this.requirePlayer(room, clientId);
    if (player.role !== 'radar') {
      throw new RoomError('ROLE_NOT_ALLOWED', '只有雷达员 A 能稳压');
    }
    if (
      room.radarStabilizeCooldownUntil !== null &&
      runtime.simNow < room.radarStabilizeCooldownUntil
    ) {
      throw new RoomError('SKILL_COOLDOWN', '紧急稳压冷却中');
    }
    if (room.sharedPower < 20) {
      throw new RoomError('LOW_POWER', '电力不足 20%，无法稳压');
    }
    if (room.activeCrises.length === 0) {
      throw new RoomError('NO_ACTIVE_CRISIS', '当前没有故障');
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
      '紧急稳压：故障倒计时 +4 秒，电力 -20%',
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
      throw new RoomError('ROLE_NOT_ALLOWED', '只有手册员 C 能手摇发电');
    }
    if (room.manualBlackoutUntil === null || runtime.simNow >= room.manualBlackoutUntil) {
      return;
    }

    room.manualBlackoutUntil -= 600;
    room.sharedPower = Math.min(100, Number((room.sharedPower + 4).toFixed(1)));
    player.stats.manualCranks += 1;

    if (room.manualBlackoutUntil <= runtime.simNow) {
      room.manualBlackoutUntil = null;
      this.appendLog(room, runtime, 'MANUAL_CRANK', player, '手摇发电，手册恢复供电');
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
      throw new RoomError('ROLE_NOT_ALLOWED', '只有操作手 B 能调压');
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

  handleEmergencyHoldStart(roomId: string, clientId: string): void {
    this.setEmergencyHold(roomId, clientId, true);
  }

  handleEmergencyHoldEnd(roomId: string, clientId: string): void {
    this.setEmergencyHold(roomId, clientId, false);
  }

  private setEmergencyHold(roomId: string, clientId: string, down: boolean): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    const player = this.requirePlayer(room, clientId);
    // A release always lands, so nobody is left holding a button the match has forgotten.
    if (!runtime || room.phase !== 'PLAYING' || !room.emergency) {
      player.isHoldingEmergency = false;
      return;
    }
    // A complete hold can end between simulation ticks.
    if (!down && player.isHoldingEmergency && !this.advanceEmergency(room, runtime)) return;
    setHold(room, this.emergencyHost(room, runtime), runtime.emergency, player.role, player.clientId, down);
    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  handleRoute(roomId: string, clientId: string, id: string, step: number, choice: number, automated = false) {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(roomId);
    const route = room.route;
    if (!runtime || room.phase !== 'PLAYING' || !route || route.id !== id || route.passes.length !== step) return;
    const player = this.requirePlayer(room, clientId);
    if (!relay(route, player, room.elapsedSec, choice, automated)) return;
    const correct = route.passes.length > step;
    this.appendLog(room, runtime, 'ROUTE', player,
      correct ? `${route.name} · 第 ${step + 1} 棒送出「${route.signal}」` : '航线误选，接力时间 -2 秒');
    if (route.status === 'complete') {
      this.callbacks.onSfxTrigger(roomId, { type: 'sync_ok', message: `接力完成！接下来 ${route.charges} 个故障各延长 ${route.seconds} 秒` });
    }
    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  handleEmergencyTap(roomId: string, clientId: string): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING' || !room.emergency) return;
    const player = this.requirePlayer(room, clientId);
    tap(room, this.emergencyHost(room, runtime), player.role, player.clientId);
    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  handleEmergencyCodeInput(roomId: string, clientId: string, colour: ControlColor): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING' || !room.emergency) return;
    const player = this.requirePlayer(room, clientId);
    if (!CONTROL_COLORS.includes(colour)) {
      throw new RoomError('INVALID_PAYLOAD', '无效的密钥颜色');
    }
    inputCode(
      room,
      this.emergencyHost(room, runtime),
      runtime.emergency,
      player.role,
      player.clientId,
      colour,
    );
    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  handleEmergencyAnnounceCode(roomId: string, clientId: string): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING' || !room.emergency) return;
    const player = this.requirePlayer(room, clientId);
    announceCode(room, this.emergencyHost(room, runtime), player.role);
    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  /** Radar A tells the crew which fault is on the board. Until then the handbook
   *  shows no active line for it. */
  handleRadarReport(roomId: string, clientId: string, crisisId: string): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING') return;
    const player = this.requirePlayer(room, clientId);
    if (room.radarNoiseLevel > 0) return;
    if (player.role !== 'radar') {
      throw new RoomError('ROLE_NOT_ALLOWED', '只有雷达员 A 能通报');
    }
    const crisis = room.activeCrises.find((item) => item.crisisId === crisisId);
    if (!crisis || crisis.kind !== 'sequence' || crisis.reported) return;

    crisis.reported = true;
    player.stats.radarReports += 1;
    this.appendLog(
      room,
      runtime,
      'RADAR_REPORT',
      player,
      `${crisis.callSign} 已通报：${CATEGORY_LABELS[crisis.category]} ${crisis.ruleTitle}`,
    );
    this.callbacks.onSfxTrigger(room.roomId, { type: 'click', message: '📡 故障已通报' });
    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  /** The handbook was tampered with: radar A broadcasts the true first step. */
  handleRadarCorrection(roomId: string, clientId: string, crisisId: string): void {
    const room = this.requireRoom(roomId);
    const runtime = this.runtimes.get(room.roomId);
    if (!runtime || room.phase !== 'PLAYING') return;
    const player = this.requirePlayer(room, clientId);
    if (room.radarNoiseLevel > 0) return;
    if (player.role !== 'radar') {
      throw new RoomError('ROLE_NOT_ALLOWED', '只有雷达员 A 能广播校正');
    }
    const crisis = room.activeCrises.find((item) => item.crisisId === crisisId);
    const rule = room.manualRules.find((item) => item.ruleId === crisis?.ruleId);
    if (!crisis || crisis.kind !== 'sequence' || crisis.corrected || !rule?.isCorrupted) return;
    if (crisis.currentStepIndex !== 0) return;

    crisis.reported = true;
    crisis.corrected = true;
    player.stats.radarCorrections += 1;
    this.appendLog(
      room,
      runtime,
      'RADAR_CORRECTION',
      player,
      `广播校正：${CATEGORY_LABELS[crisis.category]} ${crisis.ruleTitle}，第 1 步是 ${describeStep(crisis.steps[0])}`,
    );
    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message: `📡 手册校正！${crisis.callSign} 真实第 1 步：${describeStep(crisis.steps[0])}`,
    });
    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  /** A player who has gone offline is no longer holding anything. */
  handlePlayerDisconnect(room: RoomState): void {
    for (const player of room.players) {
      if (!player.isBot && !player.isConnected) player.isHoldingEmergency = false;
    }
  }

  rematch(roomId: string, clientId: string, rotateRoles = true, quick = false): RoomState {
    const room = this.requireRoom(roomId);
    if (room.phase !== 'RESULT') {
      throw new RoomError('INVALID_PHASE', '结算后才能再来一局');
    }

    const caller = this.requirePlayer(room, clientId);
    if (!caller.isHost) {
      throw new RoomError('NOT_HOST', '只有房主能开始新一局');
    }

    this.stopRoomTimer(room.roomId);
    this.runtimes.delete(room.roomId);

    const restart = quick && room.players.length === MAX_PLAYERS &&
      room.players.every(player => player.isBot || player.isConnected);
    if (rotateRoles) {
      this.roomManager.rotateRoles(room);
    }

    const now = Date.now();
    room.route = null;
    room.phase = 'LOBBY';
    room.briefingEndsAt = null;
    room.briefingDismissedBy = [];
    room.act = 1;
    room.elapsedSec = 0;
    room.remainingSec = DIFFICULTIES[room.difficulty].duration;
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
    room.emergency = null;
    room.actionLogs = [];
    room.result = null;
    room.updatedAt = now;

    for (const player of room.players) {
      player.isHoldingEmergency = false;
      player.isReady = restart || player.isBot;
      player.stats = createInitialStats();
    }

    if (restart) return this.startGame(room.roomId, clientId);
    this.callbacks.onStateChanged(room, now);
    return room;
  }

  stopAll(): void {
    for (const id of this.drills.keys()) this.clearDrill(id);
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
    // Judging the last tap can already have ended this match.
    if (room.result) return;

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
    if (room.route) expireRoute(room.route, room.elapsedSec);
    room.remainingSec = Math.max(0, DIFFICULTIES[room.difficulty].duration - room.elapsedSec);
    if (room.activeDisrupt?.type !== 'LOW_POWER') {
      room.sharedPower = Math.min(100, Number((room.sharedPower + POWER_RECOVERY_PER_TICK).toFixed(1)));
    }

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

    const nextAct = this.computeAct(runtime, room.elapsedSec);
    if (nextAct !== room.act) {
      room.act = nextAct;
      const actMessages: Record<GameAct, string> = {
        1: '第 1 幕：点火磨合',
        2: '☄️ 第 2 幕：小行星带！条件规则与盲调校准来袭',
        3: room.difficulty === 'easy' ? '第 3 幕 · 注意连续操作的顺序' : '⚠️ 第 3 幕：信任危机！真假手册与并发警报',
        4: '🔥 第 4 幕：曲速跃迁！极限并发抢修',
      };
      this.callbacks.onSfxTrigger(room.roomId, {
        type: 'alarm',
        message: actMessages[nextAct],
      });
    }


    // ---- Timed events, each at a time drawn for this match ----
    // Disruptions: none in the first act, then a few spread over the rest.
    const plannedDisrupt = runtime.plan.disrupts[runtime.firedDisrupts];
    if (plannedDisrupt && room.elapsedSec >= plannedDisrupt.atSec) {
      runtime.firedDisrupts += 1;
      this.runDisrupt(room, runtime, plannedDisrupt.type);
    }

    // Blind calibration: the radar reads the target zone, the operator turns the valve.
    const plannedCalibration = runtime.plan.calibrationAt[runtime.firedCalibrations];
    const hasCalibration = room.activeCrises.some((c) => c.kind === 'calibration');
    if (
      plannedCalibration !== undefined &&
      room.elapsedSec >= plannedCalibration &&
      !hasCalibration &&
      room.activeCrises.length < DIFFICULTIES[room.difficulty].cap
    ) {
      runtime.firedCalibrations += 1;
      this.spawnCalibrationCrisis(room, runtime);
    }

    // Emergency directives: someone gets a side job while the faults keep ticking.
    const plannedEmergency = runtime.plan.emergencies[runtime.firedEmergencies];
    if (plannedEmergency && room.elapsedSec >= plannedEmergency.atSec && !room.emergency) {
      runtime.firedEmergencies += 1;
      startEmergency(
        room,
        this.emergencyHost(room, runtime),
        plannedEmergency.kind,
        plannedEmergency.targetRole,
        plannedEmergency.holderRole,
      );
    }

    if (room.emergency && !this.advanceEmergency(room, runtime)) return;

    if (room.phase === 'PLAYING') {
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
          '盲调校准完成',
        );
        this.callbacks.onSfxTrigger(room.roomId, {
          type: 'sync_ok',
          message: '🎯 曲速压力盲调校准完成！',
        });
        this.applyCleanSolveCombo(room, runtime, operator);
        if (room.activeCrises.length === 0) {
          runtime.nextCrisisAt = runtime.simNow + randomInt(1000, 3000);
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
            `${c.ruleTitle} 超时未修，船体 -${c.damageOnFail}`,
          );
        }
        if (room.activeCrises.length === 0) {
          runtime.nextCrisisAt = runtime.simNow + randomInt(1000, 3000);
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

      // 3. The final ignition opens once the last act is under way and the board is clear,
      //    or at its planned time, whichever comes first.
      const ignitionReady =
        !runtime.ignitionTriggered &&
        !room.emergency &&
        (room.elapsedSec >= runtime.plan.ignitionAtSec ||
          (room.act === 4 && room.activeCrises.length === 0 && room.elapsedSec >= runtime.plan.actStarts[2]));
      if (ignitionReady) {
        runtime.ignitionTriggered = true;
        startIgnition(room, this.emergencyHost(room, runtime));
      } else {
        // 4. Increase concurrency in later acts, up to the room's difficulty cap.
        const allowDual = room.act >= (room.difficulty === 'crazy' ? 2 : 3)
          && room.activeCrises.length < DIFFICULTIES[room.difficulty].cap;
        if (room.activeCrises.length === 0 && runtime.simNow >= runtime.nextCrisisAt) {
          this.spawnSequenceCrisis(room, runtime);
          runtime.nextSecondCrisisAt = runtime.simNow + randomInt(3500, 6500);
        } else if (
          allowDual &&
          room.activeCrises.length > 0 &&
          runtime.simNow >= runtime.nextSecondCrisisAt
        ) {
          this.spawnSequenceCrisis(room, runtime);
          runtime.nextSecondCrisisAt = runtime.simNow + (room.difficulty === 'crazy' ? 4000 : randomInt(6000, 9000));
        }
      }
    }

    if (room.elapsedSec >= DIFFICULTIES[room.difficulty].duration && room.emergency?.kind !== 'IGNITION') {
      this.finishGame(room, runtime, false, 'WARP_TIMEOUT');
      return;
    }

    // During the finale the HUD counts down the ignition window, not the match.
    if (room.emergency?.kind === 'IGNITION') {
      room.remainingSec = Math.max(
        0,
        Math.ceil((room.emergency.deadlineAt - runtime.simNow) / 1000),
      );
    }

    room.updatedAt = runtime.simNow;
    this.callbacks.onStateChanged(room, runtime.simNow);
  }

  /** The small set of room actions the directive module is allowed to take. */
  private emergencyHost(room: RoomState, runtime: RoomRuntime): EmergencyHost {
    return {
      simNow: runtime.simNow,
      holdNow: performance.now() * this.timeScale,
      log: (type, detail, actorId) =>
        this.appendLog(room, runtime, type, room.players.find((p) => p.clientId === actorId), detail),
      announce: (message, targetRole) => this.announceTo(room, message, targetRole),
      damage: (amount) => {
        room.shipHealth = Math.max(0, Number((room.shipHealth - amount).toFixed(1)));
        if (room.shipHealth > 0) return true;
        this.finishGame(room, runtime, false, 'SHIP_EXPLODED');
        return false;
      },
      close: () => {
        room.emergency = null;
        for (const player of room.players) player.isHoldingEmergency = false;
        runtime.emergency.allHeldSince = null;
      },
      reward: () => {
        room.shipHealth = Math.min(100, room.shipHealth + 3);
        room.sharedPower = Math.min(100, Number((room.sharedPower + 15).toFixed(1)));
      },
    };
  }

  /** Run the current directive on for one tick. Returns false when the match has ended. */
  private advanceEmergency(room: RoomState, runtime: RoomRuntime): boolean {
    const outcome = tickEmergency(room, this.emergencyHost(room, runtime), runtime.emergency);
    if (outcome === 'ignited') {
      this.finishGame(room, runtime, true, 'WARP_SUCCESS');
      return false;
    }
    if (outcome === 'ignition_failed') {
      this.finishGame(room, runtime, false, 'IGNITION_FAILED');
      return false;
    }
    return outcome === 'running';
  }

  /** A message for everyone, or for one role only. */
  private announceTo(room: RoomState, message: string, targetRole?: PlayerRole): void {
    this.callbacks.onSfxTrigger(room.roomId, { type: 'alarm', message, targetRole });
  }

  /** Act boundaries are drawn per match, so the story beats do not fall at the same second. */
  private computeAct(runtime: RoomRuntime, elapsedSec: number): GameAct {
    const [act2, act3, act4] = runtime.plan.actStarts;
    if (elapsedSec < act2) return 1;
    if (elapsedSec < act3) return 2;
    if (elapsedSec < act4) return 3;
    return 4;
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
      `${room.comboCount} 连击，超频 Lv.${room.overclockLevel}：船体 +${healthGain}%，电力 +${powerGain}%`,
    );
    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'sync_ok',
      message: `🔥 连击 x${room.comboCount} 触发超频 Lv.${room.overclockLevel}！船体 +${healthGain}%，电力 +${powerGain}%！`,
    });
  }

  private spawnSequenceCrisis(room: RoomState, runtime: RoomRuntime): void {
    const actIndex = room.act - 1;
    const stepTarget = runtime.plan.crisisSteps[actIndex];
    // Overclock levels each buy one more second on every new fault.
    const timeoutMs =
      runtime.plan.crisisTimeoutMs[actIndex] + room.overclockLevel * 1000;
    const damageOnFail = room.act === 4 ? 25 : 20;

    const activeRuleIds = new Set(room.activeCrises.map((c) => c.ruleId));
    let chosenRule: ManualRule | undefined;

    // Once the handbook has been tampered with, the tampered line is likely to
    // come up next, so the crew actually has to deal with it.
    if (
      !runtime.corruptedRuleSpawned &&
      runtime.corruptedRuleId &&
      !activeRuleIds.has(runtime.corruptedRuleId) &&
      Math.random() < 0.6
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

    const callSign = (['ALPHA', 'BRAVO', 'CHARLIE'] as const).find(
      sign => !room.activeCrises.some(crisis => crisis.callSign === sign),
    )!;
    const crisis: ActiveCrisis = {
      crisisId: nextId('crisis'),
      callSign,
      kind: 'sequence',
      reported: false,
      corrected: false,
      ruleId: chosenRule.ruleId,
      ruleNumber: chosenRule.ruleNumber,
      ruleTitle: chosenRule.title,
      category: chosenRule.category,
      visualCue: chosenRule.visualCue,
      steps: resolvedSteps,
      currentStepIndex: 0,
      startedAt: runtime.simNow,
      deadlineAt: runtime.simNow + timeoutMs - (room.activeDisrupt?.type === 'ZERO_G' ? 2000 : 0),
      damageOnFail,
      branch,
    };

    applyRouteBonus(room.route, crisis);
    room.activeCrises.push(crisis);
    this.appendLog(
      room,
      runtime,
      'CRISIS_SPAWNED',
      undefined,
      `第 ${room.act} 幕出现 ${callSign}：${CATEGORY_LABELS[chosenRule.category]} ${chosenRule.title}（${resolvedSteps.length} 步）`,
    );
  }

  private spawnCalibrationCrisis(room: RoomState, runtime: RoomRuntime): void {
    const calibration = createCalibrationCrisisData();
    const callSign = (['ALPHA', 'BRAVO', 'CHARLIE'] as const).find(
      sign => !room.activeCrises.some(crisis => crisis.callSign === sign),
    )!;
    const crisis: ActiveCrisis = {
      crisisId: nextId('cal'),
      callSign,
      kind: 'calibration',
      reported: true,
      corrected: false,
      ruleId: 'calibration',
      ruleNumber: 0,
      ruleTitle: '曲速压力盲调',
      category: 'engine',
      visualCue: {
        icon: 'ring',
        waveColor: 'teal',
        gaugeLabel: 'PRESSURE SYNC',
        gaugeLevel: 'high',
      },
      steps: [],
      currentStepIndex: 0,
      startedAt: runtime.simNow,
      deadlineAt: runtime.simNow + (room.activeDisrupt?.type === 'ZERO_G' ? 16000 : 18000),
      damageOnFail: 20,
      calibration,
    };

    applyRouteBonus(room.route, crisis);
    room.activeCrises.push(crisis);
    this.appendLog(
      room,
      runtime,
      'CRISIS_SPAWNED',
      undefined,
      `${callSign} 盲调校准开始（目标区间 ${calibration.targetMin}–${calibration.targetMax}）`,
    );
    this.callbacks.onSfxTrigger(room.roomId, {
      type: 'alarm',
      message: `🎛️ ${callSign} 紧急盲调校准！雷达员快指挥操作手左右调压！`,
    });
  }

  /** Carry out one disruption of the given kind. Each kind of sabotage hurts a different crew member. */
  private runDisrupt(room: RoomState, runtime: RoomRuntime, type: DisruptType): void {
    switch (type) {
      case 'ZERO_G':
      case 'STATIC':
      case 'LOW_POWER': {
        const label = {
          ZERO_G: '失重 · 新故障限时缩短 2 秒',
          STATIC: '通讯干扰 · 雷达员连点去噪',
          LOW_POWER: '供电不足 · 电力 -15，停充 8 秒',
        }[type];
        if (type === 'STATIC') room.radarNoiseLevel = Math.max(50, room.radarNoiseLevel);
        if (type === 'LOW_POWER') room.sharedPower = Math.max(0, room.sharedPower - 15);
        room.activeDisrupt = {
          type, label, description: label, startedAt: runtime.simNow,
          expiresAt: runtime.simNow + 8000,
        };
        this.appendLog(room, runtime, 'DISRUPT_TRIGGERED', undefined, label);
        this.announceTo(room, label);
        return;
      }
      case 'SHUFFLE_PANEL': {
        room.panelControls = shufflePanelControls(room.panelControls);
        room.panelLayoutVersion += 1;
        const version = room.panelLayoutVersion;
        room.activeDisrupt = {
          type: 'SHUFFLE_PANEL',
          label: `操作台洗牌 · V${version}`,
          description: `操作台已重排（V${version}），持续到本局结束。涉及按键区颜色的条件，请重新问 B。`,
          startedAt: runtime.simNow,
          expiresAt: null,
        };
        this.appendLog(room, runtime, 'DISRUPT_TRIGGERED', undefined, `AI 打乱操作台（布局 V${version}）`);
        this.announceTo(room, `🔀 警告：操作面板配色已打乱，布局 V${version}！请重新确认按键区颜色！`);
        return;
      }
      case 'DOUBLE_POWER_COST': {
        const durationMs = randomInt(12000, 22000);
        room.activeDisrupt = {
          type: 'DOUBLE_POWER_COST',
          label: '耗电翻倍',
          description: '按错控件耗电翻倍。',
          startedAt: runtime.simNow,
          expiresAt: runtime.simNow + durationMs,
        };
        this.appendLog(room, runtime, 'DISRUPT_TRIGGERED', undefined, 'AI 使误操作耗电翻倍');
        this.announceTo(room, '⚡ 警告：接下来一段时间误操作耗电翻倍！');
        return;
      }
      case 'RADAR_GLITCH': {
        // 75 needs three presses to clear; 100 needs four. Noise now blocks
        // reporting and correction, so A has to choose what to clear first.
        const strength = Math.random() < 0.35 ? 75 : 100;
        room.radarNoiseLevel = Math.max(room.radarNoiseLevel, strength);
        room.activeDisrupt = {
          type: 'RADAR_GLITCH',
          label: '雷达雪花',
          description: '雷达员需去噪 3–4 次恢复视野，期间无法通报或校正。',
          startedAt: runtime.simNow,
          expiresAt: null,
        };
        this.appendLog(room, runtime, 'DISRUPT_TRIGGERED', undefined, 'AI 干扰雷达（雪花）');
        this.announceTo(room, '📡 警告：雷达信号被雪花干扰遮蔽，快连点去噪！', 'radar');
        return;
      }
      case 'FAKE_MANUAL_RULE': {
        this.tamperManualRule(room, runtime);
        return;
      }
    }
  }

  /** The ship's AI rewrites one line of the handbook. Only the radar is told. */
  private tamperManualRule(room: RoomState, runtime: RoomRuntime): void {
    const activeIds = new Set(room.activeCrises.map((c) => c.ruleId));
    // Prefer a clean two-step line that is not on the board right now.
    const cleanTwoStep = room.manualRules.filter(
      (rule) => rule.steps.length >= 2 && !rule.condition && !rule.isCorrupted && !activeIds.has(rule.ruleId),
    );
    const fallback = room.manualRules.filter((rule) => !rule.isCorrupted && !activeIds.has(rule.ruleId));
    const untouched = room.manualRules.filter((rule) => !rule.isCorrupted);
    const pool = cleanTwoStep.length > 0 ? cleanTwoStep : fallback.length > 0 ? fallback : untouched;
    if (pool.length === 0) return;

    const targetRule = pool[Math.floor(Math.random() * pool.length)];
    const { corruptedSteps, alertMessage } = corruptManualRule(targetRule, room.panelControls);
    targetRule.isCorrupted = true;
    targetRule.corruptedSteps = corruptedSteps;
    runtime.corruptedRuleId = targetRule.ruleId;
    runtime.corruptedRuleSpawned = false;

    room.activeDisrupt = {
      type: 'FAKE_MANUAL_RULE',
      label: '假手册篡改',
      description: `AI 已篡改【${CATEGORY_LABELS[targetRule.category]} · ${targetRule.title}】手册，只有雷达知情。`,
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
      `AI 篡改 ${targetRule.title} 手册，只有雷达知情`,
    );
    // Only the radar is told, so the manual reader is genuinely fooled.
    this.announceTo(room, '🕵️ 雷达绝密密报：AI 已暗中篡改手册，记下真实步骤，等故障出现时广播校正！', 'radar');
  }

  private finishGame(
    room: RoomState,
    runtime: RoomRuntime,
    victory: boolean,
    reason: 'WARP_SUCCESS' | 'SHIP_EXPLODED' | 'WARP_TIMEOUT' | 'IGNITION_FAILED',
  ): void {
    this.stopRoomTimer(room.roomId);
    room.emergency = null;
    for (const player of room.players) player.isHoldingEmergency = false;

    if (room.route?.status === 'active') room.route.status = 'interrupted';
    room.winStreak = victory ? room.winStreak + 1 : 0;
    room.phase = 'RESULT';
    room.activeCrises = [];
    room.manualBlackoutUntil = null;
    room.radarNoiseLevel = 0;
    room.updatedAt = runtime.simNow;

    const rating = computeRatingForRoom(room, victory);
    const reasonText =
      reason === 'WARP_SUCCESS'
        ? '拼夕夕号完成曲速跃迁'
        : reason === 'SHIP_EXPLODED'
          ? '船体归零，拼夕夕号解体'
          : reason === 'IGNITION_FAILED'
            ? '点火失败，引擎熄火'
            : '点火超时，没能进入跃迁';

    const outcome = {
      victory,
      reason: reasonText,
      rating,
      finalHealth: room.shipHealth,
      elapsedSec: room.elapsedSec,
    };
    room.result = { ...outcome, report: buildReport(room.players, outcome) };

    this.appendLog(room, runtime, 'GAME_END', undefined, `${reasonText}（评级 ${rating}）`);
    this.callbacks.onSfxTrigger(room.roomId, {
      type: victory ? 'victory' : 'explosion',
      message: reasonText,
    });
    this.callbacks.onStateChanged(room, runtime.simNow);
    this.callbacks.onGameEnded?.(room);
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
      shipHealth: room.shipHealth,
      actorClientId: actor?.clientId,
      actorName: actor?.name,
      actorRole: actor?.role,
      detail,
    };
    room.actionLogs.push(entry);
  }

  disposeRoom(roomId: string): void {
    this.clearDrill(roomId);
    this.stopRoomTimer(roomId);
    this.runtimes.delete(roomId);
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
      throw new RoomError('PLAYER_NOT_FOUND', '你不在这个房间');
    }
    return player;
  }
}
