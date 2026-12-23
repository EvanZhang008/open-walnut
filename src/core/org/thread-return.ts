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
 * Pure; threads-model.ts updateThread calls it.
 */
import type { OrgThread, ThreadPatch, ThreadWriter } from './threads-model.js';
import { liveHeld } from './held-marks.js';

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

/** Whether the write's choices are the card's, by id where it gives one and by label (their order is no change). */
function sameOptions(next: readonly unknown[], cur: ReadonlyArray<{ id: string; label: string }>): boolean {
  const labelOf = (o: unknown) => String((typeof o === 'string' ? o : (o as { label?: unknown } | null)?.label) ?? '').replace(/\s+/g, ' ').trim();
  const idOf = (o: unknown) => (o as { id?: unknown } | null)?.id;
  return next.length === cur.length && cur.every((c) => next.some((o) => labelOf(o) === c.label.trim() && (typeof idOf(o) !== 'string' || idOf(o) === c.id)));
}

/**
 * What a node's write that puts the card before him lacks, or null: `decision` (live buttons are on it, its
 * summary or choices change, and the write says not whether it is still that decision), `new` (another
 * decision than this card asked before: a card line's opens its own card, reply-card-decision.ts; an op's goes
 * on this one, but over live buttons: returnRefusal). `handsToUser`: the write moves the card into needs. Pure.
 */
export function returnLack(cur: OrgThread, patch: ThreadPatch, by: ThreadWriter, handsToUser: boolean): 'new' | 'decision' | null {
  if (by === 'human' || patch.decision === 'same') return null;
  // Only a write that keeps it in needs: answering him (answered), stepping aside (pending) never asks.
  if (!handsToUser && !(cur.state === 'needs' && (patch.state === undefined || patch.state === 'needs'))) return null;
  // Choices replaced by others (taking them off, or adding them where there were none, keeps the decision).
  const choices = Array.isArray(patch.options) && patch.options.length > 0 && !!cur.options?.length && !sameOptions(patch.options, cur.options);
  const changed = choices || (liveButtons(cur) && typeof patch.reply === 'string' && patch.reply.trim() !== (cur.reply ?? '').trim());
  if (patch.decision !== 'new') return changed && liveButtons(cur) ? 'decision' : null;
  // One his question set aside comes back on its own card with his answer, called new or not (2026-12-23).
  if (cur.askAfterAnswer) return null;
  return (handsToUser ? wroteSinceNeeds(cur) : changed && askedBefore(cur)) ? 'new' : null;
}

/** Why a node's write that puts the thread before him again is refused, or null (returnLack, in the op's words). */
export function returnRefusal(cur: OrgThread, patch: ThreadPatch, by: ThreadWriter, handsToUser: boolean): string | null {
  const lack = returnLack(cur, patch, by, handsToUser);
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
