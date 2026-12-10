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
      color: { dark: '#0b0b0d', light: '#ffffff' },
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
      <div className="qrfail">
        二维码生成失败，请手动输入房间号 <b>{roomId}</b>
      </div>
    );
  }

  return (
    <div className="qr">
      <div className="qrimg">
        <canvas ref={canvasRef} width={size} height={size} />
      </div>
      <div className="qrcap">
        队友用手机扫这个码直接进房
        <div className="qrurl">{joinURL(roomId)}</div>
      </div>
      {IN_WECHAT && (
        <div className="qrnote">
          微信内置浏览器会拦截 http / 局域网地址。请点右上角「⋯」→「在浏览器打开」再扫码。
        </div>
      )}
    </div>
  );
}
