/**
 * Whether a silent host network link is closed now or held open (daemon-connection.ts startProbe).
 *
 * A host network link is one stream of the QUIC connection walnut-net keeps to that machine
 * (core/hosts/net-link.ts). Closing the link and dialling again opens a new stream on that SAME
 * connection while walnut-net keeps it, so a close only helps when walnut-net has another
 * connection by now (it dialled fresh after a sleep) or none (the link is gone anyway). While it
 * still holds the very connection the link rode, a close only adds a redial, a handshake and the
 * resync after it on top of the outage (2026-12-11 on a shuttle's Wi-Fi: at 17:59:04Z and
 * 18:01:32Z a 3 s probe closed the link in a 19 to 20 s outage that walnut-net's connection rode
 * out on both machines, and the link came back 11 s and 9 s after the network did).
 *
 * So the link is held while walnut-net holds that connection, looked at every NET_HOLD_POLL_MS,
 * and closed as before once walnut-net holds another one or none, cannot say, or the link has
 * heard nothing for NET_HOLD_MAX_SILENT_MS (the ping loop's own bound on a dead link, about 45 s).
 * Whether the link answered is asked every NET_HOLD_HEARD_MS, so a link that is back ends the hold
 * within a quarter second, not at the next look at walnut-net.
 * The probe's callers are told "no answer" at once either way: a read still fails fast. After a wake
 * or a network change, a host op's dial (host-exec.ts dialOn) hears 'holding' from its check and
 * waits within its own time, at most NET_HOLD_CALL_WAIT_MS of the hold, for the hold's end: the link
 * answered, or closed and redialled (2026-12-17 03:09Z: two host_exec calls refused at once during
 * a 10 s hold, the link back 2 s after it). A hold with no such signal is refused at once.
 */

export const NET_HOLD_POLL_MS = 2_000
/** How often the hold asks whether the link answered (the probe's own rule; no I/O). */
export const NET_HOLD_HEARD_MS = 250
/** Past this much silence the link is closed whatever walnut-net says (QUIC gives up a dead path in 30 s). */
export const NET_HOLD_MAX_SILENT_MS = 45_000
/**
 * The longest a host op's dial waits on a hold after a wake or a network change (daemon-connection.ts
 * startProbe 'holding'), from the hold's start: walnut-net dials a fresh connection within about 10 s
 * after one, and a hold past that is refused 'silent'.
 */
export const NET_HOLD_CALL_WAIT_MS = 12_000
/**
 * After this machine's wake, how long a host network link whose main socket has answered no ping
 * since is kept before it is closed and dialled again (daemon-connection.ts startProbe): past it,
 * bytes on its other sockets no longer keep it, and no hold outlasts it. walnut-net dials every member
 * fresh after a sleep, so the connection the link rode is the old one. A network change while awake
 * keeps the rules above. Two probe windows and a margin: a healthy path with a 3.5 s round trip
 * still answers in time. 2026-12-15 03:19Z: after a wake the main socket answered nothing for 30 s
 * while a lane on the fresh walnut-net connection heard bytes, so five checks kept it until QUIC's
 * idle timeout closed it; the redial then took 0.6 s.
 */
export const NET_WAKE_SILENT_MAX_MS = 8_000

/**
 * How a hold ended: `heard` (the link answered), `left` (the link closed or answered by other means),
 * `replaced` / `gone` (walnut-net holds another connection, or none), `unknown` (no connection was
 * recorded, or walnut-net cannot say), `cap` (silent too long).
 */
export type NetHoldEnd = 'heard' | 'left' | 'replaced' | 'gone' | 'unknown' | 'cap'

export interface NetHoldDeps {
  /** walnut-net's connection the link rode when it came up (null: not known). */
  rodeConn: number | null
  /** walnut-net's live connection to the machine now: its id, null for none, undefined when it cannot say. */
  peerConn: () => Promise<number | null | undefined>
  /** The link answered since the hold began, on the probe's own terms. */
  heard: () => boolean
  /** When the link last heard anything before the hold, epoch ms: the silence NET_HOLD_MAX_SILENT_MS bounds. */
  silentSince: number
  /** The socket held is still the link's, up, and not answered by other means. */
  stillOurs: () => boolean
  /**
   * Epoch ms past which the hold ends as `cap` whatever walnut-net says: set after this machine woke
   * (NET_WAKE_SILENT_MAX_MS from when the link went unanswered), as walnut-net dials every member
   * fresh after a sleep and the connection the link rode is the old one.
   */
  capAt?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** Whether the link is closed at the end of a hold. */
export function holdEndCloses(end: NetHoldEnd): boolean {
  return end !== 'heard' && end !== 'left'
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms).unref?.() })

/** Hold a silent link while walnut-net keeps the connection it rides; how the hold ended. */
export async function holdSilentNetLink(d: NetHoldDeps): Promise<NetHoldEnd> {
  const now = d.now ?? Date.now
  const sleep = d.sleep ?? realSleep
  if (d.rodeConn === null) return 'unknown'
  let lookedAt = -Infinity
  for (;;) {
    if (!d.stillOurs()) return 'left'
    if (d.heard()) return 'heard'
    if (now() - d.silentSince >= NET_HOLD_MAX_SILENT_MS) return 'cap'
    if (d.capAt !== undefined && now() >= d.capAt) return 'cap'
    if (now() - lookedAt >= NET_HOLD_POLL_MS) {
      lookedAt = now()
      const conn = await d.peerConn()
      if (!d.stillOurs()) return 'left'
      if (conn === undefined) return 'unknown'
      if (conn === null) return 'gone'
      if (conn !== d.rodeConn) return 'replaced'
    }
    await sleep(NET_HOLD_HEARD_MS)
  }
}
