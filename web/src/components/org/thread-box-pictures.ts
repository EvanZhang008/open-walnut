/**
 * A box he acknowledged stays greyed as he saw it (experiment threads_ack_stays, ack-stay.ts Stay
 * `seen`), also when its entry was filed anew since (the node rewrote its update, an answer came in
 * its place): its picture, drawn from the card as it stood at his press, keeps its place greyed, and
 * the new words are a live box of their own where the card draws them (2026-12-07: his press on an
 * update the node had rewritten behind his page). Pure.
 */
import type { ViewMessage } from '@open-walnut/thread-view';
import type { Stay } from './ack-stay';
import { saysLess } from './request-more-answers';
import type { CardBox } from './thread-card-boxes-model';

/** A box as he saw it at his press; `pictureOf`: the key of the one the card draws its new words in. */
type Picture<M extends ViewMessage> = CardBox<M> & { pictureOf: string };

/**
 * `open` with the picture of each box he pressed that the card now draws filed anew (its entry open with
 * newer words); `then`: the boxes as they stood at his press. A box that left the open ones (read, by his
 * reply or his Acknowledge all: in Earlier now) has no picture: nothing of it is greyed any more. Pure.
 */
export function withStayPictures<M extends ViewMessage>(open: CardBox<M>[], stay: Pick<Stay, 'whole' | 'boxes' | 'seen'> | undefined, then: () => readonly CardBox<M>[]): CardBox<M>[] {
  if (!stay || stay.whole || !stay.seen?.size) return open;
  // One whose answer another box shows was read by that box's press: its words are not here to keep a picture of (request-one-answer.ts).
  // One with nothing left to acknowledge is the one he read, by this very press: drawn as it is, never twice (2026-12-25, Time by conversation).
  const anew = (ack: string, at: string) => open.some((b) => b.ackId === ack && !!b.ack && b.ack.at !== at) && !open.some((b) => b.ackId === ack && b.ack?.at === at);
  const missing = [...stay.seen].filter(([ack, at]) => stay.boxes.has(ack) && anew(ack, at));
  if (!missing.length) return open;
  const was = then();
  let out = open;
  for (const [ack, at] of missing) {
    const i = was.findIndex((b) => b.ackId === ack && b.ack?.at === at);
    if (i < 0) continue;
    const picture: Picture<M> = { ...was[i]!, key: `seen:${was[i]!.key}:${at}`, pictureOf: was[i]!.key };
    // Where it stood: right after the last box drawn above it then that is still drawn, so nothing
    // above it moves and it never moves down (2026-12-07: placed before its new words, it jumped
    // below his question, which the new words come after).
    const above = new Set(was.slice(0, i).map((b) => b.key));
    let pos = 0;
    out.forEach((b, k) => { if (above.has(b.key)) pos = k + 1; });
    out = [...out.slice(0, pos), picture, ...out.slice(pos)].map((b) => (b === picture ? b : saysLess(b, picture)));
  }
  return out;
}

/** Of one drawn card: the element each picture has, and the one the newest words of a box with a picture are in. */
export interface BoxElements { pictures: Map<string, string>; newest: Map<string, string> }
export const boxElements = (): BoxElements => ({ pictures: new Map(), newest: new Map() });

/**
 * The React key of each box of `boxes`: the box he pressed goes on in its own element as the picture, and its new words get one of
 * their own, for as long as the card is drawn. By the box's key alone the two changed places: the new words, drawn under the greyed box,
 * took its element, the list held that one where he read, and what he had pressed went up by its height (2026-12-29: 125 px).
 */
export function elementOf<M extends ViewMessage>(boxes: readonly CardBox<M>[], had: BoxElements): (b: Pick<CardBox<M>, 'key'>) => string {
  for (const b of boxes) {
    const of = (b as Partial<Picture<M>>).pictureOf;
    if (of === undefined || had.pictures.has(b.key)) continue;
    had.pictures.set(b.key, had.newest.get(of) ?? of);
    had.newest.set(of, `after:${b.key}`);
  }
  return (b) => had.pictures.get(b.key) ?? had.newest.get(b.key) ?? b.key;
}
