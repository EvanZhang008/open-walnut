/**
 * A Walnut call whose answer did not come back (`hub_timeout`): what it did, read with op_result
 * by its call id (src/lib/op-call-id.ts), and, when that is safe, the same call sent again under
 * that id, once, within what is left of the caller's wait (recoverLostCall, the one rule).
 *
 * The resend is what the lost-call lines tell a model to do by hand ("send the same call with its
 * id; it runs at most once"), done for it. A copy under the same id runs again with every write it
 * makes answered by the applied-ops ledger instead of applied twice (src/ops/op-calls.ts runOnce,
 * src/web/middleware/op-id.ts), but only a write the ledger holds an answer for. So it goes only
 * when nothing of the call can apply twice:
 *  - the op only reads, as the server names it (its catalog's `readonly` row, or `readOnly` on the
 *    lost answer itself, gateway-core.ts GatewayError): running it again changes nothing;
 *  - op_result says `lost` with `writes_sent: 0` (and so none unanswered): it wrote nothing, so
 *    running it again writes nothing twice. A call that wrote is never sent again, even with every
 *    write answered: a re-run reads the state its first run changed and may take another branch,
 *    whose write has another op id and applies (review, 2026-11-29); its loss is told as before;
 *  - op_result says `unknown` with `held_since` earlier than the call left (less RESEND_SKEW_MS for
 *    another host's clock): every call that reached that server since then is held, so this one
 *    never ran there.
 *  - the call is a write its caller made idempotent by its own run id (host_exec under its `job_id`,
 *    host-exec-run-id.ts idempotentByRunId) and op_result says it ended with no answer kept, `lost`
 *    with any writes or `unknown` with a `held_since` (a later one: the server restarted under the call; never
 *    one that names none, an older server): a copy under the same call id and `job_id`
 *    answers the run the first one started (the server answers a repeated id with the run it has;
 *    after a restart the target daemon refuses a duplicate id, `job_exists`, and the server reads
 *    that run), never a second run. Only when op_result's answer says `resend_ids: true` (this server keeps
 *    the ids it sent): an older server does not say it, and the loss is told as before. 2026-12-05: three host_exec calls came back hub_timeout, one
 *    after op_result said `lost` with a write sent, with 51 s of their wait left. Never a host_copy:
 *    its copy id lives in the server's memory only.
 * Nothing else: not `running`, not `applied` (a restart forgot the call, and which of its writes were
 * sent), and never on a server that does not say so (an older one, which has neither field). A
 * re-run the caller named by id is never followed.
 *
 * 2026-11-28: a task_update and a trigger_delete sent in a dark wake came back hub_timeout at the
 * next one; op_result said `lost`, and the model's own resend under the id answered "applied" from
 * the ledger. That first rule resent only a call this machine slept under. 2026-12-04: calls came
 * back hub_timeout on an awake machine while a deploy's build starved the server (its own call to
 * its API gave up at 10 s), reads among them, and none was sent again. Whether the machine slept
 * says nothing about whether a copy applies twice; the server's word above does. So the sleep is
 * only noted now, and still grants the copy a whole wait (resendWaitMs).
 *
 * A read goes again after a pause of 1 to 2 s with jitter, its wait_ms less what was spent. Worst
 * case for one lost call: two sends of it by this client (each run at most once per server run, by
 * the relay's dedupe), within the caller's wait for a read; a write's follow adds LOST_FOLLOW_MS
 * at most (the CLI stops following when op_result itself gets no answer).
 *
 * Used by the session's MCP server (walnut-mcp-stdio.ts), the `walnut` CLI (wn-cli.ts), and the
 * Mac's own CLI and MCP server, which run ops in their process (ops/restart-ride.ts).
 * Ratchet: tests/providers/lost-call-decision-ratchet.test.ts (every op, every hub_timeout producer).
 */
import { GATEWAY_MIN_RELAY_MS, type GatewayResponse } from './gateway-core.js'
import { gatewayEnded } from './host-exec-run-id.js'
import { armAwake, awakeSinceMs, awakeStopwatch, sleptSince, type AwakeMark } from '../lib/awake-deadline.js'

/**
 * How long a call whose answer did not come back is followed through op_result before it reads as
 * lost, counted awake. 2026-11-20: brief_write took 9 to 18 s on a busy Mac, past the gateway's
 * 10 s, and came back as a failure although the write went through; read on, it answers what the
 * call really did.
 */
export const LOST_FOLLOW_MS = 30_000
const LOST_POLL_MS = 1_000
/** While op_result says `unknown`, it is read again at LOST_POLL_MS, doubling up to this. */
export const LOST_UNKNOWN_POLL_MAX_MS = 4_000
/** The last read of a follow starts this long before its end, so it lands there and still has time to be answered. */
export const LOST_LAST_READ_MS = 1_000

/** How far another host's clock may be off when `held_since` is judged against when a call left. */
export const RESEND_SKEW_MS = 10_000

export type LostRead =
  /** The call ended: what it answered. */
  | { kind: 'done'; resp: GatewayResponse }
  /** It ended with no answer kept (`lost`), or the server holds nothing of it (`unknown`), with what it said. */
  | { kind: 'ended'; state: 'lost' | 'unknown'; sent?: number; unanswered?: number; heldSince?: number; resendIds?: true }
  /** The server restarted under it, and its record of the call's writes says what they did (op-calls-v1.ts `applied`, `cut`). */
  | { kind: 'kept'; state: 'applied' | 'cut'; writes: KeptWrite[] }
  /** Still running at the end of the follow, forgotten by a restart, its answer not ours to read, or no answer to the read. */
  | null

/** One write of a call as the applied-ops ledger kept it: `status` when it answered, none when a stop cut it. */
export interface KeptWrite { route: string; status?: number }

/**
 * What the caller of a call a restart cut short is told: which of its writes were answered and which
 * did not end, so it knows what was done and what to look at. Never "send it again": a write that
 * applied stands, and one that was cut is refused under its id (web/middleware/op-id.ts).
 */
export function keptWords(name: string, callId: string, state: 'applied' | 'cut', writes: readonly KeptWrite[]): string {
  const answered = writes.filter((w) => w.status !== undefined)
  const cut = writes.filter((w) => w.status === undefined)
  const said = (status: number) => (status < 400 ? 'done' : status < 500 ? 'refused, so not done' : 'it failed, and may have done a part')
  const list = answered.map((w) => `${w.route} answered ${w.status} (${said(w.status!)})`).join('; ')
  const read = `op_result {"call_id":"${callId}"} reads it again.`
  if (state === 'applied') {
    return `Walnut restarted before ${name} could answer, and its record says what the call did: ${list}. Do not send it again. A write not named here may have run too (one that failed is not kept): look at the thing itself (the page, the task, the file) before you do any part of it as a new call. ${read}`
  }
  return `Walnut stopped while ${name} was running: ${cut.map((w) => w.route).join('; ') || 'a write of it'} had not ended, so it may have happened in full, in part or not at all.${list ? ` Before it: ${list}.` : ''} Look at the thing itself first (the page, the task, the file). This call's id is refused from now on, so it can never run twice; send it as a new call only when the look shows it did not happen. ${read}`
}

export interface LostFollowDeps {
  /** One op_result read of `callId`, answered within `ms`; throws when nothing answered. */
  read: (callId: string, ms: number) => Promise<GatewayResponse>
  followMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  /** An op_result read that itself got no answer ends the follow (the CLI: its own wait is spent by then). */
  stopOnNoAnswer?: boolean
  /**
   * An `unknown` read ends the follow at once when this says so (recoverLostCall: the call would be
   * sent again now). Otherwise op_result is read again within the follow: the relay may still be on
   * its way to the server.
   */
  unknownEnds?: (read: LostEnded) => boolean | Promise<boolean>
}

/** A follow that ended with no answer kept. */
export type LostEnded = Extract<NonNullable<LostRead>, { kind: 'ended' }>

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * What a call whose answer was lost did, read with op_result until it ended or the follow ran its time.
 *
 * `unknown` (the server holds nothing of it) is not the end while the call may still reach that
 * server: a relay can sit on a stalled link to it for many seconds after its caller was told
 * hub_timeout. 2026-12-17 03:09Z: op_result said `unknown` at once, the follow ended there, and the
 * Mac ran the task_send 8.6 s later. So an `unknown` is read again (LOST_POLL_MS, doubling up to
 * LOST_UNKNOWN_POLL_MAX_MS) within the follow, unless `unknownEnds` says it ends now; a follow that
 * runs out on it answers that `unknown`.
 */
export async function followLostCall(callId: string, deps: LostFollowDeps): Promise<LostRead> {
  const followMs = deps.followMs ?? LOST_FOLLOW_MS
  const pollMs = deps.pollMs ?? LOST_POLL_MS
  const sleep = deps.sleep ?? pause
  const waited = awakeStopwatch()
  let unknownPollMs = pollMs
  // The last answer that counts at the follow's end: an `unknown`, or nothing (still running).
  let last: LostRead = null
  for (;;) {
    let read: GatewayResponse | null = null
    // A read ends within what is left of the follow, and waits for a server only inside it.
    try { read = await deps.read(callId, Math.max(1, followMs - waited.ms())) } catch { /* the daemon away: read as lost */ }
    if (!read) return last
    let nextPollMs = pollMs
    if (read.ok) {
      const b = (read.result ?? {}) as { state?: unknown; ok?: unknown; result?: unknown; message?: unknown; answer_withheld?: unknown; writes_sent?: unknown; writes_unanswered?: unknown; held_since?: unknown; resend_ids?: unknown }
      // Its answer is not ours to read: only where it stands.
      if (b.answer_withheld) return null
      if (b.state === 'done' && b.ok === true) return { kind: 'done', resp: { ok: true, result: (b.result !== undefined ? b.result : read.result) as Record<string, unknown> } }
      if (b.state === 'done' && b.ok === false) {
        return { kind: 'done', resp: { ok: false, error: { code: 'internal', message: typeof b.message === 'string' && b.message ? b.message : 'the call ran and failed' } } }
      }
      // `resend_ids`: this server keeps the job ids it sent, so a host_exec under its own job_id may go to it again.
      const keeps = b.resend_ids === true ? { resendIds: true as const } : {}
      if (b.state === 'lost') return { kind: 'ended', state: 'lost', ...keeps, ...(typeof b.writes_sent === 'number' ? { sent: b.writes_sent } : {}), ...(typeof b.writes_unanswered === 'number' ? { unanswered: b.writes_unanswered } : {}) }
      if (b.state === 'unknown') {
        const at = typeof b.held_since === 'string' ? Date.parse(b.held_since) : NaN
        const unknown: LostEnded = { kind: 'ended', state: 'unknown', ...keeps, ...(Number.isFinite(at) ? { heldSince: at } : {}) }
        if (await deps.unknownEnds?.(unknown)) return unknown
        last = unknown
        nextPollMs = unknownPollMs
        unknownPollMs = Math.min(unknownPollMs * 2, Math.max(pollMs, LOST_UNKNOWN_POLL_MAX_MS))
      } else if (b.state === 'running') last = null
      else if (b.state === 'applied' || b.state === 'cut') return { kind: 'kept', state: b.state, writes: keptWritesOf((b as { writes?: unknown }).writes) }
      else return null
    } else if (read.error.code !== 'hub_timeout' || deps.stopOnNoAnswer) return last
    // The last pause is cut to what is left, so the last read lands at the follow's end, not up to a pause before it.
    const roomMs = followMs - waited.ms() - Math.min(pollMs, LOST_LAST_READ_MS)
    if (roomMs <= 0) return last
    await sleep(Math.min(nextPollMs, roomMs))
  }
}

/** The rows of an op_result's `writes`, read leniently: a row that names no route is left out. */
function keptWritesOf(rows: unknown): KeptWrite[] {
  return (Array.isArray(rows) ? rows : []).flatMap((r: { route?: unknown; status?: unknown; outcome?: unknown } | null) =>
    typeof r?.route === 'string' && r.route
      ? [{ route: r.route, ...(typeof r.status === 'number' && r.outcome !== 'cut' ? { status: r.status } : {}) }]
      : [])
}

/** The server says a copy of the call under its id applies nothing twice (the header's two cases). */
export function resendIsSafe(read: LostRead, startedAt: AwakeMark): boolean {
  if (read?.kind !== 'ended') return false
  if (read.state === 'lost') return read.sent === 0 && read.unanswered === 0
  return read.heldSince !== undefined && read.heldSince < startedAt.wall - RESEND_SKEW_MS
}

/** Less than this left of the caller's wait, a lost call is not sent again: the daemon grants no shorter relay. */
export const LOST_RESEND_MIN_MS = GATEWAY_MIN_RELAY_MS

/**
 * How long the copy may wait: what is left of the caller's wait, counted awake. A call this machine
 * slept under gets a whole wait again, as it always did: its caller slept with it.
 */
export function resendWaitMs(startedAt: AwakeMark, waitMs: number, slept = sleptSince(startedAt)): number {
  return slept ? waitMs : Math.max(0, waitMs - awakeSinceMs(startedAt))
}

/** How long a server may take to say whether an op only reads (LostCallInput.isRead): what is left of the wait, within these. */
const LOST_ROW_MIN_MS = 5_000
const LOST_ROW_MAX_MS = 20_000

/** What a follow may run past the caller's wait, so one op_result read still fits. */
export const LOST_FOLLOW_GRACE_MS = 10_000

/**
 * A follow bounded by what is left of the caller's wait plus LOST_FOLLOW_GRACE_MS, never past
 * LOST_FOLLOW_MS. `serverStopped` (brokeAfterSend) lifts that cap: the next server may take most of the
 * wait to come (62 s on a busy host, 2026-12-24), and a read of op_result ends at once where none is
 * coming (no fresh restart mark), so nothing waits here for nobody. The host CLI's: a CLI that waited 90 s and then followed 30 s more reached a Bash
 * tool's 120 s limit and was stopped before it printed the call id (2026-12-04 review).
 */
export function followWithinWaitMs(startedAt: AwakeMark, waitMs: number, serverStopped = false): number {
  const left = resendWaitMs(startedAt, waitMs) + LOST_FOLLOW_GRACE_MS
  return serverStopped ? left : Math.min(LOST_FOLLOW_MS, left)
}

/** What made a resend safe: the op only reads, op_result says nothing of the call can apply twice, or its caller's own run id makes a second run impossible. */
export type ResendWhy = 'read' | 'nothing_applied' | 'own_run_id'

/** How the one rule ended a lost call: what op_result read it answered, or the answer of its copy. */
export type LostCallEnd =
  | { kind: 'answered'; resp: GatewayResponse }
  | { kind: 'resent'; resp: GatewayResponse; why: ResendWhy; slept: boolean }
  /** Not sent again: a restart cut it, and the server's record says what its writes did (keptWords). */
  | { kind: 'kept'; state: 'applied' | 'cut'; writes: KeptWrite[] }

export interface LostCallInput extends LostFollowDeps {
  callId: string
  /** When the call went out (callStarted). */
  startedAt: AwakeMark
  /** The caller named the id itself (a re-run): never followed, never sent again. */
  rerun: boolean
  /** The server names the op read-only (its catalog's row, or the lost answer's `readOnly`). */
  readOnly: boolean
  /**
   * For a client that does not know (the CLI holds no catalog, and a broken socket named nothing):
   * whether the op only reads. Asked once, when op_result first answers that nothing of the call is kept:
   * a server is there to say it, and a read goes again then, wherever its first send may still be. It
   * gets `timeoutMs`: a server that just started may be slow to say (LOST_ROW_MAX_MS).
   */
  isRead?: (timeoutMs: number) => Promise<boolean>
  /** A write its caller made idempotent by its own run id (idempotentByRunId on the call's name and arguments). */
  idempotent?: boolean
  /** How long the caller waits for the call in all (its gateway wait). */
  waitMs: number
  /**
   * The same call under its own id, waiting at most `leftMs`, `spentMs` of the caller's wait gone. A
   * read's wait_ms is cut by what was spent (ops/wait-args.ts argsWithWaitLeft); any other call goes
   * exactly as it went, so the server matches it to its call id.
   */
  resend: (leftMs: number, spentMs: number) => Promise<GatewayResponse>
  /** Before a read goes again (tests): READ_RESEND_PAUSE_MS and its jitter. */
  pauseMs?: () => number
  /** One line for this process's log, never the model's answer. */
  note?: (line: string) => void
  /**
   * The process manager's word with the lost answer (`detail.relayOnLink`, gatewayRelayOnLinkOf):
   * false when the relay's last attempt is on no open link, so nothing of it can reach the server
   * any more and an `unknown` is final. Absent (an older one, or a call run in this process): not known.
   */
  relayOnLink?: boolean
}

/** The lost answer's `detail.relayOnLink`: only a boolean counts. */
export function gatewayRelayOnLinkOf(resp: GatewayResponse): boolean | undefined {
  const v = resp.ok ? undefined : (resp.error.detail as { relayOnLink?: unknown } | undefined)?.relayOnLink
  return typeof v === 'boolean' ? v : undefined
}

/**
 * What a call gets when this host's Walnut stopped under it with no word (brokeAfterSend): a lost
 * answer. Where the gateway itself ended (gatewayEnded), the relay went with that process and nobody
 * sends it again, so an `unknown` ends the follow. Said here because a deploy hands over: the next
 * server runs, and counts its `held_since`, a second or so before the old one stops, so a call sent in
 * between left after `held_since` and still never reaches it. 2026-12-25 17:55:58Z and 12-26
 * 05:01:38Z: two reads sent there were taken for calls still on their way, followed for their whole
 * 90 s and failed, never sent again. (Bytes a dying manager had put on a stalled link could still be
 * read later; the caller is told "it may have run" and the read that finds out, so it never hears "no".)
 */
export function stoppedUnderCall(err: unknown, message: string): GatewayResponse {
  return { ok: false, error: { code: 'hub_timeout', message, ...(gatewayEnded(err) ? { detail: RELAY_GONE } : {}) } }
}
/** The `detail` of a lost answer whose relay nobody holds any more. */
const RELAY_GONE = { relayOnLink: false } as const

/** A lost answer's `detail` as its caller is shown it: what the relay said to the rule above is no answer of the op's. */
export function lostDetailShown(detail: unknown): unknown {
  if (!detail || typeof detail !== 'object' || !('relayOnLink' in detail)) return detail
  const { relayOnLink: _said, ...rest } = detail as Record<string, unknown>
  return Object.keys(rest).length > 0 ? rest : undefined
}

const RESEND_REASON: Record<ResendWhy, string> = {
  read: 'it only reads',
  nothing_applied: 'op_result says nothing of it applied',
  own_run_id: 'its own run id makes a second run impossible',
}

/**
 * The one rule for a call whose answer was lost (`hub_timeout`), for the MCP server and the CLI.
 * A read is sent again at once under its id: running it twice changes nothing, and op_result holds
 * no read. Any other call is followed through op_result: its answer when it ended, else sent again
 * only when resendIsSafe, or, for a write its caller made idempotent by its own run id, whenever op_result
 * says it ended with no answer kept. Either way once, and only with LOST_RESEND_MIN_MS of the caller's wait
 * left (resendWaitMs). Awake or across a sleep alike: the sleep is only why the loss came, noted.
 * `kept`: the server restarted under it and still holds what its writes did, which the caller is told.
 * Null: the loss is told as before.
 */
export async function recoverLostCall(c: LostCallInput): Promise<LostCallEnd | null> {
  if (c.rerun) return null
  const slept = sleptSince(c.startedAt)
  let why: ResendWhy = 'read'
  if (!c.readOnly) {
    // `slept` is the one reading the resend below uses too.
    const roomMs = () => resendWaitMs(c.startedAt, c.waitMs, slept) - LOST_RESEND_MIN_MS
    let asked: Promise<boolean> | undefined
    const isRead = async (): Promise<boolean> => (c.isRead && roomMs() >= 0 ? (asked ??= c.isRead(Math.min(LOST_ROW_MAX_MS, Math.max(LOST_ROW_MIN_MS, roomMs())))) : false)
    // An `unknown` ends the follow when the call can no longer reach that server run, or would go again now.
    const read = await followLostCall(c.callId, { ...c, unknownEnds: async (r) => !mayStillLand(r, c) || (roomMs() >= 0 && (writeResendWhy(r, c) !== null || await isRead())) })
    if (read?.kind === 'done') return { kind: 'answered', resp: read.resp }
    if (read?.kind === 'kept') return read.writes.length > 0 ? read : null
    const writeWhy = writeResendWhy(read, c)
    if (writeWhy) why = writeWhy
    else if (read?.kind !== 'ended' || !(await isRead())) return null
  } else if (resendWaitMs(c.startedAt, c.waitMs, slept) >= LOST_RESEND_MIN_MS) {
    // A moment first, spread: the reads a starved server lost together do not all come back at once.
    await (c.sleep ?? pause)((c.pauseMs ?? readResendPauseMs)())
  }
  const leftMs = resendWaitMs(c.startedAt, c.waitMs, slept)
  if (leftMs < LOST_RESEND_MIN_MS) return null
  c.note?.(`a lost call sent again under its id ${c.callId} (${RESEND_REASON[why]}; ${slept ? 'the machine slept under it' : 'awake'}; waits ${Math.round(leftMs / 1000)}s)`)
  try { return { kind: 'resent', resp: await c.resend(leftMs, c.waitMs - leftMs), why, slept } } catch { return null }
}

/**
 * An `unknown` call may still reach the server that answered it: its relay's last attempt is on an
 * open link (`relayOnLink`, not false), and that server run held every call since before this one
 * left (`held_since` earlier), so the relay, if it is still on its way (a link that stalled under it),
 * goes to this run. Each read judges it again: once `held_since` is later than the call left, the
 * run the relay went to is gone (a host sends a write again only to the run it first went to), and
 * the follow ends. With no `held_since` (an older server) nothing says, and it ends as it always did.
 */
function mayStillLand(read: LostEnded, c: Pick<LostCallInput, 'startedAt' | 'relayOnLink'>): boolean {
  return c.relayOnLink !== false && read.heldSince !== undefined && read.heldSince <= c.startedAt.wall
}

/**
 * Why a lost write may go again after its follow, or null. Nothing of it can apply twice
 * (resendIsSafe), or, for a write its caller made idempotent by its own run id, any ended read: its
 * own id answers the run it started, but only from a server that says it keeps run ids (op_result's
 * `resend_ids`): one rolled back to a build without them would start the run again.
 */
function writeResendWhy(read: LostRead, c: Pick<LostCallInput, 'startedAt' | 'idempotent'>): ResendWhy | null {
  if (resendIsSafe(read, c.startedAt)) return 'nothing_applied'
  if (c.idempotent && read?.kind === 'ended' && read.resendIds === true && (read.state === 'lost' || read.heldSince !== undefined)) return 'own_run_id'
  return null
}

/** Before a lost read goes again: this, and up to as much again at random. */
export const READ_RESEND_PAUSE_MS = 1_000
const readResendPauseMs = (): number => READ_RESEND_PAUSE_MS + Math.floor(Math.random() * READ_RESEND_PAUSE_MS)

/** When a call goes out: what recoverLostCall measures its wait and a sleep from. */
export function callStarted(): AwakeMark {
  return armAwake()
}
