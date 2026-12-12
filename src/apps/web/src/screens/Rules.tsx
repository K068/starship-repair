import { ALL_ROLES } from '@starship/shared';
import { ROLE_META } from '../meta.ts';

/** 规则正文：门户页内联展示，玩家端通过弹层复用。 */
export function Rules({ compact = false }: { compact?: boolean }) {
  return (
    <>
      <div className="lead">
        <b>目标是让飞船撑到最后，完成曲速点火。</b>
        故障超时或操作失误都会损伤船体。船体降到 0%，全队失败。每人只能看见一部分信息，记得开口告诉队友。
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
                <b>A 先说看到的图案。</b>按住「通报」，念出“橙色圆形”。这是给 C 查手册的线索，B 先别按。
              </span>
            </div>
            <div className="stepitem">
              <span className="n">2</span>
              <span>
                <b>C 找到“橙色圆形”。</b>按本局手册逐步念出口令，比如“红色按键，连按两下”。每局答案都会变。
              </span>
            </div>
            <div className="stepitem">
              <span className="n">3</span>
              <span>
                <b>B 快速点两次红键。</b>看到步骤正确，再听下一步。全部做对，这条故障就解除了。
              </span>
            </div>
            <div className="stepitem">
              <span className="n">4</span>
              <span>
                <b>最后一起点火。</b>撑过四幕，看到点火提示后，A 按顺序念出 4 个颜色，B 依次输入。三人倒数后同时按住点火钮 2 秒，中途别松手。
              </span>
            </div>
          </div>

          <div className="tipbox">
            🧰 <b>操作台</b>有四个彩色按键，可单击或快速双击。两个开关点上半打开、点下半关闭。旋钮点左半逆时针转，点右半顺时针转。
            <br />
            🛰️ <b>开局接力是加时挑战。</b>轮到你时，照着提示中的字操作。A 转动指针，B 拖线，C 滑动译码盘。信号会自动传给下一人。16 秒内三人接完，后续抢修就有更多时间。选错扣 2 秒，错过不扣船体。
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
