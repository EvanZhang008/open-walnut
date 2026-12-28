/**
 * Step `copies_joined`: a message kept in two copies that differ is stored as the one text its readers are given (2026-12-28). A message's
 * words are on the message and, on an older card, once more: as the first post's own text, as the answer kept on his message, or as the card's
 * summary. Where a later write changed one of the two, thread-one-wording.ts joins them at every read, for the page and the phone alike,
 * and an agent reads them as stored. This step stores what is read, by that same function, so whoever reads either place finds the same words.
 *
 * Proven on each card before it is written, else the card stays as it is and is named: the card as it is served to him is the same to the letter
 * (report-said.ts, thread-one-wording.ts); every line of every text that is replaced stands in the text that replaces it (`lines`, `lost`
 * always 0); no copies differ after it; and nothing he sees changes, now or at the next ordinary write (thread-step-check.ts). Both copies as
 * they were are in the step's backup. Ids and lengths in the report, never a word. Pure.
 */
import { saidNewest } from './report-said.js';
import { isRaw, repliesIn, same, type Raw } from './thread-one-shape.js';
import { notesIn, splitEarlier } from './thread-reply-view.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { holdsLines, newestWords } from './thread-one-wording.js';
import { outlastsNextWrite, seenAlike, sees } from './thread-step-check.js';
import { CUT_MIN, norm } from './thread-text-stands.js';
import type { OrgThread } from './threads-model.js';

const OPENER = 'opener';

/**
 * What is unlike in the two copies of one message, `copy` the older one (the first post's text, the answer kept on his message, the card's summary) and
 * `reply` the stored message: only the mark or the time (`mark`), only spaces (`spaces`), one is the other cut short, one holds every line of the other
 * and more, or each has words the other has not (`reworded`: a reader is given the message's own, with the copy's as its earlier note).
 */
export type ApartKind = 'mark' | 'spaces' | 'copy_cut' | 'reply_cut' | 'reply_has_more' | 'copy_has_more' | 'reworded';
/** One message stored in two copies that differ, with their lengths and that of the one text a reader of either is given (`drawn`); `places`: how many stored texts that text is not. */
export interface CopyApart { at: string; copy: 'first_post' | 'answer' | 'summary'; kind: ApartKind; copy_length: number; reply_length: number; drawn: number; places: number }
/** `text` is the beginning of `whole`, with the mark of a cut at its end, wherever it was cut. */
const cutOf = (text: string, whole: string): boolean => { const head = /\u2026$/.test(norm(text)) ? norm(text).slice(0, -1).trimEnd() : ''; return head.length >= CUT_MIN && norm(whole).startsWith(head); };
const kindOf = (copy: string, reply: string): ApartKind => (copy === reply ? 'mark' : norm(copy) === norm(reply) ? 'spaces' : cutOf(copy, reply) ? 'copy_cut' : cutOf(reply, copy) ? 'reply_cut'
  : holdsLines(reply, copy) ? 'reply_has_more' : holdsLines(copy, reply) ? 'copy_has_more' : 'reworded');
/** The messages of `t` whose two copies are not alike. */
export function copiesApart(t: OrgThread): CopyApart[] {
  const now = newestWords(t) as unknown as Raw, was = t as unknown as Raw;
  if (now === was) return [];
  const heads = (x: Raw): Raw[] => [...(isRaw(x.opener) ? [x.opener] : []), ...x.messages as Raw[]], str = (x: unknown): string => String(x ?? '');
  // Every text a reader is given another for, by that other: one message's copies are given one text.
  interface One { at?: string; reply?: string; copy?: string; what?: CopyApart['copy']; places: number }
  const by = new Map<string, One>(), one = (drawn: string): One => by.get(drawn) ?? by.set(drawn, { places: 0 }).get(drawn)!;
  const pairs = heads(now).map((h, i) => ({ h, o: heads(was)[i]! }));
  const answerOf = (h: Raw): unknown => (h.answer as Raw | undefined)?.text;
  for (const { h, o } of pairs) {
    if (o === was.opener && h.text !== o.text) Object.assign(one(str(h.text)), { copy: str(o.text), what: 'first_post' }).places++;
    if (answerOf(h) !== answerOf(o)) Object.assign(one(str(answerOf(h))), { copy: str(answerOf(o)), what: 'answer' }).places++;
    repliesIn(h).forEach((r, k) => { const x = repliesIn(o)[k]!; if (r.text !== x.text || r.from !== x.from) Object.assign(one(str(r.text)), { at: str(r.id ?? `${o === was.opener ? OPENER : str(h.id)} ${str(r.name)}`), reply: str(x.text) }).places++; });
  }
  if (now.reply !== was.reply || now.replyAt !== was.replyAt) { const x = one(str(now.reply)); x.places++; if (x.copy === undefined && x.reply === undefined) { x.copy = str(was.reply); x.what = 'summary'; } }
  // The copy that is given as it stands is not in the list above: the text itself.
  return [...by].map(([drawn, x]): CopyApart => {
    const its = pairs.find(({ h }) => answerOf(h) === drawn), reply = x.reply ?? drawn, copy = x.copy ?? drawn;
    const at = x.at ?? pairs.flatMap(({ h }) => repliesIn(h)).find((r) => r.text === drawn)?.id;
    return { at: str(at ?? (x.what === 'summary' ? 'description' : OPENER)), copy: x.what ?? (its ? 'answer' : 'first_post'), kind: kindOf(copy, reply), copy_length: copy.length, reply_length: reply.length, drawn: drawn.length, places: x.places };
  });
}

/** `not_as_served`: the card would be served otherwise; `would_lose`: a line would be gone; `still_apart`; and as for `old_texts`. */
export type CopiesLeft = 'not_as_served' | 'would_lose' | 'still_apart' | 'would_change_more' | 'next_write';
/** What the step makes of one card. `lines`: those of the texts replaced; `lost`: how many of them stand nowhere after it. `characters`: what the card's texts are longer by. */
export interface CopiesJoined { made: Raw; joined: CopyApart[]; lines: number; lost: number; characters: number; left?: CopiesLeft; /** With `left`: its messages still in two copies. */ apart?: number }

/** The card as it is served to him. */
export const served = (t: OrgThread): OrgThread => newestWords(saidNewest(t));
/** Each stored text of `t`, in one order. */
const textsIn = (t: Raw): string[] => [...(isRaw(t.opener) ? [t.opener] : []), ...(Array.isArray(t.messages) ? t.messages as Raw[] : [])].flatMap((h) => [h.text, (h.answer as Raw | undefined)?.text, ...repliesIn(h).map((r) => r.text)]).concat(t.reply).map((x) => String(x ?? ''));
/** The lines of a text's own words and of each earlier note under them, without the head the note is put under. */
const linesOf = (text: string): string[] => [splitEarlier(text).head, ...notesIn(text)].flatMap((p) => p.split('\n')).map((l) => l.trim()).filter(Boolean);

export function copiesJoined(kept: Raw, read: ReadBy, now: number): CopiesJoined {
  const t = read(kept), out: CopiesJoined = { made: kept, joined: [], lines: 0, lost: 0, characters: 0 };
  const joined = t ? copiesApart(t) : [];
  if (!t || !joined.length) return out;
  const made = newestWords(kept), is = read(made)!, texts = textsIn(made);
  for (const [i, was] of textsIn(kept).entries()) {
    if (was === texts[i]) continue;
    const all = new Set(linesOf(texts[i]!)), its = linesOf(was);
    out.lines += its.length; out.lost += its.filter((l) => !all.has(l)).length; out.characters += texts[i]!.length - was.length;
  }
  // The whole of a summary, and the note beside it, are kept in fields of their own (thread-reply-view.ts): put anew with it, their words must stand somewhere on the card.
  const beside = (x: Raw): string[] => [x.replyWhole, x.replyEarlier].flatMap((v) => (typeof v === 'string' ? linesOf(v) : [])), stand = new Set([...texts.flatMap(linesOf), ...beside(made)]), its = same(beside(kept), beside(made)) ? [] : beside(kept);
  out.lines += its.length; out.lost += its.filter((l) => !stand.has(l)).length;
  const left: CopiesLeft | undefined = out.lost ? 'would_lose' : !same(served(is), served(t)) ? 'not_as_served' : copiesApart(is).length ? 'still_apart'
    : !seenAlike(sees(kept, read, now), sees(made, read, now)) ? 'would_change_more' : !outlastsNextWrite(t, is, now) ? 'next_write' : undefined;
  return left ? { ...out, characters: 0, left, apart: joined.length } : { ...out, made, joined };
}
