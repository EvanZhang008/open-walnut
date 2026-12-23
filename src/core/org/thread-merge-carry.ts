/**
 * What a merge carries onto the kept card: one rule for every merge that carries (threads-model.ts
 * mergeThreads), so a merge never takes words off the kept card that the moving card's words do not
 * hold (2026-12-06, production: a status answer opened a hidden thread whose first post was one line
 * of progress; Walnut's thread check merged it into an answered card whose result he had not read,
 * and the older rule for two cards the node opened made that progress line the summary, the result
 * gone from his card).
 *
 * One card's words go on top as the summary, the other's under it as its earlier note:
 *  - a result he has not read (a card in his sight, answered or needs, whose summary or first post
 *    he has not read, or a status line's words above such a result: thread-words-over.ts heldResult)
 *    is never put under words that are not one: progress, or a result he has read;
 *  - words of progress (a card in any state but answered or needs: progressState) never go above a result on
 *    a card he can see, read or unread (review of 2026-12-06: an acknowledged card came back to
 *    review with one line of progress on top);
 *  - otherwise the newer goes on top, except a moving result he already acknowledged (resultKnown);
 *  - a kept card with no summary takes the moving card's words as its summary (its first post stays).
 * A moving unread result on top puts the card in his sight (threads-model.ts mergeThreads: `raises`).
 * A result he has not read is never cut: where it does not fit whole on one card with the other's
 * words, only his own merge goes through, the top whole and the rest cut with a mark (carriedSummaryOf
 * `cutUnread`); progress, or words he has read, that do not fit are cut with the mark and the merge
 * goes through. A note that holds no result he has not read is marked so (`seenNote`): his reading
 * time then counts the summary's own words, and no existing card's reading changes.
 * The card on top keeps its own words, writer and time, so a kept result stays unread exactly as it
 * was; the earlier note it held stays in its note, with the other card's words added. A moving card
 * the node opened (its first post, `opener`) with no summary of its own brings that post as its
 * words; one with a summary brings its first post too while he has not read it, or when he wrote it
 * himself (read from the start, yet his request), and the summary does not say it (it has no other
 * place once the card is gone). A status line's words above a held result
 * are progress about it: the result is the card's words, the line's are left to the node's chat
 * (review r1 of threads_line_words_current). Pure.
 */
import { THREAD_REPLY_MAX, type OrgThread } from './threads-model.js';
import { exchangesOf, hisOpener, summaryUnread } from './thread-view.js';
import { heldResult } from './thread-words-over.js';
import { cardSummaryOf, withEarlierCut, withEarlierWhole } from './thread-one-matter.js';
import { descriptionOf, earlierNoteOf, flat, splitEarlier } from './thread-reply-view.js';
import { replyWithEarlier } from './reply-earlier.js';
import { cutEnd } from '../text-cut.js';

export interface MergeCarry {
  /**
   * Whose words are the kept card's summary after the merge: its own (`into`), the moving card's
   * summary (`from`), or the moving card's first post (`opener`, a card the node opened with no summary).
   */
  top: 'into' | 'from' | 'opener';
  /** The other card's words, to go under the top as its earlier note; '' for none. */
  under: string;
  /** The words on top are the moving card's result he has not read: the merged card goes in his sight. */
  raises: boolean;
  /** The words under the top hold a result he has not read (a card in his sight): they may not be cut, nor read with the summary's time. */
  underUnread: boolean;
  /** How long each card's carried words are, for the refusal that names them. */
  sizes: { from: number; into: number };
}

type Card = OrgThread;

/**
 * The states whose words are a result for him (answered, needs). Every other state's words are
 * progress for the merge, the one set it reads for who goes on top, what is an unread result, the
 * refusal and the note mark: new, working, pending (a status line's `waiting` is stored pending,
 * sessions/status-thread-line.ts TARGET), and any state no store writes (a raw `waiting`). Whether
 * the merged card is in his sight is threads-model.ts HIDDEN_STATES, as everywhere. Pure.
 */
const RESULT_STATES: ReadonlySet<string> = new Set(['answered', 'needs']);
export const progressState = (state: string): boolean => !RESULT_STATES.has(state);

const joined = (...parts: Array<string | undefined>): string => {
  const out: string[] = [];
  for (const p of parts) {
    const s = p?.trim();
    if (s && !out.some((o) => flat(o).includes(flat(s)))) out.push(s);
  }
  return out.join('\n\n');
};

/** He acknowledged the card's result, or it was marked known, after it was written (`at`). Pure. */
export function resultKnown(t: Pick<OrgThread, 'ackedAt' | 'known'>, at: string): boolean {
  return (!!t.ackedAt && t.ackedAt >= at) || (!!t.known && t.known.at >= at);
}

/** The card's first post is still unread on it (thread-view.ts exchangesOf, the opener's own read). Pure. */
function openerUnread(t: Card): boolean {
  if (!t.opener) return false;
  const x = exchangesOf(t).find((e) => e.opener);
  return !!x && !x.known;
}

/** The earlier note the card's summary holds (beside it, or written into its end); none on a held result's card (its note is the result). Pure. */
function noteOf(t: Card): string | undefined {
  if (heldResult(t) !== undefined) return undefined;
  return earlierNoteOf(t) ?? splitEarlier(t.reply ?? '').note;
}

/** The card's summary words for a carry: what it stands for (cardSummaryOf) and the earlier note it holds. Pure. */
export function carriedWordsOf(t: Card): string {
  return joined(cardSummaryOf(t), noteOf(t));
}

/** `word` of `t` is a result he has not read: a card in his sight, and that word unread there. Pure. */
function unreadResult(t: Card, word: 'summary' | 'opener'): boolean {
  if (progressState(t.state)) return false;
  return word === 'opener' ? openerUnread(t) : heldResult(t) !== undefined || summaryUnread(t);
}

/**
 * The carry of a merge of `from` into `into` (see the header), or null when the moving card has no
 * words of its own to carry (no summary, no first post). Pure.
 */
export function mergeCarryOf(from: Card, into: Card): MergeCarry | null {
  const fromSays = !!cardSummaryOf(from).trim();
  if (!fromSays && !from.opener) return null;
  const word = fromSays ? 'summary' : 'opener';
  // Its first post its summary does not say, while unread: nowhere else once the card is gone. His own
  // first post (hisOpener) is read from the start and is carried all the same: it is his request, and
  // only his messages move with a merge, never a first post.
  const post = fromSays && from.opener && (openerUnread(from) || hisOpener(from.opener)) && !flat(from.reply ?? '').includes(flat(from.opener.text)) ? from.opener.text : undefined;
  const fromWords = fromSays ? joined(carriedWordsOf(from), post) : from.opener!.text;
  const intoWords = carriedWordsOf(into);
  const sizes = { from: fromWords.length, into: intoWords.length };
  const fromTop: MergeCarry['top'] = fromSays ? 'from' : 'opener';
  const movingUnread = unreadResult(from, word);
  // Its unread first post is a result only on a card in his sight; on a hidden one it is progress.
  const postUnread = !!post && openerUnread(from) && !progressState(from.state);
  if (!cardSummaryOf(into).trim()) return { top: fromTop, under: fromSays ? post ?? '' : '', raises: movingUnread, underUnread: postUnread, sizes };
  const fromAt = fromSays ? from.replyAt ?? from.updatedAt : from.opener!.at;
  const intoAt = into.replyAt ?? into.updatedAt;
  const keptUnread = unreadResult(into, 'summary');
  const fromShown = !progressState(from.state);
  const intoShown = !progressState(into.state);
  const movesUp = keptUnread !== movingUnread ? movingUnread
    : fromShown !== intoShown ? fromShown
      : fromAt > intoAt && !resultKnown(from, fromAt);
  if (!movesUp) return { top: 'into', under: fromWords, raises: false, underUnread: movingUnread || postUnread, sizes };
  return { top: fromTop, under: joined(intoWords, post), raises: movingUnread, underUnread: keptUnread || postUnread, sizes };
}

/** The kept card's summary a carry writes: `reply`, and for a reply's part kept whole the whole and the note beside it. */
export interface CarriedSummary {
  reply: string;
  /** The part whole (OrgThread.replyWhole), when the card on top keeps one beside its head. */
  whole?: string;
  /** The note beside that part (OrgThread.replyEarlier). */
  earlier?: string;
  /** A result he has not read did not fit whole and was cut: each card's carried words' length. */
  cutUnread?: { from: number; into: number };
  /** The note holds only words he had read, or progress (OrgThread.seenNote): his reading time counts the summary's own words. */
  seenNote?: true;
}

/**
 * The summary `plan` writes on the kept card, or null when the card on top is the kept one and it
 * says the other's words already (nothing to write: every field of it stays as it is). The top's
 * own words first, never cut for the note; its note with the other card's words added under them,
 * whole when it fits, else cut at the room left with a mark (withEarlierCut), told by `cutUnread`
 * when the cut words are ones he has not read. The limits: `reply` holds THREAD_REPLY_MAX
 * characters, a reply's part kept whole beside it holds its note up to the same. Pure.
 */
export function carriedSummaryOf(from: Card, into: Card, plan: MergeCarry): CarriedSummary | null {
  if (plan.top === 'into' && plan.under && flat(into.reply ?? '').includes(flat(plan.under))) return null;
  const cut = (lost: boolean): Pick<CarriedSummary, 'cutUnread'> => (lost ? { cutUnread: plan.sizes } : {});
  // The note under the top holds no result he has not read: the other card's words, and the top's own note while its summary is read.
  const top = plan.top === 'into' ? into : from;
  const ownNote = plan.top === 'opener' ? undefined : noteOf(top);
  const known = (note: string): Pick<CarriedSummary, 'seenNote'> => (note && !plan.underUnread && (!ownNote || !unreadResult(top, 'summary')) ? { seenNote: true } : {});
  const write = (main: string, note: string, topUnread: boolean): CarriedSummary => {
    const reply = withEarlierCut(main, note, THREAD_REPLY_MAX);
    const lost = (main.length > THREAD_REPLY_MAX && topUnread) || (!!note && plan.underUnread && withEarlierWhole(main, note, THREAD_REPLY_MAX) === null);
    return { reply, ...cut(lost), ...known(note) };
  };
  if (plan.top === 'opener') return write(from.opener!.text.trim(), plan.under, unreadResult(from, 'opener'));
  const note = joined(ownNote, plan.under);
  // A reply's part kept whole beside its head (threads_reply_is_card): it stays whole, the note beside it.
  const whole = top.replyIs === 'reply' && heldResult(top) === undefined ? descriptionOf(top) : undefined;
  if (whole !== undefined && whole !== top.reply) {
    const lost = note.length > THREAD_REPLY_MAX && plan.underUnread;
    return { reply: replyWithEarlier(whole, note || undefined, THREAD_REPLY_MAX), whole, ...(note ? { earlier: note.slice(0, cutEnd(note, THREAD_REPLY_MAX)) } : {}), ...cut(lost), ...known(note) };
  }
  return write(cardSummaryOf(top), note, false);
}
