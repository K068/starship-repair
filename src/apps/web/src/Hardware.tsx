import { useRef, useState } from 'react';
import type { ActionType, ControlItem } from '@starship/shared';
import { playLocal } from './audio.ts';
import { COLOR_LABEL } from './meta.ts';
import './styles/hardware.css';

type Props = {
  control: ControlItem;
  enabled: boolean;
  onOperate: (id: string, action: ActionType) => void;
};

export function Lever({ control, enabled, onOperate }: Props) {
  const [drag, setDrag] = useState<number | null>(null);
  const start = useRef<{ id: number; y: number; rect: DOMRect } | null>(null);
  const position = drag ?? (control.state === 'on' ? 0 : control.state === 'off' ? 1 : 0.5);

  function finish(up: boolean) {
    if (!enabled) return;
    playLocal('lever');
    onOperate(control.id, up ? 'lever_up' : 'lever_down');
  }
  function fraction(y: number, rect: DOMRect) {
    return Math.min(1, Math.max(0, ((y - rect.top) / rect.height - 0.22) / 0.56));
  }
  function cancel(id: number) {
    if (start.current?.id !== id) return;
    start.current = null;
    setDrag(null);
  }
  return (
    <div
      className="okey drive-key"
      role="slider"
      aria-label={COLOR_LABEL[control.color] + '拉杆上下拖动'}
      aria-orientation="vertical"
      tabIndex={enabled ? 0 : -1}
      aria-disabled={!enabled}
      aria-valuemin={0}
      aria-valuemax={2}
      aria-valuenow={Math.round((1 - position) * 2)}
      onKeyDown={(e) => {
        if (!e.repeat && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault();
          finish(e.key === 'ArrowUp');
        }
      }}
      onPointerDown={(e) => {
        if (!enabled || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { id: e.pointerId, y: e.clientY, rect: e.currentTarget.getBoundingClientRect() };
      }}
      onPointerMove={(e) => {
        if (start.current?.id === e.pointerId) setDrag(fraction(e.clientY, start.current.rect));
      }}
      onPointerCancel={(e) => cancel(e.pointerId)}
      onLostPointerCapture={(e) => cancel(e.pointerId)}
      onPointerUp={(e) => {
        if (start.current?.id !== e.pointerId) return;
        const { y, rect } = start.current;
        const delta = e.clientY - y;
        const at = fraction(e.clientY, rect);
        cancel(e.pointerId);
        if (e.clientX < rect.left - 16 || e.clientX > rect.right + 16) return;
        if (at <= 0.25 && delta < -10) finish(true);
        if (at >= 0.75 && delta > 10) finish(false);
      }}
    >
      <span className="kface">
        <i className="drive-slot" />
        <i className="drive-grip" style={{ top: 19 + 62 * position + '%', transition: drag === null ? undefined : 'none' }} />
      </span>
    </div>
  );
}
