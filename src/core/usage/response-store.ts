import Database, { TEMP_ON_DISK, type Database as DatabaseType } from '../../lib/sqlite.js';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { priceReconciledUsage, PRICING_VERSION } from './pricing.js';
import type { UsageFilter } from './types.js';
import type { scanHostUsage } from '../../providers/usage-host-core.js';
import { CostRollup, BILLED_DAY_RESPONSE_CLAUSE } from './cost-rollup.js';
import { clause } from '../../utils/format.js';
import { readOffThread } from '../../lib/sqlite-read-worker.js';
import { WAL_KEEP_BYTES } from './tracker.js';
import { ID_DIGEST, ID_TIME, ResponseArchive, responseDigest, responseRowId } from './response-archive.js';

type HostEvidence = Awaited<ReturnType<typeof scanHostUsage>>;
export type UsageEvidence = HostEvidence & {
  upstream: HostEvidence['upstream'] & { recordCount?: number };
  reconciliation: HostEvidence['reconciliation'] & { unmatchedCount?: number; responseCount?: number; matchedCount?: number };
};
export interface UsageOwner { sessionId: string; taskId?: string; project?: string; title?: string; lane?: string; }
export type Verification = 'verified' | 'unverified' | 'unpriced' | 'incomplete';
export interface SourceCheck {
  source: string; host: string; status: 'matched' | 'partial' | 'unverified';
  matchedCalls: number; unmatchedCalls: number; detail: string;
  residuals?: UsageEvidence['reconciliation']['residuals'];
  /** A 'Host collection' row: when the host last could not be read (ISO). */
  failedAt?: string;
}

interface StoredResponse {
  id: string; host: string; responseId: string; timestamp: string; date: string; source: string; model: string; sessionId: string;
  taskId: string | null; project: string | null; title: string | null; agentId: string;
  input: number | null; output: number | null; read: number | null; creation: number | null; write5m: number | null; write1h: number | null;
  estimate: number | null; verification: Verification; pricingVersion: string;
}

/** Reads rows for getOverview: positional `?` arguments, as SQLite binds them. */
export interface UsageReader {
  get(sql: string, args: readonly unknown[]): Promise<Record<string, unknown> | undefined>;
  all(sql: string, args: readonly unknown[]): Promise<Record<string, unknown>[]>;
}

/** The columns importHost's upsert sets: a stored row equal to the new one in all of them is left as it is. */
const UPSERT_COLUMNS = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_5m', 'cache_write_1h', 'cache_creation_tokens',
  'estimate_usd', 'verification', 'pricing_version', 'timestamp', 'date', 'source', 'session_id', 'task_id', 'project', 'title', 'agent_id'] as const;

/** The aggregates of getOverview a caller can ask for alone. */
export type OverviewPart = 'daily' | 'bySource' | 'byModel' | 'byAgent' | 'recent' | 'sessions';

/** How many days back a file from before `usage_pairs_owed` has its pairs' sums built once (createOwedPairs). */
const OWED_SEED_DAYS = 2;

export class ResponseUsageStore {
  private db: DatabaseType;
  /** Per-day sums every Usage & Costs read goes through (cost-rollup.ts). */
  readonly rollup: CostRollup;
  /** Where the rows of old days went (response-archive.ts). */
  readonly archive: ResponseArchive;
  private wholeReader: DatabaseType | undefined;
  /** The archive `wholeReader` was opened on (the first statement of its view). */
  private wholeView: string | undefined;
  readonly timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** A response's day (the `date` column): its timestamp's date in this machine's zone. */
  private readonly dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: this.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  /** `archivePath` absent: nothing is ever archived. */
  constructor(private readonly dbPath: string, archivePath?: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma(`journal_size_limit = ${WAL_KEEP_BYTES}`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS response_usage (
      id TEXT PRIMARY KEY, host TEXT NOT NULL, response_id TEXT NOT NULL, timestamp TEXT NOT NULL,
      date TEXT NOT NULL, source TEXT NOT NULL, model TEXT NOT NULL, session_id TEXT NOT NULL,
      task_id TEXT, project TEXT, title TEXT, agent_id TEXT, input_tokens INTEGER, output_tokens INTEGER,
      cache_read_tokens INTEGER, cache_write_5m INTEGER, cache_write_1h INTEGER,
      estimate_usd REAL, verification TEXT NOT NULL, pricing_version TEXT NOT NULL, cache_creation_tokens INTEGER);
      CREATE INDEX IF NOT EXISTS idx_response_usage_date ON response_usage(date);
      CREATE INDEX IF NOT EXISTS idx_response_usage_session_date ON response_usage(session_id, date);
      CREATE TABLE IF NOT EXISTS usage_checks (host TEXT PRIMARY KEY, until TEXT NOT NULL, checks TEXT NOT NULL);
    `);
    this.createOwedPairs();
    const columns = this.db.prepare('PRAGMA table_info(response_usage)').all() as { name: string }[];
    if (!columns.some(c => c.name === 'cache_creation_tokens')) this.db.exec('ALTER TABLE response_usage ADD COLUMN cache_creation_tokens INTEGER');
    this.archive = new ResponseArchive(this.db, archivePath);
    this.rollup = new CostRollup(this.db, this.archive);
  }

  /**
   * The (session, day) pairs whose sums are owed (importHost), in the order they came to be owed.
   *
   * A file from a build without this table gets the pairs of its last days owed once, in the
   * transaction that makes the table: that build put an import cut off before its sums right by
   * writing the same rows again at the next import, which this one no longer does.
   */
  private createOwedPairs(): void {
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage_pairs_owed'").get()) return;
    const from = this.dayFormat.format(new Date(Date.now() - OWED_SEED_DAYS * 86_400_000));
    this.db.transaction(() => {
      this.db.exec('CREATE TABLE usage_pairs_owed (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, date TEXT NOT NULL)');
      this.db.prepare('INSERT INTO usage_pairs_owed (session_id, date) SELECT DISTINCT session_id, date FROM response_usage WHERE date >= ?').run(from);
    })();
  }

  /** The day (the `date` column) a moment falls on. */
  dayOf(ms: number): string { return this.dayFormat.format(ms); }

  /** True when any response is stored for the session. */
  hasSession(sessionId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM response_usage WHERE session_id=? LIMIT 1').get(sessionId) || this.archive.hasSession(sessionId);
  }

  /** The live usage table (tracker.ts) in the same file, for Walnut's own calls. */
  get database(): DatabaseType { return this.db; }

  async importHost(host: string, evidence: UsageEvidence, owners: UsageOwner[]) {
    const map = new Map(owners.map(o => [o.sessionId, o]));
    const insert = this.db.prepare(`INSERT INTO response_usage
      VALUES (@id,@host,@responseId,@timestamp,@date,@source,@model,@sessionId,@taskId,@project,@title,
      @agentId,@input,@output,@read,@write5m,@write1h,@estimate,@verification,@pricingVersion,@creation)
      ON CONFLICT(id) DO UPDATE SET input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens,
      cache_read_tokens=excluded.cache_read_tokens, cache_write_5m=excluded.cache_write_5m,
      cache_write_1h=excluded.cache_write_1h, cache_creation_tokens=excluded.cache_creation_tokens, estimate_usd=excluded.estimate_usd,
      verification=excluded.verification, pricing_version=excluded.pricing_version,
      timestamp=excluded.timestamp, date=excluded.date, source=excluded.source, session_id=excluded.session_id,
      task_id=excluded.task_id, project=excluded.project, title=excluded.title, agent_id=excluded.agent_id
      WHERE ${UPSERT_COLUMNS.map(c => `${c} IS NOT excluded.${c}`).join(' OR ')}`);
    const dateFormat = this.dayFormat;
    let rows: StoredResponse[] = [];
    for (const r of evidence.reconciliation.records) {
      const owner = map.get(r.sessionId);
      const priced = r.input_tokens !== null && r.output_tokens !== null
        && r.cache_read_input_tokens !== null && r.cache_creation_input_tokens !== null
        ? priceReconciledUsage({ ...r, forwardedModel: r.upstream?.forwardedModel ?? null, input_tokens: r.input_tokens, output_tokens: r.output_tokens,
          cache_read_input_tokens: r.cache_read_input_tokens, cache_creation_input_tokens: r.cache_creation_input_tokens })
        : { costUsd: null };
      const verification: Verification = !r.complete ? 'incomplete' : r.verification !== 'matched' ? 'unverified'
        : priced.costUsd === null ? 'unpriced' : 'verified';
      rows.push({
        id: responseRowId(r.timestamp, responseDigest(host, r.model, r.responseId)),
        host, responseId: r.responseId, timestamp: r.timestamp,
        date: dateFormat.format(new Date(r.timestamp)),
        source: owner?.lane?.startsWith('chat:') ? 'chat' : 'session', model: r.model, sessionId: r.sessionId,
        taskId: owner?.taskId ?? null, project: owner?.project ?? null, title: owner?.title ?? null,
        agentId: r.agentId ? 'subagent' : 'main', input: r.input_tokens, output: r.output_tokens,
        read: r.cache_read_input_tokens, creation: r.cache_creation_input_tokens, write5m: r.cache_creation?.ephemeral_5m_input_tokens ?? null,
        write1h: r.cache_creation?.ephemeral_1h_input_tokens ?? null, estimate: priced.costUsd,
        verification, pricingVersion: PRICING_VERSION,
      });
      if (rows.length % 100 === 0) await setImmediate();
    }
    const matched = rows.filter(r => r.verification === 'verified').length;
    const matchedTotal = evidence.reconciliation.matchedCount ?? evidence.reconciliation.records.filter(r => r.verification === 'matched').length;
    const responseTotal = evidence.reconciliation.responseCount ?? rows.length;
    const upstreamTotal = evidence.upstream.recordCount ?? evidence.upstream.records.length;
    const checks: SourceCheck[] = [
      { source: 'Canonical transcript', host, status: matchedTotal === responseTotal && responseTotal > 0 ? 'matched' : 'partial',
        matchedCalls: matchedTotal, unmatchedCalls: responseTotal - matchedTotal,
        detail: 'Final response usage, deduplicated across streaming blocks and copied history.', residuals: evidence.reconciliation.residuals.filter(r => r.source === 'canonical') },
      { source: 'Upstream token log', host, status: upstreamTotal && matchedTotal === upstreamTotal ? 'matched' : upstreamTotal ? 'partial' : 'unverified',
        matchedCalls: matchedTotal,
        unmatchedCalls: evidence.reconciliation.unmatchedCount ?? evidence.reconciliation.upstreamUnmatched.length,
        detail: upstreamTotal ? 'Only one-to-one matches count toward verified cost. Other requests remain separate.' : 'No matching upstream evidence is available.',
        residuals: evidence.reconciliation.residuals.filter(r => r.source === 'proxy') },
      { source: 'Published pricing', host, status: 'partial', matchedCalls: 0, unmatchedCalls: 0,
        detail: 'Standard/global Claude rates are checked against public provider prices. Missing speed, geography, tier or provider-route evidence, tool charges and other cache formats remain unverified.' },
      { source: 'ccusage', host, status: 'unverified', matchedCalls: 0, unmatchedCalls: 0,
        detail: 'Same-transcript parser only, not independent upstream evidence. Unknown model rates must not be read as zero cost.' },
      { source: 'llm-usage', host, status: 'unverified', matchedCalls: 0, unmatchedCalls: 0,
        detail: 'Additional parser of the same transcripts, not independent upstream evidence. Full-window figures need the same sessions, timestamps and final snapshots before comparison.' },
      { source: 'Provider invoice', host, status: 'unverified', matchedCalls: 0, unmatchedCalls: 0,
        detail: 'Account-wide, delayed usage. Not attributable to a session without a matching request route and time window.' },
      { source: 'Collection diagnostics', host, status: 'unverified', matchedCalls: 0, unmatchedCalls: 0,
        detail: `Canonical parse: ${evidence.canonical.diagnostics.invalid_lines ?? 0} invalid lines, ${evidence.canonical.diagnostics.unreadable_files ?? 0} unreadable files. Upstream parse: ${evidence.upstream.diagnostics.length} diagnostics. These cover the lines read in this pass, not only selected sessions.` },
    ];
    const responses = rows.length;
    // A response in the archive is stored already: an old transcript read again adds nothing.
    if (this.archive.lastN() > 0 && await this.archive.whole()) {
      const fresh: StoredResponse[] = [];
      for (const [i, row] of rows.entries()) {
        if (!this.archive.has(row)) fresh.push(row);
        if (i % 50 === 49) await setImmediate();
      }
      rows = fresh;
    }
    // One response is one row, whichever name of its machine read it: a response this session already
    // has on that day, stored under another name (an alias of the same daemon, read before it was known
    // as one), is that row, written again in place (2026-11-20: newdev and clouddev were one box, and
    // each of its responses was stored once per name).
    // With several copies stored, the one the rollup keeps (cost-rollup.ts keptCopy), so its removal of the others never takes this one.
    const stored = this.db.prepare('SELECT rowid, id, host, model, response_id responseId FROM response_usage WHERE session_id=? AND date=?');
    const pairs = new Map<string, Map<string, string>>();
    const unseen: StoredResponse[] = [];
    for (const row of rows) {
      const pair = `${row.sessionId}\0${row.date}`;
      let ids = pairs.get(pair);
      if (!ids) {
        const copies = new Map<string, { rowid: number; id: string; host: string }[]>();
        for (const r of stored.all(row.sessionId, row.date) as { rowid: number; id: string; host: string; model: string; responseId: string }[]) {
          const key = `${r.model}\0${r.responseId}`;
          copies.set(key, [...copies.get(key) ?? [], r]);
        }
        ids = new Map([...copies].map(([key, list]) => [key, this.rollup.keptCopy(list).id]));
        pairs.set(pair, ids);
        if (pairs.size % 50 === 0) await setImmediate();
      }
      const key = `${row.model}\0${row.responseId}`;
      const existing = ids.get(key);
      if (existing) row.id = existing; else { ids.set(key, row.id); unseen.push(row); }
    }
    await this.findMoved(host, unseen);
    // A re-import may move a response to another day or session: its old pair is
    // re-summed too, or the per-day sums would still count it there.
    const before = this.db.prepare('SELECT session_id sessionId, date FROM response_usage WHERE id=?');
    // The pairs whose rows this import inserted or changed: only their sums are built again. An
    // import reads from two hours before the last one ended, every half hour, so most of its rows
    // are stored already with the same values; written again, each took its page and its pair's
    // sums with it (2026-12-09: this file took 34 MiB of writes in ten minutes, its size unchanged).
    // Each such pair is owed its sums from the transaction that wrote its row until they are
    // built: an import cut off between the two (a deploy, a crash) used to be put right by the
    // next import writing the same rows again, which it no longer does.
    const oweRow = this.db.prepare('INSERT INTO usage_pairs_owed (session_id, date) VALUES (?,?)');
    const writeBatch = this.db.transaction((batch: typeof rows) => {
      // Once a batch (its rows of one pair are many), never once an import: another import may
      // pay a pair between two batches, and the later batch's rows are owed again.
      const owedHere = new Set<string>();
      const owe = (sessionId: string, date: string) => {
        const pair = `${sessionId}\0${date}`;
        if (owedHere.has(pair)) return;
        oweRow.run(sessionId, date);
        owedHere.add(pair);
      };
      for (const row of batch) {
        const old = before.get(row.id) as { sessionId: string; date: string } | undefined;
        if (Number(insert.run(row).changes) === 0) continue;
        if (old && (old.sessionId !== row.sessionId || old.date !== row.date)) owe(old.sessionId, old.date);
        owe(row.sessionId, row.date);
      }
    });
    for (let index = 0; index < rows.length; index += 100) {
      writeBatch(rows.slice(index, index + 100));
      await setImmediate();
    }
    await this.payOwed();
    return { host, responses, verified: matched, unverified: responses - matched, checks };
  }

  /**
   * Builds the sums of every pair owed, those an earlier import left too. Paid up to the last one read here: a pair another
   * host's import owes while these sums are built (its rows may not be in them) stays owed, and so does one whose archived
   * rows cannot be read now.
   */
  async payOwed(): Promise<void> {
    const owed = this.db.prepare('SELECT seq, session_id sessionId, date FROM usage_pairs_owed ORDER BY seq').all() as { seq: number; sessionId: string; date: string }[];
    if (!owed.length) return;
    const pairs = new Map(owed.map(p => [`${p.sessionId}\0${p.date}`, { sessionId: p.sessionId, date: p.date }]));
    const later = await this.rollup.refreshPairs([...pairs.values()]);
    if (later.length === pairs.size) return;
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM usage_pairs_owed WHERE seq <= ?').run(owed[owed.length - 1]!.seq);
      for (const p of later) this.owe(p.sessionId, p.date);
    })();
  }
  owe(sessionId: string, date: string): void { this.db.prepare('INSERT INTO usage_pairs_owed (session_id, date) VALUES (?,?)').run(sessionId, date); }

  /**
   * Rows of an import that no stored row of their session and day is, but that may be stored all the
   * same: a response whose time, day or session changed since takes its stored row's id, so it is moved,
   * never counted twice. A response's time is its earliest copy's (usage-scan-core.ts ownerBefore), so it
   * moves back when an earlier copy turns up, and forward when the transcript of the first one is deleted
   * and a fork's later copy is left.
   *
   *  - a row stored before 2026-12-22 has the digest as its id: one lookup by the key;
   *  - a row stored since at the same time has the id it gets now;
   *  - one stored since at another time is found by its digest among all the ids that begin with a time:
   *    one read of that part of the id index, off the loop (0.2 s for a million), for each import that
   *    has a response not stored yet. Nothing is written for it.
   *
   * An older build does not know these ids: a response that moved while one ran again is stored by it a
   * second time.
   */
  private async findMoved(host: string, rows: readonly StoredResponse[]): Promise<void> {
    const byId = this.db.prepare('SELECT 1 FROM response_usage WHERE id=?');
    const unknown = new Map<string, StoredResponse[]>();
    for (const [i, row] of rows.entries()) {
      const digest = responseDigest(host, row.model, row.responseId);
      const key = digest.slice(0, ID_DIGEST);
      const same = unknown.get(key);
      if (same) { row.id = same[0]!.id; same.push(row); }
      else if (byId.get(digest)) row.id = digest;
      else if (!byId.get(row.id)) unknown.set(key, [row]);
      if (i % 100 === 99) await setImmediate();
    }
    if (!unknown.size) return;
    const [found] = await readOffThread(this.db, [{
      sql: `SELECT id FROM response_usage WHERE id >= 't' AND id < 'u' AND substr(id, ${ID_TIME.length + 1}) IN (SELECT value FROM json_each(?))`,
      args: [JSON.stringify([...unknown.keys()])],
    }]);
    for (const { id } of (found ?? []) as { id: string }[]) for (const row of unknown.get(id.slice(ID_TIME.length))!) row.id = id;
  }

  /** A name no longer read on its own (another name of a machine read under the machine's): its collection mark goes. */
  forgetHost(host: string): void {
    this.db.prepare('DELETE FROM usage_checks WHERE host=?').run(host);
  }

  finishHost(host: string, until: string, checks: SourceCheck[]) {
    this.db.prepare('INSERT OR REPLACE INTO usage_checks VALUES (?,?,?)').run(host, until, JSON.stringify(checks));
  }

  private async legacyCoverage(reader: UsageReader, filter: UsageFilter): Promise<{ source: string; model: string; calls: number }[]> {
    if (!await reader.get("SELECT name FROM sqlite_master WHERE type='table' AND name='usage'", [])) return [];
    const clauses = ['1=1']; const args: string[] = [];
    if (filter.startDate) { clauses.push("date(timestamp, 'localtime') >= ?"); args.push(filter.startDate); }
    if (filter.endDate) { clauses.push("date(timestamp, 'localtime') <= ?"); args.push(filter.endDate); }
    if (filter.source) { clauses.push('source = ?'); args.push(filter.source); }
    if (filter.model) { clauses.push('model = ?'); args.push(filter.model); }
    if (filter.agentId) { clauses.push('agent_id = ?'); args.push(filter.agentId); }
    return await reader.all(`SELECT source, model, COUNT(*) calls FROM usage WHERE ${clauses.join(' AND ')} GROUP BY source, model`, args) as { source: string; model: string; calls: number }[];
  }

  /** This store's own connection as a reader (tests, and when no worker can be started); one beside it, read only, for the archive's view. */
  ownReader(): UsageReader {
    const view = this.archive.viewSql();
    if (view.length && this.wholeReader && this.wholeView !== view[0]) { this.wholeReader.close(); this.wholeReader = undefined; }
    if (view.length && !this.wholeReader) {
      const db = new Database(this.dbPath, { readonly: true });
      try { for (const sql of [TEMP_ON_DISK, ...view]) db.exec(sql); } catch (err) { db.close(); throw err; }
      this.wholeReader = db; this.wholeView = view[0];
    }
    const db = view.length ? this.wholeReader! : this.db;
    return {
      get: async (sql, args) => db.prepare(sql).get(...(args as never[])) as Record<string, unknown> | undefined,
      all: async (sql, args) => db.prepare(sql).all(...(args as never[])) as Record<string, unknown>[],
    };
  }

  /** Each host's last collected time ('' when it never finished a pass). */
  countedUntil(): { host: string; until: string }[] {
    return this.db.prepare('SELECT host, until FROM usage_checks ORDER BY host').all() as { host: string; until: string }[];
  }

  /** The stored source checks, for the page's collapsed "How this is counted". */
  sourceChecks(): SourceCheck[] {
    return (this.db.prepare('SELECT checks FROM usage_checks').all() as { checks: string }[]).flatMap(r => JSON.parse(r.checks) as SourceCheck[]);
  }

  /**
   * A pass on `host` failed: the checks of its last finished pass stay as they were (what was
   * verified then is still true of what it counted), and one 'Host collection' row beside them
   * says it could not be read now, and when. The next finished pass replaces them all.
   */
  markHostUnavailable(host: string, detail: string, now = new Date()) {
    const previous = this.db.prepare('SELECT until, checks FROM usage_checks WHERE host=?').get(host) as { until: string; checks: string } | undefined;
    let kept: SourceCheck[] = [];
    try { kept = (JSON.parse(previous?.checks ?? '[]') as SourceCheck[]).filter(c => c.source !== 'Host collection'); } catch { /* unreadable: start over */ }
    const when = now.toISOString();
    const failure: SourceCheck = { source: 'Host collection', host, status: 'unverified', matchedCalls: 0, unmatchedCalls: 0, failedAt: when,
      detail: kept.length ? `Could not be read at ${when}: ${clause(detail)}. The checks shown are from its last finished pass.` : detail };
    this.db.prepare('INSERT OR REPLACE INTO usage_checks VALUES (?,?,?)').run(host, previous?.until ?? '', JSON.stringify([...kept, failure]));
  }

  /** True when a filter reaches days that are in the archive. */
  async readsArchive(filter: UsageFilter): Promise<boolean> {
    return this.archive.lastN() > 0 && (!filter.startDate || filter.startDate <= this.archive.through()) && await this.archive.whole() && this.archive.viewSql().length > 0;
  }

  /**
   * Every aggregate under one filter. Each one scans the per-response table (2.4 M rows, 2.2 GB on
   * the Mac, 2026-11-20): `reader` is a worker's connection (collection.ts usageReader), so none of it
   * runs on the loop thread, and `parts` names the aggregates a caller reads (the summary total
   * always runs). /api/usage/summary built four whole overviews on the loop thread: 13 s of CPU,
   * a 24 s stall.
   */
  async getOverview(filter: UsageFilter, limit = 100, opts: { reader?: () => UsageReader | undefined; parts?: readonly OverviewPart[] } = {}) {
    const old = await this.readsArchive(filter);
    const read = await this.readOverview(old, filter, limit, opts);
    // Rows it read from usage.sqlite alone may have moved to the archive between two of its reads: then again, from both files.
    return !old && await this.readsArchive(filter) ? this.readOverview(true, filter, limit, opts) : read;
  }
  private async readOverview(old: boolean, filter: UsageFilter, limit: number, opts: { reader?: () => UsageReader | undefined; parts?: readonly OverviewPart[] }) {
    const reader = opts.reader?.() ?? this.ownReader();
    const wants = (part: OverviewPart) => !opts.parts || opts.parts.includes(part);
    const clauses: string[] = []; const args: string[] = [];
    for (const [field, value, op] of [
      ['date', filter.startDate, '>='], ['date', filter.endDate, '<='], ['source', filter.source, '='],
      ['model', filter.model, '='], ['agent_id', filter.agentId, '='],
    ]) if (value) { clauses.push(`${field} ${op} ?`); args.push(value); }
    clauses.push(BILLED_DAY_RESPONSE_CLAUSE); // a day an imported bill covers is already in the bill
    const where = `WHERE ${clauses.join(' AND ')}`;
    const verified = `verification='verified' AND pricing_version='${PRICING_VERSION}'`;
    // The view over both files, which every reader made first (`viewSql`).
    const responses = old ? 'all_responses AS response_usage' : 'response_usage';
    const total = await reader.get(`SELECT COUNT(*) calls, SUM(CASE WHEN ${verified} THEN 1 ELSE 0 END) verified,
      SUM(CASE WHEN ${verified} THEN estimate_usd ELSE 0 END) cost,
      SUM(input_tokens) input, SUM(output_tokens) output, SUM(cache_read_tokens) read,
      SUM(cache_creation_tokens) writes,
      SUM(CASE WHEN input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_creation_tokens IS NULL THEN 1 ELSE 0 END) unknown,
      SUM(CASE WHEN source='session' AND (${verified}) THEN estimate_usd ELSE 0 END) session
      FROM ${responses} ${where}`, args) as Record<string, number | null>;
    const group = async (field: string) => (await reader.all(`SELECT ${field} name, COUNT(*) calls,
      SUM(CASE WHEN ${verified} THEN estimate_usd ELSE 0 END) cost,
      SUM(CASE WHEN NOT (${verified}) THEN 1 ELSE 0 END) unverified,
      SUM(input_tokens) input, SUM(output_tokens) output, SUM(cache_read_tokens) read,
      SUM(cache_creation_tokens) writes,
      SUM(CASE WHEN input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_creation_tokens IS NULL THEN 1 ELSE 0 END) unknown FROM ${responses} ${where}
      GROUP BY ${field} ORDER BY cost DESC`, args)).map(raw => {
      const r = raw as Record<string, string | number | null>;
      return { name: r.name ?? 'Unknown', cost_usd: Number(r.cost ?? 0), input_tokens: Number(r.input ?? 0), output_tokens: Number(r.output ?? 0),
        cache_read_tokens: Number(r.read ?? 0), cache_creation_tokens: Number(r.writes ?? 0), api_calls: Number(r.calls),
        token_counts_complete: !r.unknown, verified_calls: Number(r.calls) - Number(r.unverified), unverified_calls: Number(r.unverified), percentage: total.cost ? Number(r.cost) / total.cost * 100 : 0 };
    });
    const recent = !wants('recent') ? [] : (await reader.all(`SELECT * FROM ${responses} ${where} ORDER BY timestamp DESC LIMIT ?`, [...args, limit])).map(raw => {
      const r = raw as Record<string, string | number | null>;
      return { id: r.id, timestamp: r.timestamp, date: r.date, source: r.source, model: r.model,
        input_tokens: r.input_tokens === null ? null : Number(r.input_tokens), output_tokens: r.output_tokens === null ? null : Number(r.output_tokens),
        cache_read_input_tokens: r.cache_read_tokens === null ? null : Number(r.cache_read_tokens),
        cache_creation_input_tokens: r.cache_creation_tokens === null ? null : Number(r.cache_creation_tokens),
        cost_usd: r.verification === 'verified' && r.pricing_version === PRICING_VERSION ? Number(r.estimate_usd) : null,
        verification: r.pricing_version === PRICING_VERSION ? r.verification : 'unpriced', sessionId: r.session_id, taskId: r.task_id, agentId: r.agent_id,
        taskTitle: r.title, project: r.project, host: r.host };
    });
    const sessions = !wants('sessions') ? [] : await reader.all(`SELECT session_id sessionId, MAX(title) title, MAX(task_id) taskId, MAX(project) project, MAX(host) host,
      COUNT(*) calls, SUM(CASE WHEN ${verified} THEN estimate_usd ELSE 0 END) cost,
      SUM(CASE WHEN NOT (${verified}) THEN 1 ELSE 0 END) unverified FROM ${responses} ${where}
      GROUP BY session_id ORDER BY cost DESC LIMIT 100`, args);
    const checksRows = await reader.all('SELECT * FROM usage_checks', []) as { host: string; until: string; checks: string }[];
    const bounds = await reader.get(`SELECT MIN(date) min, MAX(date) max FROM ${responses}`, []);
    const legacy = await this.legacyCoverage(reader, filter);
    const daily = wants('daily') ? (await group('date')).filter(r => r.verified_calls > 0).map(r => ({ ...r, date: r.name })).sort((a, b) => String(a.date).localeCompare(String(b.date))) : [];
    const bySource = wants('bySource') ? await group('source') : [];
    const byModel = wants('byModel') ? await group('model') : [];
    const byAgent = wants('byAgent') ? await group('agent_id') : [];
    const legacyCalls = legacy.reduce((sum, row) => sum + row.calls, 0);
    const helperChecks: SourceCheck[] = legacy.map(row => ({ source: row.source, host: 'Application', status: 'unverified',
      matchedCalls: 0, unmatchedCalls: row.calls, detail: `${row.model}: legacy turn records are retained for audit, not added to response counts or cost. They may overlap verified calls; their own amounts remain unverified.` }));
    return {
      summary: { total_cost: Number(total.cost ?? 0), session_cost: Number(total.session ?? 0), api_calls: Number(total.calls ?? 0),
        input_tokens: Number(total.input ?? 0), output_tokens: Number(total.output ?? 0), cache_read_tokens: Number(total.read ?? 0),
        cache_creation_tokens: Number(total.writes ?? 0), token_counts_complete: !total.unknown, verified_calls: Number(total.verified ?? 0),
        unverified_calls: Number(total.calls ?? 0) - Number(total.verified ?? 0), legacy_records: legacyCalls },
      daily, bySource, byModel, byAgent,
      recent, sessions, dateBounds: bounds, accuracy: {
        timezone: this.timezone, pricingVersion: PRICING_VERSION, until: checksRows.some(r => !r.until) ? null : checksRows.map(r => r.until).sort()[0] ?? null,
        checks: [...checksRows.flatMap(r => JSON.parse(r.checks) as SourceCheck[]), ...helperChecks],
        status: total.calls && total.verified === total.calls && !legacyCalls ? 'verified' : 'partial',
        note: 'Verified token estimates only. Unmatched calls are not included in cost. This is not an invoice. Source checks cover the collection window, not the display filters.',
      },
    };
  }

  close() { this.wholeReader?.close(); this.archive.close(); this.db.close(); }
}
