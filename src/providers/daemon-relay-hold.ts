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
 *  - a call waiting for a server (gatewayWaiting): nothing of it was sent, and the stop answers it
 *    `stopping` (releaseGatewayWaiters);
 *  - a relay whose caller left: nobody reads its answer, whatever the server does with it.
 * Everything else holds as before: a call that may change something while the server has it, a
 * relay to the cloud companion, and the bridge's own relays (STT, launch, control, message).
 *
 * The refusal names each relay that holds it (its op and age, or its kind), so the next case is
 * read off the refusal itself. Ratchet: tests/providers/daemon-relay-hold.test.ts.
 */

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
  if (r.callerLeft) return false
  return !relayStopAnswersAsRead(r.call)
}

/** At most this many relays are named in one refusal; the rest are counted. */
export const RELAY_NAMES_MAX = 4

function nameOf(r: OpenGatewayRelay, now: number): string {
  if (!r.call) return `companion relay ${r.relayId}`
  const op = r.call.capability === 'tools.call' && typeof r.call.payload.name === 'string' ? r.call.payload.name.slice(0, 60) : r.call.capability
  const since = r.call.armedAt?.wall ?? r.call.sentAt
  const age = since === undefined ? '' : ` ${Math.max(0, Math.round((now - since) / 1000))} s`
  return `${op}${age}`
}

/**
 * The relays that hold a plain handover now: how many, and the words naming them (` [task_send 12 s,
 * stt]`, empty when none). No parentheses in the words: readers take the `(open: ...)` group whole
 * (daemon-busy-words.ts daemonBusyWhy).
 */
export function handoverRelayHold(gateway: Iterable<OpenGatewayRelay>, bridge: BridgeRelayCounts, now: number): { count: number; names: string } {
  const held = [...gateway].filter(gatewayRelayHolds)
  const names = held.map((r) => nameOf(r, now))
  for (const [kind, n] of Object.entries(bridge) as Array<[keyof BridgeRelayCounts, number]>) {
    for (let i = 0; i < n; i++) names.push(kind === 'message' ? 'session message' : kind === 'stt' ? 'stt' : `session ${kind}`)
  }
  const count = names.length
  if (!count) return { count: 0, names: '' }
  const shown = names.slice(0, RELAY_NAMES_MAX)
  const more = count - shown.length
  return { count, names: ` [${shown.join(', ')}${more > 0 ? `, ${more} more` : ''}]` }
}
