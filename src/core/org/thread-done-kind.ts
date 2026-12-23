/**
 * Two kinds of finished thread, by the node's own word (2026-11-30, the user, paraphrased: one still
 * needs him to review or verify the result; the other only tells him it is finished, matters less,
 * belongs in a group folded by default, and is acknowledged by itself after about a day).
 *
 *   answered  the result is in and he has something to read or verify: in his sight with its answer,
 *             never closed by a clock (only the settled rule, thread-settle.ts, closes it unclicked);
 *   done      finished, nothing for him to look at: the node's status line said `done` on his own
 *             request (sessions/status-threads.ts patchForLine). Stored as answered with `doneAt`,
 *             no new state an older release would not know. It stops counting as waiting for him
 *             (thread-groups.ts: its own group, never in FOR_HIM_GROUPS), and closes by itself
 *             DONE_DAY_MS after its newest answer when he did nothing (thread-settle.ts doneDayFile).
 *             His message in it, or any later answer, makes it the ordinary kind again.
 *
 * Two switches: `threads_close_settled` (it stops counting, and its clock) and `threads_done_group`
 * (the look: its folded group, and Done's tag reading "For your information"). Each side hands its own reader of
 * them in (setDoneKindRead): the server's switch sync, the web's experiment flags. Pure and web-safe.
 */
import type { ViewThread } from './thread-view.js';
import { heldOpen } from './thread-answer-facts.js';

/** How long a done thread waits for him after its newest answer before it closes by itself. */
export const DONE_DAY_MS = 24 * 3600_000;

export interface DoneKindSwitches { counts: boolean; group: boolean }
let read: () => DoneKindSwitches = () => ({ counts: false, group: false });

/** Where the switches are read: the server (thread-settle.ts) and the web (done-kind-switch.ts) each hand theirs in. */
export function setDoneKindRead(fn: () => DoneKindSwitches): void { read = fn; }
/** A done thread is its own kind: out of every count, and on its clock. */
export const doneKindCounts = (): boolean => read().counts;
/** A done thread is drawn in its own folded group, and Done's tag reads "For your information". */
export const doneGroupShown = (): boolean => read().counts && read().group;

type DoneShape = Pick<ViewThread, 'messages' | 'replyAt' | 'doneAt'> & Undecided & { state: string; closed?: unknown };
/** His question set its decision aside (thread-held-ask.ts): still his to make, so the card is never finished. */
type Undecided = { askAfterAnswer?: unknown };

/** The node said done on it, and nothing came since (no word of his, no newer summary), no question of his is held, and no decision of his is set aside. Pure. */
export function doneKind(t: DoneShape): boolean {
  const at = t.doneAt;
  if (!at || t.closed || t.state !== 'answered' || t.askAfterAnswer) return false;
  // A question of his on holding words is still owed (threads_reply_is_card, heldOpen): never finished.
  return !t.messages.some((m) => m.at > at || heldOpen(t, m)) && !(t.replyAt && t.replyAt > at);
}

/**
 * The card still owes him an answer: a question of his there holds only holding words
 * (threads_reply_is_card, which alone writes them). Such a card never reads finished: its Done word
 * is the to-review kind's (thread-badge.ts threadBadge). Pure.
 */
export function owesAnswer(t: Parameters<typeof heldOpen>[0] & { messages: ReadonlyArray<{ answer?: { interim?: boolean } }> }): boolean {
  return t.messages.some((m) => heldOpen(t, m));
}

/** Something on the card is still open, an answer to him or a decision of his: its word is never Done (thread-badge.ts threadBadge). Pure. */
export const neverReadsDone = (t: Parameters<typeof owesAnswer>[0] & Undecided): boolean => !!t.askAfterAnswer || owesAnswer(t);

/** Its newest answer: an answer under his message, its summary, or the done line itself. Pure. */
export function newestAnswerOf(t: DoneShape): string {
  return [t.doneAt, t.replyAt, ...t.messages.map((m) => m.answer?.at)].filter((x): x is string => !!x).sort().pop() ?? '';
}

/**
 * What a node is told the two words mean, with threads_close_settled on: each text that names the
 * line's states to a node says it in this one clause (withDoneKinds). Off, every text is as before.
 */
export const DONE_KINDS_CLAUSE = { answered: 'the result is in and he has something to read or verify', done: 'finished and nothing for him to look at' } as const;
/** Each older definition of the two words a node reads, and what it says with the switch on. */
const DONE_DEFINITIONS: ReadonlyArray<readonly [string, string]> = [
  ['answered: the result he asked for is in (shown to him); done: finished, or nothing left for him', `answered: ${DONE_KINDS_CLAUSE.answered} (shown to him); done: ${DONE_KINDS_CLAUSE.done}`],
  ['answered: the result he asked for is in; done: finished', `answered: ${DONE_KINDS_CLAUSE.answered}; done: ${DONE_KINDS_CLAUSE.done}`],
  ['answered (the result he asked for is in) or done (finished)', `answered (${DONE_KINDS_CLAUSE.answered}) or done (${DONE_KINDS_CLAUSE.done})`],
];
/** `text` with the two kinds said, when `on`; byte for byte the same when off. Pure. */
export function withDoneKinds(text: string, on: boolean): string {
  if (!on) return text;
  let out = text;
  for (const [was, now] of DONE_DEFINITIONS) out = out.split(was).join(now);
  return out;
}

/** A link, or an absolute or home path (ask-card-context.ts PATH_OR_LINK): a proof he may open. */
const PROOF = /https?:\/\/[^\s"'<>)]{1,300}|(?:^|[^\w/.~-])~?\/[^\s"'<>)]{1,300}/;
/** Words that ask him to look at or try the result (English, and Chinese as escapes). */
const HIS_CHECK = /\b(?:check|verify|review|confirm|try|test|look at|take a look)\b|\u9a8c\u8bc1|\u68c0\u67e5|\u770b\u4e00\u4e0b|\u786e\u8ba4|\u8bd5\u4e00\u4e0b|\u5ba1\u6838|\u8fc7\u76ee/i;
/** The proofs `text` names (links, absolute or home paths), trimmed of trailing marks. Pure. */
export function proofsIn(text: string | undefined): string[] {
  if (!text) return [];
  const g = new RegExp(PROOF.source, 'g');
  return [...text.matchAll(g)].map((m) => m[0].replace(/^[^~/h]+/, '').replace(/[.,;:!?`*_]+$/, '')).filter(Boolean);
}

/**
 * A done line's words that still hold something for him: a proof to open, or a request to check
 * it. Such a line is the ordinary answered kind, whatever the word said. Pure.
 */
export function doneHoldsResult(text: string | undefined): boolean {
  return !!text && (PROOF.test(text) || HIS_CHECK.test(text));
}

/** A done thread whose newest answer is DONE_DAY_MS old. Pure. */
export function doneDayPassed(t: DoneShape, now: number): boolean {
  return doneKind(t) && now - Date.parse(newestAnswerOf(t)) >= DONE_DAY_MS;
}
