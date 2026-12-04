/**
 * The tellings one answered card got (card-full.ts), kept WITH the card (`OrgThread.fullTold`), so a
 * restart never resets them (2026-12-02: a card was told the same gap three times with a cap of two,
 * the count kept in memory and lost on each deploy). Written by Walnut alone, quietly: nothing he sees
 * changes, no change event. An older version keeps it unread (normalizeThread spreads unknown fields).
 */

/** How many tellings, the card signatures told (newest last), and when the last one was. */
export interface ThreadFullTold {
  count: number;
  sigs: string[];
  at: string;
}

/** A card's tellings count for this long after the last one (the window slides with each telling). */
export const TOLD_WINDOW_MS = 24 * 3_600_000;
/** At most this many signatures are kept (TELL_MAX in card-full.ts is the reason a list is kept at all). */
const SIGS_KEPT = 4;
const SIG_MAX = 64;

/** The stored record as read from disk, or null when it is not one. Pure. */
export function normalizeFullTold(v: unknown): ThreadFullTold | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Partial<ThreadFullTold>;
  if (!(typeof r.count === 'number' && Number.isInteger(r.count) && r.count > 0)) return null;
  if (!(typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)))) return null;
  const sigs = Array.isArray(r.sigs) ? r.sigs.filter((s): s is string => typeof s === 'string' && s.length <= SIG_MAX).slice(-SIGS_KEPT) : [];
  return { count: r.count, sigs, at: r.at };
}

/**
 * The record a write keeps: `mark`, unless the card's stored record is within the window of it and
 * counts more. Two tellings close together are two writes whose order is not kept; the later one to
 * land never lowers the count (2026-12-03 review: count 1 landing after count 2, then a restart, gave
 * a third telling). The later `at`, the signatures of both. Pure.
 */
export function mergeFullTold(stored: ThreadFullTold | undefined, mark: ThreadFullTold): ThreadFullTold {
  if (!stored) return mark;
  const a = Date.parse(stored.at);
  const b = Date.parse(mark.at);
  if (!Number.isFinite(a) || Math.abs(b - a) > TOLD_WINDOW_MS) return b >= a || !Number.isFinite(a) ? mark : stored;
  const [older, newer] = a <= b ? [stored, mark] : [mark, stored];
  return { count: Math.max(stored.count, mark.count), sigs: [...new Set([...older.sigs, ...newer.sigs])].slice(-SIGS_KEPT), at: newer.at };
}

/** Walnut's own bookkeeping on a card, never part of a read: its tellings, and its card read (ask-read-mark.ts). */
const BOOKKEEPING: ReadonlySet<string> = new Set(['fullTold', 'askRead']);

/**
 * `body` without any card's `fullTold` or `askRead`: Walnut's own bookkeeping, never part of a read
 * (the /api/v1 thread reads and the agents' thread_get and thread_list, which read through them).
 * Copies only what holds one; never changes `body` (readers share one parse of a node). Pure.
 */
export function withoutFullTold<T>(body: T): T {
  return strip(body) as T;
}
function strip(v: unknown): unknown {
  if (Array.isArray(v)) {
    let changed = false;
    const out = v.map((x) => { const y = strip(x); if (y !== x) changed = true; return y; });
    return changed ? out : v;
  }
  if (!v || typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) return v;
  let out: Record<string, unknown> | null = null;
  for (const [k, x] of Object.entries(v)) {
    if (BOOKKEEPING.has(k)) { out ??= { ...(v as Record<string, unknown>) }; delete out[k]; continue; }
    const y = strip(x);
    if (y !== x) { out ??= { ...(v as Record<string, unknown>) }; out[k] = y; }
  }
  return out ?? v;
}

/** Keep `told` on the card `threadId` of `taskId`. Never throws; a server that keeps no threads keeps none. */
export async function keepFullTold(taskId: string, threadId: string, told: { count: number; sigs: readonly string[]; at: number }): Promise<void> {
  const [{ isFollower }, { markFullTold, readThreads }] = await Promise.all([import('../server-role.js'), import('./threads-store.js')]);
  // A card that is not (or no longer) in the store keeps nothing, and no file is made for it.
  if (isFollower() || !(await readThreads(taskId)).threads.some((t) => t.id === threadId)) return;
  await markFullTold(taskId, threadId, { count: told.count, sigs: told.sigs.slice(-SIGS_KEPT), at: new Date(told.at).toISOString() });
}
