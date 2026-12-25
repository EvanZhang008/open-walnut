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
 *  - a card that waits on his decision keeps its own words on top: its buttons are drawn under them
 *    (2026-12-24, a walk of the page: another card's result stood over them and read as the question);
 *  - what an earlier merge left open, while he has not read it, keeps its place on top as well, and is a
 *    result wherever it goes, on a card in any state: it is written on a card at work, whose words are
 *    else progress (2026-12-25, a walk of the page: the next merge's answer put it under itself as words
 *    he had read, and a matter still open was gone again);
 *  - otherwise the newer goes on top, except a moving result he already acknowledged (resultKnown);
 *  - a kept card with no summary takes the moving card's words as its summary (its first post stays).
 * A moving unread result on top puts the card in his sight (threads-model.ts mergeThreads: `raises`).
 * A merge cuts nothing and none is refused for its length (2026-12-24, the user: long or not is no
 * reason to stop one): where the two do not fit in one summary, the top is kept whole and the other's
 * words whole beside it (`whole`, `earlier`), as a long reply is. A note that holds no result he has not read is marked so (`seenNote`): his reading
 * time then counts the summary's own words, and no existing card's reading changes.
 * The card on top keeps its own words, writer and time, so a kept result stays unread exactly as it
 * was; the earlier note it held stays in its note, with the other card's words added. A moving card
 * the node opened (its first post, `opener`) with no summary of its own brings that post as its
 * words; one with a summary brings its first post too while he has not read it, or when he wrote it
 * himself (read from the start, yet his request), and the summary does not say it (it has no other
 * place once the card is gone): on top it stands under that summary (`post`), else in the note with it. A status line's words above a held result
 * are progress about it: the result is the card's words, the line's are left to the node's chat
 * (review r1 of threads_line_words_current). Pure.
 */
import { THREAD_REPLY_MAX, type OrgThread } from './threads-model.js';
import { exchangesOf, hasUnreadReply, hisOpener, joinedNoteUnread, summaryUnread } from './thread-view.js';
import { heldResult } from './thread-words-over.js';
import { cardSummaryOf, withEarlierWhole } from './thread-one-matter.js';
import { descriptionOf, earlierNoteOf, flat, noteSeen, splitEarlier } from './thread-reply-view.js';
import { replyWithEarlier } from './reply-earlier.js';
import { namesMerged } from './merged-from-line.js';

export interface MergeCarry {
  /**
   * Whose words are the kept card's summary after the merge: its own (`into`), the moving card's
   * summary (`from`), or the moving card's first post (`opener`, a card the node opened with no summary).
   */
  top: 'into' | 'from' | 'opener';
  /** The other card's words, to go under the top as its earlier note; '' for none. */
  under: string;
  /** The moving card's first post its summary on top does not say: it goes with that summary, never into the note, where it would make words he had read of the kept card unread again. */
  post?: string;
  /** The words on top are the moving card's result he has not read: the merged card goes in his sight. */
  raises: boolean;
  /** The moving card's words, on top or under it, say what an earlier merge left open, and he has not read them: the merged card never becomes answered for them, for it would close once he read it. */
  open?: true;
  /** The words under the top hold a result he has not read (a card in his sight): they may not be cut, nor read with the summary's time. */
  underUnread: boolean;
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

/** He acknowledged the card's result, alone or with the card, or it was marked known, after it was written (`at`). Pure. */
export function resultKnown(t: Pick<OrgThread, 'ackedAt' | 'known' | 'entriesRead'>, at: string): boolean {
  return t.entriesRead?.description === at || t.entriesRead?.opener === at || (!!t.ackedAt && t.ackedAt >= at) || (!!t.known && t.known.at >= at);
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

/** The words a card keeps whole beside its summary's head (a reply's part, a long summary), when it keeps some; none on a held result's card. Pure. */
function wholeOf(t: Card): string | undefined {
  const whole = heldResult(t) === undefined ? descriptionOf(t) : undefined;
  return whole !== undefined && whole !== t.reply ? whole : undefined;
}

/** The card's summary words for a carry, whole: what it stands for (never only the head of a long one) and the earlier note it holds. Pure. */
export function carriedWordsOf(t: Card): string {
  return joined(wholeOf(t) ?? cardSummaryOf(t), noteOf(t));
}

/** The card's words apart, whole: its summary's own and the note under it, each '' when `answered` and an answer or the first post on the card says it already. Pure. */
export function summaryParts(t: Card, answered = true): { own: string; note: string } {
  const said = answered ? [t.opener?.text, ...t.messages.map((m) => m.answer?.text)].map((x) => flat(x ?? '')) : [];
  const alone = (x: string | undefined): string => (x?.trim() && !said.some((s) => s.includes(flat(x))) ? x.trim() : '');
  return { own: alone(wholeOf(t) ?? cardSummaryOf(t)), note: alone(noteOf(t)) };
}

const saysLeft = (t: Card, text: string | undefined): boolean => !!text && Object.keys(t.wasBy ?? {}).some((id) => namesMerged(text, id));

/** The card's summary, or the note under it, says what an earlier merge left open, and he has not read it. Pure. */
function leftUnread(t: Card): boolean {
  return (saysLeft(t, wholeOf(t) ?? cardSummaryOf(t)) && summaryUnread(t)) || (saysLeft(t, noteOf(t)) && !noteSeen(t) && (summaryUnread(t) || joinedNoteUnread(t)));
}

/** What an earlier merge left open is a reply of its own on the card, and he has not acted on it: it keeps the card in his sight by itself (hasUnreadReply), whatever the state. Pure. */
export function leftReplyStands(t: Card): boolean {
  return hasUnreadReply({ ...t, state: 'working' }) && t.messages.some((m) => ((m as { replies?: ReadonlyArray<{ text: string; acted?: unknown }> }).replies ?? []).some((x) => !x.acted && saysLeft(t, x.text)));
}

/** `word` of `t` is a result he has not read: a card in his sight, and that word unread there; what a merge left open is one on any card. Pure. */
function unreadResult(t: Card, word: 'summary' | 'opener'): boolean {
  if (word === 'summary' && leftUnread(t)) return true;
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
  const fromTop: MergeCarry['top'] = fromSays ? 'from' : 'opener';
  const movingUnread = unreadResult(from, word);
  const open = fromSays && leftUnread(from) ? { open: true as const } : {};
  // Its unread first post is a result only on a card in his sight; on a hidden one it is progress.
  const postUnread = !!post && openerUnread(from) && !progressState(from.state);
  if (!cardSummaryOf(into).trim()) return { top: fromTop, under: fromSays ? post ?? '' : '', raises: movingUnread || postUnread, underUnread: postUnread, ...open };
  const fromAt = fromSays ? from.replyAt ?? from.updatedAt : from.opener!.at;
  const intoAt = into.replyAt ?? into.updatedAt;
  const keptUnread = unreadResult(into, 'summary');
  const fromShown = !progressState(from.state);
  const intoShown = !progressState(into.state);
  // A card that waits on his decision keeps its question on top, over its buttons, whatever joins it; so does what a merge left open.
  const movesUp = into.state === 'needs' || leftUnread(into) ? false : keptUnread !== movingUnread ? movingUnread
    : fromShown !== intoShown ? fromShown
      : fromAt > intoAt && !resultKnown(from, fromAt);
  if (!movesUp) return { top: 'into', under: fromWords, raises: false, underUnread: movingUnread || postUnread, ...open };
  return { top: fromTop, under: intoWords, ...(post ? { post } : {}), raises: movingUnread || postUnread, underUnread: keptUnread, ...open };
}

/** The kept card's summary a carry writes: `reply`, and for a reply's part kept whole the whole and the note beside it. */
export interface CarriedSummary {
  reply: string;
  /** The part whole (OrgThread.replyWhole), when the card on top keeps one beside its head. */
  whole?: string;
  /** The note beside that part (OrgThread.replyEarlier). */
  earlier?: string;
  /** The note holds only words he had read, or progress (OrgThread.seenNote): his reading time counts the summary's own words. */
  seenNote?: true;
}

/**
 * The summary `plan` writes on the kept card, or null when the card on top is the kept one and it
 * says the other's words already (nothing to write: every field of it stays as it is). The top's
 * own words first, never cut for the note; its note with the other card's words added under them,
 * whole when it fits; when it does not, both are kept whole beside the summary's head. Pure.
 */
export function carriedSummaryOf(from: Card, into: Card, plan: MergeCarry): CarriedSummary | null {
  if (plan.top === 'into' && plan.under && flat(into.reply ?? '').includes(flat(plan.under))) return null;
  // The note under the top holds no result he has not read: the other card's words, and the top's own note while its summary is read.
  const top = plan.top === 'into' ? into : from;
  const ownNote = plan.top === 'opener' ? undefined : noteOf(top);
  // Unread words in the note: the other card's, or the top's own from an earlier merge.
  const noteUnread = plan.underUnread || (!!ownNote && !noteSeen(top) && unreadResult(top, 'summary'));
  const known = (note: string): Pick<CarriedSummary, 'seenNote'> => (note && !noteUnread ? { seenNote: true } : {});
  // Kept whole beside the head: a reply's part, a long summary, or two results that do not fit in one.
  const beside = (whole: string, note: string): CarriedSummary => {
    return { reply: replyWithEarlier(whole, note || undefined, THREAD_REPLY_MAX), whole, ...(note ? { earlier: note } : {}), ...known(note) };
  };
  const write = (main: string, note: string): CarriedSummary => {
    // Words that quote the note's own label are kept apart: in one text what stands after it reads as an older note.
    const quotes = [main, note].some((s) => splitEarlier(s).note !== undefined);
    const one = note ? (quotes ? null : withEarlierWhole(main, note, THREAD_REPLY_MAX)) : main.length <= THREAD_REPLY_MAX ? main : null;
    return one === null ? beside(main, note) : { reply: one, ...known(note) };
  };
  if (plan.top === 'opener') return write(from.opener!.text.trim(), plan.under);
  const own = (words: string): string => joined(words, plan.post);
  const note = joined(ownNote, plan.under);
  // Words kept whole beside their head (a reply's part, a long summary): they stay whole, the note beside them.
  const whole = wholeOf(top);
  if (whole !== undefined) return beside(own(whole), note);
  return write(own(cardSummaryOf(top)), note);
}
