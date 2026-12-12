import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import Fastify from 'fastify';
import {
  decodeVoice,
  encodeVoice,
  IMA_BYTES,
  VOICE_SAMPLES,
  type ClientRoomView,
} from '@starship/shared';
import { RoomManager } from './roomManager.js';
import { createRoute, relay } from './route.js';
import { generateMatchData } from './ruleGenerator.js';
import { makeStatePatch } from './statePatch.js';
import { serveGame } from './staticFiles.js';

function testViews() {
  const manager = new RoomManager();
  const { room } = manager.createRoom('a', 'A', 'socket-a', 'radar');
  manager.joinRoom(room.roomId, 'b', 'B', 'socket-b', 'operator');
  manager.joinRoom(room.roomId, 'c', 'C', 'socket-c', 'manual');
  room.phase = 'PLAYING';
  Object.assign(room, generateMatchData());
  room.route = createRoute('r');
  room.training = { id: 'drill', step: 1, holding: [], completed: false };
  const rule = room.manualRules[0];
  room.activeCrises = [
    {
      crisisId: 'c1',
      callSign: 'ALPHA',
      kind: 'sequence',
      ruleId: rule.ruleId,
      ruleNumber: rule.ruleNumber,
      ruleTitle: rule.title,
      category: rule.category,
      visualCue: rule.visualCue,
      steps: rule.steps,
      currentStepIndex: 0,
      startedAt: 1,
      deadlineAt: 10000,
      damageOnFail: 10,
      reported: true,
      corrected: false,
    },
  ];
  const baseline = new Map<string, ClientRoomView>();
  const wire = new Map<string, ClientRoomView>();
  const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

  // Preserve the previous server objects and independently replay only the JSON sent to a browser.
  function broadcast() {
    manager.bumpStateVersion(room);
    const now = room.stateVersion * 50;
    for (const { clientId, role } of room.players) {
      const next = manager.buildClientView(room, clientId, now, 1, false);
      const prior = baseline.get(clientId);
      const patch = prior && makeStatePatch(prior, next);
      if (prior) assert.ok(patch);
      if (patch) {
        assert.equal(patch.baseVersion, wire.get(clientId)?.stateVersion);
        assert.ok(!('actionLogs' in patch.changes));
      }
      const applied = patch ? { ...wire.get(clientId)!, ...json(patch).changes } : json(next);
      const full = new RoomManager().buildClientView(room, clientId, now);
      assert.deepEqual(applied, json({ ...full, actionLogs: [] }));
      assert.ok(applied.players.every((p) => !('socketId' in p)));
      if (role !== 'radar') assert.deepEqual(applied.activeCrises, []);
      if (role !== 'manual') assert.deepEqual(applied.manualRules, []);
      if (role !== 'operator') assert.deepEqual(applied.panelControls, []);
      applied.route?.legs.forEach((leg, i) => {
        if (i !== applied.route?.passes.length || leg.role !== role) {
          assert.deepEqual(leg.inputs, []);
          assert.deepEqual(leg.outputs, []);
        }
      });
      baseline.set(clientId, next);
      wire.set(clientId, applied);
    }
  }

  broadcast();
  room.training.holding.push('radar');
  room.players[0].stats.radarReports++;
  room.panelControls[0].position = 9;
  room.panelLayoutVersion++;
  room.actionLogs.push({ id: 'x', timestamp: 1, type: 'CRISIS_SPAWNED', detail: 'test', elapsedSec: 0 });
  rule.isCorrupted = true;
  rule.corruptedSteps = room.manualRules[1].steps;
  broadcast();
  const page = () => wire.get('c')!.manualRules[0];
  assert.deepEqual(page().steps, json(rule.corruptedSteps));
  assert.ok(!('isCorrupted' in page()));
  room.activeCrises[0].corrected = true;
  broadcast();
  assert.deepEqual(page().steps, json(rule.steps));
  room.activeCrises = [];
  room.training = null;
  broadcast();
  assert.deepEqual(page().steps, json(rule.corruptedSteps));
  for (const leg of room.route.legs) {
    const player = room.players.find((p) => p.role === leg.role)!;
    assert.ok(relay(room.route, player, 2, leg.inputs.indexOf(room.route.signal), false));
    broadcast();
  }
  room.emergency = {
    id: 'e',
    kind: 'CODE',
    holderRole: 'manual',
    entererRole: 'operator',
    code: ['red', 'blue'],
    codeAnnounced: false,
    entered: [],
    startedAt: 0,
    deadlineAt: 30000,
    damageOnFail: 20,
    requiredTaps: 0,
    tapsDone: 0,
    requiredHoldMs: 0,
    holdAccumulatedMs: 0,
    progress: 0,
    stage: 'code',
  };
  broadcast();
  assert.equal(wire.get('a')?.emergency?.code, undefined);
  assert.equal(wire.get('b')?.emergency?.code, undefined);
  assert.deepEqual(wire.get('c')?.emergency?.code, ['red', 'blue']);
  room.emergency.codeAnnounced = true;
  room.emergency.entered.push('red');
  broadcast();
  assert.deepEqual(wire.get('b')?.emergency?.code, ['red', 'blue']);
  assert.equal(wire.get('a')?.emergency?.code, undefined);
  room.emergency = null;
  broadcast();
  assert.equal(wire.get('b')?.emergency, null);

  const before = baseline.get('a')!;
  const transition = (change: Partial<ClientRoomView>) =>
    makeStatePatch(before, {
      ...before,
      stateVersion: before.stateVersion + 1,
      ...change,
    });
  assert.equal(transition({ selfRole: 'operator' }), null);
  assert.equal(transition({ selfClientId: 'c' }), null);
  assert.equal(transition({ roomId: 'other' }), null);
  assert.equal(transition({ stateVersion: before.stateVersion }), null);
  room.phase = 'RESULT';
  manager.bumpStateVersion(room);
  const final = manager.buildClientView(room, 'a', 5000, 1, false);
  assert.equal(makeStatePatch(before, final), null);
  assert.deepEqual(final.actionLogs, room.actionLogs);
  assert.equal(manager.joinRoom(room.roomId, 'a', 'A', 'next-a').replacedSocketId, 'socket-a');
  assert.equal(manager.getSocketBinding('socket-a'), undefined);
}

function testAudio() {
  const out = new Float32Array(VOICE_SAMPLES);
  const raw = new Int16Array(VOICE_SAMPLES);
  const silence = encodeVoice(raw);
  assert.equal(silence.byteLength, IMA_BYTES);
  assert.ok(decodeVoice(silence, out) && out.every((s) => s === 0));
  assert.equal(decodeVoice(new ArrayBuffer(17), out), false);
  new Uint8Array(silence)[2] = 89;
  assert.equal(decodeVoice(silence, out), false);
  let signal = 0,
    noise = 0;
  for (let block = 0; block < 64; block++) {
    for (let i = 0; i < raw.length; i++) {
      const t = (block * raw.length + i) / 16000;
      raw[i] = Math.round(
        13000 * Math.sin(t * 2 * Math.PI * 230) + 3900 * Math.sin(t * 2 * Math.PI * 1510),
      );
    }
    const compressed = encodeVoice(raw);
    if (block % 4 === 0) continue; // Decode without the preceding packet.
    assert.ok(decodeVoice(compressed, out));
    assert.equal(out[0], raw[0] / 32768);
    for (let i = 0; i < out.length; i++) {
      signal += raw[i] ** 2;
      noise += (raw[i] - out[i] * 32768) ** 2;
    }
    assert.ok(decodeVoice(raw.buffer, out));
    assert.ok(out.every((v, i) => v === raw[i] / 32768));
  }
  const snr = 10 * Math.log10(signal / noise);
  assert.ok(snr > 25, 'Synthetic tone SNR fell below 25 dB');
  raw.fill(-32768, 0, 256);
  raw.fill(32767, 256);
  assert.ok(decodeVoice(encodeVoice(raw), out));
  assert.ok(out.every((v) => v >= -1 && v < 1));
  console.log(
    '[v3] Independent audio blocks, legacy PCM, mute and range OK. Test tone SNR',
    snr.toFixed(1),
    'dB',
  );
}

async function testCache() {
  const root = await mkdtemp(join(tmpdir(), 'starship-v3-'));
  const app = Fastify();
  try {
    await mkdir(join(root, 'assets'));
    const name = '/assets/test-12345678.js';
    const body = 'const version = 3';
    await writeFile(join(root, 'index.html'), 'game');
    await writeFile(join(root, name), body);
    await writeFile(join(root, name + '.br'), brotliCompressSync(body));
    await writeFile(join(root, name + '.gz'), gzipSync(body));
    await writeFile(join(root, 'assets/font-12345678.woff2'), 'font');
    await writeFile(join(root, 'assets/deck-12345678.wav'), 'audio');
    await writeFile(join(root, 'voice-capture.js'), 'worklet');
    app.addHook('onRequest', async (_request, reply) => {
      reply.header('vary', 'Origin');
    });
    await serveGame(app, root);
    const get = (url: string, value = '') => app.inject({ url, headers: { 'accept-encoding': value } });
    const js = await get(name + '?rev=3', 'gzip, br');
    assert.equal(js.headers['content-encoding'], 'br');
    assert.equal(js.headers.vary, 'Origin, Accept-Encoding');
    assert.deepEqual(js.rawPayload, brotliCompressSync(body));
    assert.match(String(js.headers['cache-control']), /immutable/);
    const gz = await get(name, 'br;q=0,gzip');
    assert.deepEqual(gz.rawPayload, gzipSync(body));
    assert.equal((await get(name, 'br;q=0, gzip;q=0')).body, body);
    const cached = await app.inject({
      url: name,
      headers: { 'if-none-match': String(js.headers.etag) },
    });
    assert.equal(cached.statusCode, 304);
    assert.equal(cached.body, '');
    assert.equal((await app.inject({ url: name, headers: { 'if-none-match': '*' } })).statusCode, 304);
    assert.equal((await app.inject({ method: 'HEAD', url: name })).body, '');
    assert.equal((await get('/assets/font-12345678.woff2')).headers['content-type'], 'font/woff2');
    assert.equal((await get('/assets/deck-12345678.wav')).headers['content-type'], 'audio/wav');
    for (const url of ['/', '/voice-capture.js', '/?room=GAME']) {
      assert.equal((await get(url)).headers['cache-control'], 'no-cache');
    }
    assert.equal((await get('/missing.js')).statusCode, 404);
    assert.equal((await get('/play')).body, 'game');
    const old = await get('/');
    await writeFile(join(root, 'index.html'), 'new game');
    assert.equal((await get('/')).body, 'game');
    const next = Fastify();
    try {
      await serveGame(next, root);
      const fresh = await next.inject({
        url: '/',
        headers: { 'if-none-match': String(old.headers.etag) },
      });
      assert.equal(fresh.statusCode, 200);
      assert.equal(fresh.body, 'new game');
    } finally {
      await next.close();
    }
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}
for (let i = 0; i < 20; i++) testViews();
testAudio();
await testCache();
console.log(
  '[v3] 20 state-replay rounds, role changes, route, correction, emergency and HTTP caching passed',
);
