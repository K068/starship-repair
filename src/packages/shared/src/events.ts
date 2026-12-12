import type {
  ActionType,
  ClientRoomView,
  ControlColor,
  PlayerRole,
  SfxType,
} from './types.js';

export const SOCKET_EVENTS = {
  ROOM_CREATE: 'room:create',
  ROOM_JOIN: 'room:join',
  ROOM_TOGGLE_READY: 'room:toggle_ready',
  ROOM_SELECT_ROLE: 'room:select_role',
  ROOM_ADD_BOT: 'room:add_bot',
  ROOM_REMOVE_BOT: 'room:remove_bot',
  ROOM_START_GAME: 'room:start_game',
  ROOM_REMATCH: 'room:rematch',
  ROOM_LEAVE: 'room:leave',
  ROOM_DISMISS_BRIEFING: 'room:dismiss_briefing',
  GAME_OPERATE_CONTROL: 'game:operate_control',
  GAME_RADAR_DENOISE: 'game:radar_denoise',
  GAME_RADAR_STABILIZE: 'game:radar_stabilize',
  GAME_MANUAL_CRANK: 'game:manual_crank',
  GAME_CALIBRATE_ADJUST: 'game:calibrate_adjust',
  GAME_EMERGENCY_HOLD_START: 'game:emergency_hold_start',
  GAME_EMERGENCY_HOLD_END: 'game:emergency_hold_end',
  TRAIN: 'room:train',
  DIFFICULTY: 'room:difficulty',
  GAME_ROUTE: 'game:route',
  GAME_EMERGENCY_TAP: 'game:emergency_tap',
  GAME_EMERGENCY_CODE_INPUT: 'game:emergency_code_input',
  GAME_EMERGENCY_ANNOUNCE_CODE: 'game:emergency_announce_code',
  GAME_RADAR_REPORT: 'game:radar_report',
  GAME_RADAR_CORRECTION: 'game:radar_correction',
  ROOM_JOINED: 'room:joined',
  ROOM_LEFT: 'room:left',
  GAME_STATE_UPDATE: 'game:state_update',
  GAME_STATE_PATCH: 'game:state_patch',
  GAME_STATE_RESYNC: 'game:state_resync',
  GAME_SFX_TRIGGER: 'game:sfx_trigger',
  GAME_ERROR: 'game:error',
  VOICE: 'voice:signal',
} as const;

export type SocketEventName = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS];

export interface RoomCreatePayload {
  clientId: string;
  playerName: string;
  preferredRole?: PlayerRole;
}

export interface RoomJoinPayload {
  roomId: string;
  clientId: string;
  playerName: string;
  preferredRole?: PlayerRole;
}

export interface RoomToggleReadyPayload {
  roomId: string;
  clientId: string;
}

export interface RoomSelectRolePayload {
  roomId: string;
  clientId: string;
  role: PlayerRole | 'random';
}

export interface RoomBotPayload {
  roomId: string;
  clientId: string;
}

export interface RoomStartGamePayload {
  roomId: string;
  clientId: string;
  skipBriefing?: boolean;
}

export interface RoomRematchPayload {
  roomId: string;
  clientId: string;
  rotateRoles?: boolean;
  quick?: boolean;
}

export interface RoomActionPayload {
  roomId: string;
  clientId: string;
}

export interface GameOperateControlPayload {
  roomId: string;
  clientId: string;
  controlId: string;
  actionType: ActionType;
}

export interface GameRadarActionPayload {
  roomId: string;
  clientId: string;
}

export interface GameManualCrankPayload {
  roomId: string;
  clientId: string;
}

export interface GameCalibrateAdjustPayload {
  roomId: string;
  clientId: string;
  delta: number;
}

/** Emergency directives need only the sender's identity; the server knows the rest. */
export type GameEmergencyHoldPayload = GameRadarActionPayload;

export interface GameEmergencyCodeInputPayload {
  roomId: string;
  clientId: string;
  color: ControlColor;
}

export interface GameCrisisActionPayload {
  roomId: string;
  clientId: string;
  crisisId: string;
}

export interface RoomJoinedPayload {
  roomId: string;
  playerId: string;
}

export interface RoomLeftPayload {
  roomId: string;
  clientId: string;
}

export interface GameStateUpdatePayload {
  state: ClientRoomView;
}

// Deltas replace whole top-level fields. A null explicitly clears a field.
export interface GameStatePatchPayload {
  roomId: string;
  baseVersion: number;
  changes: Partial<ClientRoomView> & Pick<ClientRoomView, 'stateVersion'>;
}

export interface GameSfxTriggerPayload {
  type: SfxType;
  message?: string;
  /** When set, only players with this role should receive the event. */
  targetRole?: PlayerRole;
  /** Distinct audible/visual category for a broadcast that must not expose secrets. */
  sensitive?: boolean;
}

export interface GameErrorPayload {
  code: string;
  message: string;
}

export type VoicePacket = { roomId: string; peer: string } & (
  | { kind: 'join'; codec?: 'ima4' }
  | { kind: 'leave' }
  | { kind: 'audio'; data: ArrayBuffer | Uint8Array }
);

export interface ClientToServerEvents {
  [SOCKET_EVENTS.GAME_STATE_RESYNC]: () => void;
  [SOCKET_EVENTS.ROOM_CREATE]: (payload: RoomCreatePayload) => void;
  [SOCKET_EVENTS.ROOM_JOIN]: (payload: RoomJoinPayload) => void;
  [SOCKET_EVENTS.ROOM_TOGGLE_READY]: (payload: RoomToggleReadyPayload) => void;
  [SOCKET_EVENTS.ROOM_SELECT_ROLE]: (payload: RoomSelectRolePayload) => void;
  [SOCKET_EVENTS.ROOM_ADD_BOT]: (payload: RoomBotPayload) => void;
  [SOCKET_EVENTS.ROOM_REMOVE_BOT]: (payload: RoomBotPayload) => void;
  [SOCKET_EVENTS.ROOM_START_GAME]: (payload: RoomStartGamePayload) => void;
  [SOCKET_EVENTS.ROOM_REMATCH]: (payload: RoomRematchPayload) => void;
  [SOCKET_EVENTS.ROOM_LEAVE]: (payload: RoomActionPayload) => void;
  [SOCKET_EVENTS.ROOM_DISMISS_BRIEFING]: (payload: RoomActionPayload) => void;
  [SOCKET_EVENTS.GAME_OPERATE_CONTROL]: (payload: GameOperateControlPayload) => void;
  [SOCKET_EVENTS.GAME_RADAR_DENOISE]: (payload: GameRadarActionPayload) => void;
  [SOCKET_EVENTS.GAME_RADAR_STABILIZE]: (payload: GameRadarActionPayload) => void;
  [SOCKET_EVENTS.GAME_MANUAL_CRANK]: (payload: GameManualCrankPayload) => void;
  [SOCKET_EVENTS.GAME_CALIBRATE_ADJUST]: (payload: GameCalibrateAdjustPayload) => void;
  [SOCKET_EVENTS.GAME_EMERGENCY_HOLD_START]: (payload: GameEmergencyHoldPayload) => void;
  [SOCKET_EVENTS.GAME_EMERGENCY_HOLD_END]: (payload: GameEmergencyHoldPayload) => void;
  [SOCKET_EVENTS.TRAIN]: (payload: GameRadarActionPayload & { action: string; id?: string; step?: number }) => void;
  [SOCKET_EVENTS.DIFFICULTY]: (payload: GameRadarActionPayload & { difficulty: import('./types.js').Difficulty }) => void;
  [SOCKET_EVENTS.GAME_ROUTE]: (payload: GameRadarActionPayload & { id: string; step: number; choice: number }) => void;
  [SOCKET_EVENTS.GAME_EMERGENCY_TAP]: (payload: GameEmergencyHoldPayload) => void;
  [SOCKET_EVENTS.GAME_EMERGENCY_CODE_INPUT]: (payload: GameEmergencyCodeInputPayload) => void;
  [SOCKET_EVENTS.GAME_EMERGENCY_ANNOUNCE_CODE]: (payload: GameEmergencyHoldPayload) => void;
  [SOCKET_EVENTS.GAME_RADAR_REPORT]: (payload: GameCrisisActionPayload) => void;
  [SOCKET_EVENTS.GAME_RADAR_CORRECTION]: (payload: GameCrisisActionPayload) => void;
  [SOCKET_EVENTS.VOICE]: (payload: VoicePacket) => void;
}

export interface ServerToClientEvents {
  [SOCKET_EVENTS.GAME_STATE_PATCH]: (payload: GameStatePatchPayload) => void;
  [SOCKET_EVENTS.ROOM_JOINED]: (payload: RoomJoinedPayload) => void;
  [SOCKET_EVENTS.ROOM_LEFT]: (payload: RoomLeftPayload) => void;
  [SOCKET_EVENTS.GAME_STATE_UPDATE]: (payload: GameStateUpdatePayload) => void;
  [SOCKET_EVENTS.GAME_SFX_TRIGGER]: (payload: GameSfxTriggerPayload) => void;
  [SOCKET_EVENTS.GAME_ERROR]: (payload: GameErrorPayload) => void;
  [SOCKET_EVENTS.VOICE]: (payload: VoicePacket) => void;
}
