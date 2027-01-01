/**
 * Step `moved_times`, for the one-shape runner (thread-one-shape-steps.ts): until 2027-01-01 a card line with no words that named a
 * Request took the words that stood there for words said again, and gave them the time it was read at. An answer of hours ago stood as
 * new. Each such reply goes back to the time the card got it (`filedAt`); nothing else of it changes.
 *
 * Told by the times alone: words of the card's summary, no decision, whose time is later than the one they were filed at by more than
 * one write takes (ONE_WRITE_MS). That write left a note too, that others waited (`othersWaited`), with one of the two times; a reply put
 * back under its message since (the step `placed`) has lost it, so it only says how sure this is: with no note an answer may have grown, and
 * is of the time it grew, so it stays (`may_have_grown`), and words that answer none of his may be said again by a line that names a Request, which
 * gives them its time (`may_be_said_again`); any other goes back and is counted in `unmarked`. Words said again leave the same
 * times, and were on the card at the first one too. One that answers a message of his that came after that first time stays as it is
 * (`asked_after`: they were said again for it, or stand under the wrong one), and so does one without which a message of his would wait
 * otherwise (`waits_otherwise`). All are counted. Pure.
 */
import { waitsOn } from './thread-merged-back.js';
import { headsOf, isRaw, refOf, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';

export interface MovedTimes { made: Raw; put: string[]; /** Of `put`, those with no note of that write. */ unmarked: string[]; left: Array<{ reply: string; why: 'asked_after' | 'waits_otherwise' | 'may_have_grown' | 'may_be_said_again' }> }

/** The times of one write differ by moments; the write looked for came in a later turn. */
const ONE_WRITE_MS = 60_000;
const isMoved = (r: Raw): boolean => r.from === 'summary' && r.kind !== 'ask' && Date.parse(String(r.at)) - Date.parse(String(r.filedAt)) > ONE_WRITE_MS;
const isMarked = (r: Raw): boolean => r.othersWaited !== undefined && (r.othersWaited === r.filedAt || r.othersWaited === r.at);

export function movedTimes(kept: Raw, read: ReadBy): MovedTimes {
  const out: MovedTimes = { made: kept, put: [], unmarked: [], left: [] }, heads = headsOf(kept).filter(isRaw);
  for (const head of heads) for (const r of repliesIn(head).filter(isMoved)) {
    const reply = refOf(r), nos = Array.isArray(r.for) ? r.for : [];
    if (!isMarked(r) && (r.kind === 'answer' || r.noAnswer)) { out.left.push({ reply, why: r.kind === 'answer' ? 'may_have_grown' : 'may_be_said_again' }); continue; }
    const his = [head, ...heads.filter((h) => h !== kept.opener && nos.includes(h.req) && (h.reqNode ?? '') === (head.reqNode ?? ''))];
    if (his.some((h) => h !== kept.opener && String(h.at) > String(r.filedAt))) { out.left.push({ reply, why: 'asked_after' }); continue; }
    const made = withHeads(out.made, (h) => (repliesIn(h).some((x) => refOf(x) === reply && isMoved(x)) ? { ...h, replies: (h.replies as unknown[]).map((x) => (isRaw(x) && refOf(x) === reply && isMoved(x) ? { ...x, at: x.filedAt } : x)) } : h));
    const [was, is] = [waitsOn(out.made, read), waitsOn(made, read)];
    if (was.size !== is.size || [...was].some((x) => !is.has(x))) { out.left.push({ reply, why: 'waits_otherwise' }); continue; }
    out.made = made; out.put.push(reply); if (!isMarked(r)) out.unmarked.push(reply);
  }
  return out;
}
