/**
 * What on a thread is still his, so nothing may close it for him: `heldWhy` names the first hold, and
 * `hisOpenWords` his words the node has not answered. Every close Walnut makes asks here first
 * (thread-settle.ts, thread-supersede.ts, thread-complete-close.ts).
 *
 * From 2026-11-24 to 2026-12-29 a six-hourly sweep here also closed a card when every task it named had
 * been complete for three days. That a matter is over is not in any record: the keeper is told instead
 * (thread-tasks-done.ts).
 */
import type { Task } from '../types.js';
import { actMarked, isPlainReaction, replyUnread, type OrgThread } from './threads-model.js';
import { snoozedNow, watchedNow } from './thread-view.js';
import { validReplies } from './thread-requests.js';
import { wasQuestion } from './thread-requests-replies.js';
import { inAcknowledged } from './thread-known.js';
import { ownResult } from './thread-words-over.js';
import { answeredUpTo, heldOpen } from './thread-answer-facts.js';
import { cardSays } from './thread-said.js';

/**
 * A word of his after the node's last answer on `t`, other than a bare ok or thanks. An answer is
 * one the node gave him (its chat reply on his message, a summary it wrote itself), never a status
 * line's routine summary (`lineReplyAt` equal to `replyAt`), which rewrites the card each turn
 * whatever he asked, nor holding words (heldOpen), which leave his question open whatever the state. A card a line's words went above an unread result (thread-words-over.ts) is
 * read by that result: its own time, when it was the node's own answer. His act (actMarked:
 * a thanks or a receipt in any of its forms, "ok, understood, thanks." too) is no word left open, read by its
 * mark first; the older two-word rule stays for the rest (review r33 r1, M1: the act held the card as `word`).
 */
export function hisWordOpen(t: OrgThread): boolean {
  return hisOpenWords(t).length > 0;
}

/** Those messages of his, in the order the thread holds them. Pure. */
export function hisOpenWords(t: OrgThread): OrgThread['messages'] {
  // Holding words are no answer, whatever the state (thread-answer-facts.ts heldOpen): his question is still open.
  // Filed answers answer his messages up to the newest answered one, by his messages' own times
  // (answeredUpTo, the card's rule too). A summary the node wrote itself still answers what came
  // before it (ownResult; a line's routine summary never does).
  const own = ownResult(t)?.at ?? '';
  const upTo = answeredUpTo(t);
  return t.messages.filter((m) => heldOpen(t, m) || (!m.answer && m.at > upTo && m.at > own && !actMarked(m) && !isPlainReaction(m.text)));
}

/**
 * What a thread can hold that keeps it open, one per kind of item a thread holds for him
 * (thread-holds.ts HELD_BY_THREAD; tests/core/org/thread-ended.test.ts fails on a kind missing here).
 */
export const HOLDS: Record<'letter' | 'ask' | 'choice', (t: OrgThread) => boolean> = {
  letter: (t) => !!t.letter || (t.opener?.from === 'letter' && !!t.opener.ref),
  ask: (t) => !!t.reportAsk || !!t.askOwner || !!(t as { heldAsk?: unknown }).heldAsk,
  choice: (t) => !!t.choice,
};

/**
 * Something on `t` is still his, so nothing closes it for him: he watches or snoozed it, it is in
 * Acknowledged while the AI places it (its first minutes: the ack settle's), it holds an item
 * (HOLDS), a reply of his is on its way, or a word of his is unanswered. `except`: a hold the caller
 * itself just settled (a replaced card's own letter). Pure.
 */
export function holdsHim(t: OrgThread, now: number = Date.now(), except?: keyof typeof HOLDS): boolean {
  return heldWhy(t, now, except) !== null;
}

/** What on a thread is still his (holdsHim), named: the first that holds, or null. */
export type HeldWhy = 'watch' | 'acknowledged' | keyof typeof HOLDS | 'delivery' | 'word';

/**
 * holdsHim with its reason, for a refusal that must say why (thread-supersede.ts). `except`: one
 * hold, or several reasons, the caller has dealt with itself. Pure.
 */
export function heldWhy(t: OrgThread, now: number = Date.now(), except?: keyof typeof HOLDS | ReadonlySet<HeldWhy>): HeldWhy | null {
  const skip: ReadonlySet<HeldWhy> = except instanceof Set ? except : new Set(except ? [except as HeldWhy] : []);
  if (!skip.has('watch') && (watchedNow(t) || snoozedNow(t, now))) return 'watch';
  if (!skip.has('acknowledged') && inAcknowledged(t)) return 'acknowledged';
  for (const kind of Object.keys(HOLDS) as Array<keyof typeof HOLDS>) if (!skip.has(kind) && HOLDS[kind](t)) return kind;
  if (!skip.has('delivery') && t.messages.some(replyUnread)) return 'delivery';
  return !skip.has('word') && hisWordOpen(t) ? 'word' : null;
}

/**
 * An org node: any task with an `org_role` (Main, a VP, a router, and any role added later). It never
 * completes as work does, so a rule about a completed task's threads leaves it out
 * (thread-complete-close.ts too). Pure.
 */
export function hasOrgRole(task: Pick<Task, 'org_role'>): boolean {
  return !!task.org_role;
}

/** Where a decision is asked now, in the language the cards are written in (the new card's title): the reason a replaced letter is settled with. Pure. */
export function replacedLine(now: { id: string; title: string }): string {
  return /[\u4e00-\u9fff]/.test(now.title) ? `\u73b0\u5728\u6539\u5728\u201c${now.title}\u201d\u91cc\u95ee\uff08${now.id}\uff09\u3002` : `Asked now in "${now.title}" (${now.id}).`;
}
/** A card replaced before 2026-12-25 says that line as its summary; its one group is the new card's id. */
const REPLACED_LINE_RE = /^(?:\u73b0\u5728\u6539\u5728\u201c[\s\S]*\u201d\u91cc\u95ee\uff08|Asked now in "[\s\S]*" \()(th-[\w-]+)(?:\uff09\u3002|\)\.)$/;

/** The card that asks now what `t` asked last (its question ended as replaced: ThreadReply.replacedBy), or undefined. A mark on an older question says nothing of one asked since. Pure. */
export function askedNowOn(t: OrgThread): string | undefined {
  const heads = [t.opener, ...t.messages] as Array<{ replies?: unknown } | undefined>;
  const last = heads.flatMap((h) => validReplies(h?.replies)).filter(wasQuestion).sort((a, b) => a.filedAt.localeCompare(b.filedAt)).pop();
  return (last?.replacedBy?.startsWith('th-') ? last.replacedBy : undefined) ?? REPLACED_LINE_RE.exec(cardSays(t)?.text.trim() ?? '')?.[1];
}
