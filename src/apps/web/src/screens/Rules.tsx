import { ALL_ROLES, GAME_DURATION_SEC } from '@starship/shared';
import { ROLE_META } from '../meta.ts';

/** 规则正文：门户页内联展示，玩家端通过弹层复用。 */
export function Rules({ compact = false }: { compact?: boolean }) {
  return (
    <>
      <div className="lead">
        <b>3 个人 · 3 台手机</b>，每人只看得到自己那一端，界面完全不同。
        <br />
        A 只看得到加密线索、C 只看得到密码本、B 只看得到控件 —— 谁也看不到全貌，只能靠嘴喊。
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
                <b>A 雷达员</b>看到警报后先点「通报」，再大声报出<b>线索的颜色和形状</b>（如橙色圆形）。这套线索不会出现在 B 的操作台上
              </span>
            </div>
            <div className="stepitem">
              <span className="n">2</span>
              <span>
                <b>C 手册员</b>用手册把线索翻译成<b>B 的控件</b>（如红色闪电、顺时针转），再念出步骤；有的规则分两种情况，先问清 A
              </span>
            </div>
            <div className="stepitem">
              <span className="n">3</span>
              <span>
                <b>B 操作手</b>照着口令操作面前的 8 个无字控件（4 个按键、2 个开关、2 个旋钮）。他看不见警报，只能听队友指挥
              </span>
            </div>
            <div className="stepitem">
              <span className="n">4</span>
              <span>
                <b>{GAME_DURATION_SEC} 秒</b>内撑过四幕，中途完成点名到你头上的<b>应急指令</b>，最后全船一起输入密码并按住点火阀就赢；船体耐久归零或点火失败都算输
              </span>
            </div>
          </div>

          <div className="tipbox">
            🚨 <b>应急指令</b>：修故障时，某一块屏幕上会突然弹出泄压、抢修或解码指令。被点名的角色要在倒计时内按住、连点或输入颜色密码，其他人只能看着倒计时掉；失手会掉船体。
            <br />
            🔥 <b>连击超频</b>：连续修好故障不出错，船体和电力会回升。
            <br />
            🕵️ 后面的幕里 AI 会暗中捣乱：篡改手册、干扰雷达、翻乱操作台。手册被改只有 A 看得出来，要点「广播校正」把真实第一步喊出来。
            <br />
            ⚡ 共享电力过低时，C 的手册会黑屏，要靠手摇发电点亮。
          </div>
        </>
      )}
    </>
  );
}
