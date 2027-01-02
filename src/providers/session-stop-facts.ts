/**
 * The stop that stands over each session of a home, read from the records this host still keeps for its
 * primary: who asked, when, and whether it ended the turn or the session. It is what a row here shows
 * while the primary is away (follower-entry-core.ts sessions, replica/away-live-rows.ts); once the primary
 * took the records its own row says it.
 *
 *   stop                              ends the session, asked by `by` ('human', a task, a session; absent: an
 *                                     older companion did not say)
 *   session-act interrupt             the person's Stop of the turn (an agent's leaves no record)
 *   session-act spoke, a person's     the person wrote to it again: no stop stands
 *     words delivered to it
 *   resume                            it was started again: a stop that was nobody's wish to wait is over
 */
export interface SessionStopFact { id: string; at: string; by?: string; how: 'turn' | 'session' }

type JournalRecord = { kind: string; sid?: unknown; toSessionId?: unknown; person?: unknown; act?: unknown; actId?: unknown; stopRequestId?: unknown; requestedAt?: unknown; by?: unknown; idle?: unknown }

/** Whose stop waits for a person's word: theirs, and one nobody signed (person-stop.ts). */
export const waitsForPerson = (stop: Pick<SessionStopFact, 'by' | 'how'>): boolean => stop.how === 'turn' || stop.by === undefined || stop.by === 'human' || stop.by === 'unknown'

/** The stops that stand, by session. `records`: the home's, oldest first. */
export function sessionStopsOf(records: Iterable<object>): Map<string, SessionStopFact> {
  const out = new Map<string, SessionStopFact>()
  for (const r of records as Iterable<JournalRecord>) {
    if (r.kind === 'delivery') {
      if (r.person === true && typeof r.toSessionId === 'string') out.delete(r.toSessionId)
      continue
    }
    const sid = typeof r.sid === 'string' ? r.sid : ''
    if (!sid) continue
    const at = typeof r.requestedAt === 'string' ? r.requestedAt : ''
    if (r.kind === 'stop' && typeof r.stopRequestId === 'string') {
      // Nothing of it ran when this one came: an earlier stop is the one that ended it.
      if (r.idle === true && out.get(sid)?.how === 'session') continue
      out.set(sid, { id: r.stopRequestId, at, ...(typeof r.by === 'string' ? { by: r.by } : {}), how: 'session' })
    } else if (r.kind === 'session-act' && r.act === 'interrupt' && typeof r.actId === 'string') {
      out.set(sid, { id: r.actId, at, by: 'human', how: 'turn' })
    } else if (r.kind === 'session-act' && r.act === 'spoke') {
      out.delete(sid)
    } else if (r.kind === 'resume') {
      const stop = out.get(sid)
      if (stop && !waitsForPerson(stop)) out.delete(sid)
    }
  }
  return out
}
