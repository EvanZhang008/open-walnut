/**
 * Two kinds of finished thread, by the node's own word (2026-11-30, the user, paraphrased: one still
 * needs him to review or verify the result; the other only tells him it is finished, matters less,
 * belongs in a group folded by default, and is acknowledged by itself after about a day).
 *
 *   answered  the result is in and he has something to read or verify: in his sight with its answer,
 *             never closed by a clock (only the settled rule, thread-settle.ts, closes it unclicked);
 *   done      finished, nothing for him to look at: the node's status line or its thread_update said
 *             `done` on his own request (sessions/status-threads.ts patchForLine). The node's word stands:
 *             no code reads the words for a link or "check" (2026-12-23: "sent for review" with its link
 *             was turned back to answered, and he had to acknowledge his own choice). The reply it came
 *             with is stored acknowledged (thread-requests.ts REPLY_ACTS `done`). Stored as answered with `doneAt`,
 *             no new state an older release would not know. It stops counting as waiting for him
 *             (thread-groups.ts: its own group, never in FOR_HIM_GROUPS), and closes by itself
 *             DONE_DAY_MS after its newest answer when he did nothing (thread-settle.ts doneDayFile).
 *             His message in it, or any later answer, makes it the ordinary kind again.
 *
 * Two switches: `threads_close_settled` (it stops counting, and its clock) and `threads_done_group`
 * (the look: what he has read goes to Done, not Acknowledged). Each side hands its own reader of
 * them in (setDoneKindRead): the server's switch sync, the web's experiment flags. Pure and web-safe.
 */
import type { ViewThread } from './thread-view.js';
import { heldOpen } from './thread-answer-facts.js';
import { statusReads } from './reads-nothing.js';

/** How long a done thread waits for him after its newest answer before it closes by itself. */
export const DONE_DAY_MS = 24 * 3600_000;

export interface DoneKindSwitches { counts: boolean; group: boolean }
let read: () => DoneKindSwitches = () => ({ counts: false, group: false });

/** Where the switches are read: the server (thread-settle.ts) and the web (done-kind-switch.ts) each hand theirs in. */
export function setDoneKindRead(fn: () => DoneKindSwitches): void { read = fn; }
/** A done thread is its own kind: out of every count, and on its clock. */
export const doneKindCounts = (): boolean => read().counts;
/** A result he has read, and a close by its node as finished, are drawn in the folded Done group. */
export const doneGroupShown = (): boolean => read().counts && read().group;

type DoneShape = Pick<ViewThread, 'messages' | 'replyAt' | 'doneAt'> & { state: string; closed?: unknown };

/** The node said done on it, and nothing came since (no word of his, no newer summary), and no question of his is held. Pure. */
export function doneKind(t: DoneShape): boolean {
  const at = t.doneAt;
  if (!at || t.closed || t.state !== 'answered') return false;
  // A question of his on holding words is still owed (threads_reply_is_card, heldOpen): never finished.
  return !t.messages.some((m) => m.at > at || heldOpen(t, m)) && !(t.replyAt && t.replyAt > at);
}

/**
 * A done thread that counts for nothing, so no list shows it to him by the old marks. With his acts as the
 * record (threads_conversation_status) its status alone says it (thread-view.ts shownToHim): one with an update he
 * has not acknowledged says "Needs you" at its head and is drawn there, so it is shown and counted there too. Pure but for the switches.
 */
export const doneForNothing = (t: DoneShape): boolean => doneKindCounts() && !statusReads() && doneKind(t);

/**
 * The card still owes him an answer: a question of his there holds only holding words
 * (threads_reply_is_card, which alone writes them). Such a card never reads finished: its Done word
 * is the to-review kind's (thread-badge.ts threadBadge). Pure.
 */
export function owesAnswer(t: Parameters<typeof heldOpen>[0] & { messages: ReadonlyArray<{ answer?: { interim?: boolean } }> }): boolean {
  return t.messages.some((m) => heldOpen(t, m));
}

/** Its newest answer: an answer under his message, its summary, or the done line itself. Pure. */
export function newestAnswerOf(t: DoneShape): string {
  return [t.doneAt, t.replyAt, ...t.messages.map((m) => m.answer?.at)].filter((x): x is string => !!x).sort().pop() ?? '';
}

const NOTHING_FOR_HIM = 'finished and nothing for him to look at: what he picked, carried out as he picked, a link to it or not, or a result he acknowledged; he expects it done, so a card to read makes him acknowledge his own choice.';
const NEVER_NOTHING = 'an answer to his question, only started, failed, other than he picked, or news he does not have';

/**
 * What a node is told the two words mean, with threads_close_settled on: each text that names the
 * line's states to a node says it in this one clause (withDoneKinds). Off, every text is as before.
 */
export const DONE_KINDS_CLAUSE = {
  answered: 'all he asked for is in, for him to read or verify',
  done: `${NOTHING_FOR_HIM} Never done: ${NEVER_NOTHING}`,
  /** The same in the words of the status question, where a plain done is his to read. */
  nothing: `${NOTHING_FOR_HIM} Never so: ${NEVER_NOTHING}`,
} as const;
/** Each older definition of the two words a node reads, and what it says with the switch on. */
const DONE_DEFINITIONS: ReadonlyArray<readonly [string, string]> = [
  ['answered: the result he asked for is in; done: finished', `answered: ${DONE_KINDS_CLAUSE.answered}; done: ${DONE_KINDS_CLAUSE.done}`],
];
/** `text` with the two kinds said, when `on`; byte for byte the same when off. Pure. */
export function withDoneKinds(text: string, on: boolean): string {
  if (!on) return text;
  let out = text;
  for (const [was, now] of DONE_DEFINITIONS) out = out.split(was).join(now);
  return out;
}

/** A link, or an absolute or home path: a proof he may open. */
const PROOF = /https?:\/\/[^\s"'<>)]{1,300}|(?:^|[^\w/.~-])~?\/[^\s"'<>)]{1,300}/;
/** The proofs `text` names (links, absolute or home paths), trimmed of trailing marks. Pure. */
export function proofsIn(text: string | undefined): string[] {
  if (!text) return [];
  const g = new RegExp(PROOF.source, 'g');
  return [...text.matchAll(g)].map((m) => m[0].replace(/^[^~/h]+/, '').replace(/[.,;:!?`*_]+$/, '')).filter(Boolean);
}

/** A done thread whose newest answer is DONE_DAY_MS old. Pure. */
export function doneDayPassed(t: DoneShape, now: number): boolean {
  return doneKind(t) && now - Date.parse(newestAnswerOf(t)) >= DONE_DAY_MS;
}
