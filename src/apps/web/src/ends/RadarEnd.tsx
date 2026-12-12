import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ClientActiveCrisis, ClientRoomView, ControlColor } from '@starship/shared';
import { EmergencyPanel } from '../ui.tsx';
import { CUE_COLOR_LABEL, CUE_ICON_LABEL, cueIconSvg, remainSec } from '../meta.ts';

/** A report is a radio lock, not a single click; correction takes a little longer. */
export const REPORT_HOLD_MS = 1000;
const CORRECTION_HOLD_MS = 1250;

interface Props {
  view: ClientRoomView;
  onDenoise: () => void;
  onStabilize: () => void;
  onReport: (crisisId: string) => void;
  onCorrect: (crisisId: string) => void;
  onEmergencyHoldStart: () => void;
  onEmergencyHoldEnd: () => void;
  onEmergencyTap: () => void;
  onEmergencyCodeInput: (color: ControlColor) => void;
  onEmergencyAnnounce: () => void;
}

/**
 * A · 监控雷达员.
 *
 * The only screen that sees a fault the moment it starts, and the only one that
 * can tell the rest of the crew which handbook line it is. Until A reports it,
 * C's handbook shows nothing and B has no order to follow. When the AI tampers
 * with a handbook line, the radar gets the truth and can broadcast a correction.
 */
export function RadarEnd({
  view,
  onDenoise,
  onStabilize,
  onReport,
  onCorrect,
  onEmergencyHoldStart,
  onEmergencyHoldEnd,
  onEmergencyTap,
  onEmergencyCodeInput,
  onEmergencyAnnounce,
}: Props) {
  const inGame = view.phase === 'PLAYING';
  const crisis = pickPriority(view.activeCrises);
  const left = crisis ? remainSec(crisis.deadlineAt, view.serverNow) : 0;
  const noisy = view.radarNoiseLevel > 0;
  const others = view.activeCrises.filter((item) => item.crisisId !== crisis?.crisisId);
  const pendingReports = view.activeCrises.filter(
    (item) => item.kind === 'sequence' && !item.reported,
  ).length;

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

      {/* The fault board. Snow hides it until the radar officer clears the noise. */}
      <div className={`sign${noisy ? ' noisy' : ''}`}>
        <div className="cap">
          故障警报
          {pendingReports > 0 ? ` · ${pendingReports} 条待通报` : ''}
        </div>
        {crisis ? (
          <>
            <div className="title">{crisis.callSign}</div>
            {crisis.branch ? (
              <div className="tiny" style={{ opacity: 0.85 }}>
                {crisis.branch.label}
              </div>
            ) : null}
            <div className="sym">
              {crisis.kind === 'calibration' ? (
                <span className="small">曲速压力盲调</span>
              ) : (
                <span
                  dangerouslySetInnerHTML={{
                    __html: cueIconSvg(crisis.visualCue.icon, crisis.visualCue.waveColor, 96),
                  }}
                />
              )}
            </div>
            {crisis.kind !== 'calibration' ? (
              <div className="tiny">
                {CUE_COLOR_LABEL[crisis.visualCue.waveColor]} ·{' '}
                {CUE_ICON_LABEL[crisis.visualCue.icon]}
              </div>
            ) : null}
            <div className={`cd${left < 4 ? ' low' : ''}`}>{left.toFixed(1)}</div>
            <div className="bar">
              <i
                className={left < 4 ? 'low' : ''}
                style={{ transform: `scaleX(${Math.max(0, Math.min(1, left / 18))})` }}
              />
            </div>
            <CrisisActions
              key={crisis.crisisId}
              crisis={crisis}
              inGame={inGame}
              noisy={noisy}
              onReport={onReport}
              onCorrect={onCorrect}
            />
          </>
        ) : (
          <div className="title small">{inGame ? '警报清空' : '待机'}</div>
        )}
      </div>

      {/* A second fault can run at the same time in acts 3 and 4. */}
      {others.length > 0 ? (
        <div className="plate">
          <div className="strong small">另有故障</div>
          {others.map((item) => (
            <div key={item.crisisId} className="radar-extra">
              <div className="row between">
                <span className="tag hl">{item.callSign}</span>
                {item.kind === 'calibration' ? (
                  <span className="small">曲速压力盲调</span>
                ) : (
                  <>
                    <span
                      dangerouslySetInnerHTML={{
                        __html: cueIconSvg(item.visualCue.icon, item.visualCue.waveColor, 28),
                      }}
                    />
                    <span className="tiny">
                      {CUE_COLOR_LABEL[item.visualCue.waveColor]} ·{' '}
                      {CUE_ICON_LABEL[item.visualCue.icon]}
                    </span>
                  </>
                )}
                <span className={`tag${remainSec(item.deadlineAt, view.serverNow) < 4 ? ' red' : ''}`}>
                  {remainSec(item.deadlineAt, view.serverNow).toFixed(1)}s
                </span>
              </div>
              <CrisisActions
                crisis={item}
                inGame={inGame}
                noisy={noisy}
                onReport={onReport}
                onCorrect={onCorrect}
              />
            </div>
          ))}
        </div>
      ) : null}

      {/* Radar skills */}
      <div className="row" style={{ gap: 8 }}>
        <button
          type="button"
          className={`btn grow${noisy ? '' : ' ghost'}`}
          disabled={!inGame || !noisy}
          onClick={onDenoise}
        >
          📡 去噪{noisy ? `（干扰 ${view.radarNoiseLevel}%）` : ''}
        </button>
        <button
          type="button"
          className="btn ghost grow"
          disabled={
            !inGame ||
            crisis === null ||
            view.sharedPower < 20 ||
            (view.radarStabilizeCooldownUntil ?? 0) > view.serverNow
          }
          onClick={onStabilize}
        >
          🛡️ 紧急稳压
          {view.radarStabilizeCooldownUntil && view.radarStabilizeCooldownUntil > view.serverNow
            ? `（冷却 ${Math.ceil(remainSec(view.radarStabilizeCooldownUntil, view.serverNow))}s）`
            : ''}
        </button>
      </div>
    </>
  );
}

/** Report / correct buttons for one fault, plus what the rest of the crew can see. */
function CrisisActions({
  crisis,
  inGame,
  noisy,
  onReport,
  onCorrect,
}: {
  crisis: ClientActiveCrisis;
  inGame: boolean;
  noisy: boolean;
  onReport: (crisisId: string) => void;
  onCorrect: (crisisId: string) => void;
}) {
  if (crisis.kind !== 'sequence') return null;
  const tampered = crisis.tampered === true;
  const blocked = !inGame || noisy;
  return (
    <div className="col" style={{ gap: 5, marginTop: 7 }}>
      <div className="row wrap" style={{ gap: 5 }}>
        {crisis.reported ? (
          <span className="tag green">📡 已通报</span>
        ) : (
          <HoldButton
            className="btn sm red grow"
            label={noisy ? '📡 先去噪' : '📡 按住通报'}
            title={noisy ? '雪花遮挡，先去噪' : `按住 ${REPORT_HOLD_MS / 1000} 秒通报`}
            holdMs={REPORT_HOLD_MS}
            disabled={blocked}
            onComplete={() => onReport(crisis.crisisId)}
          />
        )}
        {tampered ? (
          crisis.corrected ? (
            <span className="tag green">📢 已校正</span>
          ) : crisis.currentStepIndex === 0 ? (
            <HoldButton
              className="btn sm grow"
              label={noisy ? '📢 先去噪' : '📢 按住广播校正'}
              title={
                noisy
                  ? '雪花遮挡，先去噪'
                  : `按住 ${CORRECTION_HOLD_MS / 1000} 秒广播正确第一步`
              }
              holdMs={CORRECTION_HOLD_MS}
              disabled={blocked}
              onComplete={() => onCorrect(crisis.crisisId)}
            />
          ) : (
            <span className="tag red">手册被篡改</span>
          )
        ) : null}
      </div>
    </div>
  );
}

/** A hold-to-confirm button: the signal only locks if the finger stays down. */
export function HoldButton({
  label,
  title,
  holdMs,
  disabled,
  className,
  onComplete,
}: {
  label: string;
  title?: string;
  holdMs: number;
  disabled?: boolean;
  className?: string;
  onComplete: () => void;
}) {
  const timer = useRef<number | null>(null);
  const [holding, setHolding] = useState(false);

  const clear = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    setHolding(false);
  };

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  // A radar glitch cancels a hold in progress; A has to clear the snow first.
  useEffect(() => {
    if (!disabled) return;
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    setHolding(false);
  }, [disabled]);

  const start = () => {
    if (disabled || timer.current !== null) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setHolding(false);
      onComplete();
    }, holdMs);
  };

  return (
    <button
      type="button"
      className={`radar-hold${holding ? ' holding' : ''}${className ? ` ${className}` : ''}`}
      style={{ '--hold-ms': `${holdMs}ms` } as CSSProperties}
      disabled={disabled}
      title={title}
      aria-label={title ?? label}
      onPointerDown={(event) => {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic pointer events have no capture target; the hold still works.
        }
        start();
      }}
      onPointerUp={clear}
      onPointerCancel={clear}
      onPointerLeave={clear}
      onLostPointerCapture={clear}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
          event.preventDefault();
          start();
        }
      }}
      onKeyUp={(event) => {
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault();
          clear();
        }
      }}
      onBlur={clear}
    >
      <i className="holdfill" aria-hidden="true" />
      <span className="holdlabel">{label}</span>
    </button>
  );
}

/** The line to call out first: the one whose deadline is earliest. */
export function pickPriority(crises: ClientActiveCrisis[]): ClientActiveCrisis | null {
  if (crises.length === 0) return null;
  return crises.reduce((first, item) => (item.deadlineAt < first.deadlineAt ? item : first));
}

export { remainSec };
