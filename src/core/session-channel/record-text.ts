/**
 * A fact record's JSON as the log made it at its append (fact-log.ts), for the facts frame that
 * sends it live (channel.ts factsFrameOf), so the frame does not make it again: on the emitter's
 * start, every own row whole in the log, that second JSON.stringify was 41 percent of the samples of
 * the live send's longest turns (2026-12-16, restart/c104-stacks-live.txt).
 *
 * Kept only for a record the log wrote as it is (its line on disk is JSON.stringify of the very
 * object the live send gets: nothing cut, no `src`), so the frame's bytes are the durable line's.
 * Held as long as the record is (a WeakMap): a record read back from the file has none, and its
 * frame makes its JSON as before.
 */
const texts = new WeakMap<object, string>()

/** `rec`'s JSON is `json` (made by JSON.stringify of `rec` itself). */
export function keepRecordText(rec: object, json: string): void {
  texts.set(rec, json)
}

/** The JSON kept for `rec` at its append, or undefined. */
export function recordText(rec: object): string | undefined {
  return texts.get(rec)
}
