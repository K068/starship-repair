// 验证：服务端未配置 TRTC 时，语音必须优雅降级，游戏本体零影响
import { io } from 'socket.io-client';
import { SOCKET_EVENTS } from '@starship/shared';

const URL = process.env.URL || 'http://localhost:3001';
const socket = io(URL, { transports: ['websocket', 'polling'] });

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };

socket.on('connect', () => {
  console.log('=== 未配置 TRTC 时的降级验证 ===');
  socket.emit(SOCKET_EVENTS.ROOM_CREATE, { clientId: 'voicetest1', playerName: '测试员' });
});

socket.on(SOCKET_EVENTS.ROOM_JOINED, ({ roomId }) => {
  ok('建房成功（游戏本体正常）', !!roomId);
  socket.emit(SOCKET_EVENTS.VOICE_TOKEN, { roomId });

  setTimeout(() => {
    socket.emit(SOCKET_EVENTS.VOICE_TOKEN, { roomId: 'NOPE' });
  }, 200);
  setTimeout(() => {
    console.log(`\n=== ${pass} 通过 / ${fail} 失败 ===`);
    socket.close();
    process.exit(fail === 0 ? 0 : 1);
  }, 900);
});

socket.on(SOCKET_EVENTS.VOICE_TOKEN_RESULT, (r) => {
  console.log('  收到凭证结果:', JSON.stringify(r));
  ok('enabled=false（未配置）', r.enabled === false);
  ok('ok=false', r.ok === false);
  ok('reason=NOT_CONFIGURED', r.reason === 'NOT_CONFIGURED');
  ok('不泄露 sdkAppId', r.sdkAppId === undefined);
  ok('不泄露 userSig', r.userSig === undefined);
  ok('不泄露密钥相关字段', !('secretKey' in r));
});

socket.on(SOCKET_EVENTS.GAME_STATE_UPDATE, () => {
  ok('游戏状态推送正常', true);
});

socket.on(SOCKET_EVENTS.GAME_ERROR, (e) => {
  console.log('  游戏错误:', JSON.stringify(e));
});

socket.on('connect_error', (e) => {
  console.log('连接失败:', e.message);
  process.exit(1);
});
