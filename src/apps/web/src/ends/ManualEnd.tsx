import { useEffect, useRef, useState } from 'react';
import {
  MAX_OVERCLOCK_LEVEL,
  type ClientManualRule,
  type ClientRoomView,
  type ManualCategory,
} from '@starship/shared';
import { EmgButton, RoleLine, VentHud } from '../ui.tsx';
import { ACTION_HINT, COLOR_LABEL, ICON_LABEL, iconSvg, remainSec } from '../meta.ts';
import { playLocal } from '../audio.ts';

interface Props {
  view: ClientRoomView;
  onCrank: () => void;
  onSyncPress: () => void;
  onSyncRelease: () => void;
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
 * The handbook keeps the paper look and holds this match's shuffled rules.
 * A knows the fault's colour and icon; C finds that line here and reads the
 * steps to B. Active faults rise to the top of their page with a call sign.
 */
export function ManualEnd({ view, onCrank, onSyncPress, onSyncRelease }: Props) {
  const blackoutLeft = Math.max(
    0,
    Math.ceil(remainSec(view.manualBlackoutUntil ?? 0, view.serverNow)),
  );
  const blackedOut = view.isManualBlackout;
  const inGame = view.phase === 'PLAYING' || view.phase === 'SYNC_RELEASE';
  const [page, setPage] = useState<ManualCategory>('engine');

  // Jump to the page that holds the newest fault, so C does not hunt for it.
  const lastFault = useRef<string | null>(null);
  useEffect(() => {
    const newest = view.manualRules.find((rule) => rule.activeFaults.length > 0);
    if (newest && newest.ruleId !== lastFault.current) {
      lastFault.current = newest.ruleId;
      if (newest.category !== page) {
        setPage(newest.category);
        playLocal('flip');
      }
    }
    if (!newest) lastFault.current = null;
  }, [view.manualRules, page]);

  const rules = view.manualRules.filter((rule) => rule.category === page);
  const sorted = [...rules].sort((a, b) => rank(b) - rank(a));
  const overclock = Math.min(MAX_OVERCLOCK_LEVEL, view.overclockLevel);

  return (
    <>
      <VentHud
        show={view.phase === 'SYNC_RELEASE' && !!view.syncWindow}
        dots={[
          { k: 'A', on: isRoleHolding(view, 'radar') },
          { k: 'B', on: isRoleHolding(view, 'operator') },
          { k: 'C', on: isRoleHolding(view, 'manual') },
        ]}
        self="C"
        message={
          view.syncWindow?.isFinalWarp
            ? '终极曲速点火 · 三人一起按住'
            : '紧急同步泄压 · 三人一起按住'
        }
        progress={view.syncWindow?.progress ?? 0}
      />

      <RoleLine role="manual" note="规则只在你手上" />

      {/* Page tabs, one per compartment */}
      <div className="row" style={{ gap: 6 }}>
        {CATEGORIES.map((category) => {
          const count = view.manualRules.filter(
            (rule) => rule.category === category && rule.activeFaults.length > 0,
          ).length;
          return (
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
              {count > 0 ? ` · ${count} 处故障` : ''}
            </button>
          );
        })}
      </div>

      <div className="plate grow bookwrap">
        <div className="book">
          <div className="manual-list">
            {sorted.map((rule) => (
              <RuleLine key={rule.ruleId} rule={rule} serverNow={view.serverNow} />
            ))}
          </div>
          <div className="note">
            {blackedOut
              ? ''
              : overclock > 0
                ? `✎ 超频 Lv.${overclock}：同步长按所需时间更短`
                : '✎ 先问 A 故障的颜色和图标，再照着念给 B'}
          </div>
          <div className="pg">
            {CATEGORY_META[page].label} · {sorted.length} 条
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
        把手册上的指令念给 B 听，你不知道现场出了什么故障
      </div>

      {/* Cranking restores the handbook early */}
      <button
        type="button"
        className={`btn block${blackedOut ? '' : ' ghost'}`}
        disabled={!inGame || !blackedOut}
        onClick={onCrank}
      >
        {blackedOut ? '⚡ 狂点手摇发电' : '手摇发电 · 停电时可用'}
      </button>

      <EmgButton
        on={view.phase === 'SYNC_RELEASE' && !!view.syncWindow}
        down={isRoleHolding(view, 'manual')}
        label={view.syncWindow?.isFinalWarp ? '按住点火' : '按住泄压'}
        onPress={onSyncPress}
        onRelease={onSyncRelease}
      />
    </>
  );
}

/** True while the active fault on this rule runs the first (primary) step list. */
function onPrimaryBranch(rule: ClientManualRule): boolean {
  if (!rule.condition) return true;
  return (rule.activeBranch?.branch ?? 'primary') === 'primary';
}

/** Active faults first, then by rule number. */
function rank(rule: ClientManualRule): number {
  if (rule.activeFaults.length === 0) return 0;
  return 1000 - Math.min(...rule.activeFaults.map((fault) => fault.deadlineAt));
}

function RuleLine({ rule, serverNow }: { rule: ClientManualRule; serverNow: number }) {
  const fault = rule.activeFaults[0];
  const left = fault ? remainSec(fault.deadlineAt, serverNow) : 0;
  const urgent = fault ? left < 4 : false;

  return (
    <div className={`manual-rule${fault ? ' active' : ''}`}>
      <div className="mhead">
        <span
            className="mico"
            dangerouslySetInnerHTML={{ __html: iconSvg(rule.visualCue.icon, rule.visualCue.waveColor, 30) }}
          />
        <span className="mwave">{COLOR_LABEL[rule.visualCue.waveColor]}波</span>
        <span className="tiny muted">{ICON_LABEL[rule.visualCue.icon]}</span>
        {fault && (
          <span className={`tag${urgent ? ' red' : ' mtag'}`}>
            {fault.callSign} · 第 {fault.currentStepIndex + 1}/{fault.totalSteps} 步
             · {left.toFixed(1)}s
          </span>
        )}
      </div>

      {rule.condition ? (
        <div className="tiny mcond">
          若「{rule.condition.description}」走下面第一组，否则走第二组
          {rule.activeBranch ? ` · 当前：${rule.activeBranch.label}` : ''}
        </div>
      ) : null}

      <div className="tiny muted" style={{ marginTop: 4 }}>
        {rule.condition ? '条件成立时：' : '操作步骤：'}
      </div>
      <StepList
        steps={rule.steps}
        doneCount={onPrimaryBranch(rule) ? (fault?.currentStepIndex ?? 0) : 0}
      />

      {rule.condition ? (
        <>
          <div className="tiny muted" style={{ marginTop: 4 }}>
            条件不成立时：
          </div>
          <StepList
            steps={rule.condition.altSteps}
            doneCount={onPrimaryBranch(rule) ? 0 : (fault?.currentStepIndex ?? 0)}
          />
        </>
      ) : null}
    </div>
  );
}

function StepList({
  steps,
  doneCount = 0,
}: {
  steps: ClientManualRule['steps'];
  doneCount?: number;
}) {
  return (
    <ol className="msteps">
      {steps.map((step, index) => (
        <li key={index} className={index < doneCount ? 'done' : ''}>
          <span className="msym" dangerouslySetInnerHTML={{ __html: iconSvg(step.icon, step.color, 22) }} />
          <span className="tiny muted">{COLOR_LABEL[step.color]}</span>
          <span>[{ACTION_HINT[step.actionType]}]</span>
        </li>
      ))}
    </ol>
  );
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

