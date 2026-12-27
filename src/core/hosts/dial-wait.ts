/**
 * A host op's dial (host-exec.ts dialOn: host_exec, host_http, host_mcp, a terminal, a plugin's
 * script) that meets the host's link on its way back waits for it within its own time, instead of
 * answering 503 host_offline on the first failed reconnect.
 *
 * 2026-12-14/15: after each of six wakes the Mac's link to a host network machine took 11 to 35 s to
 * come back, and host_exec calls from Mac sessions failed the moment one reconnect attempt failed
 * (17:34:15, 03:19:30, 03:19:52, 03:19:59, 06:29:25Z), well inside their own 15 s dial time; the link
 * was up a second or a few later.
 *
 * The wait never dials: it joins the reconnect loop's attempt in flight, or waits for the one the loop
 * scheduled, and only a link that is up again is tried (the pool's fast path, no dial). So any number
 * of waiting calls cost the host no dial beyond the loop's own, whatever the link's kind.
 *
 * Waited for: a link that was up before (everConnected), with no standing cause (a login, a host key, a
 * name that does not resolve), down for less than LINK_BACK_WINDOW_MS of awake time, and whose next
 * attempt runs now or is due within the call's time. A link still up is tried again (one a check still judges after a
 * wake closes within seconds, net-wake-silence.ts). A host down for longer answers degraded at once,
 * whatever signal came since; one waited for answers by the dial's own deadline either way.
 */
import { getReconnectCause } from '../../providers/daemon-reconnect-cause.js'

export const LINK_BACK_WINDOW_MS = 120_000
/** Less than this left of the dial's time: the failure is the answer. */
export const LINK_BACK_MIN_LEFT_MS = 1_000
/** The longest wait between two looks (a link that comes up, or an attempt that ends, ends it sooner). */
export const LINK_BACK_PACE_MS = 1_000

export interface LinkBack {
  everConnected: boolean
  connected: boolean
  /** A reconnect attempt runs now. */
  inFlight: boolean
  /** When the loop's next attempt is due (epoch ms), null when none is scheduled. */
  nextAt: number | null
  /** When the link dropped (epoch ms), null while it is up. */
  downSince: number | null
  /**
   * How long it has been down while this machine was awake (DaemonConnection.disconnectedAwakeMs): a
   * sleep counts one short step, so a link dropped just before a sleep is still recent after the wake.
   */
  downAwakeMs: number
  standing: boolean
}

/** `up`: try the link now; `wait`: the loop brings it back within the call's time; `no`: the failure is the answer. */
export type LinkBackStep = 'up' | 'wait' | 'no'

export function linkBackStep(s: LinkBack | null, o: { now: number; leftMs: number }): LinkBackStep {
  if (!s || !s.everConnected || s.standing || o.leftMs < LINK_BACK_MIN_LEFT_MS) return 'no'
  if (s.connected) return 'up'
  if (s.downSince === null || s.downAwakeMs >= LINK_BACK_WINDOW_MS) return 'no'
  if (s.inFlight) return 'wait'
  return s.nextAt !== null && s.nextAt - o.now <= o.leftMs - LINK_BACK_MIN_LEFT_MS ? 'wait' : 'no'
}

/** The pooled link to `host` as linkBackStep reads it; null when there is none. Never dials. */
export async function readLinkBack(host: string): Promise<LinkBack | null> {
  const { peekDaemonConnection } = await import('../../providers/daemon-connection.js')
  const conn = peekDaemonConnection(host)
  if (!conn) return null
  return {
    everConnected: conn.everConnected,
    connected: conn.connected,
    inFlight: conn.reconnectInFlight !== null,
    nextAt: conn.reconnectAt,
    downSince: conn.disconnectedSince,
    // A stand-in link with no awake clock reads as just down.
    downAwakeMs: conn.disconnectedAwakeMs?.() ?? 0,
    standing: getReconnectCause(host)?.standing === true,
  }
}

/**
 * `host`'s link is up, or dropped so lately, with no standing cause, that its loop brings it back: work
 * with time of its own (a copy) waits for it. False for a host away for longer, or never reached: it is
 * dialled, and answered, as ever.
 */
export async function linkComesBack(host: string): Promise<boolean> {
  const s = await readLinkBack(host)
  return !!s && (s.connected || (s.everConnected && !s.standing && s.downSince !== null && s.downAwakeMs < LINK_BACK_WINDOW_MS))
}

/** The dial's next step now, read from the pool. */
export async function dialLinkBackStep(host: string, leftMs: number): Promise<LinkBackStep> {
  return linkBackStep(await readLinkBack(host), { now: Date.now(), leftMs })
}

/**
 * Resolves once `host`'s link comes up, the attempt in flight ends (the next look decides), or after
 * `ms`. Joins what the loop runs; starts nothing.
 */
export async function waitForLinkBack(host: string, ms: number): Promise<void> {
  const { addOnDaemonPhaseChange, peekDaemonConnection } = await import('../../providers/daemon-connection.js')
  const conn = peekDaemonConnection(host)
  await new Promise<void>((resolve) => {
    let off = () => {}
    const done = () => { clearTimeout(timer); off(); resolve() }
    const timer = setTimeout(done, Math.max(0, ms))
    timer.unref?.()
    if (!conn || conn.connected) return
    off = addOnDaemonPhaseChange((state) => { if (state.host === host && state.connected) done() })
    void conn.reconnectInFlight?.then(done, done)
  })
}
