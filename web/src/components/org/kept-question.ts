/**
 * A question kept open while the agent is at work again: he wrote about something else while it waited, so the thread
 * left "needs" and its own choices went (threads-model.ts), but the message that asked it still stands
 * (thread-requests.ts askStands, `keptOpen`) and the head says "Needs you". Every place that draws what a thread asks
 * him went by the thread's state, so the card showed the question's words with a Reply alone and nothing to pick
 * (2026-12-26). Here is the thread as it asks that question, with its choices from the message, so it is drawn, and
 * answered, as any decision that waits. Pure.
 */
import type { ActionItem } from '@open-walnut/user-status';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { questionNameOf } from '../../../../src/core/org/ask-earlier';
import { askedUnder, keptQuestion, standingQuestions } from '../../../../src/core/org/kept-served';
import { HELD_BY_THREAD, type HoldingThread } from '../../../../src/core/org/thread-holds';
import { leftBeside } from '../../../../src/core/org/undecided';
import { itemAsked } from '../../../../src/core/org/thread-picked';
import { choicesOf } from '../../../../src/core/org/thread-ask-choices';
import { decisionsSaid, inDecision } from '../../../../src/core/org/choice-reads';
import { answeredByHim, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { CardView } from '../../../../src/core/org/thread-view';
import { boxesOfCard, repeatsTitle, type CardBoxes } from './thread-card-boxes-model';
import { holdersOf } from './request-words-home';
import { ownQuestionOf } from './thread-decision-words';
import type { ThreadBox } from './thread-follow-up-send';
import { questionSaysTitle } from './thread-tldr';

/** Such a question: its words, when it was put, its id, by which his answer names it, and the place it stands in, by which it is named when it has none. */
export interface KeptQuestion {
  ask: string; words: string; at: string; box: ThreadBox; /** The stored message it is (questionNameOf). */ name: string;
  /** It was put in its words alone, with no question beside them: `ask` is those words, for what answers it. */
  unasked?: true;
  id?: string;
  /** The decision the thread itself names meanwhile, never this question's id: every other question it keeps open is read by it (askStands). */
  of?: string;
}
type Asked = Pick<OrgThread, 'state' | 'ask' | 'needsAt' | 'options' | 'askId' | 'letter' | 'choice'> & { kept: KeptQuestion };
/** `asked`: what it asked at his press, while his answer holds it (heldAsAsked). `gave`: the questions of it he answered on another card, still drawn where they asked him (withGave). `noBox`: each question of it is drawn in its Request, none in the decision's box (question-seats.ts). `over`: it asks him no more, and stands as it stood till he moves on (top-stays.ts): what it says then. `stands`: something came on it since, and it is drawn as it stood. */
export type AskedRow = OrgThread & { asked?: Asked; gave?: Gave; noBox?: true; over?: string; stands?: true };
type Asks = AskedRow & Partial<Asked>;

const READ = new WeakMap<OrgThread, Asks>();

/** `t` as it asks him: itself while it waits on him, or when it keeps no question open; the newest it keeps, else. The same object for the same `t`. */
export function asAsked(t: OrgThread): OrgThread {
  let was = READ.get(t);
  if (!was) READ.set(t, was = asks(t));
  return was;
}

/** Whether `t` asks him something now, a question it keeps open too: the one reading of it for the stay of his answer and for his fields (tests/web/asks-him-one-place.test.ts; 2026-12-26: read off the raw state, his answer to a kept question was nowhere on the card). */
export const asksHim = (t: OrgThread): boolean => asAsked(t).state === 'needs';

/** Each time the question of `of` was put, as `t` has them, the oldest first. Pure. */
export function askingsOf(t: OrgThread, of: OrgThread): ThreadReply[] {
  const id = asAsked(of).askId;
  return id ? holdersOf(t).flatMap((m) => m.replies ?? []).filter((r) => r.kind === 'ask' && r.askId === id && !!r.text.trim()).sort((x, y) => x.at.localeCompare(y.at)) : [];
}

/** His message `m` on `t` was written in the box the question `id` stands in: it names that box and the question there, no decision. Pure. */
const inBoxOf = (t: OrgThread, m: OrgThreadMessage, id: string): boolean => {
  const head = m.re === 'opener' ? t.opener : m.re ? t.messages.find((x) => x.id === m.re) : undefined;
  return !!(head as { replies?: ThreadReply[] } | undefined)?.replies?.some((r) => r.kind === 'ask' && r.askId === id && m.reReplies?.includes(r.name));
};

/**
 * The words of his that ended the decision of `was` were taken back (src/core/org/thread-take-back.ts: `delivery.withdrawn` on
 * the message whose `took` names what it ended), and `now`, the same thread, asks him again. One taken back by the time of `was`
 * says nothing of it. A question the card only holds, or keeps open, is taken by no message of the thread: its answer names it
 * (`onQuestion`), or the box it stands in. Pure.
 */
export function answerTakenBack(was: OrgThread, now: OrgThread): boolean {
  if (!asksHim(now) || now.closed) return false;
  // The answer to a letter or a Board choice is no message of the thread: its mark says since when it asks him again.
  if (now.letter?.again !== was.letter?.again || now.choice?.again !== was.choice?.again) return true;
  const id = asAsked(now).askId, last = (now.messages ?? []).filter((x) => x.took || (!!id && (x.onQuestion?.askId === id || inBoxOf(now, x, id)))).at(-1);
  return !!last?.delivery?.withdrawn && !(was.messages ?? []).some((x) => x.id === last.id);
}

/** The question `t` keeps open, when that is what it asks him now. */
export const keptQuestionOf = (t: OrgThread): KeptQuestion | undefined => (asAsked(t) as Asks).kept;

/** `t` as his answer holds it on the card: a question it keeps open stays the one it asks, whatever the server's copy of it says by then. Pure. */
export function heldAsAsked(t: OrgThread): OrgThread {
  const { state, ask, needsAt, options, askId, letter, choice, kept } = asAsked(t) as Asks;
  return kept ? { ...t, asked: { state, ask, needsAt, options, letter, choice, ...(askId ? { askId } : {}), kept } } as Asks : t;
}

/** `t` with the question `r`, kept under the message `under`, in its decision's box, whatever else it asks first: that one stands beside it. Pure. */
export function asksAt(t: OrgThread, r: ThreadReply, under: string): OrgThread {
  const { asked } = heldAsAsked(askedAs(t, r, under)) as AskedRow;
  return asked ? { ...t, asked } as AskedRow : t;
}
/** `t` as it asks the question `name` (questionNameOf) alone, whatever it asks beside it: itself where that is the one it asks first, null once that one waits no more. Pure. */
export function asksNamed(t: OrgThread, name: string): OrgThread | null {
  const its = t.closed || t.askedIn ? undefined : standingQuestions(ownOf(t)).find(({ r }) => questionNameOf(r) === name);
  if (!its) return null;
  const first = keptQuestionOf(t)?.name ?? (asksHim(t) ? askedUnder(t) : undefined);
  return (typeof first === 'object' ? questionNameOf(first.r) : first) === name ? t : { ...askedAs(t, its.r, its.under), heldAsk: undefined };
}
/** `t` with no question in its decision's box: each stands in its Request. Pure. */
export const inRequestsAlone = (t: OrgThread): OrgThread => ({ ...t, noBox: true }) as AskedRow;
/** The decision's box of `t` draws a question it keeps while `t` waits on him with its own, which stands beside it. Pure. */
export const asksOwnBeside = (t: OrgThread): boolean => t.state === 'needs' && !!keptQuestionOf(t);
export const isBoxless = (t: object): boolean => !!(t as Partial<AskedRow>).noBox;

/** Such a `t` is drawn as it stood before what came on it since. Pure. */
export const standsOn = (t: object): boolean => !!(t as Partial<AskedRow>).stands || overOf(t) !== null;
/** What the question of such a `t` says of itself, asked no more; none: it asks him still. Pure. */
export const overOf = (t: object): string | null => (t as Partial<AskedRow>).over ?? null;

export { questionNameOf };

/** The question the reply `r` puts, by its own name: its id, else the place and time it was put at. Pure. */
export const askNameOf = (r: Pick<ThreadReply, 'askId' | 'name' | 'at'>): string => r.askId ?? keyOf(r);
/**
 * The question the decision's box of `t` asks him now, by the same name; null where it asks none. Once that one is answered, another the
 * card keeps open stands in the very box, so a press on the box is told from it by this name alone (ack-stay.ts stayChose). Pure.
 */
export function boxAskOf(t: OrgThread): string | null {
  if (t.heldAsk) return t.heldAsk.id;
  const kept = keptQuestionOf(t);
  if (kept) return kept.id ?? keyOf({ name: kept.box.replies?.[0] ?? '', at: kept.at });
  return asksHim(t) ? t.askId ?? t.needsAt ?? '' : null;
}

/** A question with no stored message of its own while it waits is named by its card. */
export const CARD_NAME = 'card ';
/** The question the options of a card of `t` are, by the one name its stored message has before and after he answers it (questionNameOf); of a letter, a Board choice or a report not stored yet, the card's own. Pure. */
export function questionOfCard(t: OrgThread): string {
  const kept = (asAsked(t) as Asks).kept, its = kept || t.letter || t.choice ? undefined : askedUnder(t)?.r;
  return kept?.name ?? (its ? questionNameOf(its) : `${CARD_NAME}${t.id}`);
}
const keyOf = (r: Pick<ThreadReply, 'name' | 'at'>): string => `${r.name} ${r.at}`;
const repliesOn = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((h) => (h as { replies?: ThreadReply[] } | undefined)?.replies ?? []);
/** When the question `t` asks him now was asked. One the card only holds (its task's own, of a status report) has its time beside it, and the thread's own times never say it. Pure. */
export const askedAt = (t: OrgThread): string => { const now = asAsked(t); return now.heldAsk?.at ?? now.needsAt ?? ''; };
/** `t` waits on him with a question asked since the row `was`: another one, or the same once more. Not one that stood open there already, beside the one he answered. Pure. */
export function askCame(t: OrgThread, was: OrgThread): boolean {
  if (!asksHim(t) || t.closed) return false;
  const at = askedAt(t);
  return at > (asksHim(was) ? askedAt(was) : '') && !repliesOn(was).some((r) => r.kind === 'ask' && !r.acted && r.at === at);
}
/** Each question of a card he answered on another one while he looks at this: as it asked him, and as that answer ended it. */
export type Gave = Readonly<Record<string, { asked: ThreadReply; ended: ThreadReply }>>;
/** `gave` with one more. Kept open by its own mark: the thread's own question stood by the thread's state, which his answer ends. Pure. */
export const withQuestion = (gave: Gave | undefined, g: Gave[string]): Gave => ({ ...gave, [keyOf(g.asked)]: { ...g, asked: { ...g.asked, undecided: true, keptOpen: g.asked.keptOpen ?? g.asked.at } } });
const repliesAs = (t: OrgThread, as: (r: ThreadReply) => ThreadReply): OrgThread => {
  const of = <H,>(h: H): H => { const all = (h as { replies?: ThreadReply[] } | undefined)?.replies, now = all?.map(as); return now?.some((r, i) => r !== all![i]) ? { ...h, replies: now } : h; };
  return { ...t, messages: t.messages.map(of), ...(t.opener ? { opener: of(t.opener) } : {}) };
};
/** `t` with those questions as they asked him, so besideBox gives each its place still; drawn greyed there with his pick (gaveTo). Pure. */
export const withGave = (t: OrgThread, gave: Gave): OrgThread => ({ ...repliesAs(t, (r) => gave[keyOf(r)]?.asked ?? r), gave }) as AskedRow;
/**
 * `t` with each question that waited on him in `was` as it stood there, whatever ended it since. A card another's write took from him is drawn
 * with its question's box as it stood (ack-stay-draw.ts greyedLive), so the message that asked it says it once more if it is over there. Pure.
 */
export function asksAsIn(t: OrgThread, was: OrgThread): OrgThread {
  const open = new Map(repliesOn(was).flatMap((r) => (r.kind === 'ask' && !r.acted ? [[keyOf(r), r] as const] : [])));
  return open.size ? repliesAs(t, (r) => open.get(keyOf(r)) ?? r) : t;
}
/** The question `r` of such a `t` as his answer on another card ended it; none: he gave none. Pure. */
export const gaveTo = (t: object, r: Pick<ThreadReply, 'name' | 'at'>): ThreadReply | undefined => (t as Partial<AskedRow>).gave?.[keyOf(r)]?.ended;
/** The same for the one question `t` is read as asking (askedAs). Pure. */
export const gaveHere = (t: OrgThread): ThreadReply | undefined => { const k = keptQuestionOf(t), name = k?.box.replies?.[0]; return k && name ? gaveTo(t, { name, at: k.at }) : undefined; };
/**
 * The questions `was`, a card's row at his press, asked beside its decision's box that he answered since, as the thread `now` has
 * them. The card draws only a question that still asks him in its place (request-decided.ts withQuestionAtHome), and what is over
 * is said by `now`: so it went from under his hand at his press on the last one (2026-12-27). Held so it stands where it asked
 * him, greyed with his pick. None: undefined. Pure.
 */
export function gaveSince(was: OrgThread, now: OrgThread): Gave | undefined {
  const replies = repliesOn(now);
  return besideBox(was, true).reduce<Gave | undefined>((gave, { r }) => {
    const ended = replies.find((x) => keyOf(x) === keyOf(r));
    return ended && answeredByHim(ended) ? withQuestion(gave, { asked: r, ended }) : gave;
  }, undefined);
}
/** Such a `t` with those questions over, for what asks what is left of it for him. The same object with none. Pure. */
export const withGaveOver = (t: OrgThread): OrgThread => ((t as AskedRow).gave ? repliesAs(t, (r) => gaveTo(t, r) ?? r) : t);

function asks(t: Asks): Asks {
  if (t.asked) return { ...t, ...t.asked };
  // A task's own ask is asked by its item, and one asked in a task there; a letter's and a Board choice's own question keeps its item (askedAs).
  if (t.kept) return t;
  // One he answered, drawn on where it asked him (withGave), asks no more: taken for it, his pick was in neither seat.
  const newest = keptQuestion(withGaveOver(t));
  return newest ? askedAs(t, newest.r, newest.under) : t;
}

/** `t` with the decision it names itself, also of a `t` read as it asks a question it keeps (asAsked): every other question is read by that one. */
const ownOf = (t: OrgThread): OrgThread => { const kept = keptQuestionOf(t); return kept ? { ...t, askId: kept.of } : t; };

/** What else a close left him, beside the question of the task's report that `t` asks (ActionItem.also): no box of its own until that question is over. Pure. */
export const leftWith = (t: HoldingThread, actions: readonly ActionItem[] | undefined): readonly string[] =>
  actions?.find((i) => !i.snoozedUntil && (i.threadId === t.id || !!HELD_BY_THREAD[i.kind]?.(i, t)))?.also ?? [];

/**
 * Each question `t` keeps open beside the one its decision's box draws (`boxed`: the card draws that box), with the message it was
 * put under: THE rule for what asks him outside that box, whatever the thread stands in. The box draws the thread's own question
 * while it waits on him (needs, or its task's question on it), else the newest it keeps (2026-12-27: with two cards merged, the
 * thread was in needs and the older question was drawn nowhere, for only the second case was read). Pure.
 */
export function besideBox(t: OrgThread, boxed: boolean): ReturnType<typeof standingQuestions> {
  if (t.closed || t.askedIn) return [];
  const own = ownOf(t), all = standingQuestions(own), box = keptQuestionOf(t)?.box;
  if (!boxed || isBoxless(t)) return all;
  return all.filter(({ r, under }) => (box ? !(box.re === under && box.replies?.includes(r.name)) : !!gaveTo(t, r) || (leftBeside(r, own) && !itemAsked(own as never, r))));
}

/** Whether the reply `r` of `t` is one of those: a question that stands beside its decision's box, so nothing done to that box is done to it. Pure. */
export function drawnBeside(t: OrgThread): (r: ThreadReply) => boolean {
  const all = besideBox(t, true).map((x) => x.r);
  return (r) => all.some((x) => x.name === r.name && x.at === r.at && x.askId === r.askId);
}

/** Every question `t` asks him that a card draws with a field of its own: the one it waits on (`asks`: this place draws it), and each it keeps open beside that. Pure. */
export function askedNow(t: OrgThread, asks: boolean): OrgThread[] {
  const own = ownOf(t), waits = t.state === 'needs' && !keptQuestionOf(t);
  return [...(asks && !isBoxless(t) ? [asAsked(t)] : []), ...besideBox(t, asks || waits).map((x) => askedAs(own, x.r, x.under))];
}

/**
 * The question the decision box of `t` draws over its words; none: they are all there is, and stand as words from the first to the last. Kept
 * open under a reply they became a question's line, and at 390 px his choices went 21 px down as the reply came (2026-12-29). Pure.
 */
export const boxQuestionOf = (t: OrgThread): string | undefined => (keptQuestionOf(t)?.unasked ? undefined : ownQuestionOf(asAsked(t)));

/** The questions a card of `t` draws whole, each in its box, for the line under its title (thread-tldr.ts inQuestion): never one its title says, which the box leaves out; a question it keeps open, with the words it was put with. The box's words with no question (boxQuestionOf) are none: the line may say their first sentence. `asks`: as askedNow reads it; `held`: the task's own ask its decision box draws. Pure. */
export const questionsDrawn = (t: OrgThread, asks: boolean, held?: string): string[] =>
  [held, ...askedNow(t, asks).flatMap((x) => (x === asAsked(t) && (x as Asks).kept?.unasked ? [] : [ownQuestionOf(x), (x as Asks).kept?.words]))].filter((q): q is string => !!q?.trim() && !questionSaysTitle(q, t.title));

/** `t` as it asks the one question `r`, kept under the message `under`: with that one's choices, and answered by its name, whatever else the thread asks. Pure. */
export function askedAs(t: OrgThread, r: ThreadReply, under: string): OrgThread {
  const words = r.text.trim(), ask = (r.ask ?? '').trim() || words;
  if (!ask) return t;
  // A letter's or a Board choice's own question is answered on the item; any other question of the thread is none of the item's.
  const item = itemAsked(t as never, r);
  const of = (t as Asks).kept ? (t as Asks).kept!.of : t.askId;
  return {
    // A card held as it asked at his press (heldAsAsked) asks its own question; this one is another, in the place it stands in.
    ...t, asked: undefined, letter: item === 'letter' ? t.letter : undefined, choice: item === 'choice' ? t.choice : undefined, state: 'needs', ask, needsAt: r.at, options: choicesOf(r).map((c, i) => ({ ...c, id: c.id ?? String(i + 1) })), ...(r.askId ? { askId: r.askId } : {}), leavesHere: r.leavesHere,
    kept: { ask, words, ...(r.ask?.trim() ? {} : { unasked: true as const }), at: r.at, name: questionNameOf(r), box: { re: under, replies: [r.name] }, ...(r.askId ? { id: r.askId } : {}), ...(of ? { of } : {}) },
  } as Asks;
}

const askingIn = (askId: string | undefined, ask: string | undefined) => ({ ...(askId ? { askId } : {}), ...(ask ? { ask } : {}) });

/** The card's boxes (thread-card-boxes.ts boxesOfCard), a question it keeps open as its decision box: the card's own summary is what the agent said since, never that question's words. The decision's box has the name of its question (`askOf`), so where it stands is never read off what the thread asks by then. */
export function boxesAsking(t: OrgThread, card: CardView<OrgThreadMessage>, shared: ReadonlySet<string>, decision: boolean | 'after', now: number): CardBoxes<OrgThreadMessage> {
  const kept = decision ? keptQuestionOf(t) : undefined;
  if (!kept) {
    const made = boxesOfCard(t, card, shared, decision, now), its = made.decision && askedUnder(t);
    return made.decision ? { ...made, decision: { ...made.decision, asking: askingIn(t.askId, t.ask), ...(its ? { askOf: questionNameOf(its.r) } : {}) } } : made;
  }
  const says = kept.words && (kept.unasked || !repeatsTitle(kept.words, { title: '', question: kept.ask }));
  const boxes = boxesOfCard(t, card, shared, false, now), own = decisionsSaid(t).find(({ reply: r }) => r.kind === 'ask' && r.at === kept.at && kept.box.replies?.includes(r.name));
  const its = standingQuestions(t).find(({ r, under }) => under === kept.box.re && r.at === kept.at && kept.box.replies?.includes(r.name));
  // The card's own summary is that question's words still where the agent wrote none since: said in its box alone.
  // Under a message of his too: that box keeps his message, and what was said there since.
  const rest = (bs: typeof boxes.open): typeof boxes.open => (own ? bs.flatMap((b) => (b.live || !inDecision(b.text, b.at, b.messages, own) ? [b] : b.messages.length ? [{ key: b.key, ackId: b.ackId, kind: 'waiting' as const, messages: b.messages, asked: b.messages[0]!.at, at: b.messages[0]!.at, ack: null, waits: false as const }] : [])) : bs);
  return { ...boxes, open: rest(boxes.open), earlier: rest(boxes.earlier), decision: { key: 'decision', ackId: 'description', kind: 'decision', messages: [], at: kept.at, ack: null, asking: askingIn(its?.r.askId, kept.ask), ...(its ? { askOf: questionNameOf(its.r) } : {}), ...(says ? { text: kept.words } : {}) } };
}
