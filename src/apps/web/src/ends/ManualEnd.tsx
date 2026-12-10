import { useState } from 'react';
import {
  type ClientManualRule,
  type ClientRoomView,
  type ControlColor,
  type ManualCategory,
} from '@starship/shared';
import { EmergencyPanel, RoleLine } from '../ui.tsx';
import {
  ACTION_HINT,
  COLOR_LABEL,
  CUE_COLOR_LABEL,
  CUE_ICON_LABEL,
  cueIconSvg,
  iconSvg,
  remainSec,
} from '../meta.ts';
import { playLocal } from '../audio.ts';

interface Props {
  view: ClientRoomView;
  onCrank: () => void;
  onEmergencyHoldStart: () => void;
  onEmergencyHoldEnd: () => void;
  onEmergencyTap: () => void;
  onEmergencyCodeInput: (color: ControlColor) => void;
  onEmergencyAnnounce: () => void;
}

const CATEGORY_META: Record<ManualCategory, { label: string; mark: string }> = {
  engine: { label: '引擎舱', mark: '⚙️' },
  life_support: { label: '维生舱', mark: '🫧' },
  circuit: { label: '电路舱', mark: '⚡' },
};

const CATEGORIES: ManualCategory[] = ['engine', 'life_support', 'circuit'];

/**
 * C · 残缺手册员.
 *
 * The handbook is a plain codebook: every line starts with the radar's cipher
 * cue and continues with the console control + action B must use. Nothing is
 * highlighted or tracked — if the book marked the live line, A would be
 * unnecessary. A names the cue; C finds the line and reads it to B.
 */
export function ManualEnd({
  view,
  onCrank,
  onEmergencyHoldStart,
  onEmergencyHoldEnd,
  onEmergencyTap,
  onEmergencyCodeInput,
  onEmergencyAnnounce,
}: Props) {
  const blackoutLeft = Math.max(
    0,
    Math.ceil(remainSec(view.manualBlackoutUntil ?? 0, view.serverNow)),
  );
  const blackedOut = view.isManualBlackout;
  const inGame = view.phase === 'PLAYING';
  const [page, setPage] = useState<ManualCategory>('engine');

  const rules = view.manualRules.filter((rule) => rule.category === page);

  return (
    <>
      <RoleLine role="manual" note="A 的线索，只有你能翻译成 B 的控件" />

      <EmergencyPanel
        view={view}
        onHoldStart={onEmergencyHoldStart}
        onHoldEnd={onEmergencyHoldEnd}
        onTap={onEmergencyTap}
        onCodeInput={onEmergencyCodeInput}
        onAnnounce={onEmergencyAnnounce}
      />

      {/* Page tabs, one per compartment */}
      <div className="row" style={{ gap: 6 }}>
        {CATEGORIES.map((category) => (
          <button
            key={category}
            type="button"
            className={`btn sm grow${page === category ? '' : ' ghost'}`}
            onClick={() => {
              if (page !== category) {
                setPage(category);
                playLocal('flip');
              }
            }}
          >
            {CATEGORY_META[category].mark} {CATEGORY_META[category].label}
          </button>
        ))}
      </div>

      <div className="plate grow bookwrap">
        <div className="book">
          <div className="manual-list">
            {rules.map((rule) => (
              <RuleLine key={rule.ruleId} rule={rule} />
            ))}
          </div>
          <div className="note">✎ A 报线索，你报控件，B 动手</div>
          <div className="pg">
            {CATEGORY_META[page].label} · {rules.length} 条
          </div>
        </div>

        {blackedOut && (
          <div className="blackout">
            <div className="scan" />
            <div className="bolt">⚡</div>
            <div className="t1">断 电</div>
            <div className="t2">
              共享电力过低，手册黑屏
              <br />
              还要等 <b>{blackoutLeft}</b> 秒，或狂点下面的手摇发电
            </div>
          </div>
        )}
      </div>

      <div className="tiny muted center">
        手册是唯一密码本；现场出了什么故障，只有 A 知道
      </div>

      {/* Cranking restores the handbook early; only exists while the book is dark */}
      {blackedOut && (
        <button type="button" className="btn block" disabled={!inGame} onClick={onCrank}>
          ⚡ 狂点手摇发电
        </button>
      )}
    </>
  );
}

/** One plain handbook entry. No active markers, no progress, no call signs. */
function RuleLine({ rule }: { rule: ClientManualRule }) {
  return (
    <div className="manual-rule">
      <div className="mhead">
        <span
          className="mico"
          dangerouslySetInnerHTML={{
            __html: cueIconSvg(rule.visualCue.icon, rule.visualCue.waveColor, 30),
          }}
        />
        <span className="mwave">
          {CUE_COLOR_LABEL[rule.visualCue.waveColor]}
          {CUE_ICON_LABEL[rule.visualCue.icon]}
        </span>
      </div>

      {rule.condition ? (
        <div className="tiny mcond">
          若「{rule.condition.description}」走下面第一组，否则走第二组
        </div>
      ) : null}

      <div className="tiny muted" style={{ marginTop: 4 }}>
        {rule.condition ? '条件成立时：' : '操作步骤：'}
      </div>
      <StepList steps={rule.steps} />

      {rule.condition ? (
        <>
          <div className="tiny muted" style={{ marginTop: 4 }}>
            条件不成立时：
          </div>
          <StepList steps={rule.condition.altSteps} />
        </>
      ) : null}
    </div>
  );
}

function StepList({ steps }: { steps: ClientManualRule['steps'] }) {
  return (
    <ol className="msteps">
      {steps.map((step, index) => (
        <li key={index}>
          <span
            className="msym"
            dangerouslySetInnerHTML={{ __html: iconSvg(step.icon, step.color, 22) }}
          />
          <span className="tiny muted">{COLOR_LABEL[step.color]}</span>
          <span>[{ACTION_HINT[step.actionType]}]</span>
        </li>
      ))}
    </ol>
  );
}
