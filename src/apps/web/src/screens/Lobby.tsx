import { solo } from '../solo.ts';
import { useState } from 'react';
import { ALL_ROLES, DIFFICULTIES, type Difficulty, type ClientRoomView, type PlayerRole } from '@starship/shared';
import { ROLE_META } from '../meta.ts';
import { RoomQR } from '../RoomQR.tsx';
import { Modal } from '../ui.tsx';
import { Rules } from './Rules.tsx';

interface Props {
  view: ClientRoomView;
  clientId: string;
  isHost: boolean;
  onSelectRole: (role: PlayerRole | 'random') => void;
  onToggleReady: () => void;
  onAddBot: () => void;
  onRemoveBot: () => void;
  onTrain: () => void;
  onDifficulty: (difficulty: Difficulty) => void;
  onStart: () => void;
}

export function Lobby({
  view,
  clientId,
  isHost,
  onSelectRole,
  onToggleReady,
  onAddBot,
  onRemoveBot,
  onTrain, onDifficulty, onStart,
}: Props) {
  const self = view.players.find((p) => p.clientId === clientId) ?? null;
  const mode = DIFFICULTIES[view.difficulty];
  const full = view.players.length >= 3;
  const missing = Math.max(0, 3 - view.players.length);
  const allReady = view.players.every((p) => p.isReady && (p.isConnected || p.isBot));
  const [showRules, setShowRules] = useState(false);
  const [showQR, setShowQR] = useState(false);

  return (
    <>
      {/* 扫码进来的人第一眼：我是谁、怎么玩 */}
      <div className="plate">
        <div className="row between">
          <div>
            {solo ? <>
              <strong>星际破船抢修队</strong>
              <div className="tiny muted">选一个岗位，另两席由电脑接手。首次推荐操作手，按船员口令抢修。</div>
            </> : <>
            <div className="tiny muted">房间号</div>
            <div className="no" style={{ fontSize: 26 }}>
              {view.roomId}
            </div>
            </>}
          </div>
          <span className="tag role">{ROLE_META[view.selfRole].title}</span>
        </div>
        <div className="row" style={{ marginTop: 8, gap: 8 }}>
          <button type="button" className="btn sm ghost grow" onClick={() => setShowRules(true)}>
            📖 玩法
          </button>
        </div>
      </div>

      <Modal open={showRules} onClose={() => setShowRules(false)}>
        <div className="row between">
          <span className="strong">玩法</span>
          <button type="button" className="btn sm ghost" onClick={() => setShowRules(false)}>
            关闭
          </button>
        </div>
        <div className="paper" style={{ maxHeight: '62vh', overflowY: 'auto' }}>
          <Rules />
        </div>
      </Modal>

      {/* 二维码：给还没进来的人扫。默认收起，别把「准备就绪」挤到屏幕外 */}
      {!solo && <>
      <div className="plate">
        <button type="button" className="btn sm ghost block" onClick={() => setShowQR((v) => !v)}>
          {showQR ? '收起二维码' : '👥 邀请队友扫码'}
        </button>
        {showQR && (
          <>
            <div className="screen" style={{ display: 'flex', justifyContent: 'center', marginTop: 8 }}>
              <RoomQR roomId={view.roomId} />
            </div>
            <div className="tiny muted" style={{ marginTop: 8, lineHeight: 1.7 }}>
              ① 队友连同一 Wi‑Fi，扫码直接进房
              <br />② 扫不了就告诉他们房间号{' '}
              <b className="mono" style={{ color: 'var(--yellow)' }}>
                {view.roomId}
              </b>
              <br />③ 不满 3 人，房主可加 AI 补位
            </div>
          </>
        )}
      </div>
      </>}

      {/* 角色切换 */}
      <div className="plate">
        <div className="row between" style={{ marginBottom: 6 }}>
          <span className="strong small">角色</span>
          <button type="button" className="btn sm ghost" onClick={() => onSelectRole('random')}>
            🎲 随机
          </button>
        </div>
        <div className="col" style={{ gap: 6 }}>
          {ALL_ROLES.map((role) => {
            const occupant = view.players.find((p) => p.clientId !== clientId && p.role === role);
            const mine = view.selfRole === role;
            const takenByHuman = Boolean(occupant && !occupant.isBot);
            return (
              <button
                key={role}
                type="button"
                data-role={role}
                disabled={mine || takenByHuman}
                onClick={() => onSelectRole(role)}
                className={`rolecard${mine ? ' mine' : ''}${takenByHuman ? ' taken' : ''}`}
              >
                <div className="row between">
                  <span className="strong small">{ROLE_META[role].title}</span>
                  <span className="tiny">
                    {mine
                      ? '当前角色'
                      : occupant
                        ? occupant.isBot
                          ? solo ? '选择岗位' : `与 ${occupant.name} 互换`
                          : `被 ${occupant.name} 占用`
                        : '空闲可选'}
                  </span>
                </div>
                <div className="tiny" style={{ marginTop: 3, opacity: 0.8 }}>
                  {ROLE_META[role].desc}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 船员列表 */}
      {!solo && <>
      <div className="plate">
        <div className="strong small" style={{ marginBottom: 6 }}>
          船员（{view.players.length}/3）
        </div>
        <div className="col" style={{ gap: 5 }}>
          {view.players.map((p) => (
            <div key={p.clientId} className="screen row between" style={{ padding: '6px 9px' }}>
              <div className="row" style={{ gap: 6 }}>
                <span className="strong small">{p.name}</span>
                {p.isHost && <span className="tag hl">房主</span>}
                {p.isBot && <span className="tag">AI</span>}
                <span className="tag role" data-role={p.role}>
                  {ROLE_META[p.role].short}
                </span>
              </div>
              <div className="row" style={{ gap: 5 }}>
                <span className={`tag${p.isConnected ? '' : ' red'}`}>
                  {p.isConnected ? '在线' : '离线'}
                </span>
                <span className={`tag${p.isReady ? ' hl' : ''}`}>{p.isReady ? '已准备' : '未准备'}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
      </>}

      <div className="plate col" style={{ gap: 8 }}>
        <div className="row between">
          <strong>航行难度</strong>
          {isHost ? <button className="btn sm ghost" onClick={onTrain}>30 秒新手练习</button> :
            <span className="tag">由房主选择</span>}
        </div>
        <div className="row" style={{ gap: 6 }}>
          {(Object.keys(DIFFICULTIES) as Difficulty[]).map(id => (
            <button key={id} className={`btn sm grow ${view.difficulty === id ? '' : 'ghost'}`}
              disabled={!isHost} aria-pressed={view.difficulty === id} onClick={() => onDifficulty(id)}>
              {DIFFICULTIES[id].label}
            </button>
          ))}
        </div>
        <div className="small">{mode.duration} 秒 · 最多 {mode.cap} 处故障 · 按错扣 {mode.damage}% 船体</div>
        <div className="tiny muted">
          {{easy: '手册可靠，抢修时间更充裕', standard: '手册偶尔被篡改，注意雷达员纠正', crazy: '手册频繁被篡改，多处故障同时抢修'}[view.difficulty]}
          {!solo && isHost && '。练习时空位由 AI 临时接手。'}
        </div>
      </div>

      {/* 操作 */}
      <div className="plate">
        <div className="row wrap" style={{ gap: 8 }}>
      {!solo && <>
          <button
            type="button"
            className={`btn ${self?.isReady ? 'ghost' : 'green'} grow`}
            onClick={onToggleReady}
          >
            {self?.isReady ? '取消准备' : '✅ 准备'}
          </button>
      </>}
          {isHost && (
            <>
      {!solo && <>
              <button type="button" className="btn sm ghost" disabled={full} onClick={onAddBot}>
                🤖 加 AI
              </button>
              <button
                type="button"
                className="btn sm ghost"
                disabled={!view.players.some((p) => p.isBot)}
                onClick={onRemoveBot}
              >
                − 移除 AI
              </button>
      </>}
              <button type="button" className="btn block" disabled={!full || (!solo && !allReady)} onClick={onStart}>
                🚀 点火起飞（{mode.duration} 秒）
                {!full ? `· 还差 ${missing} 人` : !solo && !allReady ? '· 还有人没准备' : ''}
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
