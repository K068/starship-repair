import { io, type Socket } from 'socket.io-client';
import {
  SOCKET_EVENTS,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '@starship/shared';

export type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let socket: TypedSocket | null = null;

export function getSocket(): TypedSocket {
  if (!socket) {
    // 公网发布后握手必须带 sharecode，否则网关 403；本地没有这个参数时为空，不影响
    let share = '';
    try {
      share = new URLSearchParams(location.search).get('sharecode') || '';
    } catch {
      share = '';
    }
    socket = io({
      autoConnect: true,
      auth: { statePatches: 1 },
      transports: ['websocket', 'polling'],
      ...(share ? { query: { sharecode: share } } : {}),
    });
  }
  return socket;
}

export { SOCKET_EVENTS };
