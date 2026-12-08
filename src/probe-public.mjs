import { createRequire } from 'node:module';
const require = createRequire(new URL('./apps/web/package.json', import.meta.url));
const { io } = require('socket.io-client');

const BASE = process.env.URL;
const SHARE = process.env.SHARE || '';
const T0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);

const sock = io(BASE, {
  transports: ['websocket'],
  forceNew: true,
  ...(SHARE ? { query: { sharecode: SHARE } } : {}),
});

sock.on('connect', () => {
  log('connect ok sid=', sock.id);
  log('transport=', sock.io.engine?.transport?.name);
  sock.emit('room:create', {
    clientId: 'cid-probe-' + Math.random().toString(36).slice(2, 8),
    playerName: '探针',
    preferredRole: 'radar',
  });
});
sock.on('connect_error', (e) => log('connect_error', e.message, '|', e.description ?? '', '|', e.context?.status ?? ''));
sock.on('disconnect', (r) => log('disconnect', r));
sock.on('room:joined', (p) => log('room:joined', JSON.stringify(p).slice(0, 200)));
sock.on('room:error', (p) => log('room:error', JSON.stringify(p)));
sock.on('game:state_update', (p) => log('state_update phase=', p.state?.phase));
sock.io.on('error', (e) => log('io error', e.message));
sock.io.engine?.on('close', (r) => log('engine close', r));
sock.io.engine?.on('error', (e) => log('engine error', e.message));

setTimeout(() => {
  log('=== 超时退出 connected=', sock.connected);
  process.exit(0);
}, 12000);
