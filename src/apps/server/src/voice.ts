import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import {
  SOCKET_EVENTS,
  IMA_BYTES,
  PCM_BYTES,
  type ClientToServerEvents,
  type ServerToClientEvents,
  type RoomState,
} from '@starship/shared';
import type { RoomManager } from './roomManager.js';

type Client = Socket<ClientToServerEvents, ServerToClientEvents>;
type Member = { socket: Client; room: RoomState; id: string; nextFrame: number; codec?: 'ima4' };
const members = new Map<string, Member>();

function peerFor(socketId: string | null, member: Member) {
  if (!socketId || socketId === member.socket.id) return;
  const peer = members.get(socketId);
  if (peer?.room === member.room) return peer;
}

export function leaveVoice(socketId: string) {
  const member = members.get(socketId);
  if (!member) return;
  members.delete(socketId);
  for (const player of member.room.players) {
    const other = peerFor(player.socketId, member);
    other?.socket.emit(SOCKET_EVENTS.VOICE, {
      roomId: member.room.roomId,
      kind: 'leave',
      peer: member.id,
    });
  }
}

// Forward live frames only to other opted-in members. Never add audio to game state or logs.
export function installVoice(socket: Client, rooms: RoomManager) {
  socket.on('disconnect', () => leaveVoice(socket.id));
  socket.on(SOCKET_EVENTS.VOICE, (packet) => {
    const binding = rooms.getSocketBinding(socket.id);
    if (!binding || binding.roomId !== packet?.roomId) return;
    const { roomId, kind } = packet;
    if (kind === 'leave') return leaveVoice(socket.id);
    if (kind === 'join') {
      const room = rooms.getRoom(roomId);
      if (!room || !room.players.some((p) => p.isConnected && p.socketId === socket.id)) return;
      leaveVoice(socket.id);
      const codec = packet.codec === 'ima4' ? 'ima4' : undefined;
      const member: Member = { socket, room, id: randomUUID(), nextFrame: 0, codec };
      members.set(socket.id, member);
      for (const player of room.players) {
        const other = peerFor(player.socketId, member);
        if (!other) continue;
        other.socket.emit(SOCKET_EVENTS.VOICE, { roomId, kind, peer: member.id, codec });
        socket.emit(SOCKET_EVENTS.VOICE, { roomId, kind, peer: other.id, codec: other.codec });
      }
      return;
    }
    const sender = members.get(socket.id);
    if (!sender || sender.room.roomId !== roomId || packet.kind !== 'audio') return;
    if (!Buffer.isBuffer(packet.data)) return;
    const compressed = packet.data.byteLength === IMA_BYTES;
    if (compressed ? !sender.codec : packet.data.byteLength !== PCM_BYTES) return;
    // 512 mono samples at 16 kHz per packet. Allow small bursts after network jitter.
    const now = performance.now();
    if (sender.nextFrame > now + 128) return;
    sender.nextFrame = Math.max(now, sender.nextFrame) + 32;
    for (const player of sender.room.players) {
      if (!player.isConnected) continue;
      const other = peerFor(player.socketId, sender);
      if (!other || (compressed && !other.codec)) continue;
      other.socket.volatile.emit(SOCKET_EVENTS.VOICE, {
        roomId,
        kind: 'audio',
        peer: sender.id,
        data: packet.data,
      });
    }
  });
}
