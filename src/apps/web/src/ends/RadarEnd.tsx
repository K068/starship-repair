import type { ClientActiveCrisis, ClientRoomView, ControlColor } from '@starship/shared';
import { EmergencyPanel, RoleLine } from '../ui.tsx';
import { CUE_COLOR_LABEL, CUE_ICON_LABEL, cueIconSvg, remainSec } from '../meta.ts';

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
  const calibrating = crisis?.kind === 'calibration';
  const others = view.activeCrises.filter((item) => item.crisisId !== crisis?.crisisId);
  const pendingReports = view.activeCrises.filter(
    (item) => item.kind === 'sequence' && !item.reported,
  ).length;

  return (
    <>
      <RoleLine role="radar" note="你通报之后，队友才知道发生了什么" />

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
          {pendingReports > 0 ? ` · ${pendingReports} 条未通报` : ''}
        </div>
        {crisis ? (
          <>
            <div className="title">
              {crisis.callSign}
              {crisis.isPriority ? ' · 先报这条' : ''}
            </div>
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
                style={{ width: `${Math.max(0, Math.min(100, (left / 18) * 100))}%` }}
              />
            </div>
            <CrisisActions
              crisis={crisis}
              inGame={inGame}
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
          <div className="strong small">同时还有</div>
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
                onReport={onReport}
                onCorrect={onCorrect}
              />
            </div>
          ))}
        </div>
      ) : null}

      <div className="tiny muted center">
        {noisy
          ? '雷达被雪花干扰，先点「去噪」才能看清警报'
          : calibrating
            ? '指挥 B 左右调压，把压力表稳定在目标区间'
            : '先点「通报」把线索的颜色和形状告诉队友，C 会翻译成 B 的控件'}
      </div>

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
  onReport,
  onCorrect,
}: {
  crisis: ClientActiveCrisis;
  inGame: boolean;
  onReport: (crisisId: string) => void;
  onCorrect: (crisisId: string) => void;
}) {
  if (crisis.kind !== 'sequence') return null;
  const tampered = crisis.tampered === true;
  return (
    <div className="col" style={{ gap: 5, marginTop: 7 }}>
      <div className="row wrap" style={{ gap: 5 }}>
        {crisis.reported ? (
          <span className="tag green">📡 已通报</span>
        ) : (
          <button
            type="button"
            className="btn sm red grow"
            disabled={!inGame}
            onClick={() => onReport(crisis.crisisId)}
          >
            📡 通报队友
          </button>
        )}
        {tampered ? (
          crisis.corrected ? (
            <span className="tag green">📢 已校正</span>
          ) : crisis.currentStepIndex === 0 ? (
            <button
              type="button"
              className="btn sm grow"
              disabled={!inGame}
              onClick={() => onCorrect(crisis.crisisId)}
            >
              📢 广播校正手册
            </button>
          ) : (
            <span className="tag red">手册被篡改</span>
          )
        ) : null}
      </div>
    </div>
  );
}

/** The line to call out first: the one whose deadline is earliest. */
export function pickPriority(crises: ClientActiveCrisis[]): ClientActiveCrisis | null {
  if (crises.length === 0) return null;
  return crises.reduce((first, item) => (item.deadlineAt < first.deadlineAt ? item : first));
}

export { remainSec };
