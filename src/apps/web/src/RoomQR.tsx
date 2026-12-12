import { useEffect, useRef, useState } from 'react';
import { IN_WECHAT, ScanHost, joinURL, initScanHost } from './scan.ts';

interface RoomQRProps {
  roomId: string;
  size?: number;
}

/**
 * 房间二维码。内容是带 ?room= 的进房链接，手机扫完直接进大厅，不用手输房间号。
 * 容器固定白底 + 留白，保证任何背景下都能被扫出来。
 */
export function RoomQR({ roomId, size = 168 }: RoomQRProps) {
  const [ready, setReady] = useState(ScanHost.ready);
  useEffect(() => {
    if (!ready) void initScanHost().then(() => setReady(true));
  }, [ready]);
  const url = ready ? joinURL(roomId) : '';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !url) return;
    let cancelled = false;

    // Direct invitees don't need the QR encoder until they open the sharing panel.
    import('qrcode')
      .then(({ default: QRCode }) => {
        if (cancelled) return;
        return QRCode.toCanvas(canvas, url, {
          width: size,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: { dark: '#0b0b0d', light: '#ffffff' },
        });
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
  }, [size, url]);

  if (!ready) return <div>正在准备进房地址…</div>;
  if (ScanHost.loopback && !ScanHost.lanIP && !ScanHost.public) {
    return <div>暂未获取局域网地址，请在同一服务手动输入房号 {roomId}</div>;
  }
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
        队友扫码直接进房
        <div className="qrurl">{url}</div>
      </div>
      {IN_WECHAT && (
        <div className="qrnote">微信内打不开局域网地址。请点右上角「⋯」→「在浏览器打开」后扫码。</div>
      )}
    </div>
  );
}
