export const GAME_DURATION_SEC = 120;
export const MAX_PLAYERS = 3;
export const ROOM_ID_LENGTH = 4;
export const BLACKOUT_POWER_THRESHOLD = 30;
export const BLACKOUT_DURATION_MS = 3000;
export const BRIEFING_DURATION_MS = 3000;
export const MAX_OVERCLOCK_LEVEL = 3;
/** Real-time countdowns keep ticking locally; show a stale link warning after this gap. */
export const STATE_STALE_MS = 1000;
export const MAX_HEADLINE_LENGTH = 30;
export const MAX_SHIP_FATE_LENGTH = 100;
export const MAX_AWARD_TITLE_LENGTH = 12;
export const MAX_AWARD_ROAST_LENGTH = 60;
/** Real-time countdowns between authoritative state pushes at normal game speed. */
export const STATE_BROADCAST_INTERVAL_MS = 500;
/** Keep transient B-side operation feedback visible for one simulated second. */
export const OPERATION_FEEDBACK_DURATION_MS = 1000;

export type PlayerRole = 'radar' | 'operator' | 'manual';

export const ALL_ROLES: readonly PlayerRole[] = ['radar', 'operator', 'manual'] as const;

/** Rotate player roles in fixed order: radar -> operator -> manual -> radar. */
export function rotateRole(role: PlayerRole): PlayerRole {
  const index = ALL_ROLES.indexOf(role);
  return ALL_ROLES[(index + 1) % ALL_ROLES.length];
}

export type ControlColor = 'red' | 'yellow' | 'blue' | 'green';

export const CONTROL_COLORS: readonly ControlColor[] = [
  'red',
  'yellow',
  'blue',
  'green',
] as const;

export type ControlIcon =
  | 'bolt'
  | 'flame'
  | 'skull'
  | 'wave'
  | 'gear'
  | 'biohazard'
  | 'star'
  | 'triangle';

export const CONTROL_ICONS: readonly ControlIcon[] = [
  'bolt',
  'flame',
  'skull',
  'wave',
  'gear',
  'biohazard',
  'star',
  'triangle',
] as const;

export type ControlType = 'button' | 'toggle' | 'valve';

export const CONTROL_TYPES: readonly ControlType[] = ['button', 'toggle', 'valve'] as const;

export type ActionType = 'tap' | 'double_tap' | 'toggle_on' | 'rotate_cw';

export const ACTION_TYPES: readonly ActionType[] = [
  'tap',
  'double_tap',
  'toggle_on',
  'rotate_cw',
] as const;

export const VALID_ACTIONS_BY_CONTROL_TYPE: Record<ControlType, readonly ActionType[]> = {
  button: ['tap', 'double_tap'],
  toggle: ['toggle_on'],
  valve: ['rotate_cw'],
};

export type ManualCategory = 'engine' | 'life_support' | 'circuit';

export const MANUAL_CATEGORIES: readonly ManualCategory[] = [
  'engine',
  'life_support',
  'circuit',
] as const;

export type RuleConditionType =
  | 'SHIP_HEALTH_GT_60'
  | 'SHARED_POWER_GTE_60'
  | 'RED_IN_TOP_ROW';

export type CrisisKind = 'sequence' | 'calibration';

export type GamePhase =
  | 'LOBBY'
  | 'BRIEFING'
  | 'PLAYING'
  | 'SYNC_RELEASE'
  | 'RESULT';

export type GameAct = 1 | 2 | 3 | 4;

export type GameRating = 'S' | 'A' | 'B' | 'C' | 'F';

export type DisruptType =
  | 'SHUFFLE_PANEL'
  | 'DOUBLE_POWER_COST'
  | 'RADAR_GLITCH'
  | 'FAKE_MANUAL_RULE';

export type SfxType =
  | 'click'
  | 'alarm'
  | 'error'
  | 'blackout'
  | 'sync_ok'
  | 'explosion'
  | 'victory';

export interface PlayerStats {
  correctOps: number;
  wrongOps: number;
  blackoutsCaused: number;
  syncHoldCount: number;
  syncDelayTotalMs: number;
  syncDelayAvgMs: number;
  crisisTimeouts: number;
  successfulSyncs: number;
  missedSyncs: number;
  /** Role-specific contributions, so A/C are measured by more than B's key presses. */
  radarAnnouncements: number;
  radarDenoise: number;
  radarStabilize: number;
  manualLookups: number;
  manualCranks: number;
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
  isHoldingSync: boolean;
  stats: PlayerStats;
}

/** Player projection sent to browsers; transport-level socket IDs stay on the server. */
export type ClientPlayer = Omit<Player, 'socketId'>;

export interface ControlItem {
  id: string;
  color: ControlColor;
  icon: ControlIcon;
  controlType: ControlType;
  position: number;
  state?: 'idle' | 'on';
}

export interface CrisisVisualCue {
  icon: ControlIcon;
  waveColor: ControlColor;
  gaugeLabel: string;
  gaugeLevel: 'low' | 'mid' | 'high' | 'critical';
}

export interface CrisisStep {
  controlId: string;
  color: ControlColor;
  icon: ControlIcon;
  controlType: ControlType;
  actionType: ActionType;
}

export interface RuleCondition {
  type: RuleConditionType;
  description: string;
  altSteps: CrisisStep[];
}

export type RuleBranch = 'primary' | 'alternate';

export interface RuleBranchEvaluation {
  type: RuleConditionType;
  description: string;
  branch: RuleBranch;
  label: string;
  evaluatedAt: number;
  snapshot: {
    shipHealth: number;
    sharedPower: number;
    redInTopRow: boolean;
  };
}

export interface ManualRule {
  ruleId: string;
  ruleNumber: number;
  category: ManualCategory;
  title: string;
  visualCue: CrisisVisualCue;
  steps: CrisisStep[];
  condition?: RuleCondition;
  isCorrupted: boolean;
  corruptedSteps?: CrisisStep[];
}

export interface ClientManualRule {
  ruleId: string;
  ruleNumber: number;
  category: ManualCategory;
  title: string;
  visualCue: CrisisVisualCue;
  steps: CrisisStep[];
  condition?: RuleCondition;
  activeBranch?: RuleBranchEvaluation;
  /** Call signs and step progress for currently active crises on this rule. */
  activeFaults: Array<{
    crisisId: string;
    callSign: 'ALPHA' | 'BRAVO';
    currentStepIndex: number;
    totalSteps: number;
    /** When set, C can prioritize the line closest to timing out. */
    deadlineAt: number;
  }>;
}

export interface CalibrationData {
  currentValue: number;
  targetMin: number;
  targetMax: number;
  holdAccumulatedMs: number;
  requiredHoldMs: number;
  progress: number;
  inZone: boolean;
}

export interface ClientOperatorCalibration {
  crisisId: string;
  callSign: 'ALPHA' | 'BRAVO';
  label: string;
  progress: number;
  inZone: boolean;
  deadlineAt: number;
  damageOnFail: number;
}

export interface ActiveCrisis {
  crisisId: string;
  /** Shared spoken call sign for simultaneous faults, e.g. ALPHA / BRAVO. */
  callSign: 'ALPHA' | 'BRAVO';
  kind: CrisisKind;
  ruleId: string;
  ruleNumber: number;
  ruleTitle: string;
  category: ManualCategory;
  visualCue: CrisisVisualCue;
  steps: CrisisStep[];
  currentStepIndex: number;
  startedAt: number;
  deadlineAt: number;
  damageOnFail: number;
  branch?: RuleBranchEvaluation;
  calibration?: CalibrationData;
}

export interface ClientActiveCrisis {
  crisisId: string;
  callSign: 'ALPHA' | 'BRAVO';
  kind: CrisisKind;
  category: ManualCategory;
  visualCue: CrisisVisualCue;
  totalSteps: number;
  currentStepIndex: number;
  startedAt: number;
  deadlineAt: number;
  damageOnFail: number;
  /** True when this line has the earliest deadline among concurrent faults. */
  isPriority?: boolean;
  branch?: RuleBranchEvaluation;
  calibration?: CalibrationData;
}

export interface DisruptEvent {
  type: DisruptType;
  label: string;
  description: string;
  startedAt: number;
  expiresAt: number | null;
  targetRuleNumber?: number;
}

export interface RadarAlert {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  createdAt: number;
  targetRuleNumber?: number;
}

export interface SyncWindow {
  active: boolean;
  syncIndex: 1 | 2 | 3;
  isFinalWarp: boolean;
  requiredHoldMs: number;
  baseRequiredHoldMs: number;
  startedAt: number;
  deadlineAt: number;
  holdingPlayerIds: string[];
  holdAccumulatedMs: number;
  progress: number;
  damageOnFail: number;
}

export type ActionLogType =
  | 'CRISIS_SPAWNED'
  | 'OP_CORRECT'
  | 'OP_WRONG'
  | 'CRISIS_RESOLVED'
  | 'CRISIS_TIMEOUT'
  | 'CALIBRATION_SOLVED'
  | 'OVERCLOCK'
  | 'RADAR_STABILIZE'
  | 'MANUAL_CRANK'
  | 'BLACKOUT_TRIGGERED'
  | 'DISRUPT_TRIGGERED'
  | 'SYNC_START'
  | 'SYNC_HOLD'
  | 'SYNC_SUCCESS'
  | 'SYNC_FAIL'
  | 'GAME_END';

export interface ActionLog {
  id: string;
  timestamp: number;
  elapsedSec: number;
  type: ActionLogType;
  actorClientId?: string;
  actorName?: string;
  actorRole?: PlayerRole;
  detail: string;
}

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
  reason: string;
  rating: GameRating;
  finalHealth: number;
  elapsedSec: number;
  reportStatus: 'pending' | 'ready';
  report: AiBattleReport | null;
}

export interface RoomState {
  roomId: string;
  phase: GamePhase;
  act: GameAct;
  elapsedSec: number;
  remainingSec: number;
  /** Increments on every authoritative panel shuffle; conditional questions must recheck. */
  panelLayoutVersion: number;
  /** Recent B-side operation result; harmless to all roles during play. */
  lastOperationFeedback: {
    crisisId: string;
    callSign: 'ALPHA' | 'BRAVO';
    correct: boolean;
    stepIndex: number;
    totalSteps: number;
    at: number;
  } | null;
  shipHealth: number;
  sharedPower: number;
  manualBlackoutUntil: number | null;
  radarNoiseLevel: number;
  radarStabilizeCooldownUntil: number | null;
  comboCount: number;
  overclockLevel: number;
  briefingEndsAt: number | null;
  briefingDismissedBy: string[];
  stateVersion: number;
  players: Player[];
  panelControls: ControlItem[];
  manualRules: ManualRule[];
  activeCrises: ActiveCrisis[];
  activeDisrupt: DisruptEvent | null;
  radarAlerts: RadarAlert[];
  syncWindow: SyncWindow | null;
  actionLogs: ActionLog[];
  result: GameResult | null;
  createdAt: number;
  updatedAt: number;
}

export interface ClientRoomView {
  roomId: string;
  selfClientId: string;
  selfRole: PlayerRole;
  phase: GamePhase;
  act: GameAct;
  elapsedSec: number;
  remainingSec: number;
  panelLayoutVersion: number;
  lastOperationFeedback: {
    crisisId: string;
    callSign: 'ALPHA' | 'BRAVO';
    correct: boolean;
    stepIndex: number;
    totalSteps: number;
    at: number;
  } | null;
  shipHealth: number;
  sharedPower: number;
  manualBlackoutUntil: number | null;
  isManualBlackout: boolean;
  radarNoiseLevel: number;
  radarStabilizeCooldownUntil: number | null;
  comboCount: number;
  overclockLevel: number;
  briefingEndsAt: number | null;
  briefingDismissedBy: string[];
  stateVersion: number;
  players: ClientPlayer[];
  panelControls: ControlItem[];
  manualRules: ClientManualRule[];
  activeCrises: ClientActiveCrisis[];
  operatorCalibration: ClientOperatorCalibration | null;
  activeDisrupt: DisruptEvent | null;
  radarAlerts: RadarAlert[];
  syncWindow: SyncWindow | null;
  actionLogs: ActionLog[];
  result: GameResult | null;
  serverNow: number;
  serverSentAt: number;
  /** Simulated server-clock speed; 1 in production, higher in accelerated tests. */
  serverTimeScale: number;
}
