/**
 * /api/v1/messages + /api/v1/requests — the unified send surface.
 *
 *   POST /messages        { to?, text, title?, wake?, expect_reply?, reply_timeout?, in_reply_to?, hands_on?, answers_ask?, withdraw_ask?, force?, reason?, messageId?, thread? }
 *                         → 202 SessionSendResult (session-send-core.ts), with `thread_handoff` when a Thread
 *                         of the sender's went with it (core/org/thread-follow.ts)
 *   GET  /requests/:id    → { request, delivery? } — status read for `walnut wait rq-…`;
 *                         `delivery` while the asked message still waits to go in
 *   POST /messages/:id/send-now  (id = qm-… or rq-…) → { sent, messageId, sessionId }:
 *                         send a queued message now (the bubble's Send now, for agents)
 *
 * The caller is stamped from `x-walnut-caller-sid` (provenance, never
 * authorization): a session caller's words are peer-fenced and throttled; the
 * human's own CLI sends plain text. The caller is read by the one reader the start
 * routes share (core/sessions/request-caller.ts): a plugin job its host's daemon
 * vouched for is named as its App's job. All the semantics live in
 * core/sessions/session-send-core.ts — this file is transport only.
 *
 * Replica: sends need the primary's session-runner + daemons; refuse honestly
 * (same posture as session start) instead of mutating replica-side state.
 */

import { Router, type Request, type Response, type NextFunction } from 'express'
import { isFollower } from '../../core/server-role.js'
import { sendV1Error as sendError } from './v1-control-relay.js'
import { SENDER_LABEL_HEADER, senderLabel } from '../../lib/cli-sender.js'
import { resendSource, routeSenderLabel } from '../../core/sessions/send-sent-by.js'
import { callerSidHeader, OUTSIDE_CALLER_SID, wordsCallerSid } from './changed-by.js'
import { markHandledFailure } from '../middleware/handled-failure.js'

export const messagesV1Router = Router()

function header(req: Request, name: string): string | undefined {
  const raw = req.headers[name]
  const v = (Array.isArray(raw) ? raw[0] : raw ?? '').trim()
  return v || undefined
}

/** SendError.code → HTTP status is carried by the error itself. */
messagesV1Router.post('/messages', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) {
      sendError(res, 501, 'not_supported_cloud', 'Session sends run on the primary box')
      return
    }
    const b = (req.body ?? {}) as Record<string, unknown>
    const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
    const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
    // in_reply_to: one rq-… id, or a list of them that one answer settles (session-send-core.ts performReplies).
    const replyIds = Array.isArray(b.in_reply_to) ? b.in_reply_to : b.in_reply_to === undefined ? [] : [b.in_reply_to]
    if (replyIds.some((v) => typeof v !== 'string' || !v.trim())) {
      sendError(res, 400, 'bad_request', 'in_reply_to must be an rq-… id or a list of them')
      return
    }

    const { performSessionSend, SendError } = await import('../../core/sessions/session-send-core.js')
    const { asksNothing } = await import('../../core/sessions/quiet-notes.js')
    const { requestCaller } = await import('../../core/sessions/request-caller.js')
    const trust = requestCaller(req)
    // No session and no person behind it (a script, a LaunchAgent, cron: the CLI's rule,
    // src/lib/cli-sender.ts; a local process with no proof of the person's client: person-caller.ts):
    // an anonymous sender that names itself, never the user, in every proof mode (changed-by.ts wordsCallerSid).
    const automationCaller = !callerSidHeader(req) && wordsCallerSid(req) === OUTSIDE_CALLER_SID
    // A program on another host that named itself: its host's link relays the label (wn-cli.ts senderArg).
    const relayedAutomation = !automationCaller && trust.callerSid === OUTSIDE_CALLER_SID && !trust.callerJob && !!header(req, SENDER_LABEL_HEADER)
    // A send that names one of the sender's threads ends with the line saying which thread the work is
    // and where it lives, so the task updates that one (core/org/thread-handoff-run.ts handedLineBeforeSend).
    const { handedLineBeforeSend, withHandedLine } = await import('../../core/org/thread-handoff-run.js')
    const handedTarget = str(b.thread) && str(b.to) && !replyIds.length ? await (await import('../../core/sessions/session-send-core.js')).resolveSendTarget(str(b.to)!).catch(() => null) : null
    const handedLine = handedTarget ? await handedLineBeforeSend({ callerSid: trust.callerSid, target: handedTarget.taskId ?? handedTarget.session.taskId ?? '', threadId: str(b.thread) }) : ''
    try {
      const result = await performSessionSend({
        to: str(b.to),
        text: withHandedLine(typeof b.text === 'string' ? b.text : '', handedLine),
        // Its client is told "retry" on a timeout: the send gets a deadline that stores nothing
        // when it passes, so the retry never delivers it twice (lib/send-deadline.ts).
        deadline: true,
        // Tri-state, NOT `=== true`: omitting the flag must reach the core as
        // `undefined` so it can apply the session-caller default (on).
        expectReply: typeof b.expect_reply === 'boolean' ? b.expect_reply : undefined,
        replyTimeoutSecs: num(b.reply_timeout),
        inReplyTo: replyIds[0] as string | undefined,
        ...(replyIds.length > 1 ? { alsoAnswers: replyIds.slice(1) as string[] } : {}),
        handsOn: str(b.hands_on),
        // This answers the target's question to the user in his place (sessions/ask-answer.ts).
        answersAsk: b.answers_ask === true,
        withdrawAsk: b.withdraw_ask === true,
        userWords: str(b.user_words),
        title: str(b.title),
        force: b.force === true,
        reason: str(b.reason),
        messageId: str(b.messageId),
        // A note that asks nothing starts no turn at once (sessions/quiet-notes.ts): wake=false, or a
        // script's note that ends "No reply needed".
        ...(asksNothing({ wake: typeof b.wake === 'boolean' ? b.wake : undefined, text: str(b.text) ?? '', automation: automationCaller || relayedAutomation })
          && !b.in_reply_to && b.expect_reply !== true && !b.hands_on && b.force !== true && b.answers_ask !== true
          ? { wake: false } : typeof b.wake === 'boolean' ? { wake: b.wake } : {}),
        // A reply's structured fields (core/peers/structured-reply.ts); absent on a plain send.
        ...(b.result !== undefined || b.evidence !== undefined || b.not_done !== undefined || b.score !== undefined
          ? { reply: { result: b.result, evidence: b.evidence, not_done: b.not_done, score: b.score } } : {}),
        // No session and no person behind it (a script, a LaunchAgent, cron: the CLI's rule,
        // src/lib/cli-sender.ts): an anonymous sender that names itself, never the user.
        ...(automationCaller
          ? { callerSid: 'external', callerLabel: routeSenderLabel(req) }
          : relayedAutomation ? { callerSid: 'external', callerLabel: senderLabel(header(req, SENDER_LABEL_HEADER)) }
            : { callerSid: trust.callerSid }),
        // The sender key of an outside program (core/program-owner.ts): its messages into a task it created are its own.
        ...(trust.callerProgram ? { callerProgram: trust.callerProgram } : {}),
        // The plugin job its host's daemon vouched for (the relay's token, never the plugin headers):
        // the envelope names its App's job instead of an unidentified process. It opens no gate.
        ...(trust.callerJob ? { callerJob: trust.callerJob } : {}),
        callerHost: header(req, 'x-walnut-caller-host'),
        // The plugin the call was made through, for a program's own message into its run (core/sessions/plugin-run.ts).
        callerPluginId: header(req, 'x-walnut-plugin-id'),
      })
      // The sender reads what its message waits on the way the bubble does
      // (core/sessions/send-now.ts): the request keeps the row it went out as, and a
      // target whose host did not answer in time says so with its next try.
      const { sessionDeliveryWait } = await import('../../core/sessions/send-now.js')
      if (result.requestId && result.messageId) {
        const { noteRequestMessage } = await import('../../core/session-requests.js')
        await noteRequestMessage(result.requestId, result.messageId).catch(() => {})
      }
      // A held note (wake=false) waits for the target's next message, not behind its host.
      const waiting = result.messageId && result.targetSessionId && result.delivery !== 'held' ? await sessionDeliveryWait(result.targetSessionId) : null
      // One of the sender's Threads goes with the work it handed on (core/org/thread-follow.ts). A send
      // that asks for a reply and names none takes the threads whose waiting words of his it quotes
      // (threads_hand_quoted), else still lists the task on the thread his waiting message is on.
      const { handOffThread } = await import('../../core/org/thread-handoff-run.js')
      const threadHandoff = result.targetTaskId && !result.repliedTo
        ? await handOffThread({ callerSid: trust.callerSid, target: result.targetTaskId, threadId: str(b.thread), handsOn: !!result.handedOn?.length, asks: !!result.requestId, ...(result.requestId ? { requestId: result.requestId } : {}), text: str(b.text) })
        : null
      res.status(202).json({ ...result, ...(waiting ? { waiting } : {}), ...(threadHandoff ? { thread_handoff: threadHandoff } : {}) })
    } catch (err) {
      if (err instanceof SendError) {
        sendError(res, err.statusCode, err.code, err.message, err.detail)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

messagesV1Router.get('/requests/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id ?? '')
    if (!/^rq-[a-f0-9]{6,}$/.test(id)) {
      sendError(res, 400, 'bad_request', 'Invalid request id (rq-…)')
      return
    }
    const { getSessionRequest } = await import('../../core/session-requests.js')
    let request = await getSessionRequest(id)
    // A request this server does not hold itself may be in its copy of the Mac's: the
    // companion answers here only a read the Mac did not (away, or the forward went
    // unanswered). No copy held (the Mac itself): nothing more to look at.
    if (!request) {
      const [{ readRequestCopy }, { assertCopyKept, copyKindAsOf, COPY_AS_OF_HEADER }] = await Promise.all([
        import('../../core/replication/kinds/requests.js'), import('../../core/replication/kinds/gate.js'),
      ])
      request = (await readRequestCopy(id)) ?? undefined
      if (request) res.setHeader(COPY_AS_OF_HEADER, String(await copyKindAsOf('requests') ?? 0))
      // Requests turned off for this replica: a miss is the Mac's to answer, never a 404 here.
      else await assertCopyKept('requests')
    }
    if (!request) {
      sendError(res, 404, 'not_found', `No such request: ${id}`)
      return
    }
    // Still to go in: where the asked message stands in the target's queue (the leader's).
    let delivery: Awaited<ReturnType<typeof import('../../core/sessions/send-now.js')['deliveryWaitOf']>> = null
    if (!isFollower() && request.messageId && (request.status === 'pending' || request.status === 'expired')) {
      const { deliveryWaitOf } = await import('../../core/sessions/send-now.js')
      delivery = await deliveryWaitOf(request.messageId).catch(() => null)
      if (!delivery) {
        // Out of the queue: the turn that took it may have failed (sessions/delivery-turns.ts).
        const failed = (await import('../../core/sessions/delivery-ledger.js')).turnFailureOf(request.messageId)
        if (failed) delivery = { state: 'turn_failed', messageId: request.messageId, sessionId: failed.sessionId, reason: failed.why, failedAt: failed.at }
      }
    }
    res.json(delivery ? { request, delivery } : { request })
  } catch (err) {
    next(err)
  }
})

/** Send a queued message now: a `qm-…` row, or the row an `rq-…` request went out as. */
messagesV1Router.post('/messages/:id/send-now', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) {
      // A parked row of a session a linked host runs, the Mac away: the host sends it
      // (companion-host-rows.ts sendNowViaHost). Any other row: the Mac's to send, as before.
      const onHost = await sendNowOnOperatedHost(req)
      if (onHost) { res.status(onHost.status).json(onHost.body); return }
      sendError(res, 501, 'not_supported_cloud', 'Session sends run on the primary box')
      return
    }
    const id = String(req.params.id ?? '')
    let messageId: string | undefined = id
    // The session the row is queued for. Only needed for a row its host keeps (a host-run session's
    // parked row, which this server's queue does not have): the body may name it, a request names
    // its target, and a row the queue view listed from its host is known (host-queue-rows.ts).
    const bodySid = (req.body ?? {}).sessionId
    if (bodySid !== undefined && (typeof bodySid !== 'string' || !bodySid)) {
      sendError(res, 400, 'bad_request', 'sessionId must be a non-empty string')
      return
    }
    let sessionId: string | undefined = bodySid
    if (/^rq-[a-f0-9]{6,}$/.test(id)) {
      const { getSessionRequest } = await import('../../core/session-requests.js')
      const request = await getSessionRequest(id)
      if (!request) { sendError(res, 404, 'not_found', `No such request: ${id}`); return }
      messageId = request.messageId
      sessionId ??= request.toSessionId
      if (!messageId) {
        sendError(res, 409, 'not_queued', `${id} has no queued message to send (it was sent by an older Walnut, or started its task): read it with request_get.`)
        return
      }
    } else if (!/^qm-[A-Za-z0-9-]{1,64}$/.test(id)) {
      sendError(res, 400, 'bad_request', 'Pass a request id (rq-…) or a queued message id (qm-…)')
      return
    }
    // A session caller's send now is a peer's nudge (its turn interrupts a wait, as a
    // task_send's does); with no caller it is the person's, the bubble's Send now.
    // The person's Send now only for the person's own request (changed-by.ts wordsCallerSid).
    const callerSid = wordsCallerSid(req)
    // `interrupt: true` stops the running turn so the row goes out in a fresh one. A person or a session may
    // ask for it; the stop is recorded under the same source as the send (the person's, or a peer's).
    const rawInterrupt = (req.body ?? {}).interrupt
    if (rawInterrupt !== undefined && typeof rawInterrupt !== 'boolean') {
      sendError(res, 400, 'bad_request', 'interrupt must be a boolean')
      return
    }
    const { sendQueuedNow } = await import('../../core/sessions/send-now.js')
    // A row this server has is sent wherever it is queued now (a move keeps its id), as before.
    const { findQueuedMessage } = await import('../../core/session-message-queue.js')
    if (await findQueuedMessage(messageId)) sessionId = undefined
    else if (!sessionId) {
      const { sessionOfHostRow } = await import('../../core/sessions/host-queue-rows.js')
      sessionId = sessionOfHostRow(messageId) ?? undefined
    }
    const out = await sendQueuedNow({
      messageId, source: resendSource(!callerSid, callerSid !== OUTSIDE_CALLER_SID), unpark: !callerSid,
      ...(sessionId ? { sessionId } : {}),
      ...(rawInterrupt === true ? { interrupt: true } : {}),
    })
    if (!out.sent) {
      if (out.why === 'unavailable') {
        // Kept by the host that runs the session, which could not be asked: nothing was sent from
        // here, and nothing should be (it may have gone already if the host answered late).
        markHandledFailure(res)
        sendError(res, 503, 'host_reconnecting', out.reason ?? 'The host that runs this session cannot be reached right now; try again in a moment.')
      } else if (out.why === 'parked') {
        sendError(res, 409, 'parked', `That message was set aside${out.reason ? ` (${out.reason})` : ''}, so it is not sent again from here: the user's Retry on it decides.`, { parkedReason: out.reason })
      } else {
        sendError(res, 409, 'not_queued', 'That message is no longer queued: it went in, or was deleted. Nothing was sent again.')
      }
      return
    }
    res.json({ sent: true, messageId, sessionId: out.sessionId })
  } catch (err) {
    next(err)
  }
})

/**
 * The companion's Send now of a `qm-` row a linked host keeps for its session, the Mac away: the
 * session the body names, or the one whose host listed the row in the last queue read
 * (host-queue-rows.ts sessionOfHostRow). Null for anything else (the route's 501, as before).
 */
async function sendNowOnOperatedHost(req: Request): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const id = String(req.params.id ?? '')
  if (!/^qm-[A-Za-z0-9-]{1,64}$/.test(id)) return null
  const bodySid = (req.body ?? {}).sessionId
  const { sessionOfHostRow } = await import('../../core/sessions/host-queue-rows.js')
  const sessionId = typeof bodySid === 'string' && bodySid ? bodySid : sessionOfHostRow(id)
  if (!sessionId) return null
  // As the Mac's: a session caller's Send now is a peer's nudge; the person's puts a parked row back in line.
  const callerSid = wordsCallerSid(req)
  const { sendNowViaHost } = await import('../../core/session-channel/companion-host-rows.js')
  return sendNowViaHost(sessionId, id, resendSource(!callerSid, callerSid !== OUTSIDE_CALLER_SID), !callerSid)
}
