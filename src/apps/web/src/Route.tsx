import type { ClientRoomView, RouteEvent } from '@starship/shared';
import { ROLE_META } from './meta.ts';

const verbs = { radar: '定位', manual: '译码', operator: '接线' };
const outcome = { complete: '接力成功', expired: '接力超时', interrupted: '航行中断', active: '接力中' };

export function RoutePanel({
  view,
  choose,
}: {
  view: ClientRoomView;
  choose: (route: RouteEvent, choice: number) => void;
}) {
  const route = view.route;
  if (!route || view.elapsedSec >= 16) return null;
  const step = route.passes.length;
  const leg = route.legs[step];
  const active = route.status === 'active';
  const mine = active && leg.role === view.selfRole;
  return (
    <div className="plate col" style={{ gap: 6 }} data-route={route.status}>
      <div className="row between small strong">
        <span>
          {route.name} · {step}/3
        </span>
        <span className={mine ? 'tag hl' : 'tag'}>
          {active
            ? `${ROLE_META[leg.role].short} · ${route.deadline - view.elapsedSec} 秒`
            : outcome[route.status]}
        </span>
      </div>
      {mine ? (
        <>
          <div className="tiny">
            按「{route.signal}」{verbs[leg.role]} · 选错接力减 2 秒
          </div>
          <div className="row">
            {leg.inputs.map((input, i) => (
              <button key={input} className="btn sm grow" onClick={() => choose(route, i)}>
                {input} → {leg.outputs[i]}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="small">
          {active
            ? `等 ${ROLE_META[leg.role].code} ${verbs[leg.role]}「${route.signal}」 · 可继续抢修`
            : route.status === 'complete'
              ? `后续 ${route.charges} 个故障各延长 ${route.seconds} 秒`
              : '错过加时机会，船体无损'}
        </div>
      )}
    </div>
  );
}

function duration(seconds: number) {
  return seconds ? `${seconds} 秒` : '不到 1 秒';
}

export function FlightReport({ view }: { view: ClientRoomView }) {
  const route = view.route;
  if (!route) return null;
  const solved = view.actionLogs.filter(
    (log) => log.type === 'CRISIS_RESOLVED' || log.type === 'CALIBRATION_SOLVED',
  );
  const missed = view.actionLogs.filter((log) => log.type === 'CRISIS_TIMEOUT').length;
  const errors = view.actionLogs.filter((log) => log.type === 'OP_WRONG').length;
  const next = route.legs[route.passes.length];
  const last = solved[solved.length - 1];
  return (
    <div className="plate col">
      <div className="row between small strong">
        <span>航行战报 · {route.name}</span>
        <span className="tag">{outcome[route.status]}</span>
      </div>
      <div className="screen col small">
        {route.passes.map((pass, i) => (
          <div className="row between" key={pass.role}>
            <span className="tag role" data-role={pass.role}>
              {ROLE_META[pass.role].code} {verbs[pass.role]}
            </span>
            <span>
              {pass.name}
              {pass.automated && ' · AI'}
            </span>
            <span>
              {duration(pass.at - (route.passes[i - 1]?.at ?? 0))} → {pass.signal}
            </span>
          </div>
        ))}
        {next ? (
          <span>
            未完成第 {route.passes.length + 1} 棒 · {ROLE_META[next.role].short} {verbs[next.role]}
          </span>
        ) : (
          <span>
            接力用时 {duration(route.passes[2].at)} · {route.applied} 个故障共加时{' '}
            {route.applied * route.seconds} 秒
          </span>
        )}
        {route.mistakes > 0 && (
          <span>
            误选 {route.mistakes} 次 · 接力限时减少 {route.mistakes * 2} 秒
          </span>
        )}
      </div>
      <div className="row wrap tiny">
        <span className="tag">修复 {solved.length}</span>
        <span className="tag">超时 {missed}</span>
        <span className="tag">误操作 {errors}</span>
      </div>
      {last && (
        <div className="tiny">
          最后抢修 · 第 {last.elapsedSec} 秒 · {last.detail}
        </div>
      )}
      <div className="small">
        下局建议 ·{' '}
        {missed > errors
          ? '并发时先报剩余时间最短的故障'
          : errors
            ? '操作前复述控件与动作，再听下一步'
            : next
              ? '开局留意接力岗位，按来码选对应行'
              : '试试轮换岗位，挑战更快的三人接力'}
      </div>
    </div>
  );
}
