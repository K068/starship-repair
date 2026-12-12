import { useState } from 'react';
import { CONTROL_COLORS, CONTROL_ICONS, DRILL, type ClientRoomView } from '@starship/shared';
import { ControlCard } from './ends/OperatorEnd.tsx';
import { HoldButton, REPORT_HOLD_MS } from './ends/RadarEnd.tsx';
import { cueIconSvg, ROLE_META } from './meta.ts';

export function TrainingPanel({ view, send, solo = false }: { solo?: boolean; view: Pick<ClientRoomView, 'selfRole' | 'training' | 'players'>; send: (action: string) => void }) {
  const [retry, setRetry] = useState(false);
  const t = view.training!;
  const task = DRILL[t.step];
  const mine = task?.role === view.selfRole;
  const choose = (answer: string) => {
    if (answer !== task?.action) setRetry(true);
    else send(answer);
  };
  return (
    <>
      <div className="plate col" style={{ gap: 10 }}>
        <div className="row between">
          <strong>模拟抢修</strong>
          <span className="tag hl">{ROLE_META[view.selfRole].title}</span>
        </div>
        <div className="small">保住船体，修好故障，最后三人一起点火跃迁。</div>
        <div className="screen col" style={{ gap: 8 }}>
          <strong>{t.completed ? '跃迁成功！' : (task?.title ?? '全员同步点火')}</strong>
          <div>
            {t.completed
              ? '你们完成了一次抢修和点火。正式航行时图案和口令会变，每次都要重新查手册。'
              : (task?.hint ?? (solo ? '两位模拟船员已就位，按住点火 2 秒。' : '等三人都按下后，再一起按住 2 秒。有人松手就重新计时。'))}
          </div>
          {task && (
            <span className="tiny muted">
              {mine
                ? '轮到你了'
                : '正在等' +
                  (view.players.find((p) => p.role === task.role && p.isConnected)?.name ?? 'AI') +
                  '操作，留意下一条口令。'}
            </span>
          )}
          {retry && <strong role="status">再看一眼口令，选错不会扣分。</strong>}
        </div>
        {mine && t.step === 0 && (
          <div className="sign">
            <div className="sym" dangerouslySetInnerHTML={{ __html: cueIconSvg('circle', 'orange', 80) }} />
            <HoldButton className="btn red block" label="按住 1 秒通报橙色圆形"
              holdMs={REPORT_HOLD_MS} onComplete={() => choose('report')} />
          </div>
        )}
        {mine && t.step === 3 && (
          <button className="btn" onClick={() => choose('read')}>播报密钥 · 蓝 绿 红 黄</button>
        )}
        {mine && task.role === 'manual' && (
          <>
            <button className="btn ghost" onClick={() => choose('square')}>
              紫色方形 · 蓝键点两下
            </button>
            <button className="btn ghost" onClick={() => choose('circle')}>
              橙色圆形 · 红键点一下
            </button>
          </>
        )}
        {mine && task.role === 'operator' && (
          <>
            {t.step >= 4 && <strong>第 {t.step - 3} / 4 个颜色</strong>}
            <div className="panelbox">
              <div
                className="opgrid"
                style={{
                  gridTemplateAreas: '"b1 b2" "b3 b4"',
                  gridTemplateColumns: '1fr 1fr',
                  gridTemplateRows: '92px 92px',
                }}
              >
                {CONTROL_COLORS.map((color, i) => (
                  <ControlCard
                    key={color}
                    area={'b' + (i + 1)}
                    seat="btnseat"
                    enabled
                    control={{
                      id: color,
                      color,
                      icon: CONTROL_ICONS[i],
                      position: i,
                      controlType: 'button',
                    }}
                    onOperate={choose}
                  />
                ))}
              </div>
            </div>
          </>
        )}
        {!task && !t.completed && (
          <button
            className="btn green"
            style={{ touchAction: 'none', userSelect: 'none' }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              send('down');
            }}
            onLostPointerCapture={() => send('up')}
            onKeyDown={(e) => {
              if (!e.repeat && [' ', 'Enter'].includes(e.key)) send('down');
            }}
            onKeyUp={() => send('up')}
            onBlur={() => send('up')}
          >
            按住点火 · {t.holding.length}/3
          </button>
        )}
        <button className="btn ghost" onClick={() => send('exit')}>
          {solo ? '返回大厅' : t.completed ? '完成练习，返回房间' : '全队跳过练习'}
        </button>
        <div className="tiny muted">{solo ? '练习结束后，回大厅点「点火起飞」开始完整航行' : '练习不计战绩 · 2 分钟后自动返回房间'}</div>
      </div>
    </>
  );
}
