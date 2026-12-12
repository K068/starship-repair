import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { ActionType, ControlItem } from '@starship/shared';
import { playLocal } from './audio.ts';
import { COLOR_LABEL, CONTROL_TYPE_LABEL } from './meta.ts';
import './styles/hardware.css';

type Props = {
  control: ControlItem;
  enabled: boolean;
  onOperate: (id: string, action: ActionType) => void;
};

export function Hardware({ control, enabled, onOperate }: Props) {
  const label = COLOR_LABEL[control.color] + CONTROL_TYPE_LABEL[control.controlType];
  const [open, setOpen] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const start = useRef<{ id: number; y: number; rect: DOMRect } | null>(null);
  const lever = control.controlType === 'lever';
  const resting = lever
    ? control.state === 'on'
      ? 0
      : control.state === 'off'
        ? 1
        : 0.5
    : open
      ? 0
      : 1;
  const position = drag ?? resting;
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(
      () => setOpen(false),
      lever ? 0 : control.controlType === 'guard' ? 4000 : 480,
    );
    return () => clearTimeout(timer);
  }, [open, control.controlType, lever]);

  if (control.controlType === 'guard') {
    return (
      <button
        className="okey safety-key"
        disabled={!enabled}
        aria-expanded={open}
        aria-label={label + (open ? '按下' : '掀盖')}
        onClick={() => {
          if (open) {
            playLocal('keyDown');
            onOperate(control.id, 'guard_press');
          } else playLocal('switchOn');
          setOpen(!open);
        }}
      >
        <span className="kface">
          <i className="guard-cap" />
        </span>
        <span className="guard-lid">
          <i>▲</i>
        </span>
      </button>
    );
  }

  function finish(up: boolean) {
    if (!enabled || open) return;
    if (lever) {
      playLocal('lever');
      onOperate(control.id, up ? 'lever_up' : 'lever_down');
    } else if (up) {
      playLocal('cable');
      setOpen(true);
      onOperate(control.id, 'plug');
    }
  }
  function fraction(e: PointerEvent<HTMLElement>) {
    const rect = start.current?.rect ?? e.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, ((e.clientY - rect.top) / rect.height - 0.22) / 0.56));
  }
  function cancel() {
    start.current = null;
    setDrag(null);
  }
  return (
    <div
      className={lever ? 'okey drive-key' : 'okey patch-key'}
      role={lever ? 'slider' : 'button'}
      aria-label={label + (lever ? '上下拖动' : '向上插入')}
      tabIndex={enabled ? 0 : -1}
      aria-disabled={!enabled}
      aria-valuemin={lever ? 0 : undefined}
      aria-valuemax={lever ? 2 : undefined}
      aria-valuenow={lever ? Math.round((1 - position) * 2) : undefined}
      onKeyDown={(e) => {
        if (e.repeat) return;
        if (lever ? ['ArrowUp', 'ArrowDown'].includes(e.key) : ['Enter', ' '].includes(e.key)) {
          e.preventDefault();
          finish(e.key !== 'ArrowDown');
        }
      }}
      onPointerDown={(e) => {
        if (!enabled || !e.isPrimary || e.button !== 0 || open || (!lever && fraction(e) < 0.5)) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { id: e.pointerId, y: e.clientY, rect: e.currentTarget.getBoundingClientRect() };
        setDrag(resting);
      }}
      onPointerMove={(e) => {
        if (start.current?.id === e.pointerId) setDrag(fraction(e));
      }}
      onPointerCancel={(e) => {
        if (start.current?.id === e.pointerId) cancel();
      }}
      onLostPointerCapture={(e) => {
        if (start.current?.id === e.pointerId) cancel();
      }}
      onPointerUp={(e) => {
        if (start.current?.id !== e.pointerId) return;
        const delta = e.clientY - start.current.y;
        const at = fraction(e);
        const rect = start.current?.rect ?? e.currentTarget.getBoundingClientRect();
        cancel();
        if (e.clientX < rect.left - 16 || e.clientX > rect.right + 16) return;
        if (at <= 0.25 && delta < -10) finish(true);
        if (lever && at >= 0.75 && delta > 10) finish(false);
      }}
    >
      <span className="kface">
        {lever ? (
          <>
            <i className="drive-slot" />
            <i
              className="drive-grip"
              style={{ top: 19 + 62 * position + '%', transition: drag === null ? undefined : 'none' }}
            />
          </>
        ) : (
          <>
            <i className="patch-hole" />
            <i className="patch-wire" style={{ top: 24 + 54 * position + '%' }} />
            <i className="patch-tip" style={{ top: 24 + 54 * position + '%' }} />
          </>
        )}
      </span>
    </div>
  );
}
