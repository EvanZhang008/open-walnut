/**
 * A thread he wrote in that comes back to him (2026-11-21, the user, of a thread whose card kept
 * asking a decision after he had written back three times, each time with a question: "I already
 * replied, why is it still there?").
 *
 * His message takes a thread out of needs (threads-model.ts fileMessage). A node that puts it back
 * in needs after it may say what it did about his message (`since_you_wrote`): Walnut puts that line
 * under the decision. Said nothing, the card says only what the node wrote, never his words again.
 *
 * A question with its choices is put before him as it stands, asked before on this thread or not: the
 * newest one takes the place of the one before, under an id of its own (2026-12-23, the user, of a decision
 * dropped for a missing `decision`: "there is a decision already so next decision need some flag?").
 * Live buttons of a letter or a Board choice are the one exception, for they stay when the words over
 * them change, and he would answer the other question: a write there that changes the summary or the
 * choices says whether it still asks that decision (`decision`: "same") or another ("new", its own
 * card). Read from the fields alone.
 *
 * threads_answer_before_ask (2026-12-23, the user, translated: "once I reply, that multiple choice question
 * is past. If you still want me to decide, give me another one. But you cannot just repeat it and not
 * answer my question"; as Claude Code reads typing instead of picking): any reply of his ends the decision,
 * whatever it says, so no word of his is classified, and the node asks him there again only once his words
 * have an answer (owedSinceAsk), or in the reply that answers them (`answered`).
 * Guard: tests/core/org/thread-answer-first.test.ts.
 * Pure but for that switch; threads-model.ts updateThread calls it.
 */
import type { OrgThread, ThreadPatch, ThreadWriter } from './threads-model.js';
import { withoutCredentials } from '../credential-text.js';
import { oneDecision } from '../ask-decision.js';
import { isAskThread } from './ask-thread-mark.js';
import { liveHeld } from './held-marks.js';
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import { summaryAnswers } from './thread-owed.js';
import { answeredUpTo, asksAnswer, heldOpen } from './thread-answer-facts.js';
import { reachedAt } from './thread-reply-standing.js';
import { onlyHoldsWork } from './thread-summary-content.js';
import { threadAskText } from './thread-view.js';

const ms = (iso: string | undefined): number => { const n = Date.parse(iso ?? ''); return Number.isFinite(n) ? n : 0; };

/**
 * His latest words in the thread, if any: the newest by time, never a button he clicked (its label,
 * his answer: the next decision then is the node's next step) or a line an agent filed for him.
 */
export function lastHisMessage(t: Pick<OrgThread, 'messages'> & Partial<Pick<OrgThread, 'options' | 'letter'>>): { at: string; text: string } | null {
  const labels = new Set([...(t.options ?? []), ...(t.letter?.options ?? [])].map((o) => o.label.trim()));
  const words = t.messages.filter((m) => !labels.has(m.text.trim()) && (!m.delivery?.by || m.delivery.by === 'human'));
  const m = words.reduce<typeof words[number] | undefined>((a, b) => (!a || ms(b.at) >= ms(a.at) ? b : a), undefined);
  return m ? { at: m.at, text: m.text } : null;
}

/** The thread already asked him a decision: it waited on him before, or it holds a letter's choice. */
function askedBefore(t: Pick<OrgThread, 'needsAt' | 'letter' | 'options'>): boolean {
  return !!t.needsAt || !!t.letter || !!t.options?.length;
}

/**
 * It asked him before and he wrote since: putting it before him again is a return. A first ask
 * after his request (a thread his message opened) is not one: his words are what it answers.
 */
export function wroteSinceNeeds(t: Pick<OrgThread, 'messages' | 'needsAt' | 'letter' | 'options'>): boolean {
  const his = lastHisMessage(t);
  return !!his && askedBefore(t) && (!t.needsAt || ms(his.at) > ms(t.needsAt));
}

/** A decision letter or a Board choice whose own buttons are still on the thread. */
const liveButtons = (t: Pick<OrgThread, 'letter' | 'choice'>): boolean => liveHeld(t, 'letter') || liveHeld(t, 'choice');

/**
 * His words on `t` since it last asked him (needsAt) that nothing answers yet. Stricter than
 * thread-owed.ts owedQuestions, where any newer summary clears a message with nothing filed under it:
 * here a summary answers only as summaryAnswers reads one (the thread is answered, and the words are
 * no holding words), so "still checking" on a working thread is no answer, nor is "let me check" filed
 * under his words by a reply with no card line. A message older than his
 * newest answered one is history, as there; an agent's message is not his. A choice he pressed is left
 * out: another decision may follow it at once (`picksToo` counts it, for the SAME question asked again). Pure.
 */
export function owedSinceAsk(t: OrgThread, picksToo = false): OrgThread['messages'] {
  const since = t.needsAt ?? '';
  const upTo = answeredUpTo(t);
  return t.messages.filter((m) => reachedAt(m) > since && (!m.delivery?.by || m.delivery.by === 'human') && asksAnswer(m) && (picksToo || !pickedAlone(m))
    && (m.answer ? (m.answer.interim ? heldOpen(t, m) : onlyHoldsWork(m.answer.text)) : m.at > upTo) && !summaryAnswers(t, m));
}

/** He pressed one of the decision's choices and wrote nothing beside it: that decided it, and asks for no answer before the next one. */
const pickedAlone = (m: OrgThread['messages'][number]): boolean => !!m.picked && !m.text.trim().includes('\n');

/** His words name one of the choices his card shows in their first line, as a press sends it (with or without words of his own under it). Pure. */
export function picksChoice(t: Pick<OrgThread, 'options' | 'letter' | 'reportAsk'>, text: string): boolean {
  const first = text.trim().split('\n', 1)[0]!.trim();
  return !!first && [...[...(t.options ?? []), ...(t.letter?.options ?? [])].map((o) => o.label), ...(t.reportAsk?.options ?? [])].some((l) => l.trim() === first);
}

/**
 * The question his card shows him now on `t`: the thread's own decision, or the task's own question
 * placed there (reportAsk). Not on a thread Walnut opened for that question alone (askThread): its
 * own rules end it. Pure.
 */
export const asksThere = (t: Pick<OrgThread, 'state' | 'reportAsk' | 'askThread'>): boolean => t.state === 'needs' || (!!t.reportAsk && !isAskThread(t));

/** What a thread keeps of the task's question its card showed when he wrote back on it: when it asked and its words, as a decision of its own leaves them, so endedUnanswered reads both alike. Pure. */
export function endedReportAsk(t: OrgThread): Partial<OrgThread> {
  if (!answerBeforeAskNow() || t.state === 'needs' || !t.reportAsk || !asksThere(t)) return {};
  return { needsAt: t.reportAsk.at, askId: t.reportAsk.id, ...(t.reportAsk.ask ? { ask: t.reportAsk.ask } : {}) };
}

/**
 * His reply ended the decision `t` asked and has no answer yet (threads_answer_before_ask). Until it
 * has one, that decision asked of him in another place is the same push: on a new card
 * (thread-supersede.ts), or as the task's own question (card-decision.ts needsThreadOf). `picksToo`
 * as in owedSinceAsk, for a reader that compares the question. Pure but for the switch.
 */
export function endedUnanswered(t: OrgThread, picksToo = false): boolean {
  return answerBeforeAskNow() && !!t.needsAt && t.state !== 'needs' && !t.closed && !t.movedTo && !t.mergedInto && !t.askOwner && owedSinceAsk(t, picksToo).length > 0;
}

/** The write asks in the words the thread asked last (his "Not yet" pressed, then that decision again, is a push too). Pure. */
const asksSameQuestion = (t: OrgThread, patch: ThreadPatch): boolean =>
  oneDecision({ ask: threadAskText(t) }, { ask: threadAskText({ ask: patch.ask ?? t.ask, reply: typeof patch.reply === 'string' ? patch.reply : t.reply }) });

/** Whether the write's choices are the card's, by id where it gives one and by label (their order is no change). */
function sameOptions(next: readonly unknown[], cur: ReadonlyArray<{ id: string; label: string }>): boolean {
  const labelOf = (o: unknown) => String((typeof o === 'string' ? o : (o as { label?: unknown } | null)?.label) ?? '').replace(/\s+/g, ' ').trim();
  const idOf = (o: unknown) => (o as { id?: unknown } | null)?.id;
  return next.length === cur.length && cur.every((c) => next.some((o) => labelOf(o) === c.label.trim() && (typeof idOf(o) !== 'string' || idOf(o) === c.id)));
}

/**
 * What a node's write that puts the card before him lacks, or null: `answer` (his reply ended the decision
 * there and has none yet, nor does this write come with it: threads_answer_before_ask), `decision` (live buttons are on it, its
 * summary or choices change, and the write says not whether it is still that decision), `new` (another
 * decision than this card asked before: a card line's opens its own card, reply-card-decision.ts; an op's goes
 * on this one, but over live buttons: returnRefusal). `handsToUser`: the write moves the card into needs. Pure.
 */
export function returnLack(cur: OrgThread, patch: ThreadPatch, by: ThreadWriter, handsToUser: boolean, answered = false): 'answer' | 'new' | 'decision' | null {
  if (by === 'human') return null;
  const first = answerBeforeAskNow() && handsToUser;
  if (first && !answered && askedBefore(cur) && owedSinceAsk(cur, asksSameQuestion(cur, patch)).length > 0) return 'answer';
  if (patch.decision === 'same') return null;
  // Only a write that keeps it in needs: answering him (answered), stepping aside (pending) never asks.
  if (!handsToUser && !(cur.state === 'needs' && (patch.state === undefined || patch.state === 'needs'))) return null;
  // Choices replaced by others (taking them off, or adding them where there were none, keeps the decision).
  const choices = Array.isArray(patch.options) && patch.options.length > 0 && !!cur.options?.length && !sameOptions(patch.options, cur.options);
  const changed = choices || (liveButtons(cur) && typeof patch.reply === 'string' && patch.reply.trim() !== (cur.reply ?? '').trim());
  if (patch.decision !== 'new') return changed && liveButtons(cur) ? 'decision' : null;
  // His reply ended the one before: the next one, called new or not, goes on the card that holds his words and their answer.
  if (first && !liveButtons(cur)) return null;
  return (handsToUser ? wroteSinceNeeds(cur) : changed && askedBefore(cur)) ? 'new' : null;
}

/** threads_answer_before_ask: why a decision waits for his answer, and what the next one is, for the op's refusal and a card line's (reply-card-stop.ts). */
export function answerFirstWords(cur?: OrgThread): string {
  const his = cur ? lastHisMessage(cur) : null;
  const quoted = his ? `"${withoutCredentials(his.text).replace(/\s+/g, ' ').slice(0, 80)}"` : '';
  return `his reply${quoted ? ` (${quoted})` : ''} ended the decision that was there, and it has no answer yet. Asked again first, it reads to him as his words being ignored. `
    + 'Answer him, and when the matter still waits on him after that, end the same reply with the decision asked again, fitted to what he said: else nobody raises it again. Only what he said yes to is a yes: the rest stays stopped.';
}

/** Why a node's write that puts the thread before him again is refused, or null (returnLack, in the op's words). */
export function returnRefusal(cur: OrgThread, patch: ThreadPatch, by: ThreadWriter, handsToUser: boolean, answered = false): string | null {
  const lack = returnLack(cur, patch, by, handsToUser, answered);
  if (lack === 'answer') return `Not handed to the user: ${answerFirstWords(cur)} In your chat reply, answer him in words, then the card line of ${cur.id} with state="needs" when a decision is still needed (by thread_update: state "answered" with the answer in reply, then the decision).`;
  if (lack === 'decision') {
    return `Not written: this card holds the live buttons of ${liveHeld(cur, 'letter') ? `its letter (${cur.letter!.id})` : 'its Board choice'}, and its words or choices changed. `
      + 'Say decision "same" when it still asks that decision, or "new" when it is another one, so what they press answers what they read.';
  }
  if (lack === 'new' && liveButtons(cur)) {
    return 'Not handed to the user: a new decision is its own card, never a rewrite of this one. Answer their message here '
      + '(state answered, with since_you_wrote or the answer in your summary), then open the new decision with thread_create '
      + `naming this thread in supersedes ("${cur.id}") when it replaces what this one asked${cur.letter ? ` and its letter (${cur.letter.id})` : ''}.`;
  }
  return null;
}

/**
 * The card's summary when it comes back after his words: the decision first, then what was done
 * since he wrote (`since`). Never his words again (2026-11-23, the user, on a card that opened with
 * his own voice message quoted: "it repeats my question completely ... summarize it, or just say the
 * matter").
 */
export function returnedReply(cur: Pick<OrgThread, 'messages'>, since: string, reply: string): string {
  const his = lastHisMessage(cur);
  const zh = /[\u4e00-\u9fff]/.test(`${since}${reply}${his?.text ?? ''}`);
  const at = his ? his.at.slice(11, 16) : '';
  const head = zh
    ? `**\u4f60 ${at} \u7559\u8a00\u4e4b\u540e\uff1a**`
    : `**Since your message at ${at} UTC:**`;
  return `${reply.replace(SINCE_NOTE, '').trim()}\n\n${head} ${since.trim()}`;
}

/** The note an earlier return left at the summary's end: the next one replaces it (a card is no log of its thread). */
const SINCE_NOTE = /\n\n\*\*(?:Since your message at (?:\d\d:\d\d)? UTC:|\u4f60 (?:\d\d:\d\d)? \u7559\u8a00\u4e4b\u540e\uff1a)\*\* [\s\S]*$/;
