import {
  VALID_ACTIONS_BY_CONTROL_TYPE,
  type Player,
  type GameSfxTriggerPayload,
  type PlayerRole,
  type RoomState,
} from '@starship/shared';
import type { GameEngine } from './gameEngine.js';
import type { RoomManager } from './roomManager.js';
import {
  ACTION_LABELS,
  CATEGORY_LABELS,
  COLOR_LABELS,
  CONTROL_TYPE_LABELS,
  describeCue,
} from './ruleGenerator.js';

export interface BotSimulatorOptions {
  canOperate?: (room: RoomState, crisisId: string) => boolean;
  timeScale?: number;
  mistakeProbability?: number;
}

interface BotRoomTracker {
  timers: Set<NodeJS.Timeout>;
  announcedRadarCrisisIds: Set<string>;
  announcedRadarAlertIds: Set<string>;
  announcedRadarCorrectionKeys: Set<string>;
  announcedCalibrationHint: string | null;
  announcedManualStepKey: string | null;
  announcedBlackoutUntil: number | null;
  scheduledDenoise: boolean;
  scheduledCrank: boolean;
  scheduledCalibrateKey: string | null;
  scheduledOperatorStepKey: string | null;
  scheduledEmergencyKey: string | null;
  scheduledEmergencyActionKey: string | null;
}

export class BotSimulator {
  private readonly canOperate: BotSimulatorOptions['canOperate'];
  private readonly trackers = new Map<string, BotRoomTracker>();
  private readonly timeScale: number;
  private readonly mistakeProbability: number;

  constructor(
    private readonly roomManager: RoomManager,
    private readonly gameEngine: GameEngine,
    private readonly emitSfx: (
      roomId: string,
      payload: GameSfxTriggerPayload,
      targetRole?: PlayerRole,
    ) => void,
    options: BotSimulatorOptions = {},
  ) {
    this.canOperate = options.canOperate;
    const rawScale = options.timeScale ?? 1;
    this.timeScale = Number.isFinite(rawScale) ? Math.min(20, Math.max(1, rawScale)) : 1;
    this.mistakeProbability = options.mistakeProbability ?? 0.15;
  }

  private readonly substitutes = new WeakSet<RoomState['players'][number]>();

  substitute(room: RoomState, player: RoomState['players'][number]): void {
    this.substitutes.add(player);
    this.onRoomStateChanged(room);
  }

  resumeHuman(room: RoomState, player: RoomState['players'][number]): void {
    if (!this.substitutes.delete(player)) return;
    // Cancel delayed inputs before the human regains control. Other bots reschedule next tick.
    this.cleanupRoom(room.roomId);
    player.isHoldingEmergency = false;
  }

  onRoomStateChanged(room: RoomState): void {
    if (room.phase === 'LOBBY' || room.phase === 'RESULT') {
      this.cleanupRoom(room.roomId);
      return;
    }

    const bots = room.players.filter((player) => player.isBot || (!player.isConnected && this.substitutes.has(player)));
    if (bots.length === 0) {
      return;
    }

    const tracker = this.getOrCreateTracker(room.roomId);

    if (room.emergency) {
      this.handleEmergency(room, bots, tracker);
    }

    if (room.phase !== 'PLAYING') {
      return;
    }

    const route = room.route;
    if (route?.status === 'active') {
      const step = route.passes.length;
      const leg = route.legs[step];
      const pilot = bots.find(bot => bot.role === leg.role);
      if (pilot && room.elapsedSec > (route.passes[step - 1]?.at ?? 0)) {
        this.gameEngine.handleRoute(room.roomId, pilot.clientId, route.id, step, leg.inputs.indexOf(route.signal), true);
        return;
      }
    }

    const sequenceCrises = room.activeCrises
      .filter((c) => c.kind === 'sequence')
      .sort((a, b) => a.deadlineAt - b.deadlineAt);
    const primarySeq = sequenceCrises[0];
    const calCrisis = room.activeCrises.find((c) => c.kind === 'calibration' && c.calibration);

    for (const bot of bots) {
      if (bot.role === 'radar') {
        // 1. Clear radar snow noise
        if (room.radarNoiseLevel > 0 && !tracker.scheduledDenoise) {
          tracker.scheduledDenoise = true;
          this.schedule(tracker, this.scaleDelay(450, 35), () => {
            tracker.scheduledDenoise = false;
            const liveRoom = this.roomManager.getRoom(room.roomId);
            if (!liveRoom || liveRoom.phase !== 'PLAYING' || liveRoom.radarNoiseLevel <= 0) {
              return;
            }
            try {
              this.gameEngine.handleRadarDenoise(liveRoom.roomId, bot.clientId);
            } catch {
              // ignore
            }
          });
        }

        // 2. Report new sequence crises: until the radar reports one, the
            //    handbook shows nothing active for it. This is the radar's job.
        for (const crisis of sequenceCrises) {
          if (!room.radarNoiseLevel && !tracker.announcedRadarCrisisIds.has(crisis.crisisId)) {
            tracker.announcedRadarCrisisIds.add(crisis.crisisId);
            // Tampered line: tell the crew the true first step instead of the handbook's.
            const correction = crisis.corrected ? null : this.needsCorrection(room, crisis);
            const cue = crisis.visualCue;
            const branchLabel = crisis.branch
              ? `｜分支锁定：${crisis.branch.label}`
              : '';
            this.schedule(tracker, this.scaleDelay(600, 40), () => {
              const liveRoom = this.roomManager.getRoom(room.roomId);
              if (
                !liveRoom ||
                liveRoom.phase !== 'PLAYING' ||
                !liveRoom.activeCrises.some((c) => c.crisisId === crisis.crisisId)
              ) {
                return;
              }
              if (liveRoom.radarNoiseLevel) {
                tracker.announcedRadarCrisisIds.delete(crisis.crisisId);
                return;
              }
              if (correction) {
                this.gameEngine.handleRadarCorrection(room.roomId, bot.clientId, crisis.crisisId);
                return;
              }
              this.gameEngine.handleRadarReport(room.roomId, bot.clientId, crisis.crisisId);
              this.emitSfx(room.roomId, {
                type: 'alarm',
                message: `🤖[${bot.name}] ${crisis.callSign} 警报！【${CATEGORY_LABELS[crisis.category]}】线索是${describeCue(cue)}（${cue.gaugeLabel}）${branchLabel}！`,
              });
            });
          }
        }

        // 3. Announce calibration direction hint
        if (calCrisis?.calibration) {
          const cal = calCrisis.calibration;
          const hintState = cal.inZone
            ? 'in'
            : cal.currentValue < cal.targetMin
              ? 'low'
              : 'high';
          const hintKey = `${calCrisis.crisisId}:${hintState}`;
          if (tracker.announcedCalibrationHint !== hintKey) {
            tracker.announcedCalibrationHint = hintKey;
            const hintText =
              hintState === 'in'
                ? '🎯 盲调进绿区了！快停住别动！'
                : hintState === 'low'
                  ? `👉 盲调偏低（${cal.currentValue} < ${cal.targetMin}），快往右加大！`
                  : `👈 盲调偏高（${cal.currentValue} > ${cal.targetMax}），快往左减小！`;
            this.emitSfx(room.roomId, {
              type: 'alarm',
              message: `🤖[${bot.name}] ${hintText}`,
            });
          }
        }

        // 4. Never broadcast the secret true-step alert. Only human radar sees it
        // through the role-scoped radarAlerts view; B/C receive a generic warning.
        for (const alert of room.radarAlerts) {
          if (!tracker.announcedRadarAlertIds.has(alert.id)) {
            tracker.announcedRadarAlertIds.add(alert.id);
            this.schedule(tracker, this.scaleDelay(400, 30), () => {
              const liveRoom = this.roomManager.getRoom(room.roomId);
              if (!liveRoom || liveRoom.phase !== 'PLAYING') {
                return;
              }
              this.emitSfx(room.roomId, {
                type: 'alarm',
                message: `🤖[${bot.name}] 雷达检测到手册数据波动（密报 #${alert.id.slice(-4)}），请操作手以随后口述的校正指令为准。`,
              });
            });
          }
        }

      } else if (bot.role === 'manual') {

        const now = this.gameEngine.getRoomNow(room.roomId);
        const isBlackout =
          room.manualBlackoutUntil !== null && now < room.manualBlackoutUntil;

        if (isBlackout) {
          if (tracker.announcedBlackoutUntil !== room.manualBlackoutUntil) {
            tracker.announcedBlackoutUntil = room.manualBlackoutUntil;
            this.emitSfx(room.roomId, {
              type: 'blackout',
              message: `🤖[${bot.name}] 停电黑屏了！我正在疯狂手摇发电！`,
            });
          }
          if (!tracker.scheduledCrank) {
            tracker.scheduledCrank = true;
            this.schedule(tracker, this.scaleDelay(450, 35), () => {
              tracker.scheduledCrank = false;
              const liveRoom = this.roomManager.getRoom(room.roomId);
              if (!liveRoom || liveRoom.phase !== 'PLAYING') return;
              try {
                this.gameEngine.handleManualCrank(liveRoom.roomId, bot.clientId);
              } catch {
                // ignore
              }
            });
          }
          continue;
        }

        // The handbook marks a line active only once the radar has reported it,
        // and it prints what is written there — which for a tampered line is wrong.
        if (primarySeq && primarySeq.reported) {
          const stepKey = `${primarySeq.crisisId}:${primarySeq.currentStepIndex}`;
          if (tracker.announcedManualStepKey !== stepKey) {
            tracker.announcedManualStepKey = stepKey;
            bot.stats.manualLookups += 1;
            const stepIndex = primarySeq.currentStepIndex;
            const rule = room.manualRules.find((item) => item.ruleId === primarySeq.ruleId);
            if (!rule) continue;

            // Condition branches are frozen when the crisis spawns. Never re-evaluate
            // live HUD values here, or the spoken step can contradict authoritative steps.
            let activeSteps = rule.steps;
            if (rule.isCorrupted && rule.corruptedSteps) {
              activeSteps = rule.corruptedSteps;
            } else if (rule.condition) {
              activeSteps =
                primarySeq.branch?.branch === 'alternate'
                  ? rule.condition.altSteps
                  : rule.steps;
            }

            const step = activeSteps[stepIndex];
            if (!step) continue;

            this.schedule(tracker, this.scaleDelay(1000, 50), () => {
              const liveRoom = this.roomManager.getRoom(room.roomId);
              const liveCrisis = liveRoom?.activeCrises.find(
                (c) => c.crisisId === primarySeq.crisisId,
              );
              if (
                !liveRoom ||
                liveRoom.phase !== 'PLAYING' ||
                !liveCrisis ||
                liveCrisis.currentStepIndex !== stepIndex
              ) {
                return;
              }
              const liveNow = this.gameEngine.getRoomNow(room.roomId);
              if (liveRoom.manualBlackoutUntil !== null && liveNow < liveRoom.manualBlackoutUntil) {
                return;
              }
              if (!liveCrisis.reported) return;
              this.emitSfx(room.roomId, {
                type: 'click',
                message: `🤖[${bot.name}] ${primarySeq.callSign} ${rule.title} 第 ${stepIndex + 1} 步：操作【${COLOR_LABELS[step.color]}${CONTROL_TYPE_LABELS[step.controlType]}】执行【${ACTION_LABELS[step.actionType]}】！`,
              });
            });
          }
        }
      } else if (bot.role === 'operator') {
        // 1. Handle blind calibration if active and not yet in zone
        if (calCrisis?.calibration && !calCrisis.calibration.inZone) {
          const cal = calCrisis.calibration;
          const calKey = `${calCrisis.crisisId}:${cal.currentValue}`;
          if (tracker.scheduledCalibrateKey !== calKey) {
            tracker.scheduledCalibrateKey = calKey;
            this.schedule(tracker, this.scaleDelay(700, 45), () => {
              const liveRoom = this.roomManager.getRoom(room.roomId);
              const liveCal = liveRoom?.activeCrises.find(
                (c) => c.crisisId === calCrisis.crisisId,
              )?.calibration;
              if (!liveRoom || liveRoom.phase !== 'PLAYING' || !liveCal || liveCal.inZone) {
                return;
              }
              const center = Math.round((liveCal.targetMin + liveCal.targetMax) / 2);
              const diff = center - liveCal.currentValue;
              let delta = 0;
              if (Math.abs(diff) >= 10) delta = diff > 0 ? 10 : -10;
              else delta = diff > 0 ? 3 : -3;
              try {
                this.gameEngine.handleCalibrateAdjust(liveRoom.roomId, bot.clientId, delta);
              } catch {
                // ignore
              }
            });
          }
        }

        // 2. Do the next step of a fault the handbook has read out. The operator
            //    bot has no other way to learn a step: it does what it is told.
        if (primarySeq && primarySeq.reported && this.canOperate?.(room, primarySeq.crisisId) !== false) {
          const stepKey = `${primarySeq.crisisId}:${primarySeq.currentStepIndex}`;
          if (tracker.scheduledOperatorStepKey !== stepKey) {
            tracker.scheduledOperatorStepKey = stepKey;
            const stepIndex = primarySeq.currentStepIndex;
            const delayMs = this.scaleDelay((room.difficulty === 'standard' ? 2300 : 1500) + Math.random() * 1800, 75);

            this.schedule(tracker, delayMs, () => {
              const liveRoom = this.roomManager.getRoom(room.roomId);
              const liveCrisis = liveRoom?.activeCrises.find(
                (c) => c.crisisId === primarySeq.crisisId,
              );
              if (
                !liveRoom ||
                liveRoom.phase !== 'PLAYING' ||
                !liveCrisis ||
                liveCrisis.currentStepIndex !== stepIndex
              ) {
                return;
              }

              if (!liveCrisis.reported) return;
              const expected = liveCrisis.steps[stepIndex];
              if (!expected) return;

              const shouldMistake = Math.random() < this.mistakeProbability * (room.difficulty === 'easy' ? 0.2 : 1);
              if (!shouldMistake) {
                try {
                  this.gameEngine.handleOperateControl(
                    liveRoom.roomId,
                    bot.clientId,
                    expected.controlId,
                    expected.actionType,
                  );
                } catch {
                  // ignore stale operation
                }
                return;
              }

              const wrongPool = liveRoom.panelControls.filter(
                (ctrl) => ctrl.id !== expected.controlId,
              );
              const wrongCtrl =
                wrongPool.length > 0
                  ? wrongPool[Math.floor(Math.random() * wrongPool.length)]
                  : liveRoom.panelControls[0];
              if (!wrongCtrl) return;

              const validActions = VALID_ACTIONS_BY_CONTROL_TYPE[wrongCtrl.controlType];
              const wrongAction = validActions[Math.floor(Math.random() * validActions.length)];

              try {
                this.gameEngine.handleOperateControl(
                  liveRoom.roomId,
                  bot.clientId,
                  wrongCtrl.id,
                  wrongAction,
                );
              } catch {
                // ignore stale operation
              }

              this.schedule(tracker, this.scaleDelay(1100, 60), () => {
                const afterRoom = this.roomManager.getRoom(room.roomId);
                const afterCrisis = afterRoom?.activeCrises.find(
                  (c) => c.crisisId === primarySeq.crisisId,
                );
                if (
                  afterRoom &&
                  afterRoom.phase === 'PLAYING' &&
                  afterCrisis &&
                  afterCrisis.currentStepIndex === stepIndex
                ) {
                  tracker.scheduledOperatorStepKey = null;
                  this.onRoomStateChanged(afterRoom);
                }
              });
            });
          }
        }
      }
    }
  }

  /** A tampered handbook line that this fault uses and nobody has corrected yet. */
  private needsCorrection(room: RoomState, crisis: RoomState['activeCrises'][number]): boolean {
    if (crisis.currentStepIndex !== 0 || crisis.corrected) return false;
    const rule = room.manualRules.find((item) => item.ruleId === crisis.ruleId);
    return rule?.isCorrupted === true;
  }

  /** Mid-match directives and the final ignition, done by whichever bots are involved.
   *  Each bot does one small piece per call and asks for the room again after it. */
  private handleEmergency(room: RoomState, bots: Player[], tracker: BotRoomTracker): void {
    const event = room.emergency;
    if (!event) return;
    const roomId = room.roomId;

    for (const bot of bots) {
      const isTarget = event.targetRole === bot.role;
      const isHolder = event.holderRole === bot.role;
      const isEnterer = event.entererRole === bot.role;
      const inCodeStage = event.kind === 'CODE' || event.stage === 'code';

      if (event.kind === 'HOLD' && isTarget) {
        // Press the handle after a short reaction time and keep holding.
        if (bot.isHoldingEmergency) continue;
        const key = `${event.id}:${bot.clientId}`;
        if (tracker.scheduledEmergencyKey === key) continue;
        tracker.scheduledEmergencyKey = key;
        this.schedule(tracker, this.scaleDelay(600, 40), () => {
          if (this.liveEmergencyId(roomId) !== event.id) return;
          try {
            this.gameEngine.handleEmergencyHoldStart(roomId, bot.clientId);
          } catch {
            // ignore stale state
          }
        });
      } else if (event.kind === 'TAPS' && isTarget) {
        // One tap per call; the room change brings the next one.
        const key = `${event.id}:${event.tapsDone}`;
        if (tracker.scheduledEmergencyActionKey === key) continue;
        tracker.scheduledEmergencyActionKey = key;
        this.schedule(tracker, this.scaleDelay(220, 20), () => {
          if (this.liveEmergencyId(roomId) !== event.id) return;
          try {
            this.gameEngine.handleEmergencyTap(roomId, bot.clientId);
          } catch {
            // ignore stale state
          }
        });
      } else if ((event.kind === 'CODE' || event.kind === 'IGNITION') && inCodeStage) {
        if (isHolder && !event.codeAnnounced && event.code) {
          // Read the code out, then mark it as passed on.
          const key = `${event.id}:announce`;
          if (tracker.scheduledEmergencyKey === key) continue;
          tracker.scheduledEmergencyKey = key;
          this.schedule(tracker, this.scaleDelay(900, 40), () => {
            const live = this.roomManager.getRoom(roomId)?.emergency;
            if (live?.id !== event.id || live.stage !== 'code') return;
            this.emitSfx(roomId, {
              type: 'alarm',
              message: `🤖[${bot.name}] 应急密钥是：${(event.code ?? []).map((colour) => COLOR_LABELS[colour]).join('、')}！`,
              targetRole: event.entererRole,
            });
            try {
              this.gameEngine.handleEmergencyAnnounceCode(roomId, bot.clientId);
            } catch {
              // ignore stale state
            }
          });
        } else if (isEnterer && event.codeAnnounced && event.code) {
          // Key in one colour per call, after the holder has passed the code on.
          const key = `${event.id}:digit:${event.entered.length}`;
          if (tracker.scheduledEmergencyActionKey === key) continue;
          tracker.scheduledEmergencyActionKey = key;
          this.schedule(tracker, this.scaleDelay(650, 30), () => {
            const live = this.roomManager.getRoom(roomId)?.emergency;
            if (live?.id !== event.id || live.stage !== 'code' || !live.codeAnnounced) return;
            try {
              this.gameEngine.handleEmergencyCodeInput(
                roomId,
                bot.clientId,
                live.code![live.entered.length],
              );
            } catch {
              // ignore stale state
            }
          });
        }
      } else if (event.kind === 'IGNITION' && event.stage === 'hold') {
        // Everyone holds the ignition button together.
        if (bot.isHoldingEmergency) continue;
        const key = `${event.id}:hold:${bot.clientId}`;
        if (tracker.scheduledEmergencyKey === key) continue;
        tracker.scheduledEmergencyKey = key;
        this.schedule(tracker, this.scaleDelay(500, 40), () => {
          const live = this.roomManager.getRoom(roomId)?.emergency;
          if (live?.id !== event.id || live.stage !== 'hold') return;
          try {
            this.gameEngine.handleEmergencyHoldStart(roomId, bot.clientId);
          } catch {
            // ignore stale state
          }
        });
      }
    }
  }

  private liveEmergencyId(roomId: string): string | undefined {
    return this.roomManager.getRoom(roomId)?.emergency?.id;
  }

  cleanupRoom(roomId: string): void {
    const key = roomId.trim().toUpperCase();
    const tracker = this.trackers.get(key);
    if (!tracker) return;

    for (const timer of tracker.timers) {
      clearTimeout(timer);
    }
    tracker.timers.clear();
    this.trackers.delete(key);
  }

  stopAll(): void {
    for (const roomId of Array.from(this.trackers.keys())) {
      this.cleanupRoom(roomId);
    }
  }

  private getOrCreateTracker(roomId: string): BotRoomTracker {
    const key = roomId.trim().toUpperCase();
    let tracker = this.trackers.get(key);
    if (!tracker) {
      tracker = {
        timers: new Set(),
        announcedRadarCrisisIds: new Set(),
        announcedRadarAlertIds: new Set(),
        announcedRadarCorrectionKeys: new Set(),
        announcedCalibrationHint: null,
        announcedManualStepKey: null,
        announcedBlackoutUntil: null,
        scheduledDenoise: false,
        scheduledCrank: false,
        scheduledCalibrateKey: null,
        scheduledOperatorStepKey: null,
        scheduledEmergencyKey: null,
        scheduledEmergencyActionKey: null,
      };
      this.trackers.set(key, tracker);
    }
    return tracker;
  }

  private scaleDelay(baseMs: number, minMs = 40): number {
    return Math.max(minMs, Math.round(baseMs / this.timeScale));
  }

  private schedule(tracker: BotRoomTracker, delayMs: number, fn: () => void): void {
    const timer = setTimeout(() => {
      tracker.timers.delete(timer);
      fn();
    }, delayMs);
    tracker.timers.add(timer);
  }
}
