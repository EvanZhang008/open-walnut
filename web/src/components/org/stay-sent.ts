/**
 * What he sent with the press that holds a decision in its stay (ack-stay.ts stayChose): his typed
 * reply (its words and how many pictures went with them), or the label of the option he clicked, with the words he had
 * typed for the decision that went with it (option-words.ts). The
 * page knows it from his send, so the card shows it where the decision's field was from the moment he
 * sent it (stay-said.tsx), whatever the list holds of the thread's row: a thread of a task below leaves
 * a lead's list once his reply reached its task, and the stay then draws the row as at his press, which
 * has no message of his yet (2026-12-11: his reply went, the card turned grey "Replied" and his words
 * were nowhere on it). News on the thread ends the stay's picture (ack-stay-draw.ts settleStays); then
 * the record holds his words and the card draws them as any message of his.
 *
 * Pure: the hook (useAckStay.tsx) holds the model.
 */
import type { AckStays } from './ack-stay';

/** His words and pictures (`pick`: the label of the option he clicked, `words`: what he had typed that went with it; none marked after typed words). `accepted`: the server took the send. */
export interface StaySent { text: string; pictures: number; pick?: true; words?: string; accepted?: true }

/** The words of his own in what he sent: none after a click alone. Pure. */
export const ownWords = (s: StaySent): string => (s.pick ? s.words ?? '' : s.text);
/** It holds something he typed: words or pictures. Pure. */
export const typedIn = (s: StaySent): StaySent | undefined => (ownWords(s) || s.pictures ? s : undefined);

/** The stay of `id` remembers what he sent; `m` itself when it holds no stay of it. Pure. */
export function withSent(m: AckStays, id: string, sent: StaySent): AckStays {
  const s = m.stays.get(id);
  return s ? { ...m, stays: new Map(m.stays).set(id, { ...s, sent }) } : m;
}

/** The server took his send held by the stay of `id`: its status word says so. `m` itself when nothing changes. Pure. */
export function sentAccepted(m: AckStays, id: string): AckStays {
  const s = m.stays.get(id);
  return s?.sent && !s.sent.accepted ? { ...m, stays: new Map(m.stays).set(id, { ...s, sent: { ...s.sent, accepted: true } }) } : m;
}

/** What he sent that holds the stay of `id`, while the stay draws the card as at his press (pictureOf). Pure. */
export function sentOf(m: AckStays, id: string): StaySent | undefined {
  const s = m.stays.get(id);
  return s?.said ? s.sent : undefined;
}

/** The option label he clicked, to mark it chosen on the greyed decision; none after typed words. Pure. */
export function pickedOf(m: AckStays, id: string): string | undefined {
  const s = sentOf(m, id);
  return s?.pick ? s.text : undefined;
}

/**
 * What he typed (words or pictures, an option clicked with them or not) that holds the stay of `id`: the held field
 * shows it with one "Sent", and the stay's word stands in the card's tools row (stay-label.tsx
 * CardStayTools), never over his words. Pure.
 */
export function typedOf(m: AckStays, id: string): StaySent | undefined {
  const s = sentOf(m, id);
  return s && typedIn(s);
}
