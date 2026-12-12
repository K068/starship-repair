import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { SOCKET_EVENTS, type ClientToServerEvents, type ServerToClientEvents } from '@starship/shared';
import type { RoomManager } from './roomManager.js';

type Client = Socket<ClientToServerEvents, ServerToClientEvents>;
type Member = { socket: Client; roomId: string; id: string; nextFrame: number };
const members = new Map<string, Member>();

export function leaveVoice(socketId: string) {
  const member = members.get(socketId);
  if (!member) return;
  members.delete(socketId);
  for (const other of members.values()) {
    if (other.roomId === member.roomId) {
      other.socket.emit(SOCKET_EVENTS.VOICE, { roomId: member.roomId, kind: 'leave', peer: member.id });
    }
  }
}

// Forward live frames only to other opted-in members. Never add audio to game state or logs.
export function installVoice(socket: Client, rooms: RoomManager) {
  socket.on('disconnect', () => leaveVoice(socket.id));
  socket.on(SOCKET_EVENTS.VOICE, (packet) => {
    const binding = rooms.getSocketBinding(socket.id);
    if (!binding || binding.roomId !== packet?.roomId) return;
    const { roomId, kind } = packet;
    const room = rooms.getRoom(roomId);
    if (!room || !room.players.some((p) => p.isConnected && p.socketId === socket.id)) return;
    if (kind === 'leave') return leaveVoice(socket.id);
    const others = room.players.flatMap((p) => {
      if (!p.isConnected || !p.socketId || p.socketId === socket.id) return [];
      const member = members.get(p.socketId);
      return member?.roomId === roomId ? [member] : [];
    });
    if (kind === 'join') {
      leaveVoice(socket.id);
      const id = randomUUID();
      members.set(socket.id, { socket, roomId, id, nextFrame: 0 });
      for (const other of others) {
        other.socket.emit(SOCKET_EVENTS.VOICE, { roomId, kind, peer: id });
        socket.emit(SOCKET_EVENTS.VOICE, { roomId, kind, peer: other.id });
      }
      return;
    }
    const sender = members.get(socket.id);
    if (sender?.roomId !== roomId || packet.kind !== 'audio') return;
    if (!Buffer.isBuffer(packet.data) || packet.data.byteLength !== 1024) return;
    // 512 mono samples at 16 kHz per packet. Allow small bursts after network jitter.
    const now = performance.now();
    if (sender.nextFrame > now + 128) return;
    sender.nextFrame = Math.max(now, sender.nextFrame) + 32;
    for (const other of others) {
      other.socket.volatile.emit(SOCKET_EVENTS.VOICE, {
        roomId,
        kind: 'audio',
        peer: sender.id,
        data: packet.data,
      });
    }
  });
}
