/**
 * The question of a settled decision, back on the card that asked it (experiment
 * threads_request_response). While it waits for an answer the decision's own box says what is to be decided; once an
 * option is picked, that box goes and the node's words stay under the answer without the question, so the
 * choice alone would not say what it chose. The thread keeps the question with those words
 * (ThreadReply.ask): the box names it (`decided`), drawn over them, unless they say it themselves. Its choices stay under
 * them, greyed, the picked one marked (`chose`), so a reloaded card still shows the options and the pick,
 * each with its detail and the recommended one marked, as while it waited (choicesOf).
 *
 * It is a field of its own, never part of the words: a box's status, Snooze and "is this new" find its
 * reply by its words. A decision that still stands (thread-requests.ts askStands: asked here, in another
 * task, or kept open) is asked where it is answered, and not here. One the node took back is stored as one he
 * answered in words, and reads so. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { optionNamedBy } from '../../../../src/core/ask-options';
import { wordingsOn } from '../../../../src/core/org/ask-earlier';
import { sameEnd } from '../../../../src/core/org/one-reply';
import { choicesOf, type AskChoice } from '../../../../src/core/org/thread-ask-choices';
import { changedPicks, repickAt, type Chose, type RepickThread } from '../../../../src/core/org/thread-repick';
import { isDecisionAck } from '../../../../src/core/org/decision-ack';
import { answeredAsk } from '../../../../src/core/org/same-question';
import type { OnQuestion } from '../../../../src/core/org/thread-message-types';
import { answeredByHim, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { MessageStatus5 } from '../../../../src/core/org/thread-status5';
import { replyStatusOf } from './conversation-status';
import { answersIn } from './decision-answer';
import { NO_LONGER_ASKED, asksNow, endedOf, sameQuestion, type Ended, type EndedHow } from './decision-ended';
import { openerBoxOf, questionSaid } from './request-more-answers';
import { besideBox, gaveTo, questionNameOf } from './kept-question';
import { pickStands } from './pick-change';
import { ownPart } from './request-runs';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';
import { waitsOn } from './waits-on';

interface Asked { /** The stored message it is (questionNameOf). */ of: string; ask: string; text: string; first?: true; words: string; at: string; under?: string; chose?: Chose; answered?: readonly OrgThreadMessage[]; /** The agent took it back, and why. */ over?: string }
type Keeps = { id?: string; replies?: ThreadReply[] };
type Said = { at: string; text?: string; answers?: { ask_id: string }; took?: { askId?: string }; onQuestion?: OnQuestion; quoted?: true; beside?: true };

/** What an option is known by: its id, else its label. */
const keyOf = (c: AskChoice): string => c.id ?? c.label;

/**
 * The choices of a decision he made, and the one he picked: as its question keeps it (`acted.pick`, by its id first). A
 * decision with labels of its own that an older release settled keeps none: his message that names it, else the one he pressed
 * as it was settled. A letter or a Board choice has that pick alone; one settled before it was kept has no act on its question
 * at all, only his own reply that ended it `beside` it, by him, and none is marked. A question put otherwise is one with
 * the one it took the place of: the pick can stand on either. `how`: how it ended, as the server says (decision-ended.ts):
 * his answer in words of his own to a task's own question is known by that alone, words of his chat the agent quoted (`quoted`) name a choice only as the question keeps it, and one that is history has no choices. `under`: the box that keeps
 * the question, where another option goes while the agent has written nothing since (`change`, core/org/thread-repick.ts). Pure.
 */
function choseOn(r: ThreadReply, beside: readonly ThreadReply[], t: OrgThread, under: string, how: EndedHow | undefined): Asked['chose'] {
  const messages = t.messages as readonly Said[];
  const same = sameQuestion(r, beside), chosen = (x: ThreadReply): boolean => x.acted?.how === 'choice' || x.acted?.how === 'reply';
  const options = same.map(choicesOf).find((c) => c.length) ?? [], act = (same.find((x) => x.acted?.pick) ?? same.find(chosen) ?? r).acted, item = !same.some((x) => x.options?.length);
  const ended = how === 'replied' || same.some(chosen) || (!act && item && beside.some((x) => x !== r && x.by === 'human' && x.at >= r.at));
  if (!options.length || how === 'history' || !ended) return undefined;
  const kept = act?.pick;
  const byWords = (): AskChoice | undefined => {
    const named = (m: Said): string | undefined => (m.beside ? undefined : optionNamedBy(m.text ?? '', options.map((c) => ({ value: keyOf(c), label: c.label }))));
    // On the very wording he had before him, where the thread says which; one id can have been answered twice.
    const his: readonly Said[] = (answersIn(t).get(r) as readonly Said[] | undefined) ?? (r.askId ? messages.filter((m) => answeredAsk(m) === r.askId) : []);
    const near = act?.how === 'choice' ? messages.filter((m) => m.at >= r.at && Math.abs(Date.parse(m.at) - Date.parse(act.at)) < 60_000) : [];
    const key = [...his, ...near].map(named).find(Boolean);
    return options.find((c) => keyOf(c) === key);
  };
  const pick = kept ? options.find((c) => !!c.id && c.id === kept.id) ?? options.find((c) => c.label === kept.label) ?? (kept.each ? { label: kept.label } : undefined) : item || messages.some((m) => m.quoted && m.at === act?.at) ? undefined : byWords();
  const change = pick && !pickStands(t, r.askId) && same.map((x) => repickAt(t as RepickThread, x, under)).find(Boolean);
  return { options, ...(pick ? { pick: pick.label } : {}), ...(change ? { change, ...(r.askId ? { askId: r.askId } : {}) } : {}) };
}

/** His messages that answered the question `r`, or the same one put otherwise beside it (decision-answer.ts). */
const answeredWith = (t: OrgThread, r: ThreadReply, beside: readonly ThreadReply[]): readonly OrgThreadMessage[] | undefined => {
  const of = answersIn(t);
  return of.size ? sameQuestion(r, beside).map((x) => of.get(x)).find(Boolean) : undefined;
};

/** How long before a reply's row its question may stand on the thread. */
const ASKS_BEFORE_MS = 2 * 60_000;

/** What he decided on one question: its words, its choices with his pick marked, how it ended, and his own words when he answered in them. */
export interface Decided { ask: string; ended: Ended; chose?: Chose; said?: OrgThreadMessage }

/**
 * What he decided on the question `ask`, for the one message that put it (a card in the chat, whose reply was the thread's
 * newest until `until`, ms): what the Threads page draws under those words. The last one put so before `until`. A card whose
 * reply asked nothing (no `ask`) has the question put on its thread while it was the newest, from `from` on, unless another
 * card asked it itself (`asked`: else the card after the one that asked would draw the choice a second time). Undefined
 * while it waits on him, when he answered nothing (it was withdrawn or replaced), and with none kept. Pure.
 */
export const decidedOn = (t: OrgThread, ask: string | undefined, span: AskedSpan): Decided | undefined => putOn(t, ask, span)?.decided;
/** The name (questionNameOf) of the question `ask` that the message of a card put, found as decidedOn finds it, whether it waits or is over; none: the thread keeps none so. Pure. */
export const askPutBy = (t: OrgThread, ask: string, until?: number): string | undefined => putOn(t, ask, { from: 0, until })?.name;

/** When the message that asked was its thread's newest, and the questions the cards beside it asked themselves. */
interface AskedSpan { from: number; until?: number | undefined; asked?: readonly string[] }
/** The stored question that message put, by its name, and what he decided on it. */
function putOn(t: OrgThread, ask: string | undefined, { from, until = Number.POSITIVE_INFINITY, asked = [] }: AskedSpan): { name: string; decided?: Decided } | undefined {
  const words = flat(ask ?? '');
  // The question of the next card can be on the thread a little before that card's reply (a thread_update asks first).
  const to = words ? until : until - ASKS_BEFORE_MS;
  const others = new Set(asked.map(flat));
  const put = [t.opener as Keeps | undefined, ...(t.messages as Keeps[])].flatMap((m) => (m?.replies ?? [])
    .filter((r) => { const at = Date.parse(r.at); return r.kind === 'ask' && !!r.ask?.trim() && at < to && (words ? flat(r.ask) === words : at >= from && !others.has(flat(r.ask))); })
    .map((r) => ({ r, m: m!, beside: m!.replies! })));
  const last = put.reduce<(typeof put)[number] | undefined>((a, b) => (!a || b.r.at >= a.r.at ? b : a), undefined);
  if (!last) return undefined;
  const { r, m, beside } = last, name = questionNameOf(r);
  if (asksNow(r, beside, t)) return { name };
  const end = endedOf(t, r.id ?? (r.from === 'opener' ? m.id : undefined), r);
  const chose = choseOn(r, beside, t, m === t.opener ? 'opener' : m.id!, end?.how);
  // A server from before says no end: what the question keeps of his act does.
  if (end ? end.how !== 'replied' : !chose) return { name };
  const pick = chose?.pick ?? end?.pick;
  const said = answeredWith(t, r, beside)?.[0];
  return { name, decided: { ask: flat(r.ask ?? ''), ended: { how: 'replied', ...(pick ? { pick } : {}) }, ...(chose ? { chose } : {}), ...(said && flat(said.text) !== flat(pick ?? '') ? { said } : {}) } };
}

/** What the question `r` was put as since: its choices stand under the words it is asked in last. */
const otherwise = (r: ThreadReply, beside: readonly ThreadReply[]): ThreadReply | undefined => beside.find((x) => x.kind === 'ask' && !!x.replaces && x.replaces === r.name);

/**
 * `boxes` with a box for the thread's first question where it is answered and nothing of it is drawn: a Board choice whose
 * words are the thread's title has no words of its own, so a typed answer removes its box, and the choices
 * with it. The added box says what its decision's box said: the choices, under the title. Itself when each is drawn.
 */
function withFirstQuestion<B extends CardBoxes<OrgThreadMessage>>(boxes: B, first: Asked | undefined): B {
  const all = [...boxes.open, ...boxes.earlier];
  if (!first?.chose || all.some((b) => b.kind === 'opener' || b.chose || b.more?.some((r) => r.chose))) return boxes;
  // The words it is told with came later than the item itself: they are its box, with its choices, never a second one.
  const told = (b: B['open'][number]): boolean => !b.messages.length && !!first.words && flat(ownPart(b.text ?? '')) === first.words;
  if (all.some(told)) { const with1 = (b: B['open'][number]) => (told(b) ? { ...b, askOf: first.of, chose: first.chose, ...(first.answered ? { answered: first.answered } : {}) } : b); return { ...boxes, open: boxes.open.map(with1), earlier: boxes.earlier.map(with1) }; }
  const box: B['open'][number] = { key: 'opener', ackId: 'opener', kind: 'opener', messages: [], text: first.text, at: first.at, ack: null, askOf: first.of, chose: first.chose, ...(first.answered ? { answered: first.answered } : {}) };
  const i = boxes.open.findIndex((b) => (b.asked ?? b.at) > first.at), n = i < 0 ? boxes.open.length : i;
  return { ...boxes, open: [...boxes.open.slice(0, n), box, ...boxes.open.slice(n)] };
}

/** The status of a question taken back says that it is; the reason under it, then, only why. */
const REASON = 'Reason';

/** Each question of `t` that asks him no more, as the message that keeps it says it. Its choices stand under the words it was put in last, and under an older wording he answered too: with what he did by then. Pure. */
function askedOn(t: OrgThread): Asked[] {
  const { his } = wordingsOn(t);
  const ends = (r: ThreadReply, kept: readonly ThreadReply[], under: string, id: string | undefined): Pick<Asked, 'chose' | 'answered'> => {
    const own = his.has(questionNameOf(r));
    if (r.kind !== 'ask' || (!own && otherwise(r, kept))) return {};
    // What he did on another wording is said there.
    const beside = own ? kept.filter((x) => x === r || (x.at <= r.at && !his.has(questionNameOf(x)))) : kept;
    const how = endedOf(t, id, r)?.how, chose = choseOn(r, beside, t, under, how);
    return { ...(chose ? { chose } : {}), ...answers(r, beside, how) };
  };
  const answers = (r: ThreadReply, beside: readonly ThreadReply[], how: EndedHow | undefined): Pick<Asked, 'answered'> => {
    const answered = how === 'history' ? undefined : answeredWith(t, r, beside);
    return answered ? { answered } : {};
  };
  return [t.opener as Keeps | undefined, ...(t.messages as Keeps[])].flatMap((m) => (m?.replies ?? []).flatMap((r): Asked[] => (
    (r.kind === 'ask' || r.voidWhy) && (r.ask?.trim() || r.voidWhy || choicesOf(r).length) && !asksNow(r, m?.replies ?? [], t) ? [{ of: questionNameOf(r), ask: (r.ask ?? '').replace(/\s+/g, ' ').trim(), text: r.text, ...(m === t.opener ? { first: true as const } : {}), words: flat(ownPart(r.text)), at: r.at, ...(m?.id ? { under: m.id } : {}), ...(r.voidWhy ? { over: `${r.kind === 'ask' ? REASON : NO_LONGER_ASKED}: ${r.voidWhy}` } : {}), ...ends(r, m?.replies ?? [], m === t.opener ? 'opener' : m!.id!, r.id ?? (r.from === 'opener' ? m?.id : undefined)) }] : [])));
}

type Naming = { text?: string; at: string; askOf?: string; decided?: string; chose?: Asked['chose']; answered?: Asked['answered']; over?: string };
/** The words `text` say their question `ask` themselves, so it is not put over them. Pure. */
const saysAsk = (text: string, ask: string): boolean => flat(text).includes(ask);
/** `x` with the question `hit` it was put with, by its name (`askOf`: thread-decided.ts knows it by that), its words too unless `said`: `x` says them itself. Pure. */
const named = <X extends Naming>(x: X, hit: Asked, said: boolean): X => {
  const names = !!hit.ask && !said;
  return { ...x, askOf: hit.of, ...(names ? { decided: hit.ask } : {}), ...(hit.chose ? { chose: hit.chose } : {}), ...(hit.answered ? { answered: hit.answered } : {}), ...(hit.over ? { over: hit.over } : {}) };
};

/** Puts its question on the box made for one stored message `r` after the others got theirs, where `r` asked one that is over: known by `r` itself, never by its words (request-unnamed.ts). `says`: the box says that question already. One that still asks him is drawn where he answers it. Pure. */
export type NamesQuestion = (b: CardBox<OrgThreadMessage>, r: ThreadReply, says: (ask: string) => boolean) => CardBox<OrgThreadMessage>;
export function questionNamer(t: OrgThread): NamesQuestion {
  let asked: ReadonlyMap<string, Asked> | undefined;
  return (b, r, says) => {
    const hit = (asked ??= new Map(askedOn(t).map((a) => [a.of, a]))).get(questionNameOf(r));
    return hit ? named(b, hit, says(hit.ask)) : b;
  };
}

/** `boxes` with the question of each decision he made, or that the agent took back, on the words that asked it. Itself when none did. */
export function withDecidedQuestions<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t: OrgThread): B {
  const asked = askedOn(t);
  type Box = B['open'][number];
  // A pick he changed is no message beside the one that took its place: the options say which stands. Nor are the fixed words of an Acknowledge, which its question says (decision-ack.ts).
  const over = new Set([...changedPicks(t as RepickThread), ...t.messages.flatMap((m) => (isDecisionAck(m.text) ? [m.id] : []))]);
  const stands = (b: Box): Box[] => {
    const messages = b.messages.filter((m) => !over.has(m.id));
    return messages.length === b.messages.length ? [b] : messages.length || b.text || b.more?.length || b.live || b.kind === 'decision' ? [{ ...b, messages, asked: messages[0]?.at ?? b.asked }] : [];
  };
  if (over.size) boxes = { ...boxes, open: boxes.open.flatMap(stands), earlier: boxes.earlier.flatMap(stands) };
  if (!asked.length) return boxes;
  // By its name, the box's own words and each beside them (questionSaid): of two with one explanation each says its own.
  const byName = new Map(asked.map((a) => [a.of, a]));
  const hitOf = (x: Naming, b: Box): Asked | undefined => { const r = questionSaid(x, b, t); return r && byName.get(questionNameOf(r)); };
  const of = <X extends Naming>(x: X, b: Box): X => {
    const hit = hitOf(x, b);
    return hit ? named(x, hit, saysAsk(x.text!, hit.ask)) : x;
  };
  const one = (b: Box): Box => {
    // The decision's own words are the question he is asked now; one he answered on the way to it stands over it.
    const own = b.kind === 'decision' ? b : of(b, b);
    const more = b.more?.map((r) => of(r, b));
    return more?.some((r, i) => r !== b.more![i]) ? { ...own, more } : own;
  };
  const [open, earlier] = [boxes.open.map(one), boxes.earlier.map(one)];
  const decision = boxes.decision && one(boxes.decision as Box);
  const said = decision === boxes.decision && open.every((b, i) => b === boxes.open[i]) && earlier.every((b, i) => b === boxes.earlier[i]) ? boxes : { ...boxes, open, earlier, ...(decision ? { decision } : {}) };
  return withFirstQuestion(said, asked.filter((a) => a.first && a.chose).pop());
}

/**
 * The boxes without a click on an option: the question it answered keeps every option and marks the pick ("Replied (Chose
 * Option A)"), so a "Message Option A" line beside it would say it a second time. One the node said something
 * under stays, and so do typed words and a picture sent with it. Pure.
 */
export function withoutPicks(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread): CardBoxes<OrgThreadMessage> {
  const picks = new Set(t.messages.flatMap((m) => ((m as { replies?: ThreadReply[] }).replies ?? []).flatMap((r) => (r.kind === 'ask' && r.acted?.pick ? [flat(r.acted.pick.label)] : []))));
  const isPick = (b: CardBoxes<OrgThreadMessage>['open'][number]): boolean => b.kind !== 'decision' && !b.text?.trim() && !b.more?.length && !b.live && !b.ack && b.messages.length > 0 && b.messages.every((m) => !!(m as OrgThreadMessage).chose && !m.images?.length && picks.has(flat(m.text)));
  return picks.size ? { ...boxes, open: boxes.open.filter((b) => !isPick(b)), earlier: boxes.earlier.filter((b) => !isPick(b)) } : boxes;
}

/**
 * An answered question is drawn where the thread keeps it, from the answer on. Till the agent's reply it is the card's summary
 * too, a box of its own: drawn there, the question and its answer would move into the card of the first post, possibly folded
 * to a line, once the reply takes the summary's place. `boxes` itself with none, or where no box of the card is of the message that keeps it. Pure.
 */
export function withAnsweredAtHome<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t: OrgThread): B {
  const all = [...boxes.open, ...boxes.earlier], of = answersIn(t), waits = waitsOn(t);
  const kept = [{ ...(t.opener as Keeps | undefined), id: 'opener' }, ...(t.messages as Keeps[])].flatMap((m) => {
    const home = all.find((b) => (m.id === 'opener' ? b.key === m.id : b.messages.some((x) => x.id === m.id)));
    const asks = home ? (m.replies ?? []).filter((r) => r.kind === 'ask' && (answeredByHim(r) || of.has(r))) : [];
    // Not beside an older answer of his there that waits: that one is a line, and this one stands whole.
    return asks.filter((r) => !asks.some((x) => x !== r && of.get(x)?.some(waits))).map((r) => flat(ownPart(r.text)));
  });
  const summary = (b: B['open'][number]): boolean => b.kind === 'update' && !b.messages.length && !b.live && !!b.text?.trim() && kept.includes(flat(ownPart(b.text)));
  return kept.length && all.some(summary) ? { ...boxes, open: boxes.open.filter((b) => !summary(b)), earlier: boxes.earlier.filter((b) => !summary(b)) } : boxes;
}

const ASKS: ReadonlySet<string> = new Set<MessageStatus5>(['decide', 'wait']);
/**
 * An open question that the card draws no decision box for stands in the Request it was asked in, as a message of it:
 * its words under the question, marked as needing an answer. The box goes by where the thread stands (thread-card-decision.tsx
 * decisionKindOf), the question by what is stored: a message sent while it is open can put the agent to work while the
 * question is kept open (thread-requests.ts askStands), and the head would then say "Needs you" with nothing on the card
 * that does. One asked in another task (`askedIn`) is answered there, and the card says where. `boxes` itself with none. Pure.
 */
export function withQuestionAtHome<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t: OrgThread): B {
  // One is the decision's box; any other kept beside it is a message of its Request, one he answered on another card while he looks too (answered-there-stay.ts).
  const open = besideBox(t, !!boxes.decision).filter(({ r }) => !!gaveTo(t, r) || ASKS.has(replyStatusOf(t as Parameters<typeof replyStatusOf>[0], r, true)));
  type Box = B['open'][number];
  let out: B = boxes;
  for (const { r, under } of open) {
    const ask = r.ask?.replace(/\s+/g, ' ').trim() ?? '', words = ownPart(r.text).trim() || ask;
    if (!words) continue;
    const names = !!ask && !saysAsk(words, ask) ? { decided: ask } : {}, of = questionNameOf(r), asks = { ...names, asks: true as const, askOf: of };
    const all = [...out.earlier, ...out.open];
    // The first post can be the decision's own box: a question beside that one is a message of its own, never a part of it.
    const post = under === 'opener' ? openerBoxOf(out) : undefined;
    const home = all.find((b) => b.messages.some((m) => m.id === under)) ?? (post === out.decision ? undefined : post)
      // His message is in the decision's box: the questions beside that one stand together.
      ?? all.find((b) => b.key === under && b.asks);
    if (!home) { out = { ...out, open: [{ key: under, ackId: under, kind: 'opener', messages: [], text: words, at: r.at, ack: null, ...asks } as Box, ...out.open] }; continue; }
    // By its name: another question's words may be the very same.
    const says = (x: Naming): boolean => questionSaid(x, home, t) === r;
    const now: Box = says(home) ? { ...home, ...asks }
      : { ...home, more: [...(home.more ?? []).filter((x) => !says(x)), { at: r.at, text: words, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}), ...asks }].sort((x, y) => x.at.localeCompare(y.at)) };
    const put = (b: Box): Box => (b === home ? now : b);
    out = { ...out, open: out.open.map(put), earlier: out.earlier.map(put) };
  }
  return out;
}
