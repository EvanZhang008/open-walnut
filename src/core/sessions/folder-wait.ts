/**
 * A message parked because its session's working folder was gone goes out by itself once that
 * folder is back, whichever way it came back (2026-11-24: rows a host parked while a released
 * workspace was gone stayed parked for hours after the workspace was made again, while the session
 * itself ran in that folder; only the one remake path that asked the host sent them).
 *
 * The ways a folder comes back are many (a remake of the task's workspace, Continue in a new folder,
 * the task's own directory restored, a task folder changed, the folder made again by hand, a remount,
 * a host restart), so the release does not hang on any of them. It sits where every one of them ends:
 *
 *   ride ahead   a row of the session that goes out now (a delivery takes it: the CLI is written to,
 *                started or resumed in the session's folder) takes the session's waiting rows with
 *                it, ahead of it in their own order (session-queue-park.ts unparkRowsAhead). The same
 *                CLI in the same folder takes all of them, or refuses all of them and they park again.
 *   the clock    with nothing going out, the delivery clock (delivery-retry.ts) looks at the folder
 *                of a session with such a row due and puts the rows back in line when it is there
 *                (folderIsBackFor), on its growing wait, so a refusal the look contradicts never loops.
 *   the remake   a remake's end, the restart's look (folder-back.ts) and the host's sendFolderWaiting
 *                send them at once (folder-gone.ts sendWaiting, pick 'waited').
 *
 * Only rows this rule parked: a park on a gone folder marks the row (`folderWait`, queue-held-spans.ts
 * parkRow), and only a marked row goes by itself. Rows parked before the mark existed, and rows that
 * waited longer than FOLDER_WAIT_MAX_AGE_MS since they were queued, wait for a person (Retry or
 * Discard): a person may have sent their words again meanwhile, and sending them twice is worse than
 * asking (2026-11-24: a remake sent a five-hour-old row a person had already sent again by hand).
 * A row a Stop came after stays parked for the person, as with every automatic resend. A person's
 * own Continue in a new folder still sends every row that waited on the folder (pick 'all'), also
 * when it was pressed while the workspace was still being made again (remake.ts pressed).
 *
 * Who is told: nobody hears "not delivered" of a marked row while its folder is one Walnut makes
 * again (waitsForFolderNow). A folder of the user's own that went is reported as before (to an asker,
 * and in the user's status), and the row then loses its mark (noteToldUndelivered). A wait on one Walnut
 * makes again ends whole in one place (endFolderWaits: other words, and its asker, its chat and its task
 * hear it once), called by the remake's end and by the clock; a read of the user's status ends none
 * (2026-12-24: one dropped a mark alone, and the row stood under "it goes by itself", nobody told).
 *
 * The rule itself imports only the folder-gone words (the queue's park reads it); the clock's look
 * loads the session machinery when it runs.
 */
import { FOLDER_COMING_REASON, folderGoneWords, isFolderGoneReason } from './folder-gone-words.js'

/** How long since it was queued a row may wait on a gone folder and still go by itself. */
export const FOLDER_WAIT_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** Which waiting rows a release sends: those that wait by this rule, or every one (a person's press). */
export type FolderWaitPick = 'waited' | 'all'

interface WaitRow {
  status: string
  parkedReason?: string
  folderWait?: true
  stopFence?: string
  enqueuedAt: string
}

/** Is this a row parked on a gone folder that Walnut sends by itself once the folder is back? */
export function waitsForFolder(row: WaitRow, stopFence: string | null, now: number = Date.now()): boolean {
  if (row.status !== 'parked' || row.folderWait !== true || !isFolderGoneReason(row.parkedReason)) return false
  if ((row.stopFence ?? null) !== stopFence) return false
  const queued = Date.parse(row.enqueuedAt)
  return Number.isFinite(queued) && now - queued < FOLDER_WAIT_MAX_AGE_MS
}

/** The mark a park on `reason` gives its row (queue-held-spans.ts parkRow): on a gone folder only. */
export function folderWaitMark(reason: string): true | undefined {
  return isFolderGoneReason(reason) ? true : undefined
}

/**
 * What a park of `sessionId`'s rows on `reason` says: a gone folder Walnut brings back by itself is
 * waited for (FOLDER_COMING_REASON), whoever parks (session-queue-park.ts parkMessages asks it for
 * every park); any other reason stays. When it does not come back, endFolderWaits says so.
 */
export async function folderParkReason(sessionId: string, reason: string): Promise<string> {
  if (!isFolderGoneReason(reason)) return reason
  // Recorded as gone already (its banner is up): a try did not bring it back, so it reads as gone.
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sessionId).catch(() => null)
  if (record?.cwdGone && record.cwdGone.cwd === record.cwd) return reason
  return await walnutBringsBack(sessionId).catch(() => false) ? FOLDER_COMING_REASON : reason
}

/** Is this parked row a wait for a folder on its way back, which nobody is told failed? */
export function isFolderComing(row: Pick<WaitRow, 'status' | 'parkedReason' | 'folderWait'>): boolean {
  return row.status === 'parked' && row.folderWait === true && row.parkedReason === FOLDER_COMING_REASON
}

/** The queue as a person reads it: a row waiting for a folder on its way back is pending, with why. */
export function presentFolderWait<T extends { status: string; parkedReason?: string; parkedAt?: string }>(row: T): T & { heldReason?: string } {
  if (!isFolderComing(row as Pick<WaitRow, 'status' | 'parkedReason' | 'folderWait'>)) return row
  const { parkedAt: _at, parkedReason: _reason, ...rest } = row
  return { ...rest, status: 'pending', heldReason: 'Walnut is making this session\'s folder again; this goes by itself when it is ready.' } as unknown as T & { heldReason?: string }
}

/**
 * A row a folder's return sends: a pending one, and a parked one on the gone folder; by Walnut
 * itself ('waited') only one that waits by the rule (waitsForFolder). `fence` undefined: a Stop
 * waits for its host, so Walnut sends no parked row by itself.
 */
export function goesOnFolder(m: WaitRow, pick: FolderWaitPick, fence: string | null | undefined): boolean {
  if (m.status === 'pending') return true
  if (m.status !== 'parked' || !isFolderGoneReason(m.parkedReason)) return false
  if (pick === 'all') return true
  return fence !== undefined && waitsForFolder(m, fence)
}

/** The session's stop fence now, or undefined while a Stop waits for its host. */
export async function stopFenceOf(sessionId: string): Promise<string | null | undefined> {
  try {
    const { sessionStops } = await import('./session-stop.js')
    return await sessionStops.fence(sessionId)
  } catch {
    return undefined
  }
}

/** When the clock last asked a session's remote folder, and how often: a remote one is asked on a growing clock. */
const folderLooks = new Map<string, { tries: number; at: number; bring?: true }>()

/**
 * The delivery clock (delivery-retry.ts) has a row of `sessionId` due that waits on its gone folder:
 * is the session's folder there now, however it came back? A folder on this machine is looked at
 * each time (one stat); a remote one at most on `delayMs`'s growing clock. An archived session, or
 * one whose folder cannot be asked, reads not back.
 */
export async function folderIsBackFor(sessionId: string, now: number, o: { delayMs: (tries: number) => number }): Promise<boolean> {
  // A look older than any row may wait is of a session nothing waits on any more.
  for (const [sid, look] of folderLooks) if (now - look.at > FOLDER_WAIT_MAX_AGE_MS) folderLooks.delete(sid)
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sessionId).catch(() => null)
  if (!record?.cwd || record.archived) {
    folderLooks.delete(sessionId)
    return false
  }
  const { execHostOf } = await import('./session-row-owner.js')
  const host = execHostOf(record) ?? null
  const look = folderLooks.get(sessionId)
  // A remote folder, or a task directory a try could not bring back, is asked on the growing clock.
  if ((host || look?.bring) && look && now - look.at < o.delayMs(look.tries - 1)) return false
  const { folderState } = await import('./folder-gone.js')
  const { bringBackOwnTaskDir } = await import('./task-dir-bring-back.js')
  const { log } = await import('../../logging/index.js')
  const state = await folderState(record.cwd, host)
  if (state === 'present') {
    folderLooks.delete(sessionId)
    log.session.info('folder back: the messages that waited on it go out', { sessionId, taskId: record.taskId, cwd: record.cwd, host })
    return true
  }
  // Its task's own directory, or a folder in it, which a sweep removed: brought back here (a refusal
  // to make it, a full disk say, is tried again on this clock).
  let bring = false
  if (state === 'gone' && record.taskId) {
    // Its task's workspace is asked for first, as a refusal does (a restart left nobody following it); a remake
    // that fails moves the session itself.
    const { kickRemake } = await import('../workspaces/remake.js')
    if (await kickRemake(record.taskId, sessionId, record.cwd, host).catch(() => false)) {
      folderLooks.set(sessionId, { tries: (look?.tries ?? 0) + 1, at: now, bring: true })
      return false
    }
    const back = await bringBackOwnTaskDir(sessionId, record.taskId, record.cwd, host)
    if (back === 'continued') {
      folderLooks.delete(sessionId)
      return false
    }
    if (back === 'restored') {
      folderLooks.delete(sessionId)
      log.session.info('folder back: its task directory was made again; the messages that waited on it go out', { sessionId, taskId: record.taskId, cwd: record.cwd, host })
      return true
    }
    if (back === 'failed') {
      folderLooks.delete(sessionId)
      await endFolderWaits(sessionId, FOLDER_WAIT_ENDED.notMade).catch(() => 0)
      return false
    }
    bring = back === 'no' && await walnutBringsBack(sessionId).catch(() => false)
    // Nothing brings it back any more (its remake failed while no one followed it: a restart).
    if (back === 'no' && !bring && await waitsForComing(sessionId)) {
      folderLooks.delete(sessionId)
      await endFolderWaits(sessionId, FOLDER_WAIT_ENDED.notMade).catch(() => 0)
      return false
    }
  }
  folderLooks.set(sessionId, { tries: (look?.tries ?? 0) + 1, at: now, ...(bring ? { bring: true } : {}) })
  return false
}

async function waitsForComing(sessionId: string): Promise<boolean> {
  const { getQueue } = await import('../session-message-queue.js')
  return (await getQueue(sessionId).catch(() => [])).some((m) => isFolderComing(m))
}

/** Test seam. */
export function _resetFolderLooksForTesting(): void {
  folderLooks.clear()
}

/**
 * What an asker reads of its message while it waits on the folder (session-request-notify.ts): it is
 * on its way, never "not delivered" (2026-11-24: a message waiting 21 s for its workspace to be made
 * again was reported to its sender as not delivered, and the sender set out to send it again).
 */
export const FOLDER_WAIT_WORDS = "its session's working folder is not there yet (Walnut is making its task's workspace or its task's own directory again); Walnut sends the message by itself once the folder is back, for up to 24 hours, and tells you if it does not"

/**
 * Whether `row` waits on its session's gone folder and goes by itself, so nobody is told it was not
 * delivered: it waits by the rule (waitsForFolder, against the session's stop fence now), and its
 * folder is one Walnut brings back (walnutBringsBack). A folder of the user's own that went is
 * reported as before. Every reader that tells an asker or a person "not
 * delivered" asks it first (tests/core/sessions/folder-wait-ratchet.test.ts), and one that then tells
 * drops the row's mark (noteToldUndelivered): told it failed, it is never sent by itself after.
 */
export async function waitsForFolderNow(row: WaitRow & { sessionId: string }, now: number = Date.now()): Promise<boolean> {
  if (row.status !== 'parked' || row.folderWait !== true) return false
  const fence = await stopFenceOf(row.sessionId)
  if (fence === undefined || !waitsForFolder(row, fence, now)) return false
  return walnutBringsBack(row.sessionId).catch(() => false)
}

/**
 * Whether Walnut brings `sessionId`'s gone folder back by itself, so what waits on it is on its way:
 * the folder is in its task's workspace, made again (remake.ts remakeBringsBack), or it is its task's
 * own directory or a folder in it, which a sweep removed (task-dir-place.ts ownTaskDirPlace): the
 * directory is made again, and a session that ran in a folder inside it goes on in the directory
 * (folder-gone.ts). Every way Walnut brings a folder back answers here
 * (tests/core/sessions/folder-gone-ratchet.test.ts).
 */
export async function walnutBringsBack(sessionId: string): Promise<boolean> {
  const { remakeBringsBack } = await import('../workspaces/remake.js')
  if (await remakeBringsBack(sessionId).catch(() => false)) return true
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sessionId).catch(() => null)
  if (!record?.taskId || record.archived || !record.cwd) return false
  const { cannotBringBack, movesSessionsHere } = await import('./task-dir-bring-back.js')
  // A try found it cannot come back by itself (the host cannot make it, the history is gone too).
  if (cannotBringBack(sessionId, record.cwd)) return false
  const { execHostOf } = await import('./session-row-owner.js')
  const { ownTaskDirPlace } = await import('./task-dir-place.js')
  const place = await ownTaskDirPlace(record.taskId, record.cwd, execHostOf(record) ?? null)
  // A folder inside it goes on in the directory: only a leader moves a session.
  return place === 'self' || (place === 'inside' && await movesSessionsHere(sessionId))
}

/**
 * The caller tells someone (an asker, or the user) that `row` was not delivered: from here on it never
 * goes by itself, so words typed again are not sent twice when that folder comes back (review round two,
 * N2). A row that does not wait by the rule now (a Stop pending or after it) keeps its mark: the release
 * paths already leave it alone. One that reads "waiting" (FOLDER_COMING_REASON) ends its wait whole
 * (endFolderWaits), whatever the rule says of it: that promise never outlives the news. Answers why it was
 * not delivered, for the asker: never the promise.
 */
export async function noteToldUndelivered(row: WaitRow & { id: string; sessionId: string }, now: number = Date.now()): Promise<string | undefined> {
  if (row.status !== 'parked') return row.parkedReason
  if (row.parkedReason === FOLDER_COMING_REASON) {
    await endFolderWaits(row.sessionId, FOLDER_WAIT_ENDED.notMade, [row.id], { askerTold: true }).catch(() => 0)
    return goneWordsOf(row.sessionId)
  }
  if (row.folderWait !== true) return row.parkedReason
  const fence = await stopFenceOf(row.sessionId)
  if (fence !== undefined && waitsForFolder(row, fence, now)) await dropFolderWait(row.sessionId, [row.id]).catch(() => [])
  return row.parkedReason
}

/**
 * Whether this parked row says it goes by itself while the clock never sends it: it has no mark (a Walnut
 * before 2026-12-24 could drop the mark alone) or a Stop came after it. `fence`: the settled one.
 */
export function promisesInVain(row: WaitRow, fence: string | null, now: number): boolean {
  return row.status === 'parked' && row.parkedReason === FOLDER_COMING_REASON && !waitsForFolder(row, fence, now)
}

interface DroppedWait { id: string; sessionId: string; message: string; parkedReason?: string }

/**
 * Drops the mark of these parked rows of `sessionId` (all its marked ones when `ids` is left out):
 * they no longer go by themselves. The rows whose mark this call dropped, each once. The one place that
 * drops it, so a row that only read "waiting" says the folder is gone from the same write on.
 */
export async function dropFolderWait(sessionId: string, ids?: readonly string[]): Promise<DroppedWait[]> {
  const { parkRow } = await import('../queue-held-spans.js')
  const gone = await goneWordsOf(sessionId)
  const { mutateStore } = await import('../session-queue-store.js')
  return mutateStore((s) => {
    const dropped: DroppedWait[] = []
    for (const m of s.queues[sessionId] ?? []) {
      // One that still promises to go by itself with no mark (an older version dropped the mark alone) ends too.
      if (m.status !== 'parked' || (m.folderWait !== true && m.parkedReason !== FOLDER_COMING_REASON) || (ids && !ids.includes(m.id))) continue
      dropped.push({ id: m.id, sessionId, message: m.message, ...(m.parkedReason ? { parkedReason: m.parkedReason } : {}) })
      // In the same write, so no crash leaves a row that promises to go by itself and never does. It is
      // parked anew: it failed now, not when it began to wait (the user's status goes by that time).
      if (m.parkedReason === FOLDER_COMING_REASON) parkRow(m, gone)
      delete m.folderWait
    }
    return dropped
  })
}

/** Why a row that waited on its folder goes by itself no more (endFolderWaits). */
export const FOLDER_WAIT_ENDED = {
  tooOld: "its session's working folder was not back within 24 hours, so Walnut no longer sends it by itself",
  notMade: "its session's working folder could not be made again",
  inVain: "it waited for its session's working folder, and Walnut no longer sends it by itself",
} as const

/**
 * Rows of `sessionId` that waited on the folder go by themselves no more (`ids`, or every marked
 * one): their mark is dropped, and each asker hears once that its message was not delivered, also
 * one told at its deadline that it was on its way (review S2: that promise must not lapse quietly).
 * A row that only read "waiting" (FOLDER_COMING_REASON) fails now: its reason says the folder is
 * gone, and the chat and the task hear it. `askerTold`: the caller tells the asker itself.
 */
export async function endFolderWaits(sessionId: string, why: string, ids?: readonly string[], o: { askerTold?: true } = {}): Promise<number> {
  const dropped = await dropFolderWait(sessionId, ids)
  if (dropped.length === 0) return 0
  const gone = await goneWordsOf(sessionId)
  const { log } = await import('../../logging/index.js')
  log.session.info('folder wait ended: these rows go by themselves no more', { sessionId, rows: dropped.map((r) => r.id), why })
  const { requestIdOf } = await import('./undelivered-requests.js')
  const { getSessionRequest } = await import('../session-requests.js')
  const { notifyRequesterFallback, notifyFolderWaitEnded } = await import('./session-request-notify.js')
  for (const row of o.askerTold ? [] : dropped) {
    const id = requestIdOf(row)
    if (!id) continue
    try {
      const request = await getSessionRequest(id)
      if (request?.status === 'pending') await notifyRequesterFallback(request, 'error', { notDelivered: why, messageId: row.id })
      else if (request?.status === 'expired') await notifyFolderWaitEnded(request, why, { messageId: row.id })
    } catch (err) {
      log.session.warn('folder wait ended: telling the asker failed', { sessionId, messageId: row.id, requestId: id, error: err instanceof Error ? err.message : String(err) })
    }
  }
  await reportNotComing(sessionId, dropped.filter((r) => r.parkedReason === FOLDER_COMING_REASON).map((r) => r.id), gone)
  return dropped.length
}

async function goneWordsOf(sessionId: string): Promise<string> {
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sessionId).catch(() => null)
  return folderGoneWords(record?.cwd ?? 'unknown', record?.host)
}

/** Rows whose failure was said here, so the delivery that parked them does not say it again. */
const saidNotComing = new Set<string>()
export function wasSaidNotComing(id: string): boolean { return saidNotComing.has(id) }

/** Rows that read "waiting" until now failed: the chat hears it, and the task is handed back (a delivery failure's event moves no phase). */
async function reportNotComing(sessionId: string, ids: string[], reason: string): Promise<void> {
  if (ids.length === 0) return
  if (saidNotComing.size > 500) saidNotComing.clear()
  for (const id of ids) saidNotComing.add(id)
  const { reportParkedBatch } = await import('../../providers/claude-code-session.js')
  reportParkedBatch(sessionId, ids, reason)
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const taskId = (await getSessionByClaudeId(sessionId).catch(() => null))?.taskId
  if (!taskId) return
  const { applySessionPhase } = await import('../phase.js')
  await applySessionPhase(taskId, 'session:error', 'folder-wait:not-made', { sessionId, processAlive: false }).catch(() => {})
}

/**
 * The folder's banner is up (folder-gone.ts noteFolderGone): the session's rows that read "waiting"
 * say it is gone. Their mark stays: a try that failed for now (a full disk) is made again by the clock.
 */
export async function sayFolderGone(sessionId: string): Promise<void> {
  const gone = await goneWordsOf(sessionId)
  const { mutateStore } = await import('../session-queue-store.js')
  await mutateStore((s) => {
    for (const m of s.queues[sessionId] ?? []) if (m.status === 'parked' && m.parkedReason === FOLDER_COMING_REASON) m.parkedReason = gone
  })
}
