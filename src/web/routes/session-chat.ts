/**
 * Session-chat route — bridges WebSocket RPC to the event bus for
 * Claude Code session lifecycle (start, send, queue management).
 *
 * Thin layer: validates payload and emits to the bus or calls queue functions.
 * SessionRunner (subscribed to the bus) handles the actual session management.
 */

import { keepStoreWork } from '../../lib/kept-work.js'
import { settleSentSaved } from '../../core/sessions/saved-messages.js'
import { registerMethod } from '../ws/handler.js'
import { bus, EventNames } from '../../core/event-bus.js'
import { VALID_SESSION_EFFORT_IDS, resolveModelSwitchValue } from '../../core/types.js'
import type { SessionEffort, SessionEngine, SessionMode } from '../../core/types.js'
import { normalizeEngine } from '../../core/agents/engine-registry.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../core/session-tracker.js'
import { getSessionPendingPermissions } from '../../core/sessions/session-lifecycle.js'
import { sendMessageToSession, getQueue, settledLineUuid } from '../../core/session-message-queue.js'
import { dictationEventFields, dictationOf } from '../../core/stt/dictation-ids.js'
import { requestSentFrom } from '../../core/sessions/sent-from.js'
import { heldRows, PROMPT_HOLD_REASON } from '../../providers/line-consumption.js'
import { sessionStreamBuffer } from '../session-stream-buffer.js'
import { prepareHintedSend } from '../../core/hints/hint-send.js'
import { requestedHintsOf } from '../../core/hints/hint-request.js'
import { parseSideLaneKey } from '../../core/sessions/side-thread-fork.js'
import { launchPromptFor, startLaunchPromptRegistry } from '../../core/sessions/launch-prompts.js'
import { editQueued, queueOf, queuedChange } from '../../core/sessions/queued-change.js'
import type { RowCaller } from '../../core/sessions/person-row-guard.js'
import { getSideQuestion } from '../../core/side-questions.js'
import { buildReferenceCards, appendReferenceCards, stripReferenceCards } from '../../core/sessions/reference-cards.js'
import { saveSessionPictures } from './images.js'
import { log } from '../../logging/index.js'
import { sessionRunner } from '../../providers/claude-code-session.js'
import { readTeamConfig, findTeammateJsonlPaths, writeToInbox, extractTeamsFromLeadJsonl, findSubagentJsonlByPrompt, getLeadSessionJsonlPath, findAllSubagentJsonlsForAgent, teamFilesHost, readTeamConfigRemote, extractTeamsFromLeadJsonlRemote, readRemoteSubagentJsonls } from '../../core/team-reader.js'
import { ActiveTabPoller, readFullFile, parseJsonlLines } from '../../providers/subagent-poller.js'
import { refuseRealHomeWrite } from '../../providers/ephemeral-session-gate.js'
import { broadcastEvent } from '../ws/handler.js'
import { hasAiOnly, redactAiOnly } from '../../lib/ai-only-envelope.js'
import { attachmentHeaderBlock } from '../../lib/attachment-headers.js'
import { attributedUnlessAutomated } from '../../core/sessions/send-frame.js'
import { rpcCallerIsPerson } from '../ws/rpc-caller.js'
import { ambientStandIn } from '../../core/sessions/stand-in-client.js'
import { resendSource, socketSource, socketStopper } from '../../core/sessions/send-sent-by.js'
import { OUTSIDE_CALLER_SID } from './changed-by.js'
import { oneSendAtATime, sameSendSettled } from '../../core/sessions/send-once.js'
import { readHostOf } from '../../core/sessions/session-row-owner.js'
import type { StepClock } from '../../lib/step-clock.js'
// A send's step line (`session:send steps` / `session:send slow`): core/sessions/send-steps.ts.
// 2026-12-03, 38% of the Mac's sends were over the 200 ms send budget with the server's part 50 to
// 130 ms, and no line said where those went.
import { sendSteps } from '../../core/sessions/send-steps.js'
import { followUpThreadOf } from '../../core/org/thread-follow-up-intent.js'
import { boxRefOf, drewToUnasked, pressOfWire, threadPressOf, QUESTION_CHANGED } from '../../core/org/box-ref.js'
import { pressedAt } from '../../core/org/held-press.js'
import { isFollower } from '../../core/server-role.js'
import { refusal } from '../../lib/coded-refusal.js'

/**
 * v4 uuid, and ONLY v4. The value becomes the CLI's own transcript-line uuid
 * (harness contract: stream-json `uuid` → `createUserMessage`), so anything the
 * CLI would not have minted itself is rejected rather than quietly passed on:
 * a malformed id would key a thread anchor to a line nobody can find.
 */
const V4_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Register session-chat RPC methods on the WebSocket handler.
 */

/** The key of one send: its session and user line (core/sessions/send-once.ts); none without a uuid. */
function sendKeyOf(payload: unknown): string | undefined {
  const p = payload as { sessionId?: unknown; userUuid?: unknown } | null
  return p && typeof p.sessionId === 'string' && typeof p.userUuid === 'string' ? `${p.sessionId}\n${p.userUuid}` : undefined
}

/** A parked row's next automatic try, as the chat's queue read names it (sessions/delivery-retry.ts retryTimesOf). */
function autoRetryOf(at: number | undefined): { autoRetryAt?: string } {
  return at === undefined ? {} : { autoRetryAt: new Date(at).toISOString() }
}

/** The sender a start from a socket that is not the person's names (send-frame.ts frames its words as Walnut's). */
const NOT_PERSON_SOCKET = 'a local client that is not the person'

export function registerSessionChatRpc(): void {
  // Feeds `session:get-queue`'s launchPrompt field below.
  startLaunchPromptRegistry()

  registerMethod('session:start', async (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:start requires an object payload')
    }
    const data = payload as Record<string, unknown>

    if (typeof data.message !== 'string') {
      throw new Error('session:start requires message (string)')
    }

    log.web.info('session start via RPC', { taskId: data.taskId, host: data.host, cwd: data.cwd, mode: data.mode })
    if (isFollower() && rpcCallerIsPerson()) {
      // For the companion's own machine while it leads: started there, or why not (leader/start-doors.ts).
      const text = (k: string) => (typeof data[k] === 'string' && data[k] ? data[k] as string : undefined)
      const { launchAs } = await import('../../core/leader/start-doors.js')
      const own = await launchAs({ person: true, unproven: false }, {
        message: data.message, cwd: text('cwd') ?? '', host: text('host'), taskId: text('taskId'), project: text('project'),
        mode: text('mode'), model: text('model'), effort: text('effort'), engine: text('engine'), needsPrimary: [!text('cwd') && !text('taskId') && 'a start that names no folder'], source: 'web-ui',
      })
      if (own?.kind === 'answer') {
        const error = own.body.error as { code?: string; message?: string } | undefined
        if (error) throw refusal(error.code ?? 'not_started', error.message ?? 'Nothing was started. Start again in a moment.', own.status)
      } else if (own) throw refusal('primary_back', 'Your Mac just came back. Start again in a moment.', 409)
      if (own) return
    }
    // One session per task (core/sessions/one-session-per-task.ts): a start for a
    // task that already holds a conversation continues it.
    if (typeof data.taskId === 'string' && data.taskId) {
      const { continueTaskConversation, conversationToContinue } = await import('../../core/sessions/task-session-claim.js')
      const conversation = (await conversationToContinue(data.taskId, { retire: true }))?.record
      if (conversation) {
        // The console's composer is the person's only from the person's own socket (ws/rpc-caller.ts,
        // which decides it in enforce): any other socket's words continue the conversation as an
        // outside caller's, never his, as its new-session start below frames them.
        await continueTaskConversation(conversation, { text: data.message, ...(rpcCallerIsPerson() ? {} : { callerSid: OUTSIDE_CALLER_SID }) })
        return
      }
    }
    const { escapeHintTags } = await import('../../core/hints/hint-format.js')
    bus.emit(EventNames.SESSION_START, {
      taskId: typeof data.taskId === 'string' ? data.taskId : '',
      message: escapeHintTags(data.message),
      // The console's composer: a person typed it, unless a browser under automation did, or the
      // socket is not the person's (ws/rpc-caller.ts): then its words are framed as Walnut's.
      ...(rpcCallerIsPerson() ? attributedUnlessAutomated('ui:typed-message') : { attributionSource: ambientStandIn()?.label ?? NOT_PERSON_SOCKET }),
      cwd: typeof data.cwd === 'string' ? data.cwd : undefined,
      project: typeof data.project === 'string' ? data.project : undefined,
      mode: typeof data.mode === 'string' ? data.mode : undefined,
      model: typeof data.model === 'string' ? data.model : undefined,
      effort: typeof data.effort === 'string' && VALID_SESSION_EFFORT_IDS.has(data.effort)
        ? (data.effort as SessionEffort) : undefined,
      host: typeof data.host === 'string' ? data.host : undefined,
      engine: normalizeEngine(data.engine),
    }, ['session-runner'], { source: 'web-ui' })
    if (typeof data.taskId === 'string') {
      const { fileLaunchWords } = await import('../../core/sessions/user-asks.js')
      void keepStoreWork(fileLaunchWords({ taskId: data.taskId, message: data.message, source: 'web-ui', person: rpcCallerIsPerson() }))
    }
  })

  registerMethod('session:send', (payload: unknown) => {
    // A send that took a second or more says which step held it (2026-12-01: four sends waited 4 to
    // 21 s before they were queued while the loop itself never stalled a second).
    const clock = sendSteps('session:send')
    return oneSendAtATime(sendKeyOf(payload), async () => {
      clock.mark('turn')
      const answer = await sendRpc(payload, clock)
      // A saved message (Save for later) sent under its claim leaves the saved ones in this same
      // request: sent and still saved can never both be true (core/sessions/saved-messages.ts).
      const p = payload as { sessionId?: unknown; savedClaim?: unknown }
      // A replica holds no saved messages of its own: there the client's removal (relayed) does it.
      if (p.savedClaim && typeof p.sessionId === 'string' && !(await import('../../core/server-role.js')).isFollower()) {
        await settleSentSaved(p.sessionId, p.savedClaim)
          .catch((err) => log.web.warn('session:send saved removal failed', { sessionId: p.sessionId, error: err instanceof Error ? err.message : String(err) }))
      }
      return answer
    })
      .finally(() => clock.done({ sessionId: (payload as { sessionId?: unknown } | null)?.sessionId }))
  })
  async function sendRpc(payload: unknown, clock: StepClock): Promise<unknown> {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:send requires an object payload')
    }
    const data = payload as Record<string, unknown>

    if (typeof data.sessionId !== 'string' || typeof data.message !== 'string') {
      throw new Error('session:send requires sessionId (string) and message (string)')
    }
    // The composer's words are the person's only from the person's own socket (ws/rpc-caller.ts);
    // any other socket sends as what it is, as a non-person HTTP send does (send-sent-by.ts socketSource).
    const source = socketSource('ui')
    const person = source === 'ui'

    // Optional pre-assigned uuid for the CLI's own user line. Validated here (the
    // one entry point) so a bad value can never reach the queue or the FIFO
    // envelope; absent is the normal case and changes nothing downstream.
    if (data.userUuid !== undefined && (typeof data.userUuid !== 'string' || !V4_UUID_RE.test(data.userUuid))) {
      throw new Error('session:send userUuid must be a v4 UUID string')
    }
    const userUuid = typeof data.userUuid === 'string' ? data.userUuid : undefined
    // The recordings dictated into the composer this came from (optional; an older client sends none).
    const dictation = dictationOf(data)

    // Process images: save to disk and embed file paths in the message.
    //
    // `imageRefs` (filenames already uploaded via POST /api/images/upload) is the
    // path web clients take — base64 bytes must never ride a WS frame, which the
    // server caps at 4MB and enforces by CLOSING the socket with code 1009 before
    // any handler runs. Inline `images` stays supported for REST/legacy callers.
    //
    // Every picture is kept or the send is refused here, before anything is queued:
    // the RPC's error reaches the composer, which keeps the words and the pictures
    // (sendSessionMessage: thrown = refused). A stale upload, an unsupported type or
    // a failed save used to be skipped, and the words went on alone.
    let augmentedMessage = data.message as string
    const savedPaths = await saveSessionPictures(data.images, data.imageRefs)
    clock.mark('pictures')

    if (savedPaths.length > 0) {
      augmentedMessage = `${attachmentHeaderBlock('images', savedPaths)}${data.message}`
    }

    // Check if this is an embedded session — route to SubagentRunner instead of CLI queue
    const record = await getSessionByClaudeId(data.sessionId)
    clock.mark('record')

    // A FILED side thread stays filed. Its process was retired on purpose, so a send
    // would cold-resume a fork the user put away — and a lane session is hidden from
    // every session list while `threadRecords()` skips archived rows, so nothing would
    // ever reap it either. Scoped to `side:` lanes: an ordinary archived session keeps
    // its existing resume-on-send behaviour.
    //
    // The ROW is the authority on "the user put this away", not the record flag: a
    // thread filed within its first seconds keeps its process on purpose (killing a
    // fork that never wrote a transcript would strand it), so `archived` is still
    // false there while `archivedAt` is already stamped. Only side lanes pay the
    // extra read, and only when the record flag has not already answered.
    const sideLane = parseSideLaneKey(record?.lane)
    if (sideLane) {
      const filed = record?.archived || !!(await getSideQuestion(
        sideLane.parentSid, sideLane.threadId,
      ).catch(() => undefined))?.archivedAt
      if (filed) throw new Error('side thread is archived — restore it before following up')
    }

    // Remote image transfer: RemoteSessionManager.prepareOutbound() uploads local images
    // and rewrites paths inside start() and writeMessage(). No manual transfer needed here.

    if (record?.provider === 'embedded') {
      const messageId = `emb-${Date.now()}`

      bus.emit(EventNames.SUBAGENT_SEND, {
        runId: data.sessionId,
        message: augmentedMessage,
      }, ['subagent-runner'], { source: 'web-ui' })

      // Notify main-ai (which forwards to web-ui) that the message was queued
      bus.emit(EventNames.SESSION_MESSAGE_QUEUED, {
        sessionId: data.sessionId,
        messageId,
        message: data.message as string,
        source,
        ...dictationEventFields(dictation),
      }, ['main-ai'], { source: 'web-ui' })

      return { messageId }
    }

    // Validate the model: a legacy picker alias (mapped through
    // SESSION_MODEL_CLI_MAP) or a catalog value from GET /:id/models (passed
    // through verbatim — the CLI is the authority). Shared validator with the
    // HTTP /model route; invalid values silently drop (RPC semantics, no 400).
    const cliModelResolved = typeof data.model === 'string' ? resolveModelSwitchValue(data.model) : null
    const model = cliModelResolved !== null ? (data.model as string) : undefined
    // NOTE: reasoning-effort is NOT changed here. Mid-session effort switches go
    // through POST /api/sessions/:id/effort → applyEffort() (apply_flag_settings
    // control_request, no respawn).

    // A mode this session may not take refuses the whole send, before its model is changed.
    if (record && typeof data.mode === 'string') await (await import('../../core/sessions/cloud-chat-lane.js')).assertModeFree(record, data.mode)

    // Model switch: SAME live mechanism as the /model route — apply_flag_settings
    // control_request (no respawn, running turn untouched) + persisted cliModel for
    // cold resume.
    if (model && cliModelResolved) {
      const cliModel = cliModelResolved
      await updateSessionRecord(data.sessionId, { cliModel })
      log.web.info('session:send RPC model switch (live apply)', { sessionId: data.sessionId, model, cliModel })
      const live = await sessionRunner.getOrAttachLiveSession(data.sessionId as string).catch(() => undefined)
      if (live) {
        live.applyModel(cliModel)
          .then(() => live.refreshAppliedSettings('model-change'))
          .catch((err) => log.web.warn('session:send live model apply failed — persisted for next spawn', {
            sessionId: data.sessionId, cliModel, error: err instanceof Error ? err.message : String(err),
          }))
      }
    }
    // Mode switch: confirm against a live CLI before persistence. A stopped
    // session stores the requested mode for its next cold resume.
    if (typeof data.mode === 'string') {
      const nextMode = data.mode as SessionMode
      const application = await sessionRunner.changePermissionMode(data.sessionId, nextMode)
      const { pickedModeFields } = await import('../../core/sessions/imported-mode.js')
      await updateSessionRecord(data.sessionId, { mode: nextMode, modeChosen: true, ...pickedModeFields(record) })
      log.web.info('session:send RPC mode switch confirmed', {
        sessionId: data.sessionId, mode: nextMode, application,
      })
    }

    // Pure model switch (no message text): the live apply above did all the work —
    // nothing to enqueue, no turn to trigger. (The old path needed an empty-message
    // send to force a respawn; the new one doesn't respawn at all.)
    if (model && !(data.message as string).trim()) {
      return { messageId: `model-switch-${Date.now()}` }
    }

    // A send that names a thread holding a live decision (a letter, a Board choice) answers it with
    // his words, once by the send's own id, instead of reaching the chat as a follow-up; his answer
    // from a card names no thread and finds its letter. Only the person's own socket answers
    // (ws/rpc-caller.ts): the one judgment every arrival makes (core/org/follow-up-answer.ts).
    // Before the retry branch: a Retry or a resend after a lost receipt finds the same answer.
    const namedThread = followUpThreadOf(data.threadId)
    const namedBox = namedThread ? boxRefOf(data.threadRe, data.threadReAt, data.threadReplies, data.threadReply, data.threadDrewTo) : undefined
    const namedPress = namedThread ? threadPressOf(data) : undefined
    // One id for a thread send, made of its line's uuid, the same every time it is asked: a host that took it while this server
    // was away files his words, and answers the question, under it too (org/delivered-send-filing.ts), so they stand once.
    const ownId = namedThread && person && userUuid ? `qm-u-${userUuid}` : undefined
    // Kept by the page while this server was away (web/src/api/kept-writes.ts): the send it is may have
    // gone through (its answer was lost), and the question it answers may wait no more (core/org/held-send.ts).
    const late = namedThread && person && userUuid ? pressedAt(data.pressed_ago) : undefined
    if (late) {
      const same = await sameSendSettled({ sessionId: data.sessionId, host: record?.host, taskId: record?.taskId, userUuid, message: data.message as string, source: resendSource(person), autoResend: true })
      if (same.state === 'queued') return { messageId: same.messageId, ...(same.enqueuedAt ? { enqueuedAt: same.enqueuedAt } : {}) }
      if (same.state === 'ran') return { messageId: `ran-${userUuid}`, alreadyDelivered: true }
      const held = await import('../../core/org/held-send.js')
      const atHost = record?.taskId ? await held.lateAnswerAtHost({ taskId: record.taskId, threadId: namedThread!, sessionId: data.sessionId, host: record.host, lineUuid: userUuid!, messageId: ownId! }) : 'no'
      if (atHost === 'there') return { messageId: ownId, alreadyDelivered: true }
      if (atHost === 'ask-again') throw new Error('needs_leader: needs_mac')
      if (record?.taskId && await held.lateSendAnswersAnother({
        taskId: record.taskId, threadId: namedThread!, text: data.message as string, person, clientId: ownId!, at: late, press: namedPress, box: namedBox,
      })) throw new Error(QUESTION_CHANGED)
    }
    // His Acknowledge of a question he has answered, or one asked in other words since his card drew it, closes nothing, and an option that question never offered picks nothing (core/org/held-send.ts).
    const unasked = namedThread && person ? await (await import('../../core/org/held-send.js')).sendRefused({ taskId: record?.taskId, threadId: namedThread, text: data.message as string, press: namedPress, box: namedBox, key: ownId }) : undefined
    if (unasked) throw refusal('question_changed', unasked, 409)
    // Named with no thread: the box of a thing a close left him, which no card holds (core/sessions/hold-box.ts).
    const holdBox = !namedThread && person ? pressOfWire(data) : undefined
    const answer = record?.taskId
      ? await (await import('../../core/org/follow-up-answer.js')).answerFollowUp({
        taskId: record.taskId, text: data.message as string, person, ...(namedThread ? { threadId: namedThread } : {}), ...(namedBox ? { box: namedBox } : {}), ...drewToUnasked(namedPress),
        ...(savedPaths.length ? { images: savedPaths } : {}), ...(ownId ?? userUuid ? { clientId: ownId ?? userUuid } : {}),
        ...(data.confirmLetterAnswer === true ? { confirmOnly: true } : {}),
      })
      : null
    if (answer?.kind === 'letter') {
      if (answer.delivery.status === 'failed') {
        // His words are on the letter, its delivery failed: the box keeps them, and a Retry delivers that turn.
        throw new Error(`Your answer is on the letter but did not reach the task${answer.delivery.reason ? ` (${answer.delivery.reason})` : ''}. Retry to send it again.`)
      }
      return { messageId: `letter-${answer.letterId}`, answeredLetter: { id: answer.letterId, threadId: answer.threadId } }
    }
    if (answer?.kind === 'choice') return { messageId: `choice-${answer.threadId}`, answeredChoice: { board: answer.board, id: answer.choiceId, threadId: answer.threadId } }
    clock.mark('letter')
    // A client asking whether a lost send answered a letter never enqueues anything.
    if (data.confirmLetterAnswer === true) return { notKept: true }

    // User-initiated send to a remote session = a deliberate retry. Forget any
    // cached connection failure (e.g. after the user refreshed their SSH credentials) so processNext
    // reconnects fresh instead of fast-failing against the 60s failure cache.
    if (record?.host) {
      const { clearDaemonFailureCache } = await import('../../providers/daemon-connection.js')
      clearDaemonFailureCache(record.host)
    }

    // RETRY OF A FAILED DELIVERY (inc-1786774073558): a --resume spawn failure
    // reverts its batch to 'pending' (the text must survive) AND tells the UI the
    // batch failed. If Retry then enqueued a fresh copy, the queue held the same
    // words twice and the next batch joined both with '\n\n' — the CLI received
    // the user's message DUPLICATED inside one enqueue line, which is exactly what
    // the canonical JSONL showed (two identical 364-byte halves).
    // The surviving row is already queued and drainable, so a retry must only
    // re-trigger delivery. Falls through to a normal enqueue when the row is gone
    // (already drained / deleted), so a retry can never silently do nothing.
    let retryLine: string | undefined
    if (typeof data.retryOf === 'string' && data.retryOf) {
      // A PARKED row is invisible to markProcessing, so a re-drain alone would do
      // nothing: an explicit Retry or Send now un-parks it first. Re-trigger
      // delivery only, never a second enqueue: the bubble already exists under
      // this very id (core/sessions/send-now.ts, shared with message_send_now).
      const { sendQueuedNow } = await import('../../core/sessions/send-now.js')
      const again = await sendQueuedNow({
        sessionId: data.sessionId, messageId: data.retryOf, taskId: record?.taskId,
        message: data.message as string, source: resendSource(person), unpark: person && data.autoResend !== true,
      })
      if (again.sent) return { messageId: data.retryOf }
      // The row is the host's and the host could not be asked: it may even have sent it. Said as
      // an error (the bubble stays failed, its Retry asks again), never a second copy queued here.
      if (again.why === 'unavailable') throw new Error(again.reason ?? 'The host that runs this session cannot be reached right now; try again in a moment.')
      // Still queued, set aside (a resend by itself never puts a parked row back in line): that row
      // is this send, here or on the session's host, never a copy (review B2: a host's parked row was
      // queued again here, since the lookup below reads only this server's queue).
      if (again.why === 'parked') return { messageId: data.retryOf }
      // The first send reached the queue but its answer was lost (the socket dropped after the
      // server took it), or its line already ran: the same send again is that send, never a second
      // copy (core/sessions/send-once.ts; the client resends by itself, hooks/send-auto-retry.ts).
      retryLine = await settledLineUuid(data.retryOf)
      const same = await sameSendSettled({
        sessionId: data.sessionId, host: record?.host, taskId: record?.taskId, userUuid, lineUuid: retryLine,
        message: data.message as string, source: resendSource(person), autoResend: data.autoResend === true,
      })
      if (same.state === 'queued') return { messageId: same.messageId, ...(same.enqueuedAt ? { enqueuedAt: same.enqueuedAt } : {}) }
      if (same.state === 'ran') return { messageId: data.retryOf, alreadyDelivered: true }
      log.web.info('session:send retry — original row no longer queued, enqueueing fresh', {
        sessionId: data.sessionId, messageId: data.retryOf, lineUuid: retryLine,
      })
    }

    // Message hints (rich output, reply language, the question number the
    // client asks for in `hints`, ...): the registry decides which ones this send
    // carries and composes them as <system-reminder> blocks around the text the
    // CLI receives (core/hints/hint-send.ts, shared with the phone and the relay).
    // Reference cards: a composer pill (`<task-ref/>` / `<session-ref/>` /
    // `<project-ref/>`) reaches the CLI unchanged, but on its own it is an opaque
    // id — the model would have to spend a tool call just to learn what the human
    // pointed at. Append one compact line per referenced entity, resolved from the
    // local store. Machine text, so the display projection strips it back out
    // (core/sessions/reference-cards.ts). Slash commands are skipped for the same
    // reason output-mode skips them: the CLI only treats input as a command when
    // the RAW string startsWith('/'), and an append lands inside the command's
    // argument string. Sits here, after the retry / model-switch returns above,
    // because those never enqueue and the store reads would be wasted. Best-effort
    // — buildReferenceCards never throws.
    if (!(data.message as string).startsWith('/')) {
      const refCards = await buildReferenceCards(data.message as string)
      if (refCards) augmentedMessage = appendReferenceCards(augmentedMessage, refCards)
    }
    clock.mark('refCards')

    // Engine switch (core/sessions/engine-switch.ts): the composer picked another
    // engine, so this message starts the task's new session instead of reaching
    // this one. The switch answers once it is checked; the panel follows the task.
    const switchTo = data.switchEngine as { engine?: unknown; model?: unknown; effort?: unknown; permissionMode?: unknown } | undefined
    if (switchTo && typeof switchTo.engine === 'string' && record?.taskId) {
      // The message starts the task's new session, but it is still the user's request to an Org
      // node: the switch files it as one of its Threads with the new session's id once it names that
      // session (core/sessions/engine-switch-words.ts), so that session's turn end places it. Only the
      // person's words: never a browser under automation's or a test run's.
      const [{ requestEngineSwitch }, { defaultCarry }] = await Promise.all([import('../../core/sessions/engine-switch.js'), import('../../core/sessions/engine-switch-loss.js')])
      const out = await requestEngineSwitch({
        taskId: record.taskId, engine: switchTo.engine as SessionEngine, message: augmentedMessage, displayText: data.message as string,
        ...(typeof switchTo.model === 'string' && switchTo.model ? { model: switchTo.model } : {}),
        ...(typeof switchTo.effort === 'string' ? { effort: switchTo.effort as SessionEffort } : {}),
        ...(typeof switchTo.permissionMode === 'string' ? { permissionMode: switchTo.permissionMode as SessionMode } : {}),
        ...(dictation ? { dictation } : {}),
        source, detach: true, fileWords: person, ...(await defaultCarry()),
      })
      log.web.info('session:send RPC engine switch', { sessionId: data.sessionId, taskId: record.taskId, engine: switchTo.engine, state: out.state })
      // It starts a session and queues no message, so its dictations are paired here.
      // On the leader only, as the listener (a follower's recordings are the leader's to pair).
      if (dictation) {
        const [{ noteSentWithDictations }, { isFollower }] = await Promise.all([
          import('../../core/stt/learn-from-sends.js'), import('../../core/server-role.js'),
        ])
        if (!isFollower()) noteSentWithDictations(data.message as string, dictation)
      }
      return { messageId: out.switchId, engineSwitch: out }
    }

    const outputMode = await prepareHintedSend(data.sessionId, record, augmentedMessage, {
      requested: requestedHintsOf(data.hints), sentBy: person ? 'person' : 'agent', clock,
      // The app the socket said it is (web or the Mac app) and how the words were entered: Walnut's
      // voice input names its takes (dictationIds); voice mode reads as voice (core/sessions/sent-from.ts).
      sentFrom: requestSentFrom(dictation ? 'dictated' : 'typed'),
      // Sent from a thread's Follow up on the Org page's Threads (core/org/thread-capture.ts), and
      // the box of its card it was typed in (threads_box_input: additive, an unknown one is ignored).
      ...(namedThread ? { threadId: namedThread } : {}),
      ...(namedBox ? { threadBox: namedBox } : {}), ...(namedPress ? { threadPress: namedPress } : {}), ...(holdBox ? { holdBox } : {}),
      ...(ownId ? { threadKey: ownId } : {}),
      ...(userUuid ? { userUuid } : {}),
      // His late words are filed as said when he said them: what came since is still his to read.
      ...(late ? { threadAt: late } : {}),
      // A Retry that falls through to a fresh enqueue: its words were filed when first sent.
      ...(typeof data.retryOf === 'string' && data.retryOf ? { threads: false } : {}),
    })
    augmentedMessage = outputMode.enqueueText
    clock.mark('hints')

    // Enqueue and notify in one call. augmentedMessage may include image refs;
    // original data.message is used for bus events (UI display).
    // NOTE: model is NOT forwarded — it was already applied live above (and
    // persisted as cliModel for cold resume); SESSION_SEND carries no model field.
    log.web.info('session message via RPC', { sessionId: data.sessionId, taskId: record?.taskId, messageLength: augmentedMessage.length })
    const msg = await sendMessageToSession(data.sessionId, data.message as string, {
      source,
      taskId: record?.taskId,
      mode: typeof data.mode === 'string' ? data.mode : undefined,
      interrupt: data.interrupt === true ? true : undefined,
      enqueueMessage: augmentedMessage,
      hinted: true,
      clock,
      // The queue row carries the uuid; the drain hands it to the CLI (one uuid
      // per batch — see providers/batch-uuid.ts).
      ...(userUuid ? { userUuid } : {}),
      // A Retry of a row that already went out keeps its line's uuid, so the CLI
      // skips it when it did run (the failed bubble only meant "not confirmed").
      ...(retryLine ? { lineUuid: retryLine } : {}),
      ...(dictation ? { dictation } : {}),
      // Under the id his message was filed under (hint-send.ts rowId): the row is that message. A
      // Retry that falls through gets a fresh id (the client's retryOf may be its own temp id), so its
      // row is placed on his message by words (org/reply-queued.ts: only when exactly one can be it).
      ...(ownId && !data.retryOf ? { messageId: ownId } : outputMode.rowId ? { messageId: outputMode.rowId } : {}),
    })

    clock.mark('enqueue')
    // Advance the edge only AFTER the text is safely queued: a throw above must
    // leave the session still "owing" the instruction, or the mode change would
    // be silently lost.
    await outputMode.commit()
    clock.mark('commit')
    if (!namedThread && person) await (await import('../../core/sessions/hold-box.js')).saidInHoldBox(record?.taskId, { id: msg.id, sessionId: msg.sessionId ?? data.sessionId, text: data.message as string, images: savedPaths }, holdBox)

    // Lane-bound session (thin-layer main-AI chat): the transcript lives in the
    // CLI's JSONL, so chat-history's touchConversation never runs — feed the
    // conversation metadata (lastMessageAt / auto-title) from the send instead,
    // and broadcast so the tab bar picks the title up live. Fire-and-forget.
    if (record?.lane) {
      void (async () => {
        try {
          const { parseLaneKey } = await import('../../core/sessions/personal-ai-lane.js')
          const ids = parseLaneKey(record.lane)
          if (!ids) return
          const { touchLaneConversation, listConversations } = await import('../../core/conversations.js')
          await touchLaneConversation(ids.agentId, ids.conversationId, data.message as string)
          const metas = await listConversations(ids.agentId)
          const conversation = metas.find((c) => c.id === ids.conversationId)
          if (conversation) {
            broadcastEvent(EventNames.CONVERSATION_UPDATED, { agentId: ids.agentId, conversation })
          }
          // LLM auto-title: the default titler reads chat-history, which is EMPTY
          // for lanes (transcript lives in the CLI JSONL) — feed it the message
          // text directly. One user message is enough for a label (minMessages 1).
          // The current title rides along as context: mid-thread it carries the
          // first message's signal, so a bare "continue" can't become the label.
          // Self-dedups via titleAutoGenerated (the raw deriveTitle placeholder
          // touchLaneConversation just wrote does NOT set the flag, so it gets
          // upgraded exactly once); emits its own CONVERSATION_UPDATED on rename.
          // An unprompted model call: skipped under the background-AI gate
          // (tests, constrained boxes), like every other one (cheap-model.ts).
          const { backgroundAiDisabled } = await import('../../core/cheap-model.js')
          if (backgroundAiDisabled()) return
          const { generateConversationTitle } = await import('../../core/conversation-title.js')
          const titleContext = conversation && conversation.title !== 'New Conversation'
            ? `[Conversation so far: ${conversation.title}]\n`
            : ''
          void generateConversationTitle(ids.agentId, ids.conversationId, {
            transcript: `${titleContext}User: ${data.message as string}`,
            minMessages: 1,
          })
        } catch (err) {
          log.web.debug('lane conversation touch failed (non-critical)', {
            sessionId: data.sessionId, error: err instanceof Error ? err.message : String(err),
          })
        }
      })()
    }

    // `dedupText` = the text HISTORY WILL SHOW for this message, which is the
    // matching basis optimistic-dedup uses (dedupKeyOf: dedupText ?? text).
    // Text-based dedup compares the bubble against persisted history text, so a
    // rewrite the frontend doesn't know about makes the two STRUCTURALLY unequal
    // and the bubble can never be absorbed: it stays pinned at the bottom of the
    // timeline below newer content until a refresh (inc-1785091339102).
    //
    // Not simply `augmentedMessage`: the CLI echoes the augmented text into its
    // JSONL, but the history projection STRIPS both machine wrappers back out for
    // display (core/session-history.ts → toDisplayedUserText), so the basis is the
    // augmented text minus the output-mode wrapper AND the reference-card block —
    // i.e. the image preamble, if any, plus the user's own words. Emitter and
    // matcher must agree on one basis; this is it.
    const displayedByHistory = stripReferenceCards(outputMode.displayText)
    // The thread his words were just filed under, for the bubble's line before history has the row
    // (experiment reply_thread_line, core/org/reply-thread-index.ts).
    const thread = await (await import('../../core/org/reply-thread-index.js')).threadOfSentTo(outputMode.hints, record)
    // `enqueuedAt` is the bubble's time floor (optimistic-dedup.ts): its history
    // row can only be written after this instant, so the client matches it by
    // time when the row lands under an index watermark that already moved on.
    // The server clock, not the browser's: the console may run on another device.
    return {
      messageId: msg.id,
      enqueuedAt: msg.enqueuedAt,
      ...(displayedByHistory !== data.message ? { dedupText: displayedByHistory } : {}),
      ...(thread ? { thread } : {}),
      // Sent from a panel on a session an engine switch replaced: the message went to the task's
      // current session (engine-switch.ts activeSessionFor), and the panel follows it there.
      ...(msg.sessionId && msg.sessionId !== data.sessionId ? { deliveredTo: msg.sessionId } : {}),
    }
  }

  registerMethod('session:interrupt', async (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:interrupt requires an object payload')
    }
    const data = payload as Record<string, unknown>
    if (typeof data.sessionId !== 'string') {
      throw new Error('session:interrupt requires sessionId (string)')
    }
    // Bare turn-stop: no message, no queue drain — just stop the running turn.
    // The runner's SESSION_INTERRUPT handler routes CLI/SDK/ACP appropriately.
    log.web.info('session interrupt via RPC', { sessionId: data.sessionId })
    // Who pressed it is read here, while the call is open: a person's Stop keeps the session stopped (person-stop.ts).
    const stoppedBy = socketStopper()
    const { interruptSession } = await import('../../core/sessions/session-lifecycle.js')
    const { SessionControlError } = await import('../../core/sessions/session-controls.js')
    try {
      await interruptSession(data.sessionId, 'web-ui', stoppedBy)
    } catch (err) {
      // A session just starting has no record yet, but its runner knows it: the Stop still goes there.
      if (!(err instanceof SessionControlError && err.statusCode === 404)) throw err
      bus.emit(EventNames.SESSION_INTERRUPT, { sessionId: data.sessionId, stoppedBy }, ['session-runner'], { source: 'web-ui' })
    }
    return { ok: true }
  })

  // The editor of a queued message is open (said again while it is), or was closed with nothing to save: core/sessions/edit-hold.ts.
  registerMethod('session:queue-editor', async (payload: unknown) => {
    const data = (payload ?? {}) as Record<string, unknown>
    if (typeof data.messageId !== 'string' || typeof data.open !== 'boolean') {
      throw new Error('session:queue-editor requires messageId (string) and open (boolean)')
    }
    const { endEditHold, noteBeingEdited } = await import('../../core/sessions/edit-hold.js')
    if (data.open) noteBeingEdited(data.messageId, undefined, typeof data.changed === 'boolean' ? data.changed : undefined)
    else await endEditHold(data.messageId)
    return { ok: true }
  })

  registerMethod('session:edit-queued', async (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:edit-queued requires an object payload')
    }
    const data = payload as Record<string, unknown>

    if (typeof data.sessionId !== 'string' || typeof data.messageId !== 'string' || typeof data.text !== 'string') {
      throw new Error('session:edit-queued requires sessionId, messageId, and text (all strings)')
    }

    // A row already taken or gone is a state the bubble shows in place, never a thrown
    // error (which the console turns into a red toast): sessions/queued-change.ts.
    const sid = data.sessionId, mid = data.messageId, text = data.text
    const caller = await socketRowCaller()
    const res = await queuedChange(mid, { change: () => editQueued(sid, mid, text, caller), readQueue: queueOf(sid), isHeld: (id) => heldRows(sid)?.has(id) ?? false })
    if (!res.ok) log.web[res.outcome === 'unavailable' ? 'warn' : 'info']('queued message not edited', { sessionId: sid, messageId: mid, outcome: res.outcome, ...(res.error ? { error: res.error } : {}) })
    return res
  })

  registerMethod('session:delete-queued', async (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:delete-queued requires an object payload')
    }
    const data = payload as Record<string, unknown>

    if (typeof data.sessionId !== 'string' || typeof data.messageId !== 'string') {
      throw new Error('session:delete-queued requires sessionId and messageId (both strings)')
    }

    const sid = data.sessionId, mid = data.messageId
    // A row the host that runs the session keeps is discarded there (core/sessions/host-queue-rows.ts).
    const { discardQueued } = await import('../../core/sessions/host-queue-rows.js')
    const caller = await socketRowCaller()
    const res = await queuedChange(mid, { change: () => discardQueued(sid, mid, caller), readQueue: queueOf(sid), isHeld: (id) => heldRows(sid)?.has(id) ?? false })
    if (!res.ok) log.web[res.outcome === 'unavailable' ? 'warn' : 'info']('queued message not deleted', { sessionId: sid, messageId: mid, outcome: res.outcome, ...(res.error ? { error: res.error } : {}) })
    return res
  })

  registerMethod('session:get-queue', async (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:get-queue requires an object payload')
    }
    const data = payload as Record<string, unknown>

    if (typeof data.sessionId !== 'string') {
      throw new Error('session:get-queue requires sessionId (string)')
    }

    // The launch prompt rides beside the queue, not inside it: it was never
    // queued, can't be edited or deleted, and must not look like a row to any
    // other reader of the queue. See core/sessions/launch-prompts.ts.
    const launchPrompt = launchPromptFor(data.sessionId)
    // A held row says why it waits, so a reloaded panel shows it: a processing row
    // behind a line whose delivery is being confirmed, or a pending row behind an
    // unanswered permission prompt. A confirm hold on a row back in pending (its
    // write failed) is stale until the next attempt releases it, so it says nothing.
    const held = heldRows(data.sessionId)
    // A row waiting for its host (a slow one, or one nothing reaches now) says so after a
    // reload too, with its next try; after a server restart no hold is kept, so a pending row
    // to a host whose link is down now reads the same wait (2026-11-06: messages to a host whose
    // sign-in expired read "Queued" with no word of the host).
    const { heldWaitOf } = await import('../../core/sessions/held-wait.js')
    const waitOf = await heldWaitOf(data.sessionId)
    const { presentAfterTurn } = await import('../../core/sessions/queue-after-turn.js')
    const { presentFolderWait } = await import('../../core/sessions/folder-wait.js')
    // A row held for a cold session's next wake reads as queued, with why and until when (cold-hold.ts).
    const { presentColdHolds } = await import('../../core/sessions/cold-hold.js')
    // Walnut's own quiet commands (its /compact) are no message of the person's: a reloaded panel
    // would draw one as his bubble (sessions/walnut-commands.ts).
    const { withoutWalnutRows } = await import('../../core/sessions/session-extras.js')
    // How far each row got and what it carries (queue-row-view.ts). `message` stays the composed
    // text here: the web's bubbles strip it themselves and dedup against it (queuedRowText).
    const { queueRowFacts, liveLineWordsOf } = await import('../../core/sessions/queue-row-view.js')
    const sid = data.sessionId
    // Rows not in the queue yet (a move, a host hand, the spool) still read as waiting here (session-queue-transit.ts).
    const { rowsOnTheWay } = await import('../../core/session-queue-transit.js')
    // After this server's own rows, the ones the host that runs the session keeps parked there
    // (core/sessions/host-queue-rows.ts): a short deadline, its last answer when it does not answer,
    // and `partial` then, so the panel judges nothing gone from this read (hooks/queue-reconcile.ts).
    const { withHostParkedRows } = await import('../../core/sessions/host-queue-rows.js')
    // A parked row the clock tries again by itself says when (sessions/delivery-retry.ts): the same
    // rule the sweep sends by, so the chat never calls a row given up that is still being tried.
    const { retryTimesOf } = await import('../../core/sessions/delivery-retry.js')
    const { rows, partial } = await withHostParkedRows(sid, [...await withoutWalnutRows(await getQueue(sid)), ...await withoutWalnutRows(await rowsOnTheWay(sid))])
    // Read after the rows: a row taken and answered in between is still listed and
    // reads waiting for this one read (queue-row-view.ts liveLineWordsOf).
    const [live, retries] = [await liveLineWordsOf(sid), await retryTimesOf(sid, rows)]
    // A row a stop set aside names who stopped the session (stopped-queue-words.ts).
    const { withStopWords } = await import('../../core/sessions/stopped-queue-words.js')
    const messages = presentColdHolds((await withStopWords(rows, sid)).map((r) => presentFolderWait(presentAfterTurn(r)))).map((m) => {
      const why = held?.get(m.id)
      const holds = why !== undefined && (m.status === 'processing' || (m.status === 'pending' && why === PROMPT_HOLD_REASON))
      // An App's AI-only brief riding the row shows its fold (lib/ai-only-envelope.ts); an edit keeps the real one (editMessage).
      const shown = { ...(hasAiOnly(m.message) ? { ...m, message: redactAiOnly(m.message) } : m), ...queueRowFacts(m, sid, live), ...autoRetryOf(retries.get(m.id)) }
      if (holds) return { ...shown, heldReason: why }
      const wait = m.status === 'pending' ? waitOf(m.id, why) : null
      return wait ? { ...shown, heldReason: wait.reason, ...(wait.retryAt ? { heldRetryAt: wait.retryAt } : {}) } : shown
    })
    // Each row's thread, as its line under the bubble shows it (experiment reply_thread_line).
    const { withQueueThreads } = await import('../../core/org/reply-thread-index.js')
    return { messages: await withQueueThreads(messages, sid), ...(launchPrompt ? { launchPrompt } : {}), ...(partial ? { partial: true } : {}) }
  })

  registerMethod('session:stream-subscribe', async (payload: unknown, _ws) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:stream-subscribe requires an object payload')
    }
    const data = payload as Record<string, unknown>

    if (typeof data.sessionId !== 'string') {
      throw new Error('session:stream-subscribe requires sessionId (string)')
    }

    // READ-ONLY path. Must NOT mutate sessionStreamBuffer.
    //
    // Prior versions called markDone() here as "defensive cleanup" when the DB
    // record was terminal, to guard against stale isStreaming after server
    // restart. That write-side defense raced with the markStreaming triggered by
    // a fresh session:status-changed{running} during resume: the frontend
    // re-subscribes on every status change, and the RPC was reading a session
    // record that hadn't yet caught up to the new turn — clearing the just-
    // marked-streaming buffer within ~20ms and stalling the UI until refresh.
    //
    // Fix: do read-time correction only. If DB says terminal but buffer still
    // claims streaming, surface isStreaming=false to this caller WITHOUT
    // touching the shared buffer. The authoritative markDone is driven by
    // session:status-changed / session:result handlers in server.ts.
    const sid = data.sessionId
    const STALE_RUNNING_MS = 5 * 60 * 1000
    // The snapshot is read after every await below, just before the answer: a delta sent while
    // this handler waited reaches the client before the answer, and the client takes the
    // snapshot as holding everything it received before it (accumulatorAfterSnapshot).
    let forceIdle = false
    try {
      const record = await getSessionByClaudeId(sid)
      // Idle is the authoritative between-turn state, so a buffer that still
      // claims streaming is stale just like one paired with a terminal record.
      if (record && (record.process_status === 'idle' || record.process_status === 'stopped' || record.process_status === 'error')) {
        forceIdle = true
      } else if (record && record.process_status === 'running') {
        // Only a buffer that claims a turn has anything to correct: a running record whose buffer
        // already says no turn (a session kept running between turns by its own background work)
        // answers isStreaming=false as it is, with no warning (2026-11-20: 77 of 83 of these
        // warnings corrected nothing).
        const evidenceAt = sessionStreamBuffer.streamingEvidenceAt(sid)
        // The newest sign of life. `last_status_change` is stamped only by a classification
        // verdict, so a resume (idle → running through the runner's un-stamped write) left it at
        // the previous turn's end; `statusUpdatedAt` moves on every status change. Neither moves
        // when a session stays `running` across turns, so the buffer's own evidence (the turn's
        // markStreaming, its last delta) counts too: without it a new turn of such a session,
        // or one streaming for over five minutes, read as stale and showed no `Answering…`.
        const lastLiveMs = evidenceAt == null ? 0 : Math.max(
          evidenceAt,
          record.last_status_change ? Date.parse(record.last_status_change) || 0 : 0,
          record.statusUpdatedAt ? Date.parse(record.statusUpdatedAt) || 0 : 0,
        )
        if (lastLiveMs > 0 && Date.now() - lastLiveMs > STALE_RUNNING_MS) {
          // A turn blocked on a permission prompt / AskUserQuestion is live for
          // as long as the human takes to answer: hours, not minutes. The
          // stale rule exists for a record nothing will ever advance (server
          // restart mid-turn); here the CLI is waiting on us, and reporting
          // "no turn" made the client GC the pending card as leftover UI.
          const pending = await getSessionPendingPermissions(record)
          if (pending.length > 0) {
            log.web.info('stale running on subscribe kept (pending permission)', {
              sessionId: sid,
              staleMs: Date.now() - lastLiveMs,
              pendingCount: pending.length,
            })
          } else if ((sessionStreamBuffer.streamingEvidenceAt(sid) ?? 0) > (evidenceAt ?? 0)) {
            // A new turn's markStreaming (or a delta) landed during the await: live after all.
          } else {
            // A buffer stuck on "streaming": something re-arming markStreaming or a late delta
            // would refresh its evidence, so only five quiet minutes of the buffer itself end it
            // here; the idle/stopped/error branch above and the result handlers' markDone stay
            // the other bounds.
            log.web.warn('stale running on subscribe (read-only, no buffer mutation)', {
              sessionId: sid,
              staleMs: Date.now() - lastLiveMs,
            })
            forceIdle = true
          }
        }
      }
    } catch (err) {
      // Non-fatal: if the DB lookup fails (e.g. transient storage error),
      // return the uncorrected buffer snapshot. Logged at debug to aid
      // troubleshooting without flooding warn-level output.
      log.web.debug('session:stream-subscribe db lookup failed (non-fatal)', {
        sessionId: sid,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    const snapshot = sessionStreamBuffer.getSnapshot(sid)
    return { ...snapshot, isStreaming: forceIdle ? false : snapshot.isStreaming }
  })

  // ── Team RPCs ──

  registerMethod('session:team-info', async (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:team-info requires an object payload')
    }
    const data = payload as Record<string, unknown>
    if (typeof data.sessionId !== 'string') {
      throw new Error('session:team-info requires sessionId (string)')
    }
    const sessionId = data.sessionId
    const teamName = typeof data.teamName === 'string' ? data.teamName : undefined

    if (!teamName) {
      return { teamName: null, members: [] }
    }

    const record = await getSessionByClaudeId(sessionId)
    // Its files are read by the row's name (session-row-owner.ts readHostOf).
    // A remote session, or a local one whose history is archived (no plain files here, and a read
    // restores none): read through that host's process manager (team-reader.ts teamFilesHost).
    const filesHost = record ? await teamFilesHost(sessionId, record.cwd ?? undefined, (readHostOf(record) && record.host) || undefined) : null

    // ── Remote session: read team config/JSONL from remote host ──
    if (filesHost) {
      // Read config and JSONL in parallel, then merge (same race condition fix as local)
      const [remoteConfig, remoteTeams] = await Promise.all([
        readTeamConfigRemote(teamName, filesHost).catch(() => null),
        extractTeamsFromLeadJsonlRemote(sessionId, filesHost, record?.cwd ?? undefined).catch(() => new Map<string, import('../../core/team-reader.js').ExtractedTeamAgent[]>()),
      ])
      const remoteJsonlAgents = remoteTeams.get(teamName)

      if (remoteConfig) {
        const membersByName = new Map(remoteConfig.members.map(m => [m.name, {
          name: m.name,
          agentType: m.agentType,
          model: m.model,
          isLead: m.agentId === remoteConfig.leadAgentId,
          backendType: m.backendType,
        }]))

        // Merge JSONL agents missing from config
        if (remoteJsonlAgents) {
          for (const agent of remoteJsonlAgents) {
            if (!membersByName.has(agent.name)) {
              membersByName.set(agent.name, {
                name: agent.name,
                agentType: agent.agentType,
                model: agent.model,
                isLead: false,
                backendType: undefined,
              })
            }
          }
        }

        return { teamName, members: Array.from(membersByName.values()) }
      }

      // Fallback: config deleted — use JSONL-only extraction
      if (remoteJsonlAgents && remoteJsonlAgents.length > 0) {
        const members = remoteJsonlAgents.map(a => ({
          name: a.name,
          agentType: a.agentType,
          model: a.model,
          isLead: false,
          backendType: undefined,
        }))
        log.web.info('team-info remote fallback: extracted from lead JSONL', { teamName, host: filesHost, memberCount: members.length })
        return { teamName, members }
      }

      return { teamName, members: [] }
    }

    // ── Local session: read from local filesystem ──

    // Read team config from disk (may be incomplete due to Claude Code race condition
    // when multiple agents are dispatched in parallel — concurrent read-modify-write
    // to config.json can lose earlier writes).
    const config = readTeamConfig(teamName)

    // Also extract agents from lead session JSONL — this is the authoritative source
    // because each Agent tool_use is recorded in the JSONL regardless of config races.
    let jsonlAgents: Map<string, { name: string; agentType: string; model: string }> | undefined
    if (record?.cwd) {
      const leadJsonlPath = getLeadSessionJsonlPath(sessionId, record.cwd)
      const teams = extractTeamsFromLeadJsonl(leadJsonlPath)
      const agents = teams.get(teamName)
      if (agents && agents.length > 0) {
        jsonlAgents = new Map(agents.map(a => [a.name, a]))
      }
    }

    if (config) {
      // Start with config members
      const membersByName = new Map(config.members.map(m => [m.name, {
        name: m.name,
        agentType: m.agentType,
        model: m.model,
        isLead: m.agentId === config.leadAgentId,
        backendType: m.backendType,
      }]))

      // Merge any agents found in JSONL but missing from config (race condition fix)
      if (jsonlAgents) {
        for (const [name, agent] of jsonlAgents) {
          if (!membersByName.has(name)) {
            membersByName.set(name, {
              name: agent.name,
              agentType: agent.agentType,
              model: agent.model,
              isLead: false,
              backendType: undefined,
            })
          }
        }
        if (membersByName.size > config.members.length) {
          log.web.info('team-info: merged JSONL agents missing from config (race condition)', {
            teamName, configCount: config.members.length, mergedCount: membersByName.size,
          })
        }
      }

      return { teamName, members: Array.from(membersByName.values()) }
    }

    // Fallback: config deleted by TeamDelete — use JSONL-only extraction
    if (jsonlAgents && jsonlAgents.size > 0) {
      const members = Array.from(jsonlAgents.values()).map(a => ({
        name: a.name,
        agentType: a.agentType,
        model: a.model,
        isLead: false,
        backendType: undefined,
      }))
      log.web.info('team-info fallback: extracted from lead JSONL', { teamName, memberCount: members.length })
      return { teamName, members }
    }

    return { teamName, members: [] }
  })

  registerMethod('session:team-agent-subscribe', async (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:team-agent-subscribe requires an object payload')
    }
    const data = payload as Record<string, unknown>

    if (typeof data.sessionId !== 'string' || typeof data.agentName !== 'string' || typeof data.teamName !== 'string') {
      throw new Error('session:team-agent-subscribe requires sessionId, agentName, teamName (all strings)')
    }
    const sessionId = data.sessionId
    const agentName = data.agentName
    const teamName = data.teamName

    // Get session record for cwd and host
    const record = await getSessionByClaudeId(sessionId)
    const cwd = record?.cwd
    // Its files are read by the row's name (session-row-owner.ts readHostOf).
    // A remote session, or a local one whose history is archived (no plain files here, and a read
    // restores none): read through that host's process manager (team-reader.ts teamFilesHost).
    const filesHost = record ? await teamFilesHost(sessionId, cwd ?? undefined, (readHostOf(record) && record.host) || undefined) : null

    // ── Remote session: read subagent files via DaemonFileReader ──
    if (filesHost && cwd) {
      // Get team info (for prompt matching)
      let fullPrompt: string | undefined
      const remoteConfig = await readTeamConfigRemote(teamName, filesHost)
      if (!remoteConfig) {
        // Config deleted — extract from lead JSONL
        const teams = await extractTeamsFromLeadJsonlRemote(sessionId, filesHost, cwd)
        const agents = teams.get(teamName)
        const agent = agents?.find(a => a.name === agentName)
        fullPrompt = agent?.fullPrompt
      }

      // Read all subagent files from remote and match
      const { matched, all } = await readRemoteSubagentJsonls(
        sessionId, filesHost, cwd, agentName, fullPrompt,
      )

      if (matched.size === 0) {
        log.web.info('team-agent-subscribe remote: no matched files', {
          agentName, host: filesHost, totalFiles: all.size,
        })
        return { events: [], error: 'JSONL file not found for agent on remote host' }
      }

      // Parse all matched files into events
      const allEvents: ReturnType<typeof parseJsonlLines> = []
      for (const [filename, content] of matched) {
        const lines = content.split('\n').filter(Boolean)
        const parsed = parseJsonlLines(lines)
        allEvents.push(...parsed)
      }

      log.web.info('team-agent-subscribe remote: loaded', {
        agentName, host: filesHost, matchedFiles: matched.size, eventCount: allEvents.length,
      })

      // Start remote polling for this agent
      startRemoteTeamAgentPolling(sessionId, agentName, {
        host: filesHost,
        cwd,
        fullPrompt,
        lastEventCount: allEvents.length,
      })

      return { events: allEvents }
    }

    // ── Local session: read from local filesystem ──

    let jsonlPath: string | null = null

    // Try 1: Read team config from disk and find JSONL via config-based matching
    const config = readTeamConfig(teamName)
    if (config && cwd) {
      const jsonlPaths = findTeammateJsonlPaths(config, sessionId, cwd)
      jsonlPath = jsonlPaths.get(agentName) ?? null
    }

    // Try 2: Config deleted by TeamDelete — extract prompts from lead JSONL and match
    if (!jsonlPath && cwd) {
      const leadJsonlPath = getLeadSessionJsonlPath(sessionId, cwd)
      const teams = extractTeamsFromLeadJsonl(leadJsonlPath)
      const agents = teams.get(teamName)
      const agent = agents?.find(a => a.name === agentName)

      if (agent?.fullPrompt) {
        jsonlPath = findSubagentJsonlByPrompt(sessionId, cwd, agent.fullPrompt)
        if (jsonlPath) {
          log.web.info('team-agent-subscribe fallback: found JSONL via prompt matching', {
            teamName, agentName, path: jsonlPath.slice(-60),
          })
        }
      }
    }

    if (!jsonlPath) {
      return { events: [], error: 'JSONL file not found for agent' }
    }

    // Find ALL JSONL files for this agent (main conversation + inbox responses + shutdown).
    // cwd is guaranteed non-null here (both Try 1 and Try 2 require it to set jsonlPath).
    const allJsonlPaths = findAllSubagentJsonlsForAgent(sessionId, cwd!, agentName, jsonlPath)

    // Read and merge events from all files chronologically (file-level ordering)
    const allEvents: ReturnType<typeof parseJsonlLines> = [];
    for (const p of allJsonlPaths) {
      const { lines } = readFullFile(p);
      const parsed = parseJsonlLines(lines);
      allEvents.push(...parsed);
    }

    log.web.debug('team-agent-subscribe: loaded JSONL files', {
      agentName, fileCount: allJsonlPaths.length, eventCount: allEvents.length,
    })

    // Start multi-file polling for this agent
    const session = sessionRunner.findByClaudeId(sessionId)
    if (session) {
      startTeamAgentPolling(sessionId, agentName, {
        allPaths: allJsonlPaths,
        mainJsonlPath: jsonlPath,
        cwd: cwd!,
      })
    }

    return { events: allEvents }
  })

  registerMethod('session:team-agent-unsubscribe', async (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:team-agent-unsubscribe requires an object payload')
    }
    const data = payload as Record<string, unknown>

    if (typeof data.sessionId !== 'string') {
      throw new Error('session:team-agent-unsubscribe requires sessionId (string)')
    }

    stopTeamAgentPolling(data.sessionId)
    return { ok: true }
  })

  registerMethod('session:team-send', async (payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('session:team-send requires an object payload')
    }
    const data = payload as Record<string, unknown>

    if (typeof data.teamName !== 'string' || typeof data.agentName !== 'string' || typeof data.message !== 'string') {
      throw new Error('session:team-send requires teamName, agentName, message (all strings)')
    }
    const teamName = data.teamName
    const agentName = data.agentName
    const message = data.message

    refuseRealHomeWrite('team-send')
    await writeToInbox(teamName, agentName, message)

    log.web.info('team message sent to inbox', { teamName, agentName, messageLength: message.length })
    return { ok: true }
  })
}

// ── Team Agent Polling Management ──
// One poller per session — tracks which agent tab is active.

const teamPollers = new Map<string, ActiveTabPoller>()

function startTeamAgentPolling(sessionId: string, agentName: string, opts: {
  allPaths: string[];
  mainJsonlPath: string | null;
  cwd: string;
}): void {
  let poller = teamPollers.get(sessionId)
  if (!poller) {
    poller = new ActiveTabPoller((agent, events) => {
      // Broadcast events to frontend
      broadcastEvent('session:team-agent-delta', {
        sessionId,
        agentName: agent,
        events,
      })
    })
    teamPollers.set(sessionId, poller)
  }

  // Subscribe with multi-file tracking and discovery context
  poller.subscribe(agentName, {
    filePaths: opts.allPaths,
    discovery: {
      sessionId,
      cwd: opts.cwd,
      agentName,
      mainJsonlPath: opts.mainJsonlPath,
    },
  })
}

function stopTeamAgentPolling(sessionId: string): void {
  // Same teardown as session end — unsubscribe must also drop remotePollerState
  // (it holds host/cwd/fullPrompt per session and would otherwise leak).
  cleanupTeamPoller(sessionId)
}

/** Cleanup pollers when session ends. Called from server.ts session:result handler. */
export function cleanupTeamPoller(sessionId: string): void {
  const poller = teamPollers.get(sessionId)
  if (poller) {
    poller.destroy()
    teamPollers.delete(sessionId)
  }
  const remoteTimer = remotePollers.get(sessionId)
  if (remoteTimer) {
    clearInterval(remoteTimer)
    remotePollers.delete(sessionId)
  }
  remotePollerState.delete(sessionId)
}

// ── Remote Team Agent Polling ──
// For remote sessions, periodically re-read subagent files via DaemonFileReader
// and push new events to the frontend.

const REMOTE_POLL_MS = 5000  // 5s interval for remote (more expensive than local)
const remotePollers = new Map<string, ReturnType<typeof setInterval>>()
/** Tracks event count per agent for diffing */
const remotePollerState = new Map<string, { agentName: string; lastEventCount: number; host: string; cwd: string; fullPrompt?: string }>()

function startRemoteTeamAgentPolling(sessionId: string, agentName: string, opts: {
  host: string;
  cwd: string;
  fullPrompt?: string;
  lastEventCount: number;
}): void {
  // Clear existing timer if switching agents
  const existing = remotePollers.get(sessionId)
  if (existing) clearInterval(existing)

  remotePollerState.set(sessionId, {
    agentName,
    lastEventCount: opts.lastEventCount,
    host: opts.host,
    cwd: opts.cwd,
    fullPrompt: opts.fullPrompt,
  })

  const timer = setInterval(async () => {
    const state = remotePollerState.get(sessionId)
    if (!state) return

    try {
      const { matched } = await readRemoteSubagentJsonls(
        sessionId, state.host, state.cwd, state.agentName, state.fullPrompt,
      )

      if (matched.size === 0) return

      // Parse all matched content
      const allEvents: ReturnType<typeof parseJsonlLines> = []
      for (const [, content] of matched) {
        const lines = content.split('\n').filter(Boolean)
        allEvents.push(...parseJsonlLines(lines))
      }

      // Only send delta (new events since last poll)
      if (allEvents.length > state.lastEventCount) {
        const newEvents = allEvents.slice(state.lastEventCount)
        state.lastEventCount = allEvents.length

        broadcastEvent('session:team-agent-delta', {
          sessionId,
          agentName: state.agentName,
          events: newEvents,
        })
      }
    } catch (err) {
      log.web.debug('remote team poll failed', {
        sessionId, agentName: state.agentName,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }, REMOTE_POLL_MS)

  remotePollers.set(sessionId, timer)

  log.web.info('remote team agent polling started', {
    sessionId, agentName, host: opts.host, intervalMs: REMOTE_POLL_MS,
  })
}

/**
 * Who asks a queue change over the socket (core/sessions/person-row-guard.ts): the person's own socket
 * is the person, a browser under automation or a socket with no proof of him is an agent.
 */
async function socketRowCaller(): Promise<RowCaller> {
  const { automatedRowCaller } = await import('../../core/sessions/person-row-guard.js')
  return await automatedRowCaller('console') ?? { by: rpcCallerIsPerson() ? 'human' : 'agent', door: 'console' }
}
