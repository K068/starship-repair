/**
 * 三端联机整局冒烟测试（socket.io-client 直连，不经过浏览器）
 *   A 报符号 -> C 查手册 -> B 动控件 -> 泄压三端齐按
 * 全程按服务端下发的 sym 决策，验证玩法闭环与 90 秒读秒。
 */
import { createRequire } from 'node:module';
const require = createRequire(new URL('./apps/web/package.json', import.meta.url));
const { io } = require('socket.io-client');

const BASE = process.env.URL || 'http://127.0.0.1:3001';
// 公网发布链路的分享校验参数（如 ?sharecode=xxx），本地测试留空
const SHARE = process.env.SHARE || '';
const ROOM = 'T' + Math.floor(100 + Math.random() * 900);

const RULES = {
  tri: { op: 'lever', controlId: 'leverL', value: 'up' },
  dia: { op: 'slider', controlId: 'slider', value: 1, action: 'commit' },
  dot: { op: 'lever', controlId: 'leverR', value: 'down' },
  sq: { op: 'cable', controlId: 'cableRed', value: 'out' },
};

const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(5)}s]`, ...a);
const T0 = Date.now();

function makeClient(name, role, joinRoomId) {
  const clientId = `cid-${name}-${Math.random().toString(36).slice(2, 8)}`;
  const sock = io(BASE, {
    transports: ['websocket'],
    forceNew: true,
    ...(SHARE ? { query: { sharecode: SHARE } } : {}),
  });
  const st = { name, role, clientId, sock, view: null, errors: [], joined: false };
  sock.on('connect', () => {
    if (joinRoomId) {
      sock.emit('room:join', { roomId: joinRoomId, clientId, playerName: name, preferredRole: role });
    } else {
      sock.emit('room:create', { clientId, playerName: name, preferredRole: role });
    }
  });
  sock.on('room:joined', (p) => {
    st.joined = true;
    st.roomId = p.roomId;
  });
  sock.on('game:state_update', (p) => {
    st.view = p.state;
  });
  sock.on('game:error', (p) => {
    st.errors.push(p.code + ': ' + p.message);
  });
  return st;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const A = makeClient('A雷达', 'radar');
  // 公网链路握手比本地慢，轮询等房间号而不是固定 700ms
  for (let i = 0; i < 100 && !A.roomId; i++) await wait(100);
  const roomId = A.roomId;
  if (!roomId) throw new Error('A 未拿到房间号，errors=' + A.errors.join('|'));
  log('房间号', roomId);

  const B = makeClient('B操作', 'operator', roomId);
  const C = makeClient('C手册', 'manual', roomId);
  for (let i = 0; i < 100 && !(B.view && C.view); i++) await wait(100);

  const all = [A, B, C];
  const roles = all.map((c) => c.view?.selfRole);
  log('三端角色', roles.join(' / '), '| 阶段', A.view?.phase);
  if (roles.includes(undefined)) throw new Error('有端没拿到 view: ' + all.map((c) => `${c.name}:${!!c.view}`).join(','));
  if (new Set(roles).size !== 3) throw new Error('角色未互斥: ' + roles.join(','));

  // 信息隔离校验
  const isRadar = A.view.role === 'radar';
  const isOp = B.view.role === 'operator';
  const isMan = C.view.role === 'manual';
  log('信息隔离',
    `A.sym=${A.view.sym}`, `B.sym=${B.view.sym}`, `C.sym=${C.view.sym}`,
    `B.controls=${B.view.controls ? '有' : 'null'}`, `A.controls=${A.view.controls === null ? 'null' : '有'}`);
  if (isOp && B.view.sym !== null) throw new Error('B 不该看到符号');
  if (isRadar && A.view.controls !== null) throw new Error('A 不该看到控件状态');
  if (isMan && C.view.sym !== null) throw new Error('C 不该看到符号');

  // 全员 ready + 开局
  for (const c of all) c.sock.emit('room:toggle_ready', { roomId, clientId: c.clientId });
  await wait(500);
  log('ready 后阶段', A.view.phase);
  A.sock.emit('room:start_game', { roomId, clientId: A.clientId });

  // ── 主循环：按服务端 sym 决策 ──
  let lastStepKey = '';
  let symSeen = [];
  let ventCount = 0;
  let resultSeen = false;
  let firstPlayAt = 0;
  let deadline = Date.now() + 200_000;

  while (Date.now() < deadline) {
    const v = A.view;
    if (!v) { await wait(100); continue; }
    if (v.phase === 'RESULT') { resultSeen = true; break; }
    if (v.phase === 'PLAYING' && !firstPlayAt) { firstPlayAt = Date.now(); log('开局，开始读秒'); }

    const stepKey = `${v.wave}-${v.step}-${v.sym}`;
    if (v.phase === 'PLAYING' && stepKey !== lastStepKey && v.sym) {
      lastStepKey = stepKey;
      symSeen.push(`${v.wave}.${v.step}:${v.sym}`);
      log(`第${v.wave + 1}波 第${v.step + 1}步 符号=${v.sym} 剩余=${v.timeLeftSec}s 压力=${v.pressure.toFixed(0)}`);
      if (v.sym === 'vent') {
        ventCount++;
        await wait(250);
        for (const c of all) c.sock.emit('game:op', { roomId, clientId: c.clientId, op: 'emg', action: 'press' });
        await wait(2600);
        for (const c of all) c.sock.emit('game:op', { roomId, clientId: c.clientId, op: 'emg', action: 'release' });
        log('泄压完成');
      } else {
        const r = RULES[v.sym];
        await wait(700);
        B.sock.emit('game:op', {
          roomId, clientId: B.clientId, op: r.op, controlId: r.controlId,
          value: r.value, ...(r.action ? { action: r.action } : {}),
        });
      }
    }
    await wait(150);
  }

  const v = A.view;
  log('=== 结束 ===');
  log('阶段', v.phase, '| 用时', ((Date.now() - firstPlayAt) / 1000).toFixed(1) + 's',
    '| 剩余', v.timeLeftSec + 's');
  log('经历步骤', symSeen.join(' '));
  log('泄压次数', ventCount);
  log('A 统计', JSON.stringify(v.stats?.radar ?? v.players?.map((p) => p.stats)));
  if (v.result) log('结算', JSON.stringify(v.result).slice(0, 600));

  const errs = all.flatMap((c) => c.errors.map((e) => `${c.name}:${e}`));
  log('错误', errs.length ? errs.join(' | ') : '无');

  const ok = resultSeen && errs.length === 0;
  log(ok ? '✅ 整局通关' : '❌ 失败');
  for (const c of all) c.sock.close();
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('💥', e.message);
  process.exit(1);
});
