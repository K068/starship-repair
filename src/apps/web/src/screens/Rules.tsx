import { ALL_ROLES, GAME_DURATION_SEC } from '@starship/shared';
import { ROLE_META } from '../meta.ts';

/** 规则正文：门户页内联展示，玩家端通过弹层复用。 */
export function Rules({ compact = false }: { compact?: boolean }) {
  return (
    <>
      <div className="lead">
        <b>3 个人 · 3 台手机</b>，每人只看自己那一屏，界面完全不同。
        <br />
        A 看线索，C 翻手册，B 操作控件。没有人能看到全貌，只能靠语音配合。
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
                出现故障时，<b>A 雷达员</b>先按住「通报」，再报出线索的<b>颜色和形状</b>（如「橙色圆形」）。这些线索不会出现在 B 的操作台上。
              </span>
            </div>
            <div className="stepitem">
              <span className="n">2</span>
              <span>
                <b>C 手册员</b>用手册把线索翻译成 <b>B 的控件和动作</b>（如「红色按键，连按两下」），再念给 B。遇到条件规则，先问 A 当前情况。
              </span>
            </div>
            <div className="stepitem">
              <span className="n">3</span>
              <span>
                <b>B 操作手</b>按口令操作 8 个无字控件（2 个普通按键、保险键、插孔、开关、拉杆和 2 个旋钮）。B 看不到故障，只能听队友指挥。
              </span>
            </div>
            <div className="stepitem">
              <span className="n">4</span>
              <span>
                <b>{GAME_DURATION_SEC} 秒</b>内撑过四幕，途中完成被点名的<b>应急指令</b>。最后三人一起输入密码，再按住点火钮即获胜；船体归零或点火失败即失败。
              </span>
            </div>
          </div>

          <div className="tipbox">
            🧰 <b>保险键</b>先掀盖再按下。插头向上拖入圆孔，拉杆拖到指定挡位。开关点上半开、下半关，旋钮点左半逆转、右半顺转。
            <br />
            🛰️ <b>航线接力</b>在开局随机出现。看清来码，A 转指针锁定，B 拖红插头接线，C 上下滑动译码盘确认。信号自动传给下一岗。16 秒内三人接完，后续故障可获额外抢修时间。选错减 2 秒，超时不扣船体。
            <br />
            🚨 <b>应急指令</b>：修故障时，被点名的角色会收到泄压、抢修或解码任务，须在倒计时内完成；其他人继续抢修。失手会扣船体。
            <br />
            🔥 <b>连击超频</b>：连续修好故障不失误，船体和电力会回升。
            <br />
            🕵️ 后续幕中，AI 会篡改手册、干扰雷达、打乱操作台。手册被改时只有 A 能看到，A 需广播正确的第一步。
            <br />
            ⚡ 电力过低时，C 的手册会黑屏，需要手摇发电恢复。
          </div>
        </>
      )}
    </>
  );
}
