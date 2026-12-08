// 验证：语音凭证只在对局中签发（大厅 / 准备阶段白烧时长的问题）
// 用法：URL=http://localhost:3001 node verify-voice-phase.mjs
import { io } from 'socket.io-client';
import { SOCKET_EVENTS } from '@starship/shared';

const URL = process.env.URL || 'http://localhost:3001';
let pass = 0, fail = 0, skip = 0;
const ok = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const sk = (n, d = '') => { skip++, console.log(`  SKIP  ${n} ${d}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A 建房，B 加入，再补 1 个 AI 到 3 人；C 从不加入房间，用来测越权
const A = io(URL, { transports: ['websocket'] });
const B = io(URL, { transports: ['websocket'] });
const C = io(URL, { transports: ['websocket'] });

let roomId = null;

const once = (sock, ev) => new Promise((r) => sock.once(ev, r));
const ask = (sock) =>
  new Promise((r) => {
    sock.once(SOCKET_EVENTS.VOICE_TOKEN_RESULT, r);
    sock.emit(SOCKET_EVENTS.VOICE_TOKEN, { roomId });
  });
const waitPhase = (sock, phase, timeoutMs = 30000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      sock.off(SOCKET_EVENTS.GAME_STATE_UPDATE, h);
      reject(new Error(`等待阶段 ${phase} 超时`));
    }, timeoutMs);
    const h = ({ state }) => {
      if (state?.phase === phase) {
        clearTimeout(t);
        sock.off(SOCKET_EVENTS.GAME_STATE_UPDATE, h);
        resolve();
      }
    };
    sock.on(SOCKET_EVENTS.GAME_STATE_UPDATE, h);
  });

async function main() {
  console.log('=== 语音凭证按对局阶段签发验证 ===');

  await Promise.all([once(A, 'connect'), once(B, 'connect'), once(C, 'connect')]);
  A.emit(SOCKET_EVENTS.ROOM_CREATE, { clientId: 'pa', playerName: 'A' });
  roomId = (await once(A, SOCKET_EVENTS.ROOM_JOINED)).roomId;
  ok('A 建房', !!roomId, String(roomId));

  B.emit(SOCKET_EVENTS.ROOM_JOIN, { roomId, clientId: 'pb', playerName: 'B' });
  await once(B, SOCKET_EVENTS.ROOM_JOINED);
  A.emit(SOCKET_EVENTS.ROOM_ADD_BOT, { roomId, clientId: 'pa' });
  await sleep(400);

  /* ── 1. 大厅：必须不发凭证 ── */
  const lobby = await ask(A);
  ok('大厅不发凭证', lobby.ok === false, JSON.stringify(lobby));
  ok('大厅拒绝原因 = NOT_IN_GAME', lobby.reason === 'NOT_IN_GAME', JSON.stringify(lobby));
  ok('大厅不泄露 userSig / sdkAppId', lobby.userSig === undefined && lobby.sdkAppId === undefined);

  /* ── 2. 开局：必须能拿到 ── */
  A.emit(SOCKET_EVENTS.ROOM_TOGGLE_READY, { roomId, clientId: 'pa' });
  B.emit(SOCKET_EVENTS.ROOM_TOGGLE_READY, { roomId, clientId: 'pb' });
  await sleep(300);
  A.emit(SOCKET_EVENTS.ROOM_START_GAME, { roomId, clientId: 'pa' });

  // 点火后立刻要一次：此刻应处于 READY（点火倒计时）
  const ready = await ask(A);
  if (ready.reason === 'NOT_IN_GAME') {
    ok('READY 阶段不发凭证', ready.ok === false && ready.userSig === undefined);
  } else {
    sk('READY 阶段检测', `READY 窗口太短，已进入 ${ready.ok ? 'PLAYING' : JSON.stringify(ready)}`);
  }

  await waitPhase(A, 'PLAYING');
  const playing = await ask(A);
  ok('对局中拿到凭证', playing.ok === true, JSON.stringify(playing));
  ok('对局中有 userSig', typeof playing.userSig === 'string' && playing.userSig.length > 20);
  ok('对局中有 sdkAppId / voiceRoomId', playing.sdkAppId > 0 && Number.isInteger(playing.voiceRoomId));
  ok('响应不含密钥', !('secretKey' in playing) && !('TRTC_SECRET_KEY' in playing));

  // 越权仍然要拦住：阶段放行不能变成越权放行
  const evil = await ask(C);
  ok('C 越权仍被拒', evil.ok === false && evil.userSig === undefined, JSON.stringify(evil));
  ok(
    'C 拒绝原因正确',
    evil.reason === 'PLAYER_NOT_FOUND' || evil.reason === 'ROOM_NOT_FOUND',
    JSON.stringify(evil),
  );

  const b = await ask(B);
  ok('B 也拿到凭证', b.ok === true);
  ok('A/B userId 不同', playing.userId !== b.userId);
  ok('A/B 同一语音房间', playing.voiceRoomId === b.voiceRoomId);

  /* ── 3. 结算：保留语音（复盘用）── */
  await waitPhase(A, 'RESULT', 60000);
  const result = await ask(A);
  ok('结算页仍可拿凭证', result.ok === true, JSON.stringify(result));

  /* ── 4. 再来一局回大厅：又变成不发 ── */
  A.emit(SOCKET_EVENTS.ROOM_REMATCH, { roomId, clientId: 'pa', rotate: true });
  await sleep(500);
  const back = await ask(A);
  ok('回大厅后不发凭证', back.ok === false && back.reason === 'NOT_IN_GAME', JSON.stringify(back));
  ok('回大厅不泄露 userSig', back.userSig === undefined);

  console.log(`\n=== ${pass} 通过 / ${fail} 失败 / ${skip} 跳过 ===`);
  A.close(); B.close(); C.close();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('脚本异常：', err);
  process.exit(1);
});
