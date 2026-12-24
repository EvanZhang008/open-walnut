/**
 * Nothing is drawn above the box he pressed in while his press holds the card (2026-12-12, the lead's
 * decision). A card greyed whole by his choice or reply on its decision is drawn from its live row
 * (ack-stay-draw.ts greyedLive), so what the session writes meanwhile is drawn on it; but the boxes go in
 * time order, and a box drawn anew above the decision box (the live words filed on an earlier exchange
 * of his, taking it out of Earlier) pushed that box down under him, 226 px at the turn's start.
 *
 * The thread-decision-card.spec.ts probe in file order: at his press the decision box was first and his
 * two follow-ups waiting below it; at the turn's start the box of those follow-ups (the live words filed
 * on it) was drawn first. The decision box is placed by when it was asked (boxesInTimeOrder), read off
 * the task's ask the row holds; once his reply is filed the row holds that ask no more, and the box took
 * a later time, so the follow-ups' box went above it. Already in the first drawing with the stay, so the
 * card's picture is read off the drawing BEFORE the stay (what was on his screen when he pressed).
 *
 * So, on a card in a Threads list (BoxesGround `holds`; never the compact card above a chat, which
 * draws its newest box alone): the boxes drawn above the decision box at his press (`above`:
 * pressAboveOf) are drawn there from their picture, so none changes height (a box whose answer was
 * already being written at his press keeps streaming where it is: he pressed while it grew), and only
 * while the card still draws them (one gone behind Earlier, or now drawn under another key, is not
 * drawn); then the box he pressed in; then everything else the card draws now, in its order (a new
 * exchange, the live words or an answer that came on a box above, drawn below as its new words alone:
 * newPartOf). Once the card lets go (no such stay), every box is drawn whole once, in its stored order.
 * A stay not drawn live (acknowledged whole, a box press) is drawn as at his press already: unchanged.
 * Pure.
 */
import { moreBox, saysLess } from './request-more-answers';
import type { ViewMessage } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { drawnLive } from './ack-stay-draw';
import type { Stay } from './ack-stay';
import type { CardBox } from './thread-card-boxes-model';

/** What one held card keeps above the box he pressed in (`key`): the boxes drawn there at his press (`row`: the stay's row then). */
export interface HeldAbove<M extends ViewMessage> { row: OrgThread; key: string; above: readonly CardBox<M>[] }

/**
 * Where the box his choice or reply on a card's decision was made in is drawn (a stay drawn live is
 * always one: stayChose): the card's own decision box, by its key (`pressed`). By key, never by kind
 * alone: with threads_choice_reads_box off a second reply that says the decision's words is a box of
 * that kind too (thread-card-boxes-model.ts), and holding that one would let the real one move
 * (2026-12-12 review). Its kind only when no key is known, or the key is not drawn. Pure.
 */
function pressedAt<M extends ViewMessage>(boxes: readonly CardBox<M>[], pressed?: string): number {
  const i = pressed ? boxes.findIndex((b) => b.key === pressed) : -1;
  return i >= 0 ? i : boxes.findIndex((b) => b.kind === 'decision');
}

/**
 * The held picture for the card's boxes `drawn` (in the order the card draws them), given the one kept
 * so far (`was`): none without a stay drawn live; the one kept while the stay is the same press (its
 * row); else read off `before`, the card's drawing before this one (what he saw when he pressed: the
 * press that starts the stay files his words in the same commit, which can move the boxes already), or
 * `drawn` when the card was not drawn before. No decision box drawn then: none (nothing to hold, and
 * nothing kept that would switch the hold off for the stay). Pure.
 */
export function pressAboveOf<M extends ViewMessage>(was: HeldAbove<M> | null, stay: Stay | undefined, drawn: readonly CardBox<M>[], before?: readonly CardBox<M>[] | null, pressed?: string): HeldAbove<M> | null {
  if (!stay || !drawnLive(stay)) return null;
  if (was && was.row === stay.row) return was;
  const then = before ?? drawn;
  const i = pressedAt(then, pressed);
  return i < 0 ? null : { row: stay.row, key: then[i]!.key, above: then.slice(0, i) };
}

/**
 * The held pictures by the stay's row at his press, past the card's own drawing: the card is drawn
 * by another branch once his reply is filed (it holds the task's ask no more), so its boxes are drawn
 * anew and a picture kept in the component would be read again off the moved drawing (2026-12-12,
 * the decision spec in file order: 201 px with the picture kept in a ref). A row object lives as long
 * as its stay (a new press is a new row).
 */
const PICTURES = new WeakMap<OrgThread, HeldAbove<ViewMessage>>();

/** pressAboveOf, its picture kept per press (PICTURES) so every drawing of the card in the stay holds the same one; a drawing with no decision box keeps nothing. */
export function heldAboveOf<M extends ViewMessage>(stay: Stay | undefined, drawn: readonly CardBox<M>[], before?: readonly CardBox<M>[] | null, pressed?: string): HeldAbove<M> | null {
  if (!stay || !drawnLive(stay)) return null;
  const was = PICTURES.get(stay.row) as HeldAbove<M> | undefined;
  if (was) return was;
  const held = pressAboveOf(null, stay, drawn, before, pressed);
  if (held) PICTURES.set(stay.row, held as unknown as HeldAbove<ViewMessage>);
  return held;
}

/** The key of a box's new words drawn below the box he pressed in, its place above held by its picture. */
export const BELOW_KEY = (key: string): string => `${key}:below`;

/**
 * What box `now` says that its picture `then` (drawn above, not live at his press) does not: the live
 * words, or an answer that came or changed, as a part of its own (`part`) with none of his bubbles, no
 * Acknowledge (its picture keeps the box's one `data-ack-id`) and no holding words to mark seen; none
 * when nothing new. One message or field is drawn once: the box is drawn whole once the card lets go. Pure.
 */
export function newPartOf<M extends ViewMessage>(now: CardBox<M>, then: CardBox<M>): CardBox<M> | null {
  const text = now.text && now.text !== (then.text ?? '') ? now.text : undefined;
  // Its other stored answers its picture does not draw (request-more-answers.ts).
  const more = saysLess(now, then).more;
  if (!now.live && !text && !more) return null;
  const { seen: _seen, handedTo: _handed, text: _text, more: _more, ...all } = now;
  // Only another answer came: the part is that answer.
  const rest = !now.live && !text ? { ...all, ...moreBox(all, more![0]!) } : all;
  const others = !now.live && !text ? more!.slice(1) : more ?? [];
  // The chips a reply handed his request to go with its words, where the picture drew none.
  const handedTo = text && now.handedTo?.length && !then.handedTo?.length ? { handedTo: now.handedTo } : {};
  return { ...rest, ...(text ? { text } : {}), ...(others.length ? { more: others } : {}), ...handedTo, key: BELOW_KEY(now.key), messages: [], ack: null, part: true };
}

/** `drawn` with nothing above the box he pressed in that was not drawn there at his press (see the header); `drawn` itself with nothing held. Pure. */
export function holdAbove<M extends ViewMessage>(drawn: CardBox<M>[], held: HeldAbove<M> | null): CardBox<M>[] {
  const above = held?.above;
  if (!above) return drawn;
  const i = pressedAt(drawn, held.key);
  if (i < 0) return drawn;
  const now = new Map(drawn.map((b) => [b.key, b]));
  const then = new Map(above.map((b) => [b.key, b]));
  // Above: what the card still draws of his press, from its picture; one live then, as it is now.
  const kept = above.flatMap((p) => { const n = now.get(p.key); return !n ? [] : [p.live ? n : p]; });
  const below = drawn.flatMap((b, k) => {
    if (k === i) return [];
    const p = then.get(b.key);
    if (!p) return [b];
    if (p.live) return [];
    const part = newPartOf(b, p);
    return part ? [part] : [];
  });
  const out = [...kept, drawn[i]!, ...below];
  return out.length === drawn.length && out.every((b, k) => b === drawn[k]) ? drawn : out;
}
