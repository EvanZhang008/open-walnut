/**
 * A thread the user wrote in that comes back to them. A card that keeps asking the same decision
 * after a reply reads as if the reply was never seen.
 *
 * The user's message takes a thread out of needs (threads-model.ts fileMessage). A node that puts it back
 * in needs after it may say what it did about that message (`since_you_wrote`): Walnut puts that line
 * under the decision. Said nothing, the card says only what the node wrote, never the user's words again.
 *
 * A question with its choices is put before the user as it stands, asked before on this thread or not, under an id of its own
 * and beside one not answered yet, unless the write says it is that one (undecided.ts). No flag is needed to ask.
 * Live buttons of a letter or a Board choice are the one exception, for they stay when the words over
 * them change, and the user would answer the other question: a write there that changes the summary or the
 * choices says whether it still asks that decision (`decision`: "same") or another ("new", its own
 * card). Read from the fields alone.
 *
 * threads_answer_before_ask (as Claude Code reads typing instead of picking): any reply of the user ends the
 * decision, whatever it says, so no word of it is classified. A further decision is a new question, never a repeat
 * that leaves the reply unanswered. While what the user said to it has no answer yet no decision goes on that card
 * again, but in the reply that answers them: for words, whatever is asked (wordsUnheard); for a pick, that very question (pickUnheard).
 * Words written there with no decision to answer are no reply to one: a question after them goes up, they stay "No reply yet"
 * and the agent is told them (passedOver).
 * Guard: tests/core/org/thread-answer-first.test.ts.
 * Pure but for that switch; threads-model.ts updateThread calls it.
 */
import type { OrgThread, ThreadPatch, ThreadWriter } from './threads-model.js';
import { plainLabels } from '../../lib/card-question.js';
import { withoutCredentials } from '../credential-text.js';
import { isAskThread } from './ask-thread-mark.js';
import { liveHeld } from './held-marks.js';
import { notItsChoices } from './held-over.js';
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import { pickedOf, unansweredOf, type Status5Thread } from './thread-status5.js';
import { reachedAt } from './thread-reply-standing.js';
import { cardSays } from './thread-said.js';
import { optionWithin } from './thread-repick.js';
import { answeredAll } from './thread-picked.js';
import { sameQuestionText } from './thread-text-stands.js';
import { validReplies, type ThreadReply } from './thread-requests.js';
import { questionsOn } from './undecided.js';
import { sameWrite } from './ask-alike.js';
import { unreadByNode } from './thread-requests-edit.js';
import { clipTo } from './thread-answer-max.js';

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

/** The replies on the thread, his opening post's too. */
export const repliesOn = (t: { opener?: unknown; messages?: readonly unknown[] }): ThreadReply[] => [t.opener, ...(t.messages ?? [])].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies));
/** The messages of the thread that ask him a decision. */
export const asksOn = (t: { opener?: unknown; messages?: readonly unknown[] }): ThreadReply[] => repliesOn(t).filter((r) => r.kind === 'ask');

/** When the thread last asked him: the time it keeps, or, on an older card with none, that of the message that asks. */
export const askedAt = (t: { opener?: unknown; messages?: readonly unknown[]; needsAt?: string }): string => t.needsAt ?? asksOn(t).reduce((a, r) => (r.at > a ? r.at : a), '');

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
 * His words on `t` since it last asked him (askedAt) that nothing answers yet, by the status rule
 * (thread-status5.ts unansweredOf). An agent's message is not his. A choice he pressed is none of
 * them: another decision may follow it at once. `picksToo` adds those the agent did nothing about yet (pickedOf), for the SAME question asked again. Pure.
 */
export function owedSinceAsk(t: OrgThread, picksToo = false): OrgThread['messages'] {
  const since = askedAt(t);
  const s = t as unknown as Status5Thread, owed = picksToo ? [...unansweredOf(s), ...pickedOf(s)] : unansweredOf(s);
  return t.messages.filter((m) => owed.includes(m.id) && reachedAt(m) > since && (!m.delivery?.by || m.delivery.by === 'human'));
}

/** His words are one of the choices his card shows, for a send that names no question and nothing more (thread-repick.ts optionWithin). Pure. */
export function picksChoice(t: Pick<OrgThread, 'options' | 'letter' | 'reportAsk'>, text: string): boolean {
  return optionWithin(text, [...[...(t.options ?? []), ...(t.letter?.options ?? [])].map((o) => o.label), ...(t.reportAsk?.options ?? [])]) !== undefined;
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
 * has one, that decision asked of him as the task's own question is the same push (card-decision.ts needsThreadOf). `picksToo`
 * as in owedSinceAsk, for a reader that compares the question. Pure but for the switch.
 */
export function endedUnanswered(t: OrgThread, picksToo = false): boolean {
  return answerBeforeAskNow() && !!t.needsAt && t.state !== 'needs' && !t.closed && !t.movedTo && !t.mergedInto && !t.askOwner && owedSinceAsk(t, picksToo).length > 0;
}

/** The write brings choices that are not those of the letter or Board choice whose buttons are on the card. Pure. */
const otherChoicesOverItem = (cur: OrgThread, patch: ThreadPatch): boolean => (['letter', 'choice'] as const).some((kind) => liveHeld(cur, kind) && notItsChoices(patch.options, cur, kind));

/** Whether the write's choices are the card's, by id where it gives one and by label (their order is no change, nor the pick's mark in one: plainLabels). */
export function sameOptions(next: readonly unknown[], cur: ReadonlyArray<{ id: string; label: string }>): boolean {
  const labelOf = (o: unknown) => String((typeof o === 'string' ? o : (o as { label?: unknown } | null)?.label) ?? '');
  const idOf = (o: unknown) => (o as { id?: unknown } | null)?.id;
  const given = plainLabels(next.map(labelOf)), has = plainLabels(cur.map((c) => c.label));
  return next.length === cur.length && cur.every((c, i) => next.some((o, j) => given[j] === has[i] && (typeof idOf(o) !== 'string' || idOf(o) === c.id)));
}

/**
 * The question a node's write puts on `cur` is the one he picked an answer to there, and nothing the agent wrote came after his pick
 * (pickedOf): his pick, and the message of his that holds it. The same question is the one with the card's decision id, by decision="same"
 * or by naming no other, or the one whose stored text it is. Asked again he reads that his pick was not heard, so it is not put to him, and
 * the agent is told what he picked (2026-12-28). What it says of his pick lets the question through: `since_you_wrote`, or words of the same turn on
 * its line (`spoke`). Of what an op's own words say nothing is asked: they are the question's. Pure but for the switch.
 */
export function pickUnheard(cur: OrgThread, patch: ThreadPatch, spoke = false): { his: OrgThread['messages'][number]; pick: string } | null {
  if (!answerBeforeAskNow() || spoke || patch.since_you_wrote?.trim()) return null;
  const named = patch.decision === 'same' || (patch.ask === undefined && patch.decision !== 'new');
  // Another question of the card waits in these words, the one named by its id or, with no mark, the card's own: the write puts that one, and his
  // pick on its neighbour is no word on it. The very write of the one he picked on is that one again.
  const id = patch.decision?.startsWith('ask-') ? patch.decision : patch.decision === 'new' ? undefined : cur.askId, waits = !!id && questionsOn(cur).some((r) => r.askId === id && (named || sameQuestionText(r, patch)));
  const isIt = (r: ThreadReply): boolean => (waits ? r.askId === id || (!patch.decision && sameWrite(r, patch)) : named ? (!!r.askId && r.askId === cur.askId) || sameQuestionText(r, cur) : sameQuestionText(r, patch));
  // With words of his under it, his pick waits for an answer to those.
  const s = cur as unknown as Status5Thread, picked = new Set([...pickedOf(s), ...unansweredOf(s)]);
  for (const his of [...cur.messages].reverse()) {
    const r = picked.has(his.id) ? answeredAll(cur, his).find((x) => x.acted!.how === 'choice' && isIt(x)) : undefined;
    if (r) return { his, pick: r.acted!.pick?.label ?? his.text };
  }
  return null;
}

/**
 * What he wrote to the card's decision, or under his pick on it, with no answer yet: a question put on that card now would stand under his
 * words as if he had said nothing. Read
 * from the marks alone: his reply or his pick ended the decision last asked there, and nothing answers what he wrote since. Words of the turn that asks
 * (`spoke`) answer him, but for a line of his that turn has not read; `since_you_wrote` does not, for his card shows it nowhere. Pure but for the switch.
 */
export function wordsUnheard(cur: OrgThread, spoke = false): OrgThread['messages'] {
  const asks = asksOn(cur), since = askedAt(cur);
  const toIt = (m: OrgThread['messages'][number]): boolean => !asks.length || asks.some((r) => (r.acted?.how === 'reply' || r.acted?.how === 'choice') && r.acted.at >= since && ms(r.acted.at) <= ms(reachedAt(m)));
  return passedOver(cur).filter((m) => toIt(m) && (!spoke || unreadByNode(m)));
}

/** The most of a line of his a refusal quotes, alone and beside others: nearly every line whole, for the session may not have it yet (lines-told.ts). */
const QUOTED_MAX = 2_000;
const QUOTED_EACH = 400;
/** What a refusal quotes of his words, and the messages it holds whole. */
function quotedOf(cur: OrgThread, his: OrgThread['messages']): { words: string; whole: OrgThread['messages'] } {
  const said = his.map((m) => { const w = withoutCredentials(m.text).replace(/\s+/g, ' ').trim(); return { m, w, whole: w.length <= (his.length > 1 ? QUOTED_EACH : QUOTED_MAX) }; });
  return {
    words: said.map(({ m, w, whole }) => (whole ? `"${w}"` : `"${clipTo(w, his.length > 1 ? QUOTED_EACH : QUOTED_MAX)}" (cut: thread_get {"id":"${cur.id}","message":"${m.id}"} reads it whole)`)).join(' and '),
    whole: said.filter((x) => x.whole).map((x) => x.m),
  };
}

/** His messages a refusal of this write quotes whole, so who gets it has his words (lines-told.ts). Pure but for the switch. */
export function givenByRefusal(cur: OrgThread, patch: ThreadPatch, spoke = false): OrgThread['messages'] {
  const his = wordsUnheard(cur, spoke);
  if (his.length) return quotedOf(cur, his).whole;
  const p = pickUnheard(cur, patch, spoke);
  return p && pickIsAll(p) ? [p.his] : [];
}

/** His pick is all his message says, so a refusal that names it gave the agent the message whole (lines-told.ts). Pure. */
const pickIsAll = ({ his, pick }: { his: { text: string }; pick: string }): boolean => his.text.trim() === pick.trim();

/**
 * What a node's write that puts the card before him lacks, or null: `words` (what he wrote to its decision has no answer yet: wordsUnheard), `heard` (he picked this very question's answer and has no word on it: pickUnheard), `decision` (live buttons are on it, its
 * summary, question or choices change, and the write says not whether it is still that decision, or says it is with other choices), `new` (another
 * decision over live buttons, or after words of his: a card line's opens its own card, reply-card-decision.ts; an op's goes
 * on this one, but over live buttons: returnRefusal; over a plain question that waits it goes beside that one). `handsToUser`: the write moves the card into needs. Pure.
 */
export function returnLack(cur: OrgThread, patch: ThreadPatch, by: ThreadWriter, handsToUser: boolean, spoke = false): 'words' | 'heard' | 'new' | 'decision' | null {
  if (by === 'human') return null;
  if (handsToUser && wordsUnheard(cur, spoke).length) return 'words';
  if (handsToUser && pickUnheard(cur, patch, spoke)) return 'heard';
  const first = answerBeforeAskNow() && handsToUser;
  // A press there answers the item, so "the same decision" with other choices says two things (2026-12-27).
  if (patch.decision === 'same') return otherChoicesOverItem(cur, patch) ? 'decision' : null;
  // Only a write that keeps it in needs: answering him (answered), stepping aside (pending) never asks.
  if (!handsToUser && !(cur.state === 'needs' && (patch.state === undefined || patch.state === 'needs'))) return null;
  // Choices replaced by others (taking them off, or adding them where there were none, keeps the decision).
  const choices = Array.isArray(patch.options) && patch.options.length > 0 && !!cur.options?.length && !sameOptions(patch.options, cur.options);
  const changed = choices || (liveButtons(cur) && (['reply', 'ask'] as const).some((k) => typeof patch[k] === 'string' && patch[k].trim() !== (cur[k] ?? '').trim()));
  if (patch.decision !== 'new') return changed && liveButtons(cur) ? 'decision' : null;
  // His reply ended the one before: the next one, called new or not, goes on the card that holds his words and their answer.
  if (first && !liveButtons(cur)) return null;
  return (handsToUser ? wroteSinceNeeds(cur) : changed && liveButtons(cur) && askedBefore(cur)) ? 'new' : null;
}

/** His words on a card that asked him before, with no answer yet, which a question put now passes over: it answers none of them (thread-requests-replies.ts). A first question after his request is its answer. Pure but for the switch. */
export const passedOver = (t: OrgThread): OrgThread['messages'] => (answerBeforeAskNow() && (askedBefore(t) || !!askedAt(t)) ? owedSinceAsk(t) : []);

/** Such words, and nothing the card says was written since: a line that adds nothing to the card says nothing to them. Pure but for the switch. */
export const passedInSilence = (t: OrgThread): boolean => { const his = passedOver(t); return his.length > 0 && his.every((m) => reachedAt(m) > (cardSays(t)?.at ?? '')); };

/** Why a node's write that puts the thread before him again is refused, or null (returnLack, in the op's words). */
export function returnRefusal(cur: OrgThread, patch: ThreadPatch, by: ThreadWriter, handsToUser: boolean, spoke = false): string | null {
  const lack = returnLack(cur, patch, by, handsToUser, spoke);
  if (lack === 'words') {
    const his = wordsUnheard(cur, spoke), last = his[his.length - 1]!;
    return `Not put to him: he wrote ${quotedOf(cur, his).words}, which has no answer yet, so a question now reads to him as his words being ignored. `
      + `Answer him first, in words over the card line${!last.reqNode && last.req !== undefined ? ` (request="#${last.req}")` : ''}, and end the same reply with the question if it still waits on him after that, fitted to what he said. By thread_update: state "done" with the answer in reply, then the question.`;
  }
  if (lack === 'heard') {
    const p = pickUnheard(cur, patch, spoke)!;
    return `He picked "${withoutCredentials(p.pick)}" on this very question (${p.his.id}${pickIsAll(p) ? '' : `, with words of his: thread_get {"id":"${cur.id}","message":"${p.his.id}"} reads them`}) and waits for what comes of it, so it is not put to him again: he would read that his pick was not heard. `
      + 'Tell him first what you do with it (state "done" or "wip", in your words). Another question goes up with decision "new" and its own ask.';
  }
  if (lack === 'decision' && patch.decision === 'same') {
    return `Not written: decision "same" keeps this card's ${liveHeld(cur, 'letter') ? `letter (${cur.letter!.id})` : 'Board choice'} and its choices, and yours are others. Leave the choices out, or say decision "new" for another question (the one before is over then).`;
  }
  if (lack === 'decision') {
    return `Not written: this card holds the live buttons of ${liveHeld(cur, 'letter') ? `its letter (${cur.letter!.id})` : 'its Board choice'}, and its words or choices changed. `
      + 'Say decision "same" when it still asks that decision, or "new" when it is another one (the one before is over then), so what they press answers what they read.';
  }
  if (lack === 'new' && liveButtons(cur)) {
    return 'Not handed to the user: a new decision is its own card, never a rewrite of this one. Answer their message here '
      + '(state done, with since_you_wrote or the answer in your summary), then open the new decision with thread_create '
      + `naming this thread in supersedes ("${cur.id}") when it replaces what this one asked${cur.letter ? ` and its letter (${cur.letter.id})` : ''}.`;
  }
  return null;
}

/**
 * The card's summary when it comes back after the user's words: the decision first, then what was done
 * since they wrote (`since`). Never the user's words again: a card that opens with a full quote of the
 * message hides the matter it is about.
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
