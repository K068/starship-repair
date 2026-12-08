import { useRef, useState } from 'react';
import type { ClientRoomView, ControlId, LeverPos } from '@starship/shared';
import { EmgButton, Gauge, RoleLine, VentHud } from '../ui.tsx';
import { playLocal } from '../audio.ts';

interface Props {
  view: ClientRoomView;
  onLever: (id: 'leverL' | 'leverR', value: LeverPos) => void;
  onSlider: (value: number, commit: boolean) => void;
  onCable: (id: 'cableRed' | 'cableBlue' | 'cableYel') => void;
  onPower: () => void;
  onEmgPress: () => void;
  onEmgRelease: () => void;
}

const CABLES: { id: 'cableRed' | 'cableBlue' | 'cableYel'; label: string; color: string }[] = [
  { id: 'cableRed', label: '1 · 红线', color: '#e0352b' },
  { id: 'cableBlue', label: '2 · 蓝线', color: '#2f7fd0' },
  { id: 'cableYel', label: '3 · 黄线', color: '#f2c81e' },
];

/**
 * B · 疯狂操作手。
 *
 * 布局照 demo 原版：双仪表 → 红紧急钮 + 黄耗电钮 → 左右阀门 → 横向滑杆 → 三条线缆。
 * 看不见任何符号（服务端下发的 sym 恒为 null），只能听队友指挥。
 * 捣乱鬼会把整块面板翻 180°、或把左右阀门对调 —— 客户端只做视觉，实际状态仍在服务端。
 */
export function OperatorEnd({
  view,
  onLever,
  onSlider,
  onCable,
  onPower,
  onEmgPress,
  onEmgRelease,
}: Props) {
  const controls = view.controls;
  const playing = view.phase === 'PLAYING';
  const ventStep = view.ventArmed;
  const locked = view.serverNow < view.lockUntil;
  const flipped = view.panelFlipped;
  const swapped = view.valvesSwapped;
  void playing;

  // 视觉上的左右阀：被对调时互相换位；被翻转时固定成反方向
  const leftPos: LeverPos = flipped ? 'down' : swapped ? (controls?.leverR ?? 'up') : (controls?.leverL ?? 'down');
  const rightPos: LeverPos = flipped ? 'up' : swapped ? (controls?.leverL ?? 'down') : (controls?.leverR ?? 'up');

  return (
    <>
      <VentHud
        show={ventStep}
        dots={[
          { k: 'A', on: view.emg.radar },
          { k: 'B', on: view.emg.operator },
          { k: 'C', on: view.emg.manual },
        ]}
        self="B"
        message={
          view.vent.status === 'desync'
            ? `三端误差 <b>${((view.vent.diffMs ?? 0) / 1000).toFixed(2)}s</b> 超限 · 松手重按`
            : `还差 <b>${3 - view.vent.holdingCount}</b> 端 · 一起按住别松`
        }
        progress={view.vent.progress}
        desync={view.vent.status === 'desync'}
      />

      <RoleLine role="operator" note="6 控件 · 别猜，听队友喊" />

      <div className={`inner${flipped ? ' flip' : ''}`}>
        {/* 双仪表 */}
        <div className="row">
          <Gauge label="压力" value={view.pressure} danger={80} />
          <Gauge label="流量" value={view.flow} danger={101} />
        </div>

        {/* 红紧急钮（平时灰着，按了算误触）+ 黄耗电钮（按一次 C 屏断电） */}
        <div className="row" style={{ justifyContent: 'space-around', alignItems: 'flex-start' }}>
          <div className="col" style={{ alignItems: 'center', gap: 4 }}>
            <div
              className={`bigbtn r hit${view.emg.operator ? ' down' : ''}${ventStep ? '' : ' lock'}`}
              onPointerDown={() => {
                if (ventStep) playLocal('emgDown');
                onEmgPress();
              }}
              onPointerUp={() => {
                playLocal('emgUp');
                onEmgRelease();
              }}
              onPointerLeave={() => view.emg.operator && onEmgRelease()}
              onPointerCancel={() => view.emg.operator && onEmgRelease()}
              role="button"
              tabIndex={0}
            >
              <div className="cap" />
            </div>
            <span className="tiny muted" style={{ marginTop: 4 }}>
              紧急 · 泄压时一起按
            </span>
          </div>

          <div className="col" style={{ alignItems: 'center', gap: 4 }}>
            <div
              className="bigbtn pw hit"
              onPointerDown={() => {
                playLocal('power');
                onPower();
              }}
              role="button"
              tabIndex={0}
            >
              <div className="cap">
                <svg viewBox="0 0 46 46">
                  <path
                    d="M26 3L9 26h11l-3 17 19-24H24z"
                    fill="#17181b"
                    stroke="#0c0c0e"
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            </div>
            <span className="tiny muted">耗电 · 会断 C 的电</span>
          </div>
        </div>

        {/* 左右阀门：整块面板点一下就在 上 / 下 之间切换 */}
        <div className="row" style={{ gap: 10 }}>
          <LeverPad
            label="左阀门"
            pos={leftPos}
            disabled={locked}
            onToggle={() => {
              playLocal('lever');
              onLever('leverL', (controls?.leverL ?? 'down') === 'up' ? 'down' : 'up');
            }}
          />
          <LeverPad
            label="右阀门"
            pos={rightPos}
            disabled={locked}
            onToggle={() => {
              playLocal('lever');
              onLever('leverR', (controls?.leverR ?? 'up') === 'down' ? 'up' : 'down');
            }}
          />
        </div>

        {/* 横向滑杆：拖动实时上报，松手才算提交 */}
        <Slider value={controls?.slider ?? 0} disabled={locked} onChange={onSlider} />

        {/* 三条彩色线缆：必须拖动一段距离才拔 / 插，轻点不算 */}
        <div className="col" style={{ gap: 6 }}>
          {CABLES.map((c) => (
            <Cable
              key={c.id}
              id={c.id}
              label={c.label}
              color={c.color}
              out={controls?.[c.id] === false}
              disabled={locked}
              onPull={() => onCable(c.id)}
            />
          ))}
        </div>
      </div>

      <div className="tiny muted center">
        你看不到任何符号 —— 等队友喊「左阀上推 / 滑杆往右 / 拔红线」再动手
      </div>

      {/* B 的泄压钮就是上面那颗红钮，这里只放一个不可按的提示位，保持三端版式一致 */}
      <EmgButton on={false} label="泄压用上面那颗红钮" />
    </>
  );
}

/** B 端无法得知当前是不是泄压步（sym 恒为 null），靠服务端下发的 ventArmed 判断红钮是否亮起 */
function LeverPad({
  label,
  pos,
  disabled,
  onToggle,
}: {
  label: string;
  pos: LeverPos;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      className={`plate leverbox hit grow${disabled ? ' off' : ''}`}
      onPointerDown={() => !disabled && onToggle()}
      role="button"
      tabIndex={0}
    >
      <i className="screw s tl" />
      <i className="screw s tr" />
      <div className="slot" />
      <div className={`lever ${pos}`}>
        <div className="knob" />
        <div className="stem" />
      </div>
      <div className="cap">
        {label} · {pos === 'up' ? '上' : '下'}
      </div>
    </div>
  );
}

function Slider({
  value,
  disabled,
  onChange,
}: {
  value: number;
  disabled?: boolean;
  onChange: (v: number, commit: boolean) => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);
  // dragging 用 ref：pointermove 在同一帧内连发，用 state 会读到旧值丢事件
  const draggingRef = useRef(false);
  // 拖动期间只记「有没有到右」这一个布尔量：标签文本只在跨阈值时才变，
  // 这样整个拖动过程基本不触发 React 重渲染
  const [dragRight, setDragRight] = useState<boolean | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef<number>(0);

  const toValue = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return value;
    const rect = el.getBoundingClientRect();
    // 手柄按 padding box 定位（CSS 的 100%），所以这里必须用 clientWidth
    // 并扣掉左边框宽度，否则手指和手柄中心会差出一整个边框
    const PAD = 14;
    const span = Math.max(1, el.clientWidth - PAD * 2);
    const x = clientX - rect.left - el.clientLeft - PAD;
    return Math.max(0, Math.min(1, x / span));
  };

  /**
   * 拖动时直接写 DOM，不经过 React 渲染。
   * React 对 pointermove 这类连续事件是异步调度，渲染要等下一帧；
   * 手柄位置每等一帧就落后手指一个事件，手感上就是「不跟手」。
   */
  const applyHandle = (v: number) => {
    const el = handleRef.current;
    const track = trackRef.current;
    if (!el || !track) return;
    el.style.transition = 'none';
    el.style.left = `${14 + v * (track.clientWidth - 28)}px`;
  };

  // 拖动中把上报压到每帧一次，松手时再发最终值
  const flush = (v: number, commit: boolean) => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    onChange(v, commit);
  };

  const shownRight = dragRight ?? value >= 0.82;

  return (
    <div
      ref={trackRef}
      className={`slider hit${disabled ? ' off' : ''}${dragRight !== null ? ' dragging' : ''}`}
      onPointerDown={(e) => {
        if (disabled) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        draggingRef.current = true;
        const v = toValue(e.clientX);
        pendingRef.current = v;
        applyHandle(v);
        setDragRight(v >= 0.82);
        flush(v, false);
      }}
      onPointerMove={(e) => {
        if (!draggingRef.current || disabled) return;
        const v = toValue(e.clientX);
        pendingRef.current = v;
        // 手柄立刻跟手（直接写 DOM）；上报等下一帧
        applyHandle(v);
        if ((v >= 0.82) !== shownRight) setDragRight(v >= 0.82);
        if (rafRef.current === null) {
          rafRef.current = requestAnimationFrame(() => {
            rafRef.current = null;
            onChange(pendingRef.current, false);
          });
        }
      }}
      onPointerUp={(e) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        const v = toValue(e.clientX);
        applyHandle(v);
        playLocal('sliderCommit');
        flush(v, true);
        // 交回服务端权威值；手柄留在原地等服务端回包，值一致所以不会跳
        setDragRight(null);
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        setDragRight(null);
      }}
    >
      <div className="track" />
      <div
        ref={handleRef}
        className="handle"
        style={{ left: `calc(14px + ${value} * (100% - 28px))` }}
      />
      <div className="tag">滑杆 · {shownRight ? '已到右' : '未到右'}</div>
    </div>
  );
}

/**
 * 线缆：必须拖动才拔 / 插。
 *
 * 原来绑在 onPointerDown 上，手指一碰就拔 —— 误触率极高，
 * 而且线缆本来就该有「拉」的手感。改成：
 *   按下只记录起点，拖动超过 PULL_THRESHOLD 才触发，
 *   拖动过程中插头跟手（直接写 DOM），松手回弹。
 * 轻点、滑了一下又滑回来，都不会触发。
 */
const PULL_THRESHOLD = 26;
const PULL_MAX = 44;

function Cable({
  id,
  label,
  color,
  out,
  disabled,
  onPull,
}: {
  id: string;
  label: string;
  color: string;
  out: boolean;
  disabled?: boolean;
  onPull: () => void;
}) {
  const plugRef = useRef<HTMLDivElement | null>(null);
  const startRef = useRef<{ x: number; id: number } | null>(null);
  const firedRef = useRef(false);
  const [pulling, setPulling] = useState(false);

  const applyPlug = (dx: number) => {
    const el = plugRef.current;
    if (!el) return;
    const clamped = Math.max(-PULL_MAX, Math.min(PULL_MAX, dx));
    el.style.transition = 'none';
    el.style.transform = `translateX(${clamped}px) rotate(${clamped * 0.22}deg)`;
  };

  const release = (fired: boolean) => {
    const el = plugRef.current;
    startRef.current = null;
    setPulling(false);
    if (el) {
      // 清掉内联样式，交回 CSS 的状态位姿（out 时带 rotate）
      el.style.transition = '';
      el.style.transform = '';
    }
    if (fired) onPull();
  };

  return (
    <div
      className={`cable hit${out ? ' out' : ''}${pulling ? ' pulling' : ''}${disabled ? ' off' : ''}`}
      data-cable={id}
      role="button"
      tabIndex={0}
      aria-label={`${label}，拖动拔出或插回`}
      onPointerDown={(e) => {
        if (disabled) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        startRef.current = { x: e.clientX, id: e.pointerId };
        firedRef.current = false;
        setPulling(true);
      }}
      onPointerMove={(e) => {
        const st = startRef.current;
        if (!st || disabled) return;
        const dx = e.clientX - st.x;
        applyPlug(dx);
        // 过阈值就触发一次，之后继续拖不再重复触发
        if (!firedRef.current && Math.abs(dx) >= PULL_THRESHOLD) {
          firedRef.current = true;
          playLocal('cable');
        }
      }}
      onPointerUp={() => {
        if (!startRef.current) return;
        release(firedRef.current);
      }}
      onPointerCancel={() => {
        if (!startRef.current) return;
        release(false);
      }}
    >
      <svg viewBox="0 0 340 40" preserveAspectRatio="none">
        <path
          className="wire"
          d="M40 16 C110 38,230 38,300 16"
          fill="none"
          stroke={color}
          strokeWidth="11"
          strokeLinecap="round"
        />
      </svg>
      <div className="plug l" />
      <div ref={plugRef} className="plug r" />
      <div className="tag">{label} · 拖动</div>
    </div>
  );
}

export type { ControlId };
