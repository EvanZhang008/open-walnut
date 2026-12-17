/**
 * What the Threads benchmark (thread-benchmark.ts) keeps, in `WALNUT_HOME/org/thread-benchmark.json`:
 * per UTC day and per node one row: the day's counts (thread-benchmark-rules.ts), the node's open
 * threads when the row was written, the model's read of the day when one was made
 * (thread-benchmark-read.ts), what the thread check found that day, his complaints the reflection
 * kept from that node's chat, and the verdict. Kept DAYS_KEPT days: a closed thread is deleted a
 * week after its close, so the row is the only record of an older day.
 *
 * A row holds numbers, thread and message ids and the model's short reasons (its own sentences,
 * which may retell his words); the file stays in his own Walnut home. A lost file only loses the days
 * already past (the last days are counted again from the threads). Written once per pass of the
 * clock (one write for every node it counted) and by a run-now, never on a read; of two writes of
 * one row the one counted later stays (withRows).
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { updateJsonFile } from '../../utils/fs.js';
import { readJsonFileShaped } from '../../utils/json-kept.js';
import {
  BENCH_VERDICTS, CLOSE_CLASSES, DAY_MS, addCounts, dayVerdict, zeroCounts, type BenchCounts, type BenchVerdict, type OpenNow,
} from './thread-benchmark-rules.js';
import type { DayRead } from './thread-benchmark-read.js';

export const DAYS_KEPT = 90;

/**
 * The model's read of a day as kept: when, on which input (sig), and what it said. `failed`: it
 * answered and nothing of the answer could be read (an empty answer too); kept so the same input is
 * not asked again before six hours passed, and it adds nothing to the verdict or the totals. `stale`: the day's threads changed since and no new
 * answer came (no model, a failed call); kept to be seen, asked again at the next count, and it adds
 * nothing either (a thread it called a repeat may be merged since, and would count twice).
 */
export interface KeptRead extends DayRead { at: string; sig: string; failed?: boolean; stale?: boolean }

export interface BenchRow {
  /** When the row was last counted. */
  at: string;
  counts: BenchCounts;
  open?: OpenNow;
  read?: KeptRead;
  /** The thread check's day (thread-audit-store.ts): everything it found, the repeats among them, what it saw fixed. */
  audit?: { found: number; repeat: number; fixed: number };
  /** His complaints of that day in this node's chat that the reflection kept (pains.ts: at most 5 quotes a pain, so a lower bound). */
  complaints?: number;
  verdict: BenchVerdict;
  /** Counted after the day was over and its merges had time to land: not counted again. */
  final?: boolean;
  /** Counted days later (a node's first count, or the days a server that was off missed): a lower bound (threads closed over a week before, or past the closed ones a node keeps, were gone), with no model read. */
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
  for (const k of ['messages', 'chat', 'opened', 'merged', 'mergedFast', 'kept', 'keptUntitled', 'keptOneMessage', 'nodeOpened', 'nodeMerged', 'splits', 'hisMerges', 'agentMerges', 'upsetWords'] as const) out[k] = num(r[k]);
  for (const k of CLOSE_CLASSES) out.closed[k] = num(closedRaw[k]);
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
  const keptRead: KeptRead | undefined = read && isStr(read.at) && isStr(read.sig)
    ? {
      at: read.at, sig: read.sig, threads: num(read.threads), same: num(read.same), sameNew: num(read.sameNew), several: num(read.several), upsetRead: num(read.upsetRead), upset: num(read.upset), upsetThreads: num(read.upsetThreads),
      notes: Array.isArray(read.notes) ? read.notes.filter(isStr) : [],
      ...(read.failed === true ? { failed: true } : {}),
      ...(read.stale === true ? { stale: true } : {}),
    }
    : undefined;
  return {
    at: r.at, counts,
    ...(open ? { open: { total: num(open.total), needs: num(open.needs), answered: num(open.answered), untitled: num(open.untitled), oneMessage: num(open.oneMessage), old: num(open.old) } } : {}),
    ...(keptRead ? { read: keptRead } : {}),
    ...(audit ? { audit: { found: num(audit.found), repeat: num(audit.repeat), fixed: num(audit.fixed) } } : {}),
    ...(typeof r.complaints === 'number' ? { complaints: num(r.complaints) } : {}),
    verdict: (BENCH_VERDICTS as readonly string[]).includes(r.verdict as string) ? r.verdict as BenchVerdict : dayVerdict(counts, readOf({ read: keptRead })),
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

/** The read of a row that counts: none when there is none, it failed, or it is of other threads than the day holds now. Pure. */
export function readOf(row: Pick<BenchRow, 'read'>): KeptRead | undefined {
  return row.read && !row.read.failed && !row.read.stale ? row.read : undefined;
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

/** What a reader gets of a day or a span: the counts summed, the model's read summed, and the verdict of the sums. */
export interface BenchTotals {
  counts: BenchCounts;
  read: { threads: number; same: number; sameNew: number; several: number; upsetRead: number; upset: number; upsetThreads: number };
  complaints: number;
  verdict: BenchVerdict;
}

const zeroRead = (): BenchTotals['read'] => ({ threads: 0, same: 0, sameNew: 0, several: 0, upsetRead: 0, upset: 0, upsetThreads: 0 });

/** The totals of `rows`. Pure. */
export function totalsOf(rows: readonly BenchRow[]): BenchTotals {
  let counts = zeroCounts();
  const read = zeroRead();
  let complaints = 0;
  let anyRead = false;
  for (const r of rows) {
    counts = addCounts(counts, r.counts);
    complaints += r.complaints ?? 0;
    const kept = readOf(r);
    if (!kept) continue;
    anyRead = true;
    for (const k of Object.keys(read) as Array<keyof typeof read>) read[k] += kept[k];
  }
  return { counts, read, complaints, verdict: dayVerdict(counts, anyRead ? read : undefined) };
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
