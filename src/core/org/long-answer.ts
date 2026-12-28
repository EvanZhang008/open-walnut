/**
 * An answer that may be long (threads_light_card): on the lighter card one he has not read shows its opening, and what he has not
 * opened is read by no press that does not name it. How much of it hides depends on the card's width, so the page measures it
 * (web long-answer.ts). This is what can be said without a page: whether a card of any width could cut it at all. The page measures no
 * other answer, and the server keeps the card of every such answer the page does not say he had whole in front of him. Pure.
 */
import { messageStatus, statusItemsOf, type Status5Thread } from './thread-status5.js';

/** Fewer lines than this left out are shown: a key for them takes a line itself. */
export const LEFT_MIN = 4;
/** Letters on a line of the narrowest card, a wide one (Chinese) counted as two: fewer than fit, so no answer that could be cut is missed. */
const NARROW = 32;
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/g;

/** `text` has a second block to leave out, and enough lines for that to be worth a key, on some card. */
export function mayBeLong(text: string): boolean {
  const lines = text.split('\n').filter((l) => l.trim());
  if (lines.length < 2) return false;
  let n = 0;
  for (const l of lines) {
    n += Math.max(1, Math.ceil((l.length + (l.match(WIDE)?.length ?? 0)) / NARROW));
    // A cell of a table wraps by itself, and a picture is as tall as many lines.
    if (l.trimStart().startsWith('|')) n += 1;
    if (l.includes('![')) n += LEFT_MIN;
    if (n > LEFT_MIN) return true;
  }
  return false;
}

/** The answers he had whole in front of him, by thread: each by its id, else by the box his Acknowledge names it by. */
export type ShownWhole = Readonly<Record<string, readonly string[]>>;

/** Whether `t` holds an answer he has not read that may be long and is none of `whole`: he has not seen all of it. */
export function holdsUnopened(t: Status5Thread & { id: string }, whole: ShownWhole, now: number): boolean {
  const seen = new Set(Object.hasOwn(whole, t.id) ? whole[t.id] : []);
  return statusItemsOf(t).some(({ item, reply, words, boxes = [] }) => {
    if (messageStatus(item, now) !== 'read') return false;
    const r = reply?.r;
    if (r?.id ? seen.has(r.id) : boxes.some((b) => seen.has(b))) return false;
    return mayBeLong(r?.text ?? words ?? '');
  });
}
