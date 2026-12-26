/**
 * A question kept open while the agent is at work again: he wrote about something else while it waited, so the thread
 * left "needs" and its own choices went (threads-model.ts), but the message that asked it still stands
 * (thread-requests.ts askStands, `keptOpen`) and the head says "Needs you". Every place that draws what a thread asks
 * him went by the thread's state, so the card showed the question's words with a Reply alone and nothing to pick
 * (2026-12-26). Here is the thread as it asks that question, with its choices from the message, so it is drawn, and
 * answered, as any decision that waits. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { choicesOf } from '../../../../src/core/org/thread-ask-choices';
import { decisionsSaid, inDecision } from '../../../../src/core/org/choice-reads';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import type { CardView } from '../../../../src/core/org/thread-view';
import { asksNow } from './decision-ended';
import { boxesOfCard, repeatsTitle, type CardBoxes } from './thread-card-boxes-model';
import type { ThreadBox } from './thread-follow-up-send';

/** Such a question: its words, when it was put, and the box his answer to it names (the server knows it by nothing else while the thread waits on nothing). */
export interface KeptQuestion {
  ask: string; words: string; at: string; box: ThreadBox;
  /** The decision the thread itself names meanwhile, never this question's id: every other question it keeps open is read by it (askStands). */
  of?: string;
}
type Asked = Pick<OrgThread, 'state' | 'ask' | 'needsAt' | 'options' | 'askId'> & { kept: KeptQuestion };
/** `asked`: what it asked at his press, while his answer holds it (heldAsAsked). */
export type AskedRow = OrgThread & { asked?: Asked };
type Asks = AskedRow & Partial<Asked>;
type Holder = { id?: string; replies?: ThreadReply[] };

const READ = new WeakMap<OrgThread, Asks>();

/** `t` as it asks him: itself while it waits on him, or when it keeps no question open; the newest it keeps, else. The same object for the same `t`. */
export function asAsked(t: OrgThread): OrgThread {
  let was = READ.get(t);
  if (!was) READ.set(t, was = asks(t));
  return was;
}

/** Whether `t` asks him something now, a question it keeps open too: the one reading of it for the stay of his answer and for his fields (tests/web/asks-him-one-place.test.ts; 2026-12-26: read off the raw state, his answer to a kept question was nowhere on the card). */
export const asksHim = (t: OrgThread): boolean => asAsked(t).state === 'needs';

/** The question `t` keeps open, when that is what it asks him now. */
export const keptQuestionOf = (t: OrgThread): KeptQuestion | undefined => (asAsked(t) as Asks).kept;

/** `t` as his answer holds it on the card: a question it keeps open stays the one it asks, whatever the server's copy of it says by then. Pure. */
export function heldAsAsked(t: OrgThread): OrgThread {
  const { state, ask, needsAt, options, askId, kept } = asAsked(t) as Asks;
  return kept ? { ...t, asked: { state, ask, needsAt, options, ...(askId ? { askId } : {}), kept } } as Asks : t;
}

function asks(t: Asks): Asks {
  if (t.asked) return { ...t, ...t.asked };
  // A task's own ask, a letter and a Board choice are asked by their items, and one asked in a task there.
  if (t.kept || t.closed || t.state === 'needs' || t.askedIn || t.heldAsk || t.letter || t.choice) return t;
  const newest = standing(t).sort((a, b) => b.r.at.localeCompare(a.r.at))[0];
  return newest ? askedAs(t, newest.r, newest.under) : t;
}

/** The questions stored on `t` that still stand, each with the message it was put under. Pure. */
const standing = (t: OrgThread): Array<{ r: ThreadReply; under: string }> => [...(t.opener ? [{ ...(t.opener as Holder), id: 'opener' }] : []), ...(t.messages as Holder[])]
  .flatMap((m) => (m.replies ?? []).filter((r) => r.kind === 'ask' && !!m.id && asksNow(r, m.replies!, t)).map((r) => ({ r, under: m.id! })));

/** Every question `t` asks him that a card draws with a field of its own: the one it waits on (`asks`: this place draws it), and each it keeps open, also of a `t` read as it asks the newest of those (asAsked). Pure. */
export function askedNow(t: OrgThread, asks: boolean): OrgThread[] {
  const kept = keptQuestionOf(t), own = kept ? { ...t, askId: kept.of } : t;
  return [...(asks ? [asAsked(t)] : []), ...(t.closed || t.askedIn || (t.state === 'needs' && !kept) ? [] : standing(own).map((x) => askedAs(own, x.r, x.under)))];
}

/** `t` as it asks the one question `r`, kept under the message `under`: with that one's choices, and answered by its name, whatever else the thread asks. Pure. */
export function askedAs(t: OrgThread, r: ThreadReply, under: string): OrgThread {
  const words = r.text.trim(), ask = (r.ask ?? '').trim() || words;
  if (!ask) return t;
  const of = (t as Asks).kept ? (t as Asks).kept!.of : t.askId;
  return {
    ...t, state: 'needs', ask, needsAt: r.at, options: choicesOf(r).map((c, i) => ({ ...c, id: c.id ?? String(i + 1) })), ...(r.askId ? { askId: r.askId } : {}),
    kept: { ask, words, at: r.at, box: { re: under, replies: [r.name] }, ...(of ? { of } : {}) },
  } as Asks;
}

/** The card's boxes (thread-card-boxes.ts boxesOfCard), a question it keeps open as its decision box: the card's own summary is what the agent said since, never that question's words. */
export function boxesAsking(t: OrgThread, card: CardView<OrgThreadMessage>, shared: ReadonlySet<string>, decision: boolean | 'after', now: number): CardBoxes<OrgThreadMessage> {
  const kept = decision ? keptQuestionOf(t) : undefined;
  if (!kept) return boxesOfCard(t, card, shared, decision, now);
  const says = kept.words && !repeatsTitle(kept.words, { title: '', question: kept.ask });
  const boxes = boxesOfCard(t, card, shared, false, now), own = decisionsSaid(t).find(({ reply: r }) => r.kind === 'ask' && r.at === kept.at && kept.box.replies?.includes(r.name));
  // The card's own summary is that question's words still where the agent wrote none since: said in its box alone.
  const rest = (bs: typeof boxes.open) => (own ? bs.filter((b) => b.messages.length > 0 || !inDecision(b.text, b.messages, own)) : bs);
  return { ...boxes, open: rest(boxes.open), earlier: rest(boxes.earlier), decision: { key: 'decision', ackId: 'description', kind: 'decision', messages: [], at: kept.at, ack: null, ...(says ? { text: kept.words } : {}) } };
}
