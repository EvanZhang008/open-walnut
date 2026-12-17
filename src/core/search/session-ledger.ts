/**
 * The files a session touched over its WHOLE life, for search: "which session wrote X?"
 *
 * Why (2026-12-14): a session's search document holds only the end of its transcript (the
 * newest 4 MB read, then the newest 50 KB of indexed text; session-content-indexer.ts), so
 * what an older turn did leaves search for good. A session appended to a config file with
 * `cat >>` about 210 MB before the end of its 1.1 GB transcript; its document held only its
 * last few hours, so a search for the file's name never named it, and an alarm about the file
 * found no owner. About a quarter of the session documents had dropped earlier turns that way.
 *
 * The ledger is a session's file names (the basenames tools named, and the file-like words of
 * each Bash command before any heredoc), read from the transcript in bounded steps from a cursor:
 *
 *   host      readSessionLedger scans [cursor, cursor + STEP_BYTES) where the transcript lives
 *             (src/providers/session-ledger-core.ts) and answers only the names and the new
 *             cursor: always the process manager of the machine holding the transcript
 *             (`ledger.scan`, capability 'ledger-v1'), asked by the leader for its own sessions
 *             and for a host that runs no Walnut server, and by a host's Walnut server for its
 *             own (through viaJudgingHost). It never restores an archived session (a search
 *             read must not bring history back): such a session answers missing. A remote
 *             session is never scanned from the leader: its transcript would cross the link.
 *   leader    advanceSessionLedger keeps the cursor and the names in the index's host meta
 *             (two keys: the small cursor, read by the catch-up walk, and the names), so a
 *             restart or a rebuild of the index keeps what was scanned.
 *   document  sessionToDoc puts the names in the doc's `names`: exact-identifier rows that only
 *             a query word equal to one finds (no prefix match, no row length, no embedding).
 *
 * Each sync of a session steps its ledger once; session-ledger-walk.ts walks every session whose
 * cursor is behind, one step at a time, so a session nobody touches again is still read once.
 */
import { writeWithoutWaiting, type SearchIndex } from '../../lib/hybrid-search/index.js';
import type { SessionRecord } from '../types.js';
import { viaJudgingHost } from '../sessions/host-history-reads.js';
import { readHostOf, thisHostKey } from '../sessions/session-row-owner.js';
import { connectedDaemonWith } from '../daemon-capable-connection.js';
import { log } from '../../logging/index.js';
import {
  MAX_NAMES, MIN_STEP_BYTES, STEP_BYTES, ledgerCursorArg,
  type LedgerCursor, type LedgerMissing, type LedgerStep,
} from '../../providers/session-ledger-core.js';
import { sameStreamEpoch } from '../../providers/stream-epoch-core.js';

export {
  MAX_NAMES, STEP_BYTES, fileNameOf, fileNamesOfLines, fileNamesOfTool, scanLines,
  type LedgerCursor, type LedgerMissing, type LedgerStep,
} from '../../providers/session-ledger-core.js';

let stepBytes = STEP_BYTES;
/** Tests: a smaller step (null: the default). */
export function _setLedgerStepBytesForTesting(n: number | null): void { stepBytes = n ?? STEP_BYTES; hostCoolUntil.clear(); }

/**
 * How long the leader waits for a host's process manager to take one step (a step stops after
 * 1.5 s of reading). A host that let it run out is not asked again for HOST_COOL_MS: the search
 * sync steps its sessions one after another, and a stalled link must not hold each one that long.
 */
const HOST_STEP_TIMEOUT_MS = 5_000;
const HOST_COOL_MS = 60_000;
const hostCoolUntil = new Map<string, number>();
/** A session whose transcript was found missing is stepped again by a sync only after this long (the walk: MISS_RETRY_MS). */
const SYNC_MISS_HOLD_MS = 10 * 60_000;

/**
 * One step of the session's ledger, scanned where its transcript is. `missing`: its host looked and
 * found no transcript. Null: not read now (a remote session whose host does not answer this read, an
 * older host or one away): no verdict on the transcript.
 */
export async function readSessionLedger(row: SessionRecord, from: LedgerCursor | null): Promise<LedgerStep | LedgerMissing | null> {
  let askedHere = false;
  const step = await viaJudgingHost(row.claudeSessionId, row.host, 'readSessionLedger', [from], () => { askedHere = true; return readOnHostDaemon(row, readHostOf(row), from); });
  // The host's Walnut server did not answer (away, stale): its process manager may still be connected.
  const host = readHostOf(row);
  if (step === null && !askedHere && host && !thisHostKey()) return readOnHostDaemon(row, host, from);
  return step;
}

/**
 * Every session, this machine's own included, is stepped by the process manager of the machine that
 * holds its transcript (`ledger.scan`): it finds the file without restoring an archived session, which
 * answers missing. 2026-12-14: this machine's own sessions were found through the daemon's `fs.stat`,
 * which restores, so the walk brought archived sessions back from remote storage one every 3 seconds
 * (328 in 45 minutes, 24,672 queued) and the server wrote about 4 GB in 10 minutes. A remote session
 * is never scanned from the leader either: its transcript would cross the link.
 *
 * Null: that host is not connected, its process manager predates 'ledger-v1' (a host with no Walnut
 * server of its own was not read at all before it), or the step failed.
 */
async function readOnHostDaemon(row: SessionRecord, readHost: string | undefined, from: LedgerCursor | null): Promise<LedgerStep | LedgerMissing | null> {
  // Undefined: this machine's own process manager.
  const host = readHost ?? '__local__';
  if ((hostCoolUntil.get(host) ?? 0) > Date.now()) return null;
  const conn = await connectedDaemonWith(readHost, 'ledger-v1');
  if (!conn) return null;
  const res = await conn.send('ledger.scan', {
    sid: row.claudeSessionId, ...(row.cwd ? { cwd: row.cwd } : {}), ...(from ? { from } : {}),
    stepBytes: Math.max(MIN_STEP_BYTES, stepBytes),
  }, HOST_STEP_TIMEOUT_MS).catch((err: unknown) => {
    hostCoolUntil.set(host, Date.now() + HOST_COOL_MS);
    log.memory.debug('search: a host did not take a ledger step', { host, sessionId: row.claudeSessionId, error: err instanceof Error ? err.message : String(err) });
    return null;
  });
  if (!res?.ok) return null;
  if (res.missing === true) return { missing: true };
  const cursor = ledgerCursorArg(res);
  if (!cursor || typeof res.size !== 'number' || !Array.isArray(res.names)) return null;
  const names = (res.names as unknown[]).filter((n): n is string => typeof n === 'string' && n.length <= 200).slice(0, MAX_NAMES);
  return { ...cursor, size: res.size, names };
}

// ── The leader's record ─────────────────────────────────────────────────────

const AT_KEY = (sid: string) => `session-ledger-at:${sid}`;
const NAMES_KEY = (sid: string) => `session-ledger:${sid}`;
/** A session whose transcript could not be read is asked again after this long (by the walk). */
export const MISS_RETRY_MS = 24 * 60 * 60_000;

/**
 * The kept cursor: where the scan reached, the file's size then, when a step last found no
 * transcript, and `pending`: names were found that the session's document does not hold yet (its
 * resync was asked for; a restart before it ran asks again).
 */
export interface KeptCursor extends LedgerCursor { size: number; missingAt?: number; pending?: true }

/** The cursor kept for a session (null: never scanned). */
export function ledgerCursorOf(index: SearchIndex, sid: string): KeptCursor | null {
  const raw = index.readHostMeta(AT_KEY(sid));
  if (!raw) return null;
  try {
    // `missAt` (the first release) is not read: it also marked sessions whose host did not answer yet.
    const v = JSON.parse(raw) as { epoch?: unknown; at?: unknown; size?: unknown; missingAt?: unknown; pending?: unknown };
    if (typeof v.at !== 'number' || typeof v.size !== 'number') return null;
    return {
      epoch: typeof v.epoch === 'string' ? v.epoch : null, at: v.at, size: v.size,
      ...(typeof v.missingAt === 'number' ? { missingAt: v.missingAt } : {}), ...(v.pending === true ? { pending: true as const } : {}),
    };
  } catch {
    return null;
  }
}

/** The file names kept for a session. */
export function ledgerNamesOf(index: SearchIndex, sid: string): string[] {
  const raw = index.readHostMeta(NAMES_KEY(sid));
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string') : [];
  } catch {
    return [];
  }
}

/** One kept step: the names it added, the whole kept list, and where the cursor stands. */
export interface LedgerAdvance {
  added: string[];
  names: string[];
  /** The cursor has not reached the file's end. */
  behind: boolean;
  /** The step read further (or read a replaced file from its start). */
  moved: boolean;
}

/**
 * One step of a session's ledger, kept. Null: the step could not run (no transcript where it was
 * looked for, a host that does not answer the read, the index busy): what was kept stays, and a
 * transcript its host found missing is marked (missingAt) so the walk asks again only after MISS_RETRY_MS.
 */
export async function advanceSessionLedger(index: SearchIndex, session: Pick<SessionRecord, 'claudeSessionId' | 'host' | 'cwd'>): Promise<LedgerAdvance | null> {
  const sid = session.claudeSessionId;
  // One step of a session at a time (a sync and the walk): two from the same cursor read it twice.
  if (!sid || stepping.has(sid)) return null;
  stepping.add(sid);
  try {
    return await advanceOnce(index, sid, session);
  } finally {
    stepping.delete(sid);
  }
}

const stepping = new Set<string>();

async function advanceOnce(index: SearchIndex, sid: string, session: Pick<SessionRecord, 'claudeSessionId' | 'host' | 'cwd'>): Promise<LedgerAdvance | null> {
  const kept = ledgerCursorOf(index, sid);
  // Found missing a moment ago (a session of another engine, or one with no transcript yet): each
  // sync would walk the host's project folders again for it.
  if (kept?.missingAt !== undefined && Date.now() - kept.missingAt < SYNC_MISS_HOLD_MS) return null;
  let step: LedgerStep | LedgerMissing | null;
  try {
    step = await readSessionLedger(session as SessionRecord, kept && { epoch: kept.epoch, at: kept.at });
  } catch (err) {
    log.memory.debug('search: session ledger step failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
  if (step && 'missing' in step) {
    const { epoch, at, size } = kept ?? { epoch: null, at: 0, size: 0 };
    keep(index, () => index.writeHostMeta(AT_KEY(sid), JSON.stringify({ epoch, at, size, missingAt: Date.now() })));
    return null;
  }
  if (!step || typeof step.at !== 'number' || typeof step.size !== 'number' || !Array.isArray(step.names)) return null;
  const names = ledgerNamesOf(index, sid);
  const have = new Set(names);
  const added: string[] = [];
  for (const n of step.names) {
    if (typeof n !== 'string' || have.has(n) || names.length >= MAX_NAMES) continue;
    have.add(n); names.push(n); added.push(n);
  }
  const moved = !kept || !sameStreamEpoch(kept.epoch, step.epoch) || kept.at !== step.at;
  // The same file under a new st.dev still rewrites the cursor: an older host compares it whole.
  const changed = moved || kept.epoch !== step.epoch || kept.size !== step.size || kept.missingAt !== undefined; // raw-epoch-ok
  const ok = keep(index, () => {
    if (added.length) index.writeHostMeta(NAMES_KEY(sid), JSON.stringify(names));
    if (changed) index.writeHostMeta(AT_KEY(sid), JSON.stringify({ epoch: step.epoch, at: step.at, size: step.size, ...(kept?.pending ? { pending: true } : {}) }));
  });
  // Not kept (the index busy): as if the step had not run; the next one reads the same bytes.
  if (!ok) return null;
  return { added, names, behind: step.at < step.size, moved };
}

/**
 * Write the ledger's keys in one transaction that never waits for another connection's lock (the
 * passage worker's vector pass writes the same file; a wait holds the loop up to the busy timeout).
 * False: busy, nothing written.
 */
function keep(index: SearchIndex, write: () => void): boolean {
  try {
    writeWithoutWaiting(index.db, () => index.db.transaction(write)());
    return true;
  } catch {
    return false;
  }
}

/** Mark (true) or clear (false) that the session's document lacks names the ledger holds (KeptCursor.pending). */
export function markLedgerPending(index: SearchIndex, sid: string, pending: boolean): void {
  const kept = ledgerCursorOf(index, sid);
  if (!kept || (kept.pending === true) === pending) return;
  const { pending: _was, ...rest } = kept;
  keep(index, () => index.writeHostMeta(AT_KEY(sid), JSON.stringify(pending ? { ...rest, pending: true } : rest)));
}

/** Forget a session's ledger (deleted, or never to be indexed). */
export function dropSessionLedger(index: SearchIndex, sid: string): void {
  keep(index, () => {
    index.writeHostMeta(AT_KEY(sid), null);
    index.writeHostMeta(NAMES_KEY(sid), null);
  });
}
