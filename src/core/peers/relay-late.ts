/**
 * Is a relayed `walnut` call late: did it reach this server, or its turn to run, after the caller on
 * its host stopped waiting, with this machine asleep in between (gateway-core.ts relayCameLateMs)?
 * Server side only: it reads this machine's sleep ledger and keeps how far each host's clock reads
 * from this one's.
 *
 * The host stamps a relay with its own clock (`sentAtMs`). Two machines' clocks differ, so each
 * host's relays that crossed with no sleep near them say by how much: `receivedAt - sentAtMs` is
 * the difference plus the frame's travel, and the smallest of the last few is the difference as
 * closely as a relay can show it. A relay's send time is moved onto this machine's clock by it
 * before the sleep and the wait are measured. A clock that was set (the last readings all well above
 * the smallest kept) starts the readings afresh. With no such relay seen yet the clocks are taken as
 * equal: a host whose clock is ahead then has a late relay run as before, and one whose clock is
 * behind by more than the caller's wait has a relay sent in the moments after a wake refused, and
 * its one resend too, so its caller is told nothing ran and asks again.
 */
import { relayCameLateMs } from '../../providers/gateway-core.js';
import { sleptBetween } from '../../lib/sleep-ledger.js';

/** How many clock readings are kept for a host, and for how many hosts. */
const CLOCK_SAMPLES = 8;
const CLOCK_HOSTS = 64;
/** A reading counts only when this machine did not sleep from this long before the relay went out until it came. */
const CLOCK_QUIET_MS = 60_000;
/** This many readings in a row this far above the smallest kept: a clock was set, and the older readings are dropped. */
const CLOCK_SET_READINGS = 3;
const CLOCK_SET_MS = 2_000;

const readings = new Map<string, number[]>();

/** Tests: forget every host's clock. */
export function resetRelayClocksForTest(): void {
  readings.clear();
}

/** What this machine's clock reads beyond `host`'s, as its relays showed (0 before any did). */
export function hostClockBehindMs(host: string): number {
  const seen = readings.get(host);
  return seen && seen.length > 0 ? Math.min(...seen) : 0;
}

/** A relay from `host` came at `receivedAt`: keep what it says about the two clocks, unless a sleep was near it. */
export function noteRelayClock(host: string, sentAtMs: number | undefined, receivedAt: number): void {
  if (sentAtMs === undefined) return;
  if (sleptBetween(Math.min(sentAtMs, receivedAt) - CLOCK_QUIET_MS, receivedAt) > 0) return;
  const seen = readings.get(host) ?? [];
  seen.push(receivedAt - sentAtMs);
  if (seen.length > CLOCK_SAMPLES) seen.shift();
  const last = seen.slice(-CLOCK_SET_READINGS);
  const earlier = seen.slice(0, -CLOCK_SET_READINGS);
  if (last.length === CLOCK_SET_READINGS && earlier.length > 0 && Math.min(...last) - Math.min(...earlier) > CLOCK_SET_MS) seen.splice(0, earlier.length);
  readings.delete(host);
  readings.set(host, seen);
  if (readings.size > CLOCK_HOSTS) readings.delete(readings.keys().next().value as string);
}

/** How late the relay is at `at` (this machine's clock), with the sleep it waited out; null when it is taken. */
export function relayLateAt(host: string, call: { sentAtMs?: number; callerWaitsMs?: number }, at: number): { lateMs: number; sleptMs: number } | null {
  if (call.sentAtMs === undefined) return null;
  const sentHere = call.sentAtMs + hostClockBehindMs(host);
  const sleptMs = sleptBetween(sentHere, at);
  const lateMs = relayCameLateMs({ sentAtMs: sentHere, callerWaitsMs: call.callerWaitsMs, receivedAt: at, sleptMs });
  return lateMs === null ? null : { lateMs, sleptMs };
}
