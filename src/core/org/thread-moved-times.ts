/**
 * Step `moved_times`, for the one-shape runner (thread-one-shape-steps.ts): until 2027-01-01 a card line with no words that named a
 * Request took the words that stood there for words said again, and gave them the time it was read at. An answer of hours ago stood as
 * new. Each such reply goes back to the time the card got it (`filedAt`); nothing else of it changes.
 *
 * Told by the marks that write left: words of the card's summary, no decision, with a note that others waited (`othersWaited`), and a time
 * later than the one they were filed at. That note holds the time they were filed at, or the later one where that write put it there too;
 * any other time was noted by something else. Words said again leave the same marks, and were on the card at that first time too. One that answers a message of his that came after that first time stays as it is
 * (`asked_after`: they were said again for it, or stand under the wrong one), and so does one without which a message of his would wait
 * otherwise (`waits_otherwise`). Both are counted. Pure.
 */
import { waitsOn } from './thread-merged-back.js';
import { headsOf, isRaw, refOf, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';

export interface MovedTimes { made: Raw; put: string[]; left: Array<{ reply: string; why: 'asked_after' | 'waits_otherwise' }> }

const isMoved = (r: Raw): boolean => r.from === 'summary' && r.kind !== 'ask' && typeof r.filedAt === 'string' && typeof r.at === 'string' && r.at > r.filedAt && (r.othersWaited === r.filedAt || r.othersWaited === r.at);

export function movedTimes(kept: Raw, read: ReadBy): MovedTimes {
  const out: MovedTimes = { made: kept, put: [], left: [] }, heads = headsOf(kept).filter(isRaw);
  for (const head of heads) for (const r of repliesIn(head).filter(isMoved)) {
    const reply = refOf(r), nos = Array.isArray(r.for) ? r.for : [];
    const his = [head, ...heads.filter((h) => h !== kept.opener && nos.includes(h.req) && (h.reqNode ?? '') === (head.reqNode ?? ''))];
    if (his.some((h) => h !== kept.opener && String(h.at) > String(r.filedAt))) { out.left.push({ reply, why: 'asked_after' }); continue; }
    const made = withHeads(out.made, (h) => (repliesIn(h).some((x) => refOf(x) === reply && isMoved(x)) ? { ...h, replies: (h.replies as unknown[]).map((x) => (isRaw(x) && refOf(x) === reply && isMoved(x) ? { ...x, at: x.filedAt } : x)) } : h));
    const [was, is] = [waitsOn(out.made, read), waitsOn(made, read)];
    if (was.size !== is.size || [...was].some((x) => !is.has(x))) { out.left.push({ reply, why: 'waits_otherwise' }); continue; }
    out.made = made; out.put.push(reply);
  }
  return out;
}
