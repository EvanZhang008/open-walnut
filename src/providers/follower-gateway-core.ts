/**
 * A host's `walnut` calls answered by its own Walnut server while the leader is away
 * ('follower-gateway-v1'). Self-contained: its imports at runtime are the rule of what a host
 * answers itself (away-host-answers-core.ts) and the list of why the companion takes nothing of a
 * call (core/leader/not-taken-why.ts), both import-free.
 *
 * When the gateway's rules find no leader to relay a call to, and a follower of that
 * Walnut is linked here that said at `follower.hello` that it answers local calls, the
 * call goes to it as a `gateway-request` event (the same event the leader gets) and its
 * `gateway-result` answers the caller. That server runs the call through the same task
 * logic the leader runs (core/peers/gateway-answer.ts), on its copies.
 *
 *   a session's call   the follower first (an outside caller's read too); it not linked
 *   (and a read of     while this host keeps it, the call waits for it within its own time
 *   no session)        (the twins' waitForFollower); it answering `needs_leader` or an
 *                      unsupported code, the daemon's own away answer as before
 *                      (offlineHost.handle). A read with no answer in time goes there too;
 *                      a write with none is `hub_timeout` (it may have run: never twice).
 *                      A refusal the follower marks `detail.final` (its own `needs_leader`:
 *                      a route of the leader's, a write it cannot keep, a task the Mac keeps
 *                      local) is the caller's answer while the follower may still write. The
 *                      Mac back: it goes on as before, to the leader that answers now (nothing
 *                      ran). The companion leading: relayed to it (relayElsewhere), never to
 *                      the daemon's own away answer (never a command or a copy on a host,
 *                      away-host-answers-core.ts HOST_ACTS_OPS: the companion never runs them,
 *                      so the follower's refusal is the caller's answer at once); its "ask again"
 *                      for a wait on an approval
 *                      the Mac keeps is the caller's answer as it is (ASK_AGAIN_CAPABILITY);
 *                      what the companion does not take either
 *                      (its "needs the Walnut server"), or with no link to it now, ends as the
 *                      follower said, or held for the Mac where the daemon holds such a call
 *                      (holdForLeader: a message, a memory write, a set-up call, an own-task
 *                      write, a note of an approval ask). Nobody leading
 *                      elsewhere, or a call about a task the Mac keeps local (never relayed): held
 *                      the same way, else the refusal stands
 *   a plugin job's     the follower's answer is final; no follower: `hub_unreachable`
 *   a same-host send   while the leader answers (`online`, 'follower-peer-v1'): handed to a
 *                      follower that said `answersOnline`, in place of the daemon's own
 *                      handleLocal; what it leaves (`needs_leader`), or does not answer in
 *                      time, goes to the leader, carrying the message id the daemon set, so a
 *                      delivery made twice is written once
 *
 * ONE rule for "the leader is away": a call goes to the follower only while the follower
 * may write (`mayWrite`, the test `follower.op` applies: the leader quiet for its whole
 * window, or gone). In the seconds between the gateway passing over a quiet leader and
 * that window ending, a session's call takes the daemon's own path as before, and a plugin
 * job's call waits (`routeJob`), within its own deadline, for the leader to answer again
 * or the follower to be allowed to write, then goes that way.
 *
 * The follower's own view of the leader lags this daemon's by up to a poll of follower.status
 * (a few seconds): right after the leader's link drops, it may still refuse with `leader_answers`
 * ("the Mac answers again") a call this daemon handed it because the leader is gone. While this
 * daemon still sees the leader away, that refusal is not taken at its word: the call is handed to
 * the follower again every LAG_STEP_MS, under the SAME relayId (a refusal runs nothing and is not
 * kept, so the follower's dedupe still runs it once), until it answers, the leader answers again
 * here (the call is routed afresh: relayed), or LAG_MAX_MS or the call's time runs out (today's
 * way: the daemon's own away answer, counted).
 *
 * One attempt per call, timed as a relay to the leader is (relayAttemptMs). A follower
 * socket answers only the relays it was sent.
 *
 * `noteOwnAnswer` counts each call the daemon then answers with its own away code while this
 * host has a follower for it (a hand-back, a call while it is linked and may write, one whose
 * time ran out waiting for it, a late read, a same-host send it does not take), per op and why:
 * the number driven to zero, read in follower.status and server.status. A host with no follower
 * (none configured, below the floors, turned off) answers as before and counts nothing.
 */

import type { LeaderHadBook } from './leader-had-core.js'
import { isNotTakenWhy, NOT_TAKEN_WHY, type RefusalPasses } from '../core/leader/not-taken-why.js'
import { HOST_ACTS_WHY, hostActsOf, hostActsWords } from './away-host-answers-core.js'

export const FOLLOWER_GATEWAY_CAPABILITY = 'follower-gateway-v1'

/**
 * 'ask-again-v1', said in the bridge hello: this daemon passes the companion's "ask again" to the
 * caller as it is (askElsewhere), and never keeps a note of the ask its command then makes
 * (offline-host-core.ts holdAwayAsk). The companion says "ask again" only to a link that named it
 * (core/leader/led-asks-gateway.ts), so an older daemon meets the answer it always did.
 *
 * The case (2026-12-11): a command waits on an approval the Mac made, the Mac goes away, and each
 * `approval_wait` ends at this host's own server (a final `needs_leader`). The companion that leads
 * meanwhile cannot read the Mac's ask; it answers `needs_leader` with `detail.ask_again`, which
 * says the waiting command may ask the same step again, of the companion. Read as every other
 * `needs_leader` of the companion's ("it took nothing"), the caller would hear only its own
 * server's refusal and wait on an ask nobody can answer.
 */
export const ASK_AGAIN_CAPABILITY = 'ask-again-v1'

/** The companion's answer to a wait on an ask the Mac keeps: the waiting command may ask again (see ASK_AGAIN_CAPABILITY). */
export function saysAskAgain(r: { ok: boolean; error?: { code: string; detail?: unknown } }): boolean {
  const detail = !r.ok && r.error && r.error.code === 'needs_leader' && r.error.detail && typeof r.error.detail === 'object' ? r.error.detail as { ask_again?: unknown } : undefined
  return detail?.ask_again === true
}

/**
 * Why a call is offered to the hold beside the companion's "took nothing": `kept_local`, the follower
 * refused it as about a task the Mac keeps local; `nobody_leads`, its final needs_leader with nobody
 * leading elsewhere. What each holds is the daemon's table (offline-host-core.ts HELD_WHEN): a
 * set-up call and an own-task write, never a message but one to a kept-local task (its host's own
 * server could not hold it while the companion leads, and the companion never takes it), nor a
 * memory write but a kept-local append or note (round 1 review: a MEMORY.md replace refused on
 * purpose was held, a passing refusal waited).
 */
export type HoldAbout = 'kept_local' | 'nobody_leads'

/** The companion's answer means it took nothing: it needs the Mac too (its own or its API's `needs_leader`), or did not lead. */
export function tookNothing(r: FollowerGatewayResponse): boolean {
  if (r.ok || !r.error) return false
  const api = r.error.api && typeof r.error.api === 'object' ? (r.error.api as { code?: unknown }).code : undefined
  return r.error.code === 'hub_unreachable' || r.error.code === 'needs_leader' || api === 'needs_leader'
}

/** The ops that read or change a note: their text is wherever the leader keeps it, never held as a call. */
const NOTE_OPS: readonly string[] = ['note_read', 'note_search', 'note_write', 'note_edit']
/** How long a search waits for the companion's part of it (fillSearch): the host's own answer is in hand. */
export const SEARCH_FILL_MS = 8_000
/** A search's rows when the caller names no limit (ops/core.ts search). */
const SEARCH_ROWS = 20

type Rows = { results: Array<Record<string, unknown>>; partial?: { why?: unknown } }
function rowsOf(result: unknown): Rows | null {
  const r = result as Rows | null | undefined
  return r && typeof r === 'object' && Array.isArray(r.results) ? r : null
}
/** A search answer that says its copy leaves something out (replica/search-kept.ts PARTIAL_RESULTS). */
function leavesOut(result: unknown): boolean {
  return rowsOf(result)?.partial?.why === 'not_kept_here'
}

/**
 * The file a memory row names, by its place in the data home: each machine's row carries its own
 * absolute path, so the part from the home's folder on (memory/MEMORY.md) says whether two are one.
 * A home whose own path holds such a folder's name only shows the file twice, never hides one.
 */
function fileOf(row: Record<string, unknown>): string {
  if (typeof row.path !== 'string' || !row.path) return ''
  const at = /(?:^|\/)((?:memory|notes|artifacts|skills)\/.*)$/.exec(row.path)
  return `${String(row.type)}\u0000${at ? at[1] : row.path}`
}

/**
 * This host's search rows and the companion's memory rows as one list: one of each in turn, since
 * their scores come from two indexes, a row both hold once (fileOf), within the caller's limit. Whole now unless the companion's copy leaves something out too.
 */
export function withElsewhere(here: FollowerGatewayResponse, there: FollowerGatewayResponse, limit: unknown): FollowerGatewayResponse {
  const a = here.ok ? rowsOf(here.result) : null
  const b = there.ok ? rowsOf(there.result) : null
  if (!here.ok || !a || !b) return here
  const max = typeof limit === 'number' && limit >= 1 ? limit : SEARCH_ROWS
  const seen = new Set<string>()
  const results: Rows['results'] = []
  const take = (row: Record<string, unknown> | undefined) => {
    if (!row || results.length >= max) return
    const key = fileOf(row)
    if (key && seen.has(key)) return
    if (key) seen.add(key)
    results.push(row)
  }
  for (let i = 0; i < Math.max(a.results.length, b.results.length); i++) { take(a.results[i]); take(b.results[i]) }
  const { partial: _partial, ...rest } = here.result as Record<string, unknown>
  return { ok: true, result: { ...rest, results, ...(b.partial ? { partial: b.partial } : {}) } }
}

/** Why the companion took nothing of a call, for the daemon's own log line (takenNotOf). */
export interface TakenNot { takenNot: string; takenNotFields?: string[]; takenNotHost?: string }

/**
 * The companion's reason for taking nothing (`detail.why`, core/leader/not-taken-why.ts), as a log
 * line may carry it: codes, argument names and a host's name alone, so any other text is left out. An older
 * companion gives none, and the line says that (`not_said`). A call its API refused for want of the
 * Mac says so by the API's own code (`api_needs_leader`).
 */
export function takenNotOf(r: { error?: { code?: string; detail?: unknown; api?: unknown } }): TakenNot {
  const detail = r.error?.detail && typeof r.error.detail === 'object' ? r.error.detail as { why?: unknown; fields?: unknown; targetHost?: unknown } : {}
  const isCode = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z_]{1,39}$/.test(v)
  const fields = Array.isArray(detail.fields) ? detail.fields.filter(isCode).slice(0, 20) : []
  const api = r.error?.api && typeof r.error.api === 'object' ? (r.error.api as { code?: unknown }).code : undefined
  return {
    takenNot: isCode(detail.why) ? detail.why : api === 'needs_leader' ? 'api_needs_leader' : 'not_said',
    ...(fields.length ? { takenNotFields: fields } : {}),
    ...(typeof detail.targetHost === 'string' && /^[\w.@-]{1,64}$/.test(detail.targetHost) ? { takenNotHost: detail.targetHost } : {}),
  }
}

/** How long a call waits before it is asked of the companion again, when the reason it was refused is over in seconds. */
export const PASSING_REFUSAL_AGAIN_MS = 5_000

/**
 * How the reason the companion took nothing of a call passes, as the one list says (core/leader/not-taken-why.ts
 * `passes`): 'no', the call is held or refused now, for nobody else takes it before the primary is back
 * (2026-12-31: a thread write waited 82 s for an answer known at once); 'soon', it is asked again in
 * PASSING_REFUSAL_AGAIN_MS; 'leader', it waits for one that speaks. No answer (its link closed), no reason
 * (an older companion) or one this host does not know waits as the last does.
 */
export function refusalPasses(r: FollowerGatewayResponse | undefined): RefusalPasses {
  if (!r || r.ok || r.error?.code !== 'hub_unreachable') return 'leader'
  const { takenNot } = takenNotOf(r)
  return isNotTakenWhy(takenNot) ? NOT_TAKEN_WHY[takenNot].passes : 'leader'
}

/** The options of offlineHost.holdWrite for a hold asked `about` (both daemon twins pass these); none: nothing took it. */
export function holdOptionsOf(about?: HoldAbout): { when: HoldAbout | 'nothing_took' } {
  return { when: about ?? 'nothing_took' }
}

export interface FollowerGatewayResponse {
  ok: boolean
  result?: Record<string, unknown>
  error?: { code: string; message: string; detail?: unknown; retryAfterMs?: number; api?: unknown; readOnly?: true }
}

/**
 * Who made the call, beside its session id: a plugin job, named by the daemon from its own record
 * of the run it started (plugin-jobs-core.ts callerOfRun), never from the caller's words. The same
 * `caller` frame field goes to the leader (relayToPrimary) and to this host's own Walnut server
 * (handOff): the leader keeps it only for a job it gives that host (core/plugin-jobs/index.ts
 * relayedJobOf), the follower records the job as its write's maker.
 *
 * `vouched: true`: the daemon saw that the process on the gateway socket IS that run or one of its
 * descendants (the standalone daemon's process-tree check, daemon-standalone.ts jobCallerVouched).
 * Absent: the job is named for the record only. The run's id is no secret from another process of
 * the same user (it is in the run's environment and its state file), so anything that lets a job do
 * more than an anonymous caller reads `vouched`, never the name alone. A daemon that cannot
 * read a socket's process (an older source daemon) never vouches its callers.
 */
export type GatewayCaller = { kind: 'plugin-job'; plugin: string; job: string; vouched?: true }

export interface FollowerGatewayDeps<S> {
  /** The follower of `home` linked now that answers local calls, or null. */
  follower(home: string): S | null
  /** Whether that follower may write now, for a call of session `sid` (the twin's followerMayWrite: no leader answers it). */
  mayWrite(home: string, sid?: string): boolean
  /** The cloud companion leads `home` (a backup lead is recorded): what the follower refuses for want of a leader is asked of it. */
  leaderElsewhere?(home: string): boolean
  /**
   * Relay `call` to that leader, its answer to `answer` within `timeoutMs` (what is left of the
   * call's own deadline, so the caller hears by then). False: nothing was sent (no link to it now),
   * so the follower's answer stands. The twins' forwardToBackup.
   */
  relayElsewhere?(call: HandOff, answer: (r: FollowerGatewayResponse) => void, timeoutMs: number): boolean
  /**
   * What this host keeps for the Mac of a call no leader took (the twins' offlineHost.holdWrite: a
   * message, a memory write, a set-up call or an own-task write, held as the follower's own hold is,
   * which the daemon refuses while the companion leads), or null. `about`: why it is asked beside the
   * companion's "took nothing" (HoldAbout, holdOptionsOf). A failed answer (a
   * full journal, a brake) is the caller's answer, and nothing was held.
   */
  holdForLeader?(call: HandOff, about?: HoldAbout): FollowerGatewayResponse | null
  /** Whether that follower takes a same-host send while the leader answers (its hello's `answersOnline`). */
  answersOnline?(ws: S): boolean
  /** What this host's leader had before it went away (leader-had-core.ts). Absent: not known. */
  leaderHad?: Pick<LeaderHadBook, 'conflict'>
  /**
   * This host keeps a follower of `home` that answers its calls, linked now or not (the twins'
   * followerHere(home).kept: a spec the leader configured for a program that answers them). Counts an own
   * answer given while it is away (restarting, not linked yet) as `follower_away`.
   */
  kept?(home: string): boolean
  now(): number
  /** Send an event on a socket; false when it could not be written. */
  send(ws: S, ev: string, data: Record<string, unknown>): boolean
  nextRelayId(): number
  instanceId: string
  /** How long the attempt may wait for a call due by `deadline` (gateway-core.ts relayAttemptMs). */
  attemptMs(deadline: number): number
  /** The least of a call's time left worth asking the companion with (gateway-core.ts GATEWAY_MIN_RELAY_MS). */
  minRelayMs: number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(t: unknown): void
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
  /** This daemon stops (the twins' daemonCommands.closed): a call handed again later ends as a new one would. */
  stopping?(): boolean
}

/** Why the daemon answered a call itself although this host has a follower for it (noteOwnAnswer). */
export type OwnAnswerWhy = 'handed_back' | 'follower_linked' | 'follower_away' | 'read_late' | 'same_host'

export interface HandOff {
  home: string
  capability: string
  callerSid: string
  payload: Record<string, unknown>
  caller?: GatewayCaller
  deadline: number
  /** A read: with no answer in time, `fallback` answers it (nothing runs twice by reading). */
  readable?: boolean
  /** The daemon's own path (a session's call); absent: the follower's answer is final. */
  fallback?: () => void
  /**
   * A same-host send while the leader answers: no write gate (its records are `online`), and with
   * no answer in time `fallback` ends it (the twins' endOnline: relayed to the leader unless the
   * follower's follower.peer already claimed its message id and wrote it; offline-host-core.ts).
   */
  online?: boolean
  /**
   * This host's daemon keeps no away answer of its own for it (a service without a copy of the
   * leader's data, daemon-standalone.ts ownAnswersOff): a code the follower answers is the caller's
   * answer, never handed back. `fallback` still routes the call afresh after a lag or to the companion.
   */
  noOwnAnswer?: true
  /** A plugin job's call: when its wait for a server ends, before the time it keeps for its attempt (unled-calls-core.ts waitBy). */
  waitBy?: number
  /** A plugin job's call: routes it afresh (the twin's `again`), set by routeJob. */
  reroute?: () => void
  /** Its caller hung up (the twins' gatewayCallerLeft): nobody reads it, so it is not handed again. */
  left?: () => boolean
}

export function createFollowerGateway<S>(deps: FollowerGatewayDeps<S>) {
  /** Codes a follower answers that hand a session's call back to the daemon's own answer. */
  const FALLS_BACK = ['needs_leader', 'unsupported_replica', 'unsupported_version']
  /** `lagSince`: when the follower first refused this call with `leader_answers` while this daemon saw the leader away. */
  interface Pending { ws: S; call: HandOff; respond: (r: FollowerGatewayResponse) => void; timer: unknown; lagSince?: number }
  const pending = new Map<number, Pending>()
  /** Calls between two hands of the lag wait (waitOutLag): out of `pending`, still the follower's. */
  const lagging = new Set<number>()
  /** How often a plugin job's waiting call looks again, and the time it keeps for its attempt after. */
  const JOB_WAIT_STEP_MS = 250
  const JOB_WAIT_SPARE_MS = 2_000
  /**
   * A `leader_answers` refusal while this daemon sees the leader away: handed again this often, for
   * at most LAG_MAX_MS (the follower re-reads follower.status every 3 s), and only while the call
   * keeps LAG_SPARE_MS for the follower to run it: a start's budget (replica/local-calls.ts
   * START_LEFT_MS, 10 s, plus its 500 ms answer margin), so no re-handed call is refused as too late.
   */
  const LAG_STEP_MS = 500
  const LAG_MAX_MS = 5_000
  const LAG_SPARE_MS = 10_500

  /** A follower of `home` answers its calls now, those of session `sid`: linked, and allowed to write. */
  function answers(home: string | undefined, sid?: string): boolean {
    return !!home && deps.follower(home) !== null && deps.mayWrite(home, sid)
  }

  /** A follower of `home` takes a same-host send while the leader answers ('follower-peer-v1'). */
  function answersOnline(home: string | undefined): boolean {
    const ws = home ? deps.follower(home) : null
    return ws !== null && deps.answersOnline?.(ws) === true
  }

  /** Hand `call` to the follower. False: nothing was sent (none answers now, or the write failed); the caller goes on. */
  function handOff(call: HandOff, respond: (r: FollowerGatewayResponse) => void): boolean {
    return sendTo(call, respond)
  }

  /** handOff, or a call handed again after a lagging refusal (`again`: its relayId and when the lag began). */
  function sendTo(call: HandOff, respond: (r: FollowerGatewayResponse) => void, again?: { relayId: number; lagSince: number }): boolean {
    const ws = deps.follower(call.home)
    if (!ws) return false
    if (call.online ? deps.answersOnline?.(ws) !== true : !deps.mayWrite(call.home, call.callerSid)) return false
    // A call this host is about to answer alone that its leader had in other words: answered here (leader-had-core.ts).
    const had = call.online ? null : deps.leaderHad?.conflict(call.capability, call.payload)
    if (had) { respond(had); return true }
    const relayId = again ? again.relayId : deps.nextRelayId()
    const entry: Pending = { ws, call, respond, timer: null, ...(again ? { lagSince: again.lagSince } : {}) }
    pending.set(relayId, entry)
    // What is left of the call's time (after a wait, maybe little): the server answers within it,
    // and refuses before anything runs when it is too short for the op (replica/local-calls.ts).
    const answerInMs = deps.attemptMs(call.deadline)
    const sent = deps.send(ws, 'gateway-request', {
      relayId, instanceId: deps.instanceId, capability: call.capability, callerSid: call.callerSid, payload: call.payload,
      ...(call.caller ? { caller: call.caller } : {}), ...(call.online ? { online: true } : {}), answerInMs,
    })
    if (!sent) {
      pending.delete(relayId)
      return false
    }
    entry.timer = deps.setTimer(() => ended(relayId, 'timeout'), answerInMs)
    deps.log('info', again ? 'gateway: handed to this host\'s Walnut server again' : 'gateway: handed to this host\'s Walnut server', {
      relayId, capability: call.capability, callerSid: call.callerSid, op: typeof call.payload.name === 'string' ? call.payload.name : undefined,
      ...(call.caller ? { plugin: call.caller.plugin, job: call.caller.job } : {}),
    })
    return true
  }

  function ended(relayId: number, why: 'timeout' | 'closed'): void {
    const e = pending.get(relayId)
    if (!e) return
    pending.delete(relayId)
    deps.clearTimer(e.timer)
    const op = typeof e.call.payload.name === 'string' ? e.call.payload.name : undefined
    if (e.call.fallback && (e.call.readable || e.call.online)) {
      deps.log('info', e.call.online ? 'gateway: this host\'s Walnut server did not answer a same-host send, relayed to the leader' : 'gateway: this host\'s Walnut server did not answer a read, answered here', { relayId, why, op })
      e.call.fallback()
      return
    }
    deps.log('warn', 'gateway: this host\'s Walnut server did not answer', { relayId, why, op })
    // No readOnly: no server spoke, and only a server's word on its op counts (core/peers/lost-answer.ts).
    e.respond({ ok: false, error: { code: 'hub_timeout', message: 'this host\'s Walnut server did not answer in time; the call may have run, read before trying again' } })
  }

  /**
   * A plugin job's call that no leader takes now. 'handed': the follower has it. 'waiting':
   * a follower is linked but may not write yet (the leader went quiet within its window and
   * may answer again): `again` runs in a moment, to route the call afresh. 'none': no
   * follower, or no time left to wait; the caller answers `hub_unreachable`.
   */
  function routeJob(call: HandOff, respond: (r: FollowerGatewayResponse) => void, again: () => void, waited = false): 'handed' | 'waiting' | 'none' {
    if (handOff({ ...call, reroute: again }, respond)) return 'handed'
    if (deps.follower(call.home) === null) return 'none'
    if (Math.min(call.deadline - JOB_WAIT_SPARE_MS, call.waitBy ?? Infinity) - deps.now() <= JOB_WAIT_STEP_MS) return 'none'
    if (!waited) {
      deps.log('info', 'gateway: a plugin job\'s call waits for its leader or this host\'s Walnut server', {
        op: typeof call.payload.name === 'string' ? call.payload.name : undefined, ...(call.caller ? { plugin: call.caller.plugin, job: call.caller.job } : {}),
      })
    }
    deps.setTimer(again, JOB_WAIT_STEP_MS)
    return 'waiting'
  }

  /** Op names counted one by one; past this many, the rest share one row. */
  const OWN_OPS_MAX = 200
  const own = { total: 0, byOp: {} as Record<string, number>, byWhy: {} as Record<string, number>, last: null as null | { op: string; why: string; at: number } }

  /**
   * The daemon answers a call with its own away code (offlineHost.handle, handleLocal) although this
   * host has a follower for it: `handed_back` (the follower answered needs_leader or an unsupported
   * code, or a read it did not answer in time), `follower_linked` (it is linked and may write, and the
   * call was not handed to it), `follower_away` (kept here but not answering now, and the call's time
   * ran out waiting for it), `read_late` (a read the leader did not answer in time, read from the
   * copy) or `same_host` (a same-host send while the leader answers, to a follower that does not take
   * them: its `host_call_entry` experiment off). One log line each.
   */
  function noteOwnAnswer(op: unknown, why: OwnAnswerWhy, callerSid?: string): void {
    const name = typeof op === 'string' && op ? op : '(none)'
    const key = Object.prototype.hasOwnProperty.call(own.byOp, name) || Object.keys(own.byOp).length < OWN_OPS_MAX ? name : '(other)'
    own.total++
    own.byOp[key] = (own.byOp[key] ?? 0) + 1
    own.byWhy[why] = (own.byWhy[why] ?? 0) + 1
    own.last = { op: name, why, at: deps.now() }
    deps.log('info', 'gateway: daemon offline answer used', { op: name, why, ...(callerSid ? { callerSid } : {}), total: own.total })
  }

  /**
   * A call the daemon answers with its own away code (offlineHost.handle): counted when this host has
   * a follower for it, handed back by it, linked and allowed to write, or kept here and away.
   */
  function noteOwnOffline(home: string, capability: string, callerSid: string, payload: Record<string, unknown>, handedBack?: boolean): void {
    const why = handedBack ? 'handed_back' : answers(home, callerSid) ? 'follower_linked' : deps.kept?.(home) === true ? 'follower_away' : null
    if (why) noteOwnAnswer(capability === 'tools.call' ? payload.name : capability, why, callerSid)
  }

  /** What noteOwnAnswer counted since this daemon started. */
  function ownAnswers(): { total: number; byOp: Record<string, number>; byWhy: Record<string, number>; last: null | { op: string; why: string; at: number } } {
    return { total: own.total, byOp: { ...own.byOp }, byWhy: { ...own.byWhy }, last: own.last ? { ...own.last } : null }
  }

  function holds(relayId: unknown): boolean {
    return typeof relayId === 'number' && pending.has(relayId)
  }

  /**
   * The follower refused with `leader_answers` a call this daemon handed it while it saw the leader
   * away: its view lags (see the top). True: the call waits a step, then goes to the follower again
   * under the same relayId, or, the leader answering here again by then, is routed afresh (relayed,
   * nothing ran). False, the refusal taken as before: a same-host send, the leader answering here
   * already or the companion leading, nothing to route it on, or the lag budget or the call's time spent.
   */
  function waitOutLag(relayId: number, e: Pending): boolean {
    const home = e.call.home
    const goOn = e.call.fallback ?? e.call.reroute
    if (e.call.online || !goOn || !deps.mayWrite(home, e.call.callerSid) || deps.leaderElsewhere?.(home) === true) return false
    const now = deps.now()
    const lagSince = e.lagSince ?? now
    if (now + LAG_STEP_MS - lagSince > LAG_MAX_MS || e.call.deadline - now - LAG_STEP_MS < LAG_SPARE_MS) return false
    const op = typeof e.call.payload.name === 'string' ? e.call.payload.name : undefined
    if (e.lagSince === undefined) deps.log('info', 'gateway: this host\'s Walnut server does not see the leader away yet; the call goes to it again', { relayId, op })
    lagging.add(relayId)
    deps.setTimer(() => {
      lagging.delete(relayId)
      // As the first hand checks (the twins' handleGatewayLine, routeJob's `again`): a daemon that
      // stops answers it so, and a caller that left is not handed again, nor routed on.
      if (deps.stopping?.() === true) {
        e.respond({ ok: false, error: { code: 'hub_unreachable', message: 'this host\'s Walnut server is shutting down; retry after reconnecting', detail: { stopping: true } } })
        return
      }
      if (e.call.left?.() === true) {
        deps.log('info', 'gateway: a call this host\'s Walnut server refused ends before it is handed again, its caller left', { relayId, op })
        return
      }
      if (!deps.mayWrite(home, e.call.callerSid)) {
        deps.log('info', 'gateway: the leader answers again; a call this host\'s Walnut server refused is routed afresh', { relayId, op })
        goOn()
        return
      }
      // The follower gone, or the write failed: the twin's rules decide, as on any hand-back.
      if (!sendTo(e.call, e.respond, { relayId, lagSince })) goOn()
    }, LAG_STEP_MS)
    return true
  }

  /** The follower's answer: 'ok', or why it was not taken ('stale': nothing waits on it). */
  function settle(ws: S, relayId: number, resp: FollowerGatewayResponse): 'ok' | 'wrong_socket' | 'stale' {
    const e = pending.get(relayId)
    if (!e) return 'stale'
    if (e.ws !== ws) return 'wrong_socket'
    pending.delete(relayId)
    deps.clearTimer(e.timer)
    const code = !resp.ok && resp.error ? resp.error.code : ''
    // `final`: the follower's word stands (a same-host send while the leader answers still goes on).
    // Only while no leader answers here: the Mac back takes what it refused.
    const detail = !resp.ok && resp.error && resp.error.detail && typeof resp.error.detail === 'object' ? resp.error.detail as { final?: unknown; why?: unknown } : undefined
    const final = !e.call.online && detail?.final === true && deps.mayWrite(e.call.home, e.call.callerSid)
    const why = detail?.why
    if (code === 'needs_leader' && why === 'leader_answers' && waitOutLag(relayId, e)) return 'ok'
    // The companion leading: the leader that answers now, asked directly (see the top). Never a call
    // about a task the Mac keeps local (kept-local-calls.ts `task_kept_local`): it waits for the Mac
    // alone, and the companion does not keep host-private tasks out of what it answers.
    const keptLocal = why === 'task_kept_local'
    // Nor a command or a copy on a host, by its op or the `api` route of one (away-host-answers-core.ts
    // hostActsOf): the companion never runs one, so asking it only delays the refusal (2026-12-19:
    // host_exec and host_copy came back "took nothing").
    const acts = e.call.capability === 'tools.call' ? hostActsOf(e.call.payload) : null
    const neverTaken = acts !== null
    if (final && code === 'needs_leader' && !keptLocal && !neverTaken && e.call.fallback && deps.leaderElsewhere?.(e.call.home) === true) {
      askElsewhere(relayId, e, resp)
      return 'ok'
    }
    // The notes, with nobody leading (the leader restarting): the daemon's own path answers from its copy,
    // or, keeping none, waits for the leader within the call's time (daemon-standalone.ts notKeptHere).
    if (final && code === 'needs_leader' && !keptLocal && e.call.fallback && !e.call.noOwnAnswer
      && e.call.capability === 'tools.call' && NOTE_OPS.indexOf(String(e.call.payload.name)) !== -1) {
      deps.log('info', 'gateway: this host\'s Walnut server needs a leader for a note and none leads; the call waits for one', { relayId, op: e.call.payload.name })
      e.call.fallback()
      return 'ok'
    }
    // Nobody leads elsewhere, or a call about a kept-local task (never the companion's): what the
    // daemon's table holds is held for the Mac (holdOptionsOf), anything else's refusal stands. Never a
    // `leader_answers` (the Mac answers: the caller asks it again).
    if (final && code === 'needs_leader' && why !== 'leader_answers' && e.call.fallback && holdFor(relayId, e, keptLocal ? 'kept_local' : 'nobody_leads')) return 'ok'
    if (e.call.fallback && !e.call.noOwnAnswer && FALLS_BACK.indexOf(code) !== -1 && !final) {
      deps.log('info', 'gateway: this host\'s Walnut server handed the call back', { relayId, code, op: e.call.payload.name })
      e.call.fallback()
      return 'ok'
    }
    // The follower's refusal of a command or a copy cannot tell whether a companion leads: said
    // again here, where that is known, so a user with none never reads of one.
    if (acts && final && code === 'needs_leader' && why === HOST_ACTS_WHY && resp.error) {
      const host = typeof (detail as { host?: unknown } | undefined)?.host === 'string' ? (detail as { host: string }).host : null
      e.respond({ ...resp, error: { ...resp.error, message: hostActsWords(acts.op, acts.args, host, deps.leaderElsewhere?.(e.call.home) === true) } })
      return 'ok'
    }
    if (deps.mayWrite(e.call.home, e.call.callerSid) && !e.call.online && deps.leaderElsewhere?.(e.call.home) === true && fillSearch(relayId, e, resp)) return 'ok'
    e.respond(resp)
    return 'ok'
  }

  /**
   * A `search` this host's server answered from a copy that leaves notes, memory or skills out
   * (`partial.why` 'not_kept_here'): the companion's memory lane, which holds them, is asked for the
   * rest, and both lists go back as one (withElsewhere). The companion not answering in time, or with
   * a refusal: this host's answer as it was, which says what it leaves out. False: nothing to fill, or
   * no way to ask, and the caller still waits.
   */
  function fillSearch(relayId: number, e: Pending, here: FollowerGatewayResponse): boolean {
    const args = e.call.payload.args && typeof e.call.payload.args === 'object' ? e.call.payload.args as Record<string, unknown> : {}
    if (e.call.capability !== 'tools.call' || e.call.payload.name !== 'search' || !here.ok || !leavesOut(here.result)) return false
    const timeoutMs = Math.min(deps.attemptMs(e.call.deadline), SEARCH_FILL_MS)
    if (timeoutMs < deps.minRelayMs) return false
    // A read of its own: never under the caller's call id, which the host's server ran already.
    const { callId: _callId, ...payload } = e.call.payload
    const sent = deps.relayElsewhere?.({ ...e.call, payload: { ...payload, args: { ...args, types: 'memory' } } },
      (r) => e.respond(r.ok ? withElsewhere(here, r, args.limit) : here), timeoutMs) === true
    if (sent) deps.log('info', 'gateway: this host\'s search leaves out what its copy does not keep; the cloud companion, which leads, is asked for the rest', { relayId, timeoutMs })
    return sent
  }

  /**
   * A final `needs_leader` while the companion leads: relayed to it. What it does not take, or with
   * no link to it, ends as the follower said, or held for the Mac (holdForLeader). Never the
   * daemon's own away answer, so never counted as one.
   */
  function askElsewhere(relayId: number, e: Pending, refused: FollowerGatewayResponse): void {
    const op = typeof e.call.payload.name === 'string' ? e.call.payload.name : undefined
    const stand = (why: 'not_taken' | 'no_link' | 'no_time', said?: FollowerGatewayResponse) => {
      const cause = said ? takenNotOf(said) : undefined
      if (holdFor(relayId, e, undefined, why, cause)) return
      deps.log('info', 'gateway: this host\'s Walnut server\'s refusal stands', { relayId, op, why, ...cause })
      e.respond(refused)
    }
    // The companion gets what is left of the call's deadline, never a whole hub wait of its own on
    // top of the follower's: the caller hears by its own deadline. None left: nothing is asked.
    // Under a floor nothing is asked (held for the Mac: nothing ran anywhere), as an older companion
    // knows no such limit and would run the call past the moment this host gave up on it.
    const timeoutMs = deps.attemptMs(e.call.deadline)
    if (timeoutMs < deps.minRelayMs) { stand('no_time'); return }
    // "Ask again" for a wait is the companion's own word to the caller, passed as it is: never
    // read as "took nothing", so never this host's refusal in its place and never the hold.
    const askAgain = (r: FollowerGatewayResponse) => op === 'approval_wait' && saysAskAgain(r)
    const sent = deps.relayElsewhere?.(e.call, (r) => (!askAgain(r) && tookNothing(r) ? stand('not_taken', r) : e.respond(r)), timeoutMs) === true
    if (sent) deps.log('info', 'gateway: this host\'s Walnut server needs a leader for the call; asked of the cloud companion, which leads', { relayId, op, timeoutMs })
    else stand('no_link')
  }

  /**
   * Offered to the hold (holdForLeader) and answered by it: true. Its answer is the caller's, held or
   * a hold that failed (a full journal, a brake: logged as what it was). False: it is no call the
   * daemon holds, and the caller still waits for its answer.
   */
  function holdFor(relayId: number, e: Pending, about?: HoldAbout, why?: string, cause?: TakenNot): boolean {
    const held = deps.holdForLeader?.(e.call, about) ?? null
    if (!held) return false
    const op = typeof e.call.payload.name === 'string' ? e.call.payload.name : undefined
    const at = { relayId, op, ...(why ? { why } : {}), ...cause, ...(about ? { about } : {}) }
    if (held.ok) deps.log('info', (held.result as { held?: unknown } | undefined)?.held === true ? 'gateway: a call nobody leading takes now is held for the Mac' : 'gateway: a call nobody leading takes now was answered from what this host did already', at)
    else deps.log('warn', 'gateway: a call nobody leading takes now could not be held for the Mac', { ...at, code: held.error?.code })
    e.respond(held)
    return true
  }

  /** A follower socket closed: what it was sent and never answered ends now. */
  function dropSocket(ws: S): void {
    for (const [relayId, e] of [...pending]) if (e.ws === ws) ended(relayId, 'closed')
  }

  /** A gateway-result's fields as the caller's answer. */
  function responseOf(f: { result?: unknown; error?: unknown; errorCode?: unknown; detail?: unknown; api?: unknown; readOnly?: unknown }): FollowerGatewayResponse {
    if (f.result && typeof f.result === 'object' && !f.error) return { ok: true, result: f.result as Record<string, unknown> }
    const error: NonNullable<FollowerGatewayResponse['error']> = {
      code: typeof f.errorCode === 'string' && f.errorCode ? f.errorCode : 'internal',
      message: typeof f.error === 'string' && f.error ? f.error : 'gateway request failed',
      ...(f.api !== undefined ? { api: f.api } : {}),
      // A lost read, as this host's server names it (capability-router.ts lostSelfCallError).
      ...(f.readOnly === true ? { readOnly: true } : {}),
    }
    if (f.detail !== undefined) {
      error.detail = f.detail
      const ra = f.detail && typeof f.detail === 'object' ? (f.detail as { retryAfterMs?: unknown }).retryAfterMs : undefined
      if (typeof ra === 'number') error.retryAfterMs = ra
    }
    return { ok: false, error }
  }

  return { answers, answersOnline, handOff, routeJob, holds, settle, dropSocket, responseOf, noteOwnAnswer, noteOwnOffline, ownAnswers, pendingCount: () => pending.size + lagging.size }
}
