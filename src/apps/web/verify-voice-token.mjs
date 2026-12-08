// 验证：配置了 TRTC 时的签发链路 + 身份防伪造
import { io } from 'socket.io-client';
import { SOCKET_EVENTS } from '@starship/shared';

const URL = 'http://localhost:3001';
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };

// 三个 socket：A 正常建房，B 正常加入，C 从未加入该房间（用来测越权）
const A = io(URL, { transports: ['websocket'] });
const B = io(URL, { transports: ['websocket'] });
const C = io(URL, { transports: ['websocket'] });

let roomId = null;
let got = { a: null, b: null, c: null };

A.on('connect', () => A.emit(SOCKET_EVENTS.ROOM_CREATE, { clientId: 'va', playerName: 'A' }));
A.on(SOCKET_EVENTS.ROOM_JOINED, ({ roomId: r }) => {
  roomId = r;
  console.log('=== 配置 TRTC 后的签发与防伪造验证 ===');
  ok('A 建房', !!roomId);
  B.emit(SOCKET_EVENTS.ROOM_JOIN, { roomId, clientId: 'vb', playerName: 'B' });
});
A.on(SOCKET_EVENTS.VOICE_TOKEN_RESULT, (r) => { got.a = r; });

B.on(SOCKET_EVENTS.ROOM_JOINED, () => {
  A.emit(SOCKET_EVENTS.VOICE_TOKEN, { roomId });
  B.emit(SOCKET_EVENTS.VOICE_TOKEN, { roomId });
  // C 冒用 A 的 clientId 去要凭证 —— 必须被拒
  C.emit(SOCKET_EVENTS.VOICE_TOKEN, { roomId });
});
B.on(SOCKET_EVENTS.VOICE_TOKEN_RESULT, (r) => { got.b = r; });
C.on(SOCKET_EVENTS.VOICE_TOKEN_RESULT, (r) => { got.c = r; });

setTimeout(() => {
  const { a, b, c } = got;
  ok('A 拿到凭证', a?.ok === true);
  ok('B 拿到凭证', b?.ok === true);
  ok('A 有 sdkAppId', typeof a?.sdkAppId === 'number' && a.sdkAppId > 0);
  ok('A 有 userSig', typeof a?.userSig === 'string' && a.userSig.length > 20);
  ok('A 有 voiceRoomId', Number.isInteger(a?.voiceRoomId) && a.voiceRoomId >= 1);
  ok('A/B userId 不同', a?.userId !== b?.userId);
  ok('A/B userSig 不同', a?.userSig !== b?.userSig);
  ok('A/B 同一语音房间', a?.voiceRoomId === b?.voiceRoomId);
  ok('userId 合法字符集', /^[a-zA-Z0-9_-]{1,32}$/.test(a?.userId || ''));
  ok('响应不含密钥', !('secretKey' in (a || {})) && !('TRTC_SECRET_KEY' in (a || {})));

  // 越权：C 不在房间里，必须被拒
  ok('C 被拒绝（不在房间）', c?.ok === false, JSON.stringify(c));
  ok('C 拒绝原因正确', c?.reason === 'PLAYER_NOT_FOUND' || c?.reason === 'ROOM_NOT_FOUND', JSON.stringify(c));
  ok('C 拿不到 userSig', c?.userSig === undefined);

  console.log(`\n=== ${pass} 通过 / ${fail} 失败 ===`);
  A.close(); B.close(); C.close();
  process.exit(fail === 0 ? 0 : 1);
}, 2000);
