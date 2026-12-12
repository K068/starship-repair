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

/**
 * Radar-only cipher vocabulary. These colours and shapes never appear on B's
 * console, so A's call sign cannot be pressed directly — C's handbook is the
 * only place where a cue is paired with the control B must touch.
 */
export type CueColor = 'orange' | 'purple' | 'teal' | 'pink';

export const CUE_COLORS: readonly CueColor[] = ['orange', 'purple', 'teal', 'pink'] as const;

export type CueIcon =
  | 'circle'
  | 'square'
  | 'diamond'
  | 'plus'
  | 'crescent'
  | 'hexagon'
  | 'ring'
  | 'chevron';

export const CUE_ICONS: readonly CueIcon[] = [
  'circle',
  'square',
  'diamond',
  'plus',
  'crescent',
  'hexagon',
  'ring',
  'chevron',
] as const;

export type ControlType = 'button' | 'toggle' | 'valve' | 'guard' | 'lever' | 'cable';

export const CONTROL_TYPES: readonly ControlType[] = [
  'button',
  'toggle',
  'valve',
  'guard',
  'lever',
  'cable',
] as const;

export type ActionType =
  | 'tap'
  | 'double_tap'
  | 'toggle_on'
  | 'toggle_off'
  | 'rotate_cw'
  | 'rotate_ccw'
  | 'guard_press'
  | 'lever_up'
  | 'lever_down'
  | 'plug';

export const ACTION_TYPES: readonly ActionType[] = [
  'tap',
  'double_tap',
  'toggle_on',
  'toggle_off',
  'rotate_cw',
  'rotate_ccw',
  'guard_press',
  'lever_up',
  'lever_down',
  'plug',
] as const;

/** What each kind of control can physically do. */
export const VALID_ACTIONS_BY_CONTROL_TYPE: Record<ControlType, readonly ActionType[]> = {
  guard: ['guard_press'],
  lever: ['lever_up', 'lever_down'],
  cable: ['plug'],
  button: ['tap', 'double_tap'],
  toggle: ['toggle_on', 'toggle_off'],
  valve: ['rotate_cw', 'rotate_ccw'],
};

/** The console is 8 keys cut from one mold: 4 square seats, 2 tall bays, 2 knobs. */
export const CONTROL_TYPE_COUNTS: Readonly<Record<ControlType, number>> = {
  button: 2,
  guard: 1,
  cable: 1,
  lever: 1,
  toggle: 1,
  valve: 2,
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

export type GamePhase = 'LOBBY' | 'BRIEFING' | 'PLAYING' | 'RESULT';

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
  /** Emergencies this player was assigned and finished. */
  emergenciesDone: number;
  emergenciesFailed: number;
  /** Crew-wide emergencies (the final ignition) this player took part in. */
  crewEmergenciesDone: number;
  crewEmergenciesFailed: number;
  crisisTimeouts: number;
  /** Role-specific contributions, so A/C are measured by more than B's key presses. */
  radarReports: number;
  radarCorrections: number;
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
  /** The player is holding the emergency handle right now. */
  isHoldingEmergency: boolean;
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
  /** Toggle position: unknown until first moved. */
  state?: 'idle' | 'on' | 'off';
}

export interface CrisisVisualCue {
  /** Radar cipher symbol; deliberately disjoint from every ControlIcon. */
  icon: CueIcon;
  /** Radar cipher colour; deliberately disjoint from every ControlColor. */
  waveColor: CueColor;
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

/**
 * The handbook page C receives. It deliberately carries no live fault state:
 * no active branch, no call sign, no step progress, no deadline. A must report
 * the cue and the branch; C finds the line by cue and reads it.
 */
export interface ClientManualRule {
  ruleId: string;
  ruleNumber: number;
  category: ManualCategory;
  title: string;
  visualCue: CrisisVisualCue;
  steps: CrisisStep[];
  condition?: RuleCondition;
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
  /** False until the radar reports it, or someone completes its first step. */
  reported: boolean;
  /** True once the radar has broadcast the true first step of a tampered line. */
  corrected: boolean;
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
  /** False until the radar reports it; a report is what tells the rest of the crew which line this is. */
  reported?: boolean;
  /** True when this fault's handbook line has been tampered with; radar only. */
  tampered?: boolean;
  /** True when the radar has broadcast the true first step for a tampered handbook. */
  corrected?: boolean;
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

/** Mid-match directives that appear while faults keep ticking, plus the final ignition. */
export type EmergencyKind = 'HOLD' | 'TAPS' | 'CODE' | 'IGNITION';

export interface EmergencyEvent {
  id: string;
  kind: EmergencyKind;
  startedAt: number;
  deadlineAt: number;
  damageOnFail: number;
  /** Role that must hold or tap. */
  targetRole?: PlayerRole;
  /** Role whose screen shows the code, and the role that must key it in. */
  holderRole?: PlayerRole;
  entererRole?: PlayerRole;
  code?: ControlColor[];
  /** The holder has passed the code on; the enterer's screen may now show it. */
  codeAnnounced: boolean;
  /** Colours keyed in so far. */
  entered: ControlColor[];
  requiredTaps: number;
  tapsDone: number;
  requiredHoldMs: number;
  holdAccumulatedMs: number;
  progress: number;
  /** Ignition only: key in the code first, then everyone holds. */
  stage: 'code' | 'hold';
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
  | 'EMERGENCY_START'
  | 'EMERGENCY_HOLD'
  | 'EMERGENCY_SUCCESS'
  | 'EMERGENCY_FAIL'
  | 'RADAR_REPORT'
  | 'RADAR_CORRECTION'
  | 'ROUTE'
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

export interface RouteEvent {
  id: string;
  name: string;
  signal: string;
  legs: { role: PlayerRole; inputs: string[]; outputs: string[] }[];
  passes: { name: string; role: PlayerRole; at: number; automated: boolean; signal: string }[];
  deadline: number;
  mistakes: number;
  status: 'active' | 'expired' | 'complete' | 'interrupted';
  seconds: number;
  charges: number;
  applied: number;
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
  route: RouteEvent | null;
  emergency: EmergencyEvent | null;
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
  /** The code is blanked unless this player may see it. */
  route: RouteEvent | null;
  emergency: EmergencyEvent | null;
  actionLogs: ActionLog[];
  result: GameResult | null;
  serverNow: number;
  serverSentAt: number;
  /** Simulated server-clock speed; 1 in production, higher in accelerated tests. */
  serverTimeScale: number;
}
