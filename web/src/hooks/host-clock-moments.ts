/**
 * The moments a host's verdict changes by the clock alone, with no frame to mark them.
 *
 * What the app says of a host depends on the time as well as on its frame: a dot reads
 * "Checking Claude Code" until READINESS_ANSWER_GRACE_MS after the connect, "Unstable" while
 * FLAP_MIN_DROPS drops are younger than FLAP_WINDOW_MS, a reconnect takes its banner row and
 * toast once it is RECONNECT_BANNER_AFTER_MS old, and the folder picker gives a connect up
 * PICKER_GIVE_UP_MS in. Until 2026-12-17 the views moved on when the next frame of any host
 * drew them again (every frame carried the server's clock, so each was a new object). A frame
 * that moves only the clock now keeps the stored object and draws nothing, so the store wakes
 * itself at these moments and gives that host a new object (useHostStatus.ts armClock): every
 * view that reads the host draws then, as it did for a frame. Pure, no store import.
 *
 * Every time rule over a host's frame belongs here: tests/web/host-clock-moments.test.ts reads
 * the rule modules for the constants they compare against the clock.
 */
import {
  FLAP_MIN_DROPS, FLAP_WINDOW_MS, READINESS_ANSWER_GRACE_MS, RECONNECT_BANNER_AFTER_MS,
  hostDotOf, hostProblemOf, isConnectingPhaseWire, type HostStatusInput,
} from '@open-walnut/host-problem';

/** How long the folder picker waits on a connect before it gives up (host-status-merge.ts connectGaveUp). */
export const PICKER_GIVE_UP_MS = 5 * 60_000;

/** The next server time after `now` at which something drawn from this host changes with no frame, or null. */
export function hostClockMoment(s: HostStatusInput | undefined, now: number): number | null {
  if (!s) return null;
  const times: number[] = [];
  if (s.connected && typeof s.connectedAt === 'number' && hostDotOf(s, { now }).kind === 'checking') times.push(s.connectedAt + READINESS_ANSWER_GRACE_MS);
  // While FLAP_MIN_DROPS or more are in the window, a drop leaving it can end the flapping (hostFlapOf's filter).
  const recent = (s.drops ?? []).filter((t) => typeof t === 'number' && now - t < FLAP_WINDOW_MS && t <= now + 60_000);
  if (recent.length >= FLAP_MIN_DROPS) times.push(Math.min(...recent) + FLAP_WINDOW_MS);
  // A drop stamped more than a minute ahead counts once it is within the minute.
  const ahead = (s.drops ?? []).filter((t) => typeof t === 'number' && t > now + 60_000);
  if (ahead.length) times.push(Math.min(...ahead) - 60_000);
  const p = hostProblemOf(s);
  if (p?.type === 'reconnecting' && now - p.since < RECONNECT_BANNER_AFTER_MS) times.push(p.since + RECONNECT_BANNER_AFTER_MS);
  if (!s.connected && isConnectingPhaseWire(s.phase)) {
    const started = s.phase === 'reconnecting' ? (s.reconnectSince ?? s.attemptStartedAt) : s.attemptStartedAt;
    if (typeof started === 'number') times.push(started + PICKER_GIVE_UP_MS);
  }
  const next = times.filter((t) => t > now);
  return next.length ? Math.min(...next) : null;
}

/** The earliest such moment over these hosts, or null. */
export function nextHostClockChange(statuses: Iterable<HostStatusInput | undefined>, now: number): number | null {
  let next: number | null = null;
  for (const s of statuses) {
    const t = hostClockMoment(s, now);
    if (t !== null && (next === null || t < next)) next = t;
  }
  return next;
}
