/**
 * 游戏引擎：唯一持有玩法状态与判定权的地方。
 *
 * 玩法移植自早期 demo（demo/index.html 的模拟后端）：
 *   5 个符号 → 6 个控件的固定映射，3 波危机，90 秒硬上限。
 *   客户端只渲染快照 + 上报操作，判定全在这里。
 *
 * 身份不可伪造：handleOp 的 role 取自 room.players，不信 payload。
 * 时间戳权威：泄压同步误差用服务端接收时刻的 max-min，不信客户端时钟。
 */

import {
  BLACKOUT_DURATION_MS,
  GAME_DURATION_SEC,
  IMP_DURATION_MS,
  IMP_EFFECT_MS,
  IMP_TAUNTS,
  LOCK_DURATION_MS,
  MAX_PLAYERS,
  READY_HOLD_MS,
  RULES,
  SLIDER_RIGHT_THRESHOLD,
  STEP_GAP_MS,
  VENT_HOLD_MS,
  VENT_TOLERANCE_MS,
  WAVES,
  WAVE_GAP_MS,
  ratingOf,
  type ActionLog,
  type ActionLogType,
  type ClientRoomView,
  type ControlId,
  type GameOpPayload,
  type GameSfxTriggerPayload,
  type LeverPos,
  type Player,
  type PlayerRole,
  type RoomState,
  type SfxType,
  type SymKey,
} from '@starship/shared';
import type { RoomManager } from './roomManager.js';
import { RoomError } from './roomManager.js';

export interface GameEngineCallbacks {
  onStateChanged: (room: RoomState, simNow: number) => void;
  onSfxTrigger: (
    roomId: string,
    payload: GameSfxTriggerPayload,
    targetRole?: PlayerRole,
  ) => void;
  onGameEnded: (room: RoomState) => void;
}

export interface GameEngineOptions {
  /** 仅用于自动化测试加速：>1 时所有时间跨度等比压缩 */
  timeScale: number;
}

const TICK_MS = 100;
/**
 * tick 仍然每 100ms 跑一次（判定精度不变），
 * 但全量状态广播每 2 个 tick 才推一次。
 * 广播是「全量快照 + 三端各自重渲染」，每秒 10 次在手机上就是持续掉帧；
 * 降到每秒 5 次后倒计时和压力表靠 CSS 过渡依然连续。
 * 事件触发的广播（操作、步骤切换、结算）不受此限制，仍然立即推送。
 */
const BROADCAST_EVERY_TICKS = 2;
/** 捣乱鬼在每步开始时的出场概率 */
const IMP_CHANCE_PER_STEP = 0.34;
/** 每局保底出场次数：预算制，保证捣乱鬼一定会来，不靠纯概率 */
const IMP_BUDGET_PER_GAME = 2;

export class GameEngine {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly lastTickAt = new Map<string, number>();
  /** 每个房间的 tick 计数，用于广播节流 */
  private readonly tickCounts = new Map<string, number>();
  private logSeq = 0;

  constructor(
    private readonly roomManager: RoomManager,
    private readonly callbacks: GameEngineCallbacks,
    private readonly options: GameEngineOptions,
  ) {}

  private get scale(): number {
    return this.options.timeScale > 0 ? this.options.timeScale : 1;
  }

  /** 把「游戏内毫秒」换算成真实毫秒 */
  private ms(gameMs: number): number {
    return Math.round(gameMs / this.scale);
  }

  private now(): number {
    return Date.now();
  }

  getRoomNow(_roomId: string): number {
    return this.now();
  }

  /* ───────── 日志 / 音效 ───────── */

  private log(room: RoomState, type: ActionLogType, detail: string, actor?: Player): void {
    this.logSeq += 1;
    const entry: ActionLog = {
      id: this.logSeq,
      timestamp: this.now(),
      elapsedSec: room.startedAt
        ? Number(((this.now() - room.startedAt) / 1000).toFixed(1))
        : 0,
      type,
      detail,
      ...(actor
        ? { actorClientId: actor.clientId, actorName: actor.name, actorRole: actor.role }
        : {}),
    };
    room.actionLogs.push(entry);
    if (room.actionLogs.length > 120) {
      room.actionLogs.splice(0, room.actionLogs.length - 120);
    }
  }

  private sfx(room: RoomState, type: SfxType, message?: string, targetRole?: PlayerRole): void {
    this.callbacks.onSfxTrigger(
      room.roomId,
      { type, ...(message ? { message } : {}) },
      targetRole,
    );
  }

  /* ───────── 生命周期 ───────── */

  startGame(roomId: string, clientId: string): void {
    const room = this.requireRoom(roomId);
    if (room.phase !== 'LOBBY') {
      throw new RoomError('INVALID_PHASE', '对局已经开始');
    }
    const requester = this.requirePlayer(room, clientId);
    if (!requester.isHost) {
      throw new RoomError('NOT_HOST', '只有房主可以点火起飞');
    }
    if (room.players.length !== MAX_PLAYERS) {
      throw new RoomError(
        'NOT_ENOUGH_PLAYERS',
        `需要 3 人到齐（当前 ${room.players.length} 人）`,
      );
    }
    if (room.players.some((p) => !p.isReady)) {
      throw new RoomError('NOT_ALL_READY', '还有船员没准备好');
    }

    const now = this.now();
    room.phase = 'READY';
    room.wave = 0;
    room.step = 0;
    room.sym = null;
    room.startedAt = now;
    room.endedAt = 0;
    room.timeLeftSec = GAME_DURATION_SEC;
    room.holdUntil = now + this.ms(READY_HOLD_MS);
    room.stepDeadlineAt = 0;
    room.stepDurSec = WAVES[0].dur;
    room.pressure = 18;
    room.flow = 30;
    room.pressureTarget = 18;
    room.flowTarget = 30;
    room.controls = {
      leverL: 'down',
      leverR: 'up',
      slider: 0,
      cableRed: true,
      cableBlue: true,
      cableYel: true,
    };
    room.emg = { radar: false, operator: false, manual: false };
    room.pressTs = { radar: 0, operator: 0, manual: 0 };
    room.vent = { status: 'idle', diffMs: null, progress: 0, holdingCount: 0 };
    room.lockUntil = 0;
    room.mistakes = 0;
    room.misTouch = 0;
    room.vents = 0;
    room.blackouts = 0;
    room.impCount = 0;
    room.impBudget = IMP_BUDGET_PER_GAME;
    room.blackoutUntil = 0;
    room.blackoutBy = '';
    room.page = 0;
    room.imp = { until: 0, text: '', flipUntil: 0, swapUntil: 0 };
    room.actionLogs = [];
    room.result = null;
    for (const player of room.players) {
      player.isHoldingVent = false;
      player.stats = {
        correctOps: 0,
        wrongOps: 0,
        blackoutsCaused: 0,
        vents: 0,
        ventDelayMs: 0,
      };
    }

    this.log(room, 'GAME_START', '拼夕夕号强行点火起飞');
    this.sfx(room, 'click');
    this.startTicker(room);
    this.callbacks.onStateChanged(room, now);
  }

  rematch(roomId: string, clientId: string, rotate: boolean): void {
    const room = this.requireRoom(roomId);
    const requester = this.requirePlayer(room, clientId);
    if (!requester.isHost) {
      throw new RoomError('NOT_HOST', '只有房主可以再来一局');
    }
    this.stopTicker(room.roomId);

    if (rotate) {
      this.roomManager.rotateRoles(room);
    }
    room.phase = 'LOBBY';
    room.sym = null;
    room.result = null;
    room.actionLogs = [];
    room.holdUntil = 0;
    room.stepDeadlineAt = 0;
    room.lockUntil = 0;
    room.blackoutUntil = 0;
    room.blackoutBy = '';
    room.imp = { until: 0, text: '', flipUntil: 0, swapUntil: 0 };
    room.vent = { status: 'idle', diffMs: null, progress: 0, holdingCount: 0 };
    room.emg = { radar: false, operator: false, manual: false };
    room.pressTs = { radar: 0, operator: 0, manual: 0 };
    for (const player of room.players) {
      player.isReady = player.isBot;
      player.isHoldingVent = false;
    }
    room.updatedAt = this.now();
    this.callbacks.onStateChanged(room, this.now());
  }

  handlePlayerDisconnect(room: RoomState): void {
    for (const player of room.players) {
      if (!player.isConnected) {
        player.isHoldingVent = false;
        room.emg[player.role] = false;
        room.pressTs[player.role] = 0;
      }
    }
  }

  stopAll(): void {
    for (const roomId of Array.from(this.timers.keys())) {
      this.stopTicker(roomId);
    }
  }

  private startTicker(room: RoomState): void {
    this.stopTicker(room.roomId);
    this.lastTickAt.set(room.roomId, this.now());
    const timer = setInterval(() => {
      try {
        this.tick(room);
      } catch (err) {
        console.error('[gameEngine] tick error', err);
      }
    }, TICK_MS);
    this.timers.set(room.roomId, timer);
  }

  private stopTicker(roomId: string): void {
    const timer = this.timers.get(roomId);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(roomId);
    }
    this.lastTickAt.delete(roomId);
    this.tickCounts.delete(roomId);
  }

  /* ───────── 状态推进 ───────── */

  private enterWave(room: RoomState, wave: number): void {
    room.wave = wave;
    room.step = 0;
    room.phase = 'PLAYING';
    // 每波开局把控件复位：线缆是开关量，若沿用上一波的状态，
    // 「拔掉红线」在已拔出的情况下无法再次达成（再点一次会插回去）。
    room.controls = {
      leverL: 'down',
      leverR: 'up',
      slider: 0,
      cableRed: true,
      cableBlue: true,
      cableYel: true,
    };
    this.log(room, 'WAVE_START', WAVES[wave].title);
    this.setStep(room);
  }

  private setStep(room: RoomState): void {
    const wave = WAVES[room.wave];
    const sym = wave.steps[room.step];
    const now = this.now();

    room.sym = sym;
    room.stepDurSec = wave.dur;
    room.stepDeadlineAt = now + this.ms(wave.dur * 1000);
    room.holdUntil = 0;
    room.page = RULES[sym].page;
    room.vent = { status: 'idle', diffMs: null, progress: 0, holdingCount: 0 };
    room.emg = { radar: false, operator: false, manual: false };
    room.pressTs = { radar: 0, operator: 0, manual: 0 };
    room.pressureTarget = sym === 'vent' ? 46 : 24 + room.step * 12 + room.wave * 10;
    room.flowTarget = 28 + room.step * 14 + room.wave * 12;
    for (const player of room.players) {
      player.isHoldingVent = false;
    }

    this.log(room, 'STEP_START', `${wave.title} 第 ${room.step + 1} 步`);
    this.sfx(room, 'tick');

    // 捣乱鬼：泄压步不出（会把同步窗口搅乱），其余步骤按预算出场
    if (sym !== 'vent' && room.impBudget > 0 && Math.random() < IMP_CHANCE_PER_STEP) {
      this.summonImp(room, false);
    }
  }

  private solve(room: RoomState, why?: string): void {
    const wave = WAVES[room.wave];
    const now = this.now();
    this.log(
      room,
      'OP_CORRECT',
      `${wave.title} 第 ${room.step + 1} 步 · ${RULES[room.sym as SymKey].text}${
        why ? `（${why}）` : ''
      }`,
    );
    this.sfx(room, 'ok');
    room.pressure = Math.max(10, room.pressure - 14);

    if (room.step >= wave.steps.length - 1) {
      if (room.wave >= WAVES.length - 1) {
        this.endGame(room, 'clear');
        return;
      }
      room.phase = 'WAVE_CLEAR';
      room.sym = null;
      room.holdUntil = now + this.ms(WAVE_GAP_MS);
      this.log(room, 'WAVE_CLEAR', `${wave.title} 已解除`);
      this.sfx(room, 'victory');
      return;
    }

    room.step += 1;
    room.sym = null;
    room.holdUntil = now + this.ms(STEP_GAP_MS);
  }

  private penalty(room: RoomState, kind: string, note: string, actor?: Player): void {
    room.mistakes += 1;
    room.lockUntil = this.now() + this.ms(LOCK_DURATION_MS);
    this.log(room, 'OP_WRONG', `${kind}：${note}`, actor);
    this.sfx(room, 'error');
  }

  private summonImp(room: RoomState, manual: boolean): void {
    if (room.phase !== 'PLAYING') return;
    const now = this.now();
    // 效果还在持续时不叠加，避免连续两条把 B 的面板搅到没法玩
    if (!manual && now < room.imp.until) return;
    const pick = IMP_TAUNTS[Math.floor(Math.random() * IMP_TAUNTS.length)];
    room.imp = {
      until: now + this.ms(IMP_DURATION_MS),
      text: pick,
      flipUntil: pick.includes('180') ? now + this.ms(IMP_EFFECT_MS) : 0,
      swapUntil: pick.includes('阀门反') ? now + this.ms(IMP_EFFECT_MS) : 0,
    };
    room.impCount += 1;
    room.impBudget -= 1;
    if (pick.includes('新符号')) {
      // 只在非泄压步换符号，且不换成泄压
      const pool: SymKey[] = ['tri', 'dia', 'dot', 'sq'];
      room.sym = pool[Math.floor(Math.random() * pool.length)];
      room.page = RULES[room.sym].page;
    }
    this.log(
      room,
      'IMP',
      `AI 捣乱鬼${manual ? '（手动召唤）' : ''}：${pick.replace(/<[^>]+>/g, '')}`,
    );
    this.sfx(room, 'imp');
  }

  private endGame(room: RoomState, reason: 'timeout' | 'clear'): void {
    const now = this.now();
    room.phase = 'RESULT';
    room.sym = null;
    room.endedAt = now;
    room.holdUntil = 0;
    const elapsedSec = Number(((now - room.startedAt) / 1000).toFixed(1));
    room.result = {
      victory: reason === 'clear',
      reason,
      rating: ratingOf(room.mistakes, room.misTouch, elapsedSec),
      elapsedSec,
      mistakes: room.mistakes,
      misTouch: room.misTouch,
      vents: room.vents,
      blackouts: room.blackouts,
      imps: room.impCount,
      wavesCleared: reason === 'clear' ? WAVES.length : room.wave,
      reportStatus: 'pending',
      report: null,
    };
    this.log(room, 'GAME_END', reason === 'clear' ? '三波危机全部解除' : '90 秒到点 · 飞船爆炸');
    this.sfx(room, reason === 'clear' ? 'victory' : 'explosion');
    this.stopTicker(room.roomId);
    room.updatedAt = now;
    this.callbacks.onStateChanged(room, now);
    this.callbacks.onGameEnded(room);
  }

  private tick(room: RoomState): void {
    const now = this.now();
    const last = this.lastTickAt.get(room.roomId) ?? now;
    this.lastTickAt.set(room.roomId, now);
    // dt 以「游戏内秒」计，timeScale 只压缩时间跨度，不改变物理系数
    const dtSec = ((now - last) / 1000) * this.scale;

    if (room.phase === 'READY') {
      if (now >= room.holdUntil) this.enterWave(room, 0);
    } else if (room.phase === 'WAVE_CLEAR') {
      if (now >= room.holdUntil) this.enterWave(room, room.wave + 1);
    } else if (room.phase === 'PLAYING') {
      room.timeLeftSec = Math.max(
        0,
        GAME_DURATION_SEC - ((now - room.startedAt) / 1000) * this.scale,
      );
      if (room.timeLeftSec <= 0) {
        room.pressure = 100;
        this.endGame(room, 'timeout');
        return;
      }

      if (room.holdUntil > 0) {
        if (now >= room.holdUntil) this.setStep(room);
      } else {
        this.tickVent(room, now);
        if (room.phase !== 'PLAYING') return; // 泄压成功可能已经结束对局
        const remaining = Math.max(0, ((room.stepDeadlineAt - now) / 1000) * this.scale);
        if (remaining <= 0) {
          this.penalty(room, '超时', `${WAVES[room.wave].title} 第 ${room.step + 1} 步超时`);
          room.stepDeadlineAt = now + this.ms(room.stepDurSec * 1000);
          room.lockUntil = now + this.ms(900);
          if (room.sym === 'vent') this.resetVent(room);
        }
        // 泄压步：压力持续飙升，到 100 爆管
        if (room.sym === 'vent') {
          room.pressure = Math.min(100, room.pressure + 7.2 * dtSec);
          if (room.pressure >= 100) {
            this.penalty(room, '爆管', '压力到顶 · 未泄压');
            room.pressure = 46;
            room.stepDeadlineAt = now + this.ms(room.stepDurSec * 1000);
            this.resetVent(room);
          }
        }
      }
    }

    // 仪表演化：非对局中慢追（0.08），对局中快追（0.10）
    const k = room.phase === 'PLAYING' && room.sym !== 'vent' ? 0.1 : 0.08;
    room.pressure += (room.pressureTarget - room.pressure) * k;
    room.flow += (room.flowTarget - room.flow) * k;
    room.flow = Math.max(4, Math.min(96, room.flow + (Math.random() - 0.5) * 2.2));

    room.updatedAt = now;
    const ticks = (this.tickCounts.get(room.roomId) ?? 0) + 1;
    this.tickCounts.set(room.roomId, ticks);
    if (ticks % BROADCAST_EVERY_TICKS === 0) {
      this.callbacks.onStateChanged(room, now);
    }
  }

  private resetVent(room: RoomState): void {
    room.vent = { status: 'idle', diffMs: null, progress: 0, holdingCount: 0 };
    room.emg = { radar: false, operator: false, manual: false };
    room.pressTs = { radar: 0, operator: 0, manual: 0 };
    for (const player of room.players) {
      player.isHoldingVent = false;
    }
  }

  /** 泄压判定：用服务端接收时刻比三端按下时刻，不信客户端时钟 */
  private tickVent(room: RoomState, now: number): void {
    if (room.sym !== 'vent') return;
    const ts = [room.pressTs.radar, room.pressTs.operator, room.pressTs.manual].filter(Boolean);
    const holdingCount = [room.emg.radar, room.emg.operator, room.emg.manual].filter(Boolean)
      .length;

    if (ts.length === 3) {
      const diff = Math.max(...ts) - Math.min(...ts);
      room.vent.diffMs = Math.round(diff);
      if (diff > VENT_TOLERANCE_MS) {
        if (room.vent.status !== 'desync') {
          room.vent.status = 'desync';
          this.log(room, 'VENT_DESYNC', `三端按下误差 ${(diff / 1000).toFixed(2)}s 超限`);
          this.sfx(room, 'error');
        }
        room.vent.progress = 0;
      } else {
        room.vent.status = 'hold';
        const held = Math.min(...ts.map((x) => now - x));
        room.vent.progress = Math.min(1, held / VENT_HOLD_MS);
        if (held >= VENT_HOLD_MS) {
          room.vents += 1;
          const earliest = Math.min(...ts);
          for (const player of room.players) {
            player.stats.vents += 1;
            // 个人滞后 = 自己按下时刻 - 三端最早按下时刻；保留最慢的一次
            const lag = Math.round(room.pressTs[player.role] - earliest);
            player.stats.ventDelayMs = Math.max(player.stats.ventDelayMs, lag);
          }
          this.log(
            room,
            'VENT_SUCCESS',
            `三端同步泄压成功 · 误差 ${(diff / 1000).toFixed(2)}s`,
          );
          this.sfx(room, 'vent_ok');
          room.pressure = 14;
          this.resetVent(room);
          this.solve(room, `三端误差 ${(diff / 1000).toFixed(2)}s`);
          return;
        }
      }
    } else {
      if (room.vent.status !== 'idle' && room.vent.status !== 'desync') {
        room.vent.status = 'idle';
      }
      room.vent.progress = 0;
    }
    room.vent.holdingCount = holdingCount;
  }

  /* ───────── 操作上报 ───────── */

  handleOp(roomId: string, clientId: string, payload: GameOpPayload): void {
    const room = this.requireRoom(roomId);
    if (room.phase === 'LOBBY' || room.phase === 'RESULT') return;
    const player = this.requirePlayer(room, clientId);
    // 身份取自服务端连接记录，不信 payload
    const role = player.role;

    if (this.now() < room.lockUntil) return;
    if (room.phase !== 'PLAYING') return;

    switch (payload.op) {
      case 'emg': {
        if (payload.action === 'press') {
          if (room.sym !== 'vent' || room.holdUntil > 0) {
            // B 的红钮在非泄压阶段是误触；A / C 的按钮平时锁死，不罚
            if (role === 'operator') {
              room.misTouch += 1;
              player.stats.wrongOps += 1;
              this.penalty(room, '误触', 'B 乱按紧急钮 · 非泄压阶段', player);
            }
            return;
          }
          if (!room.emg[role]) {
            room.emg[role] = true;
            room.pressTs[role] = this.now();
            player.isHoldingVent = true;
          }
        } else {
          room.emg[role] = false;
          room.pressTs[role] = 0;
          player.isHoldingVent = false;
          if (!room.emg.radar && !room.emg.operator && !room.emg.manual) {
            room.vent = { status: 'idle', diffMs: null, progress: 0, holdingCount: 0 };
          }
        }
        break;
      }

      case 'power': {
        if (role !== 'operator') return;
        if (room.sym === 'vent' && room.holdUntil === 0) {
          room.misTouch += 1;
          player.stats.wrongOps += 1;
          this.penalty(room, '误触', '泄压阶段乱按耗电开关', player);
          return;
        }
        room.blackouts += 1;
        player.stats.blackoutsCaused += 1;
        room.blackoutUntil = this.now() + this.ms(BLACKOUT_DURATION_MS);
        room.blackoutBy = 'operator';
        this.log(room, 'BLACKOUT', 'B 按下耗电开关 → C 屏断电', player);
        this.sfx(room, 'blackout');
        break;
      }

      case 'lever': {
        if (role !== 'operator' || !payload.controlId) return;
        if (payload.controlId !== 'leverL' && payload.controlId !== 'leverR') return;
        const value = payload.value === 'up' ? 'up' : 'down';
        room.controls[payload.controlId] = value as LeverPos;
        this.judge(room, payload.controlId, player);
        break;
      }

      case 'slider': {
        if (role !== 'operator') return;
        const raw = typeof payload.value === 'number' ? payload.value : Number(payload.value);
        if (!Number.isFinite(raw)) return;
        room.controls.slider = Math.max(0, Math.min(1, raw));
        if (payload.action === 'commit') this.judge(room, 'slider', player);
        break;
      }

      case 'cable': {
        if (role !== 'operator' || !payload.controlId) return;
        const id = payload.controlId;
        if (id !== 'cableRed' && id !== 'cableBlue' && id !== 'cableYel') return;
        room.controls[id] = !room.controls[id];
        this.judge(room, id, player);
        break;
      }

      default:
        return;
    }

    room.updatedAt = this.now();
    this.callbacks.onStateChanged(room, this.now());
  }

  private judge(room: RoomState, controlId: ControlId, actor: Player): void {
    if (room.phase !== 'PLAYING' || !room.sym || room.holdUntil > 0) return;
    const need = RULES[room.sym].need;
    if (need === 'vent') {
      room.misTouch += 1;
      actor.stats.wrongOps += 1;
      this.penalty(room, '误触', `泄压阶段乱动 ${controlId}`, actor);
      return;
    }
    const want = need[controlId];
    if (!want) {
      room.misTouch += 1;
      actor.stats.wrongOps += 1;
      this.penalty(room, '误触', `按错控件 ${controlId}`, actor);
      return;
    }

    let got: string;
    if (controlId === 'slider') {
      got = room.controls.slider >= SLIDER_RIGHT_THRESHOLD ? 'right' : 'left';
    } else if (controlId.startsWith('cable')) {
      got = room.controls[controlId] ? 'in' : 'out';
    } else {
      got = String(room.controls[controlId]);
    }

    if (got === want) {
      actor.stats.correctOps += 1;
      this.solve(room);
    } else {
      room.misTouch += 1;
      actor.stats.wrongOps += 1;
      this.penalty(room, '误触', `${controlId} 方向错`, actor);
    }
  }

  /* ───────── 工具 ───────── */

  private requireRoom(roomId: string): RoomState {
    const room = this.roomManager.getRoom(roomId);
    if (!room) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${roomId} 不存在`);
    }
    return room;
  }

  private requirePlayer(room: RoomState, clientId: string): Player {
    const player = room.players.find((p) => p.clientId === clientId);
    if (!player) {
      throw new RoomError('PLAYER_NOT_FOUND', '玩家不在该房间内');
    }
    return player;
  }
}

export type { ClientRoomView };
