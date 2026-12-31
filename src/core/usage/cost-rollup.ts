/**
 * Per-day usage sums for the Usage & Costs page, small enough to read on the
 * event loop. `response_usage` holds one row per response (it can reach
 * millions, too slow for a GROUP BY per read), so every read goes through this table:
 * one row per day x host x source x engine x session x model x agent x prompt
 * band. Claude rows are rebuilt from `response_usage` for the (session, day)
 * pairs an import touched; other engines (Codex, OpenCode) come from their
 * per-session day-split scans and replace that session's rows whole.
 *
 * The band is how many price thresholds the request's prompt went past, the
 * same rule as the daemon's session-cost buckets (session-cost-core.ts), so a
 * long-context rate prices the same here as in the model picker.
 */
import type { Database as DatabaseType } from '../../lib/sqlite.js';
import { setImmediate } from 'node:timers/promises';
import { readOffThread, type ReadQuery } from '../../lib/sqlite-read-worker.js';
import { ResponseArchive, type SummedResponse } from './response-archive.js';

export interface RollupRow {
  date: string; host: string; source: string; engine: string; sessionId: string; taskId: string | null;
  model: string; agent: string; band: number;
  calls: number; input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number;
  /** Responses whose token counts were missing (counted, priced as zero tokens). */
  unknown: number;
}

/** One day of one model's tokens from a source outside Walnut's own records. */
/**
 * A bill brought in from outside is the cloud account's whole spend for the days it covers, so any other
 * row on those days (a run read later, a session imported later) is already in it and is left out of every
 * sum, whichever came first. A run on a direct OpenAI account is not in a cloud bill and stays.
 */
const BILLED_DAY_CLAUSE = `NOT (source != 'import' AND date IN (SELECT date FROM usage_rollup WHERE source = 'import')
  AND NOT EXISTS (SELECT 1 FROM usage_rollup_origin o WHERE o.host = usage_rollup.host AND o.session_id = usage_rollup.session_id AND o.provider LIKE 'openai%'))`;

/** The same rule for a row of `response_usage` (the older overview reads), which holds no imported rows itself. */
export const BILLED_DAY_RESPONSE_CLAUSE = `NOT (date IN (SELECT date FROM usage_rollup WHERE source = 'import')
  AND NOT EXISTS (SELECT 1 FROM usage_rollup_origin o WHERE o.host = response_usage.host AND o.session_id = response_usage.session_id AND o.provider LIKE 'openai%'))`;

export interface ImportRow {
  date: string; model: string; band?: number;
  input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number;
}

/**
 * Where a Codex run came from, kept beside the sums in a table of its own (the sums table's
 * columns are positional, so it never grows one). `outside`: Walnut started no session for it
 * (an agent's `codex exec`, the desktop app); `provider` is Codex's `model_provider`, the account
 * its requests went through.
 */
export interface RunOrigin {
  host: string; sessionId: string; originator: string; provider: string; cwd: string; outside: boolean;
  /** The rows of this run were written by the outside pass (a child thread of a Walnut run included), not by a Walnut session's read. */
  stored: boolean; firstAt: string; lastAt: string;
}

/** A pass a time budget cut short: where it goes on, with the window it had and the files it could not read so far. */
export interface OutsideResume { cursor: string; since?: string; startedAt: string; key: string; unreadable?: string[] }

export interface DayBucket {
  day: string; model: string; band: number; responses: number;
  input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number; cacheWrite: number;
}

// 250 rows is under 1 ms typical and ~25 ms at p99 on a cold file at load 70
// (1,000 rows: p99 99 ms; 5,000 held the loop for 0.9 s).
const BATCH = 250;
/** Sums written in one commit: with their three indexes, 2,000 hold the loop 24 ms on average, over the 25 ms a call may take in 1 of 3. */
const WRITE_BATCH = 150;

/** Set once the copies of one response stored under several names of one machine were removed. */
const DEDUPED_KEY = 'responses_deduped';
/**
 * The thresholds the sums of the archived days (response-archive.ts) were built with, `kept:` before them when the archive
 * could not be read and those days kept the sums they had. A build from before the archive never writes it.
 */
const ARCHIVE_BUILT_KEY = 'archive_built';

export class CostRollup {
  private lock: Promise<unknown> = Promise.resolve();
  private thresholdsKey = '';
  private thresholds: number[] = [];

  constructor(private readonly db: DatabaseType, private readonly archive: ResponseArchive = new ResponseArchive(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS usage_rollup (
      date TEXT NOT NULL, host TEXT NOT NULL, source TEXT NOT NULL, engine TEXT NOT NULL, session_id TEXT NOT NULL,
      task_id TEXT, model TEXT NOT NULL, agent TEXT NOT NULL, band INTEGER NOT NULL,
      calls INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL,
      cache_w5m INTEGER NOT NULL, cache_w1h INTEGER NOT NULL, unknown INTEGER NOT NULL,
      PRIMARY KEY (date, host, source, engine, session_id, model, agent, band));
      CREATE INDEX IF NOT EXISTS idx_usage_rollup_date ON usage_rollup(date);
      CREATE INDEX IF NOT EXISTS idx_usage_rollup_session ON usage_rollup(session_id);
      CREATE TABLE IF NOT EXISTS usage_rollup_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage_rollup_origin (
        host TEXT NOT NULL, session_id TEXT NOT NULL, originator TEXT NOT NULL, provider TEXT NOT NULL, cwd TEXT NOT NULL,
        outside INTEGER NOT NULL, stored INTEGER NOT NULL DEFAULT 0, first_at TEXT NOT NULL, last_at TEXT NOT NULL, PRIMARY KEY (host, session_id));`);
    // Until the price book is read, imports band by the thresholds the stored sums
    // were built with, so a restart neither drops them nor forces a rebuild.
    const built = this.meta('claude_built');
    if (built) { try { this.setThresholds(JSON.parse(built) as number[]); } catch { /* rebuilt on first read */ } }
  }

  /** Runs one writer at a time: a backfill and an import never interleave. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.lock.then(work, work);
    this.lock = next.catch(() => undefined);
    return next;
  }

  setThresholds(thresholds: number[]): void {
    this.thresholds = [...thresholds].filter(t => Number.isFinite(t) && t > 0).sort((a, b) => a - b);
    this.thresholdsKey = JSON.stringify(this.thresholds);
  }

  /** The thresholds key one host's Codex/OpenCode rows were last all scanned with ('' = never). */
  enginesKey(host: string): string { return this.meta(`engines_built:${host}`) ?? ''; }
  markEnginesBuilt(host: string, key: string): void { this.setMeta(`engines_built:${host}`, key); }
  get key(): string { return this.thresholdsKey; }

  /** When and under which thresholds a host's outside Codex runs were last all read ('' = never). */
  outsideScan(host: string): { at: string; key: string } {
    return { at: this.meta(`outside_at:${host}`) ?? '', key: this.meta(`outside_key:${host}`) ?? '' };
  }
  markOutsideScanned(host: string, at: string, key: string): void {
    this.setMeta(`outside_at:${host}`, at); this.setMeta(`outside_key:${host}`, key);
  }

  /** How many passes in a row each rollout file could not be read on this host (by file name). */
  outsideMisses(host: string): Record<string, number> {
    try { return JSON.parse(this.meta(`outside_misses:${host}`) ?? '{}') as Record<string, number>; } catch { return {}; }
  }
  setOutsideMisses(host: string, misses: Record<string, number>): void { this.setMeta(`outside_misses:${host}`, JSON.stringify(misses)); }

  /** Where a pass a time budget cut short goes on from (absent: none is half done). */
  outsideResume(host: string): OutsideResume | undefined {
    const raw = this.meta(`outside_resume:${host}`);
    if (!raw) return undefined;
    try { return JSON.parse(raw) as OutsideResume; } catch { return undefined; }
  }
  setOutsideResume(host: string, state: OutsideResume | undefined): void {
    if (state) this.setMeta(`outside_resume:${host}`, JSON.stringify(state));
    else this.db.prepare('DELETE FROM usage_rollup_meta WHERE key=?').run(`outside_resume:${host}`);
  }

  /** True when this session has rows a Walnut session's own read wrote (the outside pass rewrites only its own). */
  hasOwnSession(host: string, sessionId: string, engine: string): boolean {
    const known = this.db.prepare('SELECT stored FROM usage_rollup_origin WHERE host=? AND session_id=?').get(host, sessionId) as { stored: number } | undefined;
    if (known?.stored) return false;
    return !!this.db.prepare('SELECT 1 FROM usage_rollup WHERE session_id=? AND engine=? LIMIT 1').get(sessionId, engine);
  }

  originOf(host: string, sessionId: string): RunOrigin | undefined {
    const r = this.db.prepare('SELECT originator, provider, cwd, outside, stored, first_at first_day, last_at last_day FROM usage_rollup_origin WHERE host=? AND session_id=?').get(host, sessionId) as
      { originator: string; provider: string; cwd: string; outside: number; stored: number; first_day: string; last_day: string } | undefined;
    return r && { host, sessionId, originator: r.originator, provider: r.provider, cwd: r.cwd, outside: !!r.outside, stored: !!r.stored, firstAt: r.first_day, lastAt: r.last_day };
  }

  /** Whether a host's Claude Code sessions outside Walnut were ever read in full (an incremental pass only sees new ones). */
  claudeOutsideBuilt(host: string): boolean { return this.meta(`claude_outside_built:${host}`) === '1'; }
  markClaudeOutsideBuilt(host: string): void { this.setMeta(`claude_outside_built:${host}`, '1'); }
  /** When a full read of this host's sessions outside Walnut last failed to finish (a link that dropped), so the next one waits a while. */
  claudeOutsideFailedAt(host: string): number { return Number(this.meta(`claude_outside_failed:${host}`) ?? 0) || 0; }
  setClaudeOutsideFailedAt(host: string, at: number): void { this.setMeta(`claude_outside_failed:${host}`, String(at)); }
  /** Full reads that left a file unreadable, in a row: a file that stays unreadable stops holding the full read back after a few. */
  claudeOutsideTries(host: string): number { return Number(this.meta(`claude_outside_tries:${host}`) ?? 0) || 0; }
  setClaudeOutsideTries(host: string, tries: number): void { this.setMeta(`claude_outside_tries:${host}`, String(tries)); }

  recordOrigins(rows: RunOrigin[]): void {
    const put = this.db.prepare('INSERT OR REPLACE INTO usage_rollup_origin VALUES (?,?,?,?,?,?,?,?,?)');
    this.db.transaction(() => { for (const r of rows) put.run(r.host, r.sessionId, r.originator, r.provider, r.cwd, r.outside ? 1 : 0, r.stored ? 1 : 0, r.firstAt, r.lastAt); })();
  }

  /**
   * A session Walnut has a record of that an earlier look kept as outside, though its entrypoint is one Walnut's own sessions write
   * (the origin keeps the entrypoint as `originator`), is Walnut's: the record may have been written after that look.
   *
   * The scan runs on a worker thread: it reads the whole origin table (no index holds `outside`), and on the Mac after its
   * 2026-12-12 06:13Z wake from hibernate it held the loop thread 863 to 1,353 ms. Only the few rows it fixes are written here,
   * each only while it is still kept as outside.
   */
  async repairWalnutOrigins(entrypoints: readonly string[], isKnown: (host: string, sessionId: string) => boolean): Promise<number> {
    if (!entrypoints.length) return 0;
    const [found] = await readOffThread(this.db, [{
      sql: `SELECT host, session_id sid FROM usage_rollup_origin WHERE outside = 1 AND originator IN (${entrypoints.map(() => '?').join(',')})`,
      args: entrypoints,
    }]);
    const rows = (found ?? []) as { host: string; sid: string }[];
    const fix = this.db.prepare('UPDATE usage_rollup_origin SET outside = 0, stored = 0 WHERE host = ? AND session_id = ? AND outside = 1');
    let n = 0;
    this.db.transaction(() => { for (const r of rows) if (isKnown(r.host, r.sid)) n += fix.run(r.host, r.sid).changes; })();
    return n;
  }

  origins(): Map<string, RunOrigin> {
    return originsOf(this.db.prepare(ORIGINS_QUERY.sql).all() as Record<string, unknown>[]);
  }

  private meta(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM usage_rollup_meta WHERE key=?').get(key) as { value: string } | undefined)?.value;
  }

  private setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO usage_rollup_meta VALUES (?,?)').run(key, value);
  }

  /** True once the Claude rows match the response table under the current thresholds (and its copies are gone). */
  isReady(): boolean {
    if (this.meta('claude_built') !== this.thresholdsKey || this.meta(DEDUPED_KEY) !== '1') return false;
    return [this.thresholdsKey, `kept:${this.thresholdsKey}`].includes(this.meta(ARCHIVE_BUILT_KEY) ?? '') || this.archive.lastN() === 0;
  }

  /** Rows go to the archive with the sums as they stand (called before the commit that moves the first ones). */
  archiveCounted(): void { this.setMeta(ARCHIVE_BUILT_KEY, this.thresholdsKey); }
  /** True when the archived days still hold sums from before a rebuild that could not read them. */
  archiveOwed(): boolean { return this.archive.lastN() > 0 && !!this.meta(ARCHIVE_BUILT_KEY)?.startsWith('kept:'); }
  /** The sums are to be built again: the next read or pass does it. */
  redoSums(): void { this.setMeta('claude_built', ''); }

  /** How a response stored under several names is resolved: the lowest rank keeps it (the machine's own name). */
  setHostRank(rank: (host: string) => number): void { this.hostRank = rank; }
  private hostRank: (host: string) => number = () => 0;

  /**
   * Of the copies of one response (one session, day, model and response id), the one kept: the best-ranked
   * name, then the earliest stored. The one rule for the removal below, a pair's re-sum and an import's write.
   */
  keptCopy<T extends { rowid: number; host: string }>(copies: readonly T[]): T {
    let best = copies[0], bestRank = this.hostRank(best.host);
    for (const c of copies.slice(1)) {
      const r = this.hostRank(c.host);
      if (r < bestRank || (r === bestRank && c.rowid < best.rowid)) { best = c; bestRank = r; }
    }
    return best;
  }

  /** Copies may have been stored again (an older build read under another name): the next backfill removes them once more. */
  redoDedupe(): void {
    this.db.prepare('DELETE FROM usage_rollup_meta WHERE key=?').run(DEDUPED_KEY);
  }

  /**
   * A host's collection mark this build wrote (it reads each machine once, under one name). A mark of a name
   * that is no longer read on its own, without this, was an older build's: it may have stored copies again.
   */
  markOwnPass(host: string): void { this.setMeta(`machine_pass:${host}`, '1'); }
  ownPass(host: string): boolean { return this.meta(`machine_pass:${host}`) === '1'; }
  forgetOwnPass(host: string): void { this.db.prepare('DELETE FROM usage_rollup_meta WHERE key=?').run(`machine_pass:${host}`); }

  /** The rows of `rows` that are copies of a kept one, by rowid (each response once: keptCopy). */
  private copiesIn<T extends { rowid: number; host: string; model: string; response_id: string }>(rows: readonly T[]): Set<number> {
    const byKey = new Map<string, T[]>();
    for (const r of rows) {
      const key = `${r.model}\u0000${r.response_id}`;
      const list = byKey.get(key);
      if (list) list.push(r); else byKey.set(key, [r]);
    }
    const gone = new Set<number>();
    for (const list of byKey.values()) {
      if (list.length < 2) continue;
      const kept = this.keptCopy(list);
      for (const r of list) if (r !== kept) gone.add(r.rowid);
    }
    return gone;
  }

  /**
   * One response, one row. Before one machine was read once (collection.ts), each name of it
   * (`box-one`, `box-one-alt`, `box-one-net`: one box) stored every response it read under its own
   * name, so the box's sums counted each response once per name. The copies
   * of one response are in the same session on the same day; the one under the best-ranked name
   * stays (the earliest stored among equals), the others go: each is the same response, the
   * same tokens. Walks the (session, day) index in pages, with a yield between them.
   */
  private async dedupeResponses(): Promise<number> {
    // Two seeks, each one the (session, day) index serves whole: on within a pair by rowid, then the next pair.
    const cols = 'rowid, session_id, date, host, model, response_id';
    const within = this.db.prepare(`SELECT ${cols} FROM response_usage WHERE session_id=? AND date=? AND rowid>? ORDER BY rowid LIMIT ${BATCH}`);
    const nextPair = this.db.prepare(`SELECT session_id, date FROM response_usage WHERE (session_id, date) > (?, ?) ORDER BY session_id, date LIMIT 1`);
    const drop = this.db.prepare('DELETE FROM response_usage WHERE rowid=?');
    type Row = { rowid: number; session_id: string; date: string; host: string; model: string; response_id: string };
    let removed = 0;
    let at = nextPair.get('', '') as { session_id: string; date: string } | undefined;
    // A pair's rows are judged together (its copies may lie pages apart), a page at a time read.
    let sinceYield = 0;
    while (at) {
      const rows: Row[] = [];
      for (let after = 0; ;) {
        const page = within.all(at.session_id, at.date, after) as Row[];
        rows.push(...page);
        if (page.length < BATCH) break;
        after = page[page.length - 1].rowid;
        await setImmediate();
      }
      // Judged as a whole pair, removed a page at a time (a busy session-day can hold tens of thousands of copies).
      const gone = [...this.copiesIn(rows)];
      for (let i = 0; i < gone.length; i += BATCH) {
        this.db.transaction(() => { for (const id of gone.slice(i, i + BATCH)) drop.run(id); })();
        await setImmediate();
      }
      removed += gone.length;
      at = nextPair.get(at.session_id, at.date) as { session_id: string; date: string } | undefined;
      // A yield for about every page of rows read, however small the pairs are.
      sinceYield += rows.length + 1;
      if (sinceYield >= BATCH) { sinceYield = 0; await setImmediate(); }
    }
    return removed;
  }

  /**
   * Rebuilds every Claude row from `response_usage` when the thresholds changed
   * (or it never ran). Reads in rowid batches with a yield between them, so the
   * loop is never held for more than one batch (a few ms).
   */
  backfill(): Promise<void> {
    return this.exclusive(async () => {
      if (this.isReady()) return;
      // Fixed for the whole run: a change while it runs leaves it unready, and it runs again.
      const thresholds = this.thresholds, key = this.thresholdsKey;
      if (this.meta(DEDUPED_KEY) !== '1') {
        const removed = await this.dedupeResponses();
        this.setMeta(DEDUPED_KEY, '1');
        this.setMeta(`${DEDUPED_KEY}:removed`, String(removed));
        if (removed) this.setMeta('claude_built', ''); // the sums are rebuilt below, from one row per response
        else if (this.isReady()) return; // nothing was copied: the sums stand
      }
      const sums = new Map<string, RollupRow>();
      const read = this.db.prepare(`SELECT rowid, date, host, source, session_id, task_id, model, agent_id,
        input_tokens, output_tokens, cache_read_tokens, cache_write_5m, cache_write_1h, cache_creation_tokens
        FROM response_usage WHERE rowid > ? AND rowid <= ?`);
      const top = (this.db.prepare('SELECT MAX(rowid) n FROM response_usage').get() as { n: number | null }).n ?? 0;
      // The archived rows first, as they came first. No sum goes before the rows it is built from are at hand: with the
      // archive unreadable, its days keep the sums they have.
      const archived = this.archive.lastN(), through = this.archive.through();
      let frozen = !await this.archive.whole();
      for (let after = 0; after < archived && !frozen;) {
        const page = this.archive.page(after, BATCH, archived);
        if (!page?.rows.length) { frozen = true; sums.clear(); break; }
        for (const r of page.rows) this.fold(sums, r, thresholds);
        after = page.last;
        await setImmediate();
      }
      for (let cursor = 0; cursor < top; cursor += BATCH) {
        for (const r of read.all(cursor, cursor + BATCH) as SummedResponse[]) if (!frozen || r.date > through) this.fold(sums, r, thresholds);
        await setImmediate();
      }
      await this.replaceSums(sums, frozen ? through : '');
      this.setMeta('claude_built', key);
      this.setMeta(ARCHIVE_BUILT_KEY, frozen ? `kept:${key}` : key);
    });
  }

  /** Recomputes the Claude rows of the (session, day) pairs an import touched. Answers those it could not: the archive may hold rows of theirs and cannot be read. */
  refreshPairs(pairs: Iterable<{ sessionId: string; date: string }>): Promise<{ sessionId: string; date: string }[]> {
    const list = [...new Map([...pairs].map(p => [`${p.sessionId}\u0000${p.date}`, p])).values()];
    return this.exclusive(async () => {
      // Not ready under the thresholds of now is no promise of a backfill: when they change back before one, the sums stand
      // as they were, without these pairs (2026-12-26: 95 responses on no sum). So they stay owed.
      if (!this.isReady()) return list;
      const whole = await this.archive.whole(), through = this.archive.through();
      const later = whole ? [] : list.filter(p => p.date <= through);
      const read = this.db.prepare(`SELECT rowid, date, host, source, session_id, task_id, model, agent_id, response_id,
        input_tokens, output_tokens, cache_read_tokens, cache_write_5m, cache_write_1h, cache_creation_tokens
        FROM response_usage WHERE session_id=? AND date=?`);
      const stored = this.db.prepare("SELECT rowid, * FROM usage_rollup WHERE engine='claude' AND session_id=? AND date=?");
      const settle = this.settler();
      // A copy of a response this pair already holds (stored under another name of its machine) goes as it is summed.
      const dropCopy = this.db.prepare('DELETE FROM response_usage WHERE rowid=?');
      // Written in chunks of about BATCH rows read, with a yield between them; a
      // busy session-day alone is one chunk.
      for (let i = 0; i < list.length;) {
        const sums = new Map<string, RollupRow>();
        const batch: typeof list = [];
        const copies: number[] = [];
        let rowsRead = 0;
        while (i < list.length && (rowsRead < BATCH || !batch.length)) {
          const p = list[i++];
          if (!whole && p.date <= through) continue; // among `later`: the pair keeps the sums it has
          const old = this.archive.ofPair(p.sessionId, p.date);
          if (!old) { later.push(p); continue; }
          batch.push(p);
          for (const r of old) this.fold(sums, r, this.thresholds);
          const rows = read.all(p.sessionId, p.date) as (SummedResponse & { rowid: number; response_id: string })[];
          rowsRead += rows.length + old.length;
          const gone = this.copiesIn(rows);
          for (const r of rows) if (gone.has(r.rowid)) copies.push(r.rowid); else this.fold(sums, r, this.thresholds);
        }
        this.db.transaction(() => {
          for (const id of copies) dropCopy.run(id);
          // A sum that stands is left as it is and one that grew is written in place: deleted and inserted
          // again, each took a page of the table and one of each of its three indexes, twice (2026-12-22).
          for (const p of batch) for (const r of stored.all(p.sessionId, p.date) as StoredSum[]) settle(r, sums);
          this.insertAll([...sums.values()]);
        })();
        await setImmediate();
      }
      return later;
    });
  }

  /** Replaces one non-Claude session's rows for the days its day-split scan covers. */
  replaceSession(owner: { sessionId: string; host: string; engine: string; taskId: string | null; source: string },
    buckets: DayBucket[], opts: { byDay?: boolean } = {}): Promise<void> {
    return this.exclusive(async () => {
      const sums = new Map<string, RollupRow>();
      for (const b of buckets) {
        const row: RollupRow = { date: b.day, host: owner.host, source: owner.source, engine: owner.engine, sessionId: owner.sessionId,
          taskId: owner.taskId, model: b.model, agent: 'main', band: b.band, calls: b.responses, input: b.input, output: b.output,
          cacheRead: b.cacheRead, cacheWrite5m: b.cacheWrite5m + b.cacheWrite, cacheWrite1h: b.cacheWrite1h, unknown: 0 };
        const key = rowKey(row);
        const prev = sums.get(key);
        if (prev) addInto(prev, row); else sums.set(key, row);
      }
      // A scan split by day replaces only the days it covers: a day it no longer reads (its
      // files were removed, a host cleaned old sessions up) keeps what was stored, which is
      // the history. A scan dated by its last response moves the whole session to one day,
      // so it replaces every day, as before.
      const days = [...new Set([...sums.values()].map(r => r.date))];
      const dropDay = this.db.prepare('DELETE FROM usage_rollup WHERE session_id=? AND engine=? AND date=?');
      const dropAll = this.db.prepare('DELETE FROM usage_rollup WHERE session_id=? AND engine=?');
      this.db.transaction(() => {
        if (opts.byDay) for (const day of days) dropDay.run(owner.sessionId, owner.engine, day);
        else dropAll.run(owner.sessionId, owner.engine);
        this.insertAll([...sums.values()]);
      })();
    });
  }

  /** Sums grouped by the given columns plus model and band, for a date range and set of sources (on this thread: a report reads them with `rollupSumsQuery` and `readOffThread`). */
  query(opts: RollupQueryOpts): (RollupRow & Record<string, unknown>)[] {
    const q = rollupSumsQuery(opts);
    return this.db.prepare(q.sql).all(...(q.args ?? [])) as (RollupRow & Record<string, unknown>)[];
  }

  /** The same sums as `query`, read on a worker thread (the loop thread waits on none of it). */
  async queryOffThread(opts: RollupQueryOpts): Promise<(RollupRow & Record<string, unknown>)[]> {
    return (await readOffThread(this.db, [rollupSumsQuery(opts)]))[0] as (RollupRow & Record<string, unknown>)[];
  }

  /** The first day usage Walnut recorded itself is stored (an import stops short of it, so no day is counted twice). */
  firstOwnDay(): string | null {
    // Runs the outside pass stored are not Walnut's own records: a bill may still cover their days (the pass skips those
    // for the cloud account), and counting them here would pull an import's cutoff back and drop the bill on its next import.
    return (this.db.prepare(`SELECT MIN(date) d FROM usage_rollup u WHERE source != 'import' AND NOT EXISTS (
      SELECT 1 FROM usage_rollup_origin o WHERE o.host = u.host AND o.session_id = u.session_id AND o.outside = 1 AND o.stored = 1)`).get() as { d: string | null }).d;
  }

  /**
   * Replaces everything one import label brought with `rows`: per-day token sums of a
   * source outside Walnut's own records (a provider's usage bill, say). Days on or after
   * the first recorded day are skipped, so a day is never counted by both. Safe to run again.
   */
  replaceImport(label: string, rows: ImportRow[]): Promise<{ stored: number; skipped: number; from: string | null; to: string | null }> {
    return this.exclusive(async () => {
      const stop = this.firstOwnDay();
      const sums = new Map<string, RollupRow>();
      let skipped = 0;
      for (const r of rows) {
        if (stop && r.date >= stop) { skipped++; continue; }
        const row: RollupRow = { date: r.date, host: label, source: 'import', engine: 'imported', sessionId: '', taskId: null,
          model: r.model, agent: 'imported', band: r.band ?? 0, calls: 0, input: r.input, output: r.output, cacheRead: r.cacheRead,
          cacheWrite5m: r.cacheWrite5m, cacheWrite1h: r.cacheWrite1h, unknown: 0 };
        const key = rowKey(row), prev = sums.get(key);
        if (prev) addInto(prev, row); else sums.set(key, row);
      }
      this.db.prepare("DELETE FROM usage_rollup WHERE source='import' AND host=?").run(label);
      const all = [...sums.values()];
      await this.writeRows(all);
      const days = all.map(r => r.date).sort();
      return { stored: all.length, skipped, from: days[0] ?? null, to: days[days.length - 1] ?? null };
    });
  }

  bounds(): { min: string | null; max: string | null } {
    return this.db.prepare('SELECT MIN(date) min, MAX(date) max FROM usage_rollup').get() as { min: string | null; max: string | null };
  }

  private fold(sums: Map<string, RollupRow>, r: SummedResponse, thresholds: number[]): void {
    const known = r.input_tokens !== null && r.output_tokens !== null && r.cache_read_tokens !== null;
    const input = r.input_tokens ?? 0, output = r.output_tokens ?? 0, read = r.cache_read_tokens ?? 0;
    const w5 = r.cache_write_5m ?? 0, w1 = r.cache_write_1h ?? 0;
    // A write the transcript gave without its 5m/1h split is priced at the 5m rate.
    const unsplit = Math.max(0, (r.cache_creation_tokens ?? 0) - w5 - w1);
    const row: RollupRow = { date: r.date, host: r.host, source: r.source, engine: 'claude', sessionId: r.session_id,
      taskId: r.task_id, model: r.model, agent: r.agent_id ?? 'main', band: bandOf(input + read + w5 + w1 + unsplit, thresholds),
      calls: 1, input, output, cacheRead: read, cacheWrite5m: w5 + unsplit, cacheWrite1h: w1, unknown: known ? 0 : 1 };
    const key = rowKey(row);
    const prev = sums.get(key);
    if (prev) { addInto(prev, row); prev.taskId ??= row.taskId; } else sums.set(key, row);
  }

  private insertAll(rows: RollupRow[]): void {
    const insert = this.db.prepare(`INSERT INTO usage_rollup VALUES
      (@date,@host,@source,@engine,@sessionId,@taskId,@model,@agent,@band,@calls,@input,@output,@cacheRead,@cacheWrite5m,@cacheWrite1h,@unknown)
      ON CONFLICT DO UPDATE SET calls=calls+excluded.calls, input=input+excluded.input, output=output+excluded.output,
      cache_read=cache_read+excluded.cache_read, cache_w5m=cache_w5m+excluded.cache_w5m, cache_w1h=cache_w1h+excluded.cache_w1h,
      unknown=unknown+excluded.unknown, task_id=COALESCE(task_id, excluded.task_id)`);
    for (const row of rows) insert.run(row);
  }

  /** The stored sums become `sums`, for the days after `after`: only the rows that differ are written, so the page reads whole sums meanwhile. */
  private async replaceSums(sums: Map<string, RollupRow>, after: string): Promise<void> {
    const read = this.db.prepare(`SELECT rowid, * FROM usage_rollup WHERE rowid > ? AND engine='claude' AND date > ? ORDER BY rowid LIMIT ${BATCH}`);
    const settle = this.settler();
    for (let last = 0; ;) {
      const page = read.all(last, after) as StoredSum[];
      if (!page.length) break;
      last = page[page.length - 1].rowid;
      this.db.transaction(() => { for (const r of page) settle(r, sums); })();
      await setImmediate();
    }
    await this.writeRows([...sums.values()]);
  }

  /** Makes one stored sum what it is now in `sums`, and takes it from there: what stays in `sums` has no row yet. */
  private settler(): (r: StoredSum, sums: Map<string, RollupRow>) => void {
    const drop = this.db.prepare('DELETE FROM usage_rollup WHERE rowid=?');
    const update = this.db.prepare(`UPDATE usage_rollup SET task_id=@taskId, calls=@calls, input=@input, output=@output, cache_read=@cacheRead,
      cache_w5m=@cacheWrite5m, cache_w1h=@cacheWrite1h, unknown=@unknown WHERE rowid=@rowid`);
    return (r, sums) => {
      const key = rowKey({ ...r, sessionId: r.session_id }), now = sums.get(key);
      sums.delete(key);
      if (!now) drop.run(r.rowid);
      else if (!sameSums(r, now)) update.run({ rowid: r.rowid, taskId: now.taskId, calls: now.calls, input: now.input, output: now.output,
        cacheRead: now.cacheRead, cacheWrite5m: now.cacheWrite5m, cacheWrite1h: now.cacheWrite1h, unknown: now.unknown });
    };
  }

  private async writeRows(rows: RollupRow[]): Promise<void> {
    for (let i = 0; i < rows.length; i += WRITE_BATCH) {
      this.db.transaction(() => this.insertAll(rows.slice(i, i + WRITE_BATCH)))();
      await setImmediate();
    }
  }
}

export interface RollupQueryOpts { start?: string; end?: string; sources: string[]; by: RollupColumn[] }

/** Sums of `usage_rollup` grouped by the given columns plus model and band, for a date range and set of sources. */
export function rollupSumsQuery(opts: RollupQueryOpts): ReadQuery {
  const clauses = [`source IN (${opts.sources.map(() => '?').join(',')})`, BILLED_DAY_CLAUSE];
  const args: unknown[] = [...opts.sources];
  if (opts.start) { clauses.push('date >= ?'); args.push(opts.start); }
  if (opts.end) { clauses.push('date <= ?'); args.push(opts.end); }
  const cols = [...new Set([...opts.by, 'model', 'band'])].map(c => COLUMN[c as RollupColumn]);
  return { args, sql: `SELECT ${cols.map(c => `${c.sql} AS ${c.as}`).join(', ')},
      SUM(calls) calls, SUM(input) input, SUM(output) output, SUM(cache_read) cacheRead,
      SUM(cache_w5m) cacheWrite5m, SUM(cache_w1h) cacheWrite1h, SUM(unknown) unknown
      FROM usage_rollup WHERE ${clauses.join(' AND ')} GROUP BY ${cols.map(c => c.sql).join(', ')}` };
}

/** The days an import covers: anything else counted on them is already in the bill. */
export const BILLED_DAYS_QUERY: ReadQuery = { sql: "SELECT DISTINCT date FROM usage_rollup WHERE source = 'import'" };
export function billedDaysOf(rows: readonly Record<string, unknown>[]): Set<string> { return new Set(rows.map(r => r.date as string)); }

/** Each host's first and last stored day; an import is listed as a host of its own, flagged. Plain aliases: `from` and `to` in double quotes are an error in the macOS build's SQLite. */
export const HOST_BOUNDS_QUERY: ReadQuery = { sql: `SELECT host, MIN(date) first_day, MAX(date) last_day, source='import' imported FROM usage_rollup
      GROUP BY host, source='import' ORDER BY source='import', host` };
export function hostBoundsOf(rows: readonly Record<string, unknown>[]): { host: string; from: string; to: string; imported?: true }[] {
  return rows.map(r => ({ host: r.host as string, from: r.first_day as string, to: r.last_day as string, ...(r.imported ? { imported: true as const } : {}) }));
}

export const ORIGINS_QUERY: ReadQuery = { sql: 'SELECT host, session_id sid, originator, provider, cwd, outside, stored, first_at first_day, last_at last_day FROM usage_rollup_origin' };
export function originsOf(rows: readonly Record<string, unknown>[]): Map<string, RunOrigin> {
  return new Map(rows.map(r => [originKey(r.host as string, r.sid as string), { host: r.host as string, sessionId: r.sid as string, originator: r.originator as string,
    provider: r.provider as string, cwd: r.cwd as string, outside: !!r.outside, stored: !!r.stored, firstAt: r.first_day as string, lastAt: r.last_day as string }]));
}

export type RollupColumn = 'date' | 'host' | 'source' | 'engine' | 'session' | 'task' | 'model' | 'agent' | 'band';

const COLUMN: Record<RollupColumn, { sql: string; as: string }> = {
  date: { sql: 'date', as: 'date' }, host: { sql: 'host', as: 'host' }, source: { sql: 'source', as: 'source' },
  engine: { sql: 'engine', as: 'engine' }, session: { sql: 'session_id', as: 'sessionId' }, task: { sql: 'task_id', as: 'taskId' },
  model: { sql: 'model', as: 'model' }, agent: { sql: 'agent', as: 'agent' }, band: { sql: 'band', as: 'band' },
};

function bandOf(prompt: number, thresholds: number[]): number {
  let n = 0;
  for (const t of thresholds) if (prompt > t) n++;
  return n;
}

export function originKey(host: string, sessionId: string): string { return `${host}\u0000${sessionId}`; }

/** A Claude sum as its row holds it. */
interface StoredSum {
  rowid: number; date: string; host: string; source: string; engine: string; session_id: string; task_id: string | null; model: string; agent: string; band: number;
  calls: number; input: number; output: number; cache_read: number; cache_w5m: number; cache_w1h: number; unknown: number;
}

function sameSums(r: StoredSum, now: RollupRow): boolean {
  return r.task_id === now.taskId && r.calls === now.calls && r.input === now.input && r.output === now.output && r.cache_read === now.cacheRead
    && r.cache_w5m === now.cacheWrite5m && r.cache_w1h === now.cacheWrite1h && r.unknown === now.unknown;
}

function rowKey(r: Pick<RollupRow, 'date' | 'host' | 'source' | 'engine' | 'sessionId' | 'model' | 'agent' | 'band'>): string {
  return [r.date, r.host, r.source, r.engine, r.sessionId, r.model, r.agent, r.band].join('\u0000');
}

function addInto(a: RollupRow, b: RollupRow): void {
  a.calls += b.calls; a.input += b.input; a.output += b.output; a.cacheRead += b.cacheRead;
  a.cacheWrite5m += b.cacheWrite5m; a.cacheWrite1h += b.cacheWrite1h; a.unknown += b.unknown;
}
