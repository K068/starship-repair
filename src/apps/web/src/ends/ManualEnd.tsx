import { memo, useRef, useState } from 'react';
import {
  type ClientManualRule,
  type ClientRoomView,
  type ControlColor,
  type ManualCategory,
} from '@starship/shared';
import { EmergencyPanel } from '../ui.tsx';
import {
  ACTION_HINT,
  COLOR_HEX,
  COLOR_LABEL,
  CONTROL_TYPE_LABEL,
  CUE_COLOR_LABEL,
  CUE_ICON_LABEL,
  cueIconSvg,
  remainSec,
} from '../meta.ts';
import { playLocal } from '../audio.ts';

interface Props {
  transmit?: (ruleId: string) => void;
  view: ClientRoomView;
  onCrank: () => void;
  onEmergencyHoldStart: () => void;
  onEmergencyHoldEnd: () => void;
  onEmergencyTap: () => void;
  onEmergencyCodeInput: (color: ControlColor) => void;
  onEmergencyAnnounce: () => void;
}

const CATEGORY_META: Record<ManualCategory, { label: string }> = {
  engine: { label: '引擎舱' },
  life_support: { label: '维生舱' },
  circuit: { label: '电路舱' },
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
  view, transmit,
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
  const book = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<ManualCategory>('engine');

  const rules = view.manualRules.filter((rule) => rule.category === page);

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

      {/* Page tabs, one per compartment */}
      <div className="row" style={{ gap: 6 }}>
        {CATEGORIES.map((category) => (
          <button
            key={category}
            aria-pressed={page === category}
            type="button"
            className={`btn sm grow${page === category ? '' : ' ghost'}`}
            onClick={() => {
              if (page !== category) {
                book.current?.scrollTo(0, 0);
                setPage(category);
                playLocal('flip');
              }
            }}
          >
            {CATEGORY_META[category].label}
          </button>
        ))}
      </div>

      <div className="plate grow bookwrap">
        <div className="book" ref={book} inert={blackedOut}>
          <div className="manual-list">
            {rules.map((rule) => (
              <RuleLine key={rule.ruleId} rule={rule} transmit={transmit} />
            ))}
          </div>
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
              电力过低，手册黑屏
              <br />
              还需 <b>{blackoutLeft}</b> 秒，或狂点下方手摇发电
            </div>
          </div>
        )}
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
const RuleLine = memo(function RuleLine({ rule, transmit }: { rule: ClientManualRule; transmit?: Props['transmit'] }) {
  return (
    <div className="manual-rule">
      <div className="mhead">
        <i
          className="mcue"
          aria-hidden="true"
          dangerouslySetInnerHTML={{
            __html: cueIconSvg(rule.visualCue.icon, rule.visualCue.waveColor, 20),
          }}
        />
        <span className="mwave">
          {CUE_COLOR_LABEL[rule.visualCue.waveColor]}
          {CUE_ICON_LABEL[rule.visualCue.icon]}
        </span>
        {transmit && <button className="btn sm" onClick={() => transmit(rule.ruleId)}>发送指令</button>}
      </div>

      {rule.condition ? (
        <div className="tiny mcond">若「{rule.condition.description}」</div>
      ) : null}

      <div className="tiny muted" style={{ marginTop: 4 }}>
        {rule.condition ? '成立时：' : '步骤：'}
      </div>
      <StepList steps={rule.steps} />

      {rule.condition ? (
        <>
          <div className="tiny muted" style={{ marginTop: 4 }}>
            不成立时：
          </div>
          <StepList steps={rule.condition.altSteps} />
        </>
      ) : null}
    </div>
  );
});

function StepList({ steps }: { steps: ClientManualRule['steps'] }) {
  return (
    <ol className="msteps">
      {steps.map((step, index) => (
        <li key={index}>
          <i
            className="mchip"
            style={{ background: COLOR_HEX[step.color] }}
            aria-hidden="true"
          />
          <span>
            {COLOR_LABEL[step.color]}
            {CONTROL_TYPE_LABEL[step.controlType]}
          </span>
          <span>[{ACTION_HINT[step.actionType]}]</span>
        </li>
      ))}
    </ol>
  );
}
