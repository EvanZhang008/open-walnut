/**
 * His words of an in-place rewind its host carries out (session-rewind.ts rewindInPlaceOnItsHost).
 * A rewind of a session its host runs and judges is done there; what is left on the leader is its
 * own: the history it holds, and his words of the turn taken back, which the task no longer reads
 * back to the session nor owes it (user-asks.ts dropRewoundWords).
 *
 * They are owed from the moment the host is asked, and dropped at the first word that the rewind
 * happened: the host's row record with that rewind's own cut (session-tracker.ts
 * applyHostChannelBatch), or the call's answer, whichever comes first. So a message he sends once
 * the session is back is not taken for one of the turn that went, and a rewind whose answer was lost
 * (a link cut, the call's time limit) still drops them when its row says it happened.
 *
 * Only that rewind's own cut settles it: one the row did not hold when the host was asked, at the
 * row that rewind goes back to. Any other cut (a later rewind to another message, a cut the host
 * records for a CLI that died before its first turn) is not its proof. One entry per session: a
 * rewind asked later is another message's, and the earlier one owes nothing any more, unless the
 * host refuses the later one: a retry asked while the first is still under way there is refused
 * (409), and the first, which may yet happen, is owed again. Held in memory for a few minutes
 * only: a rewind that did not happen owes nothing.
 */
import type { SessionRecord } from '../types.js'
import type { RowOfHis } from './user-asks.js'
import { log } from '../../logging/index.js'

/** How long a lost answer's words wait for the host's row: past the call's own limit and a reconnect. */
export const REWOUND_WORDS_OWED_MS = 10 * 60_000
const OWED_MAX = 50

/** One rewind asked of a host: the row it goes back to, and what the leader's row held then. */
export interface OwedWords {
  taskId?: string; hisRow: RowOfHis; anchor: string; cuts: number; until: number; dropped?: true
  /** The rewind of the same session this one took the place of: owed again if this one is refused. */
  before?: OwedWords
}
const owed = new Map<string, OwedWords>()

/**
 * An in-place rewind of `sessionId` is asked of its host now: back to the row `anchor` (the uuid its
 * cut will carry), before `hisRow`, with `cuts` cuts on this server's copy of the row. Answers the
 * entry, which the caller confirms or forgets when the host answered.
 */
export function oweRewoundWords(sessionId: string, o: { taskId?: string; hisRow: RowOfHis; anchor: string; cuts: number }, now = Date.now()): OwedWords {
  for (const [sid, e] of owed) if (e.until < now) owed.delete(sid)
  const before = owed.get(sessionId)
  owed.delete(sessionId)
  if (owed.size >= OWED_MAX) owed.delete(owed.keys().next().value!)
  // One step back is kept, never a chain of them.
  if (before) delete before.before
  const entry: OwedWords = { ...o, until: now + REWOUND_WORDS_OWED_MS, ...(before && !before.dropped ? { before } : {}) }
  owed.set(sessionId, entry)
  return entry
}

/**
 * The host refused that rewind: nothing went back by it, and it owes nothing. The rewind it took the
 * place of is owed again (it got no answer, and may be the one still under way on the host). A later
 * rewind's entry stays.
 */
export function forgetRewoundWords(sessionId: string, entry: OwedWords, now = Date.now()): void {
  if (owed.get(sessionId) !== entry) return
  const before = entry.before
  if (before && !before.dropped && before.until >= now) owed.set(sessionId, before)
  else owed.delete(sessionId)
}

/** The host answered that rewind as done: his words are dropped now, unless its row record did it already. Never throws. */
export async function confirmRewoundWords(sessionId: string, entry: OwedWords): Promise<boolean> {
  if (owed.get(sessionId) === entry) owed.delete(sessionId)
  return drop(sessionId, entry, 'answer')
}

/**
 * The host's row of `row` came with other cuts than this server held: when a rewind of it is owed
 * its words and the row now holds that rewind's own cut, the host did carry it out, and they are
 * dropped now. True when they were. Never throws.
 */
export async function settleRewoundWords(row: Pick<SessionRecord, 'claudeSessionId' | 'inPlaceRewinds'>, now = Date.now()): Promise<boolean> {
  const sessionId = row.claudeSessionId
  const e = owed.get(sessionId)
  if (!e) return false
  if (e.until < now) { owed.delete(sessionId); return false }
  if (!(row.inPlaceRewinds ?? []).slice(e.cuts).some((cut) => cut.uuid === e.anchor)) return false
  owed.delete(sessionId)
  return drop(sessionId, e, 'row')
}

/** Once per rewind, whoever said first that it happened. */
async function drop(sessionId: string, e: OwedWords, saidBy: 'row' | 'answer'): Promise<boolean> {
  if (e.dropped) return false
  e.dropped = true
  try {
    await (await import('./user-asks.js')).dropRewoundWords(e.taskId, sessionId, e.hisRow)
    if (saidBy === 'row') log.session.info('rewind: the host\'s row says it rewound the session; his words of the turn taken back are dropped from the task', { sessionId, taskId: e.taskId })
    return true
  } catch (err) {
    log.session.warn('rewind: his words of the turn taken back were not dropped from the task', { sessionId, taskId: e.taskId, error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

/** Tests: forget what is owed. */
export function _resetRewoundWordsOwedForTesting(): void {
  owed.clear()
}
