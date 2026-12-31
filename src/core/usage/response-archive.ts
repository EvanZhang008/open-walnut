/**
 * Where a response's row goes once its day is old: out of usage.sqlite (542 bytes a row with its indexes, 94% of the
 * file, 2026-12-30) into usage-archive.sqlite, which holds the same values in about a fifth of the room. Nothing is
 * dropped: every column of every row reads back as it was (`decode`), and every reader that covers old days reads both.
 *
 * How it is smaller: what the responses of one session share (its host, model, title, task and so on) is one row of
 * `archive_context`; a day is a number, a time is milliseconds, and an id made from the row's own values is not stored.
 *
 * Which file a response counts from is one number in usage.sqlite, `last_n`: the archive's rows up to it count, and so
 * does every row of usage.sqlite. The commit that raises it is the commit that deletes the originals (`take`), so at
 * any moment, a crash included, each response counts once. Archive rows past it are copies waiting for their move
 * (response-archive-round.ts), or what a copy cut short left; they count nowhere.
 *
 * The archive is used only while it is whole: it opens and holds every row up to `last_n` (`whole`). When it is not,
 * the sums of its days stay as they are, and what needed its rows is done once it is whole again.
 *
 * Read it by hand: `sqlite3 usage-archive.sqlite "SELECT * FROM responses LIMIT 5"` (a view with the old column names).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import Database, { type Database as DatabaseType } from '../../lib/sqlite.js';
import { readOffThread } from '../../lib/sqlite-read-worker.js';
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
export const unpackDay = (day: number): string => String(day).padStart(8, '0').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');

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
  CREATE TABLE IF NOT EXISTS archive_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_archive_context_session ON archive_context(session_id);
  CREATE INDEX IF NOT EXISTS idx_archived_response_context ON archived_response(context, day);
  CREATE INDEX IF NOT EXISTS idx_archived_response_tail ON archived_response(substr(response_id, -${TAIL}));
  CREATE VIEW IF NOT EXISTS responses AS ${viewSelect('')};`;

/** The totals of one day, as its responses give them and as the per-day sums hold them. */
export interface DayTotals { date: string; calls: number; input: number; output: number; read: number; write: number }

export class ResponseArchive {
  private handle: DatabaseType | null = null;
  /** Whether the archive holds what counts from it; undefined until looked at (`whole`). */
  private state: boolean | undefined;
  private looking: Promise<boolean> | undefined;

  /** `file` absent: a store that never archives (a test's). */
  constructor(private readonly main: DatabaseType, readonly file?: string) {
    // `checked` is the last rowid looked at for rows that count from the archive too (`doubled`). SQLite gives a rowid again
    // once the rows at the end are deleted, so any delete there, an older build's included, takes `checked` back with it.
    main.exec(`CREATE TABLE IF NOT EXISTS usage_archive_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS usage_archive_checked AFTER DELETE ON response_usage BEGIN
        UPDATE usage_archive_state SET value = (SELECT COALESCE(MAX(rowid), 0) FROM response_usage)
        WHERE key = 'checked' AND CAST(value AS INTEGER) > (SELECT COALESCE(MAX(rowid), 0) FROM response_usage);
      END`);
  }

  get(key: string): string | undefined { return (this.main.prepare('SELECT value FROM usage_archive_state WHERE key = ?').get(key) as { value: string } | undefined)?.value; }
  set(key: string, value: string | number): void { this.main.prepare('INSERT OR REPLACE INTO usage_archive_state VALUES (?, ?)').run(key, String(value)); }
  /** The archive's rows count up to this number (0: nothing is archived). */
  lastN(): number { return Number(this.get('last_n') ?? 0); }
  /** The latest day an archived row is on. */
  through(): string { return this.get('through') ?? ''; }

  /** Looks again (each usage pass does): true when every row that counts from the archive is there to read. */
  async whole(again = false): Promise<boolean> {
    if (this.lastN() === 0) return true;
    // While it looks again, what it last knew stands: a page read going on beside a pass keeps its view.
    if (!again && this.state !== undefined) return this.state;
    return this.looking ??= this.look().finally(() => { this.looking = undefined; });
  }
  private async look(): Promise<boolean> {
    const last = this.lastN(), batch = this.get('batch');
    try {
      this.letGoOfReplaced();
      const db = this.open();
      if (!db) throw new Error('the file is missing');
      const [rows, contexts] = await readOffThread(db, [{ sql: 'SELECT COUNT(*) n FROM archived_response WHERE n <= ?', args: [last] }, { sql: 'SELECT COUNT(*) n FROM archived_response a WHERE NOT EXISTS (SELECT 1 FROM archive_context c WHERE c.n = a.context)' }]);
      const held = rows![0]!.n as number;
      if (held !== last) throw new Error(`${held} of its ${last} rows are there`);
      if (contexts![0]!.n !== 0) throw new Error(`${String(contexts![0]!.n)} rows have lost what their session shares`);
      if (batch && this.own(`batch:${batch}`) < last) throw new Error('it is from before its last rows were copied');
      return this.state = true;
    } catch (err) { return this.broken(err); }
  }
  /** Something of the archive could not be read: nothing uses it until the next look. */
  private broken(err: unknown): false {
    if (this.state !== false) log.usage.error('the archive of old usage cannot be read whole; the sums of its days stay as they are', { file: this.file, why: err instanceof Error ? err.message : String(err) });
    this.state = false;
    this.close();
    return false;
  }
  /** Runs a read of the archive; null when it is not whole, or stops being so in this read. */
  private reading<T>(read: (db: DatabaseType) => T): T | null {
    if (this.state === false) return null;
    try {
      const db = this.open();
      if (!db) throw new Error('the file is missing');
      return read(db);
    } catch (err) { this.broken(err); return null; }
  }

  /** The archive's own connection; made when absent only with `create`. Throws when it cannot be opened. */
  open(create = false): DatabaseType | null {
    if (this.handle) return this.handle;
    if (!this.file || (!create && !fs.existsSync(this.file))) return null;
    const db = new Database(this.file);
    try {
      db.pragma('journal_mode = WAL');
      // No commit here waits for the disk on the loop: `onDisk` does, off it, before the first original goes.
      db.pragma('synchronous = NORMAL');
      db.exec(SCHEMA);
      fs.chmodSync(this.file, 0o600);
    } catch (err) { db.close(); throw err; }
    this.handleId = this.fileId();
    return this.handle = db;
  }
  /** Which file lies at the archive's path now ('' for none). */
  private fileId(): string { const at = this.file ? fs.statSync(this.file, { throwIfNoEntry: false }) : undefined; return at ? `${at.dev}:${at.ino}` : ''; }
  private handleId = '';
  /** Another file was put at the archive's path: the connection is to the one that went. */
  private letGoOfReplaced(): void { if (this.handle && this.fileId() !== this.handleId) this.close(); }
  /**
   * Notes that the copies up to `upTo` are being moved, in usage.sqlite first: a move cut short is told by it from a
   * usage.sqlite that was wiped, and goes on (checkArchive). Both files are on the disk once this ends.
   */
  async moving(upTo: number): Promise<void> {
    this.set('moving', upTo);
    await onDisk(this.main.name);
    this.note(upTo);
    await onDisk(this.file!);
  }
  /** The copies a move that was cut short has yet to move. */
  cutShort(): { last: number; at: number } | null {
    return this.behind() && Number(this.get('moving') ?? 0) === this.own('last_n') ? { last: this.own('last_n'), at: this.own('copied_at') } : null;
  }

  /** True when this response counts from the archive. An archived one is final: read again (an old transcript in a full read), it is not stored again. */
  has(r: { host: string; model: string; responseId: string; sessionId: string; date: string }, lastN = this.lastN()): boolean {
    return this.reading((db) => !!db.prepare(`SELECT 1 FROM archived_response a JOIN archive_context c ON c.n = a.context WHERE ${sameResponse('?', '?', '?', '?', '?')} LIMIT 1`)
      .get(r.responseId, r.responseId, lastN, r.model, r.host, r.sessionId, packDay(r.date))) ?? false;
  }

  hasSession(sessionId: string): boolean {
    const last = this.lastN();
    return last > 0 && !!this.reading((db) => db.prepare('SELECT 1 FROM archive_context c JOIN archived_response a ON a.context = c.n WHERE c.session_id = ? AND a.n <= ? LIMIT 1').get(sessionId, last));
  }

  /** The archived rows of one session's day; null when the archive cannot be read. */
  ofPair(sessionId: string, date: string): SummedResponse[] | null {
    if (date > this.through()) return [];
    return this.reading((db) => db.prepare(`SELECT ? date, ${CONTEXT.map(c => `c.${c}`).join(', ')}, ${NUMBERS.map(c => `a.${c}`).join(', ')}
      FROM archive_context c JOIN archived_response a ON a.context = c.n AND a.day = ? WHERE c.session_id = ? AND a.n <= ? ORDER BY a.n`)
      .all(date, packDay(date), sessionId, this.lastN()) as SummedResponse[]);
  }

  /** Rows after number `after` up to `upTo`, a page at a time, in order; null when the archive cannot be read. */
  page(after: number, limit: number, upTo = this.lastN(), on?: DatabaseType): { rows: ResponseRow[]; last: number } | null {
    return this.reading((own) => {
      const packed = (on ?? own).prepare(`SELECT a.n, a.response_id, a.id, a.at, a.day, ${CONTEXT.map(c => `c.${c}`).join(', ')}, ${NUMBERS.map(c => `a.${c}`).join(', ')}
        FROM archived_response a JOIN archive_context c ON c.n = a.context WHERE a.n > ? AND a.n <= ? ORDER BY a.n LIMIT ?`).all(after, upTo, limit) as Packed[];
      return { rows: packed.map(decode), last: packed.at(-1)?.n ?? after };
    });
  }

  /** What a connection to usage.sqlite runs to read the archive beside it. '' when nothing counts from it, or it is not whole. */
  private attachSql(): string {
    const id = this.lastN() > 0 && this.state === true && this.fileId();
    // The file's id is in the text, so a connection kept for this text is not used on another file at the same path.
    return id ? `ATTACH '${this.file!.replaceAll("'", "''")}' AS archive /* ${id} */` : '';
  }
  /** Statements that give a connection to usage.sqlite the view `all_responses`: each response once, from whichever file holds it. */
  viewSql(): string[] {
    const attach = this.attachSql();
    return attach ? [attach, `CREATE TEMP VIEW all_responses AS SELECT rowid, ${RESPONSE_COLUMNS.join(', ')} FROM main.response_usage
      UNION ALL SELECT * FROM (${viewSelect('archive.')} WHERE a.n <= (SELECT CAST(value AS INTEGER) FROM main.usage_archive_state WHERE key = 'last_n'))`] : [];
  }

  /** Rowids past `after` of rows of usage.sqlite that count from the archive already (an older build read an old transcript again, or this file was put back). */
  async doubled(after: number): Promise<number[]> {
    const attach = this.attachSql();
    if (!attach) return [];
    const [rows] = await readOffThread(this.main, [{ sql: `SELECT r.rowid n FROM main.response_usage r WHERE r.rowid > ? AND EXISTS (SELECT 1 FROM archive.archived_response a
      JOIN archive.archive_context c ON c.n = a.context WHERE ${sameResponse('r.response_id', String(this.lastN()), 'r.model', 'r.host', 'r.session_id', "CAST(replace(r.date, '-', '') AS INTEGER)")})`, args: [after] }], { prelude: [attach], deadlineMs: 10 * 60_000 });
    return rows!.map(r => r.n as number);
  }

  /** Each day's totals up to `to`, by its responses in both files and by the page's sums, read at one moment off the loop. */
  async totals(from: string, to: string): Promise<{ rows: DayTotals[]; sums: DayTotals[] }> {
    const view = this.viewSql(), args = [from, to];
    const [rows, sums] = await readOffThread(this.main, [
      { sql: `SELECT date, COUNT(*) calls, SUM(COALESCE(input_tokens, 0)) input, SUM(COALESCE(output_tokens, 0)) output, SUM(COALESCE(cache_read_tokens, 0)) read,
        SUM(MAX(COALESCE(cache_creation_tokens, 0), COALESCE(cache_write_5m, 0) + COALESCE(cache_write_1h, 0))) write
        FROM ${view.length ? 'all_responses' : 'response_usage'} WHERE date >= ? AND date <= ? GROUP BY date ORDER BY date`, args },
      { sql: `SELECT date, SUM(calls) calls, SUM(input) input, SUM(output) output, SUM(cache_read) read, SUM(cache_w5m + cache_w1h) write
        FROM usage_rollup WHERE engine = 'claude' AND date >= ? AND date <= ? GROUP BY date ORDER BY date`, args }], { prelude: view });
    return { rows: rows as unknown as DayTotals[], sums: sums as unknown as DayTotals[] };
  }

  /** Adds copies after every row there, in one commit. */
  append(rows: readonly ResponseRow[], contexts: Map<string, number>): void {
    const db = this.open(true)!;
    const find = db.prepare(`SELECT n FROM archive_context WHERE session_id = @session_id AND ${CONTEXT.filter(c => c !== 'session_id').map(c => `${c} IS @${c}`).join(' AND ')} LIMIT 1`);
    const add = db.prepare(`INSERT INTO archive_context (${CONTEXT.join(', ')}) VALUES (${CONTEXT.map(c => `@${c}`).join(', ')})`);
    const put = db.prepare(`INSERT INTO archived_response (context, day, at, response_id, id, ${NUMBERS.join(', ')}) VALUES (@context, @day, @at, @response_id, @id, ${NUMBERS.map(c => `@${c}`).join(', ')})`);
    db.transaction(() => {
      for (const row of rows) {
        const shared = Object.fromEntries(CONTEXT.map(c => [c, row[c]]));
        const key = JSON.stringify(Object.values(shared));
        let context = contexts.get(key);
        if (context === undefined) {
          context = (find.get(shared) as { n: number } | undefined)?.n ?? Number(add.run(shared).lastInsertRowid);
          contexts.set(key, context);
        }
        put.run({ context, day: packDay(row.date), at: packTime(row.timestamp), response_id: row.response_id, id: packId(row), ...Object.fromEntries(NUMBERS.map(c => [c, row[c]])) });
      }
    })();
  }

  /** The copies waiting to be moved: the last one's number, and when they were finished (0: a copy cut short). */
  waiting(): { last: number; at: number } | null {
    const db = this.open();
    const last = (db?.prepare('SELECT MAX(n) n FROM archived_response').get() as { n: number | null } | undefined)?.n ?? 0;
    return db && last > this.lastN() ? { last, at: this.own('copied_at') } : null;
  }
  /** What the archive notes for itself. */
  own(key: string): number { return (this.open()?.prepare('SELECT value FROM archive_state WHERE key = ?').get(key) as { value: number } | undefined)?.value ?? 0; }
  setOwn(key: string, value: number): void { this.open(true)!.prepare('INSERT OR REPLACE INTO archive_state VALUES (?, ?)').run(key, value); }
  /** The copies are finished (`at` names their batch), or under way (0). */
  copyDone(at: number): void {
    if (at) this.setOwn(`batch:${at}`, (this.open()!.prepare('SELECT MAX(n) n FROM archived_response').get() as { n: number }).n);
    this.setOwn('copied_at', at);
  }

  /**
   * Removes at most `limit` waiting copies, the last ones first (the numbers keep no gap: `look` counts them). False, and
   * nothing removed, when usage.sqlite no longer holds the response of one: that copy is then the only one there is.
   */
  dropWaiting(limit: number): boolean {
    const db = this.open()!, from = Math.max(this.lastN(), this.waiting()!.last - limit);
    const page = this.page(from, limit, from + limit);
    if (!page) return false;
    const held = this.main.prepare('SELECT 1 FROM response_usage WHERE id = ?');
    // One response stored under two names of its machine is one row by now (cost-rollup.ts keptCopy): the other's.
    const twin = this.main.prepare('SELECT 1 FROM response_usage WHERE session_id = ? AND date = ? AND model = ? AND response_id = ? LIMIT 1');
    if (page.rows.some(r => !held.get(r.id) && !twin.get(r.session_id, r.date, r.model, r.response_id))) return false;
    db.transaction(() => {
      this.copyDone(0);
      db.prepare('DELETE FROM archived_response WHERE n > ?').run(from);
      db.prepare("UPDATE archive_state SET value = ? WHERE key LIKE 'batch:%' AND value > ?").run(from, from);
    })();
    return true;
  }

  /**
   * The move of one page of waiting copies: when each original is still there and equal in every column, they are deleted
   * and `last_n` is raised, in one commit. False, and nothing changed, when one is not.
   */
  take(limit: number, waiting: { last: number; at: number }): boolean {
    const page = this.page(this.lastN(), limit, waiting.last);
    if (!page?.rows.length) return false;
    const original = this.main.prepare(`SELECT ${RESPONSE_COLUMNS.join(', ')} FROM response_usage WHERE id = ?`);
    const drop = this.main.prepare('DELETE FROM response_usage WHERE id = ?');
    if (page.rows.some(row => !equalRows(original.get(row.id) as ResponseRow | undefined, row))) return false;
    this.main.transaction(() => {
      for (const row of page.rows) drop.run(row.id);
      // A response stored twice before there was an archive counts twice, as it did: only rows stored from now on are looked at.
      if (this.lastN() === 0) this.set('checked', (this.main.prepare('SELECT COALESCE(MAX(rowid), 0) n FROM response_usage').get() as { n: number }).n);
      this.set('last_n', page.last);
      this.set('batch', waiting.at);
      this.set('through', [this.through(), ...page.rows.map(r => r.date)].sort().at(-1)!);
    })();
    return true;
  }

  /**
   * How far the archive counts by its own note, so it stands on its own beside a usage.sqlite that was wiped or put back.
   * Written before a move, for the whole of it (`moving`).
   */
  note(upTo = this.lastN()): void { if (this.own('last_n') !== upTo) this.setOwn('last_n', upTo); }
  /** usage.sqlite counts less from the archive than the archive's note says. */
  behind(): boolean { this.letGoOfReplaced(); return this.own('last_n') > this.lastN(); }
  /** With usage.sqlite `behind`: true when it took the archive up again. */
  async takeUpAgain(): Promise<boolean> {
    if (!this.behind()) return false;
    const known = this.own('last_n');
    const [[top], [batch]] = await readOffThread(this.open()!, [{ sql: 'SELECT MAX(day) day FROM archived_response WHERE n <= ?', args: [known] },
      { sql: "SELECT substr(key, 7) at FROM archive_state WHERE key LIKE 'batch:%' AND value >= ? ORDER BY value LIMIT 1", args: [known] }]) as [{ day: number | null }[], { at: string }[]];
    if (!top?.day) return false;
    this.main.transaction(() => { this.set('last_n', known); this.set('through', unpackDay(top.day!)); this.set('checked', 0); this.set('batch', batch?.at ?? ''); })();
    this.state = undefined;
    return true;
  }

  close(): void { this.handle?.close(); this.handle = null; }
}

/** Every commit of this database is on the disk once this ends; the wait is off the loop. */
async function onDisk(file: string): Promise<void> {
  for (const one of [`${file}-wal`, file]) {
    const handle = await fs.promises.open(one, 'r+');
    try { await handle.sync(); } finally { await handle.close(); }
  }
}

/** The one rule for "this response is that archived one": one machine's response wherever it lies, or the same session and day under another name of the machine. */
function sameResponse(id: string, last: string, model: string, host: string, session: string, day = '?'): string {
  return `substr(a.response_id, -${TAIL}) = substr(${id}, -${TAIL}) AND a.response_id = ${id} AND a.n <= ${last} AND c.model = ${model} AND (c.host = ${host} OR (c.session_id = ${session} AND a.day = ${day}))`;
}
export function equalRows(a: ResponseRow | undefined, b: ResponseRow | undefined): boolean { return !!a && !!b && RESPONSE_COLUMNS.every(c => a[c] === b[c]); }
