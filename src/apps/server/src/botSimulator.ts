import {
  VALID_ACTIONS_BY_CONTROL_TYPE,
  type GameSfxTriggerPayload,
  type RoomState,
} from '@starship/shared';
import type { GameEngine } from './gameEngine.js';
import type { RoomManager } from './roomManager.js';
import { ACTION_LABELS, COLOR_LABELS, ICON_LABELS } from './ruleGenerator.js';

export interface BotSimulatorOptions {
  timeScale?: number;
  mistakeProbability?: number;
}

interface BotRoomTracker {
  timers: Set<NodeJS.Timeout>;
  announcedRadarCrisisId: string | null;
  announcedRadarAlertIds: Set<string>;
  announcedManualStepKey: string | null;
  announcedBlackoutUntil: number | null;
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
    private readonly emitSfx: (roomId: string, payload: GameSfxTriggerPayload) => void,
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

    if (room.phase !== 'PLAYING' || !room.activeCrisis) {
      return;
    }

    const crisis = room.activeCrisis;
    const stepKey = `${crisis.crisisId}:${crisis.currentStepIndex}`;

    for (const bot of bots) {
      if (bot.role === 'radar') {
        if (tracker.announcedRadarCrisisId !== crisis.crisisId) {
          tracker.announcedRadarCrisisId = crisis.crisisId;
          const cue = crisis.visualCue;
          this.schedule(tracker, this.scaleDelay(600, 40), () => {
            const liveRoom = this.roomManager.getRoom(room.roomId);
            if (
              !liveRoom ||
              liveRoom.phase !== 'PLAYING' ||
              liveRoom.activeCrisis?.crisisId !== crisis.crisisId
            ) {
              return;
            }
            this.emitSfx(room.roomId, {
              type: 'alarm',
              message: `🤖[${bot.name}] 警报！发现${COLOR_LABELS[cue.waveColor]}${ICON_LABELS[cue.icon]}故障（${cue.gaugeLabel}），对应规则 #${crisis.ruleNumber}！`,
            });
          });
        }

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
                message: `🤖[${bot.name}] 紧急密报！${alert.message}`,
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
              message: `🤖[${bot.name}] 哎呀停电黑屏了，我看不清手册！`,
            });
          }
          continue;
        }

        if (tracker.announcedManualStepKey !== stepKey) {
          tracker.announcedManualStepKey = stepKey;
          const stepIndex = crisis.currentStepIndex;
          const rule = room.manualRules.find((item) => item.ruleId === crisis.ruleId);
          if (!rule) continue;

          const activeSteps =
            rule.isCorrupted && rule.corruptedSteps ? rule.corruptedSteps : rule.steps;
          const step = activeSteps[stepIndex];
          if (!step) continue;

          this.schedule(tracker, this.scaleDelay(1100, 50), () => {
            const liveRoom = this.roomManager.getRoom(room.roomId);
            if (
              !liveRoom ||
              liveRoom.phase !== 'PLAYING' ||
              liveRoom.activeCrisis?.crisisId !== crisis.crisisId ||
              liveRoom.activeCrisis?.currentStepIndex !== stepIndex
            ) {
              return;
            }
            const liveNow = this.gameEngine.getRoomNow(room.roomId);
            if (liveRoom.manualBlackoutUntil !== null && liveNow < liveRoom.manualBlackoutUntil) {
              return;
            }
            this.emitSfx(room.roomId, {
              type: 'click',
              message: `🤖[${bot.name}] 第 ${stepIndex + 1} 步：快操作【${COLOR_LABELS[step.color]}${ICON_LABELS[step.icon]}】执行【${ACTION_LABELS[step.actionType]}】！`,
            });
          });
        }
      } else if (bot.role === 'operator') {
        if (tracker.scheduledOperatorStepKey !== stepKey) {
          tracker.scheduledOperatorStepKey = stepKey;
          const stepIndex = crisis.currentStepIndex;
          const delayMs = this.scaleDelay(2500 + Math.random() * 2000, 80);

          this.schedule(tracker, delayMs, () => {
            const liveRoom = this.roomManager.getRoom(room.roomId);
            if (
              !liveRoom ||
              liveRoom.phase !== 'PLAYING' ||
              !liveRoom.activeCrisis ||
              liveRoom.activeCrisis.crisisId !== crisis.crisisId ||
              liveRoom.activeCrisis.currentStepIndex !== stepIndex
            ) {
              return;
            }

            const expected = liveRoom.activeCrisis.steps[stepIndex];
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

            this.schedule(tracker, this.scaleDelay(1200, 60), () => {
              const afterRoom = this.roomManager.getRoom(room.roomId);
              if (
                afterRoom &&
                afterRoom.phase === 'PLAYING' &&
                afterRoom.activeCrisis?.crisisId === crisis.crisisId &&
                afterRoom.activeCrisis?.currentStepIndex === stepIndex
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
        announcedRadarCrisisId: null,
        announcedRadarAlertIds: new Set(),
        announcedManualStepKey: null,
        announcedBlackoutUntil: null,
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
