/**
 * How a machine's permit client reaches its witnesses: the PermitTransport behind the one
 * interface the client uses (permit/types.ts). A witness is a directory on this computer
 * (local-witnesses.ts) or one kept by a machine (settings.ts RemoteWitnessPlace), reached by one of
 * three ways behind this one transport (waysOf), chosen by the config and by what answers:
 *   a. `here`: the witness is kept by THIS machine (its `machine` is this process's machine id): the
 *      record is opened here, in this machine's witness root, under the record's lock. Every way to
 *      that witness ends at that one file and lock (the machine's service serves it from there too),
 *      so the record has one owner at a time and no service needs to be up for it;
 *   b. `direct`: its direct door at `url`, proven with its own `key` (witness-direct.ts): no leader link;
 *   c. `link`: over a link this process holds to the machine's service (`host`): a registered reach
 *      (a host-dialed door, addWitnessReach) or the leader server's daemon link (hostLinkCall).
 *   `host-link`: the witness door of the machine that LEADS now, over this machine's own host link to
 *      it (leader-relay.ts): a candidate that is a host of the leader (the Mac switching back) reaches
 *      the witness the leader's machine keeps this way, proven with that witness's own key as on way b.
 *      Only while that leader's server runs: it ends at its switch stop, before the commit.
 *   `relay`: its door through ANOTHER witness's door (`relay`: that witness's id, the companion), which passes the call
 *      to this witness's machine over a stream that machine parked there (witness-relay.ts). Way b's call and proofs with
 *      this witness's own key, end to end: the relay holds no key, so nothing it does makes a reply count. It stands
 *      whatever any leader's server does (the witness machine's service and bridge, and the companion), so a candidate
 *      that can dial only the companion counts it at its commit. Tried last.
 * A witness that does not answer on its way is asked on the next one next time (the client resends
 * a proposal every 300 ms and reads with every look); the way that answered is kept.
 *
 * The network half is built for the failures a link has, and relies on the permit core being
 * safe under them (the model check runs the core through THIS code with a link that delays,
 * drops, duplicates and reorders: tests/core/leader/permit/sim.ts, over way c and over way b):
 *   - a reply comes back on a later tick, never inside send();
 *   - every request has a timeout; a reply after it is dropped, as a lost one;
 *   - a reply counts only when it names the witness asked and the request sent (acceptReply),
 *     so a machine that answers for another witness, or an answer to another record, is no answer;
 *   - a witness with too many requests still open gets no more (a hung link never piles up);
 *   - nothing is retried here: the client retransmits, and a duplicate is a no-op at a witness.
 *
 * Links (way c). The leader server reaches a host's service through its daemon link (`link(host)` then
 * `openStream('follower', 'replica')` and one HTTP request on the stream). A process that
 * is not the leader yet has no such link: the daemon opens a stream to a host's service
 * only for a server that has spoken for a leader home (providers/daemon-standalone.ts
 * streamTarget), and a host's service follows the OLD leader's data dir path. Such a process (a
 * candidate) reaches its witnesses by ways a and b; the host-dialed door is a registered reach
 * (reachDialedHosts: the host allowed WITNESS_PREFIX on it), tried before the daemon link.
 */
import fs from 'node:fs'
import { DEFAULT_PERMIT_PARAMS, type PermitParams, type PermitReply, type PermitRequest, type PermitTransport } from '../permit/types.js'
import { serveLocalWitness, witnessDirEmpty } from './local-witnesses.js'
import { isRemoteWitness, type RemoteWitnessPlace, type WitnessPlace } from './settings.js'
import { witnessDir } from './witness-route.js'
import { trackInFlight } from '../../../utils/in-flight.js'
import {
  NO_WITNESS_HERE_CODE, WITNESS_REQUEST_PATH, WITNESS_SETUP_PATH, acceptReply, type NoteCall, type WitnessCall, type WitnessEvidence, type WitnessSetup,
} from './witness-wire.js'

/**
 * The leader-switch rehearsal's network cut (scripts/leader-switch/takeover-rehearsal.ts): with the rehearsal's test
 * knobs on (WALNUT_LEADER_SWITCH_TEST_KNOBS, set only by its server) and the file WALNUT_LEADER_SWITCH_CUT_FILE there,
 * no witness answers this process, by any way (a witness dir, this machine's own record, a door, a link, the relay),
 * as witnesses behind a cut link would not. It silences only this process's own calls: a door this process serves
 * still answers other machines. Never on a real machine.
 */
function rehearsalCut(): boolean {
  const f = process.env.WALNUT_LEADER_SWITCH_TEST_KNOBS === '1' ? process.env.WALNUT_LEADER_SWITCH_CUT_FILE : undefined
  return !!f && fs.existsSync(f)
}

/**
 * The longest a witness is waited for: the renew period. A reply is counted only while its record is
 * the client's open proposal (permit/client.ts receive), and the next renew replaces it 15 s after it
 * was sent, so a reply later than this can no longer help; a request open longer only holds a stream.
 */
export const WITNESS_REQUEST_TIMEOUT_MS = DEFAULT_PERMIT_PARAMS.renewEveryMs
/**
 * Requests open to one witness at once, reads and proposals counted apart (a burst of reads never
 * keeps a renew from going): a proposal is resent every 300 ms for a few seconds, a read comes with each look.
 */
export const WITNESS_MAX_READS_IN_FLIGHT = 4
export const WITNESS_MAX_PROPOSALS_IN_FLIGHT = 16

export interface RemoteCallResult { status: number; body: unknown }
/**
 * One call to a remote witness. `done(null)` is no answer at all (no link, a cut, a timeout in the
 * link). It may call `done` at once or never; the transport has its own timeout. The returned
 * function abandons the call (frees its stream).
 */
export type RemoteCall = (place: RemoteWitnessPlace, path: string, body: WitnessCall | WitnessSetup | NoteCall, done: (r: RemoteCallResult | null) => void) => void | (() => void)

/** The ways to a witness kept by a machine (see the top of this file). */
export type WitnessWay = 'here' | 'host-link' | 'direct' | 'link' | 'relay'
export const WITNESS_WAYS: readonly WitnessWay[] = ['here', 'host-link', 'direct', 'link', 'relay']

/**
 * The ways of a permit runtime (the one client that grants, renews and commits, runtime.ts): every way, the relay only
 * with leader_switch.relay_commit on. A candidate's probe keeps the relay for its report (witness-reach.ts).
 */
export function permitWays(relayCommit: boolean): readonly WitnessWay[] {
  return relayCommit ? WITNESS_WAYS : WITNESS_WAYS.filter((w) => w !== 'relay')
}

/** This process's own machine, for way a. */
export interface HereMachine {
  /** This machine's id (machine-id.ts permitHolderId), null when it cannot be had. */
  machineId: string | null
  /** Where this machine keeps witness records (machine-id.ts witnessRoot). */
  root: string
  /** This Walnut's id (the record's directory is under it). */
  walnutId(): Promise<string | null> | string | null
}

export interface WitnessTransportOptions {
  /** The place of a witness id, or undefined when the list names no such witness (no answer). */
  placeOf(id: string): WitnessPlace | undefined
  params: PermitParams
  /** The reply, handed to PermitClient.receive. */
  deliver(reply: PermitReply): void
  /** This Walnut's id, sent with every call; null: the remote call fills it in (the production call does). */
  walnutId?: string | null
  /** Way c: a call over a link to the witness's machine (its `host`). */
  remote?: RemoteCall
  /** Way b: a call to the witness's direct door (its `url` and `key`; witness-direct.ts). */
  direct?: RemoteCall
  /** The `host-link` way: the leader's machine's witness door over this machine's host link (leader-relay.ts). */
  hostLink?: HostLink
  /** Way a: this process's machine; absent, no witness is opened here but a `dir` one. */
  here?: HereMachine
  /** The ways this transport may take (default all): a candidate's probe takes a and b only. */
  ways?: readonly WitnessWay[]
  /** Per request; Infinity: none (model-check runs whose link has its own delays). */
  timeoutMs?: number
  /** Both caps at once (tests); default: WITNESS_MAX_READS_IN_FLIGHT and WITNESS_MAX_PROPOSALS_IN_FLIGHT. */
  maxInFlight?: number
  /** Run `fn` on a later tick (default setImmediate); the simulation passes its own clock. */
  defer?: (fn: () => void) => void
  /** Run `fn` after `ms` and return how to cancel it (default setTimeout). */
  after?: (ms: number, fn: () => void) => () => void
  /** A reply thrown away or a request not sent, for logs and tests. */
  onDrop?: (why: WitnessDrop, data: { witness: string; way?: WitnessWay; status?: number; error?: string }) => void
  /** A reply came by `way` (a witness kept by a machine), for the candidate's probe. */
  onAnswer?: (witness: string, way: WitnessWay) => void
  /**
   * The client stopped: it sends nothing more, and a request to a witness of this machine still waiting for its tick
   * (a `dir` one) or for this machine's id (way a) is dropped there, as a message lost on a network (openPermitClient:
   * the client's stop). So nothing of a stopped client reaches a witness file after its last serve ended
   * (WitnessTransport.settled).
   */
  stopped?: () => boolean
}

/** The transport, and when the witness files of this machine it serves have no request of it under way. */
export interface WitnessTransport extends PermitTransport {
  /**
   * Resolves once every request this transport sent to a witness of this machine (a `dir` one, or way a) ended,
   * those that wait for their tick included. After the client stopped (`stopped`), none starts again.
   */
  settled(): Promise<void>
}

export type WitnessDrop = 'invalid-reply' | 'late-reply' | 'too-many-open' | 'no-way' | 'no-answer' | 'bad-status'

/**
 * The `host-link` way's call and the machine at its other end (the leader's, as its relay door says: GET
 * /leader-switch/whoami). Only the witness that machine keeps is asked there: a witness another machine keeps
 * is never answered for by the leader's door, even from a record left in its witness root.
 */
export interface HostLink { call: RemoteCall; machine: string }

/**
 * The ways to `place` this transport has, in the order tried: here (no network at all), then the leader's machine
 * over this machine's host link (a candidate's probe only), then the direct door, then a link, then the relay. A `dir`
 * witness has none of them (it is always opened here).
 */
export function waysOf(place: RemoteWitnessPlace, o: Pick<WitnessTransportOptions, 'here' | 'direct' | 'remote' | 'ways'> & { hostLink?: { machine: string } }): WitnessWay[] {
  const allowed = o.ways ?? WITNESS_WAYS
  const out: WitnessWay[] = []
  const mine = !!o.here && !!place.machine && o.here.machineId === place.machine
  if (mine) out.push('here')
  // The witness the leader's machine keeps, by its own key, over the host link to that machine. Before the direct
  // door: the door of the leader's machine is often one this machine cannot reach (a dev box's door from behind a
  // NAT), and a call to it would hold the turn until its timeout.
  if (o.hostLink && place.machine === o.hostLink.machine && place.key && !mine) out.push('host-link')
  if (o.direct && place.url && place.key) out.push('direct')
  if (o.remote && place.host) out.push('link')
  // Way b's call to the relay's door: last, it is the longest way round.
  if (o.direct && place.relayUrl && place.key) out.push('relay')
  return out.filter((w) => allowed.includes(w))
}

const setImmediateDefer = (fn: () => void): void => { setImmediate(fn) }
const timerAfter = (ms: number, fn: () => void): (() => void) => {
  const t = setTimeout(fn, ms)
  t.unref?.()
  return () => clearTimeout(t)
}

export function createWitnessTransport(opts: WitnessTransportOptions): WitnessTransport {
  const defer = opts.defer ?? setImmediateDefer
  // Requests to a witness of this machine under way, from the send (their tick still to come) to the serve's end.
  const local = new Set<Promise<void>>()
  const own = (work: Promise<void>): void => { trackInFlight(local, work) }
  const after = opts.after ?? timerAfter
  const timeoutMs = opts.timeoutMs ?? WITNESS_REQUEST_TIMEOUT_MS
  const open = new Map<string, number>()
  // Each read of a witness gets the next round number, and its answer echoes it. An answer is handed on only if it is newer
  // than the last one handed on for that witness: a reply that overtook a newer one (late over a slow link, or reordered)
  // never takes the state back. An answer to an older read still counts when no newer one came first, so a witness whose
  // round trip is longer than the interval between looks is still heard (its answers are as old as its round trip).
  const readRound = new Map<string, number>()
  const answeredRound = new Map<string, number>()
  /**
   * Per witness: which of its ways is tried next (the one that last answered, or the next after one that did not). A
   * witness this machine keeps is the exception: way a (`here`, its record opened in this process) is tried first in
   * every send, and a send it does not answer goes on at once to that witness's other way in turn (`other`: the one
   * that last answered, or the next after one that did not, so here, direct, here, link, here, relay while none
   * answers). Kept on another way that once answered first (its door, while way a still said no witness here before
   * the setup), the leader would reach its own witness only through its door, and a door that stops answering (a
   * network that holds the connection) would cut the leader from its own witness: that witness then misses the
   * leader's renewals and its handover, keeps the old record past the switch and refuses the new leader until it runs
   * out (the remote rehearsal's witness-down, 2026-11-30). Going on at once, a way a that says no costs a read nothing:
   * the read is not left waiting out READ_WAIT_MS for an answer that will not come on that way.
   */
  const turn = new Map<string, number>()
  const other = new Map<string, number>()
  /**
   * Reads still open per witness and way (`<id>:<way index>`). A door that holds a connection answers nothing until the
   * request's timeout (WITNESS_REQUEST_TIMEOUT_MS), so a read asked again on it would only wait the same, and a witness
   * reached on a later way (a relay) would not answer within one read (takeover.ts, witness-reach.ts): sendRemote.
   */
  const openReads = new Map<string, number>()
  const deliver = (reply: PermitReply): void => { defer(() => opts.deliver(reply)) }
  // A witness kept here (`home`: its way count, way 0 is `here`) has no turn (way a first in every send): its other way
  // moves on past one that did not answer, and stays on one that did.
  const missed = (id: string, way: number, home = 0): void => {
    if (!home) { if ((turn.get(id) ?? 0) === way) turn.set(id, way + 1); return }
    if (way > 0 && (other.get(id) ?? 1) === way) other.set(id, way + 1 < home ? way + 1 : 1)
  }
  const answered = (id: string, way: number, home: number): void => {
    if (!home) turn.set(id, way)
    else if (way > 0) other.set(id, way)
  }
  /** The other way of a witness kept here: tried right after way a did not answer. */
  const otherWay = (id: string, home: number): number => { const k = other.get(id) ?? 1; return k >= 1 && k < home ? k : 1 }

  /** `onMiss`: what follows a send not answered (way a's: the same request on the witness's other way). */
  function sendCall(call: RemoteCall, way: WitnessWay, place: RemoteWitnessPlace, req: PermitRequest, at: number, home = 0, onMiss?: () => void): void {
    const slot = `${place.id}:${req.type}`
    const maxOpen = opts.maxInFlight ?? (req.type === 'read' ? WITNESS_MAX_READS_IN_FLIGHT : WITNESS_MAX_PROPOSALS_IN_FLIGHT)
    const n = open.get(slot) ?? 0
    if (n >= maxOpen) { opts.onDrop?.('too-many-open', { witness: place.id, way }); return }
    open.set(slot, n + 1)
    const wayKey = `${place.id}:${at}`
    let round: number | undefined
    if (req.type === 'read') { round = (readRound.get(place.id) ?? 0) + 1; readRound.set(place.id, round); openReads.set(wayKey, (openReads.get(wayKey) ?? 0) + 1) }
    let settled = false
    let cancelTimer: (() => void) | null = null
    let abandon: (() => void) | void = undefined
    const finish = (r: RemoteCallResult | null, late: boolean): void => {
      if (settled) return
      settled = true
      cancelTimer?.()
      open.set(slot, Math.max(0, (open.get(slot) ?? 1) - 1))
      if (req.type === 'read') openReads.set(wayKey, Math.max(0, (openReads.get(wayKey) ?? 1) - 1))
      if (late) { abandon?.(); missed(place.id, at, home); opts.onDrop?.('late-reply', { witness: place.id, way }); onMiss?.(); return }
      if (!r) { missed(place.id, at, home); opts.onDrop?.('no-answer', { witness: place.id, way }); onMiss?.(); return }
      const error = (r.body as { error?: unknown } | null)?.error
      if (r.status !== 200) { missed(place.id, at, home); opts.onDrop?.('bad-status', { witness: place.id, way, status: r.status, ...(typeof error === 'string' ? { error } : {}) }); onMiss?.(); return }
      const reply = acceptReply(r.body, place.id, req, round)
      if (reply && round !== undefined) {
        if (round <= (answeredRound.get(place.id) ?? 0)) { opts.onDrop?.('late-reply', { witness: place.id, way }); return }
        answeredRound.set(place.id, round)
      }
      if (!reply) { missed(place.id, at, home); opts.onDrop?.('invalid-reply', { witness: place.id, way }); onMiss?.(); return }
      answered(place.id, at, home)
      opts.onAnswer?.(place.id, way)
      deliver(reply)
    }
    if (Number.isFinite(timeoutMs)) cancelTimer = after(timeoutMs, () => finish(null, true))
    const body: WitnessCall = { v: 1, walnutId: opts.walnutId ?? '', witness: place.id, request: req, ...(round !== undefined ? { round } : {}) }
    abandon = call(place, WITNESS_REQUEST_PATH, body, (r) => finish(r, false))
    // A call that ended before it returned its handle has nothing left to abandon.
    if (settled) abandon = undefined
  }

  function sendRemote(place: RemoteWitnessPlace, req: PermitRequest): void {
    const ways = waysOf(place, opts)
    if (!ways.length) { opts.onDrop?.('no-way', { witness: place.id }); return }
    // A read asked again while one is still open on the way it would take: that way counts as missed for now and the
    // next is tried (one that fails at once moves the turn on by itself). A late answer on it sets the turn back.
    const busy = (at: number) => req.type === 'read' && ways.length > 1 && !!openReads.get(`${place.id}:${at}`)
    const home = ways[0] === 'here' && ways.length > 1 ? ways.length : 0
    if (home) {
      // Way a first, and the same request on the witness's other way at once when it does not answer (never way a again
      // within one send); the turn of a witness kept here stays on way a.
      let at = busy(0) ? otherWay(place.id, home) : 0
      if (at && busy(at)) at = at + 1 < home ? at + 1 : 1
      sendOn(ways, at, place, req, home, at === 0 ? () => { sendOn(ways, otherWay(place.id, home), place, req, home) } : undefined)
      return
    }
    let at = (turn.get(place.id) ?? 0) % ways.length
    if (busy(at)) at = (at + 1) % ways.length
    turn.set(place.id, at)
    sendOn(ways, at, place, req, 0)
  }

  function sendOn(ways: WitnessWay[], at: number, place: RemoteWitnessPlace, req: PermitRequest, home: number, onMiss?: () => void): void {
    // A stopped client's request goes on to no next way (way a's miss after the stop included).
    if (opts.stopped?.()) return
    const way = ways[at]!
    if (way === 'relay') { sendCall(opts.direct!, way, { ...place, url: place.relayUrl! }, req, at, home, onMiss); return }
    sendCall(way === 'here' ? hereCall(opts.here!, opts.params, own, opts.stopped) : way === 'direct' ? opts.direct! : way === 'host-link' ? opts.hostLink!.call : opts.remote!, way, place, req, at, home, onMiss)
  }

  return {
    send(witness, req) {
      // A stopped client sends nothing (a read or a renew its queue still held, on any way): as a message lost.
      if (opts.stopped?.()) return
      // The rehearsal's cut, before any way is chosen: it silences every witness of this process alike.
      if (rehearsalCut()) return
      const place = opts.placeOf(witness)
      if (!place) return
      if (isRemoteWitness(place)) { sendRemote(place, req); return }
      // A local witness: served here, its answer on a later tick, as a network's would be. A stopped client's
      // request is dropped at its tick: it never takes the witness's lock after the stop.
      own(new Promise<void>((resolve) => {
        defer(() => {
          if (opts.stopped?.()) { resolve(); return }
          void serveLocalWitness(place, req, opts.params).catch(() => null).then((reply) => { if (reply) opts.deliver(reply) }).finally(resolve)
        })
      }))
    },
    async settled() {
      while (local.size) await Promise.allSettled([...local])
    },
  }
}

/**
 * Way a as a call: the witness's record opened in this machine's witness root, under its lock, answered as
 * its machine's route would answer (the same round, the same caps and drops as the other ways). No record:
 * NO_WITNESS_HERE_CODE only when the directory holds nothing of a witness, else a plain 404 (not reached).
 */
function hereCall(here: HereMachine, params: PermitParams, own: (work: Promise<void>) => void, stopped?: () => boolean): RemoteCall {
  return (place, _path, body, done) => {
    let gone = false
    own(Promise.resolve(here.walnutId())
      .then(async (walnutId) => {
        // The client stopped while this machine's id was read: its record is not opened (no answer).
        if (!walnutId || stopped?.()) return null
        const dir = witnessDir(here.root, walnutId, place.id)
        const reply = await serveLocalWitness({ id: place.id, dir }, (body as WitnessCall).request, params)
        const round = (body as WitnessCall).round
        if (reply) return { status: 200, body: { ok: true, reply, ...(round !== undefined ? { round } : {}) } }
        return { status: 404, body: { ok: false, error: witnessDirEmpty(dir) ? NO_WITNESS_HERE_CODE : 'not_found' } }
      })
      .catch(() => null)
      .then((r) => { if (!gone) done(r) }))
    return () => { gone = true }
  }
}

/** A place lookup over a fixed list. */
export function placesOf(places: readonly WitnessPlace[]): (id: string) => WitnessPlace | undefined {
  const byId = new Map(places.map((p) => [p.id, p]))
  return (id) => byId.get(id)
}

// ---- links to a host's service ----------------------------------------------------------

/** A call to a host's service over a link this process holds, or null when it holds none to that host. */
export type HostCall = (host: string, path: string, body: unknown, timeoutMs: number) => Promise<RemoteCallResult> | null

const reaches: HostCall[] = []

/**
 * Register a way to reach a host that is tried before the daemon link: the host-dialed door of the
 * leader (or of a candidate) holds a socket the host opened, and answers `host-api` calls on it.
 * Returns how to remove it.
 */
export function addWitnessReach(reach: HostCall): () => void {
  reaches.push(reach)
  return () => { const i = reaches.indexOf(reach); if (i >= 0) reaches.splice(i, 1) }
}

/**
 * Way c over this server's own door (session-channel/host-door.ts): a host that dialed it answers the
 * witness route on that socket as call frames (it allowed `/host-api/witness/`, replica/leader-door.ts),
 * so a door-only host's witness (the old leader's machine after a switch) is reached with no daemon
 * link. `host` names the socket by host key or by the machine id of its credential. The permit's boot
 * registers it (boot.ts); returns the undo.
 */
export async function reachDialedHosts(): Promise<() => void> {
  const { dialedHostCall } = await import('../../session-channel/host-door.js')
  return addWitnessReach((host, path, body, timeoutMs) => dialedHostCall(host)?.('POST', path, body, timeoutMs) ?? null)
}

let configModule: Promise<typeof import('../../config-manager.js')> | null = null

/** `host` as the config names it: a `hosts` alias, or else a machine id some connected host reported in its hello. */
export async function resolveWitnessHost(host: string): Promise<string> {
  // One import shared by the calls that arrive together (a read goes to every witness at once).
  const { getConfig } = await (configModule ??= import('../../config-manager.js'))
  const hosts = (await getConfig()).hosts ?? {}
  if (Object.hasOwn(hosts, host)) return host
  const { pooledMachineIdOf } = await import('../../../providers/daemon-connection.js')
  const alias = Object.keys(hosts).find((k) => pooledMachineIdOf(k) === host)
  if (!alias) throw new Error(`witness host ${host} is neither a hosts alias nor the machine id of a connected host`)
  return alias
}

let linkModules: Promise<[typeof import('../../hosts/link.js'), typeof import('../../host-server/request-over.js')]> | null = null

/** Whether this process ever opened a daemon link for a witness call (closeWitnessLinks). */
let daemonLinkOpened = false

/**
 * Close the daemon links this process opened for witness calls, when it did. A server refused the permission goes on as a
 * standby, which must hold no link that describes this Walnut to a host as its leader (boot.ts calls this before that).
 * The permit runtime opens none before it leads, so this is the second line, not the first.
 */
export async function closeWitnessLinks(): Promise<void> {
  if (!daemonLinkOpened) return
  daemonLinkOpened = false
  const { disconnectAllDaemons } = await import('../../../providers/daemon-connection.js')
  disconnectAllDaemons()
}

/** Through the daemon link this server holds to the host: one stream, one request. */
async function overDaemonLink(host: string, path: string, body: unknown, timeoutMs: number, abandoned: { stream: { destroy(): void } | null; cancelled: boolean }): Promise<RemoteCallResult> {
  // One import shared by the calls that arrive together (a read goes to every witness at once).
  const [{ link }, { requestOver }] = await (linkModules ??= Promise.all([import('../../hosts/link.js'), import('../../host-server/request-over.js')]))
  const resolved = await resolveWitnessHost(host)
  daemonLinkOpened = true
  const conn = await link(resolved)
  const stream = await conn.openStream('follower', 'replica')
  abandoned.stream = stream
  if (abandoned.cancelled) { stream.destroy(); throw new Error('abandoned') }
  const res = await requestOver(stream, 'POST', path, Buffer.from(JSON.stringify(body)), timeoutMs)
  return { status: res.status, body: await res.json().catch(() => null) }
}

/** This server's Walnut id (auth.json, or a host replica's WALNUT_WALNUT_ID). */
export async function thisWalnutId(): Promise<string> {
  return (await import('../../device-auth.js')).getInstanceId()
}

/**
 * The production RemoteCall: a registered reach first, then (only with `daemonLink`) the pooled daemon
 * link. That link is a full DaemonConnection: connecting it describes this Walnut to the host (slice,
 * leader.configure, the offline drain, triggers), which only the leader server may do, so a process
 * that must never do that (a standby, a reader command) leaves it off and reaches no remote witness
 * until a reach is registered.
 */
export function hostLinkCall(o: { timeoutMs?: number; daemonLink?: boolean | (() => boolean) } = {}): RemoteCall {
  const timeoutMs = o.timeoutMs ?? WITNESS_REQUEST_TIMEOUT_MS
  return (place, path, body, done) => {
    const abandoned: { stream: { destroy(): void } | null; cancelled: boolean } = { stream: null, cancelled: false }
    const host = place.host
    if (!host) { done(null); return }
    void (async () => {
      try {
        // The Walnut's id: this server's own (a host's service answers only the Walnut it follows).
        if (!body.walnutId) body = { ...body, walnutId: await thisWalnutId() }
        for (const reach of reaches) {
          const p = reach(host, path, body, timeoutMs)
          if (!p) continue
          // A reach that broke (its socket went, no reply in time) or a host that did not allow the
          // route on it (an older service: 403 not_callable) is no answer: the next way is tried.
          const r = await p.catch(() => null)
          if (r && !(r.status === 403 && (r.body as { error?: unknown } | null)?.error === 'not_callable')) { done(r); return }
        }
        if (!o.daemonLink) { done(null); return }
        // A function is asked per call: the leader runtime answers true only while it is `leading`.
        if (typeof o.daemonLink === 'function' && !o.daemonLink()) { done(null); return }
        done(await overDaemonLink(host, path, body, timeoutMs, abandoned))
      } catch {
        // No link, a cut, a refusal: no answer.
        done(null)
      }
    })()
    return () => { abandoned.cancelled = true; abandoned.stream?.destroy() }
  }
}

/**
 * Set a remote witness up over a link to its machine's service (its record is made once, with the
 * first list, and its key kept beside it). Not part of a permit round: `walnut leader witnesses init`
 * calls it, and a witness that already holds a record answers `made: false`.
 * `evidence`: what the caller saw at each OTHER witness of the list; the witness refuses a setup unless
 * none of them held a record (a witness that lost its disk never starts over beside records that still exist).
 */
export function setUpRemoteWitness(place: RemoteWitnessPlace, list: string[], walnutId: string | null, evidence: WitnessEvidence[], call: RemoteCall = hostLinkCall({ daemonLink: true }), timeoutMs = 30_000, join?: number): Promise<{ ok: true; made: boolean } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: 'no answer' }), timeoutMs)
    timer.unref?.()
    const setup: WitnessSetup = { v: 1, walnutId: walnutId ?? '', witness: place.id, list, evidence, ...(place.key ? { key: place.key } : {}), ...(join !== undefined ? { join } : {}) }
    call(place, WITNESS_SETUP_PATH, setup, (r) => {
      clearTimeout(timer)
      const b = r?.body as { ok?: boolean; made?: boolean; error?: string } | null | undefined
      if (r && r.status === 200 && b?.ok === true && typeof b.made === 'boolean') resolve({ ok: true, made: b.made })
      else resolve({ ok: false, error: r ? `${r.status} ${b?.error ?? 'refused'}` : 'no answer' })
    })
  })
}
