/**
 * An answered decision stays in its place on the card, greyed out (threads_keys_below). A decision ends as
 * the user answers it: the thread the server hands back holds no decision, so without this the box just
 * pressed would leave the card, at the answer's arrival or in the middle of the session's turn, and what is
 * under it would move up, or a box of new words would be drawn over it.
 *
 * So a decision box the user answered is a picture: the box and its parts as the card drew them at the press, kept
 * on the card, in that place, for as long as the list holds any stay on it, whatever that stay turns into
 * (greyed, live again with news, acknowledged): what was drawn above it then is above it, and everything
 * else the card draws, however it is timed, is under it. The decision is drawn live again only when the
 * thread still asks that very question with no answer of his holding it (his send was refused, or he took it back). The stay
 * over (his Clear all), the card is what the thread says; so it is in the next drawing of the card (drawn-open.ts; `over`), where the
 * question is one line with his answer.
 *
 * Kept per drawn card, in its list (its store of stays): a card whose boxes are drawn anew in the stay finds it
 * again, and a thread drawn as many items (the Time view) has it only in the one he pressed in.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { draftHash } from '@/utils/drafts';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { answeredAsk } from '../../../../src/core/org/same-question';
import { personsReply } from '../../../../src/core/org/thread-answer-facts';
import type { OnQuestion } from '../../../../src/core/org/thread-message-types';
import { bare, standsIn } from '../../../../src/core/org/thread-text-stands';
import { DECISION_BOX, answersDecision, type Stay } from './ack-stay';
import type { AckStaysStore } from './ack-stay-store';
import { besideDecided } from './beside-decided';
import { besidePick } from './decision-answer';
import { answerTakenBack, asAsked, askedAt, asksHim, drawnBeside, questionNameOf } from './kept-question';
import { askIdsOf, pickedSince } from './picked-since';
import { eachOf } from './request-each';
import { without } from './request-more-answers';
import { ownPart } from './request-runs';
import { typedIn, type StaySent } from './stay-sent';
import { choseWord } from './stay-words';
import { flat, type CardBox } from './thread-card-boxes-model';
import { isLocalWords } from './thread-drawn-now';
import type { DecisionParts } from './thread-decision-box';

type Box = CardBox<OrgThreadMessage>;

/** One decision he answered on a card: its box and parts as drawn at his press, from the row then. */
export interface Decided {
  row: OrgThread; box: Box; parts: DecisionParts;
  /** The place it is drawn in, one element from before his press on: 'decision', then one a question asked after it. */
  place: string;
  /** The places of what was drawn above it. */
  above: ReadonlySet<string>;
  /** The agent's words drawn on the card outside it then, and the moment of the newest the thread had. */
  said: ReadonlySet<string>; until: string;
  /** His messages drawn beside it with no words of the node under them, by key. */
  bare: ReadonlyMap<string, Box>;
  /** What the stay says he did, and the option he picked (none: his own words). */
  word?: string; pick?: string;
  /** What he typed for it, kept once the thread has it too. */
  typed?: StaySent;
}
/** A box as the card draws it, by its place; `decided`: the picture of one he answered, `live` while his answer still holds the card. */
export interface Placed { place: string; b: Box; decided?: Decided; live?: boolean }
/** What a card drew last: read as his press starts a stay, which can file his answer in the same commit. */
export interface LastDrawn { placed: readonly Placed[]; /** The read boxes beside them. */ earlier?: readonly Box[]; parts: DecisionParts }

/** One he answered that the thread is past: no question open, and no answer of his on its way. */
export const isPast = (p: Placed | undefined): boolean => !!p?.decided && !p.live;

/** Of each list, by the drawn card's own id (useLeaveCard.ts ThreadCardId). */
const KEPT = new WeakMap<AckStaysStore, Map<string, Decided[]>>();

/** The question a thread asks, one it keeps open too, told from every other one it asks. */
const questionOf = (of: OrgThread): string => { const t = asAsked(of); return JSON.stringify([t.askId ?? null, t.ask_id ?? null, t.heldAsk?.id ?? null, t.needsAt ?? null, t.ask ?? null]); };

/** The box key a decision's Reply keeps its words under: the question's own, the same as it waits, once he answered it and beside the next one. The box's place is another question's by then, and a key by place would split one draft between the two. Pure. */
export const replyKeyOf = (of: OrgThread): string => `${DECISION_BOX}:${draftHash(questionOf(of))}`;

/** The thread asks him another question than the one `s` answers. Pure. */
export const asksAnew = (s: Stay | undefined, t: OrgThread): boolean => answersDecision(s) && asksHim(t) && !t.closed && questionOf(t) !== questionOf(s!.row);

/** A decision he answered stands on the drawn card `card` of the list `store`: words he left in its Reply are still in sight there. */
export const decidedStands = (store: AckStaysStore, card: string | undefined): boolean => !!card && !!KEPT.get(store)?.get(card)?.length;


/** Every question `row` keeps. */
const asksIn = (row: OrgThread): ThreadReply[] => [row.opener, ...(row.messages ?? [])].flatMap((m) => ((m as { replies?: ThreadReply[] } | undefined)?.replies ?? []).filter((r) => r.kind === 'ask'));
/** Those that nothing ended. */
const openAsks = (row: OrgThread): ThreadReply[] => asksIn(row).filter((r) => !r.acted);
/**
 * `t` asks him the question of the row `was` again: by the same id, from after his answer to it, which the thread has. A question keeps its id however often it
 * is asked (a task's own, of its status report, with other words and options too), and its time is when that asking began. Pure.
 */
export function askedAgain(t: OrgThread, was: OrgThread): boolean {
  const at = askedAt(t), ids = askIdsOf(was).filter((id) => !!id);
  if (!at || !asksHim(t) || t.closed || !askIdsOf(t).some((id) => !!id && ids.includes(id))) return false;
  const had = new Set(was.messages.map((m) => m.id));
  return t.messages.some((m) => { const id = had.has(m.id) || isLocalWords(m) || m.delivery?.withdrawn ? undefined : answeredAsk(m); return !!id && ids.includes(id) && m.at < at; });
}
/**
 * The question of the picture `d`, as the thread kept it at his press. Never one that stood open beside it: the picture does not say that one,
 * and taken for its words it went from the card as he took his answer to it back (2027-01-01).
 */
const askedThen = (d: Decided): ThreadReply[] => { const beside = drawnBeside(d.row); return openAsks(d.row).filter((r) => !beside(r)); };
/** The ids the server says its status by. */
export const asksOf = (d: Decided): string[] => askedThen(d).flatMap((r) => r.id ?? []);

/**
 * The reply of `t` that keeps the question of the picture `d`, by name, where the thread had none at his press. Put again in the same words a question
 * has the same id: the first one filed since is his, a later one is another question.
 */
function askedAs(d: Decided, t: OrgThread): string | undefined {
  const had = new Set(asksIn(d.row).map(questionNameOf)), ids = askIdsOf(d.row);
  const its = asksIn(t).filter((r) => !!r.askId && ids.includes(r.askId) && !had.has(questionNameOf(r))).sort((a, b) => a.at.localeCompare(b.at))[0];
  return its && questionNameOf(its);
}

/** The moment of the newest words on the thread `t`: what is said after it is news. */
const newestIn = (t: OrgThread): string => [t.updatedAt, t.replyAt, t.needsAt].filter((x): x is string => !!x).sort().pop() ?? '\uffff';

/** `text` says what the picture `d` of the decision says: its question and what stands with it, or the words the thread keeps it in. */
function saysIt(d: Decided, text: string): boolean {
  const { question } = d.parts, said = bare(text);
  const kept = askedThen(d).map((r) => r.text);
  const words = [d.row.title, d.row.ask, typeof question === 'string' ? question : '', d.parts.description, d.box.text].filter((w): w is string => !!w?.trim()).map(bare);
  return [...words, ...kept.map(bare)].some((w) => standsIn(said, w)) || standsIn(said, words.join('\n'));
}

/** The words box `b` of the card draws, its own and those beside them. */
const wordsOf = (b: Box): string[] => [b.text, ...(b.more ?? []).map((r) => r.text)].map((w) => flat(ownPart(w ?? ''))).filter(Boolean);

/** He pressed an option with the message `m`: his own words, though they name one, are none. */
const pressedOne = (m: OrgThreadMessage): boolean => { const { repick, onQuestion } = m as { repick?: unknown; onQuestion?: OnQuestion }; return !!repick || onQuestion?.pick !== undefined; };

/**
 * His message `m` is the answer the picture `d` says he gave: the first one since his press that answers its question, by the ids, or a later pick there
 * (`repick`); with an option marked in the picture, one that picks it, with none, none he pressed. A person's alone: an agent's that names the question is not
 * his. Never by comparing what he typed: the answer to a task's own question is kept in the
 * form the session reads ("Answer to ..."). What he writes on with is a message of its own, and one with pictures says more.
 */
function answerIn(d: Decided, m: OrgThreadMessage, t: OrgThread): boolean {
  if (m.images?.length || !(d.pick || d.typed)) return false;
  const ids = askIdsOf(d.row), had = new Set((d.row.messages ?? []).map((x) => x.id));
  const its = (x: OrgThreadMessage): boolean => { const id = answeredAsk(x); return !!id && ids.includes(id) && !had.has(x.id) && personsReply(x) && !x.delivery?.withdrawn && (d.pick ? besidePick(x.text, d.pick) !== x.text : !pressedOne(x)); };
  return its(m) && (!!(m as { repick?: unknown }).repick || t.messages.find(its)?.id === m.id);
}

/** The picture `d` with what he chose last on its question, where he picked in another window since (picked-since.ts); itself where his answer stands. */
function asChosen(d: Decided, t: OrgThread): Decided {
  const sent = pickedSince(d.row, t);
  if (!sent || sent.text === d.pick) return d;
  const { typed: _typed, ...rest } = d, typed = typedIn(sent);
  return { ...rest, pick: sent.text, word: choseWord(sent.text), ...(typed ? { typed } : {}) };
}

/**
 * Box `b` of thread `t` beside the picture `d`, without what that says: the ONE rule for whatever box the thread files the question he
 * answered in. While the picture stands it is the one copy of the question, of the agent's words that stood in it, and of his answer
 * (once the answer is filed, the first post's Request or the agent's reply would otherwise repeat the question under or over the
 * greyed box). Words that stood on the card outside it at his press stay where they were, and what was said since is
 * drawn. Nothing is read by it: the next drawing of the card has the whole Request. Null: `b` says nothing else.
 */
function lessPicture(d: Decided, b: Box, t: OrgThread): Box | null {
  if (b.kind === 'decision') return b;
  // The question itself by its name, whatever the thread says of it by now: by its words and its time it stood a second time, under "Replied",
  // once either had changed since his press. The words beside it have no name.
  // A task's own question (its status report's) is no reply of the thread at his press: by the id it was asked by, once the thread keeps it (askedAs).
  const name = d.box.askOf ?? askedAs(d, t), again = (w: { text?: string; at?: string; askOf?: string }): boolean => (!!w.askOf && w.askOf === name) || !!w.text?.trim() && !(w.at && w.at > d.until) && !d.said.has(flat(ownPart(w.text))) && saysIt(d, w.text);
  const more = b.more?.filter((r) => !again(r)), his = b.messages.filter((m) => answerIn(d, m, t)).map((m) => m.id);
  const was = d.bare.get(b.key), own = !b.live && again(b);
  // The card of his answer, and of what came on it, is the question's (decision-answer.ts), which is the picture now: they stand under that, never in the Request over it. A part of one his message was parted into knows its own (beside-decided.ts).
  const apart = !!b.card && (his.length > 0 || (!b.messages.length && !b.part));
  if (!own && more?.length === b.more?.length && !his.length && !apart) return b;
  const inDecision = his.length ? { inDecision: [...new Set([...(b.inDecision ?? []), ...his])] } : {};
  const left = { ...b, more: more?.length ? more : undefined, ...inDecision, ...(apart ? { card: undefined } : {}) };
  if (own) {
    // The last thing said besides, with the key that reads it; else his words alone, as they stood at his press.
    const next = [...(more ?? [])].reverse().find((r) => !r.note), [ack, ...also] = next ? eachOf(t, b, next).acks : [];
    Object.assign(left, { askOf: undefined, decided: undefined, chose: undefined, answered: undefined, over: undefined, entry: undefined, ack: null, also: undefined, unread: undefined, more: undefined }, without(left),
      next ? { ...(ack ? { ack } : {}), ...(also.length ? { also } : {}) } : { text: undefined, ...(was ? { kind: was.kind, waits: was.waits } : {}) });
  }
  return left.text?.trim() || left.live || left.more || left.handedTo?.length || left.messages.some((m) => !left.inDecision?.includes(m.id)) ? left : null;
}
/** The same beside every picture `ds` of the card. */
const lessPictures = (ds: readonly Decided[], b: Box, t: OrgThread): Box | null => ds.reduce<Box | null>((x, d) => x && lessPicture(d, x, t), b);

/** `earlier`, the read boxes behind those `placed` on thread `t`, without what the pictures there say. */
export const besidePictures = (placed: readonly Placed[], earlier: Box[], t: OrgThread): Box[] => {
  const pictures = placed.flatMap((x) => x.decided ?? []);
  return pictures.length ? earlier.flatMap((b) => lessPictures(pictures, b, t) ?? []) : earlier;
};

/**
 * `drawn` with the decisions he answered on the drawn card `card` of thread `t` in their places, and what came since on a message one was
 * asked under in boxes of its own (beside-decided.ts): no two of them have one key. `before`: what the card drew before this.
 */
export function placeDecided(store: AckStaysStore, card: string, t: OrgThread, stay: Stay | undefined, drawn: readonly Box[], parts: DecisionParts, before: LastDrawn | null, over: (d: Decided) => boolean = () => false): Placed[] {
  let cards = KEPT.get(store);
  if (!stay) cards?.delete(card);
  const said = !!stay && answersDecision(stay);
  let kept = (stay && cards?.get(card)) || [];
  // Taken back: no answer of his stands on the question, which the card asks again, so its picture is over for good (a second answer has its own).
  const held = kept.filter((d) => !answerTakenBack(d.row, t));
  if (held.length !== kept.length) cards!.set(card, (kept = held));
  const place = (n: number): string => (n ? `${DECISION_BOX}:${n}` : DECISION_BOX);
  // A press is one record (its row: a new press is a new row): the same question answered again, his first answer refused, stands as the card is now.
  if (said && !kept.some((d) => d.row === stay.row)) {
    const was: LastDrawn = before ?? { placed: drawn.map((b) => ({ place: b.key, b })), parts };
    const i = was.placed.findIndex((x) => x.b.kind === 'decision' && !x.decided);
    if (i >= 0) {
      kept = kept.filter((d) => questionOf(d.row) !== questionOf(stay.row));
      const others = [...was.placed.filter((_, n) => n !== i).map((x) => x.b), ...(was.earlier ?? [])];
      kept.push({ row: stay.row, box: was.placed[i]!.b, parts: was.parts, place: place(kept.length), above: new Set(was.placed.slice(0, i).map((x) => x.place)), said: new Set(others.flatMap(wordsOf)), until: newestIn(stay.row), bare: new Map(others.flatMap((b) => (b.kind !== 'decision' && b.messages.length && !b.text?.trim() ? [[b.key, b] as const] : []))) });
      if (!cards) KEPT.set(store, (cards = new Map()));
      cards.set(card, kept);
    }
  }
  const now = said ? kept.find((d) => questionOf(d.row) === questionOf(stay.row)) : undefined;
  if (now) {
    now.word = stay!.word;
    // An answer that does not need him takes what he sent off the stay (ack-stay-draw.ts readOn), never his pick.
    if (stay!.sent) now.pick = stay!.sent.pick ? stay!.sent.text : undefined;
    if (stay!.sent) now.typed = typedIn(stay!.sent);
  }
  // Refused: the thread asks him that same question, and nothing of his answers it.
  const asks = !said && asksHim(t) && !t.closed ? questionOf(t) : null;
  // One his press still holds says what the stay does.
  const shown = kept.filter((d) => questionOf(d.row) !== asks && (d === now || !over(d))).map((d) => (d === now ? d : asChosen(d, t)));
  const open = drawn.find((b) => b.kind === 'decision' && !now);
  let out: Placed[] = drawn.flatMap((b) => besideDecided(b, shown, t)).flatMap((b) => (b.kind !== 'decision' ? [{ place: b.key, b }] : now ? [] : [{ place: place(shown.length), b }]));
  for (const d of shown) {
    out = out.flatMap((x) => { const b = x.decided ? x.b : lessPicture(d, x.b, t); return b === x.b ? x : b ? { ...x, b } : []; });
    const live = d === now;
    // Its key names the words he left in its Reply: the question asked now has that name once there is one.
    const b = live || (!open && d === shown.at(-1)) ? d.box : { ...d.box, key: `${d.place}:decided` };
    out = [...out.filter((x) => d.above.has(x.place)), { place: d.place, b, decided: d, live }, ...out.filter((x) => !d.above.has(x.place))];
  }
  return out;
}
