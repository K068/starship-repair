import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { IN_WECHAT, ScanHost, joinURL } from './scan.ts';

interface RoomQRProps {
  roomId: string;
  size?: number;
}

/**
 * 房间二维码。内容是带 ?room= 的进房链接，手机扫完直接进大厅，不用手输房间号。
 * 容器固定白底 + 留白，保证任何背景下都能被扫出来。
 */
export function RoomQR({ roomId, size = 168 }: RoomQRProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !roomId) return;
    let cancelled = false;

    QRCode.toCanvas(canvas, joinURL(roomId), {
      width: size,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0c0c0e', light: '#ffffff' },
    })
      .then(() => {
        if (!cancelled) setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [roomId, size, ScanHost.ready, ScanHost.lanIP, ScanHost.public]);

  if (failed) {
    return (
      <div className="text-[11px] text-slate-400">
        二维码生成失败，请手动输入房间号 <span className="font-mono text-amber-400">{roomId}</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <div
        className="rounded-xl bg-white p-2 shadow-lg"
        style={{ width: size + 16, height: size + 16 }}
      >
        <canvas ref={canvasRef} width={size} height={size} className="block" />
      </div>
      <div className="text-[11px] text-slate-400 text-center leading-snug">
        队友用手机扫这个码直接进房
        <div className="font-mono text-[10px] text-slate-500 break-all mt-0.5">
          {joinURL(roomId)}
        </div>
      </div>
      {IN_WECHAT && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200 leading-snug max-w-[240px]">
          微信内置浏览器会拦截 http / 局域网地址。请点右上角「⋯」→「在浏览器打开」再扫码。
        </div>
      )}
    </div>
  );
}
