/**
 * The lines a leader queued for a session its host runs, as they cross to that host: the ONLY
 * place a queued row becomes a host's line (a send in host-judged-send.ts, a resume in
 * host-resume.ts).
 *
 * The pictures and files a line names are this machine's, so they are copied to the host first
 * and the line names the host's copies (outbound-attachments.ts); a line that names none goes as
 * it is and touches no link. The row in this queue keeps its own words: a line that goes again is
 * copied again. In line order, one at a time, inside the session's command order, as the write of
 * a session this server runs waits for the same copy.
 *
 * 2026-12-11: there was no copy. A picture pasted into a session its host ran reached the agent
 * as a path of the leader's disk ("File does not exist"), and the chat drew a broken image.
 * Guard: tests/web/routes/pictures-never-dropped.test.ts.
 */
import { heldOf } from '../core/sessions/handed-holds.js'
import type { QueuedLine } from '../core/session-channel/host-api.js'
import type { QueuedMessage } from '../core/session-queue-store.js'
import { namesLocalAttachment, newCopyRecord, shipForHostSession } from './outbound-attachments.js'

/** One queued row as it crosses to a host (host-api.ts QueuedLine). `quiet`: it carries the leader's quiet turn. */
function queuedLineOf(m: QueuedMessage, quiet: boolean): QueuedLine {
  const held = heldOf(m)
  return {
    id: m.id, message: m.message,
    ...(m.userUuid ? { userUuid: m.userUuid } : {}), ...(m.lineUuid ? { lineUuid: m.lineUuid } : {}),
    ...(m.lineUuid && typeof m.lineAt === 'number' ? { lineAt: m.lineAt } : {}),
    ...(m.closesPrompt ? { closesPrompt: true as const } : {}), ...(m.sentBy ? { sentBy: m.sentBy } : {}),
    ...(m.standIn ? { standIn: m.standIn } : {}), ...(m.sentAs ? { sentAs: m.sentAs } : {}),
    ...(m.asSent !== undefined ? { asSent: m.asSent } : {}),
    ...(held ? { held } : {}), ...(quiet ? { quiet: 'held-notes' as const } : {}),
  }
}

export interface HostHand {
  /** The lines as the host takes them. */
  queued: QueuedLine[]
  /** The send's own copy of its words (`ownWords`), naming the same copies on the host. */
  words: string
}

/**
 * `lines` as `host` takes them. `ownWords`: the words the send itself carries beside its queued
 * lines (the bus event's `message`); they name the same files, so they read the same: the copy a
 * line already took over, or the reason it could not be copied, with no second try. Words no line
 * carried (an engine whose send is its own delivery) are copied on their own. `quietRow`: the row that
 * carries the session's quiet turn alone (sessions/host-quiet-notes.ts quietLineOf), marked quiet.
 */
export async function linesForHost(sid: string, host: string, lines: readonly QueuedMessage[], ownWords = '', quietRow?: string): Promise<HostHand> {
  const queued: QueuedLine[] = []
  /** What each file's copy did so far: the same file in a later line, or in `ownWords`, crosses once. */
  const record = newCopyRecord()
  let owner: { sessionId: string; taskId?: string; alias?: string } | undefined
  const forHost = async (words: string): Promise<string> => {
    if (!await namesLocalAttachment(words)) return words
    if (!owner) {
      const { getSessionByClaudeId } = await import('../core/session-tracker.js')
      const row = await getSessionByClaudeId(sid).catch(() => null)
      owner = { sessionId: sid, ...(row?.taskId ? { taskId: row.taskId } : {}), ...(row?.host ? { alias: row.host } : {}) }
    }
    return shipForHostSession(host, words, owner, owner.alias, record)
  }
  for (const m of lines) {
    const message = await forHost(m.message)
    queued.push(queuedLineOf(message === m.message ? m : { ...m, message }, m.id === quietRow))
  }
  return { queued, words: await forHost(ownWords) }
}
