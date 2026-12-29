/**
 * The older words a reply carries at its end ("Earlier on this card: ...") are words written to him: they stand in that
 * reply unless the very same words stand elsewhere on the card (experiment threads_request_response; 2026-12-26, a count of
 * every stored line against the page: 13 replies, 5 of them not read, had such an end that was drawn nowhere).
 *
 * The steps that make a card's boxes look for a reply by its own words and so set the older ones aside, each deciding for
 * itself whether to put them back; a question put back in its Request, for one, never did (request-decided.ts
 * withQuestionAtHome). This is the last step of both ways of drawing (requestBoxes, and Time's items), so what any step
 * before it left out is found here. Only words are added: no box, key, time or status changes, and who reads a box by
 * its words reads them without the older ones (ownPart). Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { joinedNote, notesIn } from '../../../../src/core/org/thread-reply-view';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { says } from '../../../../src/core/org/thread-text-stands';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import { openerBoxOf, within } from './request-more-answers';
import { ownPart } from './request-runs';
import { flat, saysNote, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Keeps = { id: string; text?: string; replies?: ThreadReply[] };
const POST = 'opener';

interface Carried { under: string; at: string; own: string; notes: string[] }

/** Each reply of the thread with older words at its end; the first post's copy by the post's own words, which are what is drawn. */
function carriedOn(t: OrgThread): Carried[] {
  const post = t.opener as Keeps | undefined;
  return [...(post ? [{ ...post, id: POST }] : []), ...(t.messages as readonly Keeps[])].flatMap((m) => (m.replies ?? []).flatMap((r) => {
    const text = isOpenerCopy(r) ? post?.text ?? r.text : r.text, notes = notesIn(text);
    return notes.length ? [{ under: m.id, at: r.at, own: ownPart(text) || r.ask?.trim() || '', notes }] : [];
  }));
}

/** The words a box draws: its own, or the copy drawn in their place, then what stands beside them (request-more-answers.ts ownWords). -1: the box's own. */
const drawnIn = (b: Box): Array<{ i: number; text: string; at: string }> => {
  const whole = b.more?.some((r) => r.whole);
  return [...(b.text?.trim() && !whole ? [{ i: -1, text: b.text, at: b.at }] : []), ...(b.more ?? []).map((r, i) => ({ i, text: r.text, at: r.at }))];
};

/** `text` with the older words of `from` it does not say under it: what draws other words for a box keeps them too. Pure. */
export const withOlderOf = (text: string, from: string | undefined): string =>
  notesIn(from ?? '').filter((n) => !saysNote(text, n) && !notesIn(text).some((x) => saysNote(x, n))).reduce(joinedNote, text);

/** The replies stored on `t` that say the last word (`has`), the first post among them. */
const storedAs = (t: OrgThread, has: (text?: string) => boolean): ReadonlyArray<{ at: string }> => {
  const post = t.opener as (Keeps & { at?: string }) | undefined;
  return [...(post?.at && (has(post.text) || post.replies?.some((r) => isOpenerCopy(r) && has(r.text))) ? [{ at: post.at }] : []), ...[...(post ? [post] : []), ...(t.messages as readonly Keeps[])].flatMap((m) => (m.replies ?? []).filter((r) => !isOpenerCopy(r) && has(r.text)))];
};

/**
 * The card's own last word, and what it carries of the ones before it, where a box says those words already as the message they are: drawn there
 * alone. They stand on no message of his, so no step before this knew the two for one, and he was asked to read one answer twice: four to read on a
 * card of three (2026-12-28; the same day with a first post of 2,600 characters: the card keeps 2,000 of its last word, so the two were not the
 * same words either). Said at another moment by a reply of its own, it is two messages. Older words it alone carries go with the one that stays. Pure.
 */
export function withLastWordOnce<B extends CardBoxes<OrgThreadMessage>>(given: B, t: OrgThread): B {
  const own = (b: Box): boolean => b.kind === 'update' && !b.messages.length && !b.live && !!b.text?.trim() && !b.key.startsWith('unnamed:');
  return [...given.open, ...given.earlier].filter(own).reduce((boxes, u) => withoutTwice(boxes, u, t), given);
}
function withoutTwice<B extends CardBoxes<OrgThreadMessage>>(boxes: B, u: Box, t: OrgThread): B {
  const all = [...boxes.open, ...boxes.earlier].filter((b) => b !== u && b.kind !== 'decision' && !b.live), words = flat(ownPart(u.text!));
  // The very words, or the whole of what the store cut to the room of a last word.
  const is = (text?: string): boolean => !!text && (flat(ownPart(text)) === words || says(text, u.text!)), its = storedAs(t, is);
  if (!its.length) return boxes;
  const pieces = all.flatMap((b) => drawnIn(b).map((d) => ({ b, ...d, same: is(d.text) })));
  const at = pieces.find((p) => p.same) ?? pieces.find((p) => within(ownPart(p.text), words));
  if (!at || (its.length > 1 && its.some((r) => r.at === u.at && r.at !== at.at))) return boxes;
  const twin = at.b, said = pieces.map((p) => flat(p.text));
  const left = notesIn(u.text!).filter((n) => !said.some((x) => saysNote(x, n))), text = left.reduce(joinedNote, at.text);
  // A cut one the thread counts as his to read, the whole one read: its key is the only one that reads it, so it goes with the words.
  const keyed: Box = flat(ownPart(at.text)) !== words && u.ack && !twin.ack ? { ...twin, ack: u.ack, ackId: u.ackId } : twin;
  const kept: Box = !left.length ? keyed : { ...keyed, ...(at.i < 0 ? { text } : { more: twin.more!.map((r, i) => (i === at.i ? { ...r, text } : r)) }) };
  // Where the one he may have to read stood, if the other was out of sight.
  const seen = boxes.open.includes(twin) || !boxes.open.includes(u);
  return { ...boxes, open: boxes.open.flatMap((b) => (b === u ? (seen ? [] : [kept]) : [b === twin ? kept : b])), earlier: boxes.earlier.filter((b) => b !== u && (seen || b !== twin)).map((b) => (b === twin ? kept : b)) };
}

export function withOlderWords<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t: OrgThread): B {
  const carried = carriedOn(t);
  if (!carried.length) return boxes;
  const all = [...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier];
  const now = new Map<Box, Box>(), nowOf = (b: Box): Box => now.get(b) ?? b;
  const partsOf = (text: string): string[] => [text, ownPart(text), ...notesIn(text)];
  const said = all.flatMap((b) => drawnIn(b).flatMap((d) => partsOf(d.text))).map(flat);
  const stands = (words: string): boolean => said.some((s) => saysNote(s, words));
  for (const c of carried) {
    // Paragraph by paragraph: an end made of several replies, each standing on the card with its own key, is said again by none (its press would read them all).
    const left = c.notes.map((n) => (stands(n) ? '' : n.split(/\n[^\S\n]*\n/).filter((p) => p.trim() && !stands(p)).join('\n\n'))).filter(Boolean);
    if (!left.length) continue;
    const words = flat(c.own), post = c.under === POST ? openerBoxOf(boxes) : undefined;
    const its = (b: Box): boolean => b === post || b.messages.some((m) => m.id === c.under);
    const pieces = all.flatMap((b) => drawnIn(nowOf(b)).map((d) => ({ b, ...d, its: its(b), same: flat(ownPart(d.text)) === words })));
    // Under its own message before another's, said then before said later; in longer words that hold it where it stands alone nowhere.
    const same = pieces.filter((p) => p.same), at = same.length ? same : pieces.filter((p) => !!words && within(p.text, c.own));
    const home = at.find((p) => p.its && p.at === c.at) ?? at.find((p) => p.at === c.at) ?? at.find((p) => p.its) ?? at[at.length - 1] ?? pieces.filter((p) => p.its).pop() ?? pieces[pieces.length - 1];
    if (!home) continue;
    const b = nowOf(home.b), text = left.reduce(joinedNote, home.text);
    now.set(home.b, home.i < 0
      ? { ...b, text, ...(b.exchange?.answer ? { exchange: { ...b.exchange, answer: { ...b.exchange.answer, text } } } : {}) }
      : { ...b, more: b.more!.map((r, i) => (i === home.i ? { ...r, text } : r)) });
    said.push(...left.map(flat));
  }
  return !now.size ? boxes : { ...boxes, decision: boxes.decision && nowOf(boxes.decision), open: boxes.open.map(nowOf), earlier: boxes.earlier.map(nowOf) };
}
