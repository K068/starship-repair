import { solo } from './solo.ts';
/**
 * 扫码进房支持。
 *
 * 解决三个会让「3 台手机扫码进同一房」当场翻车的问题：
 *   1. 房主用 127.0.0.1 / localhost 打开 → 码里是回环地址，手机扫了指向手机自己；
 *   2. 微信内置浏览器（X5）会拦 http 明文 + 局域网 IP，提示「无法确认该网页的安全性」；
 *   3. 手机要手输 4 位房间号，容易输错。
 *
 * 地址解析三态：
 *   公网模式（/lanips 返回 public=true）→ 原样用 location.origin；
 *   回环地址且拿到了局域网 IP          → 换成 http://<局域网IP>:<port>；
 *   其它（已经是局域网 IP / 域名）      → 原样用 location.origin。
 */

export interface ScanHostState {
  origin: string;
  lanIP: string;
  port: string;
  loopback: boolean;
  public: boolean;
  ready: boolean;
}

export const IN_WECHAT = /MicroMessenger/i.test(navigator.userAgent);

/**
 * 平台分享链路的校验参数（?sharecode=xxx）。
 * 公网发布后，缺这个参数的所有请求都会被网关 403 拦掉，
 * 所以二维码链接、同源 fetch、Socket 握手都必须原样带上。
 */
export function shareCode(): string {
  try {
    return new URLSearchParams(location.search).get('sharecode') || '';
  } catch {
    return '';
  }
}

/** 给一个同源路径补上 sharecode，返回可直接 fetch 的地址。 */
export function withShare(path: string): string {
  const code = shareCode();
  if (!code) return path;
  return `${path}${path.includes('?') ? '&' : '?'}sharecode=${encodeURIComponent(code)}`;
}

export const ScanHost: ScanHostState = {
  origin: location.origin,
  lanIP: '',
  port: location.port || '',
  loopback: /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(location.origin),
  public: false,
  ready: false,
};

/** 向服务端要本机局域网 IP；失败不致命，退回 location.origin。 */
export async function initScanHost(): Promise<void> {
  try {
    const res = await fetch(withShare('/lanips'), { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      ips?: string[];
      public?: boolean;
      publicOrigin?: string | null;
    };
    ScanHost.public = Boolean(data.public);
    ScanHost.lanIP = (data.ips && data.ips[0]) || '';
    if (data.publicOrigin) {
      ScanHost.origin = data.publicOrigin;
    }
  } catch {
    // 拿不到就按原样地址走，二维码仍然可用（只是可能指向回环）
  } finally {
    ScanHost.ready = true;
  }
}

/** 二维码里该写的 origin。 */
export function scanOrigin(): string {
  if (ScanHost.public) return ScanHost.origin;
  if (ScanHost.loopback && ScanHost.lanIP) {
    return `${location.protocol}//${ScanHost.lanIP}${ScanHost.port ? `:${ScanHost.port}` : ''}`;
  }
  return ScanHost.origin;
}

/** 某个房间的进房链接。必须带上 sharecode，否则公网网关会 403。 */
export function joinURL(roomId: string): string {
  const base = `${scanOrigin()}/?room=${encodeURIComponent(roomId)}`;
  const code = shareCode();
  return code ? `${base}&sharecode=${encodeURIComponent(code)}` : base;
}

/** 从地址栏读房间号（?room=AB12）。读不到返回空串。 */
export function roomIdFromURL(): string {
  if (solo) return '';
  try {
    const raw = new URLSearchParams(location.search).get('room') || '';
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  } catch {
    return '';
  }
}

/** 读完后把地址栏的 ?room= 抹掉，避免刷新时重复自动加入。 */
export function clearRoomFromURL(): void {
  try {
    const url = new URL(location.href);
    if (!url.searchParams.has('room')) return;
    url.searchParams.delete('room');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch {
    // ignore
  }
}
