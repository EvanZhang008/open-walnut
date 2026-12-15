/**
 * Which relays still open hold a plain (not forced) handover or update of this daemon, and the
 * words that name them in its refusal (cmdServiceHandover). Pure: the daemon passes what it holds.
 *
 * 2026-12-11: clouddev's Walnut server (one daemon under two host names) refused every plain
 * handover for over half an hour, "open: 1 relay request" each time, while its update was three
 * hours behind. No relay was stuck: a session polled `host_exec_read` on another host back to back
 * (each held about 10 s at the leader, a few hundred ms apart), so one read was open at nearly
 * every ask, and the asks came every 2 to 8 s. The refusal named no relay, so it read as one
 * relay that never ended.
 *
 * A stop already answers such calls safely, so they do not hold it:
 *  - a read at the server (this host's copy answers it, or the server named the op read-only): the
 *    stop answers it `stopping` and the CLI sends it again to the next daemon (releaseGatewayRelays,
 *    which reads the same predicate, relayStopAnswersAsRead); its answer is still taken during the
 *    stop's drain;
 *  - a call waiting for a server (gatewayWaiting): nothing of it was sent, and nothing of it goes
 *    once the daemon pauses for the handover (goesWhilePaused below); the stop answers the rest
 *    `stopping` (releaseGatewayWaiters);
 *  - a relay whose caller left: nobody reads its answer. Its first send may have run at the server;
 *    while the daemon is paused or stopping a write of it is only not sent AGAIN (after a socket that
 *    closed under it, an attempt that timed out), so no further attempt runs for nobody.
 * Everything else holds as before: a call that may change something while the server has it, a
 * relay to the cloud companion (whether or not its caller is still there: the companion runs it on
 * its own), and the bridge's own relays (STT, launch, control, message).
 *
 * The refusal names each relay that holds it (its op and age, or its kind), so the next case is
 * read off the refusal itself. Ratchet: tests/providers/daemon-relay-hold.test.ts.
 */

/**
 * What may leave this daemon for a server while it is paused for a handover or stops
 * (`daemonCommands.closed`):
 *  - `own`: a relay the daemon's own work makes (history.fetch, fetchRemoteHistory; history.read,
 *    readRemoteHistory): it goes, as before this rule. For a session start's restore the pause's
 *    drain waits for that start; a file command's read of a file only remote storage holds
 *    (history.read, transcript-read-through.ts) is not drained work, so the pause does not wait for it;
 *  - `call`: a gateway caller's call that has not gone yet (a waiting call woken or come due, a
 *    busy host_exec asked again, a call on its way to the leader): answered `stopping`, never sent,
 *    and its CLI asks the next daemon;
 *  - `resend`: another attempt of a relay already at a server: it goes (the server runs a relay
 *    once by its id, and its answer is still taken in the drain), except a write whose caller left.
 */
export function goesWhilePaused(kind: 'own' | 'call' | 'resend', relay?: { callerLeft: boolean; call?: RelayReadFacts }): boolean {
  if (kind === 'own') return true
  if (kind === 'call') return false
  return !(relay?.callerLeft && !relayStopAnswersAsRead(relay.call))
}

/** What the stop's answer to a relay at the server reads off its call (gatewayRelayPending's `call`). */
export interface RelayReadFacts {
  /** This host's copy answers the op (offlineHost.answersRead). */
  readable: boolean
  /** The server the relay went to named the op read-only in its hello (serverReadsOp). */
  readOnly?: boolean
}

/** A relay at the server the stop answers `stopping` (its CLI sends it again), not "it may have run". */
export function relayStopAnswersAsRead(call: RelayReadFacts | undefined): boolean {
  return !!call && (call.readable || !!call.readOnly)
}

/** One relay of gatewayRelayPending, as the handover check sees it. */
export interface OpenGatewayRelay {
  relayId: number
  /** Its call: absent for a relay to the cloud companion (forwardToBackup). */
  call?: RelayReadFacts & { capability: string; payload: Record<string, unknown>; armedAt?: { wall: number }; sentAt?: number }
  /** Its caller hung up (gatewayCallerLeft). */
  callerLeft: boolean
}

/** The other relays the handover counts, by kind (daemon-bridge-relays.ts). */
export interface BridgeRelayCounts { stt: number; launch: number; control: number; message: number }

/** Whether this gateway relay holds a plain handover: a stop answers neither a read nor a relay whose caller left any worse. */
export function gatewayRelayHolds(r: OpenGatewayRelay): boolean {
  // A relay to the companion holds whatever its caller does: the stop cannot tell what ran there.
  if (!r.call) return true
  if (r.callerLeft) return false
  return !relayStopAnswersAsRead(r.call)
}

/** At most this many relays are named in one refusal; the rest are counted. */
export const RELAY_NAMES_MAX = 4

/** A caller-chosen name as the refusal may carry it: no bracket or parenthesis can end the `(open: ...)` group early. */
function safeName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60) || '?'
}

function nameOf(r: OpenGatewayRelay, now: number): string {
  if (!r.call) return `companion relay ${r.relayId}`
  const op = safeName(r.call.capability === 'tools.call' && typeof r.call.payload.name === 'string' ? r.call.payload.name : r.call.capability)
  const since = r.call.armedAt?.wall ?? r.call.sentAt
  const age = since === undefined ? '' : ` ${Math.max(0, Math.round((now - since) / 1000))} s`
  return `${op}${age}`
}

function bracketed(names: string[]): string {
  if (!names.length) return ''
  const shown = names.slice(0, RELAY_NAMES_MAX)
  const more = names.length - shown.length
  return ` [${shown.join(', ')}${more > 0 ? `, ${more} more` : ''}]`
}

/**
 * The relays that hold a plain handover now: how many, and the words naming them (` [task_send 12 s,
 * stt]`, empty when none). No parentheses in the words: readers take the `(open: ...)` group whole
 * (daemon-busy-words.ts daemonBusyWhy). `open`: every relay and waiting call open now, the ones that
 * do not hold it marked (` [host_exec_read 6 s read, task_send 3 s caller left, 2 waiting]`), for
 * the forced path's line about what it goes over; empty when nothing is open.
 */
export function handoverRelayHold(gateway: Iterable<OpenGatewayRelay>, bridge: BridgeRelayCounts, now: number, waiting = 0): { count: number; names: string; open: string } {
  const held: string[] = []
  const all: string[] = []
  for (const r of gateway) {
    const name = nameOf(r, now)
    if (gatewayRelayHolds(r)) { held.push(name); all.push(name) } else all.push(`${name} ${r.callerLeft ? 'caller left' : 'read'}`)
  }
  for (const [kind, n] of Object.entries(bridge) as Array<[keyof BridgeRelayCounts, number]>) {
    for (let i = 0; i < n; i++) {
      const name = kind === 'message' ? 'session message' : kind === 'stt' ? 'stt' : `session ${kind}`
      held.push(name)
      all.push(name)
    }
  }
  if (waiting > 0) all.push(`${waiting} waiting`)
  return { count: held.length, names: bracketed(held), open: bracketed(all) }
}
