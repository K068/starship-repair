import { GAME_DURATION_SEC, type ClientRoomView } from '@starship/shared';
import { ROLE_META } from '../meta.ts';
import { RoomQR } from '../RoomQR.tsx';
import { Rules } from './Rules.tsx';
import { IN_WECHAT } from '../scan.ts';
import { useState } from 'react';

interface Props {
  view: ClientRoomView;
  connected: boolean;
  onEnterLobby: () => void;
  onJoinByCode: (code: string) => void;
}

/**
 * 门户页：进游戏第一眼看到的东西。
 * 规则 + 房间二维码。队友手机扫这个码 → 直接跳到玩家界面，不用手输房间号。
 * 主机自己点「进入登船大厅」才进操作界面。
 */
export function Portal({ view, connected, onEnterLobby, onJoinByCode }: Props) {
  const [manual, setManual] = useState(false);
  const [code, setCode] = useState('');

  return (
    <>
      {/* 招牌 */}
      <div className="plate sign">
        <div className="kicker">3 人非对称信息协同抢修派对游戏</div>
        <h1>
          错位视野
          <small>星际破船抢修队 · 曲速点火篇</small>
        </h1>
        <div className="row" style={{ justifyContent: 'center', gap: 6, marginTop: 6 }}>
          <span className="tag hl">{GAME_DURATION_SEC} 秒</span>
          <span className="tag">3 人同局</span>
          <span className="tag">3 端界面</span>
          <span className="tag">四幕剧情</span>
        </div>
      </div>

      {IN_WECHAT && (
        <div className="alert">
          微信内置浏览器会拦截 http 和局域网地址。请点右上角「⋯」→「在浏览器打开」再扫码。
        </div>
      )}

      {/* 二维码：放最前面，队友一坐下就能扫 */}
      <div className="plate">
        <div className="row between" style={{ marginBottom: 8 }}>
          <div>
            <div className="tiny muted">房间号</div>
            <div className="no" style={{ fontSize: 30 }}>
              {view.roomId}
            </div>
          </div>
          <span className="tag role" data-role={view.selfRole}>
            你是 {ROLE_META[view.selfRole].short}
          </span>
        </div>

        <div className="screen" style={{ display: 'flex', justifyContent: 'center' }}>
          <RoomQR roomId={view.roomId} size={200} />
        </div>

        <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
          <button type="button" className="btn block" disabled={!connected} onClick={onEnterLobby}>
            🧑‍✈️ 我是房主 · 进入登船大厅
          </button>
        </div>
        <div className="tiny muted center" style={{ marginTop: 6 }}>
          队友扫完码会直接进到选角界面。你进大厅后可以换角色、加 AI 补位。
        </div>
      </div>

      {/* 规则 */}
      <div className="paper">
        <div className="strong" style={{ fontSize: 15, marginBottom: 8 }}>
          📖 怎么玩
        </div>
        <Rules />
      </div>

      {/* 兜底：扫不了码的人 */}
      <div className="plate">
        <button type="button" className="btn sm ghost block" onClick={() => setManual((v) => !v)}>
          {manual ? '收起' : '📱 手机扫不了码？手动输入房间号'}
        </button>
        {manual && (
          <div className="row" style={{ marginTop: 8 }}>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              maxLength={4}
              placeholder="4 位房间号"
              className="mono grow"
              style={{
                border: 'var(--stroke) solid var(--ink)',
                borderRadius: 10,
                background: '#0d0e10',
                color: 'var(--yellow)',
                padding: '9px 10px',
                fontSize: 16,
                fontWeight: 800,
                letterSpacing: 3,
                textTransform: 'uppercase',
                fontFamily: 'inherit',
                outline: 'none',
                minWidth: 0,
              }}
            />
            <button
              type="button"
              className="btn blue"
              disabled={!connected || code.trim().length < 4}
              onClick={() => onJoinByCode(code.trim().toUpperCase())}
            >
              加入
            </button>
          </div>
        )}
      </div>
    </>
  );
}
