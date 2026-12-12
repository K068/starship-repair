import type { ActiveCrisis, Player, PlayerRole, RouteEvent } from '@starship/shared';

// Each leg converts its incoming signal into the next station's input.
const routes: { name: string; order: PlayerRole[]; seconds: number; charges: number }[] = [
  { name: '雾海引航', order: ['radar', 'manual', 'operator'], seconds: 3, charges: 2 },
  { name: '废站打捞', order: ['operator', 'radar', 'manual'], seconds: 5, charges: 1 },
  { name: '信标重启', order: ['manual', 'operator', 'radar'], seconds: 2, charges: 3 },
];
const outputs = {
  radar: ['北', '南', '西'],
  manual: ['甲', '乙', '丙'],
  operator: ['左', '右', '中'],
};

function shuffle(values: string[]) {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function createRoute(id: string): RouteEvent {
  const { order, ...info } = routes[Math.floor(Math.random() * routes.length)];
  let signals = ['月', '星', '日'];
  const legs = order.map((role) => {
    const inputs = shuffle(signals);
    signals = outputs[role];
    return { role, inputs, outputs: shuffle(signals) };
  });
  return {
    ...info,
    id,
    legs,
    signal: shuffle(['月', '星', '日'])[0],
    deadline: 16,
    status: 'active',
    passes: [],
    mistakes: 0,
    applied: 0,
  };
}

export function expireRoute(route: RouteEvent, elapsed: number) {
  if (route.status === 'active' && elapsed >= route.deadline) route.status = 'expired';
}

export function relay(
  route: RouteEvent,
  player: Player,
  elapsed: number,
  choice: number,
  automated: boolean,
) {
  expireRoute(route, elapsed);
  const leg = route.legs[route.passes.length];
  if (
    route.status !== 'active' ||
    leg?.role !== player.role ||
    !Number.isInteger(choice) ||
    choice < 0 ||
    choice >= leg.inputs.length
  )
    return false;
  if (leg.inputs[choice] !== route.signal) {
    route.deadline -= 2;
    route.mistakes++;
    expireRoute(route, elapsed);
    return true;
  }
  route.signal = leg.outputs[choice];
  route.passes.push({
    name: player.name,
    role: player.role,
    at: elapsed,
    automated,
    signal: route.signal,
  });
  if (route.passes.length === route.legs.length) route.status = 'complete';
  return true;
}

export function applyRouteBonus(route: RouteEvent | null, crisis: ActiveCrisis) {
  if (route?.status !== 'complete' || route.applied >= route.charges) return;
  crisis.deadlineAt += route.seconds * 1000;
  route.applied++;
}
