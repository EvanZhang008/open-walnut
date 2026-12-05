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
import { armAwake, awakeSinceMs, awakeStopwatch, sleptSince, type AwakeMark } from '../lib/awake-deadline.js'

/**
 * How long a call whose answer did not come back is followed through op_result before it reads as
 * lost, counted awake. 2026-11-20: brief_write took 9 to 18 s on a busy Mac, past the gateway's
 * 10 s, and came back as a failure although the write went through; read on, it answers what the
 * call really did.
 */
export const LOST_FOLLOW_MS = 30_000
const LOST_POLL_MS = 1_000

/** How far another host's clock may be off when `held_since` is judged against when a call left. */
export const RESEND_SKEW_MS = 10_000

export type LostRead =
  /** The call ended: what it answered. */
  | { kind: 'done'; resp: GatewayResponse }
  /** It ended with no answer kept (`lost`), or the server holds nothing of it (`unknown`), with what it said. */
  | { kind: 'ended'; state: 'lost' | 'unknown'; sent?: number; unanswered?: number; heldSince?: number; resendIds?: true }
  /** Still running at the end of the follow, forgotten by a restart, its answer not ours to read, or no answer to the read. */
  | null

export interface LostFollowDeps {
  /** One op_result read of `callId`, answered within `ms`; throws when nothing answered. */
  read: (callId: string, ms: number) => Promise<GatewayResponse>
  followMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  /** An op_result read that itself got no answer ends the follow (the CLI: its own wait is spent by then). */
  stopOnNoAnswer?: boolean
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** What a call whose answer was lost did, read with op_result until it ended or the follow ran its time. */
export async function followLostCall(callId: string, deps: LostFollowDeps): Promise<LostRead> {
  const followMs = deps.followMs ?? LOST_FOLLOW_MS
  const pollMs = deps.pollMs ?? LOST_POLL_MS
  const sleep = deps.sleep ?? pause
  const waited = awakeStopwatch()
  for (;;) {
    let read: GatewayResponse | null = null
    // A read ends within what is left of the follow, and waits for a server only inside it.
    try { read = await deps.read(callId, Math.max(1, followMs - waited.ms())) } catch { /* the daemon away: read as lost */ }
    if (!read) return null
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
        return { kind: 'ended', state: 'unknown', ...keeps, ...(Number.isFinite(at) ? { heldSince: at } : {}) }
      }
      if (b.state !== 'running') return null
    } else if (read.error.code !== 'hub_timeout' || deps.stopOnNoAnswer) return null
    if (waited.ms() + pollMs > followMs) return null
    await sleep(pollMs)
  }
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

/** What a follow may run past the caller's wait, so one op_result read still fits. */
export const LOST_FOLLOW_GRACE_MS = 10_000

/**
 * A follow bounded by what is left of the caller's wait plus LOST_FOLLOW_GRACE_MS, never past
 * LOST_FOLLOW_MS. The host CLI's: a CLI that waited 90 s and then followed 30 s more reached a Bash
 * tool's 120 s limit and was stopped before it printed the call id (2026-12-04 review).
 */
export function followWithinWaitMs(startedAt: AwakeMark, waitMs: number): number {
  return Math.min(LOST_FOLLOW_MS, resendWaitMs(startedAt, waitMs) + LOST_FOLLOW_GRACE_MS)
}

/** What made a resend safe: the op only reads, op_result says nothing of the call can apply twice, or its caller's own run id makes a second run impossible. */
export type ResendWhy = 'read' | 'nothing_applied' | 'own_run_id'

/** How the one rule ended a lost call: what op_result read it answered, or the answer of its copy. */
export type LostCallEnd =
  | { kind: 'answered'; resp: GatewayResponse }
  | { kind: 'resent'; resp: GatewayResponse; why: ResendWhy; slept: boolean }

export interface LostCallInput extends LostFollowDeps {
  callId: string
  /** When the call went out (callStarted). */
  startedAt: AwakeMark
  /** The caller named the id itself (a re-run): never followed, never sent again. */
  rerun: boolean
  /** The server names the op read-only (its catalog's row, or the lost answer's `readOnly`). */
  readOnly: boolean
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
 * Null: the loss is told as before.
 */
export async function recoverLostCall(c: LostCallInput): Promise<LostCallEnd | null> {
  if (c.rerun) return null
  const slept = sleptSince(c.startedAt)
  let why: ResendWhy = 'read'
  if (!c.readOnly) {
    const read = await followLostCall(c.callId, c)
    if (read?.kind === 'done') return { kind: 'answered', resp: read.resp }
    // An idempotent write also goes after any ended read: its own id answers the run it started.
    if (resendIsSafe(read, c.startedAt)) why = 'nothing_applied'
    // ...but only to a server that says it keeps run ids (op_result's `resend_ids`): one rolled back to a build
    // without them would start the run again, so its loss is told as before.
    else if (c.idempotent && read?.kind === 'ended' && read.resendIds === true && (read.state === 'lost' || read.heldSince !== undefined)) why = 'own_run_id'
    else return null
  } else if (resendWaitMs(c.startedAt, c.waitMs, slept) >= LOST_RESEND_MIN_MS) {
    // A moment first, spread: the reads a starved server lost together do not all come back at once.
    await (c.sleep ?? pause)((c.pauseMs ?? readResendPauseMs)())
  }
  const leftMs = resendWaitMs(c.startedAt, c.waitMs, slept)
  if (leftMs < LOST_RESEND_MIN_MS) return null
  c.note?.(`a lost call sent again under its id ${c.callId} (${RESEND_REASON[why]}; ${slept ? 'the machine slept under it' : 'awake'}; waits ${Math.round(leftMs / 1000)}s)`)
  try { return { kind: 'resent', resp: await c.resend(leftMs, c.waitMs - leftMs), why, slept } } catch { return null }
}

/** Before a lost read goes again: this, and up to as much again at random. */
export const READ_RESEND_PAUSE_MS = 1_000
const readResendPauseMs = (): number => READ_RESEND_PAUSE_MS + Math.floor(Math.random() * READ_RESEND_PAUSE_MS)

/** When a call goes out: what recoverLostCall measures its wait and a sleep from. */
export function callStarted(): AwakeMark {
  return armAwake()
}
