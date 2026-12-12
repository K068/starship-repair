import { solo } from '../solo.ts';
import '../styles/hardware.css';
import { memo, useMemo, useState, type CSSProperties } from 'react';
import { DIFFICULTIES } from '@starship/shared';
import type { ClientRoomView, ControlColor, ControlItem } from '@starship/shared';
import { EmergencyPanel } from '../ui.tsx';
import { COLOR_LABEL, COLOR_HEX, remainSec } from '../meta.ts';
import { playLocal } from '../audio.ts';

interface Props {
  view: ClientRoomView;
  onOperate: (controlId: string, actionType: string) => void;
  onCalibrate: (delta: number) => void;
  onEmergencyHoldStart: () => void;
  onEmergencyHoldEnd: () => void;
  onEmergencyTap: () => void;
  onEmergencyCodeInput: (color: ControlColor) => void;
  onEmergencyAnnounce: () => void;
}

/**
 * B · 疯狂操作手.
 *
 * Eight wordless controls in three hardware zones: a 2×2 key bank, two tall
 * switch bays, and two oversized valve wells. No icons or printed symbols —
 * colour + control type is the whole identifier. Colours are unique inside
 * each zone, so "red button / blue switch / green valve" always means one
 * physical control. B never sees a fault; the crew on voice tells him what
 * to touch and what to do.
 */
export function OperatorEnd({
  view,
  onOperate,
  onCalibrate,
  onEmergencyHoldStart,
  onEmergencyHoldEnd,
  onEmergencyTap,
  onEmergencyCodeInput,
  onEmergencyAnnounce,
}: Props) {
  const inGame = view.phase === 'PLAYING';
  const cal = view.operatorCalibration;
  const feedback = view.lastOperationFeedback;
  const feedbackFresh = feedback !== null && view.serverNow - feedback.at <= 1000;
  const doubleCost = view.activeDisrupt?.type === 'DOUBLE_POWER_COST';
  // The server already orders controls by panel position.
  const { buttons, toggles, valves } = useMemo(() => ({
    buttons: view.panelControls.filter(c => c.controlType === 'button'),
    toggles: view.panelControls.filter(c => c.controlType === 'toggle'),
    valves: view.panelControls.filter(c => c.controlType === 'valve'),
  }), [view.panelControls]);
  const overclock = Math.max(0, Math.min(3, view.overclockLevel));
  const hullPct = Math.max(0, Math.min(100, view.shipHealth));

  return (
    <>
      <EmergencyPanel
        view={view}
        onHoldStart={onEmergencyHoldStart}
        onHoldEnd={onEmergencyHoldEnd}
        onTap={onEmergencyTap}
        onCodeInput={onEmergencyCodeInput}
        onAnnounce={onEmergencyAnnounce}
      />

      {/* Blind calibration: A reads the gauge, B nudges the valve */}
      {cal ? (
        <div className="plate calplate">
          <div className="row between">
            <span className="strong small">{cal.callSign} · 曲速压力盲调</span>
            <span className={`tag${remainSec(cal.deadlineAt, view.serverNow) < 4 ? ' red' : ''}`}>
              {remainSec(cal.deadlineAt, view.serverNow).toFixed(1)}s
            </span>
          </div>
          <div className="small" style={{ margin: '7px 0' }}>
            {cal.inZone ? '✅ 已在目标区间，保持' : solo ? '按校准提示调节' : '未在目标区间，听 A 指挥'}
          </div>
          <div className="bar green">
            <i style={{ transform: `scaleX(${Math.max(0, Math.min(1, cal.progress))})` }} />
          </div>
          <div className="row" style={{ gap: 8, marginTop: 9 }}>
            <button
              type="button"
              className="btn ghost grow"
              disabled={!inGame}
              onClick={() => {
                playLocal('lever');
                onCalibrate(-5);
              }}
            >
              ◀ 调低
            </button>
            <button
              type="button"
              className="btn ghost grow"
              disabled={!inGame}
              onClick={() => {
                playLocal('lever');
                onCalibrate(5);
              }}
            >
              调高 ▶
            </button>
          </div>
        </div>
      ) : null}

      {/* Last result of B's own press: correct or wrong */}
      <div
        className={`opfb${feedbackFresh ? ' show' : ''}${feedback?.correct ? '' : ' bad'}`}
        aria-live="polite"
      >
        {feedbackFresh && feedback
          ? feedback.correct
            ? `✅ ${feedback.callSign} 第 ${feedback.stepIndex}/${feedback.totalSteps} 步正确`
            : `❌ 操作错误 · 船体 -${DIFFICULTIES[view.difficulty].damage}% · 电力 -${doubleCost ? 40 : 20}%`
          : ''}
      </div>

      {/* The console: one molded panel with three different hardware zones */}
      <div className="panelbox grow">
        <div className="opmeta">
          <span>操作台 · {solo ? '按上方口令操作' : '听 C 的口令再动手'}</span>
          <span>面板 V{view.panelLayoutVersion}</span>
        </div>
        <div className="opgrid">
          {buttons.map((control, index) => (
            <ControlCard
              key={control.id}
              control={control}
              area={`b${index + 1}`}
              seat="btnseat"
              feedback={feedbackFresh && feedback?.controlId === control.id ? feedback : null}
              enabled={inGame}
              onOperate={onOperate}
            />
          ))}
          {toggles.map((control, index) => (
            <ControlCard
              key={control.id}
              control={control}
              area={`t${index + 1}`}
              seat="toggleseat"
              enabled={inGame}
              onOperate={onOperate}
            />
          ))}
          {valves.map((control, index) => (
            <ControlCard
              key={control.id}
              control={control}
              area={`v${index + 1}`}
              seat="valveseat"
              enabled={inGame}
              onOperate={onOperate}
            />
          ))}
          {/* 超频等级 + 船体：三格灯随连击超频点亮，红窗显示剩余船体 */}
          <div className="opgauge" style={{ gridArea: 'g' }} aria-hidden="true">
            <span className="oglights">
              {[0, 1, 2].map((index) => (
                <i key={index} className={index < overclock ? 'on' : undefined} />
              ))}
            </span>
            <span className="ogbar">
              <i style={{ width: `${hullPct}%` }} />
            </span>
          </div>
        </div>
      </div>

      <div className="tiny muted center">
        开关：上半开、下半关；旋钮：左半逆时针、右半顺时针
      </div>
    </>
  );
}

/** One physical control: a dark seat, a thick key, one part on its face. */
export const ControlCard = memo(function ControlCard({
  control,
  area,
  seat,
  feedback,
  enabled,
  onOperate,
}: {
  control: ControlItem;
  area: string;
  feedback?: ClientRoomView['lastOperationFeedback'];
  seat: 'btnseat' | 'toggleseat' | 'valveseat';
  enabled: boolean;
  onOperate: (controlId: string, actionType: string) => void;
}) {
  const style = {
    '--key': COLOR_HEX[control.color],
    gridArea: area,
  } as CSSProperties;
  return (
    <div className={`kseat ${seat}${enabled ? '' : ' off'}`} style={style}
      onClick={(event) => {
        if (!enabled || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const part = event.currentTarget.querySelector('.kknob2, .kknob, .kface');
        part?.animate?.(
          [{ filter: 'brightness(1.22)', scale: '0.97' }, { scale: '1.02' }, { filter: 'brightness(1)', scale: '1' }],
          { duration: 150, easing: 'ease-out' },
        );
      }}
    >
      {control.controlType === 'button' ? (
        <ButtonKey feedback={feedback} control={control} enabled={enabled} onOperate={onOperate} />
      ) : null}
      {control.controlType === 'toggle' ? (
        <ToggleKey control={control} enabled={enabled} onOperate={onOperate} />
      ) : null}
      {control.controlType === 'valve' ? (
        <ValveKey control={control} enabled={enabled} onOperate={onOperate} />
      ) : null}
    </div>
  );
});

/** A solid key. Every press is a tap; two quick presses read as a double tap. */
function ButtonKey({
  feedback,
  control,
  enabled,
  onOperate,
}: {
  feedback?: ClientRoomView['lastOperationFeedback'];
  control: ControlItem;
  enabled: boolean;
  onOperate: (controlId: string, actionType: string) => void;
}) {
  return (
    <button
      type="button"
      className="okey keycap"
      disabled={!enabled}
      aria-label={`${COLOR_LABEL[control.color]}按键：点一下，或连按两下`}
      onClick={() => {
        playLocal('keyDown');
        onOperate(control.id, 'tap');
      }}
    >
      <span
        key={feedback?.feedbackId}
        className="kface"
        aria-hidden="true"
        data-result={feedback ? (feedback.correct ? 'correct' : 'wrong') : undefined}
      >
        <span className="dish">
          <i className="pilot" />
        </span>
      </span>
    </button>
  );
}

/** A switch: one dark groove, one plastic slider, one status lamp.
 *  Two hit zones so B can always send "on" or "off", even when the slider
 *  already sits at that end. */
function ToggleKey({
  control,
  enabled,
  onOperate,
}: {
  control: ControlItem;
  enabled: boolean;
  onOperate: (controlId: string, actionType: string) => void;
}) {
  const on = control.state === 'on';
  const flip = (actionType: 'toggle_on' | 'toggle_off') => {
    playLocal(actionType === 'toggle_on' ? 'switchOn' : 'switchOff');
    onOperate(control.id, actionType);
  };
  return (
    <div className={`okey togglekey${on ? ' on' : ''}`}>
      <span className="kface">
        <span className="kswitch" aria-hidden="true">
          <span className="kgroove">
            <span className="kknob" />
            <span className="klamp" />
          </span>
        </span>
      </span>
      <button
        type="button"
        className="thalf up"
        disabled={!enabled}
        aria-pressed={on}
        aria-label={`${COLOR_LABEL[control.color]}开关：拨到开`}
        onClick={() => flip('toggle_on')}
      />
      <button
        type="button"
        className="thalf down"
        disabled={!enabled}
        aria-pressed={control.state === 'off'}
        aria-label={`${COLOR_LABEL[control.color]}开关：拨到关`}
        onClick={() => flip('toggle_off')}
      />
    </div>
  );
}

/** A knob: circular well, fine ticks, one plastic knob with a through slot. */
function ValveKey({
  control,
  enabled,
  onOperate,
}: {
  control: ControlItem;
  enabled: boolean;
  onOperate: (controlId: string, actionType: string) => void;
}) {
  const [angle, setAngle] = useState(0);
  const turn = (dir: -1 | 1) => {
    playLocal('ratchet');
    setAngle((prev) => prev + dir * 45);
    onOperate(control.id, dir === 1 ? 'rotate_cw' : 'rotate_ccw');
  };
  return (
    <div className={`okey valvekey${enabled ? '' : ' off'}`}>
      <span className="kface">
        <span className="kwell" aria-hidden="true">
          <span className="kticks" />
          <span className="kknob2" style={{ transform: `rotate(${angle}deg)` }}>
            <span />
          </span>
        </span>
      </span>
      <button
        type="button"
        className="vhalf left"
        disabled={!enabled}
        aria-label={`${COLOR_LABEL[control.color]}旋钮：逆时针转`}
        onClick={() => turn(-1)}
      >
        ↺
      </button>
      <button
        type="button"
        className="vhalf right"
        disabled={!enabled}
        aria-label={`${COLOR_LABEL[control.color]}旋钮：顺时针转`}
        onClick={() => turn(1)}
      >
        ↻
      </button>
    </div>
  );
}
