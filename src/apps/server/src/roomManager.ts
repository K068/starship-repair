import { isDeepStrictEqual } from 'node:util';
import {
  ALL_ROLES,
  GAME_DURATION_SEC,
  MAX_PLAYERS,
  ROOM_ID_LENGTH,
  rotateRole,
  type ActionLog,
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
    crisisTimeouts: 0,
    emergenciesDone: 0,
    emergenciesFailed: 0,
    crewEmergenciesDone: 0,
    crewEmergenciesFailed: 0,
    radarReports: 0,
    radarCorrections: 0,
    radarDenoise: 0,
    radarStabilize: 0,
    manualLookups: 0,
    manualCranks: 0,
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
    throw new RoomError('ROOM_ID_EXHAUSTED', '生成房间号失败，请重试');
  }

  private normalizeName(playerName: string): string {
    const trimmed = playerName.trim();
    if (!trimmed) {
      throw new RoomError('INVALID_PAYLOAD', '昵称不能为空');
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
      throw new RoomError('ROOM_FULL', '房间已满');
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
      isHoldingEmergency: false,
      stats: createInitialStats(),
    };

    const room: RoomState = {
      roomId,
      phase: 'LOBBY',
      difficulty: 'standard', training: null, winStreak: 0,
      act: 1,
      elapsedSec: 0,
      remainingSec: GAME_DURATION_SEC,
      panelLayoutVersion: 1,
      lastOperationFeedback: null,
      shipHealth: 100,
      sharedPower: 100,
      manualBlackoutUntil: null,
      radarNoiseLevel: 0,
      radarStabilizeCooldownUntil: null,
      comboCount: 0,
      overclockLevel: 0,
      briefingEndsAt: null,
      briefingDismissedBy: [],
      stateVersion: 1,
      players: [host],
      panelControls: [],
      manualRules: [],
      activeCrises: [],
      activeDisrupt: null,
      radarAlerts: [],
      route: null,
      emergency: null,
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
  ): { room: RoomState; player: Player; reconnected: boolean; replacedSocketId?: string } {
    const normalizedRoomId = roomId.trim().toUpperCase();
    const normalizedClientId = this.normalizeClientId(clientId);
    const room = this.rooms.get(normalizedRoomId);
    if (!room) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${normalizedRoomId} 不存在`);
    }

    const existing = room.players.find((player) => player.clientId === normalizedClientId);
    if (existing) {
      const replacedSocketId = existing.socketId && existing.socketId !== socketId ? existing.socketId : undefined;
      if (replacedSocketId) this.socketToPlayer.delete(replacedSocketId);
      existing.socketId = socketId;
      existing.isConnected = true;
      this.bumpStateVersion(room);
      if (room.phase === 'LOBBY' && playerName.trim()) {
        existing.name = this.normalizeName(playerName);
      }
      room.updatedAt = Date.now();
      this.socketToPlayer.set(socketId, { roomId: normalizedRoomId, clientId: normalizedClientId });
      return { room, player: existing, reconnected: true, replacedSocketId };
    }

    if (room.phase !== 'LOBBY') {
      throw new RoomError('GAME_ALREADY_STARTED', '对局已开始，不能再加入');
    }
    if (room.players.length >= MAX_PLAYERS) {
      throw new RoomError('ROOM_FULL', '房间已满（3/3）');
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
      isHoldingEmergency: false,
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
      throw new RoomError('INVALID_PHASE', '只有在大厅才能准备');
    }

    const player = room.players.find((item) => item.clientId === clientId);
    if (!player) {
      throw new RoomError('PLAYER_NOT_FOUND', '你不在这个房间');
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
      throw new RoomError('INVALID_PHASE', '只有在大厅才能换角色');
    }

    const player = room.players.find((item) => item.clientId === clientId);
    if (!player) {
      throw new RoomError('PLAYER_NOT_FOUND', '你不在这个房间');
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
      room.updatedAt = Date.now();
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
        `${occupant.name} 正在用这个角色，请换一个`,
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
      throw new RoomError('INVALID_PHASE', '只有在大厅才能加 AI');
    }

    const requester = room.players.find((item) => item.clientId === requesterClientId);
    if (!requester) {
      throw new RoomError('PLAYER_NOT_FOUND', '你不在这个房间');
    }
    if (!requester.isHost) {
      throw new RoomError('NOT_HOST', '只有房主能加 AI');
    }
    if (room.players.length >= MAX_PLAYERS) {
      throw new RoomError('ROOM_FULL', '房间已满（3/3）');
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
      isHoldingEmergency: false,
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
      throw new RoomError('INVALID_PHASE', '只有在大厅才能移除 AI');
    }

    const requester = room.players.find((item) => item.clientId === requesterClientId);
    if (!requester) {
      throw new RoomError('PLAYER_NOT_FOUND', '你不在这个房间');
    }
    if (!requester.isHost) {
      throw new RoomError('NOT_HOST', '只有房主能移除 AI');
    }

    let botIndex = -1;
    for (let i = room.players.length - 1; i >= 0; i -= 1) {
      if (room.players[i].isBot) {
        botIndex = i;
        break;
      }
    }
    if (botIndex === -1) {
      throw new RoomError('NO_BOT_IN_ROOM', '房间里没有 AI');
    }

    const [removedBot] = room.players.splice(botIndex, 1);
    room.updatedAt = Date.now();
    return { room, removedBot };
  }

  bumpStateVersion(room: RoomState): void {
    room.stateVersion += 1;
  }

  getSocketBinding(socketId: string): { roomId: string; clientId: string } | undefined {
    return this.socketToPlayer.get(socketId);
  }

  leaveRoom(
    roomId: string,
    clientId: string,
  ): { room: RoomState | null; player: Player; wasHost: boolean } {
    const normalizedRoomId = roomId.trim().toUpperCase();
    const room = this.rooms.get(normalizedRoomId);
    if (!room) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${normalizedRoomId} 不存在`);
    }
    if (room.phase === 'PLAYING' || room.phase === 'BRIEFING') {
      throw new RoomError('INVALID_PHASE', '对局中不能退出，请等结算');
    }

    const index = room.players.findIndex((item) => item.clientId === clientId);
    if (index === -1) {
      throw new RoomError('PLAYER_NOT_FOUND', '你不在这个房间');
    }

    const [player] = room.players.splice(index, 1);
    if (player.socketId) {
      this.socketToPlayer.delete(player.socketId);
    }
    for (let i = room.players.length - 1; i >= 0; i -= 1) {
      const remaining = room.players[i];
      if (remaining.isBot) {
        room.players.splice(i, 1);
        if (remaining.socketId) {
          this.socketToPlayer.delete(remaining.socketId);
        }
      }
    }
    if (room.players.length > 0 && !room.players.some((item) => item.isHost)) {
      (room.players.find(member => member.isConnected) ?? room.players[0]).isHost = true;
    }

    if (room.players.length === 0) {
      this.rooms.delete(room.roomId);
      room.updatedAt = Date.now();
      this.bumpStateVersion(room);
      return { room: null, player, wasHost: player.isHost };
    }

    room.updatedAt = Date.now();
    this.bumpStateVersion(room);
    return { room, player, wasHost: player.isHost };
  }

  dismissBriefing(roomId: string, clientId: string, room?: RoomState): RoomState {
    const resolvedRoom = room ?? this.rooms.get(roomId.trim().toUpperCase());
    if (!resolvedRoom) {
      throw new RoomError('ROOM_NOT_FOUND', `房间 ${roomId.trim().toUpperCase()} 不存在`);
    }
    if (resolvedRoom.phase !== 'BRIEFING') {
      throw new RoomError('INVALID_PHASE', '现在不在赛前简报');
    }
    if (!resolvedRoom.players.some((item) => item.clientId === clientId)) {
      throw new RoomError('PLAYER_NOT_FOUND', '你不在这个房间');
    }
    if (!resolvedRoom.briefingDismissedBy.includes(clientId)) {
      resolvedRoom.briefingDismissedBy.push(clientId);
    }
    resolvedRoom.updatedAt = Date.now();
    return resolvedRoom;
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
    if (room.phase === 'LOBBY') player.isReady = false;
    this.bumpStateVersion(room);
    player.socketId = null;
    player.isHoldingEmergency = false;
    room.updatedAt = Date.now();
    return { room, player };
  }

  rotateRoles(room: RoomState): void {
    for (const player of room.players) {
      player.role = rotateRole(player.role);
      if (player.isBot) {
        player.name = BOT_NAME_BY_ROLE[player.role];
      }
    }
    room.updatedAt = Date.now();
  }

  // Never reuse mutable room objects as a delta baseline. All seats see the same
  // public roster, so we can snapshot and compare it once per broadcast.
  private readonly rosters = new WeakMap<RoomState, ClientRoomView['players']>();

  projectPlayers(room: RoomState) {
    const players = room.players.map(
      ({ socketId: _socketId, ...player }) => ({ ...player, stats: { ...player.stats } }),
    );
    const previous = this.rosters.get(room);
    if (previous && isDeepStrictEqual(previous, players)) return previous;
    this.rosters.set(room, players);
    return players;
  }

  // A match generates a fixed book. Tampering replaces a step list and a radar
  // correction temporarily changes which list C should see. Never cache live fault data.
  private readonly books = new WeakMap<RoomState['manualRules'], ClientManualRule[]>();

  private projectManual(room: RoomState) {
    const visible = (rule: RoomState['manualRules'][number]) =>
      rule.isCorrupted && rule.corruptedSteps &&
      !room.activeCrises.some((c) => c.ruleId === rule.ruleId && c.corrected)
        ? rule.corruptedSteps : rule.steps;
    const previous = this.books.get(room.manualRules);
    if (previous && previous.length === room.manualRules.length &&
        room.manualRules.every((rule, i) => previous[i].steps === visible(rule))) return previous;

    const book = room.manualRules.map((rule) => ({
      ruleId: rule.ruleId,
      ruleNumber: rule.ruleNumber,
      category: rule.category,
      title: rule.title,
      visualCue: rule.visualCue,
      steps: visible(rule),
      condition: rule.condition,
    }));
    this.books.set(room.manualRules, book);
    return book;
  }

  buildClientView(
    room: RoomState,
    viewerClientId: string,
    now = Date.now(),
    serverTimeScale = 1,
    includeLiveLogs = true,
    clientPlayers = this.projectPlayers(room),
  ): ClientRoomView {
    const viewer = room.players.find((player) => player.clientId === viewerClientId);
    if (!viewer) {
      throw new RoomError('PLAYER_NOT_FOUND', '无法为不存在的玩家构建视图');
    }

    const panelControls =
      viewer.role === 'operator'
        ? room.panelControls
            .map((control) => ({ ...control }))
            .sort((a, b) => a.position - b.position)
        : [];

    const manualRules = viewer.role === 'manual' ? this.projectManual(room) : [];

    const earliestCrisis = room.activeCrises.length
      ? room.activeCrises.reduce((earliest, crisis) =>
          crisis.deadlineAt < earliest.deadlineAt ? crisis : earliest,
        )
      : null;
    const activeCrises: ClientActiveCrisis[] =
      viewer.role === 'radar'
        ? room.activeCrises.map((crisis) => ({
            crisisId: crisis.crisisId,
            callSign: crisis.callSign,
            kind: crisis.kind,
            category: crisis.category,
            visualCue: crisis.visualCue,
            totalSteps: crisis.steps.length,
            currentStepIndex: crisis.currentStepIndex,
            startedAt: crisis.startedAt,
            deadlineAt: crisis.deadlineAt,
            damageOnFail: crisis.damageOnFail,
            reported: crisis.reported,
            corrected: crisis.corrected,
            tampered: room.manualRules.some(
              (rule) => rule.ruleId === crisis.ruleId && rule.isCorrupted,
            ),
            isPriority:
              room.activeCrises.length > 1 &&
              earliestCrisis?.crisisId === crisis.crisisId,
            branch: crisis.branch ? { ...crisis.branch } : undefined,
            calibration: crisis.calibration ? { ...crisis.calibration } : undefined,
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
            callSign: calCrisis.callSign,
            label: calCrisis.ruleTitle,
            progress: calCrisis.calibration.progress,
            inZone: calCrisis.calibration.inZone,
            deadlineAt: calCrisis.deadlineAt,
            damageOnFail: calCrisis.damageOnFail,
          }
        : null;

    const visibleDisrupt =
      room.activeDisrupt?.type === 'FAKE_MANUAL_RULE'
        ? viewer.role === 'radar'
          ? { ...room.activeDisrupt }
          : viewer.role === 'operator'
            ? {
                ...room.activeDisrupt,
                label: '手册波动',
                description: '手册数据有异常，以 A 的口述校正为准。',
                targetRuleNumber: undefined,
              }
            : null
        : room.activeDisrupt
          ? { ...room.activeDisrupt }
          : null;

    const radarAlerts =
      viewer.role === 'radar' ? room.radarAlerts.map((alert) => ({ ...alert })) : [];
    const isManualBlackout = room.manualBlackoutUntil !== null && now < room.manualBlackoutUntil;
    const actionLogs: ActionLog[] =
      room.phase === 'RESULT'
        ? room.actionLogs.map((log) => ({ ...log }))
        : !includeLiveLogs ? [] : room.actionLogs
            .filter((log) => {
              const isFakeManualLog =
                log.type === 'DISRUPT_TRIGGERED' &&
                (log.detail.includes('篡改') || log.detail.includes('劫持'));
              if (isFakeManualLog && viewer.role !== 'radar') {
                return viewer.role === 'operator';
              }

              if (
                log.type === 'CRISIS_SPAWNED' ||
                log.type === 'CRISIS_RESOLVED' ||
                log.type === 'CRISIS_TIMEOUT' ||
                log.type === 'OP_CORRECT' ||
                log.type === 'OP_WRONG'
              ) {
                return viewer.role !== 'manual';
              }
              return true;
            })
            .map((log) => {
              if (viewer.role === 'radar') return { ...log };
              const isFakeManualLog =
                log.type === 'DISRUPT_TRIGGERED' &&
                (log.detail.includes('篡改') || log.detail.includes('劫持'));
              return {
                ...log,
                detail: isFakeManualLog
                  ? '手册数据有异常，等 A 校正'
                  : log.type === 'DISRUPT_TRIGGERED'
                    ? 'AI 干扰已生效'
                  : log.type === 'EMERGENCY_HOLD'
                    ? '按住应急按钮'
                      : log.detail.replace(/【[^】]+】/g, '【已隐藏】'),
              };
            });

    return {
      roomId: room.roomId,
      selfClientId: viewer.clientId,
      selfRole: viewer.role,
      phase: room.phase,
      difficulty: room.difficulty,
      training: room.training ? { ...room.training, holding: [...room.training.holding] } : null,
      winStreak: room.winStreak,
      act: room.act,
      elapsedSec: room.elapsedSec,
      remainingSec: room.remainingSec,
      panelLayoutVersion: room.panelLayoutVersion,
      lastOperationFeedback: room.lastOperationFeedback
        ? { ...room.lastOperationFeedback }
        : null,
      shipHealth: room.shipHealth,
      sharedPower: room.sharedPower,
      manualBlackoutUntil: room.manualBlackoutUntil,
      isManualBlackout,
      radarNoiseLevel: viewer.role === 'radar' ? room.radarNoiseLevel : 0,
      radarStabilizeCooldownUntil:
        viewer.role === 'radar' ? room.radarStabilizeCooldownUntil : null,
      comboCount: room.comboCount,
      overclockLevel: room.overclockLevel,
      briefingEndsAt: room.briefingEndsAt,
      briefingDismissedBy: [...room.briefingDismissedBy],
      stateVersion: room.stateVersion,
      players: clientPlayers,
      panelControls,
      manualRules,
      activeCrises,
      operatorCalibration,
      activeDisrupt: visibleDisrupt,
      radarAlerts,
      route: room.route ? {
        ...room.route,
        passes: room.route.passes.map(pass => ({ ...pass })),
        legs: room.route.legs.map((leg, i) =>
          viewer.role === leg.role && i === room.route!.passes.length && room.route!.status === 'active'
            ? { role: leg.role, inputs: [...leg.inputs], outputs: [...leg.outputs] }
            : { role: leg.role, inputs: [], outputs: [] }),
      } : null,
      emergency: projectEmergency(room.emergency, viewer.role),
      actionLogs,
      result: room.result
        ? {
            ...room.result,
            report: {
              ...room.result.report,
              awards: room.result.report.awards.map((award) => ({ ...award })),
            },
          }
        : null,
      serverNow: now,
      serverSentAt: now,
      serverTimeScale,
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

/** The current directive as this role may see it. The code stays hidden from
 *  everyone but its holder until the holder has passed it on. */
function projectEmergency(
  event: RoomState['emergency'],
  role: PlayerRole,
): ClientRoomView['emergency'] {
  if (!event) return null;
  const copy: NonNullable<ClientRoomView['emergency']> = {
    ...event,
    code: event.code ? [...event.code] : undefined,
    entered: [...event.entered],
  };
  const maySeeCode =
    event.code === undefined ||
    event.holderRole === role ||
    (event.codeAnnounced && event.entererRole === role);
  if (!maySeeCode) copy.code = undefined;
  return copy;
}
