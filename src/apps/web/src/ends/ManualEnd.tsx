import { MANUAL_PAGES, RULES, type ClientRoomView, type SymKey } from '@starship/shared';
import { EmgButton, RoleLine, VentHud } from '../ui.tsx';
import { DOODLE_SVG, SYM_SVG } from '../meta.ts';
import { playLocal } from '../audio.ts';
import { useEffect, useRef } from 'react';

interface Props {
  view: ClientRoomView;
  onVentPress: () => void;
  onVentRelease: () => void;
}

/**
 * C · 残缺手册员。
 *
 * 布局照 demo 原版：一本双页纸质手册（书脊 + 楷体 + 荧光笔），三页固定内容。
 * 服务端按当前符号下发 page 和 sym，C 端只管翻页和高亮当前那条。
 * B 按耗电开关会让整屏断电 —— 断电期间什么都看不见。
 */
export function ManualEnd({ view, onVentPress, onVentRelease }: Props) {
  const blackoutLeft = Math.max(0, Math.ceil((view.blackoutUntil - view.serverNow) / 1000));
  const blackedOut = view.blackoutUntil > 0 && view.serverNow < view.blackoutUntil;
  const ventStep = view.ventArmed;
  const page = MANUAL_PAGES[view.page] ?? MANUAL_PAGES[0];
  const current = view.phase === 'PLAYING' ? view.sym : null;

  // 服务端翻页时响一声翻纸
  const lastPage = useRef(view.page);
  useEffect(() => {
    if (view.page !== lastPage.current) {
      lastPage.current = view.page;
      playLocal('flip');
    }
  }, [view.page]);

  return (
    <>
      <VentHud
        show={ventStep}
        dots={[
          { k: 'A', on: view.emg.radar },
          { k: 'B', on: view.emg.operator },
          { k: 'C', on: view.emg.manual },
        ]}
        self="C"
        message={
          view.vent.status === 'desync'
            ? `三端误差 <b>${((view.vent.diffMs ?? 0) / 1000).toFixed(2)}s</b> 超限 · 松手重按`
            : `还差 <b>${3 - view.vent.holdingCount}</b> 端 · 一起按住别松`
        }
        progress={view.vent.progress}
        desync={view.vent.status === 'desync'}
      />

      <RoleLine role="manual" note="规则只在你手上" />

      {/* 手册本体：整块相对定位，断电遮罩盖在它上面 */}
      <div className="plate grow bookwrap">
        <div className="book">
          <div className={`spread n${page.syms.length}`}>
            {page.syms.map((sym) => (
              <RuleCard key={sym} sym={sym} active={sym === current} />
            ))}
          </div>
          <div className="note">{page.note}</div>
          <div className="pg">
            第 {view.page + 1} / {MANUAL_PAGES.length} 页
          </div>
        </div>

        {blackedOut && (
          <div className="blackout">
            <div className="scan" />
            <div className="bolt">⚡</div>
            <div className="t1">断 电</div>
            <div className="t2">
              <b>{view.blackoutBy === 'operator' ? 'B' : '有人'}</b> 乱按了耗电开关
              <br />
              手册黑屏 · 等 <b>{blackoutLeft}</b> 秒重启
            </div>
          </div>
        )}
      </div>

      <div className="tiny muted center">
        把手册上的指令念给 B 听，你不知道现场出了什么故障
      </div>

      <EmgButton
        on={ventStep && !blackedOut}
        down={view.emg.manual}
        onPress={onVentPress}
        onRelease={onVentRelease}
      />
    </>
  );
}

function RuleCard({ sym, active }: { sym: SymKey; active: boolean }) {
  const doodle = MANUAL_PAGES[0].doodles[sym]
    ?? MANUAL_PAGES[1].doodles[sym]
    ?? MANUAL_PAGES[2].doodles[sym]
    ?? 'valve';
  return (
    <div className={`rule${active ? ' active' : ''}`}>
      <div className="ico" dangerouslySetInnerHTML={{ __html: DOODLE_SVG[doodle] }} />
      <div className="sym" dangerouslySetInnerHTML={{ __html: SYM_SVG[sym] }} />
      <div className="txt">
        <span className="hl" />
        {RULES[sym].text}
      </div>
    </div>
  );
}
