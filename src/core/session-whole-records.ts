/**
 * The whole records (prompt texts included) of the sessions looked up one at a time
 * (getSessionByClaudeId, getSessionsForTask), held while the session store's snapshot says the
 * database has not moved under them.
 *
 * 2026-12-08, the Mac server's SQLite reader meter over 31 minutes: those two lookups read about
 * 28,000 rows whole, 716 MB of row text (a live lead's row is 25 to 90 KB: its routing notes and
 * turn titles), almost all of it the same rows again a few seconds later, for a record nobody had
 * changed. Each read was a fresh string from SQLite and a fresh JSON.parse of it.
 *
 * The tracker decides when an entry may be used (session-tracker.ts wholeReadSnapshot): only while
 * the snapshot is current, never inside a write section of this process. An entry is valid for one
 * store version (which open of the database and its `data_version`), and the tracker forgets an id
 * whenever it patches that row, so a hit is the row as stored now. Callers get a copy (copyRecord):
 * they were always handed objects of their own and some edit them.
 */
import type { SessionRecord } from './types.js';
import { registerMemoryHolder, sampledStringChars } from './observability/memory-ledger.js';

/**
 * The rows looked up most are the live sessions' (93 on the Mac, 2026-12-08), and a stopped one now
 * and then. At 96 the first 31 minutes had 24,435 hits and 4,424 misses, the misses mostly live rows
 * pushed out (25 KB each), and the holder stayed under 15 MB; 160 holds every live row and the
 * stopped ones looked up beside them, within its 24 MB budget.
 */
export const WHOLE_RECORDS_MAX = 160;

const held = new Map<string, SessionRecord>();
let heldVersion: string | null = null;
const stats = { hits: 0, misses: 0, forgotten: 0, cleared: 0 };

registerMemoryHolder({
  name: 'session-tracker.whole-records',
  budgetBytes: 24 * 1024 * 1024,
  read: () => ({ entries: held.size, chars: sampledStringChars([...held.values()]) }),
});

function atVersion(version: string): void {
  if (heldVersion === version) return;
  if (held.size > 0) stats.cleared += 1;
  held.clear();
  heldVersion = version;
}

/** The record held for `id` at this store version, as a copy of its own, else null. */
export function heldWholeRecord(id: string, version: string): SessionRecord | null {
  atVersion(version);
  const rec = held.get(id);
  if (!rec) { stats.misses += 1; return null; }
  stats.hits += 1;
  // Most recently used last.
  held.delete(id);
  held.set(id, rec);
  return copyRecord(rec);
}

/** Hold a record just read whole at this store version; hands back a copy for the caller. */
export function holdWholeRecord(rec: SessionRecord, version: string): SessionRecord {
  atVersion(version);
  held.delete(rec.claudeSessionId);
  held.set(rec.claudeSessionId, rec);
  while (held.size > WHOLE_RECORDS_MAX) {
    const oldest = held.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    held.delete(oldest);
  }
  return copyRecord(rec);
}

/** Rows this process just wrote (the snapshot's patch): their held records are stale. */
export function forgetWholeRecords(ids: Iterable<string>): void {
  for (const id of ids) if (held.delete(id)) stats.forgotten += 1;
}

/** The snapshot was dropped: nothing held can be trusted. */
export function clearWholeRecords(): void {
  if (held.size > 0) stats.cleared += 1;
  held.clear();
  heldVersion = null;
}

/**
 * A copy the caller may edit: the record and each of its top-level arrays and plain objects are
 * new (what the code edits in place: a pushed history entry, a profile field). Strings are shared.
 */
export function copyRecord(rec: SessionRecord): SessionRecord {
  const out: Record<string, unknown> = { ...rec };
  for (const key of Object.keys(out)) {
    const v = out[key];
    if (Array.isArray(v)) out[key] = v.slice();
    else if (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) out[key] = { ...(v as object) };
  }
  return out as unknown as SessionRecord;
}

export function wholeRecordStats(): Readonly<typeof stats> & { entries: number } {
  return { ...stats, entries: held.size };
}

export function _resetWholeRecordsForTesting(): void {
  clearWholeRecords();
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] = 0;
}
