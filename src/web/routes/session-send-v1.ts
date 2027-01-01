/**
 * /api/v1 session send endpoints, on sessionStreamV1Router (session-stream-v1.ts
 * registers them, so the API is unchanged):
 *
 *   POST /sessions/:id/messages             { text, images?, messageId?, voice?, interrupt? } → 202
 *   GET  /sessions/:id/messages/:messageId  what became of a held message
 *
 * Primary box: the durable message queue (sendMessageToSession). Cloud box: a
 * session on another machine goes through cloud-session-send.ts (the relay,
 * the hold and the direct fallback); a cloud-owned session takes the primary
 * path, its CLI being on this box.
 */

import type { Request, Response, NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { prepareHintedSend } from '../../core/hints/hint-send.js'
import { routeSource } from '../../core/sessions/send-sent-by.js'
import { applyVoiceReply } from '../../core/sessions/voice-reply.js'
import { requestSentFrom, sendInputOf, sentFromArg } from '../../core/sessions/sent-from.js'
import { withImagePaths, type SessionImage } from '../../core/sessions/cloud-images.js'
import { cloudSend } from './cloud-session-send.js'
import { sendError } from './cloud-send-words.js'
import { frameForRelay, relayAskerOf } from './relay-framing.js'
import { MAX_SESSION_IMAGES, checkImagePayloads, compressImagesInMemory, fitsImageSaveLimits, isImageAttachError, savePicturesToDisk } from './images.js'
import { log } from '../../logging/index.js'
import { isFollower } from '../../core/server-role.js'
import { settleSentSaved } from '../../core/sessions/saved-messages.js'
import { followUpThreadOf } from '../../core/org/thread-follow-up-intent.js'
import { dictationOf } from '../../core/stt/dictation-ids.js'
import { boxRefOf, drewToUnasked, pressOfWire, threadPressOf } from '../../core/org/box-ref.js'

const SID_RE = /^[A-Za-z0-9_-]+$/

// How long the companion waits for the primary to take a stop that comes before a send.
const INTERRUPT_RELAY_TIMEOUT_MS = 15_000

/**
 * A request body's pictures, every one checked (images.ts checkImagePayloads):
 * all of them, in order, or an ImageAttachError naming the one that cannot go.
 * Never a shorter list: a picture left out while the words went on was a
 * message the person thought the agent had seen.
 */
export function sessionImagesOf(raw: unknown): SessionImage[] {
  return checkImagePayloads(raw, MAX_SESSION_IMAGES)
}

/** Answer an ImageAttachError as the v1 error shape; false for any other error. */
export function sendImageAttachError(res: Response, err: unknown): boolean {
  if (!isImageAttachError(err)) return false
  sendError(res, err.status, err.code, err.message)
  return true
}

// ─── POST /sessions/:id/messages ────────────────────────────────────────────

export async function postSessionMessage(req: Request, res: Response, next: NextFunction): Promise<void> {
  // Where this send's time went, logged when it ends, refused or failed too (core/sessions/send-steps.ts).
  let clock: import('../../core/sessions/send-steps.js').SendSteps | undefined
  try {
    // Read before anything is waited for: a stand-in's mark ends with its connection.
    const asker = relayAskerOf(req, 'mobile')
    const source = routeSource('mobile', req)
    const sessionId = String(req.params.id ?? '')
    if (!SID_RE.test(sessionId)) {
      sendError(res, 400, 'bad_request', 'Invalid session id')
      return
    }
    // Additive: sent from a thread's Follow up, filed under that thread on every way the send takes
    // (the companion's bank and relay, a direct delivery: core/org/thread-follow-up-intent.ts).
    // Anything else is ignored, never refused.
    const namedThread = followUpThreadOf(req.body?.threadId)
    // `threadReplies` (additive): a Reply from one card names its replies, as the web send does (session-chat.ts); `threadReply`: the id of the one reply he pressed Reply on.
    const namedBox = namedThread ? boxRefOf(req.body?.threadRe, req.body?.threadReAt, req.body?.threadReplies, req.body?.threadReply, req.body?.threadDrewTo) : undefined
    const namedPress = namedThread ? threadPressOf(req.body) : undefined
    // Named with no thread: the box of a thing a close left him, which no card holds (core/sessions/hold-box.ts).
    const holdBox = !namedThread && asker.person ? pressOfWire(req.body) : undefined
    // A saved message (Save for later) sent under its claim (`savedClaim` {id, token}, additive):
    // once the send is accepted, the saved one goes too, so a lost answer or a failed removal on the
    // phone can never leave it both sent and saved (core/sessions/saved-messages.ts).
    const savedClaim = req.body?.savedClaim
    if (savedClaim && !isFollower()) {
      res.once('finish', () => {
        if (res.statusCode !== 202) return
        void settleSentSaved(sessionId, savedClaim).catch((err) => log.web.warn('v1 send: saved removal failed', { sessionId, error: err instanceof Error ? err.message : String(err) }))
      })
    }
    // Additive: `images` allows an otherwise-empty text turn. Old clients that
    // send no images keep the exact 400-on-empty-text behavior.
    let images: SessionImage[]
    try {
      images = sessionImagesOf(req.body?.images)
    } catch (err) {
      if (sendImageAttachError(res, err)) return
      throw err
    }
    const rawText = req.body?.text
    const text = typeof rawText === 'string' ? rawText : ''
    if (text.trim() === '' && images.length === 0) {
      sendError(res, 400, 'bad_request', 'text (non-empty string) is required')
      return
    }
    // Additive: `voice: true` = the person spoke this and will HEAR the answer
    // (the phone's voice mode). The CLI gets the voice-reply line after the
    // text; every display surface strips it (core/sessions/voice-reply.ts).
    const rawVoice = req.body?.voice
    if (rawVoice !== undefined && typeof rawVoice !== 'boolean') {
      sendError(res, 400, 'bad_request', 'voice must be a boolean')
      return
    }
    const voice = rawVoice === true
    // Additive: `dictationIds` = the phone's recordings its box was dictated in (the `recordingId` each transcript came
    // with): the learning and Voice Accuracy pair the words with them (core/stt/dictation-ids.ts).
    const dictation = asker.person ? dictationOf({ dictationIds: req.body?.dictationIds, dictationText: text }) : undefined
    // Additive: `input` = how the composer's words were entered ('typed' or 'dictated'); with the app the
    // request came from, a person's send says where it came from (core/sessions/sent-from.ts).
    const sentFrom = asker.person ? requestSentFrom(await sendInputOf({ voice, input: req.body?.input ?? (dictation ? 'dictated' : undefined), text })) : null
    // Additive: `interrupt: true` = stop the running turn and deliver this message in a
    // fresh one (the console's "Interrupt & send"); without it a message sent mid-turn
    // joins the turn or waits behind it.
    const rawInterrupt = req.body?.interrupt
    if (rawInterrupt !== undefined && typeof rawInterrupt !== 'boolean') {
      sendError(res, 400, 'bad_request', 'interrupt must be a boolean')
      return
    }
    const interrupt = rawInterrupt === true
    // Additive: `afterTurn: true` = line this message up for after the running turn instead of
    // writing it into the live CLI. Held in the queue, it can be edited or withdrawn until the
    // turn ends; with no turn running it is sent at once. `interrupt` wins when both are set.
    const rawAfterTurn = req.body?.afterTurn
    if (rawAfterTurn !== undefined && typeof rawAfterTurn !== 'boolean') {
      sendError(res, 400, 'bad_request', 'afterTurn must be a boolean')
      return
    }
    const afterTurn = rawAfterTurn === true && !interrupt

    // Cloud-owned session (cloud.exec): the CLI is on THIS box, so it takes the
    // primary-box path below: same durable queue, same session-runner delivery,
    // same images-on-local-disk handling. The bridge exists for sessions on
    // OTHER machines; relaying our own session to the Mac would hand it to a
    // machine with no such process.
    const servedLocally = CLOUD_MODE
      ? (await (await import('../../core/cloud-owned-session.js')).cloudOwnedSession(sessionId)) !== null
      : true
    if (CLOUD_MODE && !servedLocally) {
      // The CLI runs on a different machine than this EC2 replica, so images
      // are saved on the SESSION'S HOST via the narrow bridge-allowlisted
      // `image.save` daemon command (deliberately NOT fs.write: see the
      // containment note in daemon-standalone.ts), then referenced by path in
      // the augmented text the same way the primary-box path does below.
      //
      // Additive: `messageId` lets a retrying client reuse its original id so
      // the durable-queue enqueue is idempotent (a retry after a lost ack can
      // never double-deliver). Shape-gated to the queue's own qm- vocabulary.
      const rawMid = req.body?.messageId
      const clientMessageId = typeof rawMid === 'string' && /^qm-[A-Za-z0-9-]{1,64}$/.test(rawMid)
        ? rawMid : undefined
      // The host's `image.save` takes a picture up to its cap: an oversized one is
      // downscaled and recompressed here to fit, and one that still does not fit is
      // refused now, with the words kept on the phone, never sent without it.
      // Before the stop below: a picture refused here must not have stopped the running turn.
      if (images.length > 0) {
        images = await compressImagesInMemory(images)
        const over = images.findIndex((img) => !fitsImageSaveLimits(img.data))
        if (over >= 0) {
          sendError(res, 413, 'image_too_large', `${images.length === 1 ? 'The picture' : `Picture ${over + 1} of ${images.length}`} is too large to send to this session's host even after shrinking it. Attach it as a file instead.`)
          return
        }
      }
      // The relay carries text only, so the stop goes first and the message after it: the
      // runner's send waits out a stop still settling (claude-code-session.ts handleSend).
      // A stop that did not reach the primary sends nothing, so the words stay in the composer.
      // A repeat of a send this box has already seen (the phone's retry after a lost 202) must
      // not stop the turn that send started.
      const repeated = interrupt && clientMessageId
        ? await (await import('../../core/send-queue.js')).sendSeen(sessionId, clientMessageId)
        : false
      if (interrupt && !repeated) {
        // It makes room for the message that follows, so it is no Stop that keeps the session stopped (person-stop.ts).
        // A session its host judges, the Mac away: the host stops the turn (session-channel/companion-host-ops.ts).
        const ops = await import('../../core/session-channel/companion-host-ops.js')
        const route = await ops.hostRoute(sessionId)
        // Led by this companion: that host ends the turn, and the words go to it after (cloud-session-send.ts).
        const lead = route.kind === 'none' ? await (await import('./session-stop-v1.js')).leadHostOf(sessionId) : null
        const asRelay = (a: { status: number; body: Record<string, unknown> }) => {
          const e = a.body.error as { code?: unknown; message?: unknown } | undefined
          return a.status === 200 ? { ok: true as const } : { ok: false as const, failure: { kind: 'error' as const, status: a.status, code: String(e?.code ?? 'bridge_offline'), message: String(e?.message ?? '') } }
        }
        const stopped = route.kind === 'refuse'
          ? { ok: false as const, failure: { kind: 'error' as const, status: route.status, code: route.code, message: route.message } }
          : route.kind === 'operated'
          ? asRelay(await ops.interruptViaHost(route.t, 'walnut', INTERRUPT_RELAY_TIMEOUT_MS))
          : lead?.control.takesActs(lead.target)
          ? asRelay(await lead.control.interrupt(lead.target, false, req.headers['x-walnut-op-id']))
          : await (await import('./v1-control-relay.js')).callPrimaryControl('interrupt', sessionId, { person: false }, INTERRUPT_RELAY_TIMEOUT_MS)
        if (!stopped.ok) {
          const f = stopped.failure
          if (f.kind === 'error') sendError(res, f.status, f.code, f.message)
          else if (f.kind === 'needs_upgrade') sendError(res, 400, 'session_control_needs_upgrade', f.message)
          else sendError(res, 503, 'bridge_offline', f.message)
          return
        }
      }
      // The voice hint rides IN the relayed text: the primary keeps the block
      // where it is when it adds its own hints (hint-format.ts splitHinted).
      // The app it was sent from rides beside the words, never in them: an older leader ignores the field.
      // Pictures alone have no words to frame, and a bare picture line reads as the user's: anyone else's says what it is.
      const words = await frameForRelay(text.trim() || asker.person ? text : 'See the attached pictures.', asker)
      await cloudSend(res, sessionId, voice ? applyVoiceReply(words) : words, images, clientMessageId, { threadId: namedThread, person: asker.person, ...asker.wire, ...(namedBox ? { threadBox: namedBox } : {}), ...((namedPress ?? holdBox) ? { threadPress: namedPress ?? holdBox } : {}), ...(sentFrom ? { sentFrom: sentFromArg(sentFrom) } : {}), ...(dictation ? { dictationIds: dictation.ids } : {}) })
      return
    }

    const steps = (await import('../../core/sessions/send-steps.js')).sendSteps('mobile:send')
    clock = steps
    const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
    const record = await getSessionByClaudeId(sessionId)
    steps.mark('record')
    if (!record) {
      sendError(res, 404, 'not_found', `Session not found: ${sessionId}`)
      return
    }

    // Save images to disk and reference them by path in the augmented message:
    // the CLI's stdin only takes text, so it reads the files with its Read tool.
    // Same "[Images attached …]" prefix format as the WS session-chat path.
    // Remote sessions: RemoteSessionManager.prepareOutbound() uploads the local
    // files and rewrites the paths on the way to the exec host (no work here).
    //
    // All or nothing: a picture that cannot be saved refuses the send (the phone
    // keeps the words and the pictures), never sends the words without it.
    let enqueueText: string | undefined
    let savedPaths: string[] = []
    if (images.length > 0) {
      try {
        savedPaths = (await savePicturesToDisk(images)).map((s) => s.filePath)
      } catch (err) {
        log.web.warn('mobile session images not saved; the send is refused', { sessionId, error: err instanceof Error ? err.message : String(err) })
        if (sendImageAttachError(res, err)) return
        throw err
      }
      enqueueText = withImagePaths(text, savedPaths)
    }
    steps.mark('pictures')

    // Additive idempotency (parity with the cloud relay): a retrying phone
    // reuses its original qm- id, so a retry after a lost 202 can't enqueue
    // the same turn twice.
    const rawMid = req.body?.messageId
    const clientMessageId = typeof rawMid === 'string' && /^qm-[A-Za-z0-9-]{1,64}$/.test(rawMid)
      ? rawMid : undefined
    // His Acknowledge of a question he has answered, or one asked in other words since his card drew it (`threadSaw`, additive), closes nothing, and an option that question never offered picks nothing: refused, as the console's.
    const unasked = namedThread && asker.person ? await (await import('../../core/org/held-send.js')).sendRefused({ taskId: record.taskId, threadId: namedThread, text, press: namedPress, box: namedBox, key: clientMessageId }) : undefined
    if (unasked) {
      sendError(res, 409, 'question_changed', unasked)
      return
    }
    // The phone's sends carry the same message hints as the console's
    // (core/hints/hint-send.ts): a rich session answers the phone in the same
    // style, and a voice send asks for the voice-reply hint, which goes last
    // (it overrides the output style for this one reply).
    // His words on a thread holding a live decision (a letter, a Board choice) answer it, once by the
    // qm- id, never from an automated client: the one judgment every arrival makes (core/org/follow-up-answer.ts).
    // The 202 is an ordinary accepted send to an older app: its thread Follow up keeps no chat bubble.
    const answer = record.taskId
      ? await (await import('../../core/org/follow-up-answer.js')).answerFollowUp({
        taskId: record.taskId, text, person: asker.person, ...(namedThread ? { threadId: namedThread } : {}), ...(namedBox ? { box: namedBox } : {}), ...drewToUnasked(namedPress),
        ...(savedPaths.length ? { images: savedPaths } : {}), ...(clientMessageId ? { clientId: clientMessageId } : {}),
      })
      : null
    steps.mark('answer')
    if (answer?.kind === 'letter') {
      if (answer.delivery.status === 'failed') {
        // On the letter, not delivered: the app keeps his words, and its resend of this id delivers that turn.
        sendError(res, 502, 'letter_answer_not_delivered', `Your answer is on the letter but did not reach the task${answer.delivery.reason ? ` (${answer.delivery.reason})` : ''}. Send it again.`)
        return
      }
      res.status(202).json({ messageId: clientMessageId ?? `letter-${answer.letterId}`, answeredLetter: { id: answer.letterId, threadId: answer.threadId } })
      return
    }
    if (answer?.kind === 'choice') {
      res.status(202).json({ messageId: clientMessageId ?? `choice-${answer.threadId}`, answeredChoice: { board: answer.board, id: answer.choiceId, threadId: answer.threadId } })
      return
    }
    const outputMode = await prepareHintedSend(sessionId, record, enqueueText ?? text, {
      sentBy: asker.person ? 'person' : 'agent', sentFrom, ...(voice ? { requested: { 'voice-reply': {} } } : {}),
      // A retry reuses its qm- id: an Org node's Threads file it once (core/org/thread-capture.ts).
      ...(clientMessageId ? { threadKey: clientMessageId } : {}),
      // Sent from a thread's Follow up: filed under that thread (the console's `session:send` threadId),
      // and the box of its card it was typed in (`threadRe`, `threadReAt`: threads_box_input, additive).
      ...(namedThread ? { threadId: namedThread } : {}),
      ...(namedBox ? { threadBox: namedBox } : {}), ...(namedPress ? { threadPress: namedPress } : {}), ...(holdBox ? { holdBox } : {}),
      clock: steps,
    })
    steps.mark('hints')
    const cliText = outputMode.enqueueText
    const { sendMessageToSession, findQueuedMessage, settledLineUuid } = await import('../../core/session-message-queue.js')
    // The same repeat on the primary: a row still queued or already settled under this id is a
    // retry, and it must not stop the turn the first send started.
    const settledLine = clientMessageId && !(await findQueuedMessage(clientMessageId))
      ? await settledLineUuid(clientMessageId) : undefined
    // A repeat after a lost 202 of a line that already ran: nothing to send, and a
    // fresh enqueue would spawn a CLI for a turn that never comes (core/sessions/resend-already-ran.ts).
    if (settledLine && clientMessageId) {
      const { resendAlreadyRan } = await import('../../core/sessions/resend-already-ran.js')
      if (await resendAlreadyRan({ sessionId, host: record.host, lineUuid: settledLine, messageIds: [clientMessageId] })) {
        res.status(202).json({ messageId: clientMessageId, alreadyDelivered: true })
        return
      }
    }
    const interruptNow = interrupt && !(clientMessageId
      && ((await findQueuedMessage(clientMessageId)) || settledLine))
    steps.mark('repeat')
    const msg = await sendMessageToSession(sessionId, text, {
      source,
      taskId: record.taskId,
      ...(cliText !== text ? { enqueueMessage: cliText } : {}),
      // The send's own id, else the one his message was filed under (hint-send.ts rowId): the row is that message.
      ...(clientMessageId ? { messageId: clientMessageId } : outputMode.rowId ? { messageId: outputMode.rowId } : {}),
      ...(interruptNow ? { interrupt: true } : {}),
      ...(afterTurn ? { afterTurn: true } : {}),
      ...(dictation ? { dictation } : {}),
      hinted: true,
      clock: steps,
    })
    steps.mark('enqueue')
    await outputMode.commit()
    steps.mark('commit')
    if (!namedThread && asker.person) await (await import('../../core/sessions/hold-box.js')).saidInHoldBox(record.taskId, { id: msg.id, sessionId: msg.sessionId ?? sessionId, text, images: savedPaths }, holdBox)
    const { isAfterTurnHold } = await import('../../core/sessions/queue-after-turn.js')
    const heldForTurn = afterTurn && isAfterTurnHold(msg)
    log.web.info('mobile session send accepted', { sessionId, messageId: msg.id, imageCount: images.length, voice, interrupt, afterTurn: heldForTurn })
    // Sent to a session an engine switch replaced: it went to the task's current session
    // (engine-switch.ts activeSessionFor), which a client shows instead.
    res.status(202).json({
      messageId: msg.id, ...(heldForTurn ? { afterTurn: true } : {}),
      ...(msg.sessionId && msg.sessionId !== sessionId ? { deliveredTo: msg.sessionId } : {}),
    })
  } catch (err) {
    next(err)
  } finally {
    clock?.done({ sessionId: String(req.params.id ?? '') })
  }
}

// ─── GET /sessions/:id/messages/:messageId ──────────────────────────────────
//
// What became of a message the companion answered `queued` for. Read-only: it
// never sends anything, so a phone may ask as often as it likes. The phone
// keeps a held bubble until this says it went (`delivered`) or it never will
// (`not_sent` / `unknown`, with the sentence to show). Only the companion holds
// messages; the primary answers 404 (it never says `queued`).

export async function getSessionMessageStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const sessionId = String(req.params.id ?? '')
    const messageId = String(req.params.messageId ?? '')
    if (!SID_RE.test(sessionId) || !/^qm-[A-Za-z0-9-]{1,64}$/.test(messageId)) {
      sendError(res, 400, 'bad_request', 'Invalid session or message id')
      return
    }
    if (!CLOUD_MODE) {
      sendError(res, 404, 'not_found', 'This server holds no messages: a send it accepts goes to the session at once')
      return
    }
    const { sendStatus } = await import('../../core/send-queue.js')
    res.status(200).json({ messageId, ...(await sendStatus(sessionId, messageId)) })
  } catch (err) {
    next(err)
  }
}
