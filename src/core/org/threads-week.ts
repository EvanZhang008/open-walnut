/**
 * A closed thread past its week (CLOSED_KEEP_MS) is out of sight and stays stored: no list shows it,
 * and nothing deletes it, for it may hold his words or an answer that stand nowhere else. A call that names
 * it by its id finds it all the same (threads-named.ts), and so does a search (search/thread-index.ts). The database leaves such rows out as it reads (threads-db.ts readNodeRows); this is
 * the same rule for a threads file, which is read whole. Which cards it takes: threads-model.ts
 * closedSinceMs, and never one that a thread in sight hangs under. Pure.
 */
import { CLOSED_KEEP_MS, closedSinceMs, type OrgThread, type ThreadsFile } from './threads-model.js';
import { withMessagesOf } from './threads-merge.js';
import { answerTo, cardSays } from './thread-said.js';
import { parentIds } from './thread-layers-view.js';

/** The ids out of sight at `now`, and when the next one goes. */
function pastWeek(threads: readonly OrgThread[], now: number): { ids: Set<string>; until: number } {
  const ids = new Set<string>();
  let until = Infinity;
  for (const t of threads) {
    const since = closedSinceMs(t);
    if (since === null) continue;
    if (now - since > CLOSED_KEEP_MS) ids.add(t.id); else until = Math.min(until, since + CLOSED_KEEP_MS + 1);
  }
  // A parent in sight holds its own parent: again until none comes back.
  for (let size = -1; ids.size && ids.size !== size;) {
    size = ids.size;
    for (const id of parentIds(threads.filter((t) => !ids.has(t.id)))) ids.delete(id);
  }
  return { ids, until };
}

/** `stored` as its readers see it, and until when; `stored` itself when every card is in sight. */
export function inSight<F extends Pick<ThreadsFile, 'threads'>>(stored: F, now = Date.now()): { file: F; until: number } {
  const { ids, until } = pastWeek(stored.threads, now);
  return { file: ids.size ? { ...stored, threads: stored.threads.filter((t) => !ids.has(t.id)) } : stored, until };
}

/** The words on a card, by either side, each once: an ordinary write also files an old answer as the reply it is, which says nothing new. */
function wordsOn(t: OrgThread): Set<string> {
  const heads = [t.opener, ...t.messages], replies = heads.flatMap((h) => h?.replies ?? []);
  return new Set([cardSays(t)?.text, t.ask, ...heads.map((h) => h?.text), ...t.messages.map((m) => answerTo(m)?.text), ...replies.flatMap((r) => [r.text, r.ask])].filter((x): x is string => !!x));
}
/** Something new was said on `t`, by either side, since it was `old`: the same words once more too, when they are of a later time. */
function saidSince(old: OrgThread, t: OrgThread): boolean {
  const had = wordsOn(old), later = (r: { at?: string; filedAt?: string }): boolean => (r.filedAt ?? r.at ?? '') > old.updatedAt, count = (x: OrgThread): number => [x.opener, ...x.messages].flatMap((h) => h?.replies ?? []).filter(later).length;
  return t.messages.length > old.messages.length || [...wordsOn(t)].some((x) => !had.has(x)) || count(t) > count(old);
}

/**
 * `step` made on `seen` and the cards `past` beside it, which the call names and which are out of sight
 * (threads-named.ts). One it leaves as it was stays where it was: it is not in what comes back. One that something
 * new was said on and that is left closed is in sight again for a week, its close time its own: what was said on it must be found. Anything
 * else on it is stored and it stays out of sight, its close as it was: his close of it once more, a mark (a number, a read), its title,
 * its line of where it stands.
 */
export function writeBeside(seen: ThreadsFile, past: readonly OrgThread[], step: (seen: ThreadsFile) => ThreadsFile, now = Date.now()): ThreadsFile {
  if (!past.length) return step(seen);
  const given = { ...seen, threads: [...seen.threads, ...past] }, was = new Map(past.map((t) => [t.id, JSON.stringify(t)])), by = new Map(past.map((t) => [t.id, t]));
  const first = step(given), shut = (t: OrgThread): OrgThread => { const old = by.get(t.id); return old?.closed && t.closed && !t.mergedInto && !t.movedTo && t.closed.at !== old.closed.at ? { ...t, closed: { ...t.closed, at: old.closed.at } } : t; };
  const made = { ...first, threads: first.threads.map(shut) };
  const same = (t: OrgThread) => was.get(t.id) === JSON.stringify(t);
  const threads = made.threads.filter((t) => !was.has(t.id) || !same(t));
  if (threads.length === seen.threads.length && threads.every((t, i) => t === seen.threads[i])) return seen;
  const gone = pastWeek(threads.filter((t) => was.has(t.id) && saidSince(by.get(t.id)!, t)), now).ids;
  return { ...made, threads: gone.size ? threads.map((t) => (gone.has(t.id) ? { ...t, heldUntil: new Date(now).toISOString() } : t)) : threads };
}

/**
 * `step` made on what is in sight, and on the cards out of it that `named` holds; the rest put back where it stood. A card written
 * again under the id of one out of sight, which the step was not shown, keeps that one's messages too.
 */
export function writeInSight(stored: ThreadsFile, step: (seen: ThreadsFile) => ThreadsFile, named: ReadonlySet<string> = new Set(), now = Date.now()): ThreadsFile {
  const { file: seen } = inSight(stored, now);
  if (seen === stored) return step(stored);
  const shown = new Set(seen.threads.map((t) => t.id)), past = stored.threads.filter((t) => !shown.has(t.id)), beside = past.filter((t) => namesIt(t, named));
  const made = writeBeside(seen, beside, step, now);
  if (made === seen) return stored;
  const threads = [...made.threads];
  stored.threads.forEach((t, i) => {
    if (shown.has(t.id)) return;
    const again = threads.findIndex((m) => m.id === t.id);
    if (again < 0) threads.splice(Math.min(i, threads.length), 0, t); else if (!beside.includes(t)) threads[again] = withMessagesOf(threads[again]!, t);
  });
  return { ...made, threads };
}

/** `t` is named: by its own id, or by that of a card merged into it (OrgThread.was). */
export const namesIt = (t: Pick<OrgThread, 'id' | 'was'>, named: ReadonlySet<string>): boolean => named.size > 0 && (named.has(t.id) || (Array.isArray(t.was) && t.was.some((id) => named.has(id))));
