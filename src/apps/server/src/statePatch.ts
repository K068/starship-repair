import { isDeepStrictEqual } from 'node:util';
import type { ClientRoomView, GameStatePatchPayload } from '@starship/shared';

/** Only compare role-filtered, independent snapshots. A new round or seat always starts in full. */
export function makeStatePatch(
  previous: ClientRoomView,
  next: ClientRoomView,
): GameStatePatchPayload | null {
  if (
    next.roomId !== previous.roomId ||
    next.selfClientId !== previous.selfClientId ||
    next.selfRole !== previous.selfRole ||
    next.phase !== previous.phase ||
    next.stateVersion <= previous.stateVersion
  )
    return null;

  const changes: GameStatePatchPayload['changes'] = { stateVersion: next.stateVersion };
  const copy = <K extends keyof ClientRoomView>(key: K) => {
    const value = next[key];
    const prior = previous[key];
    if (value === prior || (typeof value === 'object' && isDeepStrictEqual(value, prior))) return;
    changes[key] = value;
  };
  for (const key of Object.keys(next) as (keyof ClientRoomView)[]) copy(key);
  return { roomId: next.roomId, baseVersion: previous.stateVersion, changes };
}
