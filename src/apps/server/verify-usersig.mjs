// 对拍：本地 voiceToken.ts vs 腾讯云官方 tls-sig-api-v2-node
// 签名内容含 TLS.time，必须冻结 Date.now 才能逐字节比较
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FIXED_MS = 1796000000000;
Date.now = () => FIXED_MS;

const official = require('./official-tlssig.cjs');
const mine = await import(pathToFileURL(path.resolve(__dirname, 'src/apps/server/src/voiceToken.ts')).href);

const SDK_APP_ID = 1400123456;
const SECRET_KEY = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2';

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${detail}`); }
}

console.log('=== 1. UserSig 与官方库逐字节对拍 ===');
const api = new official.Api(SDK_APP_ID, SECRET_KEY);
const cases = [
  ['simple', 'user123', 86400],
  ['with_underscore', 'player_abc', 3600],
  ['with_dash', 'player-abc', 7200],
  ['maxlen32', 'a'.repeat(32), 604800],
  ['mixed', 'K068_test-99', 300],
];
for (const [name, userId, expire] of cases) {
  const a = api.genUserSig(userId, expire);
  const b = mine.genUserSig(SDK_APP_ID, SECRET_KEY, userId, expire);
  check(`genUserSig(${name})`, a === b, `\n    官方: ${a.slice(0, 60)}\n    本地: ${b.slice(0, 60)}`);
}

console.log('\n=== 2. 签名结构自检（解出 JSON）===');
const sig = mine.genUserSig(SDK_APP_ID, SECRET_KEY, 'struct_check', 600);
const unescaped = sig.replace(/\*/g, '+').replace(/-/g, '/').replace(/_/g, '=');
const json = JSON.parse(require('node:zlib').inflateSync(Buffer.from(unescaped, 'base64')).toString());
check('TLS.ver === 2.0', json['TLS.ver'] === '2.0');
check('TLS.identifier 正确', json['TLS.identifier'] === 'struct_check');
check('TLS.sdkappid 为数字', json['TLS.sdkappid'] === SDK_APP_ID && typeof json['TLS.sdkappid'] === 'number');
check('TLS.time 为数字', typeof json['TLS.time'] === 'number');
check('TLS.expire 正确', json['TLS.expire'] === 600);
check('TLS.sig 存在', typeof json['TLS.sig'] === 'string' && json['TLS.sig'].length > 0);
check('无 TLS.userbuf（未启用权限密钥）', !('TLS.userbuf' in json));

console.log('\n=== 3. userId 合法性校验 ===');
check('合法: abc123', mine.isValidUserId('abc123'));
check('合法: a_-b', mine.isValidUserId('a_-b'));
check('拒绝: 空串', !mine.isValidUserId(''));
check('拒绝: 33 字节', !mine.isValidUserId('a'.repeat(33)));
check('拒绝: 含中文', !mine.isValidUserId('玩家'));
check('拒绝: 含点号', !mine.isValidUserId('a.b'));
check('拒绝: 含空格', !mine.isValidUserId('a b'));
check('拒绝: 含 @', !mine.isValidUserId('a@b'));

console.log('\n=== 4. 非法 userId 必须抛错 ===');
let threw = false;
try { mine.genUserSig(SDK_APP_ID, SECRET_KEY, 'bad.id', 600); } catch { threw = true; }
check('非法 userId 抛错', threw);
threw = false;
try { mine.genUserSig(0, SECRET_KEY, 'ok', 600); } catch { threw = true; }
check('非法 sdkAppId 抛错', threw);
threw = false;
try { mine.genUserSig(SDK_APP_ID, '', 'ok', 600); } catch { threw = true; }
check('空密钥抛错', threw);

console.log('\n=== 5. clientId → voiceUserId 映射 ===');
const ids = ['abc', 'client-12345', '中文昵称', 'a'.repeat(100), '', 'x'];
const mapped = ids.map(mine.toVoiceUserId);
for (const [i, m] of mapped.entries()) {
  check(`映射[${i}] 合法: "${ids[i].slice(0, 12)}" -> ${m}`, mine.isValidUserId(m));
}
check('映射稳定（同输入同输出）', mine.toVoiceUserId('client-12345') === mine.toVoiceUserId('client-12345'));
check('不同 clientId 不撞车', new Set(mapped).size === mapped.length);

console.log('\n=== 6. roomId → TRTC 数字房间号 ===');
const rooms = ['ABCD', 'XYZW', '1234', 'room-abc'];
const roomNums = rooms.map(mine.toVoiceRoomId);
for (const [i, n] of roomNums.entries()) {
  check(`房间[${rooms[i]}] -> ${n} 在合法范围`, Number.isInteger(n) && n >= 1 && n <= 4294967294);
}
check('映射稳定', mine.toVoiceRoomId('ABCD') === mine.toVoiceRoomId('ABCD'));

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail === 0 ? 0 : 1);
