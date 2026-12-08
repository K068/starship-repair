import type { ClientRoomView } from '@starship/shared';
import { EmgButton, Gauge, Lamp, RoleLine, VentHud } from '../ui.tsx';
import { SYM_SVG, remainSec } from '../meta.ts';

interface Props {
  view: ClientRoomView;
  onVentPress: () => void;
  onVentRelease: () => void;
}

/**
 * A · 监控雷达员。
 *
 * 只读 + 一个泄压钮。布局照 demo 原版：双仪表 → 两盏警报灯 + 左右阀回显 → 警报牌。
 * 看得见符号，看不见任何可操作的控件 —— 只能靠嘴把符号报给队友。
 */
export function RadarEnd({ view, onVentPress, onVentRelease }: Props) {
  const playing = view.phase === 'PLAYING';
  const inGap = view.holdUntil > 0;
  const left = remainSec(view.stepDeadlineAt, view.serverNow);
  const low = playing && !inGap && left < view.stepDurSec * 0.35;
  const ventStep = view.sym === 'vent' && !inGap;
  const barPct = playing && !inGap ? (left / Math.max(1, view.stepDurSec)) * 100 : 0;

  const title = !playing
    ? view.phase === 'WAVE_CLEAR'
      ? '本波解除'
      : '准备'
    : inGap
      ? '下一波…'
      : view.waveTitle;

  const ventMsg =
    view.vent.status === 'desync'
      ? '误差超限 · <b>松手重按</b>'
      : `压力 <b>${Math.round(view.pressure)}%</b> · 别爆管`;

  return (
    <>
      <VentHud
        show={ventStep}
        dots={[
          { k: 'A', on: view.emg.radar },
          { k: 'B', on: view.emg.operator },
          { k: 'C', on: view.emg.manual },
        ]}
        self="A"
        message={
          view.vent.status === 'desync'
            ? `三端误差 <b>${((view.vent.diffMs ?? 0) / 1000).toFixed(2)}s</b> 超限 · 松手重按`
            : `还差 <b>${3 - view.vent.holdingCount}</b> 端 · 一起按住别松`
        }
        progress={view.vent.progress}
        desync={view.vent.status === 'desync'}
      />

      <RoleLine role="radar" note="纯展示 · 只负责报符号" />

      {/* 双仪表 */}
      <div className="row">
        <Gauge label="压力" value={view.pressure} danger={80} />
        <Gauge label="流量" value={view.flow} danger={101} />
      </div>

      {/* 两盏警报灯 + 左右阀回显 */}
      <div className="row" style={{ alignItems: 'stretch', gap: 10 }}>
        <LeverEcho label="左阀 · 回显" pos={view.leverEcho?.leverL ?? 'down'} />
        <div className="col" style={{ justifyContent: 'space-around', alignItems: 'center' }}>
          <Lamp tone="r" on={low || view.pressure >= 80} />
          <Lamp tone="y" on={view.phase === 'WAVE_CLEAR'} />
        </div>
        <LeverEcho label="右阀 · 回显" pos={view.leverEcho?.leverR ?? 'up'} />
      </div>

      {/* 警报牌：只有 A 看得到符号 */}
      <div className="sign">
        <div className="cap">故障警报</div>
        <div className="title">{title}</div>
        <div
          className="sym"
          data-sym={view.sym ?? ''}
          dangerouslySetInnerHTML={{ __html: view.sym ? SYM_SVG[view.sym] : '' }}
        />
        <div className={`cd${playing && !inGap && left < 4 ? ' low' : ''}`}>
          {playing && !inGap ? left.toFixed(1) : '--.-'}
        </div>
        <div className="vent" dangerouslySetInnerHTML={{ __html: ventStep ? ventMsg : '' }} />
        <div className="bar">
          <i className={left < 4 ? 'low' : ''} style={{ width: `${barPct}%` }} />
        </div>
      </div>

      <div className="tiny muted center">
        把上面这个符号大声报给队友，你碰不到任何开关
      </div>

      <EmgButton
        on={ventStep}
        down={view.emg.radar}
        onPress={onVentPress}
        onRelease={onVentRelease}
      />
    </>
  );
}

/** 左右阀回显：B 动了阀门，A 这边能看到它现在的朝上 / 朝下 */
function LeverEcho({ label, pos }: { label: string; pos: 'up' | 'down' }) {
  return (
    <div className="plate leverbox">
      <i className="screw s tl" />
      <i className="screw s tr" />
      <div className="slot" />
      <div className={`lever ${pos}`}>
        <div className="knob" />
        <div className="stem" />
      </div>
      <div className="cap">{label}</div>
    </div>
  );
}
