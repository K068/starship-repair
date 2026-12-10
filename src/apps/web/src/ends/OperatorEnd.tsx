import { useState, type CSSProperties, type ReactNode } from 'react';
import type { ClientRoomView, ControlColor, ControlItem } from '@starship/shared';
import { EmergencyPanel, RoleLine } from '../ui.tsx';
import { COLOR_HEX, TYPE_GLYPH, iconSvg, remainSec } from '../meta.ts';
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
 * Eight wordless controls cut from one mold: four keys, two switches and two
 * knobs. Their colours are shuffled every match. B never sees a fault; the
 * crew on voice tells him which colour to touch and what to do with it.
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

  return (
    <>
      <RoleLine role="operator" note="8 个控件 · 4 键 2 开关 2 旋钮 · 听 C 报控件" />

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
            {cal.inZone ? '✅ 压力在目标区间，保持住' : '压力不在区间，听 A 指挥调压'}
          </div>
          <div className="bar green">
            <i style={{ width: `${Math.max(0, Math.min(100, cal.progress * 100))}%` }} />
          </div>
          <div className="row" style={{ gap: 8, marginTop: 9 }}>
            <button
              type="button"
              className="btn ghost grow"
              disabled={!inGame}
              onPointerDown={() => {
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
              onPointerDown={() => {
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
            : `❌ 操作不对 · 电力 -${doubleCost ? 45 : 25}%`
          : ''}
      </div>

      {/* The console: one molded panel, eight seated controls */}
      <div className="panelbox grow">
        <div className="opmeta">
          <span>操作台 · 同一套模具</span>
          <span>布局 V{view.panelLayoutVersion}</span>
        </div>
        <div className="opgrid">
          {view.panelControls.map((control) => (
            <ControlCard
              key={control.id}
              control={control}
              enabled={inGame}
              onOperate={onOperate}
            />
          ))}
        </div>
        <div className="opslots" aria-hidden="true">
          <i className="s1" />
          <i className="s2" />
          <i className="s3" />
        </div>
        <div className="oppressure" aria-hidden="true">
          <i />
        </div>
      </div>

      <div className="tiny muted center">
        开关点上半开 / 下半关 · 旋钮点左半逆时针 / 右半顺时针
        <br />
        你看不到任何故障 —— 听 C 把 A 的线索翻译成「红色闪电，顺时针转」再动手
      </div>
    </>
  );
}

/** One physical control: a dark seat, a thick key, one part on its face. */
function ControlCard({
  control,
  enabled,
  onOperate,
}: {
  control: ControlItem;
  enabled: boolean;
  onOperate: (controlId: string, actionType: string) => void;
}) {
  const style = { '--key': COLOR_HEX[control.color] } as CSSProperties;
  return (
    <div className={`kseat${enabled ? '' : ' off'}`} style={style}>
      {control.controlType === 'button' ? (
        <ButtonKey control={control} enabled={enabled} onOperate={onOperate} />
      ) : null}
      {control.controlType === 'toggle' ? (
        <ToggleKey control={control} enabled={enabled} onOperate={onOperate} />
      ) : null}
      {control.controlType === 'valve' ? (
        <ValveKey control={control} enabled={enabled} onOperate={onOperate} />
      ) : null}
    </div>
  );
}

/** Shared face furniture: the black icon and the wordless action hint. */
function FaceChrome({
  control,
  small,
  children,
}: {
  control: ControlItem;
  small?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      <span
        className={`kicon${small ? ' small' : ''}`}
        style={{ '--icon-hole': COLOR_HEX[control.color] } as CSSProperties}
        dangerouslySetInnerHTML={{
          __html: iconSvg(control.icon, control.color, small ? 18 : 38, true, '#111114'),
        }}
      />
      {children}
      <span className="khint" aria-hidden="true">
        {TYPE_GLYPH[control.controlType]}
      </span>
    </>
  );
}

/** A solid key. Every press is a tap; two quick presses read as a double tap. */
function ButtonKey({
  control,
  enabled,
  onOperate,
}: {
  control: ControlItem;
  enabled: boolean;
  onOperate: (controlId: string, actionType: string) => void;
}) {
  return (
    <button
      type="button"
      className="okey"
      disabled={!enabled}
      aria-label="按键：点一下，或连按两下"
      onClick={() => {
        playLocal('ui');
        onOperate(control.id, 'tap');
      }}
    >
      <span className="kface">
        <FaceChrome control={control}>{null}</FaceChrome>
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
    playLocal('lever');
    onOperate(control.id, actionType);
  };
  return (
    <div className={`okey togglekey${on ? ' on' : ''}`}>
      <span className="kface">
        <FaceChrome control={control} small>
          <span className="kswitch" aria-hidden="true">
            <span className="kgroove">
              <span className="kknob" />
              <span className="klamp" />
            </span>
            <span className="kdash a" />
            <span className="kdash b" />
          </span>
        </FaceChrome>
      </span>
      <button
        type="button"
        className="thalf up"
        disabled={!enabled}
        aria-label="开关：拨到开"
        onClick={() => flip('toggle_on')}
      />
      <button
        type="button"
        className="thalf down"
        disabled={!enabled}
        aria-label="开关：拨到关"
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
    playLocal('lever');
    setAngle((prev) => prev + dir * 45);
    onOperate(control.id, dir === 1 ? 'rotate_cw' : 'rotate_ccw');
  };
  return (
    <div className={`okey valvekey${enabled ? '' : ' off'}`}>
      <span className="kface">
        <FaceChrome control={control} small>
          <span className="kwell" aria-hidden="true">
            <span className="kticks" />
            <span className="kknob2" style={{ transform: `rotate(${angle}deg)` }}>
              <span />
            </span>
          </span>
        </FaceChrome>
      </span>
      <button
        type="button"
        className="vhalf left"
        disabled={!enabled}
        aria-label="旋钮：逆时针转"
        onClick={() => turn(-1)}
      >
        ↺
      </button>
      <button
        type="button"
        className="vhalf right"
        disabled={!enabled}
        aria-label="旋钮：顺时针转"
        onClick={() => turn(1)}
      >
        ↻
      </button>
    </div>
  );
}
