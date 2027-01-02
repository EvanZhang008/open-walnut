/**
 * The Responses of a box as a Request draws them, each a message of its own (request-each.ts), and the one judge of what is still
 * his among them: the card, its keys, its counts and its grey all ask here. Pure.
 */
import { hisOpener } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { lineWord } from './decision-ended';
import { eachOf, eachWord, type Each } from './request-each';
import type { AnsweredHere } from './KeptAnswer';
import type { Did } from './request-folds';
import { messageOf } from './long-answer';
import { besideOwn, ownWords } from './request-more-answers';
import { acksOf } from './request-one-answer';
import { ownPart } from './request-runs';
import { flat, type CardBox } from './thread-card-boxes-model';
import { markUnread, type CardLeave } from './useLeaveCard';

type Box = CardBox<OrgThreadMessage>;

/** One Response as the card draws it: a box's own words (`own`), or an answer beside them. */
export interface Piece { key: string; b: Box; p: Box; own: boolean; each: Each; /** A question he answered here, as the thread asked it, and what he gave. */ gave?: AnsweredHere; /** That question as the thread has it now, with the answer it got (`p` is as he left it). */ since?: Box }
/** What a decision says of his answer to it: one he answered here is drawn as he left it, and has its answer all the same. Pure. */
export const answerOf = (x: Pick<Piece, 'p' | 'since'>): Pick<Box, 'answered' | 'chose'> => x.since ?? x.p;

const NO_IDS: ReadonlySet<string> = new Set();

export type Greyed = (ack: { id: string; at: string }) => boolean;
/** THE judge of what is still his to read among the Responses `all`: every key, count and grey of a Request asks it. `read`: his press of this visit read it. Pure. */
export const leftOf = (all: readonly Piece[], read: (x: Piece) => boolean): Piece[] => all.filter((x) => x.each.acks.length > 0 && !read(x));
/** It is one of the messages `ids`. */
export const isIn = (ids: ReadonlySet<string>) => (x: Piece): boolean => ids.has(messageOf(x.each) ?? '');
const byName = (greyed: Greyed) => (x: Piece): boolean => greyed(x.each.acks[0]!);
/** Each of them has a status of its own; not: an older server's, asked for by the box's one mark. */
export const servedIn = (all: readonly Piece[]): boolean => all.every((x) => !!x.each.status || !x.p.text?.trim() || !!x.p.live);

/** A Response of box `b` is still his to read, with those `greyed` by his presses read. */
export const boxHoldsUnread = (t: OrgThread, b: Box, greyed: Greyed): boolean => leftOf(piecesOf(t, b), byName(greyed)).length > 0;

/**
 * What a press that reads the Responses `left` of `all` names: each by its own name, and `boxes`, the ones it reads whole, by theirs. One he is
 * through with is none of this press: his Undo of it would stand for that one too, and take its keys. Pure.
 */
export function namesOf(all: readonly Piece[], left: readonly Piece[], boxes: readonly Box[]): Each['acks'] {
  const through = new Set(all.flatMap((x) => (x.each.own && !left.includes(x) ? [x.each.own.id] : [])));
  return [...new Map([...left.flatMap((x) => x.each.acks), ...boxes.flatMap(acksOf)].filter((a) => !through.has(a.id)).map((a) => [`${a.id} ${a.at}`, a])).values()];
}

/** What a box holds for him, by the names a press reads it by: what is `left`, and what it `had` before his presses of this visit. */
export interface BoxHolds { left: Each['acks']; had: Each['acks'] }
/**
 * What box `b` holds for him, as a key that reads the box names it; nothing left: he is through with it. By its messages, never by the box's own
 * mark: that is the name of one of them, so his press on that one left an older message of the box out of "Acknowledge all", unread and
 * uncounted, and the box of a decision that waits has none, so what was said on the way to it was left out too. The question itself
 * is no message to read: it is never named. The mark speaks only for a box whose messages have no status of their own (an older server).
 * `unopened`: long answers he has not opened (long-answer.ts), which such a key never names, nor the box's mark over one of them. Pure.
 */
export function holdsOf(t: OrgThread, b: Box, greyed: Greyed, unopened: ReadonlySet<string> = NO_IDS): BoxHolds {
  const all = piecesOf(t, b), unread = leftOf(all, byName(greyed)), left = unopened.size ? unread.filter((x) => !isIn(unopened)(x)) : unread;
  const had = b.ack ? acksOf(b) : all.flatMap(({ each }) => (each.acks.length ? each.acks : each.own && greyed(each.own) ? [each.own] : []));
  return { left: left.length || !servedIn(all) ? namesOf(all, left, b.ack && !b.live && !greyed(b.ack) && left.length === unread.length ? [b] : []) : [], had };
}

/** How many answers of box `b` he has not acted on; `of`: of those messages alone. */
export const leftIn = (t: OrgThread, b: Box, greyed: Greyed, of?: ReadonlySet<string>): number => leftOf(piecesOf(t, b), byName(greyed)).filter((x) => !of || isIn(of)(x)).length;

/** Each message a box draws of the agent's, by the names a press reads it by. */
export const namesIn = (t: OrgThread, b: Box): string[][] => piecesOf(t, b).map((x) => [...new Set([...(x.each.own ? [x.each.own.id] : []), ...x.each.acks.map((a) => a.id)])]);

/** What brings the newest message of the card he is through with back as one he has not read (the lighter card's menu); null: none can be. */
export function bringBack(leave: CardLeave, t: OrgThread, { open, earlier }: { open: readonly Box[]; earlier: readonly Box[] }): (() => void) | null {
  const done = [...earlier, ...open].flatMap((b) => piecesOf(t, b)).filter((x) => x.each.unread && x.each.own).sort((a, b) => a.p.at.localeCompare(b.p.at)).pop();
  return done ? () => markUnread(leave, done.each.unread!, done.each.own!.id) : null;
}

export const didOf = (x: Each): Did => ({ ...(x.untouched || x.unkept || x.passed ? { none: true as const } : {}), word: eachWord(x.status ?? 'acknowledged', x.ended, x.replied, x.later), ...(x.ended?.pick || x.ended?.lost ? { chose: true } : {}), ...(x.ended?.lost ? { lost: x.ended.lost } : {}) });
/** What he did with each Response of box `b`, for the line it folds to. */
export const didIn = (t: OrgThread, b: Box): Did[] => piecesOf(t, b).filter((x) => !!x.p.text?.trim()).map((x) => didOf(x.each));

/** What the one line over `boxes` of `t` says (decision-ended.ts lineWord). */
export const lineWordIn = (t: OrgThread, boxes: readonly Box[]): string => lineWord(boxes.flatMap((b) => piecesOf(t, b).map((x) => x.each)));

/** The Responses of each box, worked out once for a thread as it is: a card's draw asks them for its key, its count, its grey and its words. */
const PIECES = new WeakMap<OrgThread, WeakMap<Box, readonly Piece[]>>();
/** The Responses of box `b`, in the order they were said. */
export function piecesOf(t: OrgThread, b: Box): readonly Piece[] {
  let of = PIECES.get(t);
  if (!of) PIECES.set(t, of = new WeakMap());
  let made = of.get(b);
  if (!made) of.set(b, made = makePieces(t, b));
  return made;
}
/**
 * One message is his to read in one place: where two pieces name it (its words as they were before it was put otherwise, or an older one
 * that a longer one holds and that stands by itself too), the piece that says its words has it, and the other asks him nothing (
 * four stood unread on a card that held three). Pure.
 */
function askedOnce(all: Piece[]): Piece[] {
  const at = new Map<string, Piece>(), name = (a: { id: string; at: string }) => `${a.id} ${a.at}`, says = (x: Piece, a: { words?: string }) => a.words !== undefined && flat(ownPart(a.words)) === flat(ownPart(x.p.text ?? ''));
  for (const x of all) for (const a of x.each.acks) { const had = at.get(name(a)); if (!had || (says(x, a) && !says(had, a))) at.set(name(a), x); }
  return all.map((x) => {
    const acks = x.each.acks.filter((a) => at.get(name(a)) === x);
    if (acks.length === x.each.acks.length) return x;
    return { ...x, each: acks.length ? { ...x.each, acks } : { status: 'acknowledged', acks, untouched: true, passed: true } };
  });
}
function makePieces(t: OrgThread, b: Box): Piece[] {
  const { before, after } = besideOwn(b), own = ownWords(b);
  const piece = (p: Box, mine: boolean): Piece => ({ key: `${b.key}/${mine ? 'own' : `${p.at}/${p.text!.length}`}`, b, p, own: mine, each: mine && !b.text && !b.live ? { acks: [] } : eachOf(t, b, p) });
  // Two questions put at one moment with one explanation are two: the later ones have their name in the key too.
  const keys = new Set<string>(), apart = (x: Piece): Piece => { const key = keys.has(x.key) ? `${x.key}/${x.p.askOf ?? keys.size}` : x.key; keys.add(key); return key === x.key ? x : { ...x, key }; };
  const all = askedOnce([...before.map((p) => piece(p, false)), piece(own, true), ...after.map((p) => piece(p, false))].map(apart));
  // Words with no record are his to read still where the thread knows of no reading of them (a first post nobody read yet), or where nothing else in
  // the box is what it asks him to read, and his own where he wrote them: none is done with.
  const theirs = b.exchange?.known !== false && (b.kind !== 'opener' || !hisOpener(t.opener)), others = !(b.ack || b.unread) || all.some((x) => x.each.acks.length > 0);
  return theirs && others ? all : all.map((x) => { if (!x.each.unkept) return x; const { unkept: _unkept, ...each } = x.each; return { ...x, each }; });
}

/** He is through with it: he acted on it, or nothing asks him to (words that only tell how the work goes, and those with no record). Pure. */
export const isThrough = (x: Piece): boolean => x.each.status === 'acknowledged' || !!x.each.unkept;

/**
 * What a Response asks of him, by what the thread says now, with those `greyed` by his presses read: to read it or to decide it, or it is still
 * being written. One he put aside asks nothing till its time. Words with no status of their own, each of them, are asked for by their box's
 * mark (an older server, a first post nobody read): which of them it is of nobody says, and none he has not read may be put away. Pure.
 */
export function asksOf({ b, p, own, each, gave }: Piece, greyed: Greyed | null): boolean {
  if (own && b.live) return true;
  if (!p.text?.trim() || gave) return false;
  if (each.acks.length > 0) return !greyed || !greyed(each.acks[0]!);
  if (each.status) return each.status === 'decide';
  if (each.asks !== undefined) return true;
  return !each.unkept && (!!b.unread || (!!b.ack && !greyed?.(b.ack)));
}
interface Kept { id?: string; text: string; snoozed?: { until: string } }

/** The reply `id` of `t` as the thread keeps it: its words are what the server holds a Snooze to. Pure. */
export function keptReply(t: OrgThread, id: string): Kept | undefined {
  const opener = t.opener as (Kept & { replies?: Kept[] }) | undefined;
  if (opener?.id === id) return opener;
  return [...(t.messages as Array<{ replies?: Kept[] }>), opener].flatMap((from) => from?.replies ?? []).find((r) => r.id === id);
}

/** Until when he put off something in box `b`, the first of it to come back; '': at a time nothing says; undefined: he put off nothing there. Pure. */
export function putOff(t: OrgThread, b: Box): string | undefined {
  const off = piecesOf(t, b).filter((x) => x.each.status === 'wait').map((x) => keptReply(t, x.each.own?.id ?? '')?.snoozed?.until ?? keptReply(t, x.each.reply?.id ?? '')?.snoozed?.until ?? '');
  return off.length ? off.filter(Boolean).sort()[0] ?? '' : undefined;
}
/** What a Response is known by while the page is drawn: its place, its message (an older server's, which names none: when it was said), and the question it asked. */
export const pieceNames = (x: Piece): string[] => [x.key, ...(x.each.status || !x.p.at ? [] : [`at ${x.p.at}`]), ...(x.each.own ? [x.each.own.id] : []), ...(x.each.asks ? [askName(x.each.asks)] : [])];
/** A question by the reply that asks it, the same in its own box and in its Request. */
export const askName = (id: string): string => `ask ${id}`;
export const namesAsk = (name: string): boolean => name.startsWith('ask ');
