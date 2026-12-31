/**
 * A status line rewrites no card that still holds. The turn-end status question is a side question
 * that never sees its own last answer: without this rule a node can write every card it is asked
 * about anew each turn (the same state in new words), so the cards in Done change their words and
 * height and re-sort while the user looks at them. On a visible card (answered), one rule: the same
 * result again is no news.
 *
 *   the question   quotes the card Done shows, and asks for a line there only when the result
 *                  changed or it is done (real news on a result has no other way)
 *   a line         working or waiting on an unread result (Walnut keeps it answered) writes
 *                  no progress over that result (status-threads.ts patchForLine)
 *
 *   an answer      puts new words on at most CARDS_RESTATED_MAX answered cards that still hold:
 *                  more at once is the list said again, and none of those words is written
 *
 * Working and waiting threads are hidden from the user: their lines are still written, words
 * included, because the task's own state is read from them.
 *
 * A card holds while it is the node's summary and answers the user's newest message there: none while
 * a user message waits (one joined only by timing included) or a summary is owed (thread-view.ts).
 */
import { cardView, sharedAnswers, summaryOwed, uncheckedJoin } from '../org/thread-view.js';
import type { OrgThread, ThreadPatch } from '../org/threads-model.js';
import { cutEnd } from '../text-cut.js';
import { cardSays } from '../org/thread-said.js';

/** How much of a card the question quotes: enough to tell whether it still holds. */
export const CARD_SHOWN_MAX = 80;

/** The rule beside the line format. It names the wip and snoozed lines too: worded as a leave-out alone, a model may leave those out as well. */
export const CARD_KEEPS_LINE = 'One exception to a line per thread: a done thread whose card (quoted above) still holds takes no line while it stays done; a changed state or result takes one (a corrected result: done with the new result), and so does one with nothing left for him. Every wip and snoozed thread still takes its line.';

const NONE: ReadonlySet<string> = new Set();

/** The card holds the node's summary, answering the user's newest message there (no message waits, no summary owed). Pure. */
export function cardHolds(t: OrgThread): boolean {
  return !!cardSays(t)?.text.trim() && !t.messages.some(uncheckedJoin) && !summaryOwed(t);
}

/**
 * The words the question quotes for `t`: an answered thread's card as Done shows it (the web's
 * own cardView, with the replies shared between threads as the list reads them), while it holds. Pure.
 */
export function cardWords(t: OrgThread, shared: ReadonlySet<string> = NONE): string | undefined {
  if (t.state !== 'answered' || !cardHolds(t)) return undefined;
  const v = cardView(t, shared);
  return v.summary.by === 'node' && !v.summary.stale && !v.waiting.length ? v.summary.text : undefined;
}

/** The card as the question lists it beside the thread's state ('' for none). Pure. */
export function cardPart(card: string | undefined): string {
  if (!card) return '';
  const t = card.replace(/\s+/g, ' ').trim();
  return `; card: "${t.slice(0, cutEnd(t, CARD_SHOWN_MAX))}"`;
}

/**
 * A line Walnut kept from hiding an unread result (`named`, the state it said, is not
 * answered; `state`, the one it writes, is): its words are progress, never written over that result
 * while the card holds. Pure.
 */
export function keepsCardWords(t: OrgThread, state: OrgThread['state'], named: OrgThread['state']): boolean {
  return state === 'answered' && t.state === 'answered' && named !== 'answered' && cardHolds(t);
}

/**
 * One status answer puts new words on at most this many answered cards that still hold. The rule
 * beside the line format is the model's to follow, not a brake: an answer can still write every
 * answered card anew, those quoted to it as holding included, and the cards then lose their detail
 * and the links of their result. A few new wordings in one answer can be results that moved on, so
 * up to three pass. More than three at once is treated as the list said again, not as that many
 * results changed in one turn.
 */
export const CARDS_RESTATED_MAX = 3;

/**
 * A write that only puts new words on a card the question quoted as holding (cardWords, so the
 * count is of the very cards the rule named): no state moves, nothing closes. Pure.
 */
export function restatesCard(t: OrgThread, patch: Pick<ThreadPatch, 'state' | 'reply' | 'close'>, shared: ReadonlySet<string> = NONE): boolean {
  return !patch.close && !!patch.reply && (patch.state ?? 'answered') === 'answered' && cardWords(t, shared) !== undefined;
}

/**
 * The writes of one status answer without the list said again: when it restates more than
 * CARDS_RESTATED_MAX cards (counted by thread, a close's fallback included: refused, it writes the
 * same words), none of those words is written (`restated`: their threads), and the cards keep what
 * they said. Every other write of the answer stays: a state that moves, a close (without that
 * fallback), a title, a card that did not hold. Pure.
 */
export function withoutRestated<W extends { id: string; patch: ThreadPatch; fallback?: ThreadPatch }>(threads: readonly OrgThread[], writes: readonly W[]): { writes: W[]; restated: string[] } {
  const by = new Map(threads.map((t) => [t.id, t]));
  const shared = sharedAnswers(threads);
  const says = (w: W, patch: ThreadPatch | undefined) => { const t = by.get(w.id); return !!t && !!patch && restatesCard(t, patch, shared); };
  const restated = [...new Set(writes.filter((w) => says(w, w.patch) || says(w, w.fallback)).map((w) => w.id))];
  if (restated.length <= CARDS_RESTATED_MAX) return { writes: [...writes], restated: [] };
  const kept = writes.filter((w) => !says(w, w.patch)).map((w) => {
    if (!says(w, w.fallback)) return w;
    const { fallback: _f, ...rest } = w;
    return rest as W;
  });
  return { writes: kept, restated };
}
