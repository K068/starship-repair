import {
  ALL_ROLES,
  GAME_DURATION_SEC,
  MAX_PLAYERS,
  ROOM_ID_LENGTH,
  WAVES,
  rotateRole,
  type ClientRoomView,
  type ControlsState,
  type Player,
  type PlayerRole,
  type PlayerStats,
  type RoomState,
} from '@starship/shared';
const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const BOT_NAME_BY_ROLE: Record<PlayerRole, string> = {
  radar: 'AI-雷达鸭',
  operator: 'AI-电工侠',
  manual: 'AI-手册君',
};

let botCounter = 0;

export class RoomError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RoomError';
  }
}

export function createInitialStats(): PlayerStats {
  return {
    correctOps: 0,
    wrongOps: 0,
    blackoutsCaused: 0,
    vents: 0,
    ventDelayMs: 0,
  };
}

function initialControls(): ControlsState {
  return {
    leverL: 'down',
    leverR: 'up',
    slider: 0,
    cableRed: true,
    cableBlue: true,
    cableYel: true,
  };
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomState>();
  private readonly socketToPlayer = new Map<string, { roomId: string; clientId: string }>();

  private generateRoomId(): string {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      let id = '';
      for (let i = 0; i < ROOM_ID_LENGTH; i += 1) {
        const idx = Math.floor(Math.random() * ROOM_ID_ALPHABET.length);
        id += ROOM_ID_ALPHABET[idx];
      }
      if (!this.rooms.has(id)) {
        return id;
      }
    }
    throw new RoomError('ROOM_ID_EXHAUSTED', '无法生成可用房间号，请重试');
  }

  private normalizeName(playerName: string): string {
    const trimmed = playerName.trim();
    if (!trimmed) {
      throw new RoomError('INVALID_PAYLOAD', '玩家昵称不能为空');
    }
    return trimmed.slice(0, 20);
  }

  private normalizeClientId(clientId: string): string {
    const trimmed = clientId.trim();
    if (!trimmed) {
      throw new RoomError('INVALID_PAYLOAD', 'clientId 不能为空');
    }
    return trimmed;
  }

  private pickRandom<T>(items: readonly T[]): T {
    return items[Math.floor(Math.random() * items.length)];
  }

  private isValidRole(role: unknown): role is PlayerRole {
    return typeof role === 'string' && (ALL_ROLES as readonly string[]).includes(role);
  }

  private pickAvailableRole(room: RoomState, preferredRole?: PlayerRole): PlayerRole {
    const usedRoles = new Set(room.players.map((player) => player.role));
    const available = ALL_ROLES.filter((role) => !usedRoles.has(role));
    if (available.length === 0) {
      throw new RoomError('ROOM_FULL', '房间人数已满');
    }
    if (preferredRole && this.isValidRole(preferredRole) && available.includes(preferredRole)) {
      return preferredRole;
    }
    return this.pickRandom(available);
  }

  createRoom(
    clientId: string,
    playerName: string,
    socketId: string,
    preferredRole?: PlayerRole,
  ): { room: RoomState; player: Player } {
    const normalizedClientId = this.normalizeClientId(clientId);
    const normalizedName = this.normalizeName(playerName);
    const now = Date.now();
    const roomId = this.generateRoomId();
    const assignedRole =
      preferredRole && this.isValidRole(preferredRole)
        ? preferredRole
        : this.pickRandom(ALL_ROLES);

    const host: Player = {
      clientId: normalizedClientId,
      socketId,
      name: normalizedName,
      role: assignedRole,
      isHost: true,
      isReady: false,
      isBot: false,
      isConnected: true,
      isHoldingVent: false,
      stats: createInitialStats(),
    };

    const room: RoomState = {
      roomId,
      phase: 'LOBBY',
      wave: 0,
      step: 0,
      sym: null,
      stepDeadlineAt: 0,
      stepDurSec: WAVES[0].dur,
      holdUntil: 0,
      timeLeftSec: GAME_DURATION_SEC,
      startedAt: 0,
      endedAt: 0,
      pressure: 18,
      flow: 30,
      pressureTarget: 18,
      flowTarget: 30,
      controls: initialControls(),
      emg: { radar: false, operator: false, manual: false },
      pressTs: { radar: 0, operator: 0, manual: 0 },
      vent: { status: 'idle', diffMs: null, progress: 0, holdingCount: 0 },
      lockUntil: 0,
      mistakes: 0,
      misTouch: 0,
      vents: 0,
      blackouts: 0,
      impCount: 0,
      impBudget: 0,
      blackoutUntil: 0,
      blackoutBy: '',
      page: 0,
      imp: { until: 0, text: '', flipUntil: 0, swapUntil: 0 },
      players: [host],
      actionLogs: [],
      result: null,
      createdAt: now,
      updatedAt: now,
    };

    this.rooms.set(roomId, room);
    this.socketToPlayer.set(socketId, { roomId, clientId: normalizedClientId });

    return { room, player: host };
  }

  joinRoom(
    roomId: string,
    clientId: string,
    playerName: string,
    socketId: string,
    preferredRole?: PlayerRole,
  ): { room: RoomState; player: Player; reconnected: boolean } {
    const normalizedRoomId = roomId.trim().toUpperCase();
    const normalizedClientId = this.normalizeClientId(clientId);
    const room = this.rooms.get(normalizedRoomId);
    if (!room) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${normalizedRoomId} 不存在`);
    }

    const existing = room.players.find((player) => player.clientId === normalizedClientId);
    if (existing) {
      if (existing.socketId && existing.socketId !== socketId) {
        this.socketToPlayer.delete(existing.socketId);
      }
      existing.socketId = socketId;
      existing.isConnected = true;
      if (room.phase === 'LOBBY' && playerName.trim()) {
        existing.name = this.normalizeName(playerName);
      }
      room.updatedAt = Date.now();
      this.socketToPlayer.set(socketId, { roomId: normalizedRoomId, clientId: normalizedClientId });
      return { room, player: existing, reconnected: true };
    }

    if (room.phase !== 'LOBBY') {
      throw new RoomError('GAME_ALREADY_STARTED', '对局已开始，无法新加入房间');
    }
    if (room.players.length >= MAX_PLAYERS) {
      throw new RoomError('ROOM_FULL', '房间人数已满（3/3）');
    }

    const normalizedName = this.normalizeName(playerName);
    const player: Player = {
      clientId: normalizedClientId,
      socketId,
      name: normalizedName,
      role: this.pickAvailableRole(room, preferredRole),
      isHost: false,
      isReady: false,
      isBot: false,
      isConnected: true,
      isHoldingVent: false,
      stats: createInitialStats(),
    };

    room.players.push(player);
    room.updatedAt = Date.now();
    this.socketToPlayer.set(socketId, { roomId: normalizedRoomId, clientId: normalizedClientId });

    return { room, player, reconnected: false };
  }

  toggleReady(roomId: string, clientId: string): RoomState {
    const normalizedRoomId = roomId.trim().toUpperCase();
    const room = this.rooms.get(normalizedRoomId);
    if (!room) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${normalizedRoomId} 不存在`);
    }
    if (room.phase !== 'LOBBY') {
      throw new RoomError('INVALID_PHASE', '仅在大厅阶段可切换准备状态');
    }

    const player = room.players.find((item) => item.clientId === clientId);
    if (!player) {
      throw new RoomError('PLAYER_NOT_FOUND', '玩家不在该房间内');
    }

    player.isReady = !player.isReady;
    room.updatedAt = Date.now();
    return room;
  }

  selectRole(roomId: string, clientId: string, targetRole: PlayerRole | 'random'): RoomState {
    const normalizedRoomId = roomId.trim().toUpperCase();
    const room = this.rooms.get(normalizedRoomId);
    if (!room) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${normalizedRoomId} 不存在`);
    }
    if (room.phase !== 'LOBBY') {
      throw new RoomError('INVALID_PHASE', '仅在大厅阶段可切换角色');
    }

    const player = room.players.find((item) => item.clientId === clientId);
    if (!player) {
      throw new RoomError('PLAYER_NOT_FOUND', '玩家不在该房间内');
    }

    let resolvedRole: PlayerRole;
    if (targetRole === 'random') {
      const candidates = ALL_ROLES.filter(
        (role) =>
          !room.players.some(
            (other) => other.clientId !== clientId && !other.isBot && other.role === role,
          ),
      );
      const otherCandidates = candidates.filter((role) => role !== player.role);
      resolvedRole =
        otherCandidates.length > 0
          ? this.pickRandom(otherCandidates)
          : this.pickRandom(candidates);
    } else {
      if (!this.isValidRole(targetRole)) {
        throw new RoomError('INVALID_PAYLOAD', '无效的角色类型');
      }
      resolvedRole = targetRole;
    }

    if (player.role === resolvedRole) {
      return room;
    }

    const occupant = room.players.find(
      (other) => other.clientId !== clientId && other.role === resolvedRole,
    );
    if (!occupant) {
      player.role = resolvedRole;
    } else if (occupant.isBot) {
      const previousRole = player.role;
      player.role = resolvedRole;
      occupant.role = previousRole;
      occupant.name = BOT_NAME_BY_ROLE[previousRole];
    } else {
      throw new RoomError(
        'ROLE_TAKEN',
        `该角色已被 ${occupant.name} 占用，请让对方先切换或选择其他角色`,
      );
    }

    room.updatedAt = Date.now();
    return room;
  }

  addBot(roomId: string, requesterClientId: string): { room: RoomState; bot: Player } {
    const normalizedRoomId = roomId.trim().toUpperCase();
    const room = this.rooms.get(normalizedRoomId);
    if (!room) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${normalizedRoomId} 不存在`);
    }
    if (room.phase !== 'LOBBY') {
      throw new RoomError('INVALID_PHASE', '仅在大厅阶段可添加 AI 机器人');
    }

    const requester = room.players.find((item) => item.clientId === requesterClientId);
    if (!requester) {
      throw new RoomError('PLAYER_NOT_FOUND', '玩家不在该房间内');
    }
    if (!requester.isHost) {
      throw new RoomError('NOT_HOST', '只有房主可以添加 AI 机器人');
    }
    if (room.players.length >= MAX_PLAYERS) {
      throw new RoomError('ROOM_FULL', '房间人数已满（3/3）');
    }

    const role = this.pickAvailableRole(room);
    botCounter += 1;
    const bot: Player = {
      clientId: `bot_${Date.now()}_${botCounter}`,
      socketId: null,
      name: BOT_NAME_BY_ROLE[role],
      role,
      isHost: false,
      isReady: true,
      isBot: true,
      isConnected: true,
      isHoldingVent: false,
      stats: createInitialStats(),
    };

    room.players.push(bot);
    room.updatedAt = Date.now();
    return { room, bot };
  }

  removeBot(roomId: string, requesterClientId: string): { room: RoomState; removedBot: Player } {
    const normalizedRoomId = roomId.trim().toUpperCase();
    const room = this.rooms.get(normalizedRoomId);
    if (!room) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${normalizedRoomId} 不存在`);
    }
    if (room.phase !== 'LOBBY') {
      throw new RoomError('INVALID_PHASE', '仅在大厅阶段可移除 AI 机器人');
    }

    const requester = room.players.find((item) => item.clientId === requesterClientId);
    if (!requester) {
      throw new RoomError('PLAYER_NOT_FOUND', '玩家不在该房间内');
    }
    if (!requester.isHost) {
      throw new RoomError('NOT_HOST', '只有房主可以移除 AI 机器人');
    }

    let botIndex = -1;
    for (let i = room.players.length - 1; i >= 0; i -= 1) {
      if (room.players[i].isBot) {
        botIndex = i;
        break;
      }
    }
    if (botIndex === -1) {
      throw new RoomError('NO_BOT_IN_ROOM', '当前房间没有可移除的 AI 机器人');
    }

    const [removedBot] = room.players.splice(botIndex, 1);
    room.updatedAt = Date.now();
    return { room, removedBot };
  }

  handleDisconnect(socketId: string): { room: RoomState; player: Player } | null {
    const mapping = this.socketToPlayer.get(socketId);
    if (!mapping) {
      return null;
    }
    this.socketToPlayer.delete(socketId);

    const room = this.rooms.get(mapping.roomId);
    if (!room) {
      return null;
    }

    const player = room.players.find((item) => item.clientId === mapping.clientId);
    if (!player) {
      return null;
    }

    player.isConnected = false;
    player.socketId = null;
    player.isHoldingVent = false;
    room.updatedAt = Date.now();
    return { room, player };
  }

  rotateRoles(room: RoomState): void {
    for (const player of room.players) {
      player.role = rotateRole(player.role);
    }
    room.updatedAt = Date.now();
  }

  /**
   * 按角色裁剪快照 —— 信息隔离全靠这一段，客户端拿到什么就画什么。
   *   A（radar）   ：出符号 + 左右阀回显，看不到滑杆 / 线缆，也拿不到控件全量
   *   B（operator）：出全部控件，符号永远为 null —— 必须靠嘴听
   *   C（manual）  ：出手册页码，拿不到任何控件状态
   */
  buildClientView(room: RoomState, viewerClientId: string, now = Date.now()): ClientRoomView {
    const viewer = room.players.find((player) => player.clientId === viewerClientId);
    if (!viewer) {
      throw new RoomError('PLAYER_NOT_FOUND', '无法为不存在的玩家构建视图');
    }

    const isRadar = viewer.role === 'radar';
    const isOperator = viewer.role === 'operator';
    const wave = WAVES[room.wave] ?? WAVES[0];

    return {
      roomId: room.roomId,
      selfClientId: viewer.clientId,
      selfRole: viewer.role,
      phase: room.phase,
      wave: room.wave,
      waveTitle: wave.title,
      step: room.step,
      stepCount: wave.steps.length,
      sym: isOperator ? null : room.sym,
      stepDeadlineAt: room.stepDeadlineAt,
      stepDurSec: room.stepDurSec,
      holdUntil: room.holdUntil,
      timeLeftSec: room.timeLeftSec,
      pressure: room.pressure,
      flow: room.flow,
      controls: isOperator ? { ...room.controls } : null,
      leverEcho: isRadar
        ? { leverL: room.controls.leverL, leverR: room.controls.leverR }
        : null,
      emg: { ...room.emg },
      ventArmed: room.phase === 'PLAYING' && room.sym === 'vent' && room.holdUntil === 0,
      vent: { ...room.vent },
      lockUntil: room.lockUntil,
      mistakes: room.mistakes,
      misTouch: room.misTouch,
      vents: room.vents,
      blackouts: room.blackouts,
      impCount: room.impCount,
      blackoutUntil: room.blackoutUntil,
      blackoutBy: room.blackoutBy,
      page: room.page,
      imp: { ...room.imp },
      panelFlipped: isOperator && now < room.imp.flipUntil,
      valvesSwapped: isOperator && now < room.imp.swapUntil,
      players: room.players,
      actionLogs: room.actionLogs,
      result: room.result,
      serverNow: now,
    };
  }

  getRoom(roomId: string): RoomState | undefined {
    return this.rooms.get(roomId.trim().toUpperCase());
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  getAllRooms(): RoomState[] {
    return Array.from(this.rooms.values());
  }
}
