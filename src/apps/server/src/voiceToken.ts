import { createHmac } from 'node:crypto';
import { deflateSync } from 'node:zlib';

/**
 * TRTC UserSig 签发。
 *
 * 算法与腾讯云官方 tls-sig-api-v2-node 保持逐字节一致（已对拍验证），
 * 但只保留本项目用得到的 genUserSig，不引第三方依赖。
 *
 * 密钥只存在服务端环境变量里，绝不下发前端。
 */

/** TRTC 的 base64 变体：+/= 分别换成 *-_（注意不是标准 base64url 的 -_ ） */
function escapeBase64(str: string): string {
  return str.replace(/\+/g, '*').replace(/\//g, '-').replace(/=/g, '_');
}

/** TRTC 要求的 userId 字符集：大小写字母、数字、下划线、连字符，最长 32 字节 */
const VALID_USER_ID = /^[a-zA-Z0-9_-]{1,32}$/;

export function isValidUserId(userId: string): boolean {
  return VALID_USER_ID.test(userId);
}

/**
 * 签发 UserSig。
 * @param sdkAppId  腾讯云控制台的应用 SDKAppID
 * @param secretKey 应用的 SDK 密钥（HMAC 的 key）
 * @param userId    用户标识，≤32 字节，只允许 [a-zA-Z0-9_-]
 * @param expire    有效期（秒）
 */
export function genUserSig(
  sdkAppId: number,
  secretKey: string,
  userId: string,
  expire: number,
): string {
  if (!isValidUserId(userId)) {
    throw new Error(`非法 userId：${userId}（只允许 a-zA-Z0-9_-，最长 32 字节）`);
  }
  if (!Number.isInteger(sdkAppId) || sdkAppId <= 0) {
    throw new Error(`非法 sdkAppId：${sdkAppId}`);
  }
  if (!secretKey) {
    throw new Error('缺少 SDK 密钥');
  }

  const currTime = Math.floor(Date.now() / 1000);

  // 待签名内容：字段顺序与换行必须与官方完全一致
  const contentToBeSigned =
    `TLS.identifier:${userId}\n` +
    `TLS.sdkappid:${sdkAppId}\n` +
    `TLS.time:${currTime}\n` +
    `TLS.expire:${expire}\n`;

  const sig = createHmac('sha256', secretKey).update(contentToBeSigned).digest('base64');

  const sigDoc = {
    'TLS.ver': '2.0',
    'TLS.identifier': `${userId}`,
    'TLS.sdkappid': Number(sdkAppId),
    'TLS.time': Number(currTime),
    'TLS.expire': Number(expire),
    'TLS.sig': sig,
  };

  const compressed = deflateSync(Buffer.from(JSON.stringify(sigDoc))).toString('base64');
  return escapeBase64(compressed);
}

/**
 * 把本项目的 clientId 转成 TRTC 可用的 userId。
 * clientId 可能含任意字符，这里做确定性清洗；同一个人每次得到同一个 id。
 * 撞车概率极低（8 位十六进制后缀 = 40 亿分之一），且撞车只影响语音不影响游戏。
 */
export function toVoiceUserId(clientId: string): string {
  const cleaned = clientId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20);
  let hash = 2166136261;
  for (let i = 0; i < clientId.length; i++) {
    hash ^= clientId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, '0');
  const id = `${cleaned}${cleaned ? '_' : ''}${suffix}`;
  return id.slice(0, 32);
}

/**
 * 把本项目房间号映射成 TRTC 数字房间号。
 * TRTC 数字房间号范围 1 - 4294967294。取哈希后对范围内取模，冲突概率可接受：
 * 即使两个游戏房间撞到同一个语音房间，也只是串音，不会泄露任何游戏信息
 * （语音里本来就没有系统下发的东西）。
 */
export function toVoiceRoomId(roomId: string): number {
  let hash = 5381;
  for (let i = 0; i < roomId.length; i++) {
    hash = (hash * 33) ^ roomId.charCodeAt(i);
  }
  const n = (hash >>> 0) % 4294967294;
  return n === 0 ? 1 : n;
}
