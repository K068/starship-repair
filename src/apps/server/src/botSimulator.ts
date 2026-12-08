import {
  VALID_ACTIONS_BY_CONTROL_TYPE,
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
  ICON_LABELS,
} from './ruleGenerator.js';

export interface BotSimulatorOptions {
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
  scheduledSyncKeys: Set<string>;
}

export class BotSimulator {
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
    const rawScale = options.timeScale ?? 1;
    this.timeScale = Number.isFinite(rawScale) ? Math.min(20, Math.max(1, rawScale)) : 1;
    this.mistakeProbability = options.mistakeProbability ?? 0.15;
  }

  onRoomStateChanged(room: RoomState): void {
    if (room.phase === 'LOBBY' || room.phase === 'RESULT') {
      this.cleanupRoom(room.roomId);
      return;
    }

    const bots = room.players.filter((player) => player.isBot);
    if (bots.length === 0) {
      return;
    }

    const tracker = this.getOrCreateTracker(room.roomId);

    if (room.phase === 'SYNC_RELEASE' && room.syncWindow?.active) {
      const syncIndex = room.syncWindow.syncIndex;
      for (const bot of bots) {
        const syncKey = `${syncIndex}:${bot.clientId}`;
        if (!bot.isHoldingSync && !tracker.scheduledSyncKeys.has(syncKey)) {
          tracker.scheduledSyncKeys.add(syncKey);
          this.schedule(tracker, this.scaleDelay(800, 40), () => {
            const liveRoom = this.roomManager.getRoom(room.roomId);
            if (
              !liveRoom ||
              liveRoom.phase !== 'SYNC_RELEASE' ||
              !liveRoom.syncWindow?.active ||
              liveRoom.syncWindow.syncIndex !== syncIndex
            ) {
              return;
            }
            try {
              this.gameEngine.handleSyncHoldStart(liveRoom.roomId, bot.clientId);
            } catch {
              // ignore stale state
            }
          });
        }
      }
      return;
    }

    if (room.phase !== 'PLAYING') {
      return;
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

        // 2. Announce new sequence crises (visual cue + frozen branch, NO ruleNumber/steps)
        for (const crisis of sequenceCrises) {
          if (!tracker.announcedRadarCrisisIds.has(crisis.crisisId)) {
            tracker.announcedRadarCrisisIds.add(crisis.crisisId);
            // The server counts one announcement at spawn; the bot actually speaks it.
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
              this.emitSfx(room.roomId, {
                type: 'alarm',
                message: `🤖[${bot.name}] ${crisis.callSign} 警报！【${CATEGORY_LABELS[crisis.category]}】出现${COLOR_LABELS[cue.waveColor]}${ICON_LABELS[cue.icon]}故障（${cue.gaugeLabel}）${branchLabel}！`,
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

        // 5. When radar is a bot, give a human operator safe step corrections for a
        // corrupted rule. The true steps never reach manual C through this channel.
        for (const crisis of sequenceCrises) {
          const rule = room.manualRules.find((item) => item.ruleId === crisis.ruleId);
          if (!rule?.isCorrupted) continue;
          const correctionKey = `${crisis.crisisId}:${crisis.currentStepIndex}`;
          if (tracker.announcedRadarCorrectionKeys.has(correctionKey)) continue;
          tracker.announcedRadarCorrectionKeys.add(correctionKey);
          const stepIndex = crisis.currentStepIndex;

          this.schedule(tracker, this.scaleDelay(700, 40), () => {
            const liveRoom = this.roomManager.getRoom(room.roomId);
            const liveCrisis = liveRoom?.activeCrises.find(
              (c) => c.crisisId === crisis.crisisId,
            );
            if (
              !liveRoom ||
              liveRoom.phase !== 'PLAYING' ||
              !liveCrisis ||
              liveCrisis.currentStepIndex !== stepIndex
            ) {
              return;
            }
            const humanOperator = liveRoom.players.some(
              (player) =>
                player.role === 'operator' &&
                !player.isBot &&
                player.isConnected &&
                player.socketId,
            );
            if (!humanOperator) return;

            const step = liveCrisis.steps[stepIndex];
            if (!step) return;
            this.emitSfx(
              room.roomId,
              {
                type: 'click',
                message: `🤖[${bot.name}] ${liveCrisis.callSign} 雷达校正第 ${stepIndex + 1} 步：操作【${COLOR_LABELS[step.color]}${ICON_LABELS[step.icon]}】执行【${ACTION_LABELS[step.actionType]}】！以这条为准。`,
                targetRole: 'operator',
                sensitive: true,
              },
              'operator',
            );
          });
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

        if (primarySeq) {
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
              this.emitSfx(room.roomId, {
                type: 'click',
                message: `🤖[${bot.name}] ${primarySeq.callSign} ${rule.title} 第 ${stepIndex + 1} 步：操作【${COLOR_LABELS[step.color]}${ICON_LABELS[step.icon]}】执行【${ACTION_LABELS[step.actionType]}】！`,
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

        // 2. Operate earliest-deadline sequence crisis using authoritative steps
        if (primarySeq) {
          const stepKey = `${primarySeq.crisisId}:${primarySeq.currentStepIndex}`;
          if (tracker.scheduledOperatorStepKey !== stepKey) {
            tracker.scheduledOperatorStepKey = stepKey;
            const stepIndex = primarySeq.currentStepIndex;
            const delayMs = this.scaleDelay(2300 + Math.random() * 1800, 75);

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

              const expected = liveCrisis.steps[stepIndex];
              if (!expected) return;

              const shouldMistake = Math.random() < this.mistakeProbability;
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
        scheduledSyncKeys: new Set(),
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
