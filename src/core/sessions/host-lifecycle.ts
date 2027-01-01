/**
 * The `lifecycle` members a host carries out whole for a session it runs and judges
 * (session-channel/host-calls.ts, answered by host-routes.ts `call`). The leader hands each one over
 * (host-judged-controls.ts onJudgingHost) instead of doing it itself or asking the host's daemon
 * (session-command-gate.ts); here each runs the same function the leader runs for its own sessions,
 * against this host's own daemon. Every member takes the session id first (host-calls.ts hostCallArgs).
 */
export { terminateSession, changeSessionModeOf } from './session-lifecycle.js'
export { readSessionSupervision } from './session-supervision.js'
/** A task its person stopped went on in this session by something other than their hand: it stays stopped (person-stop.ts carryPersonStop). */
export async function keepPersonStop(sid: string, by?: unknown, how?: unknown): Promise<void> {
  if (by !== 'person' && by !== 'stand-in' && by !== 'unknown') return
  await (await import('./person-stop.js')).markPersonStop(sid, by, how === 'session' ? 'session' : 'turn')
}
/** The folder is there again (its leader made the workspace again): what this host parked on it goes. */
export { sendFolderWaiting } from './folder-gone.js'
/** A session of this host whose folder in its task's directory is gone: it goes on in the directory (its leader asks, task-dir-bring-back.ts). */
export { continueFolderHere } from './task-dir-bring-back.js'
/** Its task is complete: stop it now, or when its turn ends, or no more (a reopen); and the leader's word that its last turn is summarized (host-judged-complete.ts; only asked of a host naming SESSION_COMPLETE_STOP_CAP). */
export { takeCompletionStop, completionSummaryDone } from './host-judged-complete.js'

/**
 * An in-place rewind of a session this host runs, whole (session-rewind.ts): its files, its CLI's
 * stop, the cut on its own row, its own parse of the transcript, its CLI back at the point before
 * the message. Answers the rewind's result and the cuts its row holds after it, which the leader
 * takes into its copy of the row at once (host-judged-controls.ts rewindInPlaceOnHost). A rewind
 * the session refuses (off the chain, the first message) keeps its status for whoever asked.
 */
export async function rewindSessionInPlace(sid: string, input?: unknown): Promise<unknown> {
  const o = (input && typeof input === 'object' ? input : {}) as { messageUuid?: unknown; restoreFiles?: unknown }
  const { rewindSessionToMessage } = await import('./session-rewind.js')
  const result = await rewindSessionToMessage(sid, {
    messageUuid: typeof o.messageUuid === 'string' ? o.messageUuid : '',
    mode: 'in-place',
    ...(o.restoreFiles === true ? { restoreFiles: true } : {}),
  }, 'host-lifecycle')
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  return { result, inPlaceRewinds: (await getSessionByClaudeId(sid))?.inPlaceRewinds ?? [] }
}

/**
 * A model pick of a session this host runs, whole (session-controls.ts applySessionModelChange):
 * the pick on its own row, the live apply and its read-back, and the one-turn mark of an agent's
 * pick, which this host's own model restore reads at the turn's end (model-restore.ts). `choice`:
 * who picked it, judged by the leader that took the request. Answers the control's own result. A
 * pick the session refuses (an unknown model) keeps its status for whoever asked.
 */
export async function changeSessionModel(sid: string, model?: unknown, choice?: unknown): Promise<unknown> {
  const { applySessionModelChange } = await import('./session-controls.js')
  // The pick for the next Ask Walnut is the leader's to remember (its own settings): never written here.
  return applySessionModelChange(sid, model, { remember: false, ...(choice === 'person' || choice === 'agent' ? { choice } : {}) })
}

/** An effort pick of a session this host runs, whole (session-controls.ts applySessionEffortChange): as changeSessionModel. */
export async function changeSessionEffort(sid: string, effort?: unknown): Promise<unknown> {
  const { applySessionEffortChange } = await import('./session-controls.js')
  return applySessionEffortChange(sid, effort, { remember: false })
}

/**
 * What a session this host runs is bound to (its lane, its task and project), on its own row and
 * its live session (session-binding.ts bindOwnSession): a side thread's prewarmed copy taken for a
 * question, a side thread made a task. Answers what its row is bound to after; a binding that
 * names nothing only reads it. The leader wrote the same on its copy of the row before it asked,
 * and takes that back when this does not answer. Only asked of a host naming SESSION_BIND_CAP.
 */
export async function bindSession(sid: string, binding?: unknown): Promise<unknown> {
  const { bindOwnSession } = await import('./session-binding.js')
  return bindOwnSession(sid, binding)
}

/** Did the line already run in this host's CLI of `sid` (resend-already-ran.ts)? */
export async function lineAlreadyRan(sid: string, lineUuid?: string, messageIds?: string[], orWaiting?: boolean): Promise<boolean> {
  const { lineTakenByHost, resendAlreadyRan } = await import('./resend-already-ran.js')
  const ask = { sessionId: sid, host: null, ...(typeof lineUuid === 'string' ? { lineUuid } : {}), messageIds: Array.isArray(messageIds) ? messageIds.map(String) : [] }
  return orWaiting === true ? (await lineTakenByHost(ask)) === 'taken' : resendAlreadyRan(ask)
}

/** Cancel an unconfirmed start of `sid` on this host's daemon (cancel-pending-start.ts); `runtimeId` when the start named one. */
export async function cancelPendingStart(sid: string, runtimeId?: string): Promise<unknown> {
  const { cancelPendingStartOf } = await import('./cancel-pending-start.js')
  return cancelPendingStartOf({ sid: typeof runtimeId === 'string' && runtimeId ? runtimeId : sid, sessionId: sid, host: null })
}

/**
 * The rows this host keeps parked for `sid` in its own queue, which its leader's panel lists beside
 * its own (host-queue-rows.ts): a row parked on the host never reaches the leader's queue.
 */
export async function readParkedRows(sid: string): Promise<unknown[]> {
  const { getQueue } = await import('../session-message-queue.js')
  return (await getQueue(sid)).filter((m) => m.status === 'parked')
}

/** What the session says now to a voice message its running step keeps waiting, asked by the companion while the leader sleeps (voice-aside.ts asideForCompanion). */
export async function answerVoiceAside(sid: string, asked?: unknown): Promise<unknown> {
  const { asideForCompanion } = await import('./voice-aside.js')
  return asideForCompanion(sid, asked && typeof asked === 'object' ? asked : {})
}

/**
 * A transcript page of `sid` for the phone, built here the way the leader builds it for its own
 * answer and for the companion's relay (web/routes/session-transcript-relay.ts
 * handlePrimaryTranscriptRelay: the same builder, on this host's own row and the CLI's own
 * transcript, cut to the same 512 KB). The companion asks it while it reads this host's session
 * itself (session-channel/companion-host-rows.ts transcriptViaHost): its other source is the tail
 * of the stream file, which in a busy turn is minutes of token deltas. 2026-12-11: such a tail gave
 * the phone 12 rows marked whole where the leader's page had 152.
 *
 * The newest page and every older one (`before`, with `beforeId` when the phone names the row):
 * the phone pages with the cursors of the rows it holds, so one builder answers both. 2026-12-12
 * review: this call built only the newest page and the companion read the older one from the
 * stream file's tail, a second builder whose rows and times are its own, so a page could end one
 * row away from where the page after it began. An older page is the leader's answer for the same
 * cursor: rows strictly older than it, and no rows when nothing is older.
 *
 * What equals the leader's answer: the rows, their order and `truncated`. What does not: no row
 * has a `thread` here (a host is a follower and keeps no Threads, org/reply-thread-index.ts
 * replyThreadsOn; they would have to cross from the leader), and a send's `sentTo` is named from
 * this host's copy of the tasks, so a task the copy does not hold yet stays a bare ref
 * (tests/web/routes/companion-busy-transcript-parity.test.ts reads the pages both ways).
 *
 * One build per session and page at a time (pageBuilds): the companion gives up after its own
 * deadline and a phone polls, so a build slower than that deadline was started again by every poll
 * while the ones before it still ran. A second ask for the same page joins the build that runs,
 * whoever asked first; nothing is kept once it ends, since the newest page moves with every line.
 */
export async function readTranscriptPage(sid: string, page?: unknown): Promise<unknown> {
  const asked = page && typeof page === 'object' && !Array.isArray(page) ? page as Record<string, unknown> : {}
  // Every option that shapes the page (session-transcript-relay.ts TranscriptPageParams).
  const key = JSON.stringify([sid, asked.rich === true, asked.ids === true, asked.since ?? null, asked.visible ?? null, asked.before ?? null, asked.beforeId ?? null])
  const running = pageBuilds.get(key)
  if (running) return running
  const build = (async () => {
    const { handlePrimaryTranscriptRelay } = await import('../../web/routes/session-transcript-relay.js')
    return handlePrimaryTranscriptRelay(sid, asked)
  })()
  pageBuilds.set(key, build)
  const done = (): void => { if (pageBuilds.get(key) === build) pageBuilds.delete(key) }
  build.then(done, done)
  return build
}

/** The page builds that run now, by session and page (readTranscriptPage). */
const pageBuilds = new Map<string, Promise<unknown>>()

/**
 * Where row `messageId` is on this host, for its leader's thread reply sweep (org/thread-reply-rows.ts,
 * asked of a reply claimed a day ago): `queued` with its status (in a queue here, any status: held for
 * the end of a turn, back in line, in its CLI's hands; or on its way into one), `went` (it went out as
 * a line here), or `none`. readParkedRows cannot answer this: a held row it lists, a row back in line
 * or taken by the CLI it does not.
 */
export async function queuedRowOf(_sid: string, messageId: string): Promise<{ at: 'queued'; status: string } | { at: 'went' } | { at: 'none' }> {
  const id = String(messageId)
  const { findQueuedMessage } = await import('../session-message-queue.js')
  const row = await findQueuedMessage(id)
  if (row) return { at: 'queued', status: row.status }
  const { wentOutAsLine } = await import('../session-queue-lines.js')
  return (await wentOutAsLine(id)) ? { at: 'went' } : { at: 'none' }
}

/** The prompt the CLI of a session this host runs was launched on ('' none), or null when it is not known here (running-prompt.ts). A read. */
export async function launchPromptOf(sid: string): Promise<string | null> {
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sid)
  return record ? await (await import('./running-prompt.js')).launchPromptHere(record) ?? null : null
}

/**
 * A Retry or Send now of a row this host keeps for `sid` (send-now.ts, as on the leader). `unpark`:
 * a person's, which puts a parked row back in line; an agent's leaves it parked.
 */
export async function sendQueuedRowNow(sid: string, messageId: string, source?: string, unpark?: boolean): Promise<unknown> {
  const { sendQueuedNow } = await import('./send-now.js')
  const asked = typeof source === 'string' ? source : ''
  return sendQueuedNow({ sessionId: sid, messageId: String(messageId), source: asked || 'leader-retry', unpark: unpark === true })
}

/** The held lines this host keeps for sessions its leader took back (handed-holds-back.ts); names no session. */
export async function heldLinesForLeader(_sid: string): Promise<unknown[]> {
  return (await import('./handed-holds-back.js')).heldLinesForLeader()
}

/** The leader holds these lines now (sid -> row ids): they leave this queue but for a session judged here again (handed-holds-back.ts); names no session. */
export async function dropLinesHandedBack(_sid: string, taken: unknown): Promise<{ removed: number; skipped: string[] }> {
  const t = taken && typeof taken === 'object' && !Array.isArray(taken) ? taken as Record<string, readonly string[]> : {}
  return (await import('./handed-holds-back.js')).dropLinesHandedBack(t)
}

/**
 * A person's Discard of a row this host keeps for `sid` (session-message-queue.ts deleteMessage).
 * `exit`: who asked and from where (person-row-guard.ts removalExit), when the asker names it (the
 * companion does): the ledger's step for the row says so, as the leader's own Discard records it.
 * Only a `removed` step with plain words is taken; anything else leaves the queue's own step.
 */
export async function discardQueuedRow(sid: string, messageId: string, exit?: unknown): Promise<boolean> {
  const { deleteMessage } = await import('../session-message-queue.js')
  const e = exit && typeof exit === 'object' ? exit as { step?: unknown; why?: unknown; via?: unknown } : null
  const named = e?.step === 'removed' && typeof e.why === 'string'
    ? { step: 'removed' as const, why: e.why, ...(typeof e.via === 'string' ? { via: e.via } : {}) }
    : undefined
  return deleteMessage(sid, String(messageId), { discarded: true, ...(named ? { exit: named } : {}) })
}
