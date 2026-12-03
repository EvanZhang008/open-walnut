/**
 * The tellings one answered card got (card-full.ts), kept WITH the card (`OrgThread.fullTold`), so a
 * restart never resets them (2026-12-02: a card was told the same gap three times with a cap of two,
 * the count kept in memory and lost on each deploy). Written by Walnut alone, quietly: nothing he sees
 * changes, no change event. An older version keeps it unread (normalizeThread spreads unknown fields).
 */
import type { OrgThread } from './threads-model.js';

/** How many tellings, the card signatures told (newest last), and when the last one was. */
export interface ThreadFullTold {
  count: number;
  sigs: string[];
  at: string;
}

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

/** Keep `told` on the card `threadId` of `taskId`. Never throws; a server that keeps no threads keeps none. */
export async function keepFullTold(taskId: string, threadId: string, told: { count: number; sigs: readonly string[]; at: number }): Promise<void> {
  const [{ isFollower }, { readThreads, writeThreadsFor }] = await Promise.all([import('../server-role.js'), import('./threads-store.js')]);
  // A card that is not (or no longer) in the store keeps nothing, and no file is made for it.
  if (isFollower() || !(await readThreads(taskId)).threads.some((t) => t.id === threadId)) return;
  const mark: ThreadFullTold = { count: told.count, sigs: told.sigs.slice(-SIGS_KEPT), at: new Date(told.at).toISOString() };
  await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t: OrgThread) => (t.id === threadId ? { ...t, fullTold: mark } : t)) }, out: undefined }));
}
