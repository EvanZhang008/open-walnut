/**
 * How a card of before was read: whether the words it keeps outside a message are a message of the node, told by comparing the two
 * texts. Kept here as those rules were before `whichMessage`, for words no write said it of yet (which-message-name.ts): a card stored before `whichMessage`, and one an
 * older version wrote since. No reader of a card asks this file, no rule is added to it, and it goes once no such card is left. Pure.
 */
import { notesIn, splitEarlier } from './earlier-note.js';
import { CUT_MARK, fillsRoom, isCutShortOf } from './thread-answer-max.js';

const MIN = 40, CUT_PART_MIN = 60, flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const CLOSE = '["\'\\u201d\\u2019)\\]*_\\u300d\\u300f\\uff09]*', WEST = '[.!?\\u2026]+', EAST = '[\\u3002\\uff01\\uff1f]+';
const BEFORE = new RegExp(`(?:${WEST}${CLOSE}\\s|${EAST}${CLOSE}\\s?)$`), ENDS_WEST = new RegExp(`${WEST}${CLOSE}$`), ENDS_EAST = new RegExp(`${EAST}${CLOSE}$`);
const NEXT = new RegExp(`^(?:${WEST}${CLOSE}(?:\\s|$)|${EAST})`), BULLET = /^(?:[-*+\u2022]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?$/;

/** False when `part` can stand nowhere in `whole`, told by the first words of it: nearly every pair a card compares ends here, with neither read whole. */
const may = (part: string, whole: string): boolean => part.trimStart().slice(0, 80).split(/\s+/).every((run) => whole.includes(run));
/** `part` stands in `whole` as whole sentences, or is the store's own cut of it. */
export function standsIn(part: string, whole: string): boolean {
  if (part === whole || isCutShortOf(part, whole, MIN)) return true;
  if (!may(part, whole)) return false;
  const p = flat(part);
  if (p === flat(whole)) return true;
  const lines = whole.split(/\s*\n\s*/).map(flat).filter(Boolean), text = lines.join(' ');
  if (!p || !text.includes(p)) return false;
  const starts: number[] = [];
  let n = 0;
  for (const l of lines) { starts.push(n); n += l.length + 1; }
  for (let at = text.indexOf(p); at >= 0; at = text.indexOf(p, at + 1)) {
    const end = at + p.length, line = starts.filter((s) => s <= at).pop() ?? 0;
    const opens = line === at || BULLET.test(text.slice(line, at)) || BEFORE.test(text.slice(Math.max(0, at - 12), at));
    if (opens && (end === text.length || starts.includes(end + 1) || ENDS_EAST.test(p) || (ENDS_WEST.test(p) && text[end] === ' ') || NEXT.test(text.slice(end, end + 12)))) return true;
  }
  return false;
}
/** The words `a`, or the whole that `b` is the store's own cut of. */
const says = (a: string, b: string): boolean => (may(a, b) && flat(a) === flat(b)) || isCutShortOf(b, a, MIN);
const linesOf = (s: string): string[] => s.split('\n').map((l) => l.trim()).filter(Boolean);
const wordings = (s: string): string[] => [splitEarlier(s).head, ...notesIn(s)].filter(Boolean);
/** `whole` holds each line of `text`, in one of its parts. */
const holdsLines = (whole: string, text: string): boolean => { const sets = wordings(whole).map((w) => new Set(linesOf(w))), parts = wordings(text); return parts.length > 0 && parts.every((p) => sets.some((has) => linesOf(p).every((l) => has.has(l)))); };
const headOf = (s: string): string => splitEarlier(s).head || s;
const partsOf = (s: string): string[] => headOf(s).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

type Said = { text: string; at: string };
/** Ends as the store ends a text it cut (isCutShortOf). */
const wasCut = (s: string): boolean => s.trimEnd().endsWith(CUT_MARK);
/** The message `r` is the record of the words `kept` (an answer kept on his message, or a first post). */
export function saysKept(kept: Said & { clipped?: boolean }, r: Said): boolean {
  if (standsIn(kept.text, r.text) || says(kept.text, r.text) || (r.at === kept.at && (standsIn(r.text, kept.text) || holdsLines(kept.text, r.text)))) return true;
  const cut = kept.clipped ? flat(kept.text).replace(/\u2026$/, '').trimEnd() : '';
  return cut.length >= MIN && flat(r.text).includes(cut);
}
/**
 * Those of `messages` that are the record of the words asked for (saysKept), in their order. A card of many messages asks it for each place that keeps
 * words, so each text is made ready once, and only a message that holds the first words of `kept`, was cut, or is of its time is read whole.
 */
export function keepersOf<R>(messages: readonly R[], saidOf: (x: R) => Said): (kept: Said & { clipped?: boolean }) => R[] {
  const all = messages.map((x) => { const r = saidOf(x); return { x, r, cut: wasCut(r.text) }; });
  return (kept) => {
    const whole = !!kept.clipped || wasCut(kept.text), first = kept.text.trimStart().slice(0, 80).split(/\s+/).sort((a, b) => b.length - a.length);
    return all.filter(({ r, cut }) => (whole || cut || r.at === kept.at || first.every((run) => r.text.includes(run))) && saysKept(kept, r)).map(({ x }) => x);
  };
}
/** The message `r` says the summary `words`: the same, or as a part of it. */
export const saysHead = (words: string, r: { text: string }): boolean => { const own = flat(headOf(words)); return !!own && (flat(headOf(r.text)) === own || standsIn(own, r.text)); };
/** Of `messages` (the best to name first), those that say the summary `words` part by part; none when a part is said by no message. */
export function sayParts<R extends Said>(words: string, messages: readonly R[]): R[] {
  const its = partsOf(words).map((p) => ({ p, by: messages.find((r) => standsIn(p, r.text)) })), left = its.filter((x) => !x.by);
  const out = new Set(its.flatMap((x) => x.by ?? []));
  if (left.length) {
    // What fills the card's room can have lost the end of one part: the message one of whose parts begins with it says it.
    const cut = flat(left[0]!.p).replace(/\u2026$/, '').trimEnd();
    const by = left.length === 1 && fillsRoom(words) && cut.length >= CUT_PART_MIN ? messages.find((r) => partsOf(r.text).some((p) => flat(p).startsWith(cut))) : undefined;
    if (!by) return [];
    out.add(by);
  }
  return [...out];
}
/** How the words `kept` at another place are the summary `words`: the same, or the summary is a part of them, as the store's own cut of a long first post is. */
export function holdsSummary(words: string, kept: string): 'same' | 'part' | undefined {
  const own = flat(splitEarlier(words).head), its = flat(kept);
  return !own ? undefined : its === own || flat(splitEarlier(kept).head) === own ? 'same' : its.includes(own) || isCutShortOf(own, kept, MIN) ? 'part' : undefined;
}
