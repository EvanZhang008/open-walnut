/**
 * A card line that names a thread a merge put under another one (reply-card-decision.ts cardsNowRead
 * sets `named`: threadIdNow maps the merged id to the thread it went into). 2026-12-15: a line
 * `thread=<merged> title= apart=` rewrote the target's title and summary to the merged thread's.
 * The one rule, at every door that writes a turn's lines (the turn's end: reply-card-merged.ts
 * afterMerges; the Stop check: reply-card-stop.ts):
 *  - such a line never writes the target's title: the subject it was first given stays; with
 *    threads_explicit_open, nor its latest= (the target's TL;DR is its own: 2026-12-18 QA cw7 r2, a merged
 *    thread's latest= became the parent's), nor a Request's title there;
 *  - without `apart` it is the target's line otherwise (the matter is one now): its state and words
 *    are written as a line naming the target would write them;
 *  - with `apart` (another matter than the open ones: thread-for-now.ts apartOf) it contradicts the
 *    merge: nothing of it is written on the target, the session is told to take the merged thread's
 *    messages out with thread_split, naming both ids. Walnut never undoes a merge by itself.
 * Its words above it are still filed as the reply under his messages either way (reply-part-answers.ts
 * reads the turn's lines whole). Pure.
 */
import { apartOf } from './thread-for-now.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import type { CardTag } from '../../lib/card-tag.js';

/** What the session is told of a line kept apart through a merged id: nothing of it was written. */
export const namedApartWhy = (c: Pick<CardTag, 'thread' | 'named'>): string =>
  `${c.named} was merged into ${c.thread}, and your line for ${c.named} keeps it apart: nothing of that line was written on ${c.thread}. If ${c.named} is another matter, take its messages out of ${c.thread} with thread_split, then write its own line.`;

/** What the session is told of a title on a line through a merged id: the thread keeps its own. */
export const namedTitleWhy = (c: Pick<CardTag, 'thread' | 'named'>): string =>
  `${c.named} was merged into ${c.thread}: a line naming ${c.named} does not change ${c.thread}'s title; its state and words were written there.`;

/** threads_explicit_open: what the session is told of a latest= on a line through a merged id: the thread it went into keeps its own TL;DR. */
export const namedLatestWhy = (c: Pick<CardTag, 'thread' | 'named'>): string =>
  `${c.named} was merged into ${c.thread}: a line naming ${c.named} does not change ${c.thread}'s TL;DR (its latest=); write ${c.named}'s own with thread_update {"id":"${c.named}","tldr":"..."}, and ${c.thread}'s on a line naming it.`;

/** Whether a line titles a Request (lib/card-said-places.ts requestTitled). */
export const titlesRequest = (c: Pick<CardTag, 'request' | 'requestAbout'>): boolean => c.request !== undefined || !!c.requestAbout;

/** What the session is told of a Request's title on a line through a merged id: it names the Requests of a thread that is gone, so it is written on none. */
export const namedRequestWhy = (c: Pick<CardTag, 'thread' | 'named' | 'request'>): string =>
  `${c.named} was merged into ${c.thread}: a line naming ${c.named} titles no Request there; send thread_update {"id":"${c.thread}","request":{"in":"${typeof c.request === 'number' && c.request ? `#${c.request}` : '#<his message>'}","title":"..."}}.`;

/**
 * The lines a door writes: each through a merged id without its title, none kept apart through one.
 * `refuse`: each is told (the turn's end); none at the Stop check, so it is told once. Pure but for `refuse`.
 */
export function namedLinesNow(cards: readonly CardTag[], refuse?: (...rs: LineRefusal[]) => void): CardTag[] {
  const out: CardTag[] = [];
  for (const c of cards) {
    // A merge line moves its thread and writes nothing of it here (writeMerges ran on it before).
    if (!c.named || c.merge) { out.push(c); continue; }
    if (apartOf(c)) { refuse?.(refusal.unread(namedApartWhy(c), c.thread)); continue; }
    // The target's TL;DR is its own too; the merged thread's is written on it (thread_update tldr).
    const latest = !!c.latest;
    if (!c.title && !latest && !titlesRequest(c)) { out.push(c); continue; }
    const next = { ...c };
    if (c.title) { delete next.title; refuse?.(refusal.unread(namedTitleWhy(c), c.thread)); }
    if (titlesRequest(c)) { delete next.request; delete next.requestTitle; delete next.requestAbout; refuse?.(refusal.unread(namedRequestWhy(c), c.thread)); }
    if (latest) { delete next.latest; refuse?.(refusal.unread(namedLatestWhy(c), c.thread)); }
    out.push(next);
  }
  return out;
}
