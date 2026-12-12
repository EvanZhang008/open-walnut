/**
 * GET /api/v1/op-calls/:id: what one op call did, by the id its caller's client chose
 * (src/lib/op-call-id.ts). The read behind `op_result`, for a caller whose answer did
 * not come back (`hub_timeout`, its own timeout).
 *
 *   { call_id, state, op?, started_at?, ended_at?, ok?, message?, result?, repeats?, writes[] }
 *
 * `state`:
 *   running  the call runs now (in this server), or one of its writes has not answered yet;
 *   done     it ended; `ok` and `result` (or `message`) are the answer it would have given;
 *   lost     its own write to this server's API got no answer; `writes` says what applied,
 *            and a re-run with the same id applies nothing twice;
 *   applied  this server no longer holds the call (a restart, a day later) but holds its
 *            writes, each with its answer;
 *   cut      this server no longer holds the call, and a write of it was still running when a
 *            server stopped (`writes[].outcome: "cut"`, offline-merge/ledger.ts markOpsCutByStop):
 *            it may have applied in part, in full or not at all, and a copy under its id is refused;
 *   unknown  nothing of it here: it never reached this server, or it only read, or it ran
 *            more than the ledger keeps. Nothing it would write was applied by this server run.
 *            `held_since`: every call that reached this server since then is still held, so one sent
 *            later never ran here; one sent before it may have run on an earlier run of the server.
 *
 * `resend_ids: true` (every answer): this server keeps the job ids it sent (core/hosts/host-exec-sent-ids.ts), so a
 * client may send a host_exec under its own job_id again to it after a restart (providers/lost-call-follow.ts).
 *
 * A call that went out under its caller's own run id (`own_run_id: true`, `job_id`): its write carried no op id, so
 * there is no `writes_sent` for it; the run is the host's to tell (host_exec_read with that job_id), and the same call
 * with the same job_id answers it again.
 *
 * `writes_sent` / `writes_unanswered` (a call held here): the writes it sent to this server's API,
 * and how many of them have no answer kept (running, freed while running, or a status a retry may
 * change). A client sends a lost call again by itself only when none is unanswered.
 *
 * The answer (`result`, `message`, each write's `answer`) goes only to the session that made
 * the call; another reader sees where it stands. An answer holding a secret, or too large, was
 * never kept (`not_kept`): a re-run under the same id gets it again through the route's checks.
 *
 * A task_send held as a note that asks nothing (`delivery: "held"`) also says where that note
 * stands now, `held_note: { message_id, state, at?, why?, row?, sender_told? }`
 * (core/sessions/held-notices.ts): waiting to ride its target's next message, delivered (it rode
 * one), dropped (and why), or unknown (this server holds no record of it: held over 7 days ago, or
 * by an older version). `sender_told`: whether its sender was told it still waits or was dropped
 * (when, or why not yet: that notice still waits for the sender, or no live session took it).
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { WALNUT_HOME } from '../../constants.js'
import { isCallId } from '../../lib/op-call-id.js'
import { sendV1Error as sendError } from './v1-control-relay.js'

export const opCallsV1Router = Router()

/** A stored answer body, parsed when it is JSON. */
function bodyOf(body: string | undefined, contentType: string | undefined): unknown {
  if (body === undefined) return undefined
  if (contentType?.includes('json') || /^[[{]/.test(body.trim())) {
    try { return JSON.parse(body) } catch { /* not JSON after all */ }
  }
  return body
}

type HeldNote = Awaited<ReturnType<typeof import('../../core/sessions/held-notices.js').heldNoteState>>

/** The first answer that held a note (`delivery: "held"` with its message id), read for where it stands now. */
async function heldNoteOf(answers: unknown[]): Promise<HeldNote | null> {
  for (const a of answers) {
    const b = a && typeof a === 'object' ? a as { delivery?: unknown; messageId?: unknown } : null
    if (b?.delivery !== 'held' || typeof b.messageId !== 'string') continue
    const { heldNoteState } = await import('../../core/sessions/held-notices.js')
    return heldNoteState(b.messageId)
  }
  return null
}

opCallsV1Router.get('/op-calls/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id ?? '')
    if (!isCallId(id)) {
      sendError(res, 400, 'bad_request', 'Invalid call id (oc-…, as a Walnut client printed it)')
      return
    }
    const [{ opCallOf, answerLost, unansweredWrites, callsHeldSince }, { writesOfCall }] = await Promise.all([
      import('../../ops/op-calls.js'), import('../../core/offline-merge/ledger.js'),
    ])
    const call = opCallOf(id)
    // The answer goes only to the session that made the call (when it was one): an id seen
    // in another session's output reads where the call stands, never what it answered.
    const raw = req.headers['x-walnut-caller-sid']
    const reader = (Array.isArray(raw) ? raw[0] : raw ?? '').trim()
    const answers = !call?.callerSid || call.callerSid === reader
    const ledgerWrites = writesOfCall(WALNUT_HOME, id)
    const bodies = ledgerWrites.map((w) => (w.entry ? bodyOf(w.entry.body, w.entry.contentType) : undefined))
    const writes = ledgerWrites.map((w, i) => ({
      route: w.entry?.route,
      state: w.state,
      opId: w.opId,
      ...(w.entry ? {
        status: w.entry.status,
        outcome: w.entry.outcome,
        at: new Date(w.entry.appliedAt).toISOString(),
        ...(answers && w.entry.body !== undefined ? { answer: bodies[i] } : {}),
      } : {}),
    }))
    const writeRunning = writes.some((w) => w.state === 'running')
    // Where a held note stands now, read from the answer that held it (the call's own, else its
    // write's); another reader sees only its state, not where it went.
    const heldNote = await heldNoteOf([call?.outcome?.ok ? call.outcome.result : undefined, ...bodies])
    const shown = heldNote && !answers ? { message_id: heldNote.message_id, state: heldNote.state, ...(heldNote.at ? { at: heldNote.at } : {}) } : heldNote
    const note = shown ? { held_note: shown } : {}
    if (call) {
      const o = call.outcome
      const state = writeRunning || call.endedAt === undefined ? 'running' : o && answerLost(o) ? 'lost' : 'done'
      res.json({
        call_id: id,
        state,
        op: call.op,
        started_at: new Date(call.startedAt).toISOString(),
        ...(call.endedAt !== undefined ? { ended_at: new Date(call.endedAt).toISOString() } : {}),
        ...(o ? { ok: o.ok } : {}),
        ...(answers && o && o.ok ? { result: o.result } : {}),
        ...(answers && o && !o.ok ? { message: o.message, ...(o.result !== undefined ? { result: o.result } : {}) } : {}),
        ...(call.notKept ? { not_kept: call.notKept } : {}),
        ...(answers ? {} : { answer_withheld: 'the answer goes only to the session that made the call' }),
        repeats: call.repeats,
        writes,
        // How many writes it sent have no answer kept (running, freed while running, or a status a
        // retry may change): a client sends a lost call again on its own only at 0.
        ...(call.runId ? { own_run_id: true, job_id: call.runId } : call.sentWrites ? { writes_sent: call.sentWrites.length, writes_unanswered: unansweredWrites(call.sentWrites, ledgerWrites) } : {}),
        resend_ids: true,
        ...note,
      })
      return
    }
    // Nothing of it here: a call that left after `held_since` never reached this server.
    // A write a stop cut has no answer: never read as applied.
    const state = writeRunning ? 'running' : writes.some((w) => w.outcome === 'cut') ? 'cut' : writes.length ? 'applied' : 'unknown'
    res.json({ call_id: id, state, writes, ...(state === 'unknown' ? { held_since: new Date(callsHeldSince()).toISOString() } : {}), resend_ids: true, ...note })
  } catch (err) {
    next(err)
  }
})
