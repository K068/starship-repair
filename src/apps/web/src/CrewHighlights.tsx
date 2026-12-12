import { DIFFICULTIES, type ClientRoomView } from '@starship/shared';

export function CrewHighlights({ view }: { view: ClientRoomView }) {
  let successes = 0,
    attempts = 0,
    streak = 0,
    best = 0,
    time = 0;
  const saves: number[] = [];
  for (const e of view.actionLogs) {
    const solved = e.type === 'CRISIS_RESOLVED' || e.type === 'CALIBRATION_SOLVED';
    if (solved || e.type === 'EMERGENCY_SUCCESS') {
      successes++;
      attempts++;
    }
    if (e.type === 'CRISIS_TIMEOUT' || e.type === 'EMERGENCY_FAIL') {
      attempts++;
      streak = 0;
    }
    if (e.type === 'OP_WRONG') streak = 0;
    if (solved) {
      if ((e.shipHealth ?? 100) <= 30) saves.push(e.elapsedSec);
      if (++streak > best) {
        best = streak;
        time = e.elapsedSec;
      }
    }
  }
  return (
    <div className="plate col" style={{ gap: 8 }}>
      <div className="row between">
        <strong>航行高光</strong>
        <span className="tag hl">
          {DIFFICULTIES[view.difficulty].label} · 房间 {view.winStreak} 连胜
        </span>
      </div>
      <div className="screen">
        <strong>团队默契度 {attempts ? Math.round((successes / attempts) * 100) + '%' : '—'}</strong>
        <div className="tiny muted">
          故障与应急成功 {successes} / {attempts} 次，输错密钥计一次失败
        </div>
      </div>
      {best > 0 && (
        <div className="small">
          第 {time} 秒 · {best === 1 ? '完成首次抢修' : `连续修复 ${best} 处故障，期间零误操作`}
        </div>
      )}
      {saves.length > 0 && (
        <div className="small">极限救场王 · 第 {saves[0]} 秒，船体不高于 30% 时完成抢修</div>
      )}
      {view.players.map((p) => {
        const s = p.stats;
        const award =
          p.role === 'radar'
            ? s.radarCorrections
              ? `火眼金睛 · 纠正 ${s.radarCorrections} 次`
              : s.radarReports >= 3
                ? `金牌播报员 · 通报 ${s.radarReports} 次`
                : null
            : p.role === 'manual'
              ? s.manualCranks >= 3
                ? `人力发电机 · 摇电 ${s.manualCranks} 次`
                : s.manualLookups >= 3
                  ? `人形百科全书 · 全队按手册操作 ${s.manualLookups} 次`
                  : null
              : s.correctOps >= 3 && !s.wrongOps
                ? `黄金右手 · ${s.correctOps} 次正确，零失误`
                : s.wrongOps >= 3
                  ? `操作台破坏王 · 误操作 ${s.wrongOps} 次`
                  : null;
        return (
          award && (
            <div className="small" key={p.clientId}>
              {p.name} · {award}
            </div>
          )
        );
      })}
    </div>
  );
}
