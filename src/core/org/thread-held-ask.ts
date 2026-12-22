/**
 * His question on a decision card takes the decision away until he wants it (experiment
 * threads_answer_before_ask, 2026-12-22).
 *
 * The user, on a card that waited on his decision: "I am already asking you a question, and below
 * it you keep telling me this" (translated). He wrote a question on the card, his words took it out
 * of needs (threads-model.ts fileMessage), and 22 seconds later the task put the same decision back
 * with one line on what it had done. The first fix held that write until the answer was in, then
 * put the decision back by itself; he: "he actually see my question ... but he still don't answer
 * and put it back". So nothing puts it back by itself any more:
 *
 *  - his question (thread-decision-words.ts asksAboutDecision) sets the card's decision aside
 *    (`askAfterAnswer`, `own`): no buttons, not in Needs you, and the card says "Not decided yet";
 *  - a node's write that puts it back while his newest word there is a question is ACCEPTED, kept
 *    aside the same way, and its receipt says to only answer him (heldAskWords);
 *  - it goes back on the card when he asks for the choices (asksForChoices): by the node's own write,
 *    or by Walnut once that message has its answer (thread-held-ask-release.ts);
 *  - it ends when he decides in his own words (decidesInWords), or the thread closes.
 *
 * His silence is never a yes: a decision set aside waits on him like one in needs, for every close,
 * join and settle rule (thread-owed.ts decisionWaits, thread-one-matter.ts waitsOnHisDecision), and the
 * task's own status ask for it stays taken by the card (card-decision.ts needsThreadOf). Pure.
 * Guard: tests/core/org/thread-held-ask.test.ts.
 */
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import { summaryAnswers } from './thread-owed.js';
import { answeredUpTo, asksAnswer, heldOpen } from './thread-answer-facts.js';
import { wroteSinceNeeds } from './thread-return.js';
import { reachedAt } from './thread-reply-standing.js';
import { liveHeld } from './held-marks.js';
import { asksAboutDecision, asksForChoices, decidesInWords, putsOff } from './thread-decision-words.js';
import { isReactionOnly } from './thread-question.js';
import type { OrgThread, ThreadPatch, ThreadWriter } from './threads-model.js';
import type { ThreadTextSource } from './thread-answer-write.js';

export { setAnswerBeforeAsk, answerBeforeAskNow, answerBeforeAskOn } from './answer-before-ask-switch.js';

/** A decision set aside for his question: the card's own (`own`), or the one a node's write asked again meanwhile. */
export interface HeldAsk {
  /** The decision: the card's own fields (setAside), or the decision part of the node's write as it sent it (DECISION_KEYS). */
  patch: ThreadPatch;
  by: ThreadWriter;
  at: string;
  /** His question it was set aside for. */
  for: string;
  /** The writing session as Walnut verified it, and the door's options, for the write Walnut makes for it. */
  source?: ThreadTextSource;
  line?: true;
  author?: true;
  /** Taken off the card by his question (setAside), not a node's write: put back field by field. */
  own?: true;
  /** Its write was refused at a release (thread-held-ask-release.ts): logged once, tried again on later writes. */
  failedAt?: string;
}

/**
 * The fields of a write that make the decision he reads: they wait with it. Everything else
 * (title, description, tasks, watch...) lands at once. `since_you_wrote` waits with it: with the
 * switch on it is never written on the card (the answer under his message says what was done:
 * threads-model.ts updateThread), and with it off, the decision written at once needs it.
 */
const DECISION_KEYS = ['state', 'reply', 'reply_is', 'options', 'ask', 'user_kind', 'user_kind_why', 'user_kind_words', 'user_kind_about', 'design_review', 'same_ask_reason', 'separate_reason', 'decision', 'since_you_wrote', 'latest', 'supersedes', 'words_over'] as const satisfies ReadonlyArray<keyof ThreadPatch>;

/** The write split into the decision that waits and the rest that lands now. Pure. */
export function splitDecision(patch: ThreadPatch): { decision: ThreadPatch; rest: ThreadPatch } {
  const decision: Record<string, unknown> = {};
  const rest: Record<string, unknown> = { ...patch };
  for (const k of DECISION_KEYS) if (patch[k] !== undefined) { decision[k] = patch[k]; delete rest[k]; }
  return { decision: decision as ThreadPatch, rest: rest as ThreadPatch };
}

/**
 * His questions on `t` since it last asked him (needsAt) that nothing answers yet. Stricter than
 * thread-owed.ts owedQuestions, where any newer summary clears a message with nothing filed under it:
 * here a summary answers only as summaryAnswers reads one (the thread is answered, and the words are
 * no holding words), so "still checking" on a working thread never brings the decision back. An older
 * question than his newest answered one is history, as there; an agent's message is not his. Pure.
 */
export function owedSinceAsk(t: OrgThread): OrgThread['messages'] {
  return unfiledSinceAsk(t).filter((m) => !summaryAnswers(t, m));
}

/** Those with no real answer filed under them, whatever the summary says: what the release waits for. Pure. */
export function unfiledSinceAsk(t: OrgThread): OrgThread['messages'] {
  const since = t.needsAt ?? '';
  const upTo = answeredUpTo(t);
  return t.messages.filter((m) => reachedAt(m) > since && (!m.delivery?.by || m.delivery.by === 'human') && asksAnswer(m)
    && (m.answer ? heldOpen(t, m) : m.at > upTo));
}

type HisMessage = OrgThread['messages'][number];

/** His own words on `t` since it last asked him, newest first: never an agent's. */
function hisSinceAsk(t: OrgThread): HisMessage[] {
  const since = t.needsAt ?? '';
  return t.messages.filter((m) => reachedAt(m) > since && (!m.delivery?.by || m.delivery.by === 'human') && m.via !== 'letter')
    .sort((a, b) => (reachedAt(a) < reachedAt(b) ? 1 : -1));
}

/** His newest word on the decision since it was last asked: a thanks, an ok or a "later" says nothing on it. Pure. */
export function lastWordOnAsk(t: OrgThread): HisMessage | null {
  return hisSinceAsk(t).find((m) => !isReactionOnly(m.text) && !putsOff(m.text)) ?? null;
}

/** His newest word asks for the choices: the decision goes back on the card (never by itself). Pure. */
export const wantsChoices = (t: OrgThread): boolean => { const m = lastWordOnAsk(t); return !!m && asksForChoices(m.text); };

/** He decided it in his own words since it was set aside: nothing is asked any more, the node acts on them. Pure. */
export function decidedSince(t: OrgThread): boolean {
  const m = lastWordOnAsk(t);
  return !!t.askAfterAnswer && !!m && decidesInWords(m.text, (t.askAfterAnswer?.patch.options as Array<{ label: string }> | undefined) ?? t.options);
}

/** Set aside, and his newest word gives no leave to ask it again: he neither asked for the choices nor told the node to change it and ask. Pure. */
export function staysAside(t: OrgThread): boolean {
  const m = t.askAfterAnswer ? lastWordOnAsk(t) : null;
  return !!t.askAfterAnswer && (!m || (!asksForChoices(m.text) && asksAboutDecision(m.text)));
}

/**
 * The card's own decision as his question takes it off (threads-model.ts fileMessage), or null when it
 * stays as before: the switch off, his answer or an instruction (words that ask for the choices set it aside too: Walnut puts it back with them), or a live letter
 * or Board choice, which carry their own buttons. Pure.
 */
export function setAside(t: OrgThread, m: { id: string; text: string; at: string }): HeldAsk | null {
  if (!answerBeforeAskNow() || t.closed || t.askOwner || liveHeld(t, 'letter') || liveHeld(t, 'choice')) return null;
  if ((t.options ?? []).some((o) => o.label.trim() === m.text.trim()) || decidesInWords(m.text, t.options) || !(asksForChoices(m.text) || asksAboutDecision(m.text) || putsOff(m.text))) return null;
  const by = t.reply_by ?? t.by;
  return {
    patch: { state: 'needs', ...(t.ask ? { ask: t.ask } : {}), reply: t.reply ?? '', ...(t.latest ? { latest: t.latest } : {}), ...(t.options?.length ? { options: t.options } : {}) },
    by: by === 'human' || !by ? 'agent' : by, at: m.at, for: m.id, own: true,
  };
}

/**
 * The question of his a node's write waits on, or null when the write goes as sent: a session's
 * write (never his, never Walnut's own) that hands the thread to him again (`handsToUser`:
 * threads-model.ts patchHandsToUser) after he wrote there since it last asked (thread-return.ts
 * wroteSinceNeeds), on an open thread with no live letter or Board choice (those carry their own
 * buttons), while his newest word on it is a question, answered or not, or an earlier question of
 * his has no answer (`answered`: the write comes with it). Words asking for the choices, or an
 * instruction ("change X and ask me again"), let it through. Pure.
 */
export function askWaitsOn(cur: OrgThread, patch: Pick<ThreadPatch, 'supersedes' | 'decision' | 'close' | 'reopen'>, by: ThreadWriter, handsToUser: boolean, answered = false): HisMessage | null {
  if (!answerBeforeAskNow() || !by.startsWith('task:') || !handsToUser) return null;
  // The asks it replaces are stepped aside by the store right after the write (threads-store.ts
  // applySupersedes): held, he would see neither. Such a write goes as sent.
  // One set aside already never comes back that way (threads-store.ts patchThread leaves the names out).
  if (patch.supersedes?.length && !cur.askAfterAnswer) return null;
  // Another decision is its own card (thread-return.ts `new`): refused as one, never kept as this one.
  if (patch.decision === 'new') return null;
  if (cur.closed || patch.close || patch.reopen || liveHeld(cur, 'letter') || liveHeld(cur, 'choice')) return null;
  if (!wroteSinceNeeds(cur)) return null;
  const last = lastWordOnAsk(cur);
  if (!last) return cur.askAfterAnswer ? hisSinceAsk(cur)[0] ?? null : null;
  if (asksForChoices(last.text)) return null;
  if (asksAboutDecision(last.text) && !decidesInWords(last.text, cur.options)) return last;
  return answered ? null : owedSinceAsk(cur).find((m) => asksAboutDecision(m.text)) ?? null;
}

/**
 * No line on his message is asked of a return (thread-return.ts `since`): his words since the last
 * ask have their answers under them, they asked for the choices, or the write is set aside. A return
 * that is not (a letter's or Board choice's card, his instruction) still says what it did. Pure.
 */
export function sinceAnswered(cur: OrgThread, patch: ThreadPatch, by: ThreadWriter, handsToUser: boolean): boolean {
  return answerBeforeAskNow() && (owedSinceAsk(cur).length === 0 || wantsChoices(cur) || askWaitsOn(cur, patch, by, handsToUser) !== null);
}

/** The receipt's words for a decision set aside (ops/org-threads.ts thread_update; a card line's, reply-card.ts). */
export function heldAskWords(threadId: string, forId: string): string {
  return `Kept, not shown to him: on ${threadId} he wrote about this decision (${forId}) and has not said he wants to decide. `
    + 'Only answer him, and end with one sentence that it still waits on him, with no options. Do not ask it again: it goes back on his card when he asks for the choices. '
    + 'His silence is no yes: keep what waits on it stopped. If his words did decide it, or it is no longer needed: thread_update with ask "" and that in reply ends it.';
}
