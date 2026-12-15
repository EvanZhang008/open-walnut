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
 * Waited for: a link that was up before (everConnected), whose reconnect loop runs (or that came up
 * again meanwhile), with no standing cause (a login, a host key, a name that does not
 * resolve), that dropped within LINK_BACK_WINDOW_MS or since this machine's latest wake or network
 * change. A host away for longer answers degraded at once, as before; one waited for answers by
 * the dial's own deadline either way.
 */
import { getReconnectCause, lastHostSignalAt } from '../../providers/daemon-reconnect-cause.js'

export const LINK_BACK_WINDOW_MS = 120_000
/** Less than this left of the dial's time: the failure is the answer. */
export const LINK_BACK_MIN_LEFT_MS = 1_000
/** The longest wait between two tries (a link that comes up ends it sooner). */
export const LINK_BACK_PACE_MS = 1_000

export interface LinkBack {
  everConnected: boolean
  connected: boolean
  reconnecting: boolean
  /** When the link dropped (epoch ms), null while it is up. */
  downSince: number | null
  standing: boolean
}

/** Whether a dial that failed now waits for the link and tries again. */
export function waitsForLinkBack(s: LinkBack | null, o: { now: number; lastSignalAt: number; leftMs: number }): boolean {
  if (!s || !s.everConnected || s.standing || o.leftMs < LINK_BACK_MIN_LEFT_MS) return false
  if (!s.connected && !s.reconnecting) return false
  const recent = (t: number | null) => t !== null && t > 0 && o.now - t < LINK_BACK_WINDOW_MS
  return recent(s.downSince) || recent(o.lastSignalAt)
}

/** The pooled link to `host` as waitsForLinkBack reads it; null when there is none. Never dials. */
export async function readLinkBack(host: string): Promise<LinkBack | null> {
  const { peekDaemonConnection } = await import('../../providers/daemon-connection.js')
  const conn = peekDaemonConnection(host)
  if (!conn) return null
  return {
    everConnected: conn.everConnected,
    connected: conn.connected,
    reconnecting: conn.reconnectInFlight !== null || conn.reconnectPending,
    downSince: conn.disconnectedSince,
    standing: getReconnectCause(host)?.standing === true,
  }
}

/** The dial's decision now, read from the pool and the signal store. */
export async function dialWaitsForLinkBack(host: string, leftMs: number): Promise<boolean> {
  return waitsForLinkBack(await readLinkBack(host), { now: Date.now(), lastSignalAt: lastHostSignalAt(), leftMs })
}

/** Resolves once `host`'s link comes up, or after `ms` (a link up already: the pause whole). */
export async function linkUpOrPause(host: string, ms: number): Promise<void> {
  const { addOnDaemonPhaseChange, peekDaemonConnection } = await import('../../providers/daemon-connection.js')
  const wasUp = peekDaemonConnection(host)?.connected === true
  await new Promise<void>((resolve) => {
    let off = () => {}
    const timer = setTimeout(() => { off(); resolve() }, Math.max(0, ms))
    timer.unref?.()
    if (wasUp) return
    off = addOnDaemonPhaseChange((state) => {
      if (state.host !== host || !state.connected) return
      clearTimeout(timer)
      off()
      resolve()
    })
  })
}
