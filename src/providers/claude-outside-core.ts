/**
 * Which Claude Code transcripts Walnut did not start. Every transcript's first lines say how the
 * session was started (`entrypoint`: `sdk-cli` for a `claude -p` run such as every Walnut session,
 * `cli` for the terminal, `walnut-utility` for Walnut's own one-shot helper calls) and where
 * (`cwd`). The usage scan reads the sessions this lists besides Walnut's own, so a terminal
 * session, an agent's `claude -p` or an SDK script is counted too.
 *
 * Read host-side and read-only. What a transcript says about itself never changes, so each file
 * is read once and remembered in a small cache beside the usage scan index.
 */
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { gunzipChunks, isArchivedLog } from './usage-scan-core.js';
import type { DiskNotes } from './usage-scan-index.js';

/** Entrypoints of Walnut's own helper calls: counted from Walnut's call records, never as outside work. */
export const WALNUT_ENTRYPOINTS: ReadonlySet<string> = new Set(['walnut-utility']);

/** The entrypoints a Walnut session writes: `claude -p --input-format stream-json` (sdk-cli), the SDK session server's (sdk-ts), Walnut's helper calls (walnut-utility, which AI search can turn into a task), and a session that named none (unknown). */
export const WALNUT_SESSION_ENTRYPOINTS: ReadonlySet<string> = new Set(['sdk-cli', 'sdk-ts', 'walnut-utility', 'unknown']);
/** What a transcript that never named its entrypoint (an older CLI, or one read to the limit) is called; it still counts as a session. */
export const UNKNOWN_ENTRYPOINT = 'unknown';

export interface ClaudeSessionMeta { sessionId: string; entrypoint: string; cwd: string }

/** The entrypoint is within the first dozen KB of a transcript unless the first message is huge (inline images, up to 5 MiB each); stop looking at this much. */
const HEAD_MAX_BYTES = 32 * 1024 * 1024;
/** What is kept from one chunk to the next, so a field cut by a chunk boundary is still found. */
const OVERLAP_CHARS = 8 * 1024;
const CACHE_FILE = 'claude-session-meta.json';
const YIELD_EVERY = 40;
const ENTRYPOINT = /"entrypoint"\s*:\s*("(?:[^"\\]|\\.)*")/;
const CWD = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/;

function quoted(re: RegExp, text: string): string {
  const m = re.exec(text);
  if (!m) return '';
  try { const v = JSON.parse(m[1]); return typeof v === 'string' ? v : ''; } catch { return ''; }
}

/**
 * Looks for the two fields as text, not line by line: the line that holds them can be megabytes long. `complete` is false when
 * the file ended before an entrypoint showed (a session that has just begun), so it is read again; `capped` means the limit was
 * reached with none, which is remembered with the file's size and looked at again only if the file grows.
 */
/** The head of an archived transcript (transcript-archive.ts), through gunzip, never restored. */
async function readArchivedHead(file: string): Promise<{ entrypoint: string; cwd: string; complete: boolean; size: number } | undefined> {
  let tail = '';
  let total = 0;
  let cwd = '';
  let entrypoint = '';
  for await (const piece of gunzipChunks(file)) {
    total += piece.length;
    const text = tail + piece.toString('utf8');
    if (!entrypoint) entrypoint = quoted(ENTRYPOINT, text);
    if (!cwd) cwd = quoted(CWD, text);
    // An archive never grows: what it holds is all there is.
    if ((entrypoint && cwd) || total >= HEAD_MAX_BYTES) break;
    tail = text.slice(-OVERLAP_CHARS);
  }
  return entrypoint || cwd ? { entrypoint, cwd, complete: true, size: total } : undefined;
}

async function readHead(file: string): Promise<{ entrypoint: string; cwd: string; complete: boolean; size: number } | undefined> {
  if (isArchivedLog(file)) return readArchivedHead(file);
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(64 * 1024);
    let tail = '';
    let total = 0;
    let cwd = '';
    let entrypoint = '';
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, total);
      if (bytesRead === 0) return entrypoint ? { entrypoint, cwd, complete: true, size: total } : cwd ? { entrypoint: '', cwd, complete: false, size: total } : undefined;
      total += bytesRead;
      const text = tail + buffer.toString('utf8', 0, bytesRead);
      if (!entrypoint) entrypoint = quoted(ENTRYPOINT, text);
      if (!cwd) cwd = quoted(CWD, text);
      if (entrypoint && cwd) return { entrypoint, cwd, complete: true, size: total };
      tail = text.slice(-OVERLAP_CHARS);
      if (total >= HEAD_MAX_BYTES) return { entrypoint, cwd, complete: !!entrypoint, size: total };
    }
  } finally { await handle.close().catch(() => {}); }
}

/** [entrypoint, cwd] and, for a file read up to the limit with no entrypoint found, the size it had then. */
type Cache = Record<string, [string, string] | [string, string, number]>;

type Learned = Record<string, Cache[string] | null>;

/** Lines added past this many bytes, and past half the first line, are folded into one again. */
const CACHE_ADDED_MAX_BYTES = 1 << 20;

/**
 * The cache file: one JSON object, then one more for each pass that learned something, the later
 * entry of a transcript winning (null: it is gone, and one that comes back is read anew). A pass adds the few it read (2026-12-24: 4.8 MB for 31,700
 * transcripts was written whole each time one session had started). A line a dead write left torn
 * is passed over.
 */
async function loadCache(file: string | undefined): Promise<{ cache: Cache; foldBytes: number; addedBytes: number }> {
  const cache: Cache = {};
  let foldBytes = 0, addedBytes = 0;
  if (file) {
    try {
      const [first = '', ...added] = (await fs.readFile(file, 'utf8')).split('\n');
      Object.assign(cache, JSON.parse(first));
      foldBytes = Buffer.byteLength(first);
      for (const line of added) {
        addedBytes += Buffer.byteLength(line) + 1;
        try { Object.assign(cache, JSON.parse(line)); } catch { /* torn: its transcripts are read again */ }
      }
    } catch { return { cache: {}, foldBytes: 0, addedBytes: 0 }; }
  }
  for (const key in cache) if (!cache[key]) delete cache[key];
  return { cache, foldBytes, addedBytes };
}

async function saveCache(file: string, next: Cache, learned: Learned, was: { foldBytes: number; addedBytes: number }, notes?: DiskNotes): Promise<void> {
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const line = '\n' + JSON.stringify(learned);
    const added = was.addedBytes + Buffer.byteLength(line);
    if (was.foldBytes && added <= Math.max(CACHE_ADDED_MAX_BYTES, was.foldBytes / 2)) {
      await fs.appendFile(file, line);
      notes?.noteAppend?.(file, Buffer.byteLength(line));
      return;
    }
    const tmp = `${file}.${process.pid}.tmp`;
    const text = JSON.stringify(next);
    await fs.writeFile(tmp, text);
    await fs.rename(tmp, file);
    notes?.noteWrite?.(file, Buffer.byteLength(text));
  } catch { /* the cache is an optimisation only */ }
}

/**
 * Every top-level transcript under `<projects dir>/<project>/<session id>.jsonl`: how it was started and where.
 * A subagent transcript belongs to its parent session and is not listed. A file with no entrypoint line yet
 * (a session that has just begun) is listed with an empty entrypoint and read again next time.
 */
export async function claudeSessionMetas(projectsDir: string, indexDir?: string, notes?: DiskNotes): Promise<Map<string, ClaudeSessionMeta> & { unreadable: number }> {
  const cacheFile = indexDir ? path.join(indexDir, CACHE_FILE) : undefined;
  const { cache, ...was } = await loadCache(cacheFile);
  const next: Cache = {};
  // What this pass read and the file does not hold yet.
  const learned: Learned = {};
  const out = Object.assign(new Map<string, ClaudeSessionMeta>(), { unreadable: 0 });
  let seen = 0;
  let projects: string[] = [];
  try { projects = await fs.readdir(projectsDir); } catch { return out; }
  for (const project of projects) {
    let names: string[];
    try { names = await fs.readdir(path.join(projectsDir, project)); } catch { continue; }
    const here = new Set(names);
    for (const name of names) {
      // `<id>.jsonl`, or `<id>.jsonl.gz` when only the archive is there (transcript-archive.ts).
      let sessionId: string;
      if (name.endsWith('.jsonl')) sessionId = name.slice(0, -'.jsonl'.length);
      else if (isArchivedLog(name) && !here.has(name.slice(0, -3))) sessionId = name.slice(0, -'.jsonl.gz'.length);
      else continue;
      const key = `${project}/${name}`;
      const file = path.join(projectsDir, project, name);
      let hit: Cache[string] | undefined = cache[key];
      // A file once read to the limit with no entrypoint is looked at again only when it has grown.
      if (hit && hit.length === 3) {
        const size = await fs.stat(file).then(st => st.size, () => hit![2] as number);
        if (size > (hit[2] as number)) hit = undefined;
      }
      if (!hit) {
        try {
          const head = await readHead(file);
          // A file that ended with no entrypoint is a session just begun, unless it has been quiet for ten minutes: an older
          // transcript from a CLI that wrote none is remembered like one read to the limit, so a pass does not read it whole again.
          // One still pending is counted unreadable, so a full read of the host is repeated and picks its whole history up once it settles.
          const pending = !!head && !head.complete && head.size < HEAD_MAX_BYTES;
          const settled = pending && Date.now() - (await fs.stat(file)).mtimeMs > 10 * 60_000;
          if (pending && !settled) out.unreadable++;
          if (head && (head.complete || head.size >= HEAD_MAX_BYTES || settled)) { hit = head.entrypoint ? [head.entrypoint, head.cwd] : ['', head.cwd, head.size]; learned[key] = hit; }
        } catch { out.unreadable++; /* unreadable now: listed without an entrypoint, read again next time, and the pass says so */ }
      }
      if (hit) next[key] = hit;
      out.set(sessionId, { sessionId, entrypoint: hit?.length === 3 ? UNKNOWN_ENTRYPOINT : hit?.[0] ?? '', cwd: hit?.[1] ?? '' });
      if (++seen % YIELD_EVERY === 0) await setImmediate();
    }
  }
  for (const key in cache) if (!next[key]) learned[key] ??= null;
  if (cacheFile && (Object.keys(learned).length || !was.foldBytes)) await saveCache(cacheFile, next, learned, was, notes);
  return out;
}

/**
 * The sessions whose usage is counted besides Walnut's own: every one but Walnut's helper calls. A session
 * that has not named its entrypoint yet waits for the next pass, so a helper call is never taken for outside work.
 */
export function outsideSessionIds(metas: Map<string, ClaudeSessionMeta>): string[] {
  return [...metas.values()].filter(m => m.entrypoint && !WALNUT_ENTRYPOINTS.has(m.entrypoint)).map(m => m.sessionId);
}
