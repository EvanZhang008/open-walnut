/**
 * Persistent disk cache for session history.
 *
 * Stores the last-good parsed history per session so that after an app restart
 * (in-memory cache gone) or when a remote JSONL is temporarily unavailable,
 * we can still show the user their conversation instead of "No history found".
 *
 * Files: ~/.open-walnut/cache/history/<sessionId>.json
 * Format: { schema: number, messages: SessionHistoryMessage[], cachedAt: ISO string }
 *
 * Writes are fire-and-forget and coalesced per session (see WRITE_COALESCE_MS).
 * Reads are awaited but fast (local disk). A missing, corrupt or out-of-date file returns
 * null, and the caller re-parses (see HISTORY_CACHE_SCHEMA — this file outlives
 * every deploy, so a shape change here is a shape change to data already on disk).
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { HISTORY_CACHE_DIR } from '../constants.js';
import { log } from '../logging/index.js';
import type { SessionHistoryMessage } from './session-history.js';
import { HISTORY_CACHE_SCHEMA } from './history-parse.js';

/**
 * Shape version of the cached parse. A file stamped with anything else is DROPPED
 * on read, so the next read re-parses the JSONL and rewrites it.
 *
 * BUMP THIS whenever the shape or the MEANING of any `SessionHistoryMessage` /
 * `SessionHistoryTool` field changes. Not just when a field is added or removed: a
 * field that becomes load-bearing counts, because an old entry omits it and every
 * reader downstream reads that omission as a fact about the session.
 *
 * Why it exists (2026-09-12, p1 on device): the mtime fast-path serves a cached
 * parse for as long as the JSONL is untouched, which for a stopped session is
 * forever. `resultChars` (absent = "this result is whole") had just become the
 * evidence a tool row's full-text read trusts, so every session parsed before that
 * change kept answering "complete" with a 5,000-character prefix of a 17,781-
 * character result: 18 of 54 real rows across 5 sessions. Version 1 is therefore
 * "written before `resultChars` was load-bearing", i.e. any file with no stamp.
 *
 * 3 (2026-10-08): `sourceUuid` on a mid-turn `queue-…` user row. Without it a
 * question sent while a turn ran has no anchor, number or title, and an idle
 * session kept serving its version-2 parse after the deploy that added it.
 *
 * 5 (2026-10-29): Claude Code's `api-request-blob` lines are no longer rows. A
 * version-4 parse holds them as user rows (a session's MEMORY.md, CLAUDE.md and
 * old hint text, stamped with the parse time) and kept serving them after the fix.
 *
 * 6 (2026-11-05): a command Walnut sent itself (its `/compact`, sessions/walnut-commands.ts)
 * is a notice row, and a slash command's queue enqueue is the twin of its command line. A
 * version-5 parse holds them as user rows, twice.
 *
 * 7 (2026-11-05): the recovery's notice row has its shorter words. A version-6 parse kept serving
 * the first wording after the deploy that changed it (a notice text that changes moves the schema:
 * tests/core/sessions/walnut-commands-ratchet.test.ts).
 *
 * 8 (2026-11-05): the recovery's notice says Walnut asked to compact, never that it compacted (a
 * compaction that failed read as done).
 *
 * 9 (2026-11-05): that notice says the cause alone; its compaction's line says what it was for.
 *
 * 10 (2026-11-06): Claude Code's own error reply ("Prompt is too long", an API error) is an error
 * row (`cliError`), no longer an assistant answer.
 *
 * 11 (2026-11-06): an App's AI-only brief (sessions/app-brief.ts) is stored as its fold, never its
 * body, in `text` and `rawText` (lib/ai-only-envelope.ts).
 *
 * 12 (2026-11-07): the idle compaction's notice says "before its prompt cache would expire" (it
 * runs before the expiry, never after).
 *
 * 13 (2026-11-12): preserve the CLI's recorded assistant effort for the subagent settings reader.
 *
 * 14 (2026-11-14): `mergedUuids` on a user line Claude Code merged from several queued sends
 * (its `mergedSendUuids`). A version-13 parse lacks them, so the line proves only its own send.
 *
 * 15 (2026-11-16): the line the CLI files for a model change (`/model <model>`, sessions/walnut-commands.ts
 * settingChangeNotice) is a notice row ("Walnut asked Claude Code to use ..."), no longer a user row read as the person's.
 *
 * 16 (2026-11-21): a line Claude Code drained from several queued sends is one row per send (a
 * person's words drained with a peer's reply had read as the reply's card), the earlier ones under
 * their own send's uuid with the line's as `lineUuid`.
 *
 * 17 (2026-11-25): `hidden` on an assistant row, the lines Walnut left out of its text (the
 * developer's fold, ui.show_hidden_lines). A version-16 parse lacks it, so the fold never showed on
 * a reply parsed before the deploy (tests/core/history-cache-schema-fields.test.ts).
 *
 * 18 (2026-12-02): `sentBack` on an assistant row, the reply before it that the turn-end
 * reply-language check sent back, no row of its own any more. A version-17 parse still drew it.
 *
 * 19 (2026-12-04): `rawText` on an assistant row, the reply as the session wrote it when the chat
 * text differs (the card line, the tasks line, the status report; the raw view). A version-18 parse
 * lacks it, so the raw view showed a reply without them.
 *
 * 20 (2026-12-05): `asides` on a row, the transcript's lines no chat draws that stand before it (a
 * note for the model alone, the engine's bookkeeping), served only by the raw read to a chat that
 * draws hidden parts (experiment chat_hidden_parts). A version-19 parse lacks them, so such a chat
 * showed none on a session parsed before the deploy.
 *
 * 21 (2026-12-07): `lines` on an aside of the engine's state lines, what each line holds (its own
 * fields, cut short), so the chat opens the count to them. A version-20 parse names and counts
 * them only, so the count stayed a line that does not open.
 *
 * The number itself lives in history-parse.ts, beside the parser it versions: the session
 * daemon's ready views (src/providers/history-ready-core.ts) carry it too.
 */
export { HISTORY_CACHE_SCHEMA };

/**
 * The incremental read state of the parse, kept beside it (`inc` in the file), so a
 * restart or an in-memory eviction reads only what was appended since instead of the
 * whole transcript again (2026-11-03: 247 cold reads in a day, each followed by a full
 * read; 126 were a session's first read after one of 31 restarts). The frozen prefix
 * is the first `prefixCount` cached messages; the tail is read back from the transcript
 * from `tailStartByte` and checked against the last parsed line.
 * Additive: an older Walnut ignores it, and an entry without it reads as before.
 */
export interface PersistedHistoryInc {
  v: 2;
  filePath: string;
  tailStartByte: number;
  parsedBytes: number;
  lastLineStart: number;
  lastLineCheck: { len: number; head: string; tail: string } | null;
  seedTailBytes?: number;
  pendingToolIds: string[];
  prefixCount: number;
  /** The last prefix row's identity: a restore whose messages disagree is dropped. */
  prefixLastKey?: string;
  /** Prefix rows a subagent wrote whose parent tool is not in the file (still children). */
  aboutChildren?: number[];
  /** The recorded rewinds the dead set came from: another set now means no resume. */
  cutsKey: string;
  deadUuids: string[] | null;
  queueDeadKeys: string[];
}

function isPersistedInc(x: unknown): x is PersistedHistoryInc {
  const o = x as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || o.v !== 2) return false;
  const num = (k: string) => typeof o[k] === 'number' && Number.isFinite(o[k] as number) && (o[k] as number) >= 0;
  const strs = (v: unknown) => Array.isArray(v) && v.every((e) => typeof e === 'string');
  const check = o.lastLineCheck as Record<string, unknown> | null;
  return typeof o.filePath === 'string' && o.filePath.length > 0
    && num('tailStartByte') && num('parsedBytes') && num('lastLineStart') && num('prefixCount')
    && typeof o.cutsKey === 'string'
    && (o.aboutChildren === undefined || (Array.isArray(o.aboutChildren) && o.aboutChildren.every((i) => Number.isInteger(i) && (i as number) >= 0)))
    && ((o.prefixCount as number) === 0 || typeof o.prefixLastKey === 'string')
    && (o.seedTailBytes === undefined || num('seedTailBytes'))
    && (check === null || (typeof check === 'object' && typeof check.len === 'number' && typeof check.head === 'string' && typeof check.tail === 'string'))
    && strs(o.pendingToolIds) && strs(o.queueDeadKeys) && (o.deadUuids === null || strs(o.deadUuids))
    && (o.tailStartByte as number) <= (o.parsedBytes as number) && (o.lastLineStart as number) <= (o.parsedBytes as number);
}

let dirEnsured = false;

async function ensureDir(): Promise<void> {
  if (dirEnsured) return;
  try {
    await fsp.mkdir(HISTORY_CACHE_DIR, { recursive: true });
    dirEnsured = true;
  } catch { /* race-safe — mkdir recursive is idempotent */ }
}

function cachePath(sessionId: string): string {
  return path.join(HISTORY_CACHE_DIR, `${sessionId}.json`);
}

/**
 * Persist session history to disk (fire-and-forget).
 * Only caches sessions with >0 messages.
 *
 * `mtimeMs` is the source JSONL's mtime at parse time. It lets the main read
 * path validate the disk entry with one cheap stat after a server restart
 * (in-memory cache cold) instead of re-fetching the whole JSONL. Absent for
 * writes from paths that had no stat (stream fallbacks) — those entries still
 * serve the offline/stale fallbacks, just not the mtime fast-path.
 */
export function writeHistoryCache(
  sessionId: string,
  messages: SessionHistoryMessage[],
  mtimeMs?: number,
  finishedAgentIds?: readonly string[],
  /** The transcript's size at that mtime: a coarse file clock keeps the mtime across an append. */
  size?: number,
  /** The incremental read state of this parse (PersistedHistoryInc), when it has one. */
  inc?: PersistedHistoryInc,
): void {
  if (messages.length === 0) return;
  const queued = pendingWrites.get(sessionId);
  if (queued) {
    queued.messages = messages;
    queued.mtimeMs = mtimeMs;
    queued.size = size;
    queued.finishedAgentIds = finishedAgentIds;
    queued.inc = inc;
    return;
  }
  const timer = setTimeout(() => flushWrite(sessionId), WRITE_COALESCE_MS);
  timer.unref?.();
  pendingWrites.set(sessionId, { messages, mtimeMs, size, finishedAgentIds, inc, timer });
}

/**
 * Writes are coalesced per session: the payload is one JSON.stringify of the
 * WHOLE parsed history (megabytes for a long session) on the event loop, and
 * the incremental read path asked for one after every turn of every tracked
 * session, so a busy board serialized the same histories many times a minute.
 * Only the newest arguments within the window are written.
 */
const WRITE_COALESCE_MS = 2_000;

interface PendingWrite {
  messages: SessionHistoryMessage[];
  mtimeMs: number | undefined;
  size: number | undefined;
  finishedAgentIds: readonly string[] | undefined;
  inc: PersistedHistoryInc | undefined;
  timer: ReturnType<typeof setTimeout>;
}

const pendingWrites = new Map<string, PendingWrite>();

function flushWrite(sessionId: string): void {
  const entry = pendingWrites.get(sessionId);
  pendingWrites.delete(sessionId);
  if (!entry) return;
  const payload = JSON.stringify({
    schema: HISTORY_CACHE_SCHEMA,
    messages: entry.messages,
    cachedAt: new Date().toISOString(),
    ...(entry.mtimeMs !== undefined ? { mtimeMs: entry.mtimeMs } : {}),
    // Additive: an older Walnut reads the file and ignores it, so no schema bump.
    ...(entry.size !== undefined ? { size: entry.size } : {}),
    // Orphan finished-agent ids (see session-history.ts getOrphanFinishedAgentIds):
    // proof that lives OUTSIDE the messages array, so it must be persisted
    // explicitly or a post-restart disk-cache hit silently drops it.
    ...(entry.finishedAgentIds && entry.finishedAgentIds.length > 0 ? { finishedAgentIds: [...entry.finishedAgentIds] } : {}),
    ...(entry.inc && entry.mtimeMs !== undefined ? { inc: entry.inc } : {}),
  });
  const write = () => ensureDir().then(() => fsp.writeFile(cachePath(sessionId), payload, 'utf-8'))
  write()
    // The folder went away after it was made (a cleanup, a test's fresh home): made again once, never failing for good.
    .catch((err: NodeJS.ErrnoException) => {
      if (err?.code !== 'ENOENT') throw err
      dirEnsured = false
      return write()
    })
    .catch((err) => {
      log.session.debug('history disk cache write failed', {
        sessionId, error: err instanceof Error ? err.message : String(err),
      });
    });
}

/** Write every queued entry now (tests, and a shutdown that wants the cache complete). */
export function flushHistoryCacheWrites(): void {
  for (const [sessionId, entry] of [...pendingWrites]) {
    clearTimeout(entry.timer);
    flushWrite(sessionId);
  }
}

/**
 * Delete a session's disk cache entry. Used when the cached parse became WRONG
 * without the source file changing (in-place rewind: same bytes + mtime, new
 * meaning) — the mtime fast-path would otherwise serve it forever.
 */
export async function deleteHistoryCache(sessionId: string): Promise<void> {
  const queued = pendingWrites.get(sessionId);
  if (queued) {
    clearTimeout(queued.timer);
    pendingWrites.delete(sessionId);
  }
  try {
    await fsp.unlink(cachePath(sessionId));
  } catch { /* missing file = already gone */ }
}

/**
 * Read cached history from disk. Returns null if no cache, on error, or when the
 * entry was written by a different shape of this code (see HISTORY_CACHE_SCHEMA) —
 * every caller already treats null as "no cache" and re-parses.
 */
export async function readHistoryCache(sessionId: string): Promise<{ messages: SessionHistoryMessage[]; cachedAt: string; mtimeMs?: number; size?: number; finishedAgentIds?: string[]; inc?: PersistedHistoryInc } | null> {
  // A write still in its coalescing window is the newest entry there is.
  const queued = pendingWrites.get(sessionId);
  if (queued) {
    return {
      messages: queued.messages,
      cachedAt: new Date().toISOString(),
      ...(queued.mtimeMs !== undefined ? { mtimeMs: queued.mtimeMs } : {}),
      ...(queued.size !== undefined ? { size: queued.size } : {}),
      ...(queued.finishedAgentIds && queued.finishedAgentIds.length > 0 ? { finishedAgentIds: [...queued.finishedAgentIds] } : {}),
      ...(queued.inc && queued.mtimeMs !== undefined ? { inc: queued.inc } : {}),
    };
  }
  try {
    const raw = await fsp.readFile(cachePath(sessionId), 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed?.schema !== HISTORY_CACHE_SCHEMA) {
      // Not an error: an entry from before this version. Dropping it is the whole
      // mechanism — the re-parse that follows overwrites the file with today's shape.
      log.session.debug('history disk cache dropped — wrong schema', {
        sessionId, found: parsed?.schema ?? 1, expected: HISTORY_CACHE_SCHEMA,
      });
      return null;
    }
    if (Array.isArray(parsed.messages) && parsed.messages.length > 0) {
      return {
        messages: parsed.messages,
        cachedAt: parsed.cachedAt ?? 'unknown',
        ...(typeof parsed.mtimeMs === 'number' ? { mtimeMs: parsed.mtimeMs } : {}),
        ...(typeof parsed.size === 'number' ? { size: parsed.size } : {}),
        ...(Array.isArray(parsed.finishedAgentIds) && parsed.finishedAgentIds.length > 0
          ? { finishedAgentIds: parsed.finishedAgentIds.filter((x: unknown): x is string => typeof x === 'string') }
          : {}),
        ...(typeof parsed.mtimeMs === 'number' && isPersistedInc(parsed.inc) && parsed.inc.prefixCount <= parsed.messages.length
          ? { inc: parsed.inc } : {}),
      };
    }
  } catch {
    // File doesn't exist or is corrupt — no cache available
  }
  return null;
}

/** An entry nobody read or wrote for this long is dead weight: its JSONL is the truth. */
export const HISTORY_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Total bytes the cache dir may hold; oldest entries go first past this. */
export const HISTORY_CACHE_MAX_BYTES = 1024 * 1024 * 1024;

/**
 * Bound the cache directory. It had no eviction at all: one file per session
 * ever opened, forever. On 2026-10-02 the live dir held 4,299 files and 1.8 GB
 * (1.6 GB of it untouched for over a week) on a disk at 97%, which is the disk
 * watermark's "writes paused" condition — a cache helping to cause the outage
 * it exists to soften. Two rules, age then size, both on the file's own mtime
 * (a read does not touch it; a re-parse rewrites it, which is the refresh):
 * drop entries older than `maxAgeMs`, then the oldest until the total fits
 * `maxBytes`. Async throughout; never throws (a failed prune is a debug line).
 */
export async function pruneHistoryCache(opts: {
  maxAgeMs?: number;
  maxBytes?: number;
  now?: number;
} = {}): Promise<{ removed: number; freedBytes: number; remainingBytes: number }> {
  const maxAgeMs = opts.maxAgeMs ?? HISTORY_CACHE_MAX_AGE_MS;
  const maxBytes = opts.maxBytes ?? HISTORY_CACHE_MAX_BYTES;
  const now = opts.now ?? Date.now();
  let removed = 0;
  let freedBytes = 0;
  let remainingBytes = 0;
  try {
    const names = await fsp.readdir(HISTORY_CACHE_DIR);
    const entries: Array<{ file: string; mtimeMs: number; size: number }> = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(HISTORY_CACHE_DIR, name);
      try {
        const st = await fsp.stat(file);
        if (st.isFile()) entries.push({ file, mtimeMs: st.mtimeMs, size: st.size });
      } catch { /* vanished between readdir and stat */ }
    }
    // A write still coalescing is live whatever its file's age says.
    const live = new Set([...pendingWrites.keys()].map(cachePath));
    const victims = new Set<string>();
    for (const e of entries) {
      if (!live.has(e.file) && now - e.mtimeMs > maxAgeMs) victims.add(e.file);
    }
    let total = entries.filter((e) => !victims.has(e.file)).reduce((n, e) => n + e.size, 0);
    for (const e of [...entries].sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (total <= maxBytes) break;
      if (victims.has(e.file) || live.has(e.file)) continue;
      victims.add(e.file);
      total -= e.size;
    }
    for (const e of entries) {
      if (!victims.has(e.file)) continue;
      try {
        await fsp.unlink(e.file);
        removed++;
        freedBytes += e.size;
      } catch { /* already gone */ }
    }
    remainingBytes = total;
    if (removed > 0) {
      log.session.info('history disk cache pruned', { removed, freedBytes, remainingBytes, maxAgeMs, maxBytes });
    }
  } catch (err) {
    log.session.debug('history disk cache prune skipped', { error: err instanceof Error ? err.message : String(err) });
  }
  return { removed, freedBytes, remainingBytes };
}
