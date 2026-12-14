/**
 * The walk that reads every indexed session's whole transcript once for its file names
 * (session-ledger.ts), so a session nobody touches again still gets its older turns' files.
 *
 * Paced for the leader's one event loop: the sessions already read cost one small meta read each,
 * with a yield every few milliseconds; a session behind takes one bounded step, then a pause. It
 * runs after the first pass of each start (about 25 a day on the Mac) and resumes where the kept
 * cursors stand, so only new or grown sessions cost anything after the first.
 */
import type { SearchIndex } from '../../lib/hybrid-search/index.js';
import type { SessionRecord } from '../types.js';
import { MISS_RETRY_MS, advanceSessionLedger, ledgerCursorOf, markLedgerPending } from './session-ledger.js';
import { log } from '../../logging/index.js';

/** The pause after each step of the walk (at least WALK_PAUSE_MIN_MS whatever pauseMs says). */
const WALK_PAUSE_MS = 1_000;
const WALK_PAUSE_MIN_MS = 200;
/** How long the walk holds the loop between yields while it looks over sessions already read. */
const WALK_SLICE_MS = 8;

/** What the walk needs of a session: the read's own fields, and its age for the order. */
export type WalkSession = Pick<SessionRecord, 'claudeSessionId' | 'host' | 'cwd' | 'lastActiveAt' | 'startedAt'>;

export interface LedgerWalk {
  /** A session whose ledger is behind (a sync's step did not reach its end): walked after the rest. */
  behind(sid: string): void;
  stop(): void;
  /** Settles when the walk is idle (every session it holds walked) or stopped. */
  idle(): Promise<void>;
}

/**
 * Walk every indexed session once, newest first, then each one `behind` names, and step the ledger
 * of each one behind until it reaches its file's end. A session whose steps found names its
 * document does not say yet goes to `resync` (the session queue rewrites its document with them).
 * `index` is read at each use (a reopened index is the one walked). stop() ends it at the next step.
 */
export function createLedgerWalk(opts: {
  index: () => SearchIndex;
  sessions: () => Promise<WalkSession[]>;
  /** The record of one session named by behind(). */
  sessionOf: (sid: string) => Promise<WalkSession | null>;
  /** Whether the session has a document (a lane or junk session never gets one). */
  indexed: (sid: string) => boolean;
  resync: (sid: string) => void;
  pauseMs?: () => number;
}): LedgerWalk {
  let stopped = false;
  const later = new Set<string>();
  let running: Promise<void> | null = null;
  const sleep = (ms: number) => new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });
  const pause = () => sleep(Math.max(WALK_PAUSE_MIN_MS, opts.pauseMs?.() ?? WALK_PAUSE_MS));
  let stepped = 0;
  let resynced = 0;
  let failed = 0;

  /** Whether the session needs a step now (a forced one: named by behind()). */
  const due = (sid: string, forced: boolean): boolean => {
    const cursor = ledgerCursorOf(opts.index(), sid);
    if (!cursor || forced) return true;
    if (cursor.missingAt !== undefined) return Date.now() - cursor.missingAt >= MISS_RETRY_MS;
    // Never read yet (a mark of the first release, which marked a host that did not answer).
    if (cursor.size === 0 && cursor.epoch === null) return true;
    return cursor.at < cursor.size;
  };

  /** Step one session's ledger to its end (or as far as it reads now). */
  const walkOne = async (s: WalkSession): Promise<void> => {
    const sid = s.claudeSessionId;
    const found: string[] = [];
    while (!stopped) {
      const r = await advanceSessionLedger(opts.index(), s);
      stepped++;
      if (r) found.push(...r.added);
      await pause();
      // Done, not readable now, or no further (its last line is still being written): the next session.
      if (!r || !r.behind || !r.moved) break;
    }
    if (found.length && !docSaysAll(opts.index(), sid, found)) askResync(sid);
  };

  /** The document gets the names at its next sync; marked first, so a restart before it asks again. */
  const askResync = (sid: string) => {
    markLedgerPending(opts.index(), sid, true);
    opts.resync(sid);
    resynced++;
  };

  /** One session, its failure its own: a broken read or an index error never ends the walk. */
  const tryOne = async (s: WalkSession | null, forced: boolean): Promise<void> => {
    if (!s?.claudeSessionId) return;
    try {
      if (!opts.indexed(s.claudeSessionId)) return;
      if (!due(s.claudeSessionId, forced)) {
        // Read already, but its resync was lost (a restart before the queue ran it).
        if (ledgerCursorOf(opts.index(), s.claudeSessionId)?.pending) askResync(s.claudeSessionId);
        return;
      }
      await walkOne(s);
    } catch (err) {
      if (failed++ < 3) log.memory.warn('search: session ledger walk skipped a session', { sessionId: s.claudeSessionId, error: err instanceof Error ? err.message : String(err) });
      await pause();
    }
  };

  const run = async (first: boolean): Promise<void> => {
    if (first) {
      const all = (await opts.sessions()).filter((s) => s.claudeSessionId);
      all.sort((a, b) => String(b.lastActiveAt ?? b.startedAt ?? '').localeCompare(String(a.lastActiveAt ?? a.startedAt ?? '')));
      let slice = Date.now();
      for (let i = 0; i < all.length && !stopped; i++) {
        if (Date.now() - slice >= WALK_SLICE_MS) { await sleep(0); slice = Date.now(); }
        await tryOne(all[i], false);
      }
      log.memory.info('search: session ledger walk done', { sessions: all.length, steps: stepped, resynced, failed, stopped });
    }
    while (!stopped && later.size) {
      const sid = later.values().next().value as string;
      // Out before the walk: a behind() that comes while it runs is walked again after.
      later.delete(sid);
      await tryOne(await opts.sessionOf(sid).catch(() => null), true);
    }
  };
  const start = (first: boolean) => {
    running = run(first).catch((err) => {
      log.memory.warn('search: session ledger walk stopped', { error: err instanceof Error ? err.message : String(err) });
    }).finally(() => {
      running = null;
      // Never at once: a failure that repeats must not spin the loop.
      if (!stopped && later.size) void pause().then(() => { if (!stopped && !running) start(false); });
    });
  };
  start(true);
  return {
    behind(sid) {
      if (stopped || !sid) return;
      later.add(sid);
      if (!running) start(false);
    },
    stop() { stopped = true; },
    idle: async () => { while (running) await running; },
  };
}

/** Whether the session's document already says every one of `names` (its text holds the tail's names). */
function docSaysAll(index: SearchIndex, sid: string, names: readonly string[]): boolean {
  const doc = index.getDoc('session', sid);
  if (!doc) return true;
  const text = `${doc.note}\n${doc.summary}`.toLowerCase();
  return names.every((n) => text.includes(n));
}
