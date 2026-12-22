/**
 * Ids that begin with the time they were made, for rows a database keys by them.
 *
 * Why (2026-12-22, read from the page numbers in the live WALs): a key that is random puts every new
 * row on an index page of its own. The applied-ops ledger keyed its rows by random op ids: 169 commits
 * wrote 229 different leaves of the table and 164 of the op id index, and at a checkpoint each such
 * 4 KB page costs the Mac's disk a whole 16 KB memory page, about 90 KB for a row of 900 bytes; the
 * prune wrote as many again to take the row out a month later. The usage file's response ids (a hash)
 * were 67% of the pages its checkpoints copied. An id that begins with the time puts new rows side by
 * side: a hundred of them share a few pages, and the month-old rows a prune takes lie together too.
 *
 * The rest of the id is as random as before, so two made in one millisecond still differ. Nothing may
 * read the time back out of one: an id from an older client, or given by a caller, has none.
 *
 * A leaf with no imports: the CLI bundle, the process manager and the web client carry it.
 */

/** 48 bits of milliseconds since 1970 as 12 hex digits (as a UUIDv7 begins): sorts by time until the year 10889. */
export function timeHex(ms: number = Date.now()): string {
  return Math.max(0, Math.floor(ms)).toString(16).padStart(12, '0')
}

/** `uuid` (a random one, version 4) with its first 48 bits the time: a version 7 UUID, 74 bits of it random. */
export function timeOrderedUuid(uuid: string, ms: number = Date.now()): string {
  const t = timeHex(ms)
  return `${t.slice(0, 8)}-${t.slice(8)}-7${uuid.slice(15)}`
}
