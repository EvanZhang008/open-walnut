/**
 * A session whose folder is its task's own directory, or a folder in it, which a sweep removed
 * (task-dir-sweep.ts, 7 days after completion; the prune, a finished task's clean clones): Walnut
 * brings it back by itself (2026-12-07: a reopened task's message was refused). The recorder
 * (folder-gone.ts noteFolderGone) and the delivery clock (folder-wait.ts folderIsBackFor) both ask
 * bringBackOwnTaskDir; walnutBringsBack (folder-wait.ts) reads movesSessionsHere and cannotBringBack.
 * A session its host judges is moved by that host (continueFolderHere, asked through
 * continueOnJudgingHost), where its row is written.
 */
import { log } from '../../logging/index.js'
import type { SessionRecord } from '../types.js'
import { SessionControlError } from './session-controls.js'
import type { FolderWaitPick } from './folder-wait.js'
import { continueInNewFolder, folderState, type ContinueOpts, type ContinueResult } from './folder-gone.js'

/** What bringBackOwnTaskDir did (below). */
export type BringBack = 'restored' | 'continued' | 'no' | 'failed'

/** Sessions whose task directory cannot come back by itself, by folder: asked by walnutBringsBack. */
const cannotBring = new Set<string>()
const bringKey = (sessionId: string, cwd: string) => `${sessionId}\0${cwd}`

/** Walnut found it cannot bring this session's folder back by itself (bringBackOwnTaskDir 'failed'). */
export function cannotBringBack(sessionId: string, cwd: string): boolean {
  return cannotBring.has(bringKey(sessionId, cwd))
}

/**
 * `cwd` is gone and is task `taskId`'s own directory or a folder in it: the sweep removes a
 * completed task's directory after 7 days (task-dir-sweep.ts), and the prune its clean clones; a
 * reopened task must still take messages (2026-12-07: a reopened task on a dev host refused one, its
 * directory gone). 'restored': it was the session's folder and is made again (the CLI keeps the
 * conversation under the path, so the same path resumes it). 'continued': the session ran in a folder
 * inside it, which is not made again (a clone it made there): the session goes on in the directory,
 * as the button does, and what waited went out. 'no': elsewhere, not this server's to move (a
 * follower's record is a copy), or not now (a full disk: the delivery clock tries again). 'failed': it
 * cannot come back by itself (the host cannot make the directory, or the conversation's history is
 * gone too): the caller records the folder for the person's button. A folder in the task's workspace that could
 * not be made again goes on in the directory the same way, told why ('continued'). A folder of the user's own is
 * never moved from by itself: it may be away for a while (a rename, a disk not mounted), so the button stays.
 */
export async function bringBackOwnTaskDir(sessionId: string, taskId: string, cwd: string, host: string | null | undefined, o: { afterRefusal?: boolean } = {}): Promise<BringBack> {
  const failed = (why: string): BringBack => {
    cannotBring.add(bringKey(sessionId, cwd))
    log.session.warn('folder gone: its task directory cannot be brought back by itself', { sessionId, taskId, cwd, host: host ?? '__local__', why })
    return 'failed'
  }
  try {
    const { ownTaskDirPlace, remakeOwnTaskDir } = await import('./task-dir-place.js')
    const place = await ownTaskDirPlace(taskId, cwd, host)
    if (place === 'self') {
      const made = await remakeOwnTaskDir(taskId, cwd, host)
      if (made === 'never') return failed('the host cannot make task directories')
      return await folderState(cwd, host) === 'present' ? 'restored' : 'no'
    }
    // A folder in its task's workspace, which Walnut tried and could not make again (its callers ask the remake
    // first): the message must not wait on it (2026-12-24: an expired sign-in stopped the checkout, and a
    // message waited 2 h 55 min and was given up).
    const lost = place ? null : await (await import('../workspaces/remake.js')).gaveUpWorkspace(taskId, cwd, host)
    if ((place !== 'inside' && !lost) || !(await movesSessionsHere(sessionId))) return 'no'
    const how: ContinueOpts = lost
      ? { by: 'walnut:workspace-lost', why: 'workspace', detail: lost.detail, noRemake: true, ...(lost.pressed.includes(sessionId) ? { pick: 'all' as const } : {}) }
      : { by: 'walnut:task-dir', why: 'task-dir' }
    // The refusal that brought us here is recorded before its batch is parked (the spawn's error
    // and the queue's settle share one note): the move waits for that batch, so it sends it with
    // its notice instead of leaving it parked behind a folder that is back (2026-12-08, on prod).
    if (o.afterRefusal) await batchSettled(sessionId)
    // Moved only from the folder found in the directory: one it moved to meanwhile is not this one's.
    const r = await continueInNewFolder(sessionId, { ...how, expectFrom: cwd })
    return r.status === 'continued' ? 'continued' : 'no'
  } catch (err) {
    const code = err instanceof SessionControlError ? err.extra?.code : undefined
    if (code === 'history_missing') return failed('the conversation\'s history is gone too')
    if (code === 'history_conflict') return failed(err instanceof Error ? err.message : 'the history is in two places')
    // A host too old for the move: it updates with its next deploy, and the delivery clock asks again.
    if (code === 'host_needs_update') { log.session.info('folder gone: its host needs an update to move it; asked again later', { sessionId, taskId, cwd, host: host ?? '__local__' }); return 'no' }
    if (code === 'task_dir' && err instanceof SessionControlError && (err.statusCode === 404 || err.statusCode === 409)) return failed(err.message)
    log.session.warn('folder gone: its task directory was not brought back', { sessionId, taskId, cwd, host: host ?? '__local__', error: err instanceof Error ? err.message : String(err) })
    return 'no'
  }
}

const SETTLE_WAIT_MS = 10_000

/** Until no row of `sessionId` is on its way to a CLI (at most SETTLE_WAIT_MS, then said). */
async function batchSettled(sessionId: string): Promise<void> {
  const { getQueue } = await import('../session-message-queue.js')
  const until = Date.now() + SETTLE_WAIT_MS
  while (Date.now() < until) {
    const rows = await getQueue(sessionId).catch(() => [])
    if (!rows.some((m) => m.status === 'processing')) return
    await new Promise((r) => setTimeout(r, 100))
  }
  // A row still on its way: the move goes on, and what it does not send the delivery clock sends.
  log.session.warn('folder gone: a row of the session was still on its way to its CLI; moving it anyway', { sessionId, waitedMs: SETTLE_WAIT_MS })
}

/**
 * This server moves `sessionId` to another folder by itself: the leader, for a row it writes or one
 * its host judges (continueInNewFolder hands that move to the host, continueOnJudgingHost below), and
 * a host's own service for a row it judges. Never a follower's copy of someone else's row (the
 * companion's).
 */
export async function movesSessionsHere(sessionId: string): Promise<boolean> {
  const { isFollower } = await import('../server-role.js')
  if (!isFollower()) return true
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const { rowOwnedHere, thisHostKey } = await import('./session-row-owner.js')
  const record = await getSessionByClaudeId(sessionId).catch(() => null)
  return rowOwnedHere(record, thisHostKey())
}

/** What a host answers its leader for continueFolderHere: the move, or why not (an error never crosses as a throw). */
export type HostContinueAnswer =
  | { result: ContinueResult; folderMoved?: SessionRecord['folderMoved'] }
  | { error: { message: string; statusCode: number; code?: string } }

/**
 * On the host that runs and judges `sessionId` (its leader's continueOnJudgingHost asks it, host-lifecycle.ts):
 * the move into the task's directory, carried out where the row is written. Only the options a leader
 * may pass are read; a host never starts a new conversation by itself (noFresh): that is its leader's.
 */
export async function continueFolderHere(sessionId: string, opts?: unknown): Promise<HostContinueAnswer> {
  const o = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>
  const pass: ContinueOpts = {
    noFresh: true,
    ...(typeof o.by === 'string' ? { by: o.by.slice(0, 120) } : {}),
    ...(o.pick === 'all' || o.pick === 'waited' ? { pick: o.pick as FolderWaitPick } : {}),
    ...(o.why === 'task-dir' || o.why === 'workspace' ? { why: o.why } : {}),
    ...(typeof o.detail === 'string' ? { detail: o.detail.slice(0, 1_500) } : {}),
    ...(typeof o.expectFrom === 'string' ? { expectFrom: o.expectFrom } : {}),
  }
  try {
    const result = await continueInNewFolder(sessionId, pass)
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const record = await getSessionByClaudeId(sessionId).catch(() => null)
    return { result, ...(record?.folderMoved ? { folderMoved: record.folderMoved } : {}) }
  } catch (err) {
    return {
      error: {
        message: err instanceof Error ? err.message : String(err),
        statusCode: err instanceof SessionControlError ? err.statusCode : 500,
        ...(err instanceof SessionControlError && typeof err.extra?.code === 'string' ? { code: err.extra.code } : {}),
      },
    }
  }
}

/** A host's answer, short: a slow host never holds the delivery clock's sweep for long. */
const HOST_CONTINUE_TIMEOUT_MS = 20_000

/**
 * On the leader, for a session its host runs and judges: the move goes to that host, which writes
 * the row (its folder fields are the host's, session-row-owner.ts); a move here carried the history
 * but not the folder (review, 2026-12-08). What stays the leader's: the task's workspace (made again
 * here, as continueNow does), a folder that is there (what waits goes from here), and after the move the task's folder and the
 * rows it parked itself. A session whose history is gone too gets no new conversation here: the task's
 * link to it is the host's. The host is told the folder this leader saw, so a late or second ask never
 * moves a session that moved since. A host too old for the member answers host_needs_update; its panel
 * button waits for its update.
 */
export async function continueOnJudgingHost(sessionId: string, opts: ContinueOpts): Promise<ContinueResult> {
  const by = opts.by ?? 'human'
  const pick: FolderWaitPick = opts.pick ?? (by.startsWith('walnut:') ? 'waited' : 'all')
  const { getSessionByClaudeId, updateSessionRecordConditionally } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sessionId)
  if (!record) throw new SessionControlError('Session not found', 404)
  if (!record.taskId) throw new SessionControlError('Session has no task, so it has no task directory to move to', 400)
  const taskId = record.taskId
  const from = record.cwd ?? ''
  if (!from) throw new SessionControlError('This session has no working folder recorded', 400)
  if (opts.expectFrom !== undefined && from !== opts.expectFrom) {
    throw new SessionControlError(`This session works in ${from} now, not ${opts.expectFrom}; nothing was moved`, 409, { code: 'folder_moved' })
  }
  const { folderIsBack } = await import('./folder-gone.js')
  const sendIfBack = async (): Promise<ContinueResult | null> => {
    const sent = await folderIsBack(sessionId, taskId, { pick })
    return sent > 0 ? { status: 'continued', sessionId, cwd: from, from: record.folderMoved?.from ?? from, history: 'kept', sent } : null
  }

  // The task's own workspace is the leader's: made again where it was, as continueNow does (it
  // answers 'no' for any other folder without asking the host).
  const remake = await import('../workspaces/remake.js')
  const remade = opts.noRemake ? 'no' : await remake.remakeForGoneFolder(taskId, from, record.host, { waitMs: remake.BUTTON_WAIT_MS, resume: true })
  if (remade === 'present') {
    const r = await sendIfBack()
    if (r) return r
    throw new SessionControlError(`The folder ${from} is there; send a message to continue in it`, 409, { code: 'folder_present' })
  }
  // A person's press while the remake runs is kept on it, so its end sends all that waited; not kept
  // (the remake ended meanwhile): a folder there now sends them all here.
  if (remade === 'pending' && pick === 'all' && !await remake.notePressedDuringRemake(taskId, sessionId)
    && await folderState(from, record.host) === 'present') { const r = await sendIfBack(); if (r) return r }
  if (remade === 'pending') throw new SessionControlError(`Walnut is making this task's workspace again at ${from}; the waiting messages go out when it is ready`, 409, { code: 'workspace_remaking' })

  const { onJudgingHost } = await import('./host-judged-controls.js')
  let answer: HostContinueAnswer
  try {
    answer = await onJudgingHost(sessionId, 'continueFolderHere', [{ ...opts, pick, expectFrom: from }], { timeoutMs: HOST_CONTINUE_TIMEOUT_MS }) as HostContinueAnswer
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/no_such_member|not_allowed|unknown member/i.test(message)) {
      // An old host still sends to a folder that is there; only a move waits for its update.
      if (await folderState(from, record.host) === 'present') { const r = await sendIfBack(); if (r) return r }
      throw new SessionControlError('The Walnut service on the host that runs this session needs an update before it can continue it in a new folder; it updates with its next deploy', 409, { code: 'host_needs_update' })
    }
    throw new SessionControlError(`The host that runs this session did not answer (${message}); try again when it answers, or move the task to another host (task_move)`, 503, { code: 'host_unreachable' })
  }
  if (!answer || typeof answer !== 'object') throw new SessionControlError('The host that runs this session gave no answer; try again when it answers, or move the task to another host (task_move)', 502, { code: 'host_unreachable' })
  if ('error' in answer) {
    const code = answer.error.code
    // The host saw the folder there: what this leader holds for it goes from here.
    if (code === 'folder_present') { const r = await sendIfBack(); if (r) return r }
    // History gone too: a new conversation is not started for a session its host judges (its task's
    // link is the host's to hand over, review 2026-12-08); the person starts one for the task.
    if (code === 'history_missing') {
      throw new SessionControlError(`${answer.error.message.replace(/; continue it in a new folder from its panel$/, '')}; start a new session for this task`, 409, { code })
    }
    throw new SessionControlError(answer.error.message, answer.error.statusCode, code ? { code } : undefined)
  }
  const result = answer.result
  if (result.status !== 'continued') return result
  // The host found the folder there again and sent what it held: what this leader holds goes too, with no move said.
  if (result.cwd === from) { await folderIsBack(sessionId, taskId, { pick }); return result }
  const { writingAsHost } = await import('./session-row-owner.js')
  // Into this copy at once, unless a newer row (the channel's record) already moved it on: then
  // that newer move's own answer points the task and sends, never this late one.
  const taken = await writingAsHost(() => updateSessionRecordConditionally(sessionId, {
    cwd: result.cwd, cwdGone: undefined, ...(answer.folderMoved ? { folderMoved: answer.folderMoved } : {}),
  } as Partial<SessionRecord>, (cur) => cur.cwd === result.from || cur.cwd === result.cwd, { preserveLastActiveAt: true })).catch(() => null)
  if (!taken) {
    log.session.warn('folder gone: the host moved the session, and this leader\'s copy had moved on meanwhile', { sessionId, taskId, from: result.from, to: result.cwd })
    return result
  }
  const { afterMoveOnHost } = await import('./folder-gone.js')
  await afterMoveOnHost(sessionId, taskId, result.from, result.cwd, opts.why, pick, answer.folderMoved?.told === true, record.host, opts.detail)
  return result
}
