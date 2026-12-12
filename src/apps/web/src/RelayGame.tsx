import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { RouteEvent } from '@starship/shared';
import { playLocal } from './audio.ts';

type Point = { x: number; y: number };
const clamp = (v: number) => Math.min(2, Math.max(0, v));
const angles = [-55, 0, 55];
const ports = [52, 150, 248];
function local(e: PointerEvent<SVGSVGElement>) {
  const matrix = e.currentTarget.getScreenCTM()!;
  return new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
}
function bearing(p: Point) {
  return clamp(1 + (Math.atan2(p.x - 150, 106 - p.y) * 180) / Math.PI / 55);
}

export function RelayGame({
  route,
  choose,
}: {
  route: RouteEvent;
  choose: (route: RouteEvent, choice: number) => void;
}) {
  const tray = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    tray.current?.closest('[data-route]')?.scrollIntoView({ block: 'nearest' });
  }, []);
  const leg = route.legs[route.passes.length];
  const radar = leg.role === 'radar',
    patch = leg.role === 'operator';
  const [keyboard, setKeyboard] = useState(false);
  const [index, setIndex] = useState(1);
  const [cursor, setCursor] = useState<Point | null>(null);
  const capture = useRef<{ id: number; start: Point } | null>(null);
  function release() {
    capture.current = null;
    setCursor(null);
  }
  function down(e: PointerEvent<SVGSVGElement>) {
    if (!e.isPrimary || e.button !== 0 || capture.current) return;
    const p = local(e);
    if (patch && Math.hypot(p.x - 150, p.y - 92) > 34) return;
    setKeyboard(false);
    capture.current = { id: e.pointerId, start: p };
    e.currentTarget.setPointerCapture(e.pointerId);
    setCursor(p);
  }
  function up(e: PointerEvent<SVGSVGElement>) {
    if (capture.current?.id !== e.pointerId) return;
    const p = local(e),
      start = capture.current.start;
    release();
    if (patch) {
      const port = ports.findIndex((x) => Math.hypot(x - p.x, 42 - p.y) < 32);
      if (port >= 0) choose(route, port);
      return;
    }
    if (radar) setIndex(Math.round(bearing(p)));
    else setIndex(Math.round(clamp(index + (p.y - start.y) / 32)));
    playLocal('ratchet');
  }
  const pos =
    cursor && capture.current
      ? radar
        ? bearing(cursor)
        : clamp(index + (cursor.y - capture.current.start.y) / 32)
      : index;
  const plug = cursor ?? { x: 150, y: 92 };
  const verb = radar ? '转动指针指向' : patch ? '把红线拖到' : '上下滑动，把';
  const hint = radar ? '，再点锁定' : patch ? '下方的圆孔后松手' : '移入红框左侧，再点译出';
  return (
    <div ref={tray} className="relay-game" data-station={leg.role}>
      <div className="row between tiny">
        <strong>
          {verb}「{route.signal}」{hint}
        </strong>
        {route.mistakes > 0 && <span className="tag red">误选 {route.mistakes} 次</span>}
      </div>
      <svg
        viewBox="0 0 300 122"
        tabIndex={0}
        role="slider"
        aria-label={verb + route.signal}
        aria-valuemin={0}
        aria-valuemax={2}
        aria-valuenow={index}
        aria-valuetext={leg.inputs[index] + ' → ' + leg.outputs[index]}
        onKeyDown={(e) => {
          if (['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(e.key)) {
            e.preventDefault();
            setKeyboard(true);
            setIndex(clamp(index + (['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : 1)));
          } else if (['Enter', ' '].includes(e.key)) {
            e.preventDefault();
            if (!e.repeat) choose(route, index);
          }
        }}
        onPointerDown={down}
        onPointerMove={(e) => {
          if (capture.current?.id === e.pointerId) setCursor(local(e));
        }}
        onPointerUp={up}
        onPointerCancel={e => { if (capture.current?.id === e.pointerId) release(); }}
        onLostPointerCapture={e => { if (capture.current?.id === e.pointerId) release(); }}
      >
        {radar ? (
          <>
            {[34, 58, 83].map((r) => (
              <circle
                key={r}
                cx="150"
                cy="106"
                r={r}
                fill="none"
                stroke="var(--metal-edge)"
                strokeWidth="2"
              />
            ))}
            {Array.from({ length: 15 }, (_, i) => (
              <path
                key={i}
                d="M150 9v6"
                stroke="var(--cream-wall)"
                strokeWidth="2"
                transform={`rotate(${(i - 7) * 10} 150 106)`}
              />
            ))}
            <g transform={`rotate(${(pos - 1) * 55} 150 106)`}>
              <path d="M150 106L130 23Q150 17 170 23Z" fill="var(--green)" opacity=".21" />
              <path d="M150 106V34" stroke="var(--green)" strokeWidth="5" />
            </g>
            {angles.map((angle, i) => {
              const a = (angle * Math.PI) / 180;
              return (
                <g key={i} transform={`translate(${150 + 82 * Math.sin(a)} ${106 - 82 * Math.cos(a)})`}>
                  <circle
                    r="17"
                    fill={Math.round(pos) === i ? 'var(--green)' : 'var(--cream)'}
                    stroke="var(--ink)"
                    strokeWidth="3"
                  />
                  <text y="6">{leg.inputs[i]}</text>
                </g>
              );
            })}
            <circle cx="150" cy="106" r="13" stroke="var(--ink)" strokeWidth="3" fill="var(--yellow)" />
            <path d="M144 106h12" stroke="var(--ink)" strokeWidth="3" />
          </>
        ) : patch ? (
          <>
            {ports.map((x, i) => (
              <g transform={`translate(${x} 42)`} key={x}>
                <rect
                  x="-33"
                  y="-38"
                  width="66"
                  height="65"
                  rx="10"
                  fill="var(--metal-hi)"
                  stroke="var(--ink)"
                  strokeWidth="3"
                />
                <text y="-19" style={{ fill: 'var(--cream)' }}>
                  {leg.inputs[i]}
                </text>
                <circle
                  cy="5"
                  r="18"
                  fill="var(--ink)"
                  stroke={
                    (cursor ? Math.hypot(x - plug.x, 42 - plug.y) < 32 : i === index && keyboard)
                      ? 'var(--green)'
                      : 'var(--cream-wall)'
                  }
                  strokeWidth="5"
                />
                <circle cy="5" r="6" fill="var(--metal-edge)" />
              </g>
            ))}
            <path
              d={`M48 134 Q55 80 ${plug.x} ${plug.y + 14}`}
              stroke="var(--ink)"
              strokeWidth="15"
              fill="none"
            />
            <path
              d={`M48 134 Q55 80 ${plug.x} ${plug.y + 14}`}
              stroke="var(--red)"
              strokeWidth="8"
              fill="none"
            />
            <g transform={`translate(${plug.x} ${plug.y})`} stroke="var(--ink)" strokeWidth="3">
              <rect x="-8" y="-18" width="16" height="17" fill="var(--cream)" rx="3" />
              <rect x="-17" y="-6" width="34" height="25" rx="6" fill="var(--red)" />
              <path d="M-9 3h18M-9 10h18" />
            </g>
          </>
        ) : (
          <>
            <rect
              x="62"
              y="3"
              width="176"
              height="116"
              rx="14"
              stroke="var(--ink)"
              strokeWidth="5"
              fill="var(--paper)"
            />
            {Array.from({ length: 10 }, (_, i) => (
              <path
                key={i}
                d={`M70 ${16 + 10 * i}h12m136 0h12`}
                stroke="var(--cream-wall)"
                strokeWidth="3"
              />
            ))}
            {leg.inputs.map((input, i) => (
              <g
                key={input}
                transform={`translate(150 ${61 + (pos - i) * 32})`}
                opacity={Math.max(0, 1 - Math.abs(pos - i) * 0.55)}
              >
                <text y="6">
                  {input}　→　{leg.outputs[i]}
                </text>
              </g>
            ))}
            <rect
              x="85"
              y="44"
              width="130"
              height="34"
              rx="6"
              stroke="var(--red-wall)"
              strokeWidth="3"
              fill="none"
            />
            <path fill="var(--yellow)" d="M36 49l18 12-18 12zM264 49l-18 12 18 12z" />
          </>
        )}
      </svg>
      {!patch && (
        <button className="btn sm block" onClick={() => choose(route, index)}>
          {radar ? '锁定' : '译出'} {leg.inputs[index]} → {leg.outputs[index]}
        </button>
      )}
    </div>
  );
}
