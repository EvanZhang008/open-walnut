/**
 * What the answer reader (thread-answers.ts) learned about each chat, kept across restarts in one
 * cache file (`cache/thread-answer-reach.json`, never synced): how far back a deep read of a
 * session's chat reached and when, and how many reads looked for each message without finding its
 * answer (the give-up count).
 *
 * The server restarts with every deploy. 2026-12-07: each start read every lead's chat deep again
 * (all of the server's older pages, 13 in its first 11 minutes, were these reads). 2026-12-10: the
 * give-up count lived only in the process, so every restart gave each message still waiting six
 * fresh deep reads of its chat (about 160 older pages in a server's first 10 minutes); it is kept in
 * the same file now and runs out with the reach, so a message is looked for again at most every
 * REACH_KEEP_MS, as it was before only when the server restarted.
 *
 * The file is a cache: a missing or bad one reads as empty. Its sessions are top-level keys as
 * before; the counts ride one more key (`#tries`, never a session id), which a build one version
 * older passes over (it keeps an entry only when its `floor` is a string).
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { writeJsonFile } from '../../utils/fs.js';
import { ROW_AFTER_MS } from './thread-answer-rows.js';
import type { AnswerRow } from './thread-row-words.js';
import type { ThreadMessage } from './threads-model.js';

/** How long after a message's row span ends a read still waits for a row of it a host wrote late. */
const SPAN_SETTLED_MS = 30 * 60_000;

/**
 * The oldest row a read of each session's chat that paged back reached (`since` when it got there,
 * the page limit's stop when it did not), and when it was last read so.
 */
const rowsReach = new Map<string, { floor: string; atMs: number; readMs: number }>();
/** A reach is read again this often: a rewritten transcript, a read cut short by its deadline. */
export const REACH_KEEP_MS = 6 * 60 * 60_000;
const REACH_SESSIONS_MAX = 200;
const REACH_FILE = path.join(WALNUT_HOME, 'cache', 'thread-answer-reach.json');
/** The file's key for the give-up counts: never a session id. */
const TRIES_KEY = '#tries';

/** A message read for this many times without its row found is not looked for again (until REACH_KEEP_MS after the last). */
const TRIES_MAX = 6;
const TRIES_KEPT_MAX = 2000;
/** message id -> reads that held its row and found no answer, and when the last one was. */
const tries = new Map<string, { n: number; atMs: number }>();

let reachLoaded: Promise<void> | undefined;
/** What the last process kept (once per process; a missing or bad file is none). */
export function loadRowsReach(): Promise<void> {
  reachLoaded ??= (async () => {
    try {
      const raw = JSON.parse(await fsp.readFile(REACH_FILE, 'utf8')) as Record<string, { floor?: unknown; atMs?: unknown; readMs?: unknown }>;
      for (const [sid, r] of Object.entries(raw)) {
        if (sid === TRIES_KEY) continue;
        if (typeof r?.floor !== 'string' || typeof r.atMs !== 'number' || rowsReach.has(sid)) continue;
        // A file without readMs (written before it was kept): its read was at atMs.
        rowsReach.set(sid, { floor: r.floor, atMs: r.atMs, readMs: typeof r.readMs === 'number' ? r.readMs : r.atMs });
      }
      const kept = raw[TRIES_KEY] as unknown;
      if (kept && typeof kept === 'object') {
        for (const [id, t] of Object.entries(kept as Record<string, { n?: unknown; atMs?: unknown }>)) {
          if (typeof t?.n !== 'number' || typeof t.atMs !== 'number' || tries.has(id)) continue;
          tries.set(id, { n: t.n, atMs: t.atMs });
        }
      }
    } catch { /* none kept */ }
  })();
  return reachLoaded;
}

function saveRowsReach(): void {
  const data: Record<string, unknown> = Object.fromEntries(rowsReach);
  if (tries.size) data[TRIES_KEY] = Object.fromEntries(tries);
  void writeJsonFile(REACH_FILE, data).catch(() => { /* a cache: the next deep read notes it again */ });
}

/** Whether message `id` is not looked for again now: TRIES_MAX reads held its row without its answer, the last within REACH_KEEP_MS. */
export function gaveUp(id: string, nowMs = Date.now()): boolean {
  const t = tries.get(id);
  return !!t && t.n >= TRIES_MAX && nowMs - t.atMs < REACH_KEEP_MS;
}

/** One more read held each of these messages' rows and found no answer (one write for them all). */
export function noteTries(ids: readonly string[], nowMs = Date.now()): void {
  if (!ids.length) return;
  for (const id of ids) {
    const t = tries.get(id);
    // A give-up that ran out starts counting again.
    const n = t && nowMs - t.atMs < REACH_KEEP_MS ? t.n : 0;
    tries.delete(id);
    tries.set(id, { n: n + 1, atMs: nowMs });
  }
  while (tries.size > TRIES_KEPT_MAX) tries.delete(tries.keys().next().value!);
  saveRowsReach();
}

/**
 * Not read for (until the reach is read again): a message whose row cannot reach the floor (its row
 * may sit up to ROW_AFTER after its filing), and one whose whole row span had passed when the chat
 * was last read back for it: that read held every row it could ever have, from the floor on.
 *
 * 2026-12-07, the Mac: a lead's one message waiting since 12-01 sat just inside the floor, so each
 * of the lead's turn ends read its chat eight pages back again, about 120 pages a server process.
 */
export function outOfReach(sid: string, m: ThreadMessage, nowMs = Date.now()): boolean {
  // A letter's note is answered in its letter, never by a chat row: it is never left out (it gives up by its tries).
  if (m.via === 'letter') return false;
  const reach = rowsReach.get(sid);
  if (!reach || nowMs - reach.atMs >= REACH_KEEP_MS) return false;
  const spanEnd = Date.parse(m.at) + ROW_AFTER_MS;
  return spanEnd < Date.parse(reach.floor) || spanEnd + SPAN_SETTLED_MS < reach.readMs;
}

/**
 * A read of `sid`'s chat from `since` paged back and got these rows (oldest first). `reached`: it
 * held every row from `since` on (else only from its oldest row). `settles`: the chat was at rest for
 * the whole read, so a span that had ended by then holds every row it ever will.
 */
export function noteRowsReach(sid: string, since: string, rows: readonly AnswerRow[], opts: { reached?: boolean; settles?: boolean; nowMs?: number } = {}): void {
  const first = rows[0]?.timestamp;
  if (!first) return;
  const nowMs = opts.nowMs ?? Date.now();
  const kept = rowsReach.get(sid);
  const live = kept && nowMs - kept.atMs < REACH_KEEP_MS ? kept : undefined;
  const floor = opts.reached && first > since ? since : first;
  // Nothing new learned: a read that held all it asked for, settling nothing.
  if (!live && !opts.settles && floor === since) return;
  rowsReach.delete(sid);
  // Kept from the first such read: the whole span is read again once REACH_KEEP_MS is out.
  rowsReach.set(sid, { floor, atMs: live ? live.atMs : nowMs, readMs: opts.settles ? nowMs : (live?.readMs ?? 0) });
  if (rowsReach.size > REACH_SESSIONS_MAX) rowsReach.delete(rowsReach.keys().next().value!);
  saveRowsReach();
}

/** Tests only: `keepFile` forgets only what this process holds, as a restart does. */
export function _resetRowsReachForTesting(keepFile = false): void {
  rowsReach.clear();
  tries.clear();
  reachLoaded = keepFile ? undefined : Promise.resolve();
}
