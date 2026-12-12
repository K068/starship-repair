import { SOCKET_EVENTS as E, type ClientToServerEvents, type RoomState, type PlayerRole } from '@starship/shared';
import { RoomManager } from '../../server/src/roomManager';
import { GameEngine, type GameEngineCallbacks } from '../../server/src/gameEngine';
import { BotSimulator } from '../../server/src/botSimulator';
import { ACTION_LABELS, COLOR_LABELS, CONTROL_TYPE_LABELS, describeCue, CATEGORY_LABELS } from '../../server/src/ruleGenerator';

function priority(room: RoomState) {
  return room.activeCrises.filter(c => c.kind === 'sequence').sort((a,b) => a.deadlineAt - b.deadlineAt)[0];
}

function orders(room: RoomState, role: PlayerRole, now: number, sent: Set<string>) {
  const event = room.emergency;
  if ((event?.kind === 'CODE' || event?.stage === 'code') && event.entererRole === role && event.codeAnnounced)
    return '船员密钥 · ' + event.code?.map(c => COLOR_LABELS[c]).join(' → ');
  if (role === 'radar') return '';
  const fault = priority(room);
  if (role === 'manual' && fault && sent.has(fault.crisisId)) return fault.callSign + ' · 指令已发送，操作手正在执行';
  if (role === 'manual') return fault?.reported
    ? '雷达通报 · ' + CATEGORY_LABELS[fault.category] + ' · ' + describeCue(fault.visualCue) + '。找到对应条目，发送指令。'
    : '等待雷达通报 · 停电时摇动发电机';
  const cal = room.activeCrises.find(c => c.calibration)?.calibration;
  const gauge = cal ? (cal.inZone ? '校准到位，保持' : cal.currentValue < cal.targetMin ? '校准向右加大' : '校准向左减小') : '';
  const step = fault?.steps[fault.currentStepIndex];
  const command = room.manualBlackoutUntil && now < room.manualBlackoutUntil ? '手册停电，等待供电'
    : fault?.reported && step ? fault.callSign + ' · 第 ' + (fault.currentStepIndex + 1) + ' 步 · ' +
      COLOR_LABELS[step.color] + CONTROL_TYPE_LABELS[step.controlType] + ' · ' + ACTION_LABELS[step.actionType]
    : '等待船员口令';
  return [gauge, command].filter(Boolean).join(' ｜ ');
}

export function getSocket() {
  const rooms = new RoomManager();
  const listeners = new Map<string, (data?: unknown) => void>();
  const notify = (event: string, data?: unknown) => listeners.get(event)?.(data);
  let client = '';
  const sent = new Set<string>();
  function update(room: RoomState, now = engine.getRoomNow(room.roomId)) {
    rooms.bumpStateVersion(room);
    const state = rooms.buildClientView(room, client, now, engine.getTimeScale(), false);
    if (room.phase === 'LOBBY') sent.clear();
    const fault = priority(room);
    const transmit = state.selfRole === 'manual' && fault?.reported && !sent.has(fault.crisisId)
      ? (ruleId: string) => {
          if (room.phase !== 'PLAYING' || priority(room) !== fault || sent.has(fault.crisisId)) return;
          if (ruleId !== fault.ruleId) {
            notify(E.GAME_ERROR, { code: 'RULE', message: '条目不符，请核对舱室、颜色和形状。' });
            return;
          }
          sent.add(fault.crisisId);
          update(room);
        }
      : undefined;
    notify(E.GAME_STATE_UPDATE, { state: { ...state, transmit, orders: orders(room, state.selfRole, now, sent) } });
    bots.onRoomStateChanged(room);
  }
  const sound: GameEngineCallbacks['onSfxTrigger'] = (id, payload, target) => {
    const role = target ?? payload.targetRole;
    if (role ? rooms.getRoom(id)?.players.some(p => p.clientId === client && p.role === role) : !payload.sensitive)
      notify(E.GAME_SFX_TRIGGER, payload);
  };
  const engine: GameEngine = new GameEngine(rooms, { onStateChanged: update, onSfxTrigger: sound });
  const bots = new BotSimulator(rooms, engine, sound, {
    canOperate: (room, id) => sent.has(id) || !room.players.some(p => p.role === 'manual' && !p.isBot),
  });
  const actions: Partial<ClientToServerEvents> = {
    [E.ROOM_CREATE]: p => {
      client = p.clientId;
      const { room } = rooms.createRoom(client, p.playerName, 'local', 'operator');
      rooms.addBot(room.roomId, client);
      rooms.addBot(room.roomId, client);
      notify(E.ROOM_JOINED, { roomId: room.roomId, playerId: client });
      update(room);
    },
    [E.ROOM_SELECT_ROLE]: p => update(rooms.selectRole(p.roomId, client, p.role)),
    [E.ROOM_TOGGLE_READY]: p => update(rooms.toggleReady(p.roomId, client)),
    [E.ROOM_START_GAME]: p => {
      const self = rooms.getRoom(p.roomId)?.players.find(player => player.clientId === client);
      if (!self?.isReady) rooms.toggleReady(p.roomId, client);
      engine.startGame(p.roomId, client);
    },
    [E.ROOM_REMATCH]: p => engine.rematch(p.roomId, client, p.rotateRoles, p.quick),
    [E.DIFFICULTY]: p => engine.setDifficulty(p.roomId, client, p.difficulty),
    [E.TRAIN]: p => engine.train(p.roomId, client, p.action, p.id, p.step),
    [E.ROOM_DISMISS_BRIEFING]: p => engine.dismissBriefing(p.roomId, client),
    [E.GAME_OPERATE_CONTROL]: p => engine.handleOperateControl(p.roomId, client, p.controlId, p.actionType),
    [E.GAME_RADAR_DENOISE]: p => engine.handleRadarDenoise(p.roomId, client),
    [E.GAME_RADAR_STABILIZE]: p => engine.handleRadarStabilize(p.roomId, client),
    [E.GAME_MANUAL_CRANK]: p => engine.handleManualCrank(p.roomId, client),
    [E.GAME_CALIBRATE_ADJUST]: p => engine.handleCalibrateAdjust(p.roomId, client, p.delta),
    [E.GAME_EMERGENCY_HOLD_START]: p => engine.handleEmergencyHoldStart(p.roomId, client),
    [E.GAME_EMERGENCY_HOLD_END]: p => engine.handleEmergencyHoldEnd(p.roomId, client),
    [E.GAME_ROUTE]: p => engine.handleRoute(p.roomId, client, p.id, p.step, p.choice),
    [E.GAME_EMERGENCY_TAP]: p => engine.handleEmergencyTap(p.roomId, client),
    [E.GAME_EMERGENCY_CODE_INPUT]: p => engine.handleEmergencyCodeInput(p.roomId, client, p.color),
    [E.GAME_EMERGENCY_ANNOUNCE_CODE]: p => engine.handleEmergencyAnnounceCode(p.roomId, client),
    [E.GAME_RADAR_REPORT]: p => engine.handleRadarReport(p.roomId, client, p.crisisId),
    [E.GAME_RADAR_CORRECTION]: p => engine.handleRadarCorrection(p.roomId, client, p.crisisId),
  };
  queueMicrotask(() => notify('connect'));
  return {
    connected: true,
    on: (event: string, handler: (data?: unknown) => void) => listeners.set(event, handler),
    off: (event: string) => listeners.delete(event),
    emit(event: keyof ClientToServerEvents, data: never) {
      try { actions[event]?.(data); }
      catch (error) {
        notify(E.GAME_ERROR, { message: error instanceof Error ? error.message : String(error) });
      }
    },
  };
}
