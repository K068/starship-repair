import { useEffect, useRef, type ReactNode } from 'react';
import type { ClientRoomView, ControlColor, PlayerRole } from '@starship/shared';
import { COLOR_HEX, COLOR_LABEL, ROLE_META, remainSec } from './meta.ts';
import { playLocal } from './audio.ts';

/* ───────── 外壳（三端共用：描边 / 圆角 / 下沉阴影 + 四角螺丝 + 上下警示条） ───────── */

interface ShellProps {
  role?: PlayerRole;
  crit?: boolean;
  win?: boolean;
  shake?: '' | 'shake' | 'shake2';
  /** 固定在机身里、不随内容滚动的东西（语音按钮等）。 */
  overlay?: ReactNode;
  children: ReactNode;
}

export function Shell({ role, crit, win, shake, overlay, children }: ShellProps) {
  const cls = ['frame', crit ? 'crit' : '', win ? 'win' : '', shake].filter(Boolean).join(' ');
  return (
    <div className={cls} data-role={role}>
      <i className="screw tl" />
      <i className="screw tr" />
      <i className="screw bl" />
      <i className="screw br" />
      <div className="hz top" />
      {overlay}
      <div className="frame-scroll">{children}</div>
      <div className="hz bottom" />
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

/* ───────── 应急指令面板 ─────────
   中途的泄压 / 抢修 / 解码指令，以及最后的曲速点火，都走这块面板。
   谁该动手由服务端指定：按铃、连点、读口令或输密码，其他人只能盯进度。 */
function CodeMark({ color }: { color: ControlColor }) {
  return (
    <span style={{ display: 'grid', placeItems: 'center', height: '100%', color: 'white',
      textShadow: '0 1px 3px black, 0 0 3px black', fontStyle: 'normal', fontWeight: 900 }}>
      {COLOR_LABEL[color][0]}
    </span>
  );
}

export function EmergencyPanel({
  view,
  onHoldStart,
  onHoldEnd,
  onTap,
  onCodeInput,
  onAnnounce,
}: {
  view: ClientRoomView;
  onHoldStart: () => void;
  onHoldEnd: () => void;
  onTap: () => void;
  onCodeInput: (color: ControlColor) => void;
  onAnnounce: () => void;
}) {
  const event = view.emergency;
  if (!event) return null;

  const left = remainSec(event.deadlineAt, view.serverNow);
  const self = view.selfRole;
  const selfPlayer = view.players.find((p) => p.clientId === view.selfClientId);
  const holding = selfPlayer?.isHoldingEmergency ?? false;
  const urgent = left < 5;
  const asHold = event.kind === 'HOLD' || event.stage === 'hold';
  const isHolder = event.holderRole === self;
  const isEnterer = event.entererRole === self;
  const isTarget = event.targetRole === self;
  const codeLength = event.code?.length ?? (event.kind === 'IGNITION' ? 4 : 3);

  const duty = asHold
    ? event.kind === 'IGNITION' ? '全员' : ROLE_META[event.targetRole!].code
    : event.kind === 'TAPS' ? ROLE_META[event.targetRole!].code
    : `${ROLE_META[event.holderRole!].code} 念 · ${ROLE_META[event.entererRole!].code} 输`;
  const title =
    event.kind === 'IGNITION'
      ? event.stage === 'code'
        ? '点火密钥'
        : '点火长按'
      : event.kind === 'HOLD'
        ? '应急泄压'
        : event.kind === 'TAPS'
          ? '应急抢修'
          : '应急解码';

  return (
    <div className={`emgpanel${urgent ? ' urgent' : ''}${holding ? ' held' : ''}`}>
      <div className="row between">
        <span className="strong small">🚨 {title} · {duty}</span>
        <span className={`tag${urgent ? ' red' : ''}`}>{left.toFixed(1)}s</span>
      </div>

      {/* HOLD / 点火按住 */}
      {asHold && (isTarget || event.kind === 'IGNITION') ? (
        <HoldButton
          label={holding
            ? event.kind === 'IGNITION' && view.players.some(p => !p.isHoldingEmergency)
              ? '别松手，等队友' : `保持 ${Math.round(event.progress * 100)}%`
            : event.kind === 'IGNITION' ? '按住点火 2 秒' : '按住应急阀 2 秒'}
          active={isTarget || event.kind === 'IGNITION'}
          down={holding}
          onPress={onHoldStart}
          onRelease={onHoldEnd}
        />
      ) : null}

      {/* TAPS */}
      {event.kind === 'TAPS' ? (
        isTarget ? (
          <button
            type="button"
            className="btn red block bigtap"
            onClick={() => {
              playLocal('pump');
              onTap();
            }}
          >
            连点抢修 {event.tapsDone}/{event.requiredTaps}
          </button>
        ) : null
      ) : null}

      {/* CODE / 点火输码 */}
      {event.kind === 'CODE' || (event.kind === 'IGNITION' && event.stage === 'code') ? (
        <div className="col" style={{ gap: 6 }}>
          {isHolder ? (
            <>
              <div className="codebar">
                {(event.code ?? []).map((color, index) => (
                  <i key={index} style={{ background: COLOR_HEX[color] }} title={COLOR_LABEL[color]}><CodeMark color={color} /></i>
                ))}
              </div>
              {event.codeAnnounced ? (
                <div className="tiny center" style={{ color: 'var(--green)' }}>
                  ✅ 已传达，等 {roleName(event.entererRole)} 输入
                </div>
              ) : (
                <button type="button" className="btn block" onClick={onAnnounce}>
                  📣 传达口令
                </button>
              )}
            </>
          ) : isEnterer ? (
            <>
              <div className="codebar">
                {Array.from({ length: codeLength }, (_, index) => {
                  const color = event.entered[index];
                  return (
                    <i
                      key={index}
                      className={color ? '' : 'blank'}
                      style={color ? { background: COLOR_HEX[color] } : undefined}
                    >{color && <CodeMark color={color} />}</i>
                  );
                })}
              </div>
              {event.codeAnnounced && event.code ? (
                <div className="codekeys">
                  {(['red', 'yellow', 'blue', 'green'] as ControlColor[]).map((color) => (
                    <button
                      key={color}
                      type="button"
                      className="codekey"
                      style={{ background: COLOR_HEX[color] }}
                      aria-label={COLOR_LABEL[color]}
                      onClick={() => {
                        playLocal('code');
                        onCodeInput(color);
                      }}
                    ><CodeMark color={color} /></button>
                  ))}
                </div>
              ) : (
                <div className="tiny muted center">等 {roleName(event.holderRole)} 传达口令</div>
              )}
            </>
          ) : (
            <div className="tiny muted center">
              继续处理故障，无需输入
            </div>
          )}
        </div>
      ) : null}

      {event.kind === 'IGNITION' && event.stage === 'hold' ? (
        <div className="row" style={{ gap: 6, justifyContent: 'center', marginTop: 6 }}>
          {(['radar', 'operator', 'manual'] as PlayerRole[]).map((role) => {
            const player = view.players.find((p) => p.role === role);
            return (
              <span
                key={role}
                className={`tag${player?.isHoldingEmergency ? ' green' : ''}`}
              >
                {ROLE_META[role].code}
                {player?.isHoldingEmergency ? ' ✋' : ''}
              </span>
            );
          })}
        </div>
      ) : null}

      <div style={{ marginTop: 7 }}>
        <Bar
          value={event.progress * 100}
          tone={urgent ? 'red' : 'yellow'}
        />
      </div>
    </div>
  );
}

function roleName(role?: PlayerRole): string {
  return role ? `${ROLE_META[role].code} ${ROLE_META[role].title.replace(/^[ABC] · /, '')}` : '全员';
}

/** A big physical hold button; only reports while it is actually held down. */
function HoldButton({
  label,
  active,
  down,
  onPress,
  onRelease,
}: {
  label: string;
  active: boolean;
  down: boolean;
  onPress: () => void;
  onRelease: () => void;
}) {
  const pressedRef = useRef(false);
  const press = () => {
    if (!active || pressedRef.current) return;
    pressedRef.current = true;
    playLocal('emgDown');
    onPress();
  };
  const release = () => {
    if (!pressedRef.current) return;
    pressedRef.current = false;
    playLocal('emgUp');
    onRelease();
  };
  useEffect(() => {
    if (!active && pressedRef.current) {
      pressedRef.current = false;
      onRelease();
    }
  }, [active, onRelease]);

  return (
    <div
      className={`holdbtn${active ? '' : ' off'}${down ? ' down' : ''}`}
      role="button"
      aria-disabled={!active}
      aria-pressed={down}
      tabIndex={active ? 0 : -1}
      onKeyDown={e => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat) press();
        }
      }}
      onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') release(); }}
      onBlur={release}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        press();
      }}
      onPointerUp={release}
      onLostPointerCapture={release}
      onPointerCancel={release}
      style={{ touchAction: 'none' }}
    >
      {label}
    </div>
  );
}

/* ───────── 进度条 ───────── */

export function Bar({ value, tone = 'yellow' }: { value: number; tone?: 'red' | 'yellow' | 'blue' | 'green' }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={`bar ${tone}`}>
      <i style={{ transform: `scaleX(${v / 100})` }} />
    </div>
  );
}

/* ───────── 警报灯 ───────── */

export function Lamp({ tone, on }: { tone: 'r' | 'y' | 'g'; on?: boolean }) {
  return <i className={`lamp ${tone}${on ? ' on' : ''}`} />;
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
