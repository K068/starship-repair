import type { ActionType, ClientRoomView, SfxType } from './types.js';

export const SOCKET_EVENTS = {
  ROOM_CREATE: 'room:create',
  ROOM_JOIN: 'room:join',
  ROOM_TOGGLE_READY: 'room:toggle_ready',
  ROOM_ADD_BOT: 'room:add_bot',
  ROOM_REMOVE_BOT: 'room:remove_bot',
  ROOM_START_GAME: 'room:start_game',
  ROOM_REMATCH: 'room:rematch',
  GAME_OPERATE_CONTROL: 'game:operate_control',
  GAME_SYNC_HOLD_START: 'game:sync_hold_start',
  GAME_SYNC_HOLD_END: 'game:sync_hold_end',
  ROOM_JOINED: 'room:joined',
  GAME_STATE_UPDATE: 'game:state_update',
  GAME_SFX_TRIGGER: 'game:sfx_trigger',
  GAME_ERROR: 'game:error',
} as const;

export type SocketEventName = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS];

export interface RoomCreatePayload {
  clientId: string;
  playerName: string;
}

export interface RoomJoinPayload {
  roomId: string;
  clientId: string;
  playerName: string;
}

export interface RoomToggleReadyPayload {
  roomId: string;
  clientId: string;
}

export interface RoomBotPayload {
  roomId: string;
  clientId: string;
}

export interface RoomStartGamePayload {
  roomId: string;
  clientId: string;
}

export interface RoomRematchPayload {
  roomId: string;
  clientId: string;
  rotateRoles?: boolean;
}

export interface GameOperateControlPayload {
  roomId: string;
  clientId: string;
  controlId: string;
  actionType: ActionType;
}

export interface GameSyncHoldPayload {
  roomId: string;
  clientId: string;
}

export interface RoomJoinedPayload {
  roomId: string;
  playerId: string;
}

export interface GameStateUpdatePayload {
  state: ClientRoomView;
}

export interface GameSfxTriggerPayload {
  type: SfxType;
  message?: string;
}

export interface GameErrorPayload {
  code: string;
  message: string;
}

export interface ClientToServerEvents {
  [SOCKET_EVENTS.ROOM_CREATE]: (payload: RoomCreatePayload) => void;
  [SOCKET_EVENTS.ROOM_JOIN]: (payload: RoomJoinPayload) => void;
  [SOCKET_EVENTS.ROOM_TOGGLE_READY]: (payload: RoomToggleReadyPayload) => void;
  [SOCKET_EVENTS.ROOM_ADD_BOT]: (payload: RoomBotPayload) => void;
  [SOCKET_EVENTS.ROOM_REMOVE_BOT]: (payload: RoomBotPayload) => void;
  [SOCKET_EVENTS.ROOM_START_GAME]: (payload: RoomStartGamePayload) => void;
  [SOCKET_EVENTS.ROOM_REMATCH]: (payload: RoomRematchPayload) => void;
  [SOCKET_EVENTS.GAME_OPERATE_CONTROL]: (payload: GameOperateControlPayload) => void;
  [SOCKET_EVENTS.GAME_SYNC_HOLD_START]: (payload: GameSyncHoldPayload) => void;
  [SOCKET_EVENTS.GAME_SYNC_HOLD_END]: (payload: GameSyncHoldPayload) => void;
}

export interface ServerToClientEvents {
  [SOCKET_EVENTS.ROOM_JOINED]: (payload: RoomJoinedPayload) => void;
  [SOCKET_EVENTS.GAME_STATE_UPDATE]: (payload: GameStateUpdatePayload) => void;
  [SOCKET_EVENTS.GAME_SFX_TRIGGER]: (payload: GameSfxTriggerPayload) => void;
  [SOCKET_EVENTS.GAME_ERROR]: (payload: GameErrorPayload) => void;
}
