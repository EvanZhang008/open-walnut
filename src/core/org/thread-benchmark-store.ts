/**
 * What the Threads benchmark (thread-benchmark.ts) keeps, in `WALNUT_HOME/org/thread-benchmark.json`:
 * per UTC day and per node one row: the day's counts (thread-benchmark-rules.ts), the node's open
 * threads when the row was written, his complaints the reflection kept from that node's chat, and
 * the verdict. Kept DAYS_KEPT days: a closed thread is
 * deleted a week after its close, so the row is the only record of an older day.
 *
 * A row holds numbers only (a row written before 2026-12-18 may also hold `read`, a small model's
 * read of that day, with thread and message ids and its short reasons, and `audit`, the retired
 * thread check's day: kept as written, a recount too, counted in nothing); the file stays in his own Walnut home. A lost file only loses the days
 * already past (the last days are counted again from the threads). Written once per pass of the
 * clock (one write for every node it counted) and by a run-now, never on a read; of two writes of
 * one row the one counted later stays (withRows).
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { updateJsonFile } from '../../utils/fs.js';
import { readJsonFileShaped } from '../../utils/json-kept.js';
import {
  BENCH_VERDICTS, CLOSE_CLASSES, COUNT_KEYS, DAY_MS, addCounts, dayVerdict, zeroCounts, type BenchCounts, type BenchVerdict, type OpenNow,
} from './thread-benchmark-rules.js';

export const DAYS_KEPT = 90;

export interface BenchRow {
  /** When the row was last counted. */
  at: string;
  counts: BenchCounts;
  open?: OpenNow;
  /** Older rows only: the small model's read of the day, written before 2026-12-18 when the benchmark still asked one. Kept as written, counted in nothing. */
  read?: Record<string, unknown>;
  /** Older rows only: the retired thread check's day (everything it found, the repeats among them, what it saw fixed). Kept as written, counted in nothing. */
  audit?: { found: number; repeat: number; fixed: number };
  /** His complaints of that day in this node's chat that the reflection kept (pains.ts: at most 5 quotes a pain, so a lower bound). */
  complaints?: number;
  verdict: BenchVerdict;
  /** Counted after the day was over and its merges had time to land: not counted again. */
  final?: boolean;
  /** Counted days later (a node's first count, or the days a server that was off missed): a lower bound (threads closed over a week before, or past the closed ones a node keeps, were gone). */
  backfilled?: boolean;
}

export interface BenchFile { version: 1; days: Record<string, Record<string, BenchRow>> }

export const benchFilePath = (): string => path.join(WALNUT_HOME, 'org', 'thread-benchmark.json');
export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const isStr = (v: unknown): v is string => typeof v === 'string';
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** Counts as read: every number present, anything else zero. Pure. */
function normalizeCounts(raw: unknown): BenchCounts {
  const r = obj(raw) ?? {};
  const closedRaw = obj(r.closed) ?? {};
  const out = zeroCounts();
  // A count an older row lacks (`chat`, the merges by writer, `chatOpened`, `chatJoins`) reads 0.
  for (const k of COUNT_KEYS) out[k] = num(r[k]);
  for (const k of CLOSE_CLASSES) out.closed[k] = num(closedRaw[k]);
  // An older row counted the closes that quoted a request of his apart (`asked`): both are a close on his word.
  out.closed.his_word += num(closedRaw.asked);
  if (typeof r.mergeMsMedian === 'number' && Number.isFinite(r.mergeMsMedian) && r.mergeMsMedian >= 0) out.mergeMsMedian = r.mergeMsMedian;
  return out;
}

/** A row as read, or null when it has no time or counts. Pure. */
function normalizeRow(raw: unknown): BenchRow | null {
  const r = obj(raw);
  if (!r || !isStr(r.at) || !obj(r.counts)) return null;
  const counts = normalizeCounts(r.counts);
  const open = obj(r.open);
  const read = obj(r.read);
  const audit = obj(r.audit);
  return {
    at: r.at, counts,
    ...(open ? { open: { total: num(open.total), needs: num(open.needs), answered: num(open.answered), untitled: num(open.untitled), oneMessage: num(open.oneMessage), old: num(open.old) } } : {}),
    ...(read ? { read } : {}),
    ...(audit ? { audit: { found: num(audit.found), repeat: num(audit.repeat), fixed: num(audit.fixed) } } : {}),
    ...(typeof r.complaints === 'number' ? { complaints: num(r.complaints) } : {}),
    verdict: (BENCH_VERDICTS as readonly string[]).includes(r.verdict as string) ? r.verdict as BenchVerdict : dayVerdict(counts),
    ...(r.final === true ? { final: true } : {}),
    ...(r.backfilled === true ? { backfilled: true } : {}),
  };
}

/** The stored file as read: anything missing or malformed reads as empty. Pure. */
export function normalizeBench(raw: unknown): BenchFile {
  const days: BenchFile['days'] = {};
  for (const [date, nodes] of Object.entries(obj(obj(raw)?.days) ?? {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const rows: Record<string, BenchRow> = {};
    for (const [id, row] of Object.entries(obj(nodes) ?? {})) { const v = normalizeRow(row); if (v) rows[id] = v; }
    if (Object.keys(rows).length) days[date] = rows;
  }
  return { version: 1, days };
}

/** The file without the days past DAYS_KEPT. Pure. */
export function trimBench(file: BenchFile, now: number): BenchFile {
  const oldest = dayOf(now - (DAYS_KEPT - 1) * DAY_MS);
  return { version: 1, days: Object.fromEntries(Object.entries(file.days).filter(([d]) => d >= oldest)) };
}

/**
 * The file with `rows` set (per day, per node), trimmed. A row the file already holds counted later
 * than the one given stays: the clock's pass counts every node at its start and writes at its end,
 * and a run-now of one node meanwhile is the newer count. Pure.
 */
export function withRows(file: BenchFile, rows: ReadonlyArray<{ date: string; taskId: string; row: BenchRow }>, now: number): BenchFile {
  const days = { ...file.days };
  for (const { date, taskId, row } of rows) {
    const held = days[date]?.[taskId];
    if (held && held.at > row.at) continue;
    days[date] = { ...days[date], [taskId]: row };
  }
  return trimBench({ version: 1, days }, now);
}

/** The file as it is on disk, shared while unchanged: its readers never change what they get. */
export async function readBench(): Promise<BenchFile> {
  return readJsonFileShaped(benchFilePath(), null, normalizeBench).catch(() => normalizeBench(null));
}

/** One write: the rows of one pass, set under the file's lock on the file as it is then. */
export async function writeRows(rows: ReadonlyArray<{ date: string; taskId: string; row: BenchRow }>, now: number): Promise<void> {
  if (!rows.length) return;
  await updateJsonFile<unknown>(benchFilePath(), null, (raw) => withRows(normalizeBench(raw), rows, now));
}

/** What a reader gets of a day or a span: the counts summed and the verdict of the sums. */
export interface BenchTotals {
  counts: BenchCounts;
  complaints: number;
  verdict: BenchVerdict;
}

/** The totals of `rows`. Pure. */
export function totalsOf(rows: readonly BenchRow[]): BenchTotals {
  let counts = zeroCounts();
  let complaints = 0;
  for (const r of rows) {
    counts = addCounts(counts, r.counts);
    complaints += r.complaints ?? 0;
  }
  return { counts, complaints, verdict: dayVerdict(counts) };
}

export interface BenchView {
  /** Newest day first: each day's totals and its rows per node. */
  days: Array<{ date: string; totals: BenchTotals; nodes: Record<string, BenchRow> }>;
  totals: BenchTotals;
}

/** The last `days` days, of one node or of all. Pure. */
export function benchView(file: BenchFile, opts: { days: number; task?: string }, now: number): BenchView {
  const from = dayOf(now - (Math.max(1, opts.days) - 1) * DAY_MS);
  const all: BenchRow[] = [];
  const days = Object.keys(file.days).filter((d) => d >= from).sort().reverse().map((date) => {
    const nodes = Object.fromEntries(Object.entries(file.days[date]).filter(([id]) => !opts.task || id === opts.task));
    all.push(...Object.values(nodes));
    return { date, totals: totalsOf(Object.values(nodes)), nodes };
  }).filter((d) => Object.keys(d.nodes).length);
  return { days, totals: totalsOf(all) };
}
