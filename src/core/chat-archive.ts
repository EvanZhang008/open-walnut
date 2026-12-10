/**
 * Old notification cards of a conversation, moved out of its store into an append-only file
 * beside it (`<conversation>.archive.jsonl`, one entry per line, oldest first).
 *
 * Every write of a conversation parses and rewrites its whole store (chat-history.ts writeStore).
 * On 2026-12-01 the Mac's main conversation was 19.3 MB, 16,698 of its 17,319 entries triage
 * cards (15.5 MB), about 300 more a day since July: each new card parsed and wrote 19 MB (about
 * 35 ms and 160 MB of short-lived memory), and the data hub's git sync committed the file 258
 * times that day. Here a card of a hidden source older than ARCHIVE_AFTER_MS leaves the store in
 * batches of ARCHIVE_BATCH; the store keeps the model's entries, every visible card and the last
 * week of hidden ones, plus a mark of what the archive holds (ChatArchiveMark).
 *
 * Only sources the phone API and the companion copy never show move (api-v1.ts
 * HIDDEN_NOTIFICATION_SOURCES, tests/core/chat-archive.test.ts holds the subset), so the
 * positional message ids they hand out do not shift. Readers that page the whole history (the
 * console's older pages, a task's triage history) read the archive back when the store's own
 * part does not cover the request.
 *
 * Crash safety: the archive is cut back to the mark's byte length and written at that offset,
 * then fsynced, then the store is written with the new mark. A crash between the two leaves the moved
 * entries in both; the next roll cuts the archive back to the old mark first, so no entry is lost
 * or doubled. An archive with no mark (the store was cleared, also by an older Walnut that does
 * not know archives) is cut to nothing at the next roll and read as empty before that.
 */

import fsp from 'node:fs/promises';
import type { ChatArchiveMark, ChatEntry } from './types.js';

export type { ChatArchiveMark };
import { gated } from '../utils/write-gate.js';
import { log } from '../logging/index.js';

/** Notification sources the archive may hold: each is hidden by the phone API and the companion copy. */
export const ARCHIVED_SOURCES: ReadonlySet<string> = new Set(['triage', 'session', 'subagent', 'heartbeat']);
/** A card this old may move. The console's first page (100 messages) is about the last 8 hours. */
export const ARCHIVE_AFTER_MS = 7 * 24 * 60 * 60_000;
/** Cards move once this many are due: a roll rewrites the archive's tail and the store once. */
export const ARCHIVE_BATCH = 500;

export function archivePathOf(storePath: string): string {
  return storePath.replace(/\.json$/, '') + '.archive.jsonl';
}

/**
 * A notification card of a hidden source: the kind this archive may hold once it is old, and the
 * kind whose write may wait while it is new (chat-pending-cards.ts). One rule for both.
 */
export function isHiddenCard(entry: ChatEntry): boolean {
  if (entry.tag !== 'ui' || entry.notification !== true || entry.compacted) return false;
  return !!entry.source && ARCHIVED_SOURCES.has(entry.source);
}

function isArchivable(entry: ChatEntry, cutoffMs: number): boolean {
  if (!isHiddenCard(entry)) return false;
  const at = Date.parse(entry.timestamp);
  return Number.isFinite(at) && at < cutoffMs;
}

/** The entries to move now (oldest first) and the ones that stay, or null when fewer than a batch are due. */
export function splitForArchive(
  entries: readonly ChatEntry[],
  nowMs: number,
  batch = ARCHIVE_BATCH,
): { keep: ChatEntry[]; move: ChatEntry[] } | null {
  const cutoff = nowMs - ARCHIVE_AFTER_MS;
  let due = 0;
  for (const e of entries) if (isArchivable(e, cutoff)) due += 1;
  if (due < batch) return null;
  const keep: ChatEntry[] = [];
  const move: ChatEntry[] = [];
  for (const e of entries) (isArchivable(e, cutoff) ? move : keep).push(e);
  return { keep, move };
}

/** The mark of an archive holding `entries` in `bytes`, counted on top of `base`. */
function markWith(base: ChatArchiveMark | undefined, entries: readonly ChatEntry[], bytes: number): ChatArchiveMark {
  const next: ChatArchiveMark = {
    bytes,
    count: (base?.count ?? 0) + entries.length,
    triage: base?.triage ?? 0,
    triageByTask: { ...(base?.triageByTask ?? {}) },
    newestAt: base?.newestAt ?? '',
  };
  for (const e of entries) {
    if (e.source === 'triage') {
      next.triage += 1;
      if (e.taskId) next.triageByTask[e.taskId] = (next.triageByTask[e.taskId] ?? 0) + 1;
    }
    if (e.timestamp > next.newestAt) next.newestAt = e.timestamp;
  }
  return next;
}

/** Write `text` at `position` of the open file, all of it (a write may take only part). */
async function writeAllAt(file: fsp.FileHandle, text: string, position: number): Promise<number> {
  const buf = Buffer.from(text, 'utf-8');
  let done = 0;
  while (done < buf.length) {
    const { bytesWritten } = await file.write(buf, done, buf.length - done, position + done);
    if (bytesWritten <= 0) throw new Error('chat archive: write made no progress');
    done += bytesWritten;
  }
  return buf.length;
}

async function openForWrite(filePath: string): Promise<fsp.FileHandle> {
  try {
    return await fsp.open(filePath, 'r+');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return fsp.open(filePath, 'w+');
  }
}

/**
 * Append `move` to the archive at `filePath`, after cutting it back to `mark` (nothing when
 * there is no mark), and fsync it. Returns the mark the store must be written with.
 *
 * The lines are written at the mark's offset, not appended, so two rolls of the same store
 * leave the file as the later one wrote it. An archive shorter than its mark (it was deleted,
 * restored from a backup, or synced from another machine apart from its store) is counted again
 * from the whole lines it holds, so the mark never claims entries nobody can read.
 */
export function appendToArchive(
  filePath: string,
  mark: ChatArchiveMark | undefined,
  move: readonly ChatEntry[],
): Promise<ChatArchiveMark> {
  return gated(async () => {
    const file = await openForWrite(filePath);
    try {
      let base = mark;
      const size = (await file.stat()).size;
      if (base && size < base.bytes) {
        const held = await readArchive(filePath, { ...base, bytes: size });
        const bytes = held.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e), 'utf-8') + 1, 0);
        log.agent.warn('chat archive: shorter than its mark, counted again', { path: filePath, markBytes: base.bytes, size, entries: held.length });
        base = markWith(undefined, held, bytes);
        // The whole lines read back are rewritten as they parse, so `bytes` is exact.
        await file.truncate(0);
        if (held.length) await writeAllAt(file, held.map((e) => JSON.stringify(e)).join('\n') + '\n', 0);
      }
      const at = base?.bytes ?? 0;
      await file.truncate(at);
      const written = await writeAllAt(file, move.map((e) => JSON.stringify(e)).join('\n') + '\n', at);
      await file.sync();
      return markWith(base, move, at + written);
    } finally { await file.close(); }
  });
}

/**
 * Drop the archive's entries older than `beforeAt` (compaction discards every entry before its
 * boundary, the archived cards among them). Returns the new mark, or undefined when nothing is
 * left and the file is gone.
 */
export function trimArchiveBefore(
  filePath: string,
  mark: ChatArchiveMark | undefined,
  beforeAt: string | null,
): Promise<ChatArchiveMark | undefined> {
  return gated(async () => {
    if (!mark) return undefined;
    const held = beforeAt === null || beforeAt > mark.newestAt
      ? []
      : (await readArchive(filePath, mark)).filter((e) => e.timestamp >= beforeAt);
    if (!held.length) {
      await fsp.unlink(filePath).catch(() => {});
      return undefined;
    }
    if (held.length === mark.count) return mark;
    const file = await openForWrite(filePath);
    try {
      await file.truncate(0);
      const written = await writeAllAt(file, held.map((e) => JSON.stringify(e)).join('\n') + '\n', 0);
      await file.sync();
      return markWith(undefined, held, written);
    } finally { await file.close(); }
  });
}

/**
 * The archive's entries (oldest first), only its first `mark.bytes`. `lineHint`: a cheap test
 * on a line's text before it is parsed (a reader that wants a few entries of a large archive);
 * the caller still checks the parsed entry.
 */
export async function readArchive(
  filePath: string,
  mark: ChatArchiveMark | undefined,
  lineHint?: (line: string) => boolean,
): Promise<ChatEntry[]> {
  if (!mark || mark.bytes <= 0) return [];
  let buf: Buffer;
  try {
    buf = await fsp.readFile(filePath);
  } catch {
    return [];
  }
  const text = buf.subarray(0, Math.min(mark.bytes, buf.length)).toString('utf-8');
  const out: ChatEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line || (lineHint && !lineHint(line))) continue;
    try {
      out.push(JSON.parse(line) as ChatEntry);
    } catch { /* a torn line: the mark never covers one, so this is a hand edit; skip it */ }
  }
  return out;
}

export function removeArchive(filePath: string): Promise<void> {
  return gated(() => fsp.unlink(filePath).catch(() => {}));
}

/**
 * The archive's entries back among the store's, by time: an archived entry goes before the
 * first store entry later than it (on equal times the archived one first). Both lists are
 * oldest first, so this is the order they were written in.
 */
export function mergeArchived(archived: readonly ChatEntry[], entries: readonly ChatEntry[]): ChatEntry[] {
  const out: ChatEntry[] = [];
  let a = 0;
  for (const e of entries) {
    while (a < archived.length && archived[a]!.timestamp <= e.timestamp) out.push(archived[a++]!);
    out.push(e);
  }
  while (a < archived.length) out.push(archived[a++]!);
  return out;
}

/** Index of the first entry after which every entry is later than the archive's newest. */
export function tailAfterArchive(entries: readonly ChatEntry[], mark: ChatArchiveMark): number {
  let i = entries.length;
  while (i > 0 && entries[i - 1]!.timestamp > mark.newestAt) i -= 1;
  return i;
}
