import type { CSSProperties } from 'react';
import type { ClientRoomView, ControlItem } from '@starship/shared';
import { VALID_ACTIONS_BY_CONTROL_TYPE } from '@starship/shared';
import { EmgButton, RoleLine, VentHud } from '../ui.tsx';
import { COLOR_HEX, iconSvg, remainSec } from '../meta.ts';
import { playLocal } from '../audio.ts';

interface Props {
  view: ClientRoomView;
  onOperate: (controlId: string, actionType: string) => void;
  onCalibrate: (delta: number) => void;
  onSyncPress: () => void;
  onSyncRelease: () => void;
}

/**
 * B · 疯狂操作手.
 *
 * Eight wordless controls laid out as two rows. Every press sends the control's
 * basic action; the server turns two quick taps on one button into a double tap.
 * B never sees which fault is active, only what the crew shouts.
 */
export function OperatorEnd({
  view,
  onOperate,
  onCalibrate,
  onSyncPress,
  onSyncRelease,
}: Props) {
  const inGame = view.phase === 'PLAYING';
  const cal = view.operatorCalibration;
  const feedback = view.lastOperationFeedback;
  const feedbackFresh =
    feedback !== null && view.serverNow - feedback.at <= 1000;
  const doubleCost = view.activeDisrupt?.type === 'DOUBLE_POWER_COST';

  return (
    <>
      <VentHud
        show={view.phase === 'SYNC_RELEASE' && !!view.syncWindow}
        dots={[
          { k: 'A', on: isRoleHolding(view, 'radar') },
          { k: 'B', on: isRoleHolding(view, 'operator') },
          { k: 'C', on: isRoleHolding(view, 'manual') },
        ]}
        self="B"
        message={
          view.syncWindow?.isFinalWarp
            ? '终极曲速点火 · 三人一起按住'
            : '紧急同步泄压 · 三人一起按住'
        }
        progress={view.syncWindow?.progress ?? 0}
      />

      <RoleLine role="operator" note="8 个控件 · 听队友喊" />

      {/* Blind calibration: A reads the gauge, B nudges the valve */}
      {cal ? (
        <div className="plate" style={{ borderColor: 'var(--yellow)' }}>
          <div className="row between">
            <span className="strong small">{cal.callSign} · 曲速压力盲调</span>
            <span className={`tag${remainSec(cal.deadlineAt, view.serverNow) < 4 ? ' red' : ''}`}>
              {remainSec(cal.deadlineAt, view.serverNow).toFixed(1)}s
            </span>
          </div>
          <div className="small" style={{ margin: '6px 0' }}>
            {cal.inZone ? '✅ 压力在目标区间，保持住' : '压力不在区间，听 A 指挥调压'}
          </div>
          <Bar value={cal.progress * 100} tone="green" />
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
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
            : `❌ 按错了 · 电力 -${doubleCost ? 45 : 25}%`
          : ''}
      </div>

      {/* The panel */}
      <div className="plate grow panelbox">
        <div className="row between tiny muted" style={{ marginBottom: 6 }}>
          <span>第一排</span>
          <span>布局 V{view.panelLayoutVersion}</span>
        </div>
        <div className="panel-grid">
          {view.panelControls.slice(0, 4).map((control) => (
            <ControlKey
              key={control.id}
              control={control}
              enabled={inGame}
              onOperate={onOperate}
            />
          ))}
        </div>
        <div className="tiny muted" style={{ margin: '8px 0 6px' }}>
          第二排
        </div>
        <div className="panel-grid">
          {view.panelControls.slice(4, 8).map((control) => (
            <ControlKey
              key={control.id}
              control={control}
              enabled={inGame}
              onOperate={onOperate}
            />
          ))}
        </div>
      </div>

      <div className="tiny muted center">
        你看不到任何故障 —— 听队友喊「红色闪电，点一下」再动手
      </div>

      <EmgButton
        on={view.phase === 'SYNC_RELEASE' && !!view.syncWindow}
        down={isRoleHolding(view, 'operator')}
        label={view.syncWindow?.isFinalWarp ? '按住点火' : '按住泄压'}
        onPress={onSyncPress}
        onRelease={onSyncRelease}
      />
    </>
  );
}

function Bar({ value, tone }: { value: number; tone: 'green' | 'red' | 'yellow' | 'blue' }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={`bar ${tone}`}>
      <i style={{ width: `${v}%` }} />
    </div>
  );
}

/** One physical key on the panel: colour body, icon face, no words. */
function ControlKey({
  control,
  enabled,
  onOperate,
}: {
  control: ControlItem;
  enabled: boolean;
  onOperate: (controlId: string, actionType: string) => void;
}) {
  const actions = VALID_ACTIONS_BY_CONTROL_TYPE[control.controlType];
  const lit = control.controlType === 'toggle' && control.state === 'on';

  // Every press sends the control's basic action. For a button that means a
  // plain tap: the server joins two quick taps into the manual's "连按 2 次".
  const fire = (actionType: string) => {
    playLocal(control.controlType === 'button' ? 'ui' : 'lever');
    onOperate(control.id, actionType);
  };

  return (
    <button
      type="button"
      className={`pkey${enabled ? '' : ' off'}${lit ? ' lit' : ''}`}
      style={{ '--key': COLOR_HEX[control.color] } as CSSProperties}
      aria-label={`控件 ${control.position + 1}`}
      disabled={!enabled}
      onClick={() => fire(actions[0])}
    >
      <i className="screw s tl" />
      <i className="screw s tr" />
      <span className="pbody">
        <span className="picon" dangerouslySetInnerHTML={{ __html: iconSvg(control.icon, control.color, 44) }} />
        <span className="ptype">{actionHint(control)}</span>
      </span>
    </button>
  );
}

/** A short non-verbal hint for what the key does: one dot for tap, two for double tap. */
function actionHint(control: ControlItem): string {
  if (control.controlType === 'button') return '● ●';
  if (control.controlType === 'toggle') return '▬';
  return '↻';
}

function isRoleHolding(
  view: ClientRoomView,
  role: 'radar' | 'operator' | 'manual',
): boolean {
  const player = view.players.find((p) => p.role === role);
  return player
    ? (view.syncWindow?.holdingPlayerIds.includes(player.clientId) ?? false)
    : false;
}

