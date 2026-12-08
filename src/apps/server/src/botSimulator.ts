/**
 * AI 机器人代打。
 *
 * 玩法换成 demo 那套后，机器人逻辑大幅简化：
 *   A（radar）   —— 把看到的符号用弹幕喊出来
 *   C（manual）  —— 翻到当前页，把手册上那条指令喊出来
 *   B（operator）—— 听指挥动手；泄压步三端一起按
 *
 * 机器人不上报「我是谁」—— 身份由服务端按 clientId 查，玩家伪造不了。
 */

import {
  RULES,
  type GameOpPayload,
  type GameSfxTriggerPayload,
  type PlayerRole,
  type RoomState,
  type SymKey,
} from '@starship/shared';
import type { GameEngine } from './gameEngine.js';
import type { RoomManager } from './roomManager.js';

export interface BotSimulatorOptions {
  timeScale?: number;
  mistakeProbability?: number;
}

interface BotRoomTracker {
  timers: Set<NodeJS.Timeout>;
  /** 已喊过的步骤键：`wave:step` */
  announcedStepKey: string | null;
  /** 已安排的 B 操作键 */
  scheduledOpKey: string | null;
  /** 泄压步里已安排的按下键：`wave:step:clientId` */
  scheduledVentKeys: Set<string>;
  /** 已喊过的断电 */
  announcedBlackoutKey: string | null;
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
    this.mistakeProbability = options.mistakeProbability ?? 0.12;
  }

  onRoomStateChanged(room: RoomState): void {
    if (room.phase === 'LOBBY' || room.phase === 'RESULT') {
      this.cleanupRoom(room.roomId);
      return;
    }
    if (room.phase !== 'PLAYING') return;

    const bots = room.players.filter((player) => player.isBot);
    if (bots.length === 0) return;

    const tracker = this.getOrCreateTracker(room.roomId);
    const stepKey = `${room.wave}:${room.step}`;

    for (const bot of bots) {
      // 泄压步：三端都要按住自己的泄压钮，谁都不能缺席
      if (room.sym === 'vent') {
        this.planVent(room, tracker, bot.clientId, stepKey);
      }
      if (bot.role === 'radar') {
        this.planRadar(room, tracker, bot.clientId, bot.name, stepKey);
      } else if (bot.role === 'manual') {
        this.planManual(room, tracker, bot.clientId, bot.name, stepKey);
      } else if (room.sym !== 'vent') {
        this.planOperator(room, tracker, bot.clientId, bot.name, stepKey);
      }
    }
  }

  /* ───────── 泄压：三端齐按 ───────── */

  private planVent(
    room: RoomState,
    tracker: BotRoomTracker,
    clientId: string,
    stepKey: string,
  ): void {
    const ventKey = `${stepKey}:${clientId}`;
    if (tracker.scheduledVentKeys.has(ventKey)) return;
    tracker.scheduledVentKeys.add(ventKey);

    this.schedule(tracker, this.scaleDelay(1500 + Math.random() * 700, 60), () => {
      const live = this.roomManager.getRoom(room.roomId);
      if (!live || live.phase !== 'PLAYING' || live.sym !== 'vent') return;
      this.op(live.roomId, clientId, { op: 'emg', action: 'press' });
      this.schedule(tracker, this.scaleDelay(3200, 80), () => {
        const after = this.roomManager.getRoom(room.roomId);
        if (!after || after.phase !== 'PLAYING' || after.sym !== 'vent') return;
        this.op(after.roomId, clientId, { op: 'emg', action: 'release' });
      });
    });
  }

  /* ───────── A：报符号 ───────── */

  private planRadar(
    room: RoomState,
    tracker: BotRoomTracker,
    clientId: string,
    name: string,
    stepKey: string,
  ): void {
    if (tracker.announcedStepKey === stepKey) return;
    tracker.announcedStepKey = stepKey;

    const sym = room.sym;
    if (!sym) return;

    this.schedule(tracker, this.scaleDelay(700, 40), () => {
      const live = this.roomManager.getRoom(room.roomId);
      if (!live || live.phase !== 'PLAYING' || live.sym !== sym) return;
      this.emitSfx(room.roomId, {
        type: 'alarm',
        message: `🤖[${name}] 我这边跳出个符号：${SYM_NAME[sym]}！`,
      });
    });
  }

  /* ───────── C：查手册喊指令 ───────── */

  private planManual(
    room: RoomState,
    tracker: BotRoomTracker,
    _clientId: string,
    name: string,
    stepKey: string,
  ): void {
    const key = `manual:${stepKey}`;
    if (tracker.announcedStepKey === key) return;
    tracker.announcedStepKey = key;

    const sym = room.sym;
    if (!sym) return;
    const text = RULES[sym].text;

    const now = Date.now();
    if (now < room.blackoutUntil) {
      if (tracker.announcedBlackoutKey !== String(room.blackoutUntil)) {
        tracker.announcedBlackoutKey = String(room.blackoutUntil);
        this.emitSfx(room.roomId, {
          type: 'blackout',
          message: `🤖[${name}] 我手册黑屏了！你们谁按了耗电开关？`,
        });
      }
      return;
    }

    this.schedule(tracker, this.scaleDelay(1300, 50), () => {
      const live = this.roomManager.getRoom(room.roomId);
      if (!live || live.phase !== 'PLAYING' || live.sym !== sym) return;
      if (Date.now() < live.blackoutUntil) return;
      this.emitSfx(room.roomId, {
        type: 'click',
        message: `🤖[${name}] 手册第 ${RULES[sym].page + 1} 页写着：${text}！`,
      });
    });
  }

  /* ───────── B：动手 / 泄压 ───────── */

  private planOperator(
    room: RoomState,
    tracker: BotRoomTracker,
    clientId: string,
    _name: string,
    stepKey: string,
  ): void {
    const sym = room.sym;
    if (!sym || sym === 'vent') return;

    const opKey = `op:${stepKey}`;
    if (tracker.scheduledOpKey === opKey) return;
    tracker.scheduledOpKey = opKey;

    const delayMs = this.scaleDelay(2400 + Math.random() * 1600, 75);
    this.schedule(tracker, delayMs, () => {
      const live = this.roomManager.getRoom(room.roomId);
      if (!live || live.phase !== 'PLAYING' || live.sym !== sym) return;

      const payload = this.buildControlOp(live, sym);
      if (!payload) return;
      this.op(live.roomId, clientId, payload);

      // 做错了：过一会儿再试一次
      if (Math.random() < this.mistakeProbability) {
        this.schedule(tracker, this.scaleDelay(1400, 60), () => {
          const after = this.roomManager.getRoom(room.roomId);
          if (!after || after.phase !== 'PLAYING' || after.sym !== sym) return;
          tracker.scheduledOpKey = null;
          this.onRoomStateChanged(after);
        });
      }
    });
  }

  /** 把「要达成的状态」翻译成一次操作上报 */
  private buildControlOp(room: RoomState, sym: SymKey): GameOpPayload | null {
    const need = RULES[sym].need;
    if (need === 'vent') return null;
    const entries = Object.entries(need) as [string, string][];
    const entry = entries[0];
    if (!entry) return null;
    const [controlId, want] = entry;

    // 捣乱鬼把阀门对调时，机器人按目标方向会按错 —— 这里不做补偿，保留「被整到」的效果
    void Date.now;

    if (controlId === 'leverL' || controlId === 'leverR') {
      return { roomId: room.roomId, clientId: '', op: 'lever', controlId, value: want };
    }
    if (controlId === 'slider') {
      return {
        roomId: room.roomId,
        clientId: '',
        op: 'slider',
        controlId: 'slider',
        value: want === 'right' ? 1 : 0,
        action: 'commit',
      };
    }
    if (controlId.startsWith('cable')) {
      const id = controlId as 'cableRed' | 'cableBlue' | 'cableYel';
      const current = room.controls[id] ? 'in' : 'out';
      if (current === want) return null; // 已经是对的状态
      return { roomId: room.roomId, clientId: '', op: 'cable', controlId: id };
    }
    return null;
  }

  private op(roomId: string, clientId: string, payload: Partial<GameOpPayload>): void {
    try {
      this.gameEngine.handleOp(roomId, clientId, {
        roomId,
        clientId,
        op: 'lever',
        ...payload,
      } as GameOpPayload);
    } catch {
      // 状态已过期（步骤已切走 / 锁定期），忽略
    }
  }

  /* ───────── 房间清理 ───────── */

  cleanupRoom(roomId: string): void {
    const key = roomId.trim().toUpperCase();
    const tracker = this.trackers.get(key);
    if (!tracker) return;
    for (const timer of tracker.timers) clearTimeout(timer);
    tracker.timers.clear();
    this.trackers.delete(key);
  }

  stopAll(): void {
    for (const roomId of Array.from(this.trackers.keys())) this.cleanupRoom(roomId);
  }

  private getOrCreateTracker(roomId: string): BotRoomTracker {
    const key = roomId.trim().toUpperCase();
    let tracker = this.trackers.get(key);
    if (!tracker) {
      tracker = {
        timers: new Set(),
        announcedStepKey: null,
        scheduledOpKey: null,
        scheduledVentKeys: new Set(),
        announcedBlackoutKey: null,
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

const SYM_NAME: Record<SymKey, string> = {
  tri: '三角形',
  dia: '菱形',
  dot: '圆点',
  sq: '方块',
  vent: '红色爆炸星（要泄压）',
};
