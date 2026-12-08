import { ALL_ROLES, GAME_DURATION_SEC } from '@starship/shared';
import { ROLE_META } from '../meta.ts';

/** 规则正文：门户页内联展示，玩家端通过弹层复用。 */
export function Rules({ compact = false }: { compact?: boolean }) {
  return (
    <>
      <div className="lead">
        <b>3 个人 · 3 台手机</b>，每人只看得到自己那一端，界面完全不同。
        <br />
        A 只看得到警报、C 只看得到规则、B 只看得到控件 —— 谁也看不到全貌，只能靠嘴喊。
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
                <b>A 雷达员</b>看到警报牌上跳出的<b>颜色和图标</b>，大声报给队友
              </span>
            </div>
            <div className="stepitem">
              <span className="n">2</span>
              <span>
                <b>C 手册员</b>按颜色和图标找到那一行，把上面的<b>操作步骤</b>念出来；有的规则分两种情况，先问清 A
              </span>
            </div>
            <div className="stepitem">
              <span className="n">3</span>
              <span>
                <b>B 操作手</b>照着口令按面前的 8 个无字控件。他看不见警报，只能听队友指挥
              </span>
            </div>
            <div className="stepitem">
              <span className="n">4</span>
              <span>
                <b>{GAME_DURATION_SEC} 秒</b>内撑过四幕，并在最后一起完成<b>曲速点火</b>就赢；船体耐久归零或点火失败都算输
              </span>
            </div>
          </div>

          <div className="tipbox">
            🤝 <b>同步长按</b>：一局三次，三端的红色大按钮同时亮起，三个人都按住时进度才会前进，有人松手进度就停住。
            <br />
            🔥 <b>连击超频</b>：连续修好故障不出错，船体和电力会回升。
            <br />
            🕵️ 后面的幕里 AI 会暗中捣乱：篡改手册、干扰雷达、翻乱操作台。只有 A 收得到密报，发现手册被改要马上纠正队友。
            <br />
            ⚡ 共享电力过低时，C 的手册会黑屏，要靠手摇发电点亮。
          </div>
        </>
      )}
    </>
  );
}
