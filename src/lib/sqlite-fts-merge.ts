/**
 * How often an FTS5 index merges its segments, kept in the index itself (`<table>_config`), where any
 * build's writes read it. A merge under way finishes as it began.
 *
 *  - `automerge`: segments of one level merged into one (FTS5's own: 4).
 *  - `deletemerge` (contentless_delete tables): the share of a segment's rows deleted, in percent, at
 *    which it is merged alone to drop them (FTS5's own: 10).
 */
import type { Database } from './sqlite.js'

export type FtsMerge = Partial<Record<'automerge' | 'deletemerge', number>>

/** Set what `table` does not hold yet. Throws as any write does (another connection's lock). */
export function setFtsMerge(db: Database, table: string, merge: FtsMerge): void {
  for (const [key, want] of Object.entries(merge)) {
    const now = db.prepare(`SELECT v FROM ${table}_config WHERE k = ?`).get(key) as { v: number } | undefined
    if (now?.v !== want) db.prepare(`INSERT INTO ${table}(${table}, rank) VALUES(?, ?)`).run(key, want)
  }
}
