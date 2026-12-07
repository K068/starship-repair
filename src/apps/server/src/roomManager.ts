import {
  ALL_ROLES,
  GAME_DURATION_SEC,
  MAX_PLAYERS,
  ROOM_ID_LENGTH,
  rotateRole,
  type ClientActiveCrisis,
  type ClientManualRule,
  type ClientOperatorCalibration,
  type ClientRoomView,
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
    syncHoldCount: 0,
    syncDelayTotalMs: 0,
    syncDelayAvgMs: 0,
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
      isHoldingSync: false,
      stats: createInitialStats(),
    };

    const room: RoomState = {
      roomId,
      phase: 'LOBBY',
      act: 1,
      elapsedSec: 0,
      remainingSec: GAME_DURATION_SEC,
      shipHealth: 100,
      sharedPower: 100,
      manualBlackoutUntil: null,
      radarNoiseLevel: 0,
      radarStabilizeCooldownUntil: null,
      comboCount: 0,
      overclockLevel: 0,
      players: [host],
      panelControls: [],
      manualRules: [],
      activeCrises: [],
      activeDisrupt: null,
      radarAlerts: [],
      syncWindow: null,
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
      isHoldingSync: false,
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
      isHoldingSync: false,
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
    player.isHoldingSync = false;
    room.updatedAt = Date.now();
    return { room, player };
  }

  rotateRoles(room: RoomState): void {
    for (const player of room.players) {
      player.role = rotateRole(player.role);
    }
    room.updatedAt = Date.now();
  }

  buildClientView(room: RoomState, viewerClientId: string, now = Date.now()): ClientRoomView {
    const viewer = room.players.find((player) => player.clientId === viewerClientId);
    if (!viewer) {
      throw new RoomError('PLAYER_NOT_FOUND', '无法为不存在的玩家构建视图');
    }

    const panelControls =
      viewer.role === 'operator'
        ? [...room.panelControls].sort((a, b) => a.position - b.position)
        : [];

    const manualRules: ClientManualRule[] =
      viewer.role === 'manual'
        ? room.manualRules.map((rule) => ({
            ruleId: rule.ruleId,
            ruleNumber: rule.ruleNumber,
            category: rule.category,
            title: rule.title,
            visualCue: rule.visualCue,
            steps: rule.isCorrupted && rule.corruptedSteps ? rule.corruptedSteps : rule.steps,
            condition: rule.condition,
          }))
        : [];

    const activeCrises: ClientActiveCrisis[] =
      viewer.role === 'radar'
        ? room.activeCrises.map((crisis) => ({
            crisisId: crisis.crisisId,
            kind: crisis.kind,
            category: crisis.category,
            visualCue: crisis.visualCue,
            totalSteps: crisis.steps.length,
            currentStepIndex: crisis.currentStepIndex,
            startedAt: crisis.startedAt,
            deadlineAt: crisis.deadlineAt,
            damageOnFail: crisis.damageOnFail,
            calibration: crisis.calibration,
          }))
        : [];

    const calCrisis =
      viewer.role === 'operator'
        ? room.activeCrises.find((crisis) => crisis.kind === 'calibration' && crisis.calibration)
        : undefined;

    const operatorCalibration: ClientOperatorCalibration | null =
      calCrisis && calCrisis.calibration
        ? {
            crisisId: calCrisis.crisisId,
            label: calCrisis.ruleTitle,
            progress: calCrisis.calibration.progress,
            inZone: calCrisis.calibration.inZone,
            deadlineAt: calCrisis.deadlineAt,
            damageOnFail: calCrisis.damageOnFail,
          }
        : null;

    const visibleDisrupt =
      room.activeDisrupt?.type === 'FAKE_MANUAL_RULE' && viewer.role !== 'radar'
        ? null
        : room.activeDisrupt;

    const radarAlerts = viewer.role === 'radar' ? room.radarAlerts : [];
    const isManualBlackout = room.manualBlackoutUntil !== null && now < room.manualBlackoutUntil;

    return {
      roomId: room.roomId,
      selfClientId: viewer.clientId,
      selfRole: viewer.role,
      phase: room.phase,
      act: room.act,
      elapsedSec: room.elapsedSec,
      remainingSec: room.remainingSec,
      shipHealth: room.shipHealth,
      sharedPower: room.sharedPower,
      manualBlackoutUntil: room.manualBlackoutUntil,
      isManualBlackout,
      radarNoiseLevel: viewer.role === 'radar' ? room.radarNoiseLevel : 0,
      radarStabilizeCooldownUntil:
        viewer.role === 'radar' ? room.radarStabilizeCooldownUntil : null,
      comboCount: room.comboCount,
      overclockLevel: room.overclockLevel,
      players: room.players,
      panelControls,
      manualRules,
      activeCrises,
      operatorCalibration,
      activeDisrupt: visibleDisrupt,
      radarAlerts,
      syncWindow: room.syncWindow,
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
