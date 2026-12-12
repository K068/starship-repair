// Local end-to-end load sample. Always starts a private test process and removes its rooms.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const { io } = createRequire(new URL('../apps/web/package.json', import.meta.url))('socket.io-client');

const count = Number(process.env.ROOMS ?? 24);
const rounds = Number(process.env.ROUNDS ?? 1);
const audio = Number(process.env.AUDIO_BYTES ?? 0);
const classic = process.env.CLASSIC === '1';
const scale = Number(process.env.GAME_TIME_SCALE ?? 8);
assert(Number.isInteger(count) && count > 0 && count <= 100);
assert([0, 260, 1024].includes(audio));
assert(Number.isInteger(rounds) && rounds > 0);
assert(Number.isFinite(scale) && scale >= 1 && scale <= 20);

const free = createServer().listen(0, '127.0.0.1');
await once(free, 'listening');
const port = free.address().port;
await new Promise((done) => free.close(done));
const url = 'http://127.0.0.1:' + port;
const server = fork(resolve(process.argv[2] ?? 'apps/server/dist/index.js'), {
  env: { ...process.env, PORT: String(port), GAME_TIME_SCALE: String(scale) },
  execArgv: ['--import', new URL('./sample_runtime.mjs', import.meta.url).href],
  stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
});
const clients = [];
const errors = [];
const health = async () => (await fetch(url + '/health')).json();
async function waitFor(predicate, label, ms = 15000) {
  const until = performance.now() + ms;
  while (!(await predicate())) {
    assert.equal(errors.length, 0, errors[0]);
    assert(server.exitCode === null && performance.now() < until, 'Waiting for ' + label);
    await delay(10);
  }
}
function percentile(values, p) {
  return +values
    .sort((a, b) => a - b)
    [Math.min(values.length - 1, Math.floor(values.length * p))]?.toFixed(2);
}
const intervals = [],
  latencies = [];
let totalBytes = 0,
  updates = 0,
  patches = 0,
  voiceFrames = 0;
function seat(i, role) {
  const socket = io(url, {
    auth: { statePatches: classic ? 0 : 1 },
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  });
  const clientId = 'sample-' + i + '-' + role;
  const c = { socket, clientId, role, roomId: null, view: null, tick: null, voice: 0, waiting: null };
  c.send = (event, extra = {}) => socket.emit(event, { roomId: c.roomId, clientId, ...extra });
  clients.push(c);
  function receive(view, event, packet) {
    if (view.roomId !== c.roomId || view.selfClientId !== clientId) errors.push('wrong recipient');
    if (view.selfRole !== 'manual' && view.manualRules.length) errors.push('wrong handbook');
    if (view.selfRole !== 'operator' && view.panelControls.length) errors.push('wrong panel');
    if (view.selfRole !== 'radar' && view.activeCrises.length) errors.push('wrong radar');
    if (view.phase === 'PLAYING') {
      totalBytes += Buffer.byteLength(JSON.stringify([event, packet])) + 2;
      updates++;
      const now = performance.now();
      if (!c.tick || c.tick.sim !== view.serverNow) {
        if (c.tick) intervals.push(now - c.tick.real);
        c.tick = { real: now, sim: view.serverNow };
      }
      const r = view.route,
        step = r.passes.length,
        leg = r.legs[step];
      if (c.waiting && r.passes.some((pass) => pass.role === view.selfRole)) {
        latencies.push(now - c.waiting);
        c.waiting = null;
      }
      if (!c.waiting && r.status === 'active' && leg?.role === view.selfRole) {
        c.waiting = now;
        c.send('game:route', { id: r.id, step, choice: leg.inputs.indexOf(r.signal) });
      }
    } else c.tick = null;
    c.view = view;
  }
  socket.on('room:joined', (p) => {
    c.roomId = p.roomId;
  });
  socket.on('game:error', (e) => errors.push(e.message));
  socket.on('connect_error', (e) => errors.push(e.message));
  socket.on('game:state_update', (p) => receive(p.state, 'game:state_update', p));
  socket.on('game:state_patch', (p) => {
    if (!c.view || p.baseVersion !== c.view.stateVersion || p.roomId !== c.roomId) {
      errors.push('stale patch');
      return;
    }
    patches++;
    receive({ ...c.view, ...p.changes }, 'game:state_patch', p);
  });
  socket.on('voice:signal', (packet) => {
    if (packet.kind === 'audio') {
      if (packet.roomId !== c.roomId || packet.data.byteLength !== audio)
        errors.push('unexpected audio packet');
      c.voice++;
      voiceFrames++;
    }
  });
  return c;
}
let mic;
try {
  await waitFor(() => health().catch(() => false), 'health');
  const rooms = Array.from({ length: count }, (_, i) =>
    ['radar', 'operator', 'manual'].map((r) => seat(i, r)),
  );
  await waitFor(() => clients.every((c) => c.socket.connected), 'connections');
  for (const [a] of rooms) a.send('room:create', { playerName: a.clientId, preferredRole: a.role });
  await waitFor(() => rooms.every(([a]) => a.roomId), 'create');
  for (const [a, ...crew] of rooms)
    for (const c of crew)
      c.send('room:join', { roomId: a.roomId, playerName: c.clientId, preferredRole: c.role });
  await waitFor(() => clients.every((c) => c.view?.players.length === 3), 'join');
  if (audio) {
    for (const c of clients)
      c.socket.emit('voice:signal', { roomId: c.roomId, kind: 'join', peer: '', codec: 'ima4' });
    const frame = Buffer.alloc(audio);
    mic = setInterval(() => {
      for (const c of clients)
        c.socket.volatile.emit('voice:signal', {
          roomId: c.roomId,
          kind: 'audio',
          peer: '',
          data: frame,
        });
    }, 32);
    await waitFor(() => clients.every((c) => c.voice > 0), 'first audio');
  }
  server.send('begin');
  const begin = performance.now();
  for (let i = 0; i < rounds; i++) {
    if (i) {
      for (const [a] of rooms) a.send('room:rematch', { rotateRoles: true });
      await waitFor(() => clients.every((c) => c.view?.phase === 'LOBBY'), 'rematch');
    }
    for (const c of clients) c.send('room:toggle_ready');
    await waitFor(() => clients.every((c) => c.view.players.every((p) => p.isReady)), 'ready');
    for (const [a] of rooms) a.send('room:start_game', { skipBriefing: true });
    await waitFor(
      () => clients.every((c) => c.view.phase === 'RESULT'),
      'result',
      180000 / scale + 10000,
    );
    for (const c of clients) {
      assert.equal(c.view.route.status, 'complete');
      assert.equal(c.view.actionLogs.at(-1)?.type, 'GAME_END');
      assert.equal(c.view.result.report.awards.length, 3);
    }
  }
  const seconds = (performance.now() - begin) / 1000;
  clearInterval(mic);
  server.send('end');
  const [stats] = await once(server, 'message');
  for (const c of clients) c.send('room:leave');
  await waitFor(async () => (await health()).rooms === 0, 'empty rooms');
  assert.deepEqual(errors, []);
  assert.equal(latencies.length, 3 * count * rounds);
  console.log(
    JSON.stringify({
      rooms: count,
      clients: clients.length,
      rounds,
      scale,
      seconds: +seconds.toFixed(2),
      updates,
      patches,
      totalBytes,
      meanBytesPerUpdate: Math.round(totalBytes / updates),
      voiceFrames,
      relayP95ms: percentile(latencies, 0.95),
      tickP95ms: percentile(intervals, 0.95),
      ...stats,
      roomsLeft: 0,
    }),
  );
} finally {
  clearInterval(mic);
  for (const c of clients) c.socket.disconnect();
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill('SIGTERM');
    const guard = setTimeout(() => server.kill('SIGKILL'), 3000);
    try {
      const [code, signal] = await exited;
      assert.equal(code, 0, 'Game server failed to shut down cleanly: ' + signal);
    } finally {
      clearTimeout(guard);
    }
  }
}
