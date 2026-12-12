/**
 * Due held notes of a task held for the user (it waits on him, or is snoozed) for a session its host
 * runs and judges (judge-of.ts 'host'): the quiet turn that carries them (quiet-turn.ts,
 * held-notices-sweep.ts) crosses the session channel. Until 2026-12-12 such notes waited for the
 * session's next message, sometimes for hours.
 *
 *   leader   a quiet turn can carry them only when the session's host names SESSION_QUIET_NOTES_CAP
 *            (session-channel/switch.ts) and no hand-over of it is pending (hostCarriesQuiet). The
 *            quiet turn's row goes to the host ALONE, marked quiet (quietLineOf; host-lines.ts): a
 *            take with any other line is a real turn and ends it first. The host's answer says whether
 *            it carries the line quiet; a no ends the leader's quiet turn (noteHostQuietAnswer), and
 *            the row stays kept on the host, held for the next message (session-message-queue.ts
 *            markProcessing): never lost. The turn's edges come back as the host's facts
 *            (quiet-turn.ts noteHostQuietFact), so the leader's readers (phase, unread, push, hooks)
 *            see it quiet.
 *   host     a lone quiet line opens the host's own quiet turn for its row before it is queued, when
 *            a quiet turn could carry it here too (nothing else waits or runs, no prompt open, no cold
 *            hold): openHostQuietLine. The host's runner, its phase sync, auto-continue and idle
 *            compaction then see the turn quiet, as for a session the leader runs itself.
 *
 * A host without the capability never gets a quiet line: its notes wait for the next message, as before.
 */
import { log } from '../../logging/index.js'
import type { QueuedLine } from '../session-channel/host-api.js'
import { endQuietTurn, isHeldNotesRowId, noteQuietTurnOnHost, quietTurnRow } from './quiet-turn.js'

/** On the leader: each host's last report while it runs (true: it carries quiet notes). */
const hostSays = new Map<string, boolean>()

/** A host's report, made while its service runs, said whether it names SESSION_QUIET_NOTES_CAP. */
export function noteHostQuietNotes(host: string, on: boolean): void {
  if (host) hostSays.set(host, on)
}

export function hostTakesQuietNotes(host: string | null | undefined): boolean {
  return !!host && hostSays.get(host) === true
}

/** Leader: can a quiet turn of `sid`, a session its host judges, cross to that host now? */
export async function hostCarriesQuiet(sid: string): Promise<boolean> {
  const { judgingHostOf } = await import('./judge-of.js')
  if (!hostTakesQuietNotes(judgingHostOf(sid))) return false
  const { handOverPending } = await import('../../providers/host-handover.js')
  return !handOverPending(sid)
}

/**
 * Leader: the row of `lines` (one take for the host) to mark quiet: the session's quiet turn's row,
 * when it is the only line. A take that carries the quiet row with other lines is a real turn: its
 * quiet turn ends now, before the line leaves.
 */
export function quietLineOf(sid: string, lines: ReadonlyArray<{ id: string }>): string | undefined {
  const row = quietTurnRow(sid)
  if (!row || !lines.some((m) => m.id === row)) return undefined
  // Followed from the host's facts from now: they may come before the host's answer to the send.
  if (lines.length === 1) { noteQuietTurnOnHost(sid); return row }
  endQuietTurn(sid, 'other-line')
  return undefined
}

/**
 * Leader: the host took the send whose line `rowId` was marked quiet. Not carried quiet there (it
 * answered so, or an answer that does not say): the leader's quiet turn ends, and the row stays kept
 * on the host for the next message.
 */
export function noteHostQuietAnswer(sid: string, rowId: string, answer: { readonly [k: string]: unknown }): void {
  if (quietTurnRow(sid) !== rowId || answer.quiet === true) return
  log.session.info('held quiet notes: the host that runs the session does not carry them quiet now; they wait there for its next message', { sessionId: sid, messageId: rowId })
  endQuietTurn(sid, 'host-declined')
}

/**
 * Host: a send brought `lines`. Undefined: no line asked to go quiet. Else whether this host carries
 * it quiet: the lone line of held notes, a row this queue never held (`had`: the ids it holds now),
 * with nothing else waiting or running here, opens this host's quiet turn for its row (before it is
 * queued, so the drain sees it). A resend of a row it holds is quiet only while the quiet turn is that
 * row's, and one it took once already (it ran) never opens a quiet turn.
 */
export async function openHostQuietLine(sid: string, lines: readonly QueuedLine[], had: ReadonlySet<string>): Promise<boolean | undefined> {
  if (!lines.some((l) => l.quiet === 'held-notes')) return undefined
  const l = lines[0]!
  if (lines.length !== 1 || !l.id || !isHeldNotesRowId(l.id) || l.held) return false
  const row = quietTurnRow(sid)
  if (had.has(l.id) || row === l.id) return row === l.id
  // A row this queue took once already (enqueueMessage `onceById`) is queued no more: no quiet turn for it.
  const { takenOnce } = await import('../session-message-queue.js')
  if (await takenOnce(l.id).catch(() => true)) return false
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const rec = await getSessionByClaudeId(sid)
    if (!rec || rec.archived || rec.supersededBy || rec.process_status === 'error') return false
    const [{ quietCarries, openQuietNoteTurn }, { turnRunning }] = await Promise.all([import('./held-notices-sweep.js'), import('./cold-hold.js')])
    if (await turnRunning(sid, rec.process_status)) return false
    if (!(await quietCarries(rec, sid))) return false
    await openQuietNoteTurn(sid, l.id)
    return true
  } catch (err) {
    log.session.warn('held quiet notes: the host could not open a quiet turn for them; they wait for the next message', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

/** Tests. */
export function _resetHostQuietNotesForTesting(): void {
  hostSays.clear()
}
