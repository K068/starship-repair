import { useState } from 'react';
import type { ClientRoomView } from '@starship/shared';
import { ROLE_META } from '../meta.ts';

interface Props {
  view: ClientRoomView;
  isHost: boolean;
  onRematch: () => void;
  onLeave: () => void;
}

export function Result({ view, isHost, onRematch, onLeave }: Props) {
  const [showLogs, setShowLogs] = useState(false);
  const result = view.result;
  if (!result) return null;

  return (
    <>
      <div className="plate">
        <div className="row" style={{ gap: 12 }}>
          <div className={`badge ${result.victory ? 'win' : 'lose'}`}>{result.rating}</div>
          <div className="grow">
            <div className="strong" style={{ fontSize: 19 }}>
              {result.victory ? '🎉 三波危机全部解除' : '💥 飞船原地爆炸'}
            </div>
            <div className="small muted" style={{ marginTop: 4, lineHeight: 1.5 }}>
              {result.reason === 'clear'
                ? `撑过 ${result.wavesCleared} 波危机`
                : '90 秒到点，没修完'}
            </div>
            <div className="row wrap tiny mono" style={{ marginTop: 6, gap: 5 }}>
              <span className="tag">耗时 {result.elapsedSec}s</span>
              <span className="tag">失误 {result.mistakes}</span>
              <span className="tag">误触 {result.misTouch}</span>
              <span className="tag">泄压 {result.vents}</span>
              <span className="tag">断电 {result.blackouts}</span>
              <span className="tag">捣乱 {result.imps}</span>
            </div>
          </div>
        </div>
      </div>

      {/* AI 战报 */}
      <div className="plate">
        <div className="row between" style={{ marginBottom: 8 }}>
          <span className="strong small">🤖 AI 毒舌战报</span>
          {result.report && <span className="tag">{result.report.generatedBy}</span>}
        </div>

        {result.reportStatus === 'pending' || !result.report ? (
          <div className="screen center muted small" style={{ padding: '20px 10px' }}>
            AI 船长正在翻监控录像写吐槽（4 秒超时自动兜底）…
          </div>
        ) : (
          <div className="col">
            <div className="screen">
              <div className="strong" style={{ fontSize: 16, lineHeight: 1.4 }}>
                “{result.report.headline}”
              </div>
              <div className="tiny muted" style={{ marginTop: 5 }}>
                {result.report.shipFate}
              </div>
            </div>
            {result.report.awards.map((award) => (
              <div key={`${award.role}_${award.playerName}`} className="award">
                <div className="who">
                  <span className="tag role" data-role={award.role}>
                    {ROLE_META[award.role].short}
                  </span>
                  <span>{award.playerName}</span>
                </div>
                <div className="title">{award.title}</div>
                <div className="roast">{award.roast}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 操作日志 */}
      <div className="plate">
        <button type="button" className="btn sm ghost block" onClick={() => setShowLogs((v) => !v)}>
          {showLogs ? '收起操作日志' : `查看操作日志（${view.actionLogs.length} 条）`}
        </button>
        {showLogs && (
          <div
            className="screen tiny mono"
            style={{ marginTop: 8, maxHeight: 180, overflowY: 'auto', lineHeight: 1.7 }}
          >
            {view.actionLogs.map((log) => (
              <div key={log.id}>
                <span className="muted">[{log.elapsedSec}s]</span>{' '}
                {log.actorName ? `${log.actorName}：` : ''}
                {log.detail}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="plate">
        <div className="row wrap" style={{ gap: 8 }}>
          {isHost && (
            <button type="button" className="btn grow" onClick={onRematch}>
              🔄 再来一局（轮岗）
            </button>
          )}
          <button type="button" className="btn ghost" onClick={onLeave}>
            返回大厅
          </button>
        </div>
      </div>
    </>
  );
}
