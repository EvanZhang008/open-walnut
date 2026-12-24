/**
 * The host usage scan's file index: where each transcript was read to, and what
 * its recent responses folded into, so the next scan reads only the bytes the
 * files gained instead of every transcript on the host (24 GB on a busy Mac).
 *
 * Claude Code transcripts are append-only JSONL, so a file's state at a line
 * boundary plus its new lines is the same fold as reading it whole. A file
 * counts as unchanged only when its device, inode, size and ctime all match (a
 * write of any kind moves ctime, and a copy cannot set it); a changed file is
 * read from where it was left when its first bytes and the 1 KB before that
 * point are still the same, and from the start otherwise (rewritten, truncated,
 * replaced). Its modification time is never trusted.
 *
 * The index keeps the per-file fold of every response from the horizon on (two
 * days), plus an 8-byte hash of every response a file wrote before it: the
 * full scan's owner is a response's EARLIEST copy, so a copy written today of
 * a response from last week (a fork re-stamping its history) must still read
 * as history, not as a new call. An answer is always the WHOLE window asked for, decided across
 * all files with the full scan's owner rules (usage-scan-core.ts). So the
 * index is only a read cache: what Walnut has confirmed is the window start it
 * asks from (its last finished pass), and a pass it never imported is simply
 * answered again. A window reaching past the horizon rebuilds the index with
 * its fold kept from the window's start; one older than a week, or with no
 * start, takes the full scan.
 */
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setImmediate } from 'node:timers/promises';
import {
  scanCanonicalUsage, scanFold as F,
  type CanonicalScanResult, type CanonicalUsageRecord, type CanonicalUsageScanOptions,
  type ScanGroup, type ScanLogFile, type ScanOwner, type ScanSnapshot, type UsageScanDiagnostics,
} from './usage-scan-core.js';

/** How far back the index keeps folded responses; an older window takes the full scan. */
export const INDEX_HORIZON_MS = 2 * 86_400_000;
/** A window must start this long after the horizon (a response's lines span minutes, never this). */
export const INDEX_MARGIN_MS = 60 * 60_000;
/** A window older than this is answered by the full scan instead of a deeper index. */
export const INDEX_DEEPEST_MS = 7 * 86_400_000;
/** 2: the file may end in batches added by later scans (below); 1 was always one whole write. */
const INDEX_VERSION = 3;
/**
 * A save adds to the file while it stays under this many times its last whole write (plus
 * growSlackBytes); past it, one whole write. Every scan reads the file whole, so its dead lines
 * cost each of them.
 */
const INDEX_GROW_FACTOR = 1.5;
let growSlackBytes = 1 << 20;
/** Tests only: the slack a small index may grow by before it is written whole (undefined: the default). */
export function _setIndexGrowSlackForTesting(bytes?: number): void { growSlackBytes = bytes ?? 1 << 20; }
const HEAD_BYTES = 256;
const MARK_BYTES = 1024;

interface IndexEntry {
  file: ScanLogFile;
  dev: number; ino: number; size: number; ctimeMs: number;
  /** Bytes folded so far: always just after a newline. */
  offset: number;
  /** Candidate rows folded so far (the fold's line numbers continue from here). */
  line: number;
  /** Hex of the first bytes, and a hash of the MARK_BYTES before `offset`. */
  head: string; mark: string;
  /** Per-response fold of this file, responses from the horizon on. */
  snapshots: Map<string, ScanSnapshot>;
  /** keyHash of each response this file holds a line of from before the horizon. */
  old: Buffer;
}

/**
 * What a loaded index's file held, so the next save adds only what changed.
 *
 * Why (2026-12-10): a host with 52 MB of index wrote all of it at every scan (every 30 minutes and
 * at every server start), where a scan changes the few transcripts that grew.
 */
interface IndexFileState {
  /** The file's length up to its last finished batch. */
  bytes: number;
  /** The length of its first batch: what a whole write came to. */
  wholeBytes: number;
  /** The transcripts it holds an entry of. */
  paths: ReadonlySet<string>;
  /** False for a file an older version wrote, and when bytes follow the last finished batch (a save that died): the next save writes the file whole. */
  whole: boolean;
}

/** What a scan added to a loaded entry: the responses its new lines touched, and where the hashes it added begin. */
interface EntryGrowth { touched: Set<string>; oldFrom: number }

/**
 * `unchanged`: the paths whose entry is still the one the file holds (the transcript was not written
 * since): a save leaves them alone. `grown`: the ones whose entry is the file's plus the lines the
 * transcript gained: a save writes only that growth (2026-12-24: one line held a transcript's whole
 * fold, up to 2 MB, so each scan wrote 10 MB for the twenty conversations that were running).
 */
export interface UsageScanIndex { horizon: number; entries: Map<string, IndexEntry>; stored?: IndexFileState; unchanged?: Set<string>; grown?: Map<string, EntryGrowth> }

export interface IndexedScanStats {
  /** incremental: from the index; rebuilt: index made fresh; full: window past the horizon. */
  mode: 'incremental' | 'rebuilt' | 'full';
  files: number; filesRead: number; filesUnchanged: number; filesReread: number;
  bytesRead: number; ms: number;
  /** Bytes this scan's save put in the index file: 0 when no transcript's entry changed. */
  indexBytesWritten?: number;
}

/** The disk-write ledger of the process the scan runs in: a file written whole, and an append that opens and closes it. */
export interface DiskNotes { noteWrite?: (file: string, bytes: number) => void; noteAppend?: (file: string, bytes: number) => void }

type Pause = () => Promise<void> | undefined;

/** The index file for one projects dir inside `dir`. */
export function usageIndexPath(dir: string, projectsDir: string): string {
  return path.join(dir, `${createHash('sha1').update(path.resolve(projectsDir)).digest('hex').slice(0, 16)}.jsonl`);
}

// ── persistence (JSON lines, read and written with yields: the file can be tens of MB) ──

type StoredSnapshot = [string, string, string, number, number, string, number, ScanSnapshot['counters'],
  ScanSnapshot['pricingContext'] | null, number | null, 0 | 1, 0 | 1, number];

function storeSnapshot(key: string, s: ScanSnapshot): StoredSnapshot {
  return [key, s.responseId, s.model, s.time, s.line, s.sourceSessionId, s.sourceRank, s.counters,
    s.pricingContext ?? null, s.maxOutput ?? null, s.final ? 1 : 0, s.finalUsage ? 1 : 0, s.lines];
}

function loadSnapshot(file: ScanLogFile, r: StoredSnapshot): ScanSnapshot {
  return { file, responseId: r[1], model: r[2], time: r[3], line: r[4], sourceSessionId: r[5], sourceRank: r[6],
    counters: r[7], ...(r[8] ? { pricingContext: r[8] } : {}), maxOutput: r[9] ?? undefined,
    final: r[10] === 1, finalUsage: r[11] === 1, lines: r[12] };
}

let entryLinesMade = 0;
/** Tests: how many entry lines were serialized (a save makes only those of the transcripts that changed). */
export function _entryLinesMadeForTesting(): number { return entryLinesMade; }

/** A transcript's whole entry (`p`), or with `grew` only what was added to the one the file holds (`g`). */
function entryLine(e: IndexEntry, grew?: EntryGrowth): string {
  entryLinesMade++;
  const at = { z: e.size, c: e.ctimeMs, o: e.offset, l: e.line, h: e.head, m: e.mark };
  const old = grew ? e.old.subarray(grew.oldFrom) : e.old;
  const rows = grew ? [...grew.touched].map((key): [string, ScanSnapshot] => [key, e.snapshots.get(key)!]) : [...e.snapshots];
  return JSON.stringify({
    ...(grew ? { g: e.file.path } : { p: e.file.path, s: e.file.sessionId, ...(e.file.agentId ? { a: e.file.agentId } : {}), d: e.dev, i: e.ino }),
    ...at, ...(old.length ? { x: old.toString('base64') } : {}), r: rows.map(([key, s]) => storeSnapshot(key, s)) });
}

/**
 * The file: a header line, then batches. A batch is entry lines (`p`: one transcript's entry, the
 * later line of a path wins), growth lines (`g`: what a transcript's entry gained since its line
 * before), lines `{gone: path}` (a transcript no longer there) and one closing line `{end: horizon}`;
 * it counts only once its closing line is there, so a save that died part way is not read. The
 * horizon is the highest any batch closed with: what is older is folded into `old` as the file is
 * read, so no line is written again only because time passed. An entry is folded to the horizon the
 * batch before closed with before its growth is applied, as the scan that wrote the growth had it: a
 * response already history stays so when a later line carries its id with a newer time. A version 2 file has no growth lines;
 * a version 1 file is the header and its entry lines, written whole.
 */
export async function loadUsageIndex(indexPath: string, projectsDir: string): Promise<UsageScanIndex | undefined> {
  let header: { v?: number; root?: string; horizon?: number } | undefined;
  const entries = new Map<string, IndexEntry>();
  let horizon = NaN;
  let read = 0, bytes = 0, wholeBytes = 0;
  type Row = Record<string, unknown>;
  const place = (row: Row) => ({ size: row.z as number, ctimeMs: row.c as number, offset: row.o as number,
    line: row.l as number, head: row.h as string, mark: row.m as string });
  const hashes = (row: Row) => Buffer.from((row.x as string | undefined) ?? '', 'base64');
  // Each line becomes its entry as it is read, between the loop's yields: a file of 29,000 lines
  // taken in one go at its closing line held the event loop for half a second.
  const make = (row: Row): (() => void) => {
    if (typeof row.gone === 'string') { const gone = row.gone; return () => { entries.delete(gone); }; }
    const rows = row.r as StoredSnapshot[];
    if (typeof row.g === 'string') {
      const path_ = row.g;
      return () => {
        const entry = entries.get(path_);
        // Growth of an entry the file does not hold: not a file this module wrote.
        if (!entry) throw new Error('usage index growth without its entry');
        pruneEntry(entry, horizon);
        Object.assign(entry, place(row));
        if (row.x) entry.old = Buffer.concat([entry.old, hashes(row)]);
        for (const r of rows) entry.snapshots.set(r[0], loadSnapshot(entry.file, r));
      };
    }
    const file: ScanLogFile = { path: row.p as string, sessionId: row.s as string, ...(row.a ? { agentId: row.a as string } : {}) };
    const entry: IndexEntry = { file, dev: row.d as number, ino: row.i as number, ...place(row), old: hashes(row),
      snapshots: new Map(rows.map(r => [r[0], loadSnapshot(file, r)])) };
    return () => { entries.set(file.path, entry); };
  };
  // The first batch is the whole write the file began as: it landed by rename, so its lines go
  // straight in (and a file that never closes it is not read at all). A later batch is one scan's
  // changed transcripts: held until its closing line, so a save that died part way is not read.
  let first = true;
  let held: (() => void)[] = [];
  const input = createReadStream(indexPath, { encoding: 'utf8' });
  try {
    const lines = createInterface({ input, crlfDelay: Infinity });
    let n = 0;
    for await (const line of lines) {
      if (++n % 200 === 0) await setImmediate();
      read += Buffer.byteLength(line) + 1;
      if (!line) continue;
      let row: Row;
      try { row = JSON.parse(line); } catch (err) {
        // A version 1 file is whole or unusable; in a later one only a batch that never closed can be torn.
        if (!header || header.v === 1) throw err;
        break;
      }
      if (!header) {
        header = row;
        if (![1, 2, INDEX_VERSION].includes(header?.v ?? 0) || header!.root !== path.resolve(projectsDir)) return undefined;
        if (typeof header!.horizon !== 'number') return undefined;
        horizon = header!.horizon;
        bytes = read;
        continue;
      }
      if (header.v === 1) { make(row)(); bytes = read; continue; }
      if (typeof row.end === 'number') {
        for (const [i, apply] of held.entries()) {
          if (i % 50 === 49) await setImmediate();
          apply();
        }
        held = [];
        if (first) wholeBytes = read;
        first = false;
        horizon = Math.max(horizon, row.end);
        bytes = read;
        continue;
      }
      if (first) make(row)();
      else held.push(make(row));
    }
  } catch { return undefined; } finally { input.destroy(); }
  if (!header) return undefined;
  // A whole write that never closed is not a file this module wrote to the end.
  if (header.v !== 1 && first) return undefined;
  // A last line without its newline was counted with one: the file's own length says what follows the last batch.
  const size = (await stat(indexPath).catch(() => null))?.size ?? -1;
  const index: UsageScanIndex = { horizon, entries,
    stored: { bytes, wholeBytes, paths: new Set(entries.keys()), whole: header.v === INDEX_VERSION && size === bytes } };
  await prune(index, horizon);
  return index;
}

async function writeIndexWhole(indexPath: string, projectsDir: string, index: UsageScanIndex, notes?: DiskNotes): Promise<number> {
  const temp = `${indexPath}.${process.pid}.tmp`;
  const handle = await open(temp, 'w', 0o600);
  let written = false;
  try {
    let buffer = JSON.stringify({ v: INDEX_VERSION, root: path.resolve(projectsDir), horizon: index.horizon }) + '\n';
    for (const e of index.entries.values()) {
      buffer += entryLine(e) + '\n';
      if (buffer.length > 1 << 20) { await handle.write(buffer); buffer = ''; await setImmediate(); }
    }
    buffer += JSON.stringify({ end: index.horizon }) + '\n';
    await handle.write(buffer);
    await handle.close();
    await rename(temp, indexPath);
    written = true;
    const bytes = (await stat(indexPath).catch(() => null))?.size ?? 0;
    notes?.noteWrite?.(indexPath, bytes);
    return bytes;
  } finally {
    if (!written) { await handle.close().catch(() => {}); await rm(temp, { force: true }); }
  }
}

/**
 * Saves `index` with nothing older than `horizon`. With `stored` (what the file held when the index
 * was loaded from it, the file not written by anyone since), only what changed is added to its end,
 * as one batch; a scan that changed nothing writes nothing. The file is written whole when there is
 * no `stored`, when it was written meanwhile or ends in a torn batch, when half of it changed, and
 * once it would pass INDEX_GROW_FACTOR times its last whole write. Returns the bytes written.
 */
export async function saveUsageIndex(indexPath: string, projectsDir: string, index: UsageScanIndex, horizon: number,
  stored?: IndexFileState, notes?: DiskNotes): Promise<number> {
  await mkdir(path.dirname(indexPath), { recursive: true });
  const whole = async (): Promise<number> => {
    await prune(index, horizon);
    return writeIndexWhole(indexPath, projectsDir, index, notes);
  };
  if (!stored || !stored.whole) return whole();
  if (((await stat(indexPath).catch(() => null))?.size ?? -1) !== stored.bytes) return whole();
  let addBytes = 0, n = 0;
  const add: string[] = [];
  const put = (line: string): void => { add.push(line); addBytes += Buffer.byteLength(line) + 1; };
  for (const [path_, e] of index.entries) {
    if (++n % 200 === 0) await setImmediate();
    if (index.unchanged?.has(path_)) continue;
    put(entryLine(e, index.grown?.get(path_)));
    // Half of the index changed (a rebuild): no batch is worth holding in memory. Measured against the
    // whole file: against the entries passed so far, one running conversation near the start of the
    // list was already "half", and most scans wrote all 80 MB (2026-12-24: 35 of 49 in a morning).
    if (addBytes > growSlackBytes && addBytes > stored.wholeBytes / 2) return whole();
  }
  for (const gone of stored.paths) if (!index.entries.has(gone)) put(JSON.stringify({ gone }));
  // Nothing differs: the file's lines are still the index.
  if (add.length === 0) return 0;
  const end = JSON.stringify({ end: Math.max(index.horizon, horizon) });
  addBytes += Buffer.byteLength(end) + 1;
  if (stored.bytes + addBytes > INDEX_GROW_FACTOR * stored.wholeBytes + growSlackBytes) return whole();
  const handle = await open(indexPath, 'a', 0o600);
  try {
    let buffer = '';
    for (const line of add) {
      buffer += line + '\n';
      if (buffer.length > 1 << 20) { await handle.write(buffer); buffer = ''; await setImmediate(); }
    }
    await handle.write(buffer + end + '\n');
  } finally { await handle.close().catch(() => {}); }
  notes?.noteAppend?.(indexPath, addBytes);
  return addBytes;
}

// ── reading one file from where the index left it ──

function hash(buf: Buffer): string { return createHash('sha1').update(buf).digest('hex'); }
/** The same transcript as the loaded entry names (its line holds path, session and agent). */
const sameFile = (a: ScanLogFile, b: ScanLogFile): boolean => a.path === b.path && a.sessionId === b.sessionId && a.agentId === b.agentId;
const keyBytes = (key: string): Buffer => createHash('sha1').update(key).digest().subarray(0, 8);

async function readAt(handle: FileHandle, start: number, length: number, stats: IndexedScanStats): Promise<Buffer> {
  const buf = Buffer.alloc(Math.max(0, length));
  if (buf.length) await handle.read(buf, 0, buf.length, start);
  stats.bytesRead += buf.length;
  return buf;
}

/** Folds one row in; the key of the response it touched, undefined for one from before `keepFrom` (its hash goes to `old`). */
function foldRow(snapshots: Map<string, ScanSnapshot>, old: Buffer[], file: ScanLogFile, line: number, row: Record<string, unknown>,
  keepFrom: number, diag: UsageScanDiagnostics): string | undefined {
  const identity = F.responseIdentity(row, diag);
  if (!identity) return undefined;
  const { key, id, model, time, message } = identity;
  if (time < keepFrom) { old.push(keyBytes(key)); return undefined; }
  if (F.invalidUsage(message.usage)) diag.invalid_usage++;
  let snapshot = snapshots.get(key);
  if (!snapshot) {
    snapshot = { file, responseId: id, model, time, line, ...F.sourceOwner(row, file), counters: {}, maxOutput: undefined, final: false, finalUsage: false, lines: 0 };
    snapshots.set(key, snapshot);
  } else {
    diag.duplicate_usage_lines++;
    const candidate = { file, time, line, ...F.sourceOwner(row, file) };
    if (F.ownerBefore(candidate, snapshot)) Object.assign(snapshot, candidate);
  }
  F.updateUsage(snapshot, message);
  snapshot.lines++;
  return key;
}

/**
 * Brings one file's entry up to date. Returns it, plus the fold of a last line
 * still without its newline (it may be mid-write: counted in this answer, read
 * again next time, never written into the entry).
 */
async function refreshFile(prev: IndexEntry | undefined, file: ScanLogFile, keepFrom: number, diag: UsageScanDiagnostics,
  pause: Pause, stats: IndexedScanStats, chunk: Buffer): Promise<{ entry: IndexEntry; unchanged?: boolean; grew?: EntryGrowth; tail?: Map<string, ScanSnapshot>; tailOld?: Buffer } | undefined> {
  let handle: FileHandle | undefined;
  // True when the entry returned is the loaded one as it was (UsageScanIndex.unchanged).
  let unchanged = false;
  // Set when it is the loaded one plus the lines the transcript gained (UsageScanIndex.grown).
  let grew: EntryGrowth | undefined;
  try {
    handle = await open(file.path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile()) { diag.skipped_non_regular_files++; return undefined; }
    stats.files++;
    // Not st.dev: macOS gives the volume a new device number at every mount, and this index
    // outlives a reboot (stream-epoch-core.ts). The mark below still proves the bytes are the same.
    const same = prev && prev.ino === stat.ino;
    // The bytes just before where the last scan stopped: one small read per file
    // catches a rewrite inside the clock tick a size and ctime check would miss.
    const markStart = prev ? Math.max(0, prev.offset - MARK_BYTES) : 0;
    const markOk = !!same && stat.size >= prev.offset
      && hash(await readAt(handle, markStart, prev.offset - markStart, stats)) === prev.mark;
    let entry: IndexEntry;
    let rest: Buffer;
    // An archived transcript (transcript-archive.ts) never changes: read whole through gunzip
    // once, and again only when it is another file. Offsets count decompressed bytes.
    if (F.isArchivedLog(file.path)) {
      if (prev && prev.ino === stat.ino && prev.size === stat.size && prev.ctimeMs === stat.ctimeMs) {
        stats.filesUnchanged++;
        return { entry: { ...prev, file }, unchanged: sameFile(prev.file, file) };
      }
      if (prev) stats.filesReread++;
      entry = { file, dev: stat.dev, ino: stat.ino, size: stat.size, ctimeMs: stat.ctimeMs, offset: 0, line: 0, head: '', mark: '', snapshots: new Map(), old: Buffer.alloc(0) };
      stats.filesRead++;
      diag.files_scanned++;
      const old: Buffer[] = [];
      let tail = Buffer.alloc(0);
      for await (const piece of F.gunzipChunks(file.path)) {
        stats.bytesRead += piece.length;
        const buf = tail.length ? Buffer.concat([tail, piece]) : piece;
        const complete = buf.lastIndexOf(F.NEWLINE) + 1;
        for (const start of F.candidateLines(buf, complete)) {
          const wait = pause();
          if (wait) await wait;
          const row = F.parseLine(buf, start, buf.indexOf(F.NEWLINE, start), diag);
          if (row) foldRow(entry.snapshots, old, file, ++entry.line, row, keepFrom, diag);
        }
        entry.offset += complete;
        tail = Buffer.from(buf.subarray(complete));
      }
      if (tail.length && F.CANDIDATES.some(p => tail.includes(p))) {
        try {
          const row: unknown = JSON.parse(tail.toString('utf8').replace(/^\0+/, ''));
          if (F.object(row)) foldRow(entry.snapshots, old, file, ++entry.line, row, keepFrom, diag);
        } catch { /* a torn last line, as the plain read leaves it */ }
      }
      if (old.length) entry.old = Buffer.concat([entry.old, ...old]);
      return { entry };
    }
    if (same && markOk && prev.size === stat.size && prev.ctimeMs === stat.ctimeMs) {
      // Not written since the last scan: only a last line without its newline is read again.
      stats.filesUnchanged++;
      entry = { ...prev, file };
      // Its entry stays the one loaded (a last line without its newline goes to `tail` only).
      unchanged = sameFile(prev.file, file);
      if (entry.offset === stat.size) return { entry, unchanged };
      stats.filesRead++;
      rest = await readAt(handle, entry.offset, stat.size - entry.offset, stats);
    } else {
      let resume = false;
      if (same && markOk) {
        const head = (await readAt(handle, 0, Math.min(HEAD_BYTES, stat.size), stats)).toString('hex');
        const shared = Math.min(head.length, prev.head.length);
        resume = head.slice(0, shared) === prev.head.slice(0, shared);
      }
      if (prev && !resume) stats.filesReread++;
      entry = resume && prev ? { ...prev, file, size: stat.size, ctimeMs: stat.ctimeMs }
        : { file, dev: stat.dev, ino: stat.ino, size: stat.size, ctimeMs: stat.ctimeMs, offset: 0, line: 0, head: '', mark: '', snapshots: new Map(), old: Buffer.alloc(0) };
      if (resume && prev && sameFile(prev.file, file)) grew = { touched: new Set(), oldFrom: prev.old.length };
      stats.filesRead++;
      diag.files_scanned++;
      // Fold the complete lines past the offset into the entry; keep the unterminated rest aside.
      rest = Buffer.alloc(0);
      let position = entry.offset;
      const old: Buffer[] = [];
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, F.CHUNK_BYTES, position);
        if (bytesRead === 0) break;
        position += bytesRead;
        stats.bytesRead += bytesRead;
        const buf = rest.length ? Buffer.concat([rest, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
        const complete = buf.lastIndexOf(F.NEWLINE) + 1;
        for (const start of F.candidateLines(buf, complete)) {
          const wait = pause();
          if (wait) await wait;
          const row = F.parseLine(buf, start, buf.indexOf(F.NEWLINE, start), diag);
          const key = row && foldRow(entry.snapshots, old, file, ++entry.line, row, keepFrom, diag);
          if (key) grew?.touched.add(key);
        }
        entry.offset += complete;
        rest = Buffer.from(buf.subarray(complete));
      }
      if (old.length) entry.old = Buffer.concat([entry.old, ...old]);
      entry.head = (await readAt(handle, 0, Math.min(HEAD_BYTES, entry.offset), stats)).toString('hex');
      const markStart = Math.max(0, entry.offset - MARK_BYTES);
      entry.mark = hash(await readAt(handle, markStart, entry.offset - markStart, stats));
    }
    if (!rest.length || !F.CANDIDATES.some(p => rest.includes(p))) return { entry, unchanged, grew };
    let row: unknown;
    try { row = JSON.parse(rest.toString('utf8').replace(/^\0+/, '')); } catch { return { entry, unchanged, grew }; }
    if (!F.object(row)) return { entry, unchanged, grew };
    const identity = F.responseIdentity(row, diag);
    if (!identity) return { entry, unchanged, grew };
    const tail = new Map<string, ScanSnapshot>();
    const base = entry.snapshots.get(identity.key);
    if (base) tail.set(identity.key, { ...base, counters: { ...base.counters } });
    const tailOld: Buffer[] = [];
    foldRow(tail, tailOld, file, entry.line + 1, row, keepFrom, diag);
    return tailOld.length ? { entry, unchanged, grew, tailOld: tailOld[0] } : { entry, unchanged, grew, tail };
  } catch { diag.unreadable_files++; return undefined; }
  finally { await handle?.close().catch(() => {}); }
}

// ── the scan ──

async function refreshIndex(base: UsageScanIndex | undefined, root: string, keepFrom: number, diag: UsageScanDiagnostics,
  pause: Pause, stats: IndexedScanStats) {
  const entries = new Map<string, IndexEntry>();
  const unchanged = new Set<string>();
  const grown = new Map<string, EntryGrowth>();
  const tails = new Map<string, Map<string, ScanSnapshot>>();
  const tailOld: Buffer[] = [];
  const chunk = Buffer.allocUnsafe(F.CHUNK_BYTES);
  for await (const file of F.canonicalFiles(root, diag)) {
    const done = await refreshFile(base?.entries.get(file.path), file, keepFrom, diag, pause, stats, chunk);
    if (!done) continue;
    entries.set(file.path, done.entry);
    if (done.unchanged) unchanged.add(file.path);
    if (done.grew) grown.set(file.path, done.grew);
    if (done.tail) tails.set(file.path, done.tail);
    if (done.tailOld) tailOld.push(done.tailOld);
  }
  return { index: { horizon: keepFrom, entries, unchanged, grown } as UsageScanIndex, tails, tailOld: Buffer.concat(tailOld) };
}

/** The full scan's owner and fold rules over the indexed files, for one window. */
async function answer({ index, tails, tailOld }: Awaited<ReturnType<typeof refreshIndex>>, since: number, until: number,
  selected: Set<string> | undefined, diag: UsageScanDiagnostics, pause: Pause): Promise<CanonicalUsageRecord[]> {
  const view = (entry: IndexEntry): Iterable<[string, ScanSnapshot]> => {
    const tail = tails.get(entry.file.path);
    if (!tail) return entry.snapshots;
    const merged = new Map(entry.snapshots);
    for (const [key, s] of tail) merged.set(key, s);
    return merged;
  };
  const owners = new Map<string, ScanOwner>();
  for (const entry of index.entries.values()) {
    for (const [key, s] of view(entry)) {
      const wait = pause();
      if (wait) await wait;
      const candidate: ScanOwner = { file: s.file, time: s.time, line: s.line, sourceSessionId: s.sourceSessionId, sourceRank: s.sourceRank };
      const owner = owners.get(key);
      owners.set(key, owner ? F.chooseOwner(candidate, owner, selected) : candidate);
    }
  }
  for (const [key, owner] of owners) {
    if (owner.time < since || owner.time >= until || (selected && !selected.has(owner.sourceSessionId))) owners.delete(key);
  }
  // A response with a line from before the horizon has its owner there: history, never in the window.
  const byHash = new Map<bigint, string>();
  for (const key of owners.keys()) byHash.set(keyBytes(key).readBigUInt64BE(0), key);
  const dropOld = (old: Buffer) => {
    for (let at = 0; at + 8 <= old.length && byHash.size; at += 8) {
      const key = byHash.get(old.readBigUInt64BE(at));
      if (key !== undefined) { owners.delete(key); byHash.delete(old.readBigUInt64BE(at)); }
    }
  };
  for (const entry of index.entries.values()) {
    if (!byHash.size) break;
    const wait = pause();
    if (wait) await wait;
    dropOld(entry.old);
  }
  dropOld(tailOld);
  const groups = new Map<string, ScanGroup>();
  for (const entry of index.entries.values()) {
    for (const [key, stored] of view(entry)) {
      if (!owners.has(key)) continue;
      const wait = pause();
      if (wait) await wait;
      // chooseOwner marks its pick; keep the stored fold clean for the next scan.
      const snapshot = { ...stored };
      const group = groups.get(key);
      if (!group) groups.set(key, { owner: snapshot, maxOutput: snapshot.maxOutput, ...(snapshot.finalUsage ? { finalCopy: snapshot } : {}) });
      else {
        if (snapshot.maxOutput !== undefined) group.maxOutput = Math.max(group.maxOutput ?? 0, snapshot.maxOutput);
        if (JSON.stringify(group.owner.counters) !== JSON.stringify(snapshot.counters)) diag.changed_usage_duplicates++;
        group.owner = F.chooseOwner(snapshot, group.owner, selected);
        if (F.strongerFinal(snapshot, group.finalCopy)) group.finalCopy = snapshot;
      }
    }
  }
  const records: CanonicalUsageRecord[] = [];
  for (const [key, group] of groups) {
    const owner = owners.get(key)!;
    if (group.owner.file.path !== owner.file.path || group.owner.time !== owner.time) continue;
    group.owner.ownershipUnverified ||= owner.ownershipUnverified;
    records.push(F.toRecord(group, diag));
  }
  return records;
}

function pruneEntry(entry: IndexEntry, horizon: number): void {
  const old: Buffer[] = [];
  for (const [key, s] of entry.snapshots) if (s.time < horizon) { entry.snapshots.delete(key); old.push(keyBytes(key)); }
  if (old.length) entry.old = Buffer.concat([entry.old, ...old]);
}

/** Folds every response from before `horizon` into its file's `old`. The entries' lines in the file stay as they are: reading it does the same. */
async function prune(index: UsageScanIndex, horizon: number): Promise<void> {
  let n = 0;
  for (const entry of index.entries.values()) {
    if (++n % 200 === 0) await setImmediate();
    pruneEntry(entry, horizon);
  }
  index.horizon = Math.max(index.horizon, horizon);
}

/**
 * `scanCanonicalUsage` for a whole host, answered from the file index when the
 * window starts after its horizon, and the index brought up to date. The
 * records equal the full scan's for the same files and window.
 */
export async function scanCanonicalUsageIndexed(options: CanonicalUsageScanOptions & { indexPath: string; now?: number; notes?: DiskNotes }):
  Promise<CanonicalScanResult & { scan: IndexedScanStats }> {
  const started = Date.now();
  const now = options.now ?? started;
  await F.assertRoot(options.projectsDir);
  const since = F.boundary(options.since, -Infinity), until = F.boundary(options.until, Infinity);
  if (since >= until) throw new Error('Usage since must precede until');
  const selected = options.sessionIds ? new Set(options.sessionIds) : undefined;
  const diag = F.diagnostics();
  const pause = F.yieldBudget(diag);
  const stats: IndexedScanStats = { mode: 'incremental', files: 0, filesRead: 0, filesUnchanged: 0, filesReread: 0, bytesRead: 0, ms: 0 };
  const horizon = now - INDEX_HORIZON_MS;
  const base = await loadUsageIndex(options.indexPath, options.projectsDir);
  let result: CanonicalScanResult;
  let index: UsageScanIndex;
  let stored: IndexFileState | undefined;
  if (base && since >= base.horizon + INDEX_MARGIN_MS) {
    const fresh = await refreshIndex(base, options.projectsDir, base.horizon, diag, pause, stats);
    index = fresh.index;
    stored = base.stored;
    result = { records: await answer(fresh, since, until, selected, diag, pause), diagnostics: diag, costStates: [] };
  } else if (since >= now - INDEX_DEEPEST_MS) {
    // One read of every file, its fold kept from the window's start; the save prunes it to the horizon.
    stats.mode = 'rebuilt';
    const fresh = await refreshIndex(undefined, options.projectsDir, Math.min(horizon, since - INDEX_MARGIN_MS), diag, pause, stats);
    index = fresh.index;
    result = { records: await answer(fresh, since, until, selected, diag, pause), diagnostics: diag, costStates: [] };
  } else {
    // No start, or older than a week: the full scan (it reads every file twice), then a fresh index.
    stats.mode = 'full';
    result = await scanCanonicalUsage(options);
    const fresh = await refreshIndex(undefined, options.projectsDir, horizon, F.diagnostics(), pause, stats);
    index = fresh.index;
    const total = [...index.entries.values()].reduce((n, e) => n + e.size, 0);
    stats.bytesRead += 2 * total;
  }
  stats.indexBytesWritten = await saveUsageIndex(options.indexPath, options.projectsDir, index, horizon, stored, options.notes).catch(() => 0 /* next scan rebuilds */);
  stats.ms = Date.now() - started;
  return { ...result, scan: stats };
}
