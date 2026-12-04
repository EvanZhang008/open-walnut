/**
 * The tellings one answered card got (card-full.ts), kept WITH the card (`OrgThread.fullTold`), so a
 * restart never resets them (2026-12-02: a card was told the same gap three times with a cap of two,
 * the count kept in memory and lost on each deploy). Written by Walnut alone, quietly: nothing he sees
 * changes, no change event. An older version keeps it unread (normalizeThread spreads unknown fields).
 */

/**
 * How many tellings, the card signatures told (newest last), the gaps told in the model's words
 * (`gaps`, newest last; a record an older version wrote has none), and when the last one was.
 */
export interface ThreadFullTold {
  count: number;
  sigs: string[];
  gaps?: string[];
  at: string;
}

/** A card's tellings count for this long after the last one (the window slides with each telling). */
export const TOLD_WINDOW_MS = 24 * 3_600_000;
/** At most this many signatures are kept (TELL_MAX in card-full.ts is the reason a list is kept at all). */
const SIGS_KEPT = 4;
const SIG_MAX = 64;
/** A gap as told is the model's words for it, at most this long (card-whole.ts MISSING_MAX). */
const GAP_MAX = 200;

const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.length <= max).slice(-SIGS_KEPT) : []);

/** The stored record as read from disk, or null when it is not one. Pure. */
export function normalizeFullTold(v: unknown): ThreadFullTold | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Partial<ThreadFullTold>;
  if (!(typeof r.count === 'number' && Number.isInteger(r.count) && r.count > 0)) return null;
  if (!(typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)))) return null;
  const gaps = strings(r.gaps, GAP_MAX);
  return { count: r.count, sigs: strings(r.sigs, SIG_MAX), ...(gaps.length ? { gaps } : {}), at: r.at };
}

/**
 * Words of a gap that say only that something is unplaced, never which thing: two gaps are one by the
 * other words they share. Number words count as their digits ("four reviews" is "4 reviews").
 */
const GAP_FILLER = new Set(('a an and any are as at be been being by card cards described each explained for from given has have he him his how identified '
  + 'in is it its listed mentioned name named names no nor not of on one ones only or other place placed said say says some specified stated still '
  + 'summary that the their them these they this those title to unclear unknown unnamed unsaid was were what whether which who whom whose with '
  + 'without written you your').split(' '));
const NUMBER_WORDS: Readonly<Record<string, string>> = { two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12' };
function gapWords(gap: string): Set<string> {
  const out = new Set<string>();
  for (const raw of gap.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (GAP_FILLER.has(raw)) continue;
    const w = NUMBER_WORDS[raw] ?? raw.replace(/(?<=\p{L}{3}[^s])s$/u, '');
    if (w.length > 2 || /\d/.test(w)) out.add(w);
  }
  return out;
}

/**
 * Two of the model's wordings name the same gap (2026-12-04: one card was told "the four reviews ... are
 * not named or described" twice in four minutes, in other words, once per line its writer wrote): they
 * share at least three words that say which thing, and those are at least two thirds of the words of the
 * longer one (or the same two words and no other). Gaps on one card share its subject's words ("the bakery order"), so fewer shared, or a
 * wording that adds a thing of its own ("... fixed by which change"), is another gap (review 2026-12-04:
 * a lower bar took five of six different gaps for one). A swallowed gap is never told, so when unsure it
 * is told. Made for the model's English wording: a gap written in a script with no spaces (Chinese) is
 * one word here and never the same, so it is always told as before. Pure.
 */
export function sameGap(a: string, b: string): boolean {
  const x = gapWords(a);
  const y = gapWords(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  // The same words again ("which changes still wait", twice) are the same gap at two words too.
  if (shared >= 2 && shared === x.size && shared === y.size) return true;
  return shared >= 3 && shared * 3 >= Math.max(x.size, y.size) * 2;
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
  const gaps = [...new Set([...(older.gaps ?? []), ...(newer.gaps ?? [])])].slice(-SIGS_KEPT);
  return { count: Math.max(stored.count, mark.count), sigs: [...new Set([...older.sigs, ...newer.sigs])].slice(-SIGS_KEPT), ...(gaps.length ? { gaps } : {}), at: newer.at };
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
export async function keepFullTold(taskId: string, threadId: string, told: { count: number; sigs: readonly string[]; gaps: readonly string[]; at: number }): Promise<void> {
  const [{ isFollower }, { markFullTold, readThreads }] = await Promise.all([import('../server-role.js'), import('./threads-store.js')]);
  // A card that is not (or no longer) in the store keeps nothing, and no file is made for it.
  if (isFollower() || !(await readThreads(taskId)).threads.some((t) => t.id === threadId)) return;
  const gaps = told.gaps.map((g) => g.slice(0, GAP_MAX)).slice(-SIGS_KEPT);
  await markFullTold(taskId, threadId, { count: told.count, sigs: told.sigs.slice(-SIGS_KEPT), ...(gaps.length ? { gaps } : {}), at: new Date(told.at).toISOString() });
}
