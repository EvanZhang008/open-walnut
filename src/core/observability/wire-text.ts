/**
 * How much text crossed each wire of this server, over the last WIRE_TEXT_WINDOW_MS.
 *
 * Why (2026-12-06): the Mac server's peaks (3 to 4 GB) sit in the JS engine's own
 * allocator, mostly strings not yet collected, while the files it reads as JSON
 * (json-io.ts) and the frames it sends the browser (ws traffic) move only tens of MB
 * an hour. The other sources of big strings had no meter: frames its daemon links bring
 * (each one JSON.parse'd here), frames it sends them (each one a JSON.stringify), the
 * session channel's frames, and the bodies of its HTTP answers. Each is noted here at
 * the one place it is parsed or serialized, and so is the text of the rows each SQLite read
 * hands back (`sqlite`: a statement's rows are strings built for this call), and the memory ledger's burst and sample
 * lines name the wires and labels that moved the most text.
 *
 * Units: the link wires count characters (a string's length), http-out counts bytes (its
 * content-length). Either is the size of a string this server built or parsed.
 *
 * Cheap and bounded: one map update per frame into a one-minute bucket, at most
 * MAX_LABELS labels a bucket (the rest count under `other`).
 */

import { registerBurstContext, registerMemoryHolder, registerSampleNote } from './memory-ledger.js';

export const WIRE_TEXT_WINDOW_MS = 10 * 60_000;
const BUCKET_MS = 60_000;
export const MAX_LABELS = 400;

// host-call: the answer text of each call this leader made to a host's server, by host and route
// (session-channel/leader-links.ts requestOverStream).
// channel-rec: the records of one session-channel facts frame in eight, by host and record kind,
// as they crossed (session-channel/lean-records.ts sampleRecordSizes): which records `channel-in` is.
export type Wire = 'daemon-in' | 'daemon-out' | 'channel-in' | 'channel-rec' | 'http-out' | 'sqlite' | 'host-call';

interface Tally { n: number; chars: number }
interface Bucket { start: number; by: Map<string, Tally> }
const buckets: Bucket[] = [];

/** One frame or body of `chars` characters on `wire`, under `label` (a host and a command, a route). */
export function noteWireText(wire: Wire, label: string, chars: number, now = Date.now()): void {
  if (!(chars > 0)) return;
  const start = now - (now % BUCKET_MS);
  let bucket = buckets[buckets.length - 1];
  if (!bucket || bucket.start !== start) {
    bucket = { start, by: new Map() };
    buckets.push(bucket);
    while (buckets.length > 0 && now - buckets[0]!.start > WIRE_TEXT_WINDOW_MS + BUCKET_MS) buckets.shift();
  }
  let key = `${wire} ${label}`;
  if (!bucket.by.has(key) && bucket.by.size >= MAX_LABELS) key = `${wire} other`;
  const t = bucket.by.get(key);
  if (t) { t.n += 1; t.chars += chars; } else bucket.by.set(key, { n: 1, chars });
}

export interface WireTextRow { wire: string; label: string; n: number; mb: number }

/** The wires and labels that moved the most text in the window, biggest first. */
export function wireTextTop(limit = 12, now = Date.now()): WireTextRow[] {
  const by = new Map<string, Tally>();
  for (const b of buckets) {
    if (b.start + BUCKET_MS <= now - WIRE_TEXT_WINDOW_MS) continue;
    for (const [k, t] of b.by) {
      const s = by.get(k);
      if (s) { s.n += t.n; s.chars += t.chars; } else by.set(k, { n: t.n, chars: t.chars });
    }
  }
  return [...by]
    .sort((a, b) => b[1].chars - a[1].chars)
    .slice(0, limit)
    .map(([k, t]) => {
      const at = k.indexOf(' ');
      return { wire: k.slice(0, at), label: k.slice(at + 1), n: t.n, mb: Math.round((t.chars / 1048576) * 10) / 10 };
    });
}

/** Each wire's total in the window, in MB. */
export function wireTextTotals(now = Date.now()): Record<string, number> {
  const out: Record<string, number> = {};
  for (const b of buckets) {
    if (b.start + BUCKET_MS <= now - WIRE_TEXT_WINDOW_MS) continue;
    for (const [k, t] of b.by) {
      const wire = k.slice(0, k.indexOf(' '));
      out[wire] = (out[wire] ?? 0) + t.chars;
    }
  }
  for (const k of Object.keys(out)) out[k] = Math.round((out[k]! / 1048576) * 10) / 10;
  return out;
}

/** Characters of the string (and bytes of the blob) columns of every `step`-th row, scaled up. */
export function rowTextChars(rows: readonly unknown[], step = 8): number {
  const one = (row: unknown): number => {
    if (typeof row === 'string') return row.length;
    if (row === null || typeof row !== 'object') return 0;
    if (ArrayBuffer.isView(row)) return row.byteLength;
    let n = 0;
    const add = (v: unknown): void => {
      if (typeof v === 'string') n += v.length;
      else if (v !== null && typeof v === 'object' && ArrayBuffer.isView(v)) n += v.byteLength;
    };
    if (Array.isArray(row)) for (const v of row) add(v);
    else for (const k in row as Record<string, unknown>) add((row as Record<string, unknown>)[k]);
    return n;
  };
  if (rows.length <= step * 4) { let n = 0; for (const r of rows) n += one(r); return n; }
  let n = 0;
  let seen = 0;
  for (let i = 0; i < rows.length; i += step) { n += one(rows[i]); seen++; }
  return Math.round((n / seen) * rows.length);
}

// A statement's label: its database file and the head of its SQL, kept per source text.
const sqlLabels = new Map<string, string>();
const MAX_SQL_LABELS = 2_000;
function sqlRowsLabel(source: string, file: string): string {
  const key = `${file}\u0000${source}`;
  let label = sqlLabels.get(key);
  if (label === undefined) {
    if (sqlLabels.size >= MAX_SQL_LABELS) sqlLabels.clear();
    const base = file.split(/[\\/]/).pop() ?? file;
    label = `${base} ${source.replace(/\s+/g, ' ').trim().slice(0, 80)}`;
    sqlLabels.set(key, label);
  }
  return label;
}

/**
 * Who reads the text: the first read of each statement, and one in SQL_CALLER_EVERY after it, names
 * the functions that asked and counts for the reads since the last sample. The wire meter alone names the statement: after a
 * restart on 2026-12-06 the server read 687 MB of SQLite text in seven minutes, and the statement
 * that read 101 MB (tasks by a list of ids) has callers all over the server.
 */
export const SQL_CALLER_EVERY = 16;
const MAX_SQL_CALLERS = 300;
const sqlReads = new Map<string, number>();
const sqlCallers = new Map<string, { label: string; caller: string; n: number; chars: number }>();
// The frames of the read itself (this meter, the observer, lib/sqlite.ts's statement), skipped.
const READ_FRAMES = new Set(['noteSqliteRows', 'sqlCallerOf', 'rows', 'noteRows', 'get', 'all', 'iterate', 'values', 'timed', 'Error']);
/**
 * One-line lookups with hundreds of callers, skipped too, so the frames named are who asked:
 * 2026-12-08 the Mac read 292 MB through getSessionsForTask and 424 MB through getSessionByClaudeId
 * in 31 minutes, and the meter named only the two lookups (and an anonymous frame) as the readers.
 */
const THIN_READERS = new Set(['getSessionByClaudeIdSync', 'getSessionByClaudeId', 'getSessionsForTaskSync', 'getSessionsForTask']);

function sqlCallerOf(): string {
  const names: string[] = [];
  let thin = '';
  for (const line of (new Error().stack ?? '').split('\n').slice(1)) {
    const name = /^\s*at (?:async )?([\w$.<>]+) \(/.exec(line)?.[1] ?? /^\s*at (?:async )?([\w$.<>]+)$/.exec(line)?.[1];
    if (!name) continue;
    if (names.length === 0 && READ_FRAMES.has(name.replace(/^.*\./, ''))) continue;
    if (names.length === 0 && THIN_READERS.has(name)) { thin = thin || name; continue; }
    names.push(name);
    if (names.length === 3) break;
  }
  const who = names.join('<') || '?';
  return thin ? `${thin}:${who}` : who;
}

/** The rows one SQLite read handed back (lib/sqlite.ts, through blocking-calls.ts). */
export function noteSqliteRows(source: string, file: string, rows: readonly unknown[], now = Date.now()): void {
  const chars = rowTextChars(rows);
  if (!(chars > 0)) return;
  const label = sqlRowsLabel(source, file);
  noteWireText('sqlite', label, chars, now);
  if (!sqlReads.has(label) && sqlReads.size >= MAX_SQL_LABELS) sqlReads.clear();
  const seen = (sqlReads.get(label) ?? 0) + 1;
  sqlReads.set(label, seen);
  if ((seen - 1) % SQL_CALLER_EVERY !== 0) return;
  // The first read counts for itself alone (a statement run once, the boot's whole-table read, is
  // not sixteen); each later sample stands for the reads since the one before it.
  const weight = seen === 1 ? 1 : SQL_CALLER_EVERY;
  const caller = sqlCallerOf();
  const key = `${label}\u0000${caller}`;
  const had = sqlCallers.get(key);
  if (had) { had.n += weight; had.chars += chars * weight; return; }
  if (sqlCallers.size >= MAX_SQL_CALLERS) return;
  sqlCallers.set(key, { label, caller, n: weight, chars: chars * weight });
}

/** The callers that read the most SQLite text since the start (an estimate, one read in SQL_CALLER_EVERY), biggest first. */
export function sqliteCallersTop(limit = 10): Array<{ label: string; caller: string; n: number; mb: number }> {
  return [...sqlCallers.values()].sort((a, b) => b.chars - a.chars).slice(0, limit)
    .map((r) => ({ label: r.label.slice(0, 60), caller: r.caller, n: r.n, mb: Math.round((r.chars / 1048576) * 10) / 10 }));
}

registerBurstContext('wireText', () => ({ totals: wireTextTotals(), top: wireTextTop(16), callers: sqliteCallersTop(10) }));
registerSampleNote('wireTop', () => wireTextTop(5).map((r) => `${r.wire}:${r.label}=${r.n}/${r.mb}MB`).join(' '));
registerSampleNote('sqliteCallers', () => sqliteCallersTop(6).map((r) => `${r.caller}:${r.label.slice(0, 40)}=${r.n}/${r.mb}MB`).join(' | '));

registerMemoryHolder({
  name: 'wire-text.buckets',
  // MAX_LABELS a bucket and eleven buckets: about 4,400 entries at most, well under it.
  budgetBytes: 1048576,
  read: () => {
    let entries = 0;
    for (const b of buckets) entries += b.by.size;
    return { entries: entries + sqlCallers.size, bytes: entries * 96 + sqlCallers.size * 200 };
  },
});

export function _resetWireTextForTesting(): void {
  buckets.length = 0;
  sqlLabels.clear();
  sqlReads.clear();
  sqlCallers.clear();
}
