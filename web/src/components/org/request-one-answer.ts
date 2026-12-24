/**
 * One answer to several of his messages is shown once and read once (experiment threads_request_response;
 * 2026-12-24, the user: "find any duplicate"). The thread files it under each message it answers, so two
 * messages with others between them drew the same words twice, each with its own Acknowledge. The one asked
 * last shows it whole, whatever is read (so no press moves the words to another card), and its Acknowledge
 * reads it in every place it is filed. When that one is read already and an earlier one is not, the earlier
 * one keeps its own key: nothing is read without his press. Pure.
 */
import type { OrgThreadMessage } from '@/api/org-threads';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;

/** Each box whose answer another box shows, with that box: the one asked last. */
function shownIn(all: readonly Box[]): Map<Box, Box> {
  const same = new Map<string, Box[]>();
  for (const b of all) {
    if (b.kind !== 'answer' || b.live || b.part || !b.messages.length || !b.text?.trim()) continue;
    const k = `${b.at}\n${flat(b.text)}`;
    same.set(k, [...(same.get(k) ?? []), b]);
  }
  const out = new Map<Box, Box>();
  for (const twins of same.values()) {
    if (twins.length < 2) continue;
    const byAsked = [...twins].sort((a, b) => (a.asked ?? a.at).localeCompare(b.asked ?? b.at));
    const whole = byAsked[byAsked.length - 1]!;
    for (const b of twins) if (b !== whole) out.set(b, whole);
  }
  return out;
}

/** A card's boxes with each answer whole in one of them; the others name it (`answeredWith`). */
export function oneAnswerOnce<B extends CardBoxes<OrgThreadMessage>>(boxes: B): B {
  const at = shownIn([...boxes.earlier, ...boxes.open]);
  if (!at.size) return boxes;
  const also = new Map<Box, Array<{ id: string; at: string }>>();
  for (const [b, whole] of at) if (b.ack && whole.ack) also.set(whole, [...(also.get(whole) ?? []), b.ack]);
  const one = (b: Box): Box => {
    const whole = at.get(b);
    if (whole) return { ...b, ...(whole.ack ? { ack: null } : {}), answeredWith: whole.key };
    return also.has(b) ? { ...b, also: also.get(b)! } : b;
  };
  return { ...boxes, open: boxes.open.map(one), earlier: boxes.earlier.map(one) };
}

/** The same for a list of conversations, one item each (thread-time-model.ts): his messages stand together over the one answer. */
export function oneAnswerJoined<B extends CardBoxes<OrgThreadMessage>>(boxes: B): B {
  const once = oneAnswerOnce(boxes);
  if (once === boxes) return boxes;
  const all = [...once.earlier, ...once.open];
  const join = (b: Box): Box => {
    const twins = all.filter((x) => x.answeredWith === b.key && !x.ack);
    if (!twins.length) return b;
    const messages = [...twins.flatMap((x) => x.messages), ...b.messages].sort((x, y) => x.at.localeCompare(y.at));
    return { ...b, messages, asked: messages[0]!.at };
  };
  // One he has not read under an answer he read elsewhere is an item of its own.
  const own = (bs: readonly Box[]): Box[] => bs.filter((b) => !b.answeredWith || b.ack).map((b) => (b.answeredWith ? { ...b, answeredWith: undefined } : join(b)));
  return { ...once, open: own(once.open), earlier: own(once.earlier) };
}

/** What a box's Acknowledge reads: its answer in every place it is filed. */
export const acksOf = (b: Pick<Box, 'ack' | 'also'>): Array<{ id: string; at: string }> => (b.ack ? [...(b.also ?? []), b.ack] : []);
