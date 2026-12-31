/**
 * Where a response's row goes once its day is old: out of usage.sqlite (542 bytes a row with its indexes, 94% of the
 * file, 2026-12-30) into usage-archive.sqlite, which holds the same values in about a sixth of the room. Nothing is
 * dropped: every column of every row reads back as it was (`decode`), and every reader that covers old days reads both.
 *
 * How it is smaller: what the responses of one session share (its host, model, title, task and so on) is one row of
 * `archive_context`; a day is a number, a time is milliseconds, and an id made from the row's own values is not stored.
 *
 * Which row counts, from either file, at any moment (a crash included):
 *  - `usage_archived_days` in usage.sqlite names each archived day. Its row is written only after the archive's rows of
 *    that day were read back equal, in one commit: that commit is the move.
 *  - An archive row counts when its number is at most the highest `last_n` there. Rows past it are a copy cut short.
 *  - A usage.sqlite row of an archived day with a rowid up to `upto` is the moved original, waiting to be removed, and
 *    does not count. One past it came later (an old transcript read for the first time) and does; it stays there.
 *  - The archive keeps the same list (`archive_day`), so it stands on its own: beside a usage.sqlite that lost its rows or
 *    was put back from an older copy, its days are taken in again (response-archive-round.ts), never written over.
 *
 * Read it by hand: `sqlite3 usage-archive.sqlite "SELECT * FROM responses LIMIT 5"` (a view with the old column names).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import Database, { type Database as DatabaseType } from '../../lib/sqlite.js';
import { log } from '../../logging/index.js';
import { timeHex } from '../../lib/time-ordered-id.js';

/** A row of `response_usage`, every column. */
export interface ResponseRow {
  id: string; host: string; response_id: string; timestamp: string; date: string; source: string; model: string; session_id: string;
  task_id: string | null; project: string | null; title: string | null; agent_id: string | null;
  input_tokens: number | null; output_tokens: number | null; cache_read_tokens: number | null; cache_write_5m: number | null; cache_write_1h: number | null;
  estimate_usd: number | null; verification: string; pricing_version: string; cache_creation_tokens: number | null;
}

/** What the per-day sums read of a response. */
export type SummedResponse = Pick<ResponseRow, 'date' | 'host' | 'source' | 'session_id' | 'task_id' | 'model' | 'agent_id'
  | 'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_write_5m' | 'cache_write_1h' | 'cache_creation_tokens'>;

const CONTEXT = ['host', 'source', 'model', 'session_id', 'task_id', 'project', 'title', 'agent_id', 'verification', 'pricing_version'] as const;
const NUMBERS = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_5m', 'cache_write_1h', 'cache_creation_tokens', 'estimate_usd'] as const;
export const RESPONSE_COLUMNS = ['id', 'response_id', 'timestamp', 'date', ...CONTEXT, ...NUMBERS] as const;

/** A response's identity: the machine that read it, its model and the provider's id for it. Rows stored before 2026-12-22 have it whole as their id. */
export function responseDigest(host: string, model: string, responseId: string): string {
  return crypto.createHash('sha256').update(`${host}\0${model}\0${responseId}`).digest('hex');
}

/** How a new row's id begins: `t`, twelve hex digits of time and a dash. */
export const ID_TIME = 't000000000000-';
/** How much of the digest follows: 96 bits, so no two of a billion responses share one. */
export const ID_DIGEST = 24;

/**
 * A new row's id: `t`, the response's time, then its digest. The time first, so an import's rows share
 * the id index's last pages: keyed by the digest alone (random), each of 45,000 responses a day took an
 * index page of its own, 67% of what the checkpoints of this file copied (2026-12-22, the page numbers
 * in its live WAL). A response read again has the same time, so the same id; one whose time moved is
 * found by findMoved. Every older id stays as it is: a digest is hex, and never begins with `t`.
 */
export function responseRowId(timestamp: string, digest: string): string {
  const ms = Date.parse(timestamp);
  return `t${timeHex(Number.isFinite(ms) ? ms : 0)}-${digest.slice(0, ID_DIGEST)}`;
}

/** The archive's form of an id: null = the digest, 0 = made from the time, else the id itself (its time moved after it was stored). */
function packId(row: ResponseRow): null | 0 | string {
  const digest = responseDigest(row.host, row.model, row.response_id);
  return row.id === digest ? null : row.id === responseRowId(row.timestamp, digest) ? 0 : row.id;
}
function packTime(timestamp: string): number | string {
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) && new Date(ms).toISOString() === timestamp ? ms : timestamp;
}
/** `2026-09-30` as 20260930; null for anything else (such a day is never archived). */
export function packDay(date: string): number | null {
  return /^\d{4}-\d\d-\d\d$/.test(date) ? Number(date.replaceAll('-', '')) : null;
}
const unpackDay = (day: number): string => String(day).padStart(8, '0').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');

type Packed = Omit<ResponseRow, 'id' | 'timestamp' | 'date'> & { n: number; id: null | 0 | string; at: number | string; day: number };

/** The row as usage.sqlite held it. */
function decode(p: Packed): ResponseRow {
  const { n: _n, at, day, ...rest } = p;
  const timestamp = typeof at === 'number' ? new Date(at).toISOString() : at;
  const digest = responseDigest(p.host, p.model, p.response_id);
  return { ...rest, id: p.id === null ? digest : p.id === 0 ? responseRowId(timestamp, digest) : p.id, timestamp, date: unpackDay(day) };
}

/** How many of a provider id's last characters its index holds: enough to find it, and the whole id is compared after. */
const TAIL = 8;
const TIME_SQL = `CASE typeof(a.at) WHEN 'integer' THEN strftime('%Y-%m-%dT%H:%M:%S', a.at / 1000, 'unixepoch') || printf('.%03dZ', a.at % 1000) ELSE a.at END`;
/** Every column of `response_usage` from the archive. The id is the provider's: the stored one takes a hash to make (`decode`). */
const viewSelect = (schema: string): string => `SELECT a.n rowid, a.response_id id, a.response_id, ${TIME_SQL} timestamp,
  printf('%04d-%02d-%02d', a.day / 10000, a.day / 100 % 100, a.day % 100) date, ${CONTEXT.map(c => `c.${c}`).join(', ')}, ${NUMBERS.map(c => `a.${c}`).join(', ')}
  FROM ${schema}archived_response a JOIN ${schema}archive_context c ON c.n = a.context`;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS archive_context (n INTEGER PRIMARY KEY, host TEXT NOT NULL, source TEXT NOT NULL, model TEXT NOT NULL, session_id TEXT NOT NULL,
    task_id TEXT, project TEXT, title TEXT, agent_id TEXT, verification TEXT NOT NULL, pricing_version TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS archived_response (n INTEGER PRIMARY KEY, context INTEGER NOT NULL, day INTEGER NOT NULL, at NOT NULL, response_id TEXT NOT NULL, id,
    input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_5m INTEGER, cache_write_1h INTEGER, cache_creation_tokens INTEGER, estimate_usd REAL);
  CREATE TABLE IF NOT EXISTS archive_day (date TEXT PRIMARY KEY, rows INTEGER NOT NULL, first_n INTEGER NOT NULL, last_n INTEGER NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_archive_context_session ON archive_context(session_id);
  CREATE INDEX IF NOT EXISTS idx_archived_response_context ON archived_response(context, day);
  CREATE INDEX IF NOT EXISTS idx_archived_response_tail ON archived_response(substr(response_id, -${TAIL}));
  CREATE VIEW IF NOT EXISTS responses AS ${viewSelect('')};`;

/** One archived day: how many rows, where they lie in the archive, and up to which rowid the originals in usage.sqlite are moved ones (0: removed). */
export interface ArchivedDay { date: string; rows: number; first_n: number; last_n: number; upto: number; at: number }

export class ResponseArchive {
  private handle: DatabaseType | null = null;
  private warned = false;

  /** `file` absent: a store that never archives (a test's). */
  constructor(private readonly main: DatabaseType, readonly file?: string) {
    main.exec(`CREATE TABLE IF NOT EXISTS usage_archived_days (date TEXT PRIMARY KEY, rows INTEGER NOT NULL,
      first_n INTEGER NOT NULL, last_n INTEGER NOT NULL, upto INTEGER NOT NULL, at INTEGER NOT NULL)`);
  }

  days(): Map<string, ArchivedDay> {
    return new Map((this.main.prepare('SELECT * FROM usage_archived_days ORDER BY date').all() as ArchivedDay[]).map(d => [d.date, d]));
  }
  any(): boolean { return !!this.main.prepare('SELECT 1 FROM usage_archived_days LIMIT 1').get(); }
  private lastN(): number { return (this.main.prepare('SELECT MAX(last_n) n FROM usage_archived_days').get() as { n: number | null }).n ?? 0; }

  /** The archive, open. Null when a day is archived and the file cannot be read: what needs those rows then keeps what it has. */
  open(create = false): DatabaseType | null {
    if (this.handle) return this.handle;
    if (!this.file || (!create && !fs.existsSync(this.file))) return this.unreadable('the file is missing');
    try {
      const db = new Database(this.file);
      db.pragma('journal_mode = WAL');
      // The originals go once these rows are written: a commit here is on the disk before that.
      db.pragma('synchronous = FULL');
      db.exec(SCHEMA);
      fs.chmodSync(this.file, 0o600);
      return this.handle = db;
    } catch (err) { return this.unreadable(String(err)); }
  }
  private unreadable(why: string): null {
    if (!this.warned && this.any()) { this.warned = true; log.usage.error('the archive of old usage cannot be read; sums of its days stay as they are', { file: this.file, why }); }
    return null;
  }

  /** True when this response is archived. An archived one is final: read again (an old transcript in a full read), it is not stored again. */
  has(r: { host: string; model: string; responseId: string; sessionId: string; date: string }, lastN = this.lastN()): boolean {
    const db = this.open();
    if (!db) return false;
    // The same rule the live table has: one machine's response wherever it lies, or the same session and day under another name of the machine.
    return !!db.prepare(`SELECT 1 FROM archived_response a JOIN archive_context c ON c.n = a.context WHERE substr(a.response_id, -${TAIL}) = substr(?, -${TAIL})
      AND a.response_id = ? AND a.n <= ? AND c.model = ? AND (c.host = ? OR (c.session_id = ? AND a.day = ?)) LIMIT 1`)
      .get(r.responseId, r.responseId, lastN, r.model, r.host, r.sessionId, packDay(r.date));
  }

  hasSession(sessionId: string): boolean {
    return this.any() && !!this.open()?.prepare('SELECT 1 FROM archive_context c JOIN archived_response a ON a.context = c.n WHERE c.session_id = ? AND a.n <= ? LIMIT 1').get(sessionId, this.lastN());
  }

  /** The archived rows of one session's day; null when the archive cannot be read. */
  ofPair(sessionId: string, date: string): SummedResponse[] | null {
    const db = this.open();
    return db && db.prepare(`SELECT ? date, ${CONTEXT.map(c => `c.${c}`).join(', ')}, ${NUMBERS.map(c => `a.${c}`).join(', ')}
      FROM archive_context c JOIN archived_response a ON a.context = c.n AND a.day = ? WHERE c.session_id = ? AND a.n <= ?`)
      .all(date, packDay(date), sessionId, this.lastN()) as SummedResponse[];
  }

  /** Archived rows after number `after`, a page at a time (every row of the archived days, in the order they were moved). */
  page(after: number, limit: number, upTo = this.lastN(), db = this.open()): { rows: ResponseRow[]; last: number } | null {
    if (!db) return null;
    const packed = db.prepare(`SELECT a.n, a.response_id, a.id, a.at, a.day, ${CONTEXT.map(c => `c.${c}`).join(', ')}, ${NUMBERS.map(c => `a.${c}`).join(', ')}
      FROM archived_response a JOIN archive_context c ON c.n = a.context WHERE a.n > ? AND a.n <= ? ORDER BY a.n LIMIT ?`).all(after, upTo, limit) as Packed[];
    return { rows: packed.map(decode), last: packed.at(-1)?.n ?? after };
  }

  /** Statements that give a connection to usage.sqlite the view `all_responses`: each response once, from whichever file holds it. '' without an archive. */
  viewSql(): string {
    if (!this.any() || !this.open()) return '';
    return `ATTACH '${this.file!.replaceAll("'", "''")}' AS archive;
      CREATE TEMP VIEW all_responses AS
      SELECT rowid, ${RESPONSE_COLUMNS.join(', ')} FROM main.response_usage r
      WHERE r.date > (SELECT COALESCE(MAX(date), '') FROM main.usage_archived_days WHERE upto > 0)
        OR NOT EXISTS (SELECT 1 FROM main.usage_archived_days d WHERE d.date = r.date AND r.rowid <= d.upto)
      UNION ALL SELECT * FROM (${viewSelect('archive.')} WHERE a.n <= (SELECT MAX(last_n) FROM main.usage_archived_days));`;
  }

  /** Adds rows after the counted ones, in one commit. The number of the last one. */
  append(rows: readonly ResponseRow[], contexts: Map<string, number>): number {
    const db = this.open(true);
    if (!db) throw new Error('the usage archive cannot be opened');
    const find = db.prepare(`SELECT n FROM archive_context WHERE session_id = @session_id AND ${CONTEXT.filter(c => c !== 'session_id').map(c => `${c} IS @${c}`).join(' AND ')} LIMIT 1`);
    const add = db.prepare(`INSERT INTO archive_context (${CONTEXT.join(', ')}) VALUES (${CONTEXT.map(c => `@${c}`).join(', ')})`);
    const put = db.prepare(`INSERT INTO archived_response (context, day, at, response_id, id, ${NUMBERS.join(', ')}) VALUES (@context, @day, @at, @response_id, @id, ${NUMBERS.map(c => `@${c}`).join(', ')})`);
    let last = 0;
    db.transaction(() => {
      for (const row of rows) {
        const shared = Object.fromEntries(CONTEXT.map(c => [c, row[c]]));
        const key = JSON.stringify(Object.values(shared));
        let context = contexts.get(key);
        if (context === undefined) {
          context = (find.get(shared) as { n: number } | undefined)?.n ?? Number(add.run(shared).lastInsertRowid);
          contexts.set(key, context);
        }
        last = Number(put.run({ context, day: packDay(row.date), at: packTime(row.timestamp), response_id: row.response_id, id: packId(row),
          ...Object.fromEntries(NUMBERS.map(c => [c, row[c]])) }).lastInsertRowid);
      }
    })();
    return last;
  }

  /** Days the archive lists and usage.sqlite does not (it was wiped, or put back from an older copy). */
  unknownDays(): Omit<ArchivedDay, 'upto'>[] {
    if (!this.file || !fs.existsSync(this.file)) return [];
    const known = this.days();
    return ((this.open()?.prepare('SELECT * FROM archive_day ORDER BY date').all() ?? []) as Omit<ArchivedDay, 'upto'>[]).filter(d => !known.has(d.date));
  }
  /** Puts the days usage.sqlite counts on the archive's own list (again after a crash between the two). */
  listDays(): void {
    const db = this.any() ? this.open() : null;
    const put = db?.prepare('INSERT OR IGNORE INTO archive_day (date, rows, first_n, last_n, at) VALUES (?,?,?,?,?)');
    for (const d of put ? this.days().values() : []) put!.run(d.date, d.rows, d.first_n, d.last_n, d.at);
  }

  /** Removes what a copy cut short left past the counted rows: at most `limit`, and how many went. */
  dropUncounted(limit: number): number {
    return this.open()?.prepare('DELETE FROM archived_response WHERE n IN (SELECT n FROM archived_response WHERE n > ? LIMIT ?)').run(this.lastN(), limit).changes ?? 0;
  }

  close(): void { this.handle?.close(); this.handle = null; }
}
