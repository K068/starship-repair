import type { ClientRoomView, ControlId, PlayerRole, SfxType } from './types.js';

export const SOCKET_EVENTS = {
  ROOM_CREATE: 'room:create',
  ROOM_JOIN: 'room:join',
  ROOM_TOGGLE_READY: 'room:toggle_ready',
  ROOM_SELECT_ROLE: 'room:select_role',
  ROOM_ADD_BOT: 'room:add_bot',
  ROOM_REMOVE_BOT: 'room:remove_bot',
  ROOM_START_GAME: 'room:start_game',
  ROOM_REMATCH: 'room:rematch',
  /** 三端统一的操作上报入口：A 的泄压钮、B 的六个控件、C 的泄压钮都走这里 */
  GAME_OP: 'game:op',
  ROOM_JOINED: 'room:joined',
  GAME_STATE_UPDATE: 'game:state_update',
  GAME_SFX_TRIGGER: 'game:sfx_trigger',
  GAME_ERROR: 'game:error',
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
}

export interface RoomRematchPayload {
  roomId: string;
  clientId: string;
  rotateRoles?: boolean;
}

/**
 * 操作上报。服务端从 socket 闭包取真实 role，不信 payload 里的任何身份字段。
 *   lever  —— controlId: 'leverL' | 'leverR'，value: 'up' | 'down'
 *   slider —— controlId: 'slider'，value: 0..1，action: 'commit' 表示松手提交
 *   cable  —— controlId: 'cableRed' | 'cableBlue' | 'cableYel'（拔插切换）
 *   emg    —— action: 'press' | 'release'（三端各自的泄压钮）
 *   power  —— B 的耗电开关，按一次 C 屏断电
 */
export interface GameOpPayload {
  roomId: string;
  clientId: string;
  op: 'lever' | 'slider' | 'cable' | 'emg' | 'power';
  controlId?: ControlId;
  value?: string | number;
  action?: 'press' | 'release' | 'commit';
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
  [SOCKET_EVENTS.ROOM_SELECT_ROLE]: (payload: RoomSelectRolePayload) => void;
  [SOCKET_EVENTS.ROOM_ADD_BOT]: (payload: RoomBotPayload) => void;
  [SOCKET_EVENTS.ROOM_REMOVE_BOT]: (payload: RoomBotPayload) => void;
  [SOCKET_EVENTS.ROOM_START_GAME]: (payload: RoomStartGamePayload) => void;
  [SOCKET_EVENTS.ROOM_REMATCH]: (payload: RoomRematchPayload) => void;
  [SOCKET_EVENTS.GAME_OP]: (payload: GameOpPayload) => void;
}

export interface ServerToClientEvents {
  [SOCKET_EVENTS.ROOM_JOINED]: (payload: RoomJoinedPayload) => void;
  [SOCKET_EVENTS.GAME_STATE_UPDATE]: (payload: GameStateUpdatePayload) => void;
  [SOCKET_EVENTS.GAME_SFX_TRIGGER]: (payload: GameSfxTriggerPayload) => void;
  [SOCKET_EVENTS.GAME_ERROR]: (payload: GameErrorPayload) => void;
}
