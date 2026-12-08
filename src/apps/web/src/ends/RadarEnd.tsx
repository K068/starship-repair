import type { ClientActiveCrisis, ClientRoomView } from '@starship/shared';
import { EmgButton, RoleLine, VentHud } from '../ui.tsx';
import { COLOR_LABEL, ICON_LABEL, iconSvg, remainSec } from '../meta.ts';

interface Props {
  view: ClientRoomView;
  onDenoise: () => void;
  onStabilize: () => void;
  onSyncPress: () => void;
  onSyncRelease: () => void;
}

/**
 * A · 监控雷达员.
 *
 * Reads the fault board aloud and owns two skills: clearing radar noise and
 * buying time with emergency stabilisation. No panel controls here.
 */
export function RadarEnd({ view, onDenoise, onStabilize, onSyncPress, onSyncRelease }: Props) {
  const inGame = view.phase === 'PLAYING' || view.phase === 'SYNC_RELEASE';
  const crisis = pickPriority(view.activeCrises);
  const left = crisis ? remainSec(crisis.deadlineAt, view.serverNow) : 0;
  const noisy = view.radarNoiseLevel > 0;
  const calibrating = crisis?.kind === 'calibration';
  const holding = view.syncWindow?.holdingPlayerIds.includes(view.selfClientId) ?? false;

  return (
    <>
      <VentHud
        show={view.phase === 'SYNC_RELEASE' && !!view.syncWindow}
        dots={[
          { k: 'A', on: isRoleHolding(view, 'radar') },
          { k: 'B', on: isRoleHolding(view, 'operator') },
          { k: 'C', on: isRoleHolding(view, 'manual') },
        ]}
        self="A"
        message={
          view.syncWindow?.isFinalWarp
            ? '终极曲速点火 · 三人一起按住'
            : '紧急同步泄压 · 三人一起按住'
        }
        progress={view.syncWindow?.progress ?? 0}
      />

      <RoleLine role="radar" note="只负责把警报喊给队友" />

      {/* The fault board. Snow hides it until the radar officer clears the noise. */}
      <div className={`sign${noisy ? ' noisy' : ''}`}>
        <div className="cap">故障警报</div>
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
                    __html: iconSvg(crisis.visualCue.icon, crisis.visualCue.waveColor, 96),
                  }}
                />
              )}
            </div>
            {crisis.kind !== 'calibration' ? (
              <div className="tiny">
                {COLOR_LABEL[crisis.visualCue.waveColor]}波 · {ICON_LABEL[crisis.visualCue.icon]}
              </div>
            ) : null}
            <div className={`cd${left < 4 ? ' low' : ''}`}>{left.toFixed(1)}</div>
            <div className="bar">
              <i
                className={left < 4 ? 'low' : ''}
                style={{ width: `${Math.max(0, Math.min(100, (left / 18) * 100))}%` }}
              />
            </div>
          </>
        ) : (
          <div className="title small">{inGame ? '警报清空' : '待机'}</div>
        )}
      </div>

      {/* A second fault can run at the same time in acts 3 and 4. */}
      {view.activeCrises.length > 1 ? (
        <div className="plate">
          <div className="strong small">同时还有</div>
          {view.activeCrises
            .filter((item) => item.crisisId !== crisis?.crisisId)
            .map((item) => (
              <div key={item.crisisId} className="row between" style={{ marginTop: 6 }}>
                <span className="tag hl">{item.callSign}</span>
                {item.kind === 'calibration' ? (
                  <span className="small">曲速压力盲调</span>
                ) : (
                  <>
                    <span dangerouslySetInnerHTML={{ __html: iconSvg(item.visualCue.icon, item.visualCue.waveColor, 28) }} />
                    <span className="tiny">
                      {COLOR_LABEL[item.visualCue.waveColor]}波 · {ICON_LABEL[item.visualCue.icon]}
                    </span>
                  </>
                )}
                <span className={`tag${remainSec(item.deadlineAt, view.serverNow) < 4 ? ' red' : ''}`}>
                  {remainSec(item.deadlineAt, view.serverNow).toFixed(1)}s
                </span>
              </div>
            ))}
        </div>
      ) : null}

      <div className="tiny muted center">
        {noisy
          ? '雷达被雪花干扰，先点「去噪」才能看清警报'
          : calibrating
            ? '指挥 B 左右调压，把压力表稳定在目标区间'
            : '把代号、颜色和图标大声报给队友，你碰不到任何开关'}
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

      {/* All three hold together during a sync window. */}
      <EmgButton
        on={view.phase === 'SYNC_RELEASE' && !!view.syncWindow}
        down={holding}
        label={view.syncWindow?.isFinalWarp ? '按住点火' : '按住泄压'}
        onPress={onSyncPress}
        onRelease={onSyncRelease}
      />
    </>
  );
}

/** The line to call out first: the one whose deadline is earliest. */
export function pickPriority(crises: ClientActiveCrisis[]): ClientActiveCrisis | null {
  if (crises.length === 0) return null;
  return crises.reduce((first, item) => (item.deadlineAt < first.deadlineAt ? item : first));
}

function isRoleHolding(view: ClientRoomView, role: 'radar' | 'operator' | 'manual'): boolean {
  const player = view.players.find((p) => p.role === role);
  return player ? view.syncWindow?.holdingPlayerIds.includes(player.clientId) ?? false : false;
}

export { remainSec };
