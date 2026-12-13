/**
 * What an open chat reads when its history is bumped (a turn's end, an error, a reconnect).
 *
 * A cursor a read answered (or a kept copy carried) is known, even when it is 0: a session whose
 * first read answered empty reads what came after nothing, a delta, at its turn's end. Before any
 * read answered there is no cursor to read after: the bump is still the first load, which reads
 * everything (2026-11-12: a `since=0` read that replaced a first load kept a cached copy off
 * screen). The session cache used to send that delta beside the chat's own read; since the chat
 * reads each turn end alone (session-cache.ts readsTurnEnds, 2026-12-13), an empty column read no
 * delta at all and history-keeps-shown.spec.ts went red on CI.
 */
export interface HistoryCursor {
  /** Combined-message count the chat holds up to. */
  at: number
  /** A read answered it, or a kept copy carried it, for this session. */
  known: boolean
}

export type BumpRead = 'delta' | 'first-load'

export function bumpReadOf(version: number, cursor: HistoryCursor): BumpRead {
  if (version > 0 && (cursor.known || cursor.at > 0)) return 'delta'
  return 'first-load'
}
