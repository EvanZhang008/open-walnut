/**
 * How long a host network link has gone unanswered since a wake, and what follows from it
 * (daemon-connection.ts startProbe, holdSilentNetLinkOr). After this machine woke, a link whose main
 * socket has answered no ping for NET_WAKE_SILENT_MAX_MS (net-link-hold.ts) is closed whatever kept
 * it: bytes on its other sockets, or walnut-net still naming the connection it rode. walnut-net dials
 * every member fresh after a sleep, so those bytes ride a newer connection than the link's own.
 *
 * 2026-12-15 03:19Z: after a wake the main socket answered nothing for 30 s while a lane on the fresh
 * connection heard bytes; five checks kept it until QUIC's idle timeout closed it at 03:19:58.9, and
 * the redial then took 0.6 s.
 */
import { NET_WAKE_SILENT_MAX_MS } from './net-link-hold.js'

/** The wake tick notes a wake up to 5 s after the thaw (host-wake-signal.ts WAKE_TICK_MS): a wake that late still counts. */
export const WAKE_NOTE_SLACK_MS = 6_000

/**
 * When the main socket's current run without an answer began: started by the first check after a
 * signal (note), kept across later signals until the socket answers a ping of the newest generation
 * (its answered generation moves) or a new socket opens. Reading it changes nothing.
 */
export class UnprovenClock {
  private mark: { since: number; answeredGen: number } | null = null

  /** A check starts: the run's clock starts now unless it already runs. Proven: no run. */
  note(o: { proven: boolean; answeredGen: number; now: number }): void {
    if (o.proven) { this.mark = null; return }
    if (!this.mark || this.mark.answeredGen !== o.answeredGen) this.mark = { since: o.now, answeredGen: o.answeredGen }
  }

  /** When the run began, or null (proven, never noted, or answered since). */
  since(o: { proven: boolean; answeredGen: number }): number | null {
    if (o.proven || !this.mark || this.mark.answeredGen !== o.answeredGen) return null
    return this.mark.since
  }
}

export interface WakeSilence {
  /** This machine woke during the run (a network change alone is not a wake). */
  woke: boolean
  /** Woke, and the run has lasted the bound. */
  pastBound: boolean
  /** Woke: when the bound ends (epoch ms). */
  boundAt: number | null
}

/** The run (`since`, null when none) judged against this machine's latest wake. */
export function wakeSilence(since: number | null, lastWakeAt: number, now: number): WakeSilence {
  const woke = since !== null && lastWakeAt > 0 && lastWakeAt >= since - WAKE_NOTE_SLACK_MS
  if (!woke) return { woke: false, pastBound: false, boundAt: null }
  const boundAt = since + NET_WAKE_SILENT_MAX_MS
  return { woke: true, pastBound: now >= boundAt, boundAt }
}
