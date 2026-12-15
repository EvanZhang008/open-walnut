/**
 * The sessions that reported an overview, by host: what host learning reads (hosts/host-learning.ts)
 * to describe each machine, through the session tracker's wrappers.
 *
 * A row's overview is a field of its payload, so without help every read parses the payloads of a
 * host's rows: on the user's store (8.3k rows, 2.7k with an overview) a count for his busiest host
 * read 27 MB in 92 ms of CPU and the list of hosts 42 MB in 140 ms, each held on the loop thread,
 * 2 to 8 times in ten minutes as recaps came in (up to 457 ms of wall time, 2026-12-12). A partial
 * index holds one entry per row with an overview, keyed by its host: a count or the list of hosts
 * reads the index alone (0.3 ms, no payload), and a host's newest lines read only the rows they show.
 *
 * SQLite keeps the index on every write of a row, so a read after a write sees it: no cache to go
 * stale. The index is built after the open on a store that has rows (sqlite-late-index.ts); until
 * then, and on a handle that lost it, each read is the old scan of the payloads, on a worker thread.
 */
import type { Database } from '../../lib/sqlite.js'
import { forgetIndex, hasIndex, type LateIndex } from '../../lib/sqlite-late-index.js'
import { log } from '../../logging/index.js'
import { readOffThread } from '../../lib/sqlite-read-worker.js'

/** A session's host as host learning names it: this Mac's rows carry no host, or '' or `__local__`. */
const HOST_KEY = `coalesce(nullif(host, ''), '__local__')`
/**
 * The row reported an overview: one predicate for the index's condition and the scan, which the
 * planner needs word for word to use the index. The instr test first skips the JSON parse of every
 * payload that names no overview, on each write and each scanned row (json_valid then json_extract
 * parsed each payload twice, 2026-11-30: 255 to 1,226 ms a read of 4.7k rows under memory pressure);
 * json_valid before json_extract keeps a malformed payload from failing a write or the read. Only a
 * text counts: an overview is a string (types.ts), and host learning trims each one into its prompt.
 */
const HAS_OVERVIEW = `instr(payload, '"overview"') > 0 AND json_valid(payload) AND json_type(payload, '$.overview') = 'text' AND json_extract(payload, '$.overview') <> ''`
export const OVERVIEW_HOST_INDEX = 'sessions_overview_host'
export const OVERVIEW_HOST_LATE_INDEX: LateIndex = {
  name: OVERVIEW_HOST_INDEX,
  table: 'sessions',
  sql: `CREATE INDEX IF NOT EXISTS ${OVERVIEW_HOST_INDEX} ON sessions(${HOST_KEY}, last_active_at) WHERE ${HAS_OVERVIEW}`,
  warm: 'SELECT max(length(payload)) FROM sessions NOT INDEXED',
}

/** A session that said what it did, as host learning reads it. */
export interface HostSessionLine { claudeSessionId: string; cwd: string; title: string; overview: string; lastActiveAt: string }

interface Scope { from: string; where: string; args: string[] }

const reads = { indexed: 0, scanned: 0, lostIndex: 0 }
/** Tests: how many reads the index answered and how many the scan did. */
export function _hostOverviewPathsForTesting(): Readonly<typeof reads> { return { ...reads } }

/**
 * The rows of the statement `build` makes over the rows with an overview, on `host` when one is named
 * ('' is this Mac's, as `__local__`): through the index on this thread when the handle has it, else
 * by the scan of the payloads on a worker thread (sqlite-read-worker.ts), which reads every payload.
 */
async function overviewRows(db: Database, host: string | undefined, build: (s: Scope) => { sql: string; args?: unknown[] }): Promise<Record<string, unknown>[]> {
  const key = host === '' ? '__local__' : host
  const args = key === undefined ? [] : [key]
  // hasIndex remembers an index it once saw: one dropped since (by hand) fails its INDEXED BY, and
  // the scan answers instead. Any other error is the read's own.
  if (hasIndex(db, OVERVIEW_HOST_INDEX)) {
    try {
      const q = build({ from: `sessions INDEXED BY ${OVERVIEW_HOST_INDEX}`, where: [...(key === undefined ? [] : [`${HOST_KEY} = ?`]), HAS_OVERVIEW].join(' AND '), args })
      const rows = db.prepare(q.sql).all(...(q.args ?? [])) as Record<string, unknown>[]
      reads.indexed += 1
      return rows
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (!/no such index|no query solution/i.test(message)) throw err
      // Gone since hasIndex saw it (dropped by hand, or a file whose index another build removed):
      // said once, and later reads go to the scan without trying it.
      forgetIndex(db, OVERVIEW_HOST_INDEX)
      reads.lostIndex += 1
      log.session.warn('host overviews: the overview index is gone; reads scan the payloads on a worker until the next open builds it', { file: db.name, error: message })
    }
  }
  const scanHost = key === undefined ? [] : [key === '__local__' ? "(host IS NULL OR host IN ('', '__local__'))" : 'host = ?']
  const q = build({ from: 'sessions', where: [...scanHost, HAS_OVERVIEW].join(' AND '), args: key === '__local__' ? [] : args })
  const [rows] = await readOffThread(db, [{ sql: q.sql, args: q.args ?? [] }])
  reads.scanned += 1
  return (rows ?? []) as Record<string, unknown>[]
}

/** How many sessions on one host reported an overview (`__local__` = this Mac's). */
export async function countHostOverviews(db: Database, host: string): Promise<number> {
  const rows = await overviewRows(db, host, (s) => ({ sql: `SELECT count(*) AS n FROM ${s.from} WHERE ${s.where}`, args: s.args }))
  return Number(rows[0]?.n ?? 0)
}

/** The newest `limit` sessions on one host that reported an overview, a few columns each. */
export async function newestHostOverviews(db: Database, host: string, limit: number): Promise<HostSessionLine[]> {
  return await overviewRows(db, host, (s) => ({
    sql: `SELECT claude_session_id AS claudeSessionId, coalesce(cwd, '') AS cwd, coalesce(title, '') AS title,
            json_extract(payload, '$.overview') AS overview, coalesce(last_active_at, '') AS lastActiveAt
       FROM ${s.from} WHERE ${s.where} ORDER BY last_active_at DESC, rowid DESC LIMIT ?`,
    args: [...s.args, Math.max(1, Math.min(Math.floor(limit), 200))],
  })) as unknown as HostSessionLine[]
}

/** Every host that has a session with an overview (`__local__` for this Mac). */
export async function hostsWithOverviews(db: Database): Promise<string[]> {
  return (await overviewRows(db, undefined, (s) => ({ sql: `SELECT DISTINCT ${HOST_KEY} AS host FROM ${s.from} WHERE ${s.where}`, args: s.args }))).map((r) => String(r.host))
}
