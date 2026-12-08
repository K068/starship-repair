import type { ReactNode } from 'react';
import type { PlayerRole } from '@starship/shared';
import { ROLE_META } from './meta.ts';
import { playLocal } from './audio.ts';

/* ───────── 外壳（三端共用：描边 / 圆角 / 下沉阴影 + 四角螺丝 + 上下警示条） ───────── */

interface ShellProps {
  role?: PlayerRole;
  crit?: boolean;
  win?: boolean;
  shake?: '' | 'shake' | 'shake2';
  children: ReactNode;
}

export function Shell({ role, crit, win, shake, children }: ShellProps) {
  const cls = ['frame', crit ? 'crit' : '', win ? 'win' : '', shake].filter(Boolean).join(' ');
  return (
    <div className={cls} data-role={role}>
      <i className="screw tl" />
      <i className="screw tr" />
      <i className="screw bl" />
      <i className="screw br" />
      <div className="hz top" />
      {children}
      <div className="hz bottom" />
    </div>
  );
}

/* ───────── 角色标题行（外壳内第二行，对应 demo 的 .role） ───────── */

export function RoleLine({ role, note }: { role: PlayerRole; note?: string }) {
  const m = ROLE_META[role];
  return (
    <div className="roleline">
      <b>{m.code}</b>
      {m.title.replace(/^[ABC] · /, '')}
      {note && <i>{note}</i>}
    </div>
  );
}

/* ───────── 顶栏 ───────── */

interface HudProps {
  role?: PlayerRole;
  wave?: string;
  clock?: number;
  tags?: ReactNode;
}

export function Hud({ role, wave, clock, tags }: HudProps) {
  return (
    <div className="hud">
      {role && <span className="tag role">{ROLE_META[role].short}</span>}
      {wave && <span className="tag">{wave}</span>}
      {tags}
      {typeof clock === 'number' && (
        <span className={`clock${clock <= 20 ? ' low' : ''}`}>{Math.ceil(clock)}s</span>
      )}
    </div>
  );
}

/* ───────── 仪表：绿/黄/红三色扇区 + 白表盘 + 红色指针 + 轴 + 底座条 ───────── */

interface GaugeProps {
  label: string;
  /** 0–100 */
  value: number;
  /** 高于此值进入危急（压力类仪表是「越高越危险」） */
  danger?: number;
}

export function Gauge({ label, value, danger = 80 }: GaugeProps) {
  const v = Math.max(0, Math.min(100, value));
  const deg = -80 + (v / 100) * 160;
  const isCrit = v >= danger;
  return (
    <div className={`gauge${isCrit ? ' crit' : ''}`}>
      <div className="lbl">{label}</div>
      <svg viewBox="0 0 150 122" preserveAspectRatio="none">
        <path d="M20 96 A55 55 0 0 1 47.5 48.4" fill="none" stroke="#3fbf5f" strokeWidth="14" />
        <path d="M47.5 48.4 A55 55 0 0 1 102.5 48.4" fill="none" stroke="#f2c81e" strokeWidth="14" />
        <path d="M102.5 48.4 A55 55 0 0 1 130 96" fill="none" stroke="#e0352b" strokeWidth="14" />
        <path
          className="face"
          d="M27 96 A48 48 0 0 1 123 96 Z"
          fill={isCrit ? '#ffd0cc' : '#e9e6df'}
          stroke="#0c0c0e"
          strokeWidth="2.5"
        />
        <g stroke="#0c0c0e" strokeWidth="2.5" strokeLinecap="round">
          <line x1="46.5" y1="86.7" x2="33.2" y2="82.4" />
          <line x1="57.4" y1="71.7" x2="49.1" y2="60.4" />
          <line x1="75" y1="66" x2="75" y2="52" />
          <line x1="92.6" y1="71.7" x2="100.9" y2="60.4" />
          <line x1="103.5" y1="86.7" x2="116.8" y2="82.4" />
        </g>
      </svg>
      <div className="needle" style={{ transform: `rotate(${deg}deg)` }} />
      <div className="hub" />
      <div className="cap" />
      <div className="val">{Math.round(v)}%</div>
    </div>
  );
}

/* ───────── 紧急泄压钮 ─────────
   三端各有一个，平时哑光锁死；泄压步到了才亮起并闪红圈。
   按下 / 松手都上报服务端 —— 同步误差由服务端用接收时刻算，不信客户端时钟。 */
export function EmgButton({
  on,
  down,
  label = '按住泄压',
  hint = '三人一起按住 · 松手会暂停进度',
  onPress,
  onRelease,
}: {
  /** 现在能不能按（同步窗口进行中） */
  on?: boolean;
  /** 服务端认定的按下状态 */
  down?: boolean;
  label?: string;
  /** 锁定时显示的第二行提示 */
  hint?: string;
  onPress?: () => void;
  onRelease?: () => void;
}) {
  const handle = (v: boolean) => {
    if (!on) return;
    if (v) {
      playLocal('emgDown');
      onPress?.();
    } else {
      playLocal('emgUp');
      onRelease?.();
    }
  };
  return (
    <div
      className={`emg${on ? ' on' : ''}${down ? ' down' : ''}`}
      onPointerDown={() => handle(true)}
      onPointerUp={() => handle(false)}
      onPointerLeave={() => down && handle(false)}
      onPointerCancel={() => down && handle(false)}
      style={{ touchAction: 'none' }}
    >
      <div className="lock">
        <span className="l0">同步长按 · 平时锁死</span>
        <span className="l1">{hint}</span>
      </div>
      <div className="cap">{label}</div>
    </div>
  );
}

/* ───────── 泄压同步条（三端共用，放在顶部警示条位置） ───────── */

export function VentHud({
  show,
  dots,
  self,
  message,
  progress,
  desync,
}: {
  show: boolean;
  /** 三端各自的按下状态，顺序固定 A / B / C */
  dots: { k: string; on: boolean }[];
  self: string;
  message: string;
  progress: number;
  desync?: boolean;
}) {
  if (!show) return null;
  return (
    <div className={`vhud on${desync ? ' desync' : ''}`}>
      <div className="dots">
        {dots.map((d) => (
          <i key={d.k} className={`${d.on ? 'on' : ''}${d.k === self ? 'me' : ''}`}>
            {d.k}
          </i>
        ))}
      </div>
      <div className="msg" dangerouslySetInnerHTML={{ __html: message }} />
      <div className="bar">
        <i style={{ transform: `scaleX(${Math.max(0, Math.min(1, progress))})` }} />
      </div>
    </div>
  );
}

/* ───────── 进度条 ───────── */

export function Bar({ value, tone = 'yellow' }: { value: number; tone?: 'red' | 'yellow' | 'blue' | 'green' }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={`bar ${tone}`}>
      <i style={{ width: `${v}%` }} />
    </div>
  );
}

/* ───────── 警报灯 ───────── */

export function Lamp({ tone, on }: { tone: 'r' | 'y' | 'g'; on?: boolean }) {
  return <i className={`lamp ${tone}${on ? ' on' : ''}`} />;
}

/* ───────── 弹幕 ───────── */

export function Feed({ items }: { items: { id: number; at: string; message: string }[] }) {
  if (items.length === 0) return null;
  return (
    <div className="feed">
      {items.slice(0, 2).map((item) => (
        <div key={item.id}>
          <span className="muted">[{item.at}]</span> {item.message}
        </div>
      ))}
    </div>
  );
}

/* ───────── 弹层 ───────── */

export function Modal({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="modal" onClick={onClose}>
      <div className="box" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
