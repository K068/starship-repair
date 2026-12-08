/**
 * 错位视野 · 共享类型
 *
 * 玩法模型来自早期 demo：5 个符号 → 6 个控件的固定映射，3 波危机，90 秒硬上限。
 * 三端信息隔离：A 只出符号、B 只有控件、C 只有手册。
 */

export const GAME_DURATION_SEC = 90;
export const MAX_PLAYERS = 3;
export const ROOM_ID_LENGTH = 4;

/** 泄压：需三端同时按住满 2 秒，且三端按下时刻误差 ≤ 2 秒 */
export const VENT_HOLD_MS = 2000;
export const VENT_TOLERANCE_MS = 2000;
/** B 按耗电开关 → C 屏断电时长 */
export const BLACKOUT_DURATION_MS = 3000;
/** 误触后操作锁定时长 */
export const LOCK_DURATION_MS = 1100;
/** 步骤之间 / 波次之间的停顿 */
export const STEP_GAP_MS = 800;
export const WAVE_GAP_MS = 2200;
export const READY_HOLD_MS = 2600;
/** 捣乱鬼效果持续时长 */
export const IMP_DURATION_MS = 4200;
export const IMP_EFFECT_MS = 5200;

export type PlayerRole = 'radar' | 'operator' | 'manual';

export const ALL_ROLES: readonly PlayerRole[] = ['radar', 'operator', 'manual'] as const;

/** 再来一局时轮岗：radar → operator → manual → radar */
export function rotateRole(role: PlayerRole): PlayerRole {
  const index = ALL_ROLES.indexOf(role);
  return ALL_ROLES[(index + 1) % ALL_ROLES.length];
}

/* ───────── 符号与控件 ───────── */

export type SymKey = 'tri' | 'dia' | 'dot' | 'sq' | 'vent';

export const ALL_SYMS: readonly SymKey[] = ['tri', 'dia', 'dot', 'sq', 'vent'] as const;

/** B 端可操作的 6 个控件（外加只用于泄压的红钮与耗电黄钮） */
export type ControlId = 'leverL' | 'leverR' | 'slider' | 'cableRed' | 'cableBlue' | 'cableYel';

export type LeverPos = 'up' | 'down';

/** B 端上报的操作 */
export type OpKind = 'lever' | 'slider' | 'cable' | 'emg' | 'power';

export type GamePhase = 'LOBBY' | 'READY' | 'PLAYING' | 'WAVE_CLEAR' | 'RESULT';

export type VentStatus = 'idle' | 'hold' | 'desync';

export type SfxType =
  | 'click'
  | 'tick'
  | 'ok'
  | 'error'
  | 'alarm'
  | 'blackout'
  | 'vent_ok'
  | 'imp'
  | 'explosion'
  | 'victory';

export type GameRating = 'S' | 'A' | 'B' | 'C';

/* ───────── 玩家 ───────── */

export interface PlayerStats {
  /** 按对的次数 */
  correctOps: number;
  /** 误触次数 */
  wrongOps: number;
  /** 按耗电开关次数（B 专属） */
  blackoutsCaused: number;
  /** 成功泄压次数 */
  vents: number;
  /** 泄压按下时刻与三端最早时刻的差（毫秒），用于评「谁慢了」 */
  ventDelayMs: number;
}

export interface Player {
  clientId: string;
  socketId: string | null;
  name: string;
  role: PlayerRole;
  isHost: boolean;
  isReady: boolean;
  isBot: boolean;
  isConnected: boolean;
  isHoldingVent: boolean;
  stats: PlayerStats;
}

/* ───────── 控件状态 ───────── */

export interface ControlsState {
  leverL: LeverPos;
  leverR: LeverPos;
  /** 0..1，>= 0.82 判定为「推到右」 */
  slider: number;
  /** true = 插着，false = 拔掉 */
  cableRed: boolean;
  cableBlue: boolean;
  cableYel: boolean;
}

export interface VentState {
  status: VentStatus;
  /** 三端按下时刻的最大误差（毫秒） */
  diffMs: number | null;
  /** 0..1，按住进度 */
  progress: number;
  /** 当前有几端按着 */
  holdingCount: number;
}

export interface ImpState {
  until: number;
  text: string;
  /** B 端面板被翻 180° */
  flipUntil: number;
  /** B 端左右阀门被对调 */
  swapUntil: number;
}

/* ───────── 手册 ───────── */

export interface ManualPage {
  /** 本页收录的符号（按顺序） */
  syms: SymKey[];
  /** 每个符号配的涂鸦图 */
  doodles: Partial<Record<SymKey, DoodleKey>>;
  /** 页脚手写提示 */
  note: string;
}

export type DoodleKey = 'valve' | 'slider' | 'lever' | 'cable' | 'gauge';

/* ───────── 日志 ───────── */

export type ActionLogType =
  | 'GAME_START'
  | 'WAVE_START'
  | 'STEP_START'
  | 'OP_CORRECT'
  | 'OP_WRONG'
  | 'STEP_TIMEOUT'
  | 'PRESSURE_BURST'
  | 'VENT_START'
  | 'VENT_DESYNC'
  | 'VENT_SUCCESS'
  | 'BLACKOUT'
  | 'IMP'
  | 'WAVE_CLEAR'
  | 'GAME_END';

export interface ActionLog {
  id: number;
  timestamp: number;
  elapsedSec: number;
  type: ActionLogType;
  actorClientId?: string;
  actorName?: string;
  actorRole?: PlayerRole;
  detail: string;
}

/* ───────── 结算 ───────── */

export interface AiAward {
  role: PlayerRole;
  playerName: string;
  title: string;
  roast: string;
}

export interface AiBattleReport {
  headline: string;
  shipFate: string;
  awards: AiAward[];
  generatedBy: 'llm' | 'fallback';
}

export interface GameResult {
  victory: boolean;
  /** timeout = 90 秒到点飞船爆炸；clear = 三波全部解除 */
  reason: 'timeout' | 'clear';
  rating: GameRating;
  elapsedSec: number;
  mistakes: number;
  misTouch: number;
  vents: number;
  blackouts: number;
  imps: number;
  wavesCleared: number;
  reportStatus: 'pending' | 'ready';
  report: AiBattleReport | null;
}

/* ───────── 房间 ───────── */

export interface RoomState {
  roomId: string;
  phase: GamePhase;
  /** 当前波次下标 0..2 */
  wave: number;
  /** 当前波内的步下标 */
  step: number;
  /** 当前符号；步骤间停顿时为 null */
  sym: SymKey | null;
  /** 步骤截止时刻（服务端毫秒时间戳） */
  stepDeadlineAt: number;
  stepDurSec: number;
  /** 停顿结束时刻；0 表示不在停顿中 */
  holdUntil: number;
  /** 全局 90 秒剩余 */
  timeLeftSec: number;
  startedAt: number;
  endedAt: number;
  pressure: number;
  flow: number;
  pressureTarget: number;
  flowTarget: number;
  controls: ControlsState;
  emg: Record<PlayerRole, boolean>;
  pressTs: Record<PlayerRole, number>;
  vent: VentState;
  /** 误触锁定截止时刻 */
  lockUntil: number;
  mistakes: number;
  misTouch: number;
  vents: number;
  blackouts: number;
  impCount: number;
  /** 本局剩余的捣乱鬼出场预算（保底用，耗尽后不再自动出场） */
  impBudget: number;
  blackoutUntil: number;
  blackoutBy: PlayerRole | '';
  /** 手册当前页（由服务端按当前符号下发，C 端只管翻） */
  page: number;
  imp: ImpState;
  players: Player[];
  actionLogs: ActionLog[];
  result: GameResult | null;
  createdAt: number;
  updatedAt: number;
}

/** 客户端快照：按角色裁剪后的房间视图 */
export interface ClientRoomView {
  roomId: string;
  selfClientId: string;
  selfRole: PlayerRole;
  phase: GamePhase;
  wave: number;
  waveTitle: string;
  step: number;
  stepCount: number;
  /** 当前符号：A / C 可见；B 永远为 null —— B 必须靠嘴听 */
  sym: SymKey | null;
  stepDeadlineAt: number;
  stepDurSec: number;
  holdUntil: number;
  timeLeftSec: number;
  pressure: number;
  flow: number;
  /** B 端可见并可操作；A 端只拿到左右阀回显；C 端拿不到 */
  controls: ControlsState | null;
  /** 只有 A 能拿到左右阀状态，用来在面板上回显 */
  leverEcho: { leverL: LeverPos; leverR: LeverPos } | null;
  emg: Record<PlayerRole, boolean>;
  /** 泄压钮此刻能不能按（泄压步进行中且不在步骤停顿）。B 靠这个知道红钮亮了 */
  ventArmed: boolean;
  vent: VentState;
  lockUntil: number;
  mistakes: number;
  misTouch: number;
  vents: number;
  blackouts: number;
  impCount: number;
  blackoutUntil: number;
  blackoutBy: PlayerRole | '';
  /** C 端手册当前页 */
  page: number;
  imp: ImpState;
  /** B 端面板是否被捣乱鬼翻转 / 阀门是否被对调（只对 B 生效） */
  panelFlipped: boolean;
  valvesSwapped: boolean;
  players: Player[];
  actionLogs: ActionLog[];
  result: GameResult | null;
  serverNow: number;
}
