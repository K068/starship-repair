import { CrewHighlights } from '../CrewHighlights.tsx';
import { FlightReport } from '../Route.tsx';
import { useState } from 'react';
import type { ClientRoomView, PlayerRole } from '@starship/shared';
import { ROLE_META } from '../meta.ts';

interface Props {
  view: ClientRoomView;
  isHost: boolean;
  onRematch: (quick: boolean) => void;
  onLeave: () => void;
}

const RATING_TEXT: Record<string, string> = {
  S: '完美抢修',
  A: '干净利落',
  B: '有惊无险',
  C: '勉强撑住',
  F: '飞船报废',
};

/** What each role is credited for on the result card. */
function highlights(view: ClientRoomView, role: PlayerRole): string[] {
  const player = view.players.find((p) => p.role === role);
  const stats = player?.stats;
  if (!player || !stats) return [];

  const items: string[] = [];
  const add = (value: number, text: string) => {
    if (value > 0) items.push(`${text} ${value}`);
  };
  switch (role) {
    case 'radar':
      add(stats.radarReports, '通报故障');
      add(stats.radarCorrections, '校正手册');
      add(stats.radarDenoise, '去噪');
      add(stats.radarStabilize, '稳压');
      add(stats.crisisTimeouts, '故障超时');
      break;
    case 'manual':
      add(stats.manualLookups, '查手册');
      add(stats.manualCranks, '手摇发电');
      add(stats.crisisTimeouts, '故障超时');
      break;
    case 'operator':
      add(stats.correctOps, '正确操作');
      add(stats.wrongOps, '误操作');
      add(stats.blackoutsCaused, '引发黑屏');
      break;
  }
  add(stats.emergenciesDone, '应急完成');
  add(stats.emergenciesFailed, '应急失手');
  add(stats.crewEmergenciesDone, '点火参与');
  return items;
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
              {result.victory ? '🎉 曲速点火成功' : `💥 ${result.reason}`}
            </div>
            <div className="small muted" style={{ marginTop: 4, lineHeight: 1.5 }}>
              {result.victory ? result.reason : RATING_TEXT[result.rating]}
            </div>
            <div className="row wrap tiny mono" style={{ marginTop: 6, gap: 5 }}>
              <span className="tag">耗时 {result.elapsedSec} 秒</span>
              <span className="tag">船体 {result.finalHealth}%</span>
              <span className="tag">本局 {view.players.length} 人</span>
            </div>
          </div>
        </div>
      </div>

      <CrewHighlights view={view} />
      <FlightReport view={view} />

      {/* Per-role contribution */}
      <div className="plate">
        <div className="row between" style={{ marginBottom: 8 }}>
          <span className="strong small">🧑‍🚀 本局贡献</span>
        </div>
        <div className="col">
          {view.players.map((player) => {
            const items = highlights(view, player.role);
            return (
              <div key={player.clientId} className="contrib" data-role={player.role}>
                <div className="who">
                  <span className="tag role" data-role={player.role}>
                    {ROLE_META[player.role].short}
                  </span>
                  <span>{player.name}</span>
                  {player.isBot && <span className="tag">AI</span>}
                </div>
                <div className="row wrap tiny mono" style={{ gap: 4, marginTop: 4 }}>
                  {items.length > 0 ? (
                    items.map((item) => (
                      <span key={item} className="tag">
                        {item}
                      </span>
                    ))
                  ) : (
                    <span className="muted">本局没有记录</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* AI battle report */}
      <div className="plate">
        <div className="row between" style={{ marginBottom: 8 }}>
          <span className="strong small">🤖 AI 船长战报</span>
          {result.report && <span className="tag">{result.report.generatedBy === 'llm' ? 'AI 生成' : '备用评语'}</span>}
        </div>

        {result.reportStatus === 'pending' || !result.report ? (
          <div className="screen center muted small" style={{ padding: '20px 10px' }}>
            AI 船长正在翻监控录像，超时自动改用备用评语…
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

      {/* Action log */}
      <div className="plate">
        <button type="button" className="btn sm ghost block" onClick={() => setShowLogs((v) => !v)}>
          {showLogs ? '收起行动记录' : `查看行动记录（${view.actionLogs.length} 条）`}
        </button>
        {showLogs && (
          <div
            className="screen tiny mono"
            style={{ marginTop: 8, maxHeight: 180, overflowY: 'auto', lineHeight: 1.7 }}
          >
            {view.actionLogs.map((log) => (
              <div key={log.id}>
                <span className="muted">[{log.elapsedSec}s]</span> {log.actorName ? `${log.actorName}：` : ''}
                {log.detail}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="plate">
        <div className="row wrap" style={{ gap: 8 }}>
          {isHost && view.players.length === 3 && view.players.every(p => p.isBot || p.isConnected) && (
            <button type="button" className="btn green block" onClick={() => onRematch(true)}>
              换岗快速开局 · 全员直接出发
            </button>
          )}
          {isHost && (
            <button type="button" className="btn grow" onClick={() => onRematch(false)}>
              🔄 换角色再来一局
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
