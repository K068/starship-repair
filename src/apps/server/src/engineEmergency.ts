import type {
  ControlColor,
  EmergencyEvent,
  EmergencyKind,
  PlayerRole,
  RoomState,
} from '@starship/shared';
import { COLOR_LABELS } from './ruleGenerator.js';

/** Mid-match emergency directives and the final ignition.
 *
 * A directive never pauses the faults on the board. Each one gives one or two
 * crew members a job; the others keep repairing. The final ignition is the
 * only job for the whole crew.
 */

export const EMERGENCY_HOLD_MS = 2000;
export const EMERGENCY_TAPS = 8;
export const EMERGENCY_WINDOW_MS = 12000;
export const EMERGENCY_DAMAGE = 10;
export const IGNITION_CODE_WINDOW_MS = 16000;
export const IGNITION_HOLD_MS = 2000;
const CODE_LENGTH = 3;
const IGNITION_CODE_LENGTH = 4;
/** Simulated length of one engine tick, which is the smallest unit of held time. */
const TICK_MS = 500;
const WRONG_COLOUR_HEALTH_COST = 3;
const COLOURS: ControlColor[] = ['red', 'yellow', 'blue', 'green'];

export type EmergencyLogType =
  | 'EMERGENCY_START'
  | 'EMERGENCY_HOLD'
  | 'EMERGENCY_SUCCESS'
  | 'EMERGENCY_FAIL';

/** What the directive module needs from the room in order to run. */
export interface EmergencyHost {
  readonly simNow: number;
  log(type: EmergencyLogType, detail: string, actorId?: string): void;
  announce(message: string, targetRole?: PlayerRole): void;
  /** Apply hull damage. Returns false when it ended the match. */
  damage(amount: number): boolean;
  /** Remove the event from the room and put every hand down. */
  close(): void;
  /** Reward for a directive handled in time. */
  reward(): void;
}

/** Outcome of one tick of the current directive. */
export type EmergencyTick = 'running' | 'match_over' | 'ignited' | 'ignition_failed';

export interface EmergencyRuntime {
  /** First moment the whole crew held the ignition button together; null while anyone is off. */
  allHeldSince: number | null;
}

export function createEmergencyRuntime(): EmergencyRuntime {
  return { allHeldSince: null };
}

const KIND_TITLES: Record<EmergencyKind, string> = {
  HOLD: '应急手柄',
  TAPS: '应急泵',
  CODE: '应急密钥',
  IGNITION: '曲速点火',
};

export const ROLE_NAMES: Record<PlayerRole, string> = {
  radar: '雷达员 A',
  operator: '操作手 B',
  manual: '手册员 C',
};

function randomCode(length: number): ControlColor[] {
  return Array.from({ length }, () => COLOURS[Math.floor(Math.random() * COLOURS.length)]);
}

function newEvent(
  kind: EmergencyKind,
  simNow: number,
  windowMs: number,
  damage: number,
): EmergencyEvent {
  return {
    id: `${kind}_${simNow}_${Math.floor(Math.random() * 1e6)}`,
    kind,
    startedAt: simNow,
    deadlineAt: simNow + windowMs,
    damageOnFail: damage,
    codeAnnounced: false,
    entered: [],
    requiredTaps: 0,
    tapsDone: 0,
    requiredHoldMs: 0,
    holdAccumulatedMs: 0,
    progress: 0,
    stage: 'code',
  };
}

export function formatCode(code: ControlColor[]): string {
  return code.map((colour) => COLOR_LABELS[colour]).join(' - ');
}

/** Opens a mid-match directive. `secondRole` is the code holder for a CODE event. */
export function startEmergency(
  room: RoomState,
  host: EmergencyHost,
  kind: Exclude<EmergencyKind, 'IGNITION'>,
  targetRole: PlayerRole,
  holderRole: PlayerRole,
): void {
  const event = newEvent(kind, host.simNow, EMERGENCY_WINDOW_MS, EMERGENCY_DAMAGE);
  event.targetRole = targetRole;
  if (kind === 'HOLD') {
    event.requiredHoldMs = EMERGENCY_HOLD_MS;
    host.announce(`🚨 应急手柄：${ROLE_NAMES[targetRole]}按住手柄 2 秒！`);
  } else if (kind === 'TAPS') {
    event.requiredTaps = EMERGENCY_TAPS;
    host.announce(`🚨 应急泵：${ROLE_NAMES[targetRole]}连按应急泵 ${EMERGENCY_TAPS} 下！`);
  } else {
    event.holderRole = holderRole;
    event.entererRole = targetRole;
    event.code = randomCode(CODE_LENGTH);
    host.announce(
      `🔑 应急密钥：${ROLE_NAMES[holderRole]}的屏幕上有一组密钥，念给${ROLE_NAMES[targetRole]}，由${ROLE_NAMES[targetRole]}输入！`,
    );
  }
  room.emergency = event;
  host.log('EMERGENCY_START', `${KIND_TITLES[kind]}：${taskFor(event, targetRole)}`);
}

export function startIgnition(room: RoomState, host: EmergencyHost): void {
  const event = newEvent('IGNITION', host.simNow, IGNITION_CODE_WINDOW_MS, 100);
  event.holderRole = 'radar';
  event.entererRole = 'operator';
  event.code = randomCode(IGNITION_CODE_LENGTH);
  event.requiredHoldMs = IGNITION_HOLD_MS;
  room.emergency = event;
  room.activeCrises = [];
  for (const player of room.players) player.isHoldingEmergency = false;
  host.log('EMERGENCY_START', '开启曲速点火：输入点火密钥，然后三人一起按住');
  host.announce('🚀 曲速点火！雷达员念出点火密钥，操作手输入，然后三人一起按住点火钮！');
}

/** What the given player has to do, in words for their own screen. */
export function taskFor(event: EmergencyEvent, role: PlayerRole): string {
  const name = (who?: PlayerRole) => ROLE_NAMES[who ?? role];
  switch (event.kind) {
    case 'HOLD':
      return event.targetRole === role
        ? '按住应急手柄，不要松手'
        : `${name(event.targetRole)}在稳住应急手柄，你们继续抢修`;
    case 'TAPS': {
      if (event.targetRole !== role) return `${name(event.targetRole)}在启动应急泵，你们继续抢修`;
      const left = Math.max(0, event.requiredTaps - event.tapsDone);
      return left > 0 ? `狂点应急泵，还要点 ${left} 下` : '应急泵已启动';
    }
    case 'CODE':
    case 'IGNITION':
      if (event.kind === 'IGNITION' && event.stage === 'hold') {
        return '三人一起按住点火钮，不要松手';
      }
      if (event.holderRole === role) {
        return event.codeAnnounced
          ? '密钥已传达，等队友输入'
          : `把密钥念给${name(event.entererRole)}，念完点「已传达」`;
      }
      if (event.entererRole === role) {
        return event.codeAnnounced
          ? '按顺序输入密钥'
          : `听${name(event.holderRole)}念密钥，然后按顺序输入`;
      }
      return `等${name(event.holderRole)}和${name(event.entererRole)}处理密钥`;
  }
}

function holders(room: RoomState): string[] {
  return room.players
    .filter((player) => player.isHoldingEmergency && (player.isBot || player.isConnected))
    .map((player) => player.clientId);
}

/** Players whose hand on the button counts: crew at their post. */
function onDuty(room: RoomState): number {
  return room.players.filter((player) => player.isBot || player.isConnected).length;
}

/** True when this player's holding counts for the current event. */
function mayHold(event: EmergencyEvent, role: PlayerRole): boolean {
  if (event.kind === 'IGNITION') return event.stage === 'hold';
  return event.kind === 'HOLD' && event.targetRole === role;
}

/** Press or release of the emergency button. */
export function setHold(
  room: RoomState,
  host: EmergencyHost,
  runtime: EmergencyRuntime,
  role: PlayerRole,
  clientId: string,
  down: boolean,
): void {
  const event = room.emergency;
  const player = room.players.find((item) => item.clientId === clientId);
  if (!event || !player) return;

  if (!mayHold(event, role)) {
    player.isHoldingEmergency = false;
    return;
  }
  if (down === player.isHoldingEmergency) return;
  player.isHoldingEmergency = down;
  if (down) host.log('EMERGENCY_HOLD', '按住应急手柄', clientId);
  runtime.allHeldSince =
    event.kind === 'IGNITION' && holders(room).length >= onDuty(room) ? host.simNow : null;
}

export function tap(room: RoomState, host: EmergencyHost, role: PlayerRole, clientId: string): void {
  const event = room.emergency;
  if (!event || event.kind !== 'TAPS' || event.targetRole !== role) return;
  event.tapsDone += 1;
  event.progress = Math.min(1, event.tapsDone / event.requiredTaps);
  if (event.tapsDone >= event.requiredTaps) {
    succeed(room, host, '应急泵启动成功', clientId);
  }
}

/** One colour keyed in. A wrong colour costs a little hull and clears what was typed. */
export function inputCode(
  room: RoomState,
  host: EmergencyHost,
  runtime: EmergencyRuntime,
  role: PlayerRole,
  clientId: string,
  colour: ControlColor,
): void {
  const event = room.emergency;
  if (!event || event.entererRole !== role || !event.code) return;
  if (event.kind === 'IGNITION' && event.stage !== 'code') return;

  const expected = event.code[event.entered.length];
  if (colour !== expected) {
    event.entered = [];
    event.progress = 0;
    host.log(
      'EMERGENCY_FAIL',
      `密钥第 ${event.entered.length + 1} 位输错，从头输入，船体 -${WRONG_COLOUR_HEALTH_COST}`,
      clientId,
    );
    host.announce(`❌ 密钥输错，从头再输（船体 -${WRONG_COLOUR_HEALTH_COST}）`, role);
    host.damage(WRONG_COLOUR_HEALTH_COST);
    return;
  }

  event.entered = [...event.entered, colour];
  event.progress = event.entered.length / event.code.length;
  if (event.entered.length < event.code.length) return;

  if (event.kind === 'IGNITION') {
    event.stage = 'hold';
    event.deadlineAt = host.simNow + IGNITION_CODE_WINDOW_MS;
    event.holdAccumulatedMs = 0;
    event.progress = 0;
    for (const player of room.players) player.isHoldingEmergency = false;
    runtime.allHeldSince = null;
    host.log('EMERGENCY_HOLD', '点火密钥正确，等待全员长按', clientId);
    host.announce('🔓 点火密钥正确！三人一起按住点火钮！');
    return;
  }
  succeed(room, host, '应急密钥输入正确', clientId);
}

/** The code holder passes the code on. Only then may the enterer's screen show it. */
export function announceCode(room: RoomState, host: EmergencyHost, role: PlayerRole): void {
  const event = room.emergency;
  if (!event || event.holderRole !== role || event.codeAnnounced || !event.code) return;
  if (event.kind === 'IGNITION' && event.stage !== 'code') return;
  event.codeAnnounced = true;
  host.announce(`🔑 ${ROLE_NAMES[role]}传达密钥：${formatCode(event.code)}`, event.entererRole);
}

/** Progress and timeouts. Returns false when the match has ended. */
export function tickEmergency(
  room: RoomState,
  host: EmergencyHost,
  runtime: EmergencyRuntime,
): EmergencyTick {
  const event = room.emergency;
  if (!event) return 'running';

  if (event.kind === 'HOLD') {
    // Must be one unbroken hold: letting go starts the two seconds again.
    event.holdAccumulatedMs = holders(room).length > 0 ? event.holdAccumulatedMs + TICK_MS : 0;
    event.progress = Math.min(1, event.holdAccumulatedMs / event.requiredHoldMs);
    if (event.holdAccumulatedMs >= event.requiredHoldMs) {
      succeed(room, host, '应急手柄已稳住');
    }
  } else if (event.kind === 'IGNITION' && event.stage === 'hold') {
    // The three must hold together: progress is the longest unbroken stretch so far.
    if (runtime.allHeldSince !== null && holders(room).length < onDuty(room)) {
      runtime.allHeldSince = null;
    }
    event.holdAccumulatedMs = Math.max(
      event.holdAccumulatedMs,
      runtime.allHeldSince === null ? 0 : host.simNow - runtime.allHeldSince,
    );
    event.progress = Math.min(1, event.holdAccumulatedMs / event.requiredHoldMs);
    if (event.holdAccumulatedMs >= event.requiredHoldMs) {
      host.log('EMERGENCY_SUCCESS', '曲速点火成功');
      room.emergency = null;
      for (const player of room.players) {
        player.isHoldingEmergency = false;
        player.stats.crewEmergenciesDone += 1;
      }
      return 'ignited';
    }
  }

  if (host.simNow < event.deadlineAt) return 'running';

  if (event.kind === 'IGNITION') {
    host.log('EMERGENCY_FAIL', event.stage === 'code' ? '点火密钥未能及时输入' : '三人未能一起按满');
    room.emergency = null;
    for (const player of room.players) {
      player.isHoldingEmergency = false;
      player.stats.crewEmergenciesFailed += 1;
    }
    return 'ignition_failed';
  }

  host.log('EMERGENCY_FAIL', `${KIND_TITLES[event.kind]}超时未完成，船体 -${event.damageOnFail}`);
  const target = room.players.find((player) =>
    event.kind === 'CODE'
      ? event.entererRole === player.role
      : event.targetRole === player.role,
  );
  if (target) target.stats.emergenciesFailed += 1;
  host.close();
  return host.damage(event.damageOnFail) ? 'running' : 'match_over';
}

function succeed(room: RoomState, host: EmergencyHost, detail: string, actorId?: string): void {
  const event = room.emergency;
  if (!event) return;
  host.log('EMERGENCY_SUCCESS', detail, actorId);
  const target = room.players.find((player) => player.role === event.targetRole);
  if (target) target.stats.emergenciesDone += 1;
  host.reward();
  host.close();
}
