/**
 * The real-use monitor's own file: `WALNUT_HOME/local/usage-watch.sqlite` (`/local/` stays on this
 * machine, out of sync and backups' content). Hourly rows per tool op, route and page-error kind,
 * the recent problems one by one, the watches tasks registered, and the ships Walnut saw.
 * Nothing in it is content: names, counts, sizes, times and error codes; task ids only in the
 * watches and ships tasks registered themselves, in the notes sent (with the titles of the
 * tasks they name, as the note said them), and with the session and host of each failed Walnut
 * tool call a session read (tool_errors: which op, which code, never its words). The cloud
 * companion's batches of rows are kept by their random ids, so a resent batch is added once.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database, { type Database as DB } from '../../lib/sqlite.js'
import { reopenIfWiped } from '../../lib/sqlite-wiped.js'
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import { backfillSides, emptyAgg, mergeAgg, type Agg, type UsageKind } from './agg.js'

export const RETAIN_HOURS = 30 * 24
export const RETAIN_EVENT_DAYS = 14
export const MAX_EVENTS = 5_000

let fileOverride: string | null = null
let db: DB | null = null

/** For tests: another file (null: the default). Closes the open one. */
export function setUsageWatchFile(file: string | null): void {
  closeUsageWatchStore()
  fileOverride = file
}

export function usageWatchFile(): string {
  return fileOverride ?? path.join(WALNUT_HOME, 'local', 'usage-watch.sqlite')
}

export function closeUsageWatchStore(): void {
  try { db?.close() } catch { /* already closed */ }
  db = null
}

function open(): DB {
  const file = usageWatchFile()
  // A test that wipes the data home under a kept handle gets a fresh file (src/lib/sqlite-wiped.ts).
  if (db) return (db = reopenIfWiped(file, db, () => create(file), (old) => old.close()))
  return (db = create(file))
}

function create(file: string): DB {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const d = new Database(file)
  d.pragma('journal_mode = WAL')
  d.exec(`
    CREATE TABLE IF NOT EXISTS hours (
      hour INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, agg TEXT NOT NULL,
      PRIMARY KEY (hour, kind, name));
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
      problem TEXT NOT NULL, code TEXT, chars INTEGER, ms INTEGER);
    CREATE INDEX IF NOT EXISTS events_name ON events (kind, name, at);
    CREATE TABLE IF NOT EXISTS watches (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, targets TEXT NOT NULL, checks TEXT NOT NULL, who TEXT NOT NULL,
      trigger_id TEXT, created_at INTEGER NOT NULL, ship_at INTEGER, check_at INTEGER NOT NULL, extended INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL, checked_at INTEGER, result TEXT, told TEXT, by TEXT, exempt TEXT);
    CREATE INDEX IF NOT EXISTS watches_task ON watches (task_id);
    CREATE TABLE IF NOT EXISTS ships (
      task_id TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, how TEXT NOT NULL, state TEXT NOT NULL,
      PRIMARY KEY (task_id, key));
    CREATE TABLE IF NOT EXISTS sends (
      id TEXT PRIMARY KEY, recipient TEXT NOT NULL, family TEXT NOT NULL, day TEXT NOT NULL, seq INTEGER NOT NULL,
      due_at INTEGER NOT NULL, items TEXT NOT NULL, state TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
      sent_at INTEGER, detail TEXT);
    CREATE INDEX IF NOT EXISTS sends_day ON sends (recipient, family, day);
    CREATE TABLE IF NOT EXISTS alive (hour INTEGER PRIMARY KEY, minutes INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tool_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, sid TEXT NOT NULL, task_id TEXT,
      host TEXT NOT NULL, op TEXT NOT NULL, client TEXT NOT NULL, code TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS tool_errors_at ON tool_errors (at);
    CREATE TABLE IF NOT EXISTS companion_batches (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS client_failures (sid TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (sid, id));
    CREATE TABLE IF NOT EXISTS page_uses (
      hour INTEGER NOT NULL, key TEXT NOT NULL, visits INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (hour, key));
  `)
  // The minutes an hour's machine slept (addSlept), kept beside its recorded ones. A file an older
  // version wrote gets the column, empty; an older version reading this file never names it.
  if (!(d.prepare('PRAGMA table_info(alive)').all() as Array<{ name: string }>).some((c) => c.name === 'slept')) d.exec('ALTER TABLE alive ADD COLUMN slept REAL')
  return d
}

/** Runs `fn` on the store; a broken file is logged and answers `fallback`, never throws to a recorder. */
export function withStore<T>(fallback: T, fn: (d: DB) => T): T {
  try {
    return fn(open())
  } catch (err) {
    log.obs.warn('usage watch: store unavailable', { error: err instanceof Error ? err.message : String(err) })
    closeUsageWatchStore()
    return fallback
  }
}

/** Adds an hour's deltas to what the file holds for that hour. */
export function addHours(rows: ReadonlyArray<{ hour: number; kind: UsageKind; name: string; agg: Agg }>): void {
  if (!rows.length) return
  withStore(undefined, (d) => {
    const get = d.prepare('SELECT agg FROM hours WHERE hour = ? AND kind = ? AND name = ?')
    const put = d.prepare('INSERT OR REPLACE INTO hours (hour, kind, name, agg) VALUES (?, ?, ?, ?)')
    d.transaction(() => {
      for (const r of rows) {
        const was = get.get(r.hour, r.kind, r.name) as { agg: string } | undefined
        const merged = was ? mergeAgg(parseAgg(was.agg), r.agg) : r.agg
        put.run(r.hour, r.kind, r.name, JSON.stringify(merged))
      }
    })()
  })
}

function parseAgg(text: string): Agg {
  try {
    const raw = JSON.parse(text) as Partial<Agg>
    const a = { ...emptyAgg(), ...raw }
    // A row from before the codes were kept by side: give them the side they can only be (agg.ts).
    if (raw.ownCodes === undefined && raw.callerCodes === undefined) backfillSides(a)
    return a
  } catch { return emptyAgg() }
}

/**
 * The cloud companion's rows (usage-watch/companion-uses.ts), added once per batch: the batch's id
 * is kept in the same transaction, so a resend after an answer lost to a restart adds nothing.
 * A name new to its hour once the hour holds `maxNames` names of its kind is added as `other`, as
 * the recorder does (record.ts). `failed` when the file did not take them: the box keeps the batch.
 */
export function addHoursOnce(batch: string, rows: ReadonlyArray<{ hour: number; kind: UsageKind; name: string; agg: Agg }>, maxNames: number, now = Date.now()): 'added' | 'duplicate' | 'failed' {
  return withStore<'added' | 'duplicate' | 'failed'>('failed', (d) => {
    const seen = d.prepare('SELECT 1 FROM companion_batches WHERE id = ?')
    const names = d.prepare('SELECT COUNT(*) AS n FROM hours WHERE hour = ? AND kind = ?')
    const get = d.prepare('SELECT agg FROM hours WHERE hour = ? AND kind = ? AND name = ?')
    const put = d.prepare('INSERT OR REPLACE INTO hours (hour, kind, name, agg) VALUES (?, ?, ?, ?)')
    return d.transaction((): 'added' | 'duplicate' => {
      if (seen.get(batch)) return 'duplicate'
      for (const r of rows) {
        let name = r.name
        let was = get.get(r.hour, r.kind, name) as { agg: string } | undefined
        if (!was && (names.get(r.hour, r.kind) as { n: number }).n >= maxNames) {
          name = 'other'
          was = get.get(r.hour, r.kind, name) as { agg: string } | undefined
        }
        put.run(r.hour, r.kind, name, JSON.stringify(was ? mergeAgg(parseAgg(was.agg), r.agg) : r.agg))
      }
      d.prepare('INSERT INTO companion_batches (id, at) VALUES (?, ?)').run(batch, now)
      return 'added'
    })()
  })
}

/** At most this many names in one `IN (...)` (SQLite's bound parameters per statement). */
const NAMES_PER_READ = 500

export interface HourFilter {
  kind?: UsageKind
  name?: string
  /** Rows before this hour only (epoch ms of the hour). */
  untilHour?: number
  /** Only rows whose name this keeps: the names are read first, and only the kept rows' sums are read and parsed. */
  covers?: (kind: UsageKind, name: string) => boolean
}

/**
 * Every hour row from `sinceHour` on (epoch ms of the hour), optionally one kind, one name, a span and
 * the names a caller covers. Runs on the server's loop: a reader of one target names it (`name` or
 * `covers`), so it reads and parses that target's rows only, never every row of its kind (2026-11-27:
 * the boot's judging of 67 watches read and parsed the 12,000 request rows once per target, and held
 * the Mac's server 2.5 to 3.2 s at every start).
 */
export function readHours(sinceHour: number, filter: HourFilter = {}): Array<{ hour: number; kind: UsageKind; name: string; agg: Agg }> {
  return withStore([], (d) => {
    const where = ['hour >= ?']
    const args: unknown[] = [sinceHour]
    if (filter.untilHour !== undefined) { where.push('hour < ?'); args.push(filter.untilHour) }
    if (filter.kind) { where.push('kind = ?'); args.push(filter.kind) }
    if (filter.name) { where.push('name = ?'); args.push(filter.name) }
    type Raw = { hour: number; kind: UsageKind; name: string; agg: string }
    const parsed = (rows: Raw[]) => rows.map((r) => ({ hour: r.hour, kind: r.kind, name: r.name, agg: parseAgg(r.agg) }))
    const covers = filter.covers
    if (!covers) return parsed(d.prepare(`SELECT hour, kind, name, agg FROM hours WHERE ${where.join(' AND ')}`).all(...args) as Raw[])
    // The names alone come from the table's key; the sums only of the names kept.
    const names = d.prepare(`SELECT DISTINCT kind, name FROM hours WHERE ${where.join(' AND ')}`).all(...args) as Array<{ kind: UsageKind; name: string }>
    const kept = names.filter((n) => covers(n.kind, n.name))
    const out: Array<{ hour: number; kind: UsageKind; name: string; agg: Agg }> = []
    for (let i = 0; i < kept.length; i += NAMES_PER_READ) {
      const part = kept.slice(i, i + NAMES_PER_READ)
      const pairs = part.map(() => '(kind = ? AND name = ?)').join(' OR ')
      const rows = d.prepare(`SELECT hour, kind, name, agg FROM hours WHERE ${where.join(' AND ')} AND (${pairs})`)
        .all(...args, ...part.flatMap((n) => [n.kind, n.name])) as Raw[]
      out.push(...parsed(rows))
    }
    return out
  })
}

/** The names recorded from `sinceHour` on, of one kind: no sums read. */
export function readHourNames(sinceHour: number, kind: UsageKind): string[] {
  return withStore([], (d) => (d.prepare('SELECT DISTINCT name FROM hours WHERE hour >= ? AND kind = ?').all(sinceHour, kind) as Array<{ name: string }>).map((r) => r.name))
}

/** One problem call, for the owner to read: no session or task id, no content. */
export interface UsageEvent { at: number; kind: UsageKind; name: string; problem: string; code?: string; chars?: number; ms?: number }

export function addEvents(events: readonly UsageEvent[]): void {
  if (!events.length) return
  withStore(undefined, (d) => {
    const put = d.prepare('INSERT INTO events (at, kind, name, problem, code, chars, ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
    d.transaction(() => {
      for (const e of events) put.run(e.at, e.kind, e.name, e.problem, e.code ?? null, e.chars ?? null, e.ms ?? null)
    })()
  })
}

export function readEvents(filter: { kind?: UsageKind; name?: string; problems?: readonly string[]; since?: number; limit?: number } = {}): UsageEvent[] {
  return withStore([], (d) => {
    const where = ['at >= ?']
    const args: unknown[] = [filter.since ?? 0]
    if (filter.kind) { where.push('kind = ?'); args.push(filter.kind) }
    if (filter.name) { where.push('name = ?'); args.push(filter.name) }
    if (filter.problems) { where.push(`problem IN (${filter.problems.map(() => '?').join(', ')})`); args.push(...filter.problems) }
    const rows = d.prepare(`SELECT at, kind, name, problem, code, chars, ms FROM events WHERE ${where.join(' AND ')} ORDER BY at DESC LIMIT ?`)
      .all(...args, Math.min(filter.limit ?? 50, 500)) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      at: Number(r.at), kind: r.kind as UsageKind, name: String(r.name), problem: String(r.problem),
      ...(r.code ? { code: String(r.code) } : {}), ...(r.chars != null ? { chars: Number(r.chars) } : {}),
      ...(r.ms != null ? { ms: Number(r.ms) } : {}),
    }))
  })
}

/** A session's failed Walnut tool call, as its agent read it (session-hook.ts). */
export interface ToolErrorRow { at: number; sid: string; taskId?: string; host: string; op: string; client: string; code: string }

export const MAX_TOOL_ERRORS = 50_000

export function addToolErrors(rows: readonly ToolErrorRow[]): void {
  if (!rows.length) return
  withStore(undefined, (d) => {
    const put = d.prepare('INSERT INTO tool_errors (at, sid, task_id, host, op, client, code) VALUES (?, ?, ?, ?, ?, ?, ?)')
    d.transaction(() => {
      for (const r of rows) put.run(r.at, r.sid, r.taskId ?? null, r.host, r.op, r.client, r.code)
    })()
  })
}

/**
 * The ids of failures a session's client reported (lib/no-answer-report.ts), kept as long as a
 * client may send one again, so a resend after a restart is counted once (2026-11-25 review). Its
 * own table: an older Walnut opening the file never reads it.
 */
export function clientFailureKnown(sid: string, id: string): boolean {
  return withStore(false, (d) => !!d.prepare('SELECT 1 FROM client_failures WHERE sid = ? AND id = ?').get(sid, id))
}

export function addClientFailures(rows: ReadonlyArray<{ sid: string; id: string; at: number }>): void {
  if (!rows.length) return
  withStore(undefined, (d) => {
    const put = d.prepare('INSERT OR IGNORE INTO client_failures (sid, id, at) VALUES (?, ?, ?)')
    d.transaction(() => { for (const r of rows) put.run(r.sid, r.id, r.at) })()
  })
}

/** The failed calls since `since`, newest first, at most `limit`, of one session (an id or its start) or one op when named. */
export function readToolErrors(filter: { since: number; session?: string; op?: string; limit?: number }): ToolErrorRow[] {
  return withStore([], (d) => {
    const where = ['at >= ?']
    const args: unknown[] = [filter.since]
    if (filter.session) { where.push('(sid = ? OR sid LIKE ? OR task_id = ? OR task_id LIKE ?)'); args.push(filter.session, `${filter.session}%`, filter.session, `${filter.session}%`) }
    if (filter.op) { where.push('op = ?'); args.push(filter.op) }
    const rows = d.prepare(`SELECT at, sid, task_id, host, op, client, code FROM tool_errors WHERE ${where.join(' AND ')} ORDER BY at DESC LIMIT ?`)
      .all(...args, Math.min(filter.limit ?? MAX_TOOL_ERRORS, MAX_TOOL_ERRORS)) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      at: Number(r.at), sid: String(r.sid), ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      host: String(r.host), op: String(r.op), client: String(r.client), code: String(r.code),
    }))
  })
}

/** When the oldest kept failed call was recorded (ms), or null with none: a report says where its data starts. */
export function oldestToolError(): number | null {
  return withStore(null, (d) => {
    const r = d.prepare('SELECT MIN(at) AS at FROM tool_errors').get() as { at?: number | null } | undefined
    return r?.at == null ? null : Number(r.at)
  })
}

/** One minute of this server recording, for telling a gap (the server was down) from no use. */
export function markAlive(now = Date.now()): void {
  withStore(undefined, (d) => {
    d.prepare('INSERT INTO alive (hour, minutes) VALUES (?, 1) ON CONFLICT(hour) DO UPDATE SET minutes = minutes + 1').run(Math.floor(now / 3_600_000) * 3_600_000)
  })
}

/** Minutes recorded per hour from `sinceHour` on (an hour with only its sleep kept recorded none). */
export function readAlive(sinceHour: number): Map<number, number> {
  return withStore(new Map(), (d) => new Map((d.prepare('SELECT hour, minutes FROM alive WHERE hour >= ? AND minutes > 0').all(sinceHour) as Array<{ hour: number; minutes: number }>).map((r) => [r.hour, r.minutes])))
}

/**
 * Keeps the machine's sleep by the hour it fell in, for as long as the hours are kept: the sleep ledger
 * holds a week, a watch reads up to four (2026-11-25 review: a 14-day watch over nightly sleep read
 * Unknown again once the first week's sleep left the ledger).
 */
export function addSlept(spans: ReadonlyArray<{ start: number; end: number }>): void {
  const per = new Map<number, number>()
  for (const s of spans) {
    for (let h = Math.floor(s.start / 3_600_000) * 3_600_000; h < s.end; h += 3_600_000) {
      const ms = Math.min(s.end, h + 3_600_000) - Math.max(s.start, h)
      if (ms > 0) per.set(h, (per.get(h) ?? 0) + ms / 60_000)
    }
  }
  if (!per.size) return
  withStore(undefined, (d) => {
    const up = d.prepare('INSERT INTO alive (hour, minutes, slept) VALUES (?, 0, ?) ON CONFLICT(hour) DO UPDATE SET slept = MIN(60, COALESCE(slept, 0) + excluded.slept)')
    for (const [h, m] of per) up.run(h, Math.min(60, m))
  })
}

/** Minutes slept per hour from `sinceHour` on, for the hours that kept them (addSlept). */
export function readSlept(sinceHour: number): Map<number, number> {
  return withStore(new Map(), (d) => new Map((d.prepare('SELECT hour, slept FROM alive WHERE hour >= ? AND slept IS NOT NULL').all(sinceHour) as Array<{ hour: number; slept: number }>).map((r) => [r.hour, r.slept])))
}

/**
 * A page's visits and its own errors, by the hour (page-uses.ts). Their own table: an older version
 * reads only the hours, so it never takes a visit for a page error.
 */
export function addPageUses(rows: ReadonlyArray<{ hour: number; key: string; visits: number; errors: number }>): void {
  if (!rows.length) return
  withStore(undefined, (d) => {
    const up = d.prepare('INSERT INTO page_uses (hour, key, visits, errors) VALUES (?, ?, ?, ?) ON CONFLICT(hour, key) DO UPDATE SET visits = visits + excluded.visits, errors = errors + excluded.errors')
    d.transaction(() => { for (const r of rows) up.run(r.hour, r.key, r.visits, r.errors) })()
  })
}

/** The page rows from `sinceHour` on, of one key or all. */
export function readPageUses(sinceHour: number, key?: string): Array<{ hour: number; key: string; visits: number; errors: number }> {
  return withStore([], (d) => (key
    ? d.prepare('SELECT hour, key, visits, errors FROM page_uses WHERE hour >= ? AND key = ?').all(sinceHour, key)
    : d.prepare('SELECT hour, key, visits, errors FROM page_uses WHERE hour >= ?').all(sinceHour)) as Array<{ hour: number; key: string; visits: number; errors: number }>)
}

/** The places a page row was kept of from `sinceHour` on. */
export function readPageUseKeys(sinceHour: number): string[] {
  return withStore([], (d) => (d.prepare('SELECT DISTINCT key FROM page_uses WHERE hour >= ?').all(sinceHour) as Array<{ key: string }>).map((r) => r.key))
}

/** The first hour any page row was kept, or null: before it, a page's visits are known only by the day. */
export function firstPageUseHour(): number | null {
  return withStore(null, (d) => {
    const r = d.prepare('SELECT MIN(hour) AS h FROM page_uses').get() as { h: number | null } | undefined
    return r?.h ?? null
  })
}

/** Drops what is older than the retention, and events past the cap. */
export function pruneStore(now = Date.now()): void {
  withStore(undefined, (d) => {
    d.prepare('DELETE FROM hours WHERE hour < ?').run(now - RETAIN_HOURS * 3_600_000)
    d.prepare('DELETE FROM events WHERE at < ?').run(now - RETAIN_EVENT_DAYS * 86_400_000)
    d.prepare('DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY at DESC LIMIT ?)').run(MAX_EVENTS)
    d.prepare('DELETE FROM sends WHERE due_at < ?').run(now - 7 * 86_400_000)
    d.prepare('DELETE FROM alive WHERE hour < ?').run(now - RETAIN_HOURS * 3_600_000)
    d.prepare('DELETE FROM page_uses WHERE hour < ?').run(now - RETAIN_HOURS * 3_600_000)
    // A batch older than the rows a companion still sends (companion-uses.ts KEEP_HOURS) is never resent.
    d.prepare('DELETE FROM companion_batches WHERE at < ?').run(now - 8 * 86_400_000)
    // A client tells a failure at most a day after it (NO_ANSWER_MAX_AGE_MS): two days of ids cover any resend.
    d.prepare('DELETE FROM client_failures WHERE at < ?').run(now - 2 * 86_400_000)
    d.prepare('DELETE FROM tool_errors WHERE at < ?').run(now - RETAIN_EVENT_DAYS * 86_400_000)
    d.prepare('DELETE FROM tool_errors WHERE id NOT IN (SELECT id FROM tool_errors ORDER BY at DESC LIMIT ?)').run(MAX_TOOL_ERRORS)
  })
}

/** The raw database for the watch, ship and send tables (watches.ts, ships.ts, owner-tell.ts). */
export function usageDb<T>(fallback: T, fn: (d: DB) => T): T {
  return withStore(fallback, fn)
}
