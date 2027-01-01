/**
 * His answer to a decision belongs to that decision (experiment threads_request_response; 2026-12-26: with the page drawn
 * anew the question was a line, "Replied", and his own answer a "Message" under it). The store keeps the link on both: the
 * question, when he ended it (`acted.at`), and his message, the id of the question he wrote it on (same-question.ts
 * answeredAsk). answersIn is the ONE reading of it for the page: the Threads cards, the Time view's items and the card in
 * the chat (request-decided.ts). withAnswersInPlace then puts the box his answer was filed in, with what the agent said on
 * it, in the card of its question, where it is drawn once, under the options (RequestCard.tsx). His words are never compared. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { isDecisionAck } from '../../../../src/core/org/decision-ack';
import { answeredAsk } from '../../../../src/core/org/same-question';
import { waysRead } from '../../../../src/core/org/thread-repick';
import { answeredByHim, isTold, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { OnQuestion } from '../../../../src/core/org/thread-message-types';
import type { Ended } from './decision-ended';
import { endedForNone } from './ended-for-none';
import { optionAndWords } from './option-words';
import { isWord } from './request-reactions';
import { ownPart, runOfBox, type RequestHead } from './request-runs';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Holder = { replies?: ThreadReply[] };
type Said = OrgThreadMessage & { answers?: { ask_id: string }; took?: { askId?: string }; onQuestion?: OnQuestion };

const READ = new WeakMap<object, ReadonlyMap<ThreadReply, OrgThreadMessage[]>>();

/** His messages that answered each question put to him on `t`, the one that ended it first. One he took back is none, and an Acknowledge answers nothing (decision-ack.ts), nor do words that ended several (ended-for-none.ts). */
export function answersIn(t: Pick<OrgThread, 'opener' | 'messages'>): ReadonlyMap<ThreadReply, OrgThreadMessage[]> {
  const had = READ.get(t);
  if (had) return had;
  const asks = [t.opener as Holder | undefined, ...(t.messages as Holder[])].flatMap((h) => (h?.replies ?? []).filter((r) => r.kind === 'ask'));
  const out = new Map<ThreadReply, OrgThreadMessage[]>();
  const newest = (of: ThreadReply[]): ThreadReply | undefined => of.reduce<ThreadReply | undefined>((a, b) => (!a || b.at >= a.at ? b : a), undefined);
  if (asks.length) for (const m of t.messages as readonly Said[]) {
    if (m.delivery?.withdrawn || isDecisionAck(m.text)) continue;
    const id = answeredAsk(m), ended = newest(asks.filter((r) => answeredByHim(r) && r.acted!.at === m.at));
    // One id may be asked again later: his words are for the asking he had before him.
    const r = ended ?? (id ? newest(asks.filter((x) => x.askId === id && x.at <= m.at)) : undefined);
    if (r && !(r.acted?.at === m.at && endedForNone(t, r))) out.set(r, ended ? [m, ...(out.get(r) ?? [])] : [...(out.get(r) ?? []), m]);
  }
  READ.set(t, out);
  return out;
}

/** What of his answer `text` the options do not say already: the words he sent with the one he picked, all of it where none is marked. Pure. */
export function besidePick(text: string, pick: string | undefined): string {
  if (!pick) return text;
  const ways = waysRead(text).map((w) => w.trim());
  // The option and his words as the page writes them: a paragraph under it, or, in a task's own form, after it (user-status.ts askAnswerText).
  return ways.map(optionAndWords).find(({ label }) => label.trim() === pick.trim())?.words ?? ways.find((w) => w.startsWith(`${pick.trim()}. `))?.slice(pick.trim().length + 2) ?? text;
}

/** The box of the question whose answer box `b`, the agent's words alone, came on: said there after it, and before he wrote again. They stand right after his words, in that question's card. */
function cameOn(b: Box, t: OrgThread, homes: ReadonlyMap<string, Box>): Box | undefined {
  const words = flat(ownPart(b.text ?? '')), holders = [t.opener as Holder | undefined, ...(t.messages as Holder[])];
  for (const [ask, [m]] of words ? answersIn(t) : []) {
    const home = homes.get(m!.id), next = t.messages.find((x) => x.at > m!.at)?.at ?? '9999';
    if (home && home !== b && home.kind !== 'decision' && holders.find((h) => h?.replies?.includes(ask))!.replies!.some((r) => r.kind !== 'ask' && !r.noAnswer && !isTold(r) && r.at > m!.at && r.at < next && flat(ownPart(r.text)) === words)) return home;
  }
  return undefined;
}

/** It is a decision, and he answered it: by a pick or in his own words. An older wording of one is none. Pure. */
export const isAnswered = ({ p, each: { ended } }: { p: Pick<Box, 'answered'>; each: { ended?: Ended } }): boolean => !!p.answered?.length || (ended?.how === 'replied' && !ended.reworded);

const silent = (b: Box): boolean => !b.text?.trim() && !b.live && !b.more?.length && !b.ack && !b.handedTo?.length;

/** `boxes` with each answer of his drawn at the question it answered (`answered`, request-decided.ts withDecidedQuestions), and its own box in that question's card. Itself with none. */
export function withAnswersInPlace<B extends CardBoxes<OrgThreadMessage>>(boxes: B, heads: ReadonlyMap<string, RequestHead> | null, t?: OrgThread): B {
  const all = [...boxes.earlier, ...boxes.open, ...(boxes.decision ? [boxes.decision] : [])];
  const at = new Map<string, Box>(), drawn = new Set<string>(), picks = new Set<string>();
  // One place for each: the first box that has the question.
  const once = <X extends Pick<Box, 'answered' | 'chose'>>(x: X, home: Box): X => {
    if (!x.answered) return x;
    const [m, ...later] = x.answered;
    if (drawn.has(m!.id)) { const { answered: _again, ...rest } = x; return rest as X; }
    drawn.add(m!.id);
    if (!besidePick(m!.text, x.chose?.pick).trim() && !m!.images?.length) picks.add(m!.id);
    for (const h of [m!, ...later]) at.set(h.id, home);
    return x;
  };
  const placed = new Map<Box, Box>();
  for (const b of all) {
    const own = once(b, b), more = own.more?.map((r) => once(r, b));
    placed.set(b, more?.some((r, i) => r !== own.more![i]) ? { ...own, more } : own);
  }
  if (!drawn.size) return boxes;
  // The card of a question is the one its own box is in: his answer to an earlier one may hold it. A box with words the card has in a
  // Request (request-runs.ts cardHeads) is that Request's, whatever else he answered in it: moved with one of them, the Request lost its name and what it was told stood in another.
  const cardOf = (b: Box, seen: readonly Box[] = []): string => {
    const q = b.kind === 'decision' || seen.includes(b) || b.messages.some((m) => heads?.get(m.id)?.n) ? undefined : [...b.messages].reverse().map((m) => at.get(m.id)).find((x) => !!x && x !== b);
    return q && q.kind !== 'decision' ? cardOf(q, [...seen, b]) : runOfBox(heads, b);
  };
  const now = (b: Box): Box[] => {
    const own = placed.get(b)!, there = b.messages.filter((m) => drawn.has(m.id)).map((m) => m.id);
    if (!b.messages.some((m) => at.has(m.id))) { const q = t && !b.messages.length && b.kind !== 'decision' ? cameOn(b, t, at) : undefined; return [q ? { ...own, card: cardOf(q) } : own]; }
    // Nothing is left of a box that held only his answer: a pick, which the options say whole (withoutPicks), or one drawn over the decision that waits now, a card of its own.
    if (b.kind !== 'decision' && there.length === b.messages.length && silent(b) && there.every((id) => picks.has(id) || at.get(id)?.kind === 'decision')) return [];
    const card = b.kind === 'decision' ? undefined : cardOf(b);
    return [{ ...own, ...(there.length ? { inDecision: there } : {}), ...(card && card !== runOfBox(heads, b) ? { card } : {}) }];
  };
  return { ...boxes, ...(boxes.decision ? { decision: now(boxes.decision)[0]! } : {}), open: boxes.open.flatMap(now), earlier: boxes.earlier.flatMap(now) };
}

/**
 * THE test of whether his answer `m` to a question in Request `id` is drawn there, under that question. One that is of another Request (it may be the first
 * message of one) is drawn in that one, and its question says only that he replied. Who leaves `m` out of its own place because its question has it asks this first. Pure.
 */
export const isAtQuestion = (heads: ReadonlyMap<string, RequestHead> | null, m: { id: string }, id: string): boolean => { const h = heads?.get(m.id); return !h?.n || h.id === id; };

/** Every message of his the card draws with `b`, wherever it was filed: those that stand in it, and his answer to each decision in it. Pure. */
export const saidWith = (b: Pick<Box, 'messages' | 'inDecision' | 'answered' | 'more'>): readonly OrgThreadMessage[] =>
  [...new Set([...standingIn(b), ...[b, ...(b.more ?? [])].flatMap((x) => x.answered?.slice(0, 1) ?? [])])];

/** His messages of `b` that stand in it: those drawn with the decision they answered stand there. Pure. */
export const standingIn = (b: Pick<Box, 'messages' | 'inDecision'>): readonly OrgThreadMessage[] => (b.inDecision ? b.messages.filter((m) => !b.inDecision!.includes(m.id)) : b.messages);

/** Whether what is being written now is the reply to his answer `said` (each of his messages to that question): he wrote nothing after it, of all he `wrote` in the Request ("ok" to what he read is no writing again). Pure. */
export const isLastSaid = (said: readonly OrgThreadMessage[], wrote: readonly OrgThreadMessage[]): boolean => said.some((m) => !wrote.some((x) => x.at > m.at && !isWord(x)));
