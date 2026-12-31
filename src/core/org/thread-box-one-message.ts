/**
 * A decision and the words it was written with are one message, so one box of the card (thread-card-boxes.ts boxesOfCard):
 * the words of its own reply (asOneMessage), and the first post of a thread opened with it (withFirstPost). Pure, and read by
 * the web too: no node-only import here.
 */
import { inDecision, type DecisionSaid } from './choice-reads.js';
import { eachMessageRead } from './reads-nothing.js';
import type { CardBox, CardBoxes } from './thread-card-boxes.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { splitEarlier } from './thread-reply-view.js';
import { postAsk, type ThreadReply } from './thread-requests.js';
import { standsIn } from './thread-text-stands.js';
import { hisOpener, type ViewMessage } from './thread-view.js';

/**
 * The words a decision came with and the decision, drawn as the one message they are: under the question, whole. While it
 * `stands` that is the decision's box, with its choices; answered, the box of those words says it whole. Pure.
 */
export function asOneMessage<M extends ViewMessage>(boxes: CardBoxes<M>, one: DecisionSaid, stands: boolean): CardBoxes<M> {
  const its = (b: CardBox<M>): boolean => (b.kind !== 'opener' || !one.under.length) && b !== boxes.decision && inDecision(b.text, b.at, b.messages, one);
  const all = [...boxes.open, ...boxes.earlier];
  const from = all.find((b) => its(b) && (b.messages.length || !one.under.length));
  const text = splitEarlier(one.text).head || one.text.trim();
  // The card has them nowhere else (its summary was written anew since, or never held them), or only a part: the choice is made by them.
  const held = !!boxes.decision?.messages.length && inDecision(boxes.decision.text, boxes.decision.at, boxes.decision.messages, one);
  if (!from && stands && boxes.decision && (held || eachMessageRead()) && (!boxes.decision.text?.trim() || standsIn(boxes.decision.text, text))) {
    // A box of the node's words alone that says them is the decision said twice: on a card made by merging two, whose
    // clock is the later question's, the older one's words would stand as an update with a key of their own over the same words.
    const once = (bs: CardBox<M>[]): CardBox<M>[] => (bs.some((b) => its(b) && !b.entry?.earlier) ? bs.filter((b) => !its(b) || !!b.entry?.earlier) : bs);
    return { decision: { ...boxes.decision, text }, open: once(boxes.open), earlier: once(boxes.earlier) };
  }
  if (!from || (!stands && all.filter(its).length < 2 && from.text === one.text)) return boxes;
  const rest = (bs: CardBox<M>[]): CardBox<M>[] => bs.filter((b) => !its(b));
  if (stands && boxes.decision) return { decision: { ...(from.messages.length && !boxes.decision.messages.length ? from : boxes.decision), kind: 'decision', text, ack: null }, open: rest(boxes.open), earlier: rest(boxes.earlier) };
  const whole = (bs: CardBox<M>[]): CardBox<M>[] => bs.flatMap((b) => (b === from ? [{ ...b, text }] : its(b) ? [] : [b]));
  return { ...boxes, open: whole(boxes.open), earlier: whole(boxes.earlier) };
}

/**
 * A first post and the question written with it are one message (thread-requests.ts postAsk, as its status has it): the
 * decision's box says both, the post first, and no other box says the post. Otherwise the words that explain a
 * choice stand in a box of their own, marked "Needs you" but with no key to answer by. Pure.
 */
export function withFirstPost<M extends ViewMessage>(boxes: CardBoxes<M>, t: { opener?: { by?: string } | null }, asked: ThreadReply): CardBoxes<M> {
  const replies = (t.opener as { replies?: ThreadReply[] } | null | undefined)?.replies ?? [];
  const copy = replies.find(isOpenerCopy), of = (b: CardBox<M>): boolean => b.kind === 'opener';
  const post = [...boxes.open, ...boxes.earlier].find(of)?.text?.trim();
  if (!eachMessageRead() || !boxes.decision || !post || !copy || hisOpener(t.opener) || postAsk(copy.name.slice(0, -1), replies) !== asked) return boxes;
  // A question that came with no words is stored with itself in their place.
  const words = asked.text === asked.ask ? '' : boxes.decision.text?.trim() ?? '';
  const text = !words || standsIn(words, post) ? post : standsIn(post, words) ? words : `${post}\n\n${words}`;
  return { decision: { ...boxes.decision, text }, open: boxes.open.filter((b) => !of(b)), earlier: boxes.earlier.filter((b) => !of(b)) };
}
