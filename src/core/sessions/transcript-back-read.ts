/**
 * A Claude Code transcript too large to read whole (DaemonFileReader.maxReadBytes), read from its
 * end backwards until it holds everything the CLI would load: the active chain down to its root,
 * which is the latest compaction or the conversation's first line. A bounded tail read there
 * instead kept the last 4 MB of a conversation and nobody was told the rest was missing.
 *
 * One block at a time, and Claude Code's copies of its own requests (`api-request-blob`, most of a
 * long session's bytes) are dropped before they are decoded, so what is held is the conversation.
 * Every limit that ends the read early is reported (`skippedBytes`), never silent.
 */
import { computeCliLoadedChain, type TranscriptChainLine } from '../transcript-chain.js';
import type { JsonlRangeReader } from '../jsonl-window.js';

/** One transcript line as read: its text and its parse. */
export interface BackLine { raw: string; line: TranscriptChainLine & Record<string, unknown> }

export interface BackRead {
  lines: BackLine[];
  /** Bytes at the start of the file that were not read (0: the chain is whole). */
  skippedBytes: number;
}

export interface BackReadLimits {
  /** The most bytes of lines held at once. */
  keepBytes: number;
  /** The most bytes read, the dropped request copies among them. */
  readBytes: number;
  deadlineMs: number;
  /** Bytes read at a time (tests). */
  blockBytes?: number;
}

const REQUEST_COPY = Buffer.from('{"type":"api-request-blob"');
const CHUNK = 1024 * 1024;
const CHUNKS_AT_ONCE = 4;
const BACK_BLOCK_BYTES = 8 * CHUNK;
const tick = () => new Promise<void>((r) => setImmediate(r));

/** The transcript's lines in `bytes`, in order; a torn line is skipped, as the CLI skips it. */
export async function transcriptLinesOf(bytes: Buffer): Promise<BackLine[]> {
  const out: BackLine[] = [];
  let since = 0;
  for (let at = 0; at < bytes.length;) {
    const nl = bytes.indexOf(0x0a, at);
    const end = nl < 0 ? bytes.length : nl;
    const one = bytes.subarray(at, end);
    at = end + 1;
    if (one.length === 0 || one.subarray(0, REQUEST_COPY.length).equals(REQUEST_COPY)) continue;
    const raw = one.toString('utf8');
    try {
      const line = JSON.parse(raw) as BackLine['line'];
      if (line && typeof line === 'object') out.push({ raw, line });
    } catch { /* a torn line */ }
    // Parsing costs about 3 ms a MB: the loop is given back every MB or so.
    since += one.length;
    if (since >= CHUNK) { since = 0; await tick(); }
  }
  return out;
}

async function readSpan(reader: JsonlRangeReader, path: string, from: number, to: number): Promise<Buffer> {
  const starts: number[] = [];
  for (let at = from; at < to; at += CHUNK) starts.push(at);
  const parts: Buffer[] = [];
  const one = async (start: number): Promise<Buffer> => {
    const got: Buffer[] = [];
    const end = Math.min(start + CHUNK, to);
    for (let at = start; at < end;) {
      const res = await reader.readRangeBytes(path, at, end - at);
      if (!res || res.buf.length === 0) throw new Error('the transcript changed while it was read');
      got.push(res.buf);
      at += res.buf.length;
    }
    return got.length === 1 ? got[0]! : Buffer.concat(got);
  };
  for (let i = 0; i < starts.length; i += CHUNKS_AT_ONCE) {
    parts.push(...await Promise.all(starts.slice(i, i + CHUNKS_AT_ONCE).map(one)));
  }
  return Buffer.concat(parts);
}

/**
 * True when these lines, the end of a transcript, hold the whole chain the CLI would load: no line
 * on it names a parent that is not here, and what the latest compaction kept from before itself is
 * here too (without those lines the CLI's relink is skipped and they would be lost in silence).
 */
export function holdsWholeChain(lines: readonly BackLine[]): boolean {
  const byUuid = new Map<string, BackLine['line']>();
  let boundary: BackLine['line'] | undefined;
  let rooted = false;
  for (const { line } of lines) {
    if (typeof line.uuid !== 'string') continue;
    byUuid.set(line.uuid, line);
    if (line.type === 'system' && line.subtype === 'compact_boundary') boundary = line;
    if (typeof line.parentUuid !== 'string' && !line.isSidechain) rooted = true;
  }
  // No line without a parent: nothing here can be the root, so the walk below is not worth its time.
  if (!rooted) return false;
  const kept = keptByCompaction(boundary, byUuid);
  if (!kept) return false;
  const { chain, clearedToEmpty } = computeCliLoadedChain(lines.map((l) => l.line));
  // The person cleared it and wrote nothing since: the CLI would load nothing, and nothing is missing.
  if (clearedToEmpty) return true;
  // A chain with no message is a lone notice: the conversation's own end is further back.
  const speaks = chain.some((uuid) => { const type = byUuid.get(uuid)?.type; return type === 'user' || type === 'assistant'; });
  return speaks && chain.every((uuid) => kept.has(uuid) || hasParent(uuid, byUuid));
}

/** The parent `uuid` names is here, or it names none. An old transcript's `progress` line stands for its own parent, as the CLI reads it. */
function hasParent(uuid: string, byUuid: ReadonlyMap<string, BackLine['line']>): boolean {
  const seen = new Set<string>();
  for (let at = byUuid.get(uuid); ;) {
    const parent = at?.parentUuid;
    if (typeof parent !== 'string' || seen.has(parent)) return true;
    const line = byUuid.get(parent);
    if (!line) return false;
    if (line.type !== 'progress') return true;
    seen.add(parent);
    at = line;
  }
}

/** The lines the compaction kept, by uuid (their parents may be gone); null when one is not here. */
function keptByCompaction(boundary: BackLine['line'] | undefined, byUuid: ReadonlyMap<string, BackLine['line']>): Set<string> | null {
  const meta = boundary?.compactMetadata;
  const listed = meta?.preservedMessages?.uuids;
  if (listed) return listed.every((u) => byUuid.has(u)) ? new Set(listed) : null;
  const seg = meta?.preservedSegment;
  if (!seg?.headUuid || !seg.tailUuid) return new Set();
  const kept = new Set<string>();
  for (let at: string | null | undefined = seg.tailUuid; at && !kept.has(at); at = byUuid.get(at)?.parentUuid) {
    if (!byUuid.has(at)) return null;
    kept.add(at);
    if (at === seg.headUuid) return kept;
  }
  return null;
}

/** The end of the transcript at `path` (`size` bytes), back to where `holdsWholeChain`, the start, or a limit. */
export async function readChainBackwards(reader: JsonlRangeReader, path: string, size: number, limits: BackReadLimits): Promise<BackRead> {
  const until = Date.now() + limits.deadlineMs;
  const block = limits.blockBytes ?? BACK_BLOCK_BYTES;
  const blocks: BackLine[][] = [];
  let start = size;
  /** The bytes of a line that began before `start`. */
  let torn: Buffer = Buffer.alloc(0);
  let kept = 0;
  let checkAt = 1;
  while (start > 0) {
    if (kept >= limits.keepBytes || size - start >= limits.readBytes || Date.now() > until) break;
    const from = Math.max(0, start - block);
    const bytes = Buffer.concat([await readSpan(reader, path, from, start), torn]);
    start = from;
    // The block's first line began before it, unless it is the file's own.
    const cut = from === 0 ? -1 : bytes.indexOf(0x0a);
    if (from > 0 && cut < 0) { torn = bytes; continue; }
    // A copy: a view would hold the whole block.
    torn = Buffer.from(bytes.subarray(0, Math.max(0, cut)));
    const lines = await transcriptLinesOf(bytes.subarray(cut + 1));
    blocks.unshift(lines);
    for (const l of lines) kept += l.raw.length;
    // Each look walks every line held, so it is taken as they double.
    if (kept < checkAt) continue;
    checkAt = kept * 1.5;
    if (holdsWholeChain(blocks.flat())) return { lines: blocks.flat(), skippedBytes: 0 };
  }
  const lines = blocks.flat();
  // Stopped between two looks, the chain may be whole all the same.
  if (start === 0 || holdsWholeChain(lines)) return { lines, skippedBytes: 0 };
  return { lines, skippedBytes: start + torn.length };
}
