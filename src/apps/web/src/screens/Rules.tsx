import { ALL_ROLES, GAME_DURATION_SEC, VENT_HOLD_MS, VENT_TOLERANCE_MS } from '@starship/shared';
import { ROLE_META } from '../meta.ts';

/** 规则正文：门户页内联展示，玩家端通过弹层复用。 */
export function Rules({ compact = false }: { compact?: boolean }) {
  return (
    <>
      <div className="lead">
        <b>3 个人 · 3 台手机</b>，每人只看得到自己那一端，界面完全不同。
        <br />
        A 只出符号、C 只出规则、B 什么都不给 —— 谁也看不到全貌，只能靠嘴吼。
      </div>

      <div className="rulebox">
        {ALL_ROLES.map((role) => (
          <div key={role} className="ruleitem" data-role={role}>
            <span className="code">{ROLE_META[role].code}</span>
            <div>
              <div className="strong small">{ROLE_META[role].title}</div>
              <div className="tiny" style={{ opacity: 0.82, marginTop: 2 }}>
                {ROLE_META[role].desc}
              </div>
            </div>
          </div>
        ))}
      </div>

      {!compact && (
        <>
          <div className="steps">
            <div className="stepitem">
              <span className="n">1</span>
              <span>
                <b>A 雷达员</b>看到警报牌上跳出的<b>荧光符号</b>，大声报给队友
              </span>
            </div>
            <div className="stepitem">
              <span className="n">2</span>
              <span>
                <b>C 手册员</b>翻到对应那一页，把手册上的<b>手写指令</b>念出来
              </span>
            </div>
            <div className="stepitem">
              <span className="n">3</span>
              <span>
                <b>B 操作手</b>照着口令动阀门 / 滑杆 / 线缆 —— 他看不见符号，也不知道按对没有
              </span>
            </div>
            <div className="stepitem">
              <span className="n">4</span>
              <span>
                <b>{GAME_DURATION_SEC} 秒</b>内解完三波危机就赢；超时飞船爆炸
              </span>
            </div>
          </div>

          <div className="tipbox">
            🔥 高潮时刻：<b>长按泄压</b>—— 三端各自的泄压钮同时亮起，三个人一起按住满{' '}
            {VENT_HOLD_MS / 1000} 秒，且三人按下时刻误差 ≤ {VENT_TOLERANCE_MS / 1000} 秒才算成功。
            <br />
            ⚡ B 按<b>耗电开关</b>会让 C 的手册黑屏；AI 捣乱鬼还会翻面板、换符号。
          </div>
        </>
      )}
    </>
  );
}
