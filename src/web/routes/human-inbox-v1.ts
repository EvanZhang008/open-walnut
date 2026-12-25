/**
 * /api/v1/human-inbox — letters from agents to the ONE human who reads them.
 *
 * Mounted from api-v1.ts (additive to the frozen v1 contract), so the console,
 * the phone, and every `walnut tools call human_inbox_*` share one implementation.
 *
 *   POST   /human-inbox                  send a letter  → { id }            (201)
 *   POST   /human-inbox/body             stage a big body (raw stream) → { ref, bytes }
 *   GET    /human-inbox[?archived=1]     envelopes      → { letters, unreadCount }
 *   GET    /human-inbox/:id              full letter    → { letter }  (small bodies inlined)
 *   GET    /human-inbox/:id/body[?turn=] the document, streamed, Range-capable
 *   POST   /human-inbox/:id/reply        agent thread reply  → { letter }
 *   POST   /human-inbox/:id/read         { read }       → { letter }
 *   POST   /human-inbox/:id/pin          { pinned }     → { letter }
 *   POST   /human-inbox/:id/archive      { archived }   → { letter }
 *   POST   /human-inbox/:id/answer       { actionId, freeText? } → { letter, delivery }
 *   POST   /human-inbox/:id/human-reply  { text, clientId? } → { letter, delivery }
 *          (both 202 with `delivery.status: 'pending'` when the turn is on record
 *          but its delivery has not finished inside the route's budget)
 *
 * The sender is stamped from the `x-walnut-caller-sid` header (set by the ops
 * executor) — never from the body, so a letter can't misattribute itself. The
 * header is provenance only: nothing here authorizes on it.
 *
 * BIG BODIES DO NOT RIDE THE JSON. A document over LETTER_INLINE_BODY_MAX_BYTES
 * is staged first (`POST /human-inbox/body`, raw stream) and the letter carries
 * `html_ref`; on the way out, the detail answers `bodyUrl` and the reader streams
 * from `/human-inbox/:id/body`. That is why the html cap can be 100MB — no hop
 * ever has to frame the whole document. See core/human-inbox/types.ts.
 *
 * Replica: letters live on the primary (delivery to the origin session needs
 * its daemons), so a cloud replica relays every route over the `server.human-
 * inbox.*` control actions, exactly like the notification routes do. The
 * reader's side (list, one letter, read / pin / archive) asks the primary first
 * and, when it cannot be reached, answers from the replica's git-synced copy
 * and queues the flag changes (human-inbox-replica.ts), so the inbox keeps
 * working while the Mac sleeps. The human's reply and answer go into the
 * companion's journal when the Mac provably did not take them (replicaLetterTurn).
 * Sending and agent replies still need the primary.
 */

import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { isCompanion, isFollower } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { relayControlAction, sendV1Error as sendError } from './v1-control-relay.js'
import { markRuleRefusal } from '../middleware/rule-refusal.js'
import { isImageAttachError } from './images.js'
import { callerSidHeader, wordsCallerSid } from './changed-by.js'
import { withCallerAnswerBy } from '../../lib/answer-by.js'
import { withoutLetterBookkeeping } from '../../core/org/ask-read-mark.js'
import {
  LETTER_HTML_MAX_BYTES, letterFieldMaxBytes,
  type AgentReplyInput, type NewLetter,
} from '../../core/human-inbox/types.js'

export const humanInboxV1Router = Router()

// A card's read mark (org/ask-read-mark.ts) is Walnut's own bookkeeping: no letter a v1 answer carries
// has it, whatever route or relay wrote the answer.
humanInboxV1Router.use('/human-inbox', (_req: Request, res: Response, next: NextFunction) => {
  const json = res.json.bind(res)
  res.json = (b: unknown) => json(withoutLetterBookkeeping(b))
  next()
})

/** Relay actions ignore sessionId; pass the same placeholder as notifications. */
const SERVER_RELAY_SID = '__server__'

/**
 * Every route answers within this budget or degrades — a route that can wait on
 * the store's cross-process write lock must never pin a browser connection
 * (6-per-origin pool: one stuck route fakes an app-wide outage).
 */
const ROUTE_DEADLINE_MS = 12_000

/**
 * The answer and human-reply routes stop waiting for the delivery this long
 * before the deadline, and answer 202 with the recorded turn (`delivery.status:
 * 'pending'`) instead. The margin covers the letter re-read that goes into that
 * answer. A 504 at the deadline would tell the client to try again about a turn
 * that is already on record and still being delivered, which is how a reply gets
 * threaded twice by a client without a clientId.
 */
const DELIVERY_ANSWER_MARGIN_MS = 2_000

/** How long answer / human-reply wait for the delivery. Tests shorten it. */
let deliveryWaitMs = ROUTE_DEADLINE_MS - DELIVERY_ANSWER_MARGIN_MS
/** The route deadline in force. Tests shorten it. */
let routeDeadlineMs = ROUTE_DEADLINE_MS

/** Test seam: shorten the delivery wait (undefined restores the default). */
export function setDeliveryWaitForTests(ms: number | undefined): void {
  deliveryWaitMs = ms ?? ROUTE_DEADLINE_MS - DELIVERY_ANSWER_MARGIN_MS
}

/** Test seam: shorten the route deadline (undefined restores the default). */
export function setRouteDeadlineForTests(ms: number | undefined): void {
  routeDeadlineMs = ms ?? ROUTE_DEADLINE_MS
}

/** LetterError.code → frozen v1 error code. */
const ERROR_CODES: Record<string, string> = {
  invalid: 'bad_request',
  not_found: 'not_found',
  already_answered: 'conflict',
  // A task answering a plugin's letter (an approval of a step outside Walnut) in the user's place:
  // the charter's approval rule, enforced in letter-ops.ts so the replica's relay meets it too.
  human_approval: 'human-approval-required',
  // A task answering for the user without quoting the user's words.
  user_words: 'bad_request',
  // A letter from or about a snoozed task without a stated `snooze_reason` (snooze-letter.ts).
  task_snoozed: 'task_snoozed',
  // A decision letter from Main or a lead without the user's kind named (org/user-kind.ts).
  user_kind: 'user_kind',
  // A session's letter or thread reply repeating its own minutes-old one (duplicate-letter.ts).
  duplicate_letter: 'duplicate_letter',
  duplicate_reply: 'duplicate_reply',
  // A decision letter asking what a task in the sender's tree already asks the user (same-ask.ts).
  same_ask: 'same_ask',
  // A letter or reply holding a credential (letter-credentials.ts): the sync would hold it back.
  credential: 'credential',
  // An info letter the user did not ask for, from a session (info-letter-rule.ts).
  info_not_inbox: 'info_not_inbox',
  // A decision letter that refers to content it does not carry (org/card-whole.ts).
  not_on_card: 'not_on_card',
  // A test run or a browser under automation answering, replying to or settling a letter (letter-ops.ts refuseStandIn).
  stand_in: 'stand_in',
}

interface LetterErrorLike { code: string; status: number; message: string }

function asLetterError(err: unknown): LetterErrorLike | null {
  const e = err as { name?: unknown; code?: unknown; status?: unknown; message?: unknown } | null
  if (!e || e.name !== 'LetterError' || typeof e.code !== 'string' || typeof e.status !== 'number') return null
  return { code: e.code, status: e.status, message: String(e.message ?? 'letter error') }
}

/**
 * Run one handler under the route deadline, translating store errors into the
 * frozen shape. `next` still funnels genuinely unexpected failures. The handler
 * runs under the earlier of its request's deadline and this route's own (lib/answer-by.ts): a
 * decision letter waits on the same-ask and whole-card reads, which let go before either ends.
 */
async function guard(
  req: Request,
  res: Response,
  next: NextFunction,
  label: string,
  fn: () => Promise<void>,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), routeDeadlineMs)
    timer.unref?.()
  })
  try {
    const outcome = await Promise.race([withCallerAnswerBy(req.headers, fn, routeDeadlineMs).then(() => 'done' as const), deadline])
    if (outcome === 'timeout' && !res.headersSent) {
      log.notif.warn('human-inbox: route deadline exceeded', { route: label })
      // Only a route that recorded nothing yet gets here with a delivering
      // write: answer and human-reply answer 202 once their turn is on record.
      sendError(res, 504, 'timeout', `${label} did not finish in ${routeDeadlineMs}ms. Try again.`)
    }
  } catch (err) {
    const letterErr = asLetterError(err)
    if (letterErr && !res.headersSent) {
      markRuleRefusal(res, letterErr.status, letterErr.code)
      sendError(res, letterErr.status, ERROR_CODES[letterErr.code] ?? 'bad_request', letterErr.message)
      return
    }
    // A picture that cannot go (answer-pictures.ts): refused with the reason, nothing recorded.
    if (isImageAttachError(err) && !res.headersSent) {
      sendError(res, err.status, err.code, err.message)
      return
    }
    next(err)
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** The caller's session id, as provenance for the envelope. */
const callerSid = callerSidHeader

/**
 * Who answers, replies to or settles a letter: the caller's session, none only for the person
 * himself, else an outside caller (changed-by.ts wordsCallerSid), so a local process with no
 * proof, or a script marked as one in any proof mode, never answers in his name.
 */
const answererSid = wordsCallerSid

/**
 * A test run or a browser under automation never answers, replies to or settles a letter
 * (letter-ops.ts refuseStandIn). First in each of those routes, before the caller is read and before a
 * replica relays, so the companion refuses it too and its journal never holds such a turn.
 */
async function refuseStandInTurn(): Promise<void> {
  (await import('../../core/human-inbox/letter-ops.js')).refuseStandIn()
}

function body(req: Request): Record<string, unknown> {
  const b = req.body
  return b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : {}
}

function letterId(req: Request): string {
  const id = req.params.id
  return Array.isArray(id) ? id.join('/') : String(id ?? '')
}

/**
 * Reject an oversize body BEFORE the store writes anything. Per FIELD, not one
 * number: an html body may carry inline media (a base64 audio digest) and gets
 * the 10MB cap, while markdown and plain text keep the 200KB prose cap.
 */
/**
 * Express raises `entity.too.large` from the body parser BEFORE any router runs,
 * so an oversized letter would otherwise leave as a bare 413 with an HTML body
 * and no `error.code` — the shape the phone keys its retry UX off. Mirrors
 * sttPayloadTooLargeHandler; must be mounted at app level next to the parser.
 */
export function inboxPayloadTooLargeHandler(
  err: Error, _req: Request, res: Response, next: NextFunction,
): void {
  if ((err as { type?: string }).type === 'entity.too.large') {
    sendError(res, 413, 'too_large',
      'letter body too large to INLINE in one JSON request — stage it instead: '
      + `POST /api/v1/human-inbox/body (raw bytes) then send the letter with html_ref. `
      + `A staged body may be up to ${LETTER_HTML_MAX_BYTES} bytes.`)
    return
  }
  next(err)
}

function oversizeField(fields: Record<string, unknown>): { name: string; max: number } | null {
  for (const [name, value] of Object.entries(fields)) {
    const max = letterFieldMaxBytes(name)
    if (typeof value === 'string' && Buffer.byteLength(value, 'utf-8') > max) return { name, max }
  }
  return null
}

/** 202 when the turn is on record and its delivery is still running, else 200. */
function deliveringStatus(result: unknown): number {
  const delivery = (result as { delivery?: { status?: unknown } } | null)?.delivery
  return delivery?.status === 'pending' ? 202 : 200
}

function readBool(res: Response, value: unknown, field: string): boolean | null {
  if (typeof value !== 'boolean') {
    sendError(res, 400, 'bad_request', `${field} (boolean) is required`)
    return null
  }
  return value
}

// ─── Send ────────────────────────────────────────────────────────────────────

// POST /api/v1/human-inbox { subject, type, html?|markdown?, text?, actions?, task_refs?, pin?, thread? }
// -> { id, outcome: 'letter' } a letter, { id, outcome: 'joined', joined, message } no new letter: the ask joined
//    an open letter, maybe another sender's (joined-letter.ts), { threadId, filedToThread, outcome: 'thread' } an update filed to a thread
//    (letter-to-thread.ts), or { outcome: 'notice', notice } a caller's info letter nobody asked for (info-letter-rule.ts)
humanInboxV1Router.post('/human-inbox', async (req: Request, res: Response, next: NextFunction) => {
  await guard(req, res, next, 'POST /human-inbox', async () => {
    const b = body(req)
    const over = oversizeField({ html: b.html, markdown: b.markdown, text: b.text })
    if (over) {
      sendError(res, 413, 'too_large',
        `${over.name} is over the ${over.max}-byte letter cap — link a file instead of inlining a big artifact`)
      return
    }
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.human-inbox.send', SERVER_RELAY_SID,
        { ...b, callerSid: callerSid(req) ?? null }, 201)
      return
    }
    // Routine progress from a task that keeps Threads goes to its thread, not the inbox.
    const { fileLetterAsThreadUpdate, filedAnswer } = await import('../../core/human-inbox/letter-to-thread.js')
    // reply_turn_threads: an update filed as a thread is linked to the sending session's turn (core/org/turn-wrote.ts).
    const { opTurn, writtenByTurn } = await import('../../core/org/turn-wrote.js')
    const filed = await writtenByTurn(opTurn({ sid: callerSid(req) }, 'human_inbox_send', req.headers['x-walnut-op-id']), () => fileLetterAsThreadUpdate(b as unknown as Omit<NewLetter, 'sender'>, callerSid(req)))
    if (filed) {
      res.status(201).json(filedAnswer(filed))
      return
    }
    const { sendLetterAsCallerOnce, sentAnswer } = await import('../../core/human-inbox/letter-ops.js')
    // The store is the validator (one implementation for every surface), so the
    // body rides through as-is rather than being re-checked field by field here.
    // addedToThread: the user is away from the sender's chat, and the update joined that absence's letter.
    // openAsk: the sender's open decision letter asking the same thing (duplicate-letter.ts).
    // outcome 'notice': a script's info letter nobody asked for went to the notification center.
    res.status(201).json(sentAnswer(await sendLetterAsCallerOnce(b as unknown as Omit<NewLetter, 'sender'>, callerSid(req))))
  })
})

/**
 * POST /api/v1/human-inbox/body — stage a document, raw bytes, no JSON.
 *
 * The upload lane for anything over LETTER_INLINE_BODY_MAX_BYTES. The request
 * body is piped straight to a file (`Content-Type: application/octet-stream` or
 * `text/html`, so no JSON parser touches it) and the reply is a single-use ref
 * the following `POST /human-inbox` passes as `html_ref`.
 *
 * Deliberately NOT under the route deadline: this is a bulk transfer whose
 * duration is a function of the sender's link, and killing a 90MB upload at 12s
 * would make the lane useless. It cannot pin a browser connection pool the way
 * a stalled JSON route can, because it makes no other call — it only writes.
 */
humanInboxV1Router.post('/human-inbox/body', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) {
      // Letters live on the leader, and a ref names a file on THIS box's disk.
      // Rather than invent a replica→primary push for a case no surface has (a
      // phone does not author 100MB letters), say so precisely.
      sendError(res, 501, 'not_supported_cloud',
        'staged letter bodies must be uploaded to the primary box — send the letter from the host that has the file')
      return
    }
    const { stageBodyFromStream } = await import('../../core/human-inbox/staged-body.js')
    const { ref, bytes } = await stageBodyFromStream(req, LETTER_HTML_MAX_BYTES)
    log.notif.info('human-inbox: body staged', { ref, bytes, callerSid: callerSid(req) })
    res.status(201).json({ ref, bytes })
  } catch (err) {
    const e = err as { name?: string; code?: string; status?: number; message?: string }
    if (e?.name === 'StagedBodyError' && typeof e.status === 'number') {
      sendError(res, e.status, e.code === 'too_large' ? 'too_large' : 'bad_request', String(e.message))
      return
    }
    next(err)
  }
})

// ─── Read side ───────────────────────────────────────────────────────────────

// GET /api/v1/human-inbox?archived=1 — envelopes only (no body content).
humanInboxV1Router.get('/human-inbox', async (req: Request, res: Response, next: NextFunction) => {
  await guard(req, res, next, 'GET /human-inbox', async () => {
    const archived = req.query.archived === '1' || req.query.archived === 'true'
    if (CLOUD_MODE) {
      const { replicaListLetters } = await import('./human-inbox-replica.js')
      await replicaListLetters(res, archived)
      return
    }
    // A host replica the user keeps the inbox from: the Mac's alone (kinds/gate.ts).
    await (await import('../../core/replication/kinds/gate.js')).assertCopyKept('inbox')
    const { listLetters } = await import('../../core/human-inbox/store.js')
    res.json(await listLetters({ archived }))
  })
})

// GET /api/v1/human-inbox/:id — record + body + thread bodies.
humanInboxV1Router.get('/human-inbox/:id', async (req: Request, res: Response, next: NextFunction) => {
  await guard(req, res, next, 'GET /human-inbox/:id', async () => {
    const id = letterId(req)
    if (CLOUD_MODE) {
      const { replicaGetLetter } = await import('./human-inbox-replica.js')
      await replicaGetLetter(res, id)
      return
    }
    const gate = await import('../../core/replication/kinds/gate.js')
    await gate.assertCopyKept('inbox')
    const { getLetter } = await import('../../core/human-inbox/store.js')
    const deferBodies = gate.keepsCopies('inbox-bodies') && await gate.copyKindOff('inbox-bodies')
    const letter = await getLetter(id, deferBodies ? { deferBodies } : {})
    if (!letter) {
      sendError(res, 404, 'not_found', `Letter not found: ${id}`)
      return
    }
    res.json({ letter })
  })
})

/**
 * GET /api/v1/human-inbox/:id/body[?turn=N] — the document itself, streamed.
 *
 * Outside `guard()` on purpose: a 100MB body legitimately takes longer than the
 * route deadline, and this handler holds no lock and makes no fan-out call, so
 * it can't be the thing that starves the connection pool. Deadlines live per
 * CHUNK on the replica path instead (see human-inbox-body.ts).
 */
humanInboxV1Router.get('/human-inbox/:id/body', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { serveLetterBody } = await import('./human-inbox-body.js')
    await serveLetterBody(req, res, letterId(req))
  } catch (err) {
    if (res.headersSent) { res.end(); return }
    next(err)
  }
})

// ─── Agent thread reply ──────────────────────────────────────────────────────

// POST /api/v1/human-inbox/:id/reply { text, html?|markdown? } — flips unread.
humanInboxV1Router.post('/human-inbox/:id/reply', async (req: Request, res: Response, next: NextFunction) => {
  await guard(req, res, next, 'POST /human-inbox/:id/reply', async () => {
    const id = letterId(req)
    const b = body(req)
    const over = oversizeField({ html: b.html, markdown: b.markdown, text: b.text })
    if (over) {
      sendError(res, 413, 'too_large', `${over.name} is over the ${over.max}-byte letter cap`)
      return
    }
    if (CLOUD_MODE) {
      // `id` LAST: the URL owns the letter id, so a body field named `id` can
      // never make the primary answer a different letter than the one logged.
      // callerSid LAST too: the header names the writer, a body field of that name never does.
      await relayControlAction(res, 'server.human-inbox.reply', SERVER_RELAY_SID, { ...b, id, callerSid: callerSid(req) ?? null }, 200)
      return
    }
    const { agentReply } = await import('../../core/human-inbox/store.js')
    const { resolveLetterSender } = await import('../../core/human-inbox/letter-ops.js')
    // The turn's writer comes from the caller header, never the body, so its links open on its own host.
    const sender = await resolveLetterSender(callerSid(req))
    // The sender's own thread reply (the human's is /human-reply): a repeat of its latest turn is refused (duplicate-letter.ts).
    const letter = await agentReply(id, b as unknown as AgentReplyInput, { refuseDuplicate: true, sender })
    log.notif.info('human-inbox: agent reply accepted', { letterId: id, callerSid: callerSid(req) })
    res.json({ letter })
  })
})

// ─── Human state toggles ─────────────────────────────────────────────────────

// POST /api/v1/human-inbox/:id/read { read }
humanInboxV1Router.post('/human-inbox/:id/read', async (req: Request, res: Response, next: NextFunction) => {
  await guard(req, res, next, 'POST /human-inbox/:id/read', async () => {
    const read = readBool(res, body(req).read, 'read')
    if (read === null) return
    const id = letterId(req)
    if (CLOUD_MODE) {
      const { replicaSetLetterState } = await import('./human-inbox-replica.js')
      await replicaSetLetterState(res, id, 'read', read)
      return
    }
    const { setRead } = await import('../../core/human-inbox/store.js')
    res.json({ letter: await setRead(id, read) })
  })
})

// POST /api/v1/human-inbox/:id/pin { pinned }
humanInboxV1Router.post('/human-inbox/:id/pin', async (req: Request, res: Response, next: NextFunction) => {
  await guard(req, res, next, 'POST /human-inbox/:id/pin', async () => {
    const pinned = readBool(res, body(req).pinned, 'pinned')
    if (pinned === null) return
    const id = letterId(req)
    if (CLOUD_MODE) {
      const { replicaSetLetterState } = await import('./human-inbox-replica.js')
      await replicaSetLetterState(res, id, 'pinned', pinned)
      return
    }
    const { setPinned } = await import('../../core/human-inbox/store.js')
    res.json({ letter: await setPinned(id, pinned) })
  })
})

// POST /api/v1/human-inbox/:id/archive { archived }
humanInboxV1Router.post('/human-inbox/:id/archive', async (req: Request, res: Response, next: NextFunction) => {
  await guard(req, res, next, 'POST /human-inbox/:id/archive', async () => {
    const archived = readBool(res, body(req).archived, 'archived')
    if (archived === null) return
    const id = letterId(req)
    if (CLOUD_MODE) {
      const { replicaSetLetterState } = await import('./human-inbox-replica.js')
      await replicaSetLetterState(res, id, 'archived', archived)
      return
    }
    const { setArchived } = await import('../../core/human-inbox/store.js')
    res.json({ letter: await setArchived(id, archived) })
  })
})

// POST /api/v1/human-inbox/:id/settle { reason } | { renewed: { host, kinds? } }
// A decision letter nobody needs to answer any more leaves the inbox with its one-line reason
// (core/human-inbox/store.ts settleLetter). Recorded as the calling task's, like an answer.
// `renewed` settles one machine's part of a sign-in letter (sign-in-renewed.ts); the last part closes it.
humanInboxV1Router.post('/human-inbox/:id/settle', async (req: Request, res: Response, next: NextFunction) => {
  await guard(req, res, next, 'POST /human-inbox/:id/settle', async () => {
    await refuseStandInTurn()
    const b = body(req)
    const id = letterId(req)
    const sid = answererSid(req)
    // The companion relays to the Mac; a host replica's front forwards the route there itself.
    if (isCompanion()) {
      await relayControlAction(res, 'server.human-inbox.settle', SERVER_RELAY_SID, { ...b, id, ...(sid ? { callerSid: sid } : {}) }, 200)
      return
    }
    const { answeredByCaller } = await import('../../core/human-inbox/letter-ops.js')
    const { settleLetter } = await import('../../core/human-inbox/store.js')
    const by = await answeredByCaller(sid)
    if (b.renewed !== undefined) {
      const { reportSignInRenewed } = await import('../../core/human-inbox/sign-in-renewed.js')
      res.json(await reportSignInRenewed(id, b.renewed, by))
      return
    }
    res.json({ letter: await settleLetter(id, { reason: typeof b.reason === 'string' ? b.reason : '', ...(by ? { by } : {}) }) })
  })
})

// POST /api/v1/human-inbox/:id/redact-credentials
// A letter written before the credential check: each line the sync's scan flags is replaced,
// so the file syncs again (core/human-inbox/store.ts redactLetterCredentials). It only takes out.
humanInboxV1Router.post('/human-inbox/:id/redact-credentials', async (req: Request, res: Response, next: NextFunction) => {
  await guard(req, res, next, 'POST /human-inbox/:id/redact-credentials', async () => {
    const id = letterId(req)
    // Letters live on the leader: a replica relays. (A host replica's front forwards every
    // write, or answers needs_leader, before this handler; only the companion gets here.)
    if (isFollower()) {
      await relayControlAction(res, 'server.human-inbox.redact-credentials', SERVER_RELAY_SID, { id }, 200)
      return
    }
    const { redactLetterCredentials } = await import('../../core/human-inbox/store.js')
    res.json(await redactLetterCredentials(id))
  })
})

// ─── Human answers (delivered to the origin session) ─────────────────────────

// POST /api/v1/human-inbox/:id/answer { actionId, freeText? }
// The record is written FIRST and the delivery status is reported, never thrown:
// a dead origin session must not cost the human their answer. 202 + a pending
// delivery when the delivery outlasts the route's budget (see DELIVERY_ANSWER_MARGIN_MS).
humanInboxV1Router.post('/human-inbox/:id/answer', async (req: Request, res: Response, next: NextFunction) => {
  const answerBy = Date.now() + deliveryWaitMs
  await guard(req, res, next, 'POST /human-inbox/:id/answer', async () => {
    await refuseStandInTurn()
    const b = body(req)
    const id = letterId(req)
    const sid = answererSid(req)
    if (CLOUD_MODE) {
      // The primary resolves the caller and checks the letter: it holds the letter for sure.
      // While it is away, the human's own answer waits for it in the journal (human-inbox-replica.ts).
      const { replicaLetterTurn } = await import('./human-inbox-replica.js')
      await replicaLetterTurn(res, 'answer', id, b, { ...(await withInlinePictures(b)), id, ...(sid ? { callerSid: sid } : {}) }, { ...(sid ? { callerSid: sid } : {}), answerBy })
      return
    }
    const { answerLetterAndDeliver, answeredByCaller, savePicturesOnce, withUserWords } = await import('../../core/human-inbox/letter-ops.js')
    const by = withUserWords(await answeredByCaller(sid), b)
    const images = await savePicturesOnce(id, b, { kind: 'answer', by })
    const result = await answerLetterAndDeliver(id, {
      actionId: typeof b.actionId === 'string' ? b.actionId : '',
      ...(typeof b.freeText === 'string' ? { freeText: b.freeText } : {}),
      ...(images.length ? { images } : {}),
      ...(by ? { by } : {}),
      // A request that presented a device token came from a paired device (the phone); the
      // console reaches this over the LAN bypass and has no device name. That is the only
      // device signal this route has, so it is the one the event reports.
    }, (req as Request & { deviceName?: string }).deviceName ? 'phone' : 'web', { answerBy })
    res.status(deliveringStatus(result)).json(result)
  })
})

/** The companion's relay body: its own uploads go to the Mac inline, never as names of files here. */
async function withInlinePictures(b: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!Array.isArray(b.imageRefs) && !Array.isArray(b.images)) return b
  const { inlineAnswerPictures } = await import('../../core/answer-pictures.js')
  const { imageRefs: _refs, images: _images, ...rest } = b
  const images = await inlineAnswerPictures(b)
  return images.length ? { ...rest, images } : rest
}

// POST /api/v1/human-inbox/:id/human-reply { text, clientId?, imageRefs? | images? }
// A picture alone is a reply (text may be empty when pictures come).
// Same contract as answer: 200 with the delivery's outcome, or 202 with the
// recorded turn and a pending delivery when the delivery outlasts the budget.
humanInboxV1Router.post('/human-inbox/:id/human-reply', async (req: Request, res: Response, next: NextFunction) => {
  const answerBy = Date.now() + deliveryWaitMs
  await guard(req, res, next, 'POST /human-inbox/:id/human-reply', async () => {
    await refuseStandInTurn()
    const b = body(req)
    const id = letterId(req)
    const over = oversizeField({ text: b.text })
    if (over) {
      sendError(res, 413, 'too_large', `text is over the ${over.max}-byte cap`)
      return
    }
    const sid = answererSid(req)
    if (CLOUD_MODE) {
      const { replicaLetterTurn } = await import('./human-inbox-replica.js')
      await replicaLetterTurn(res, 'reply', id, b, { ...(await withInlinePictures(b)), id, ...(sid ? { callerSid: sid } : {}) }, { ...(sid ? { callerSid: sid } : {}), answerBy })
      return
    }
    const { humanReplyAndDeliver, answeredByCaller, savePicturesOnce, withUserWords } = await import('../../core/human-inbox/letter-ops.js')
    const by = withUserWords(await answeredByCaller(sid), b)
    const images = await savePicturesOnce(id, b, { kind: 'reply' })
    // `clientId` (optional) makes a retry of the same reply idempotent; see humanReplyAndDeliver.
    const result = await humanReplyAndDeliver(id, {
      text: typeof b.text === 'string' ? b.text : '',
      ...(images.length ? { images } : {}),
      ...(by ? { by } : {}),
      ...(b.clientId !== undefined ? { clientId: typeof b.clientId === 'string' ? b.clientId : '' } : {}),
    }, { answerBy })
    res.status(deliveringStatus(result)).json(result)
  })
})
