/**
 * A card line's word on its reply (CardReadOptions `said`, threads_reply_said): the form of its `continues` and
 * `replaces`, and of its words on his message (requestPlaces, CardReadOptions `request`, threads_request_response; card-tag.ts stateLine reads them). Moved out of card-tag.ts to keep it under 500 lines.
 */
import type { CardTag } from './card-tag-types.js';
/** A request's number as a line names it: "#57". */
const REQUEST_NO = /^#([1-9][0-9]{0,8})$/u;
/** A reply's name as a line names it: "A2" (core/org/box-ref.ts REPLY_NAME). */
const REPLY_NAME = /^[A-Z]{1,4}[0-9]{1,4}$/u;
/** At most this many requests one line says it continues. */
export const CONTINUES_MAX = 6;

/**
 * His request numbers as a line or a call names them: "#57", "#56 #57" (spaces or commas), or each word
 * of a list (thread_create's `messages`: ["#22"]). Null when no word is given or any word is not one. The
 * one reading of "#N", for a line's continues and a call alike. Pure.
 */
export function requestNumbers(words: string | readonly string[]): number[] | null {
  const list = (typeof words === 'string' ? [words] : [...words]).flatMap((w) => w.split(/[\s,]+/u)).filter(Boolean);
  const nos = list.map((w) => REQUEST_NO.exec(w)?.[1]);
  if (!list.length || nos.some((n) => n === undefined)) return null;
  return [...new Set(nos.map(Number))];
}

/** What takes a grouping or a follow-up off, beside an empty value. */
const NONE = 'none';
/** What his message asks in one line, at most this long (longer is cut at a word). */
export const ASKS_MAX = 160;

/** One line of plain words, cut at ASKS_MAX. Pure. */
export function asksLine(v: string): string {
  const flat = v.replace(/\s+/gu, ' ').trim();
  if ([...flat].length <= ASKS_MAX) return flat;
  const cut = [...flat].slice(0, ASKS_MAX - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > ASKS_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}\u2026`;
}

/**
 * What a line says of his newest message there (CardReadOptions `request`): `same`, his messages it asks
 * again; `follows`, the one it goes on from as a new question (an empty value, or "none", takes either
 * off); `asks`, the question in one plain line. Extra words on a line that carries a reply: one in a form
 * this cannot read is left out, and never costs the line its state and words. Whether each number is a
 * message of his on the thread is the store's check (core/org/request-words-write.ts). Pure.
 */
export function requestPlaces(same: string | undefined, follows?: string, asks?: string): Pick<CardTag, 'same' | 'follows' | 'asks'> {
  const card: Pick<CardTag, 'same' | 'follows' | 'asks'> = {};
  for (const [name, v, max] of [['same', same, CONTINUES_MAX], ['follows', follows, 1]] as const) {
    if (v === undefined) continue;
    const off = !v.trim() || v.trim() === NONE;
    const list = off ? [] : (requestNumbers(v) ?? []).slice(0, max);
    if (off || list.length) card[name] = list;
  }
  const line = asks && asksLine(asks);
  if (line) card.asks = line;
  return card;
}

/**
 * A line's `continues` and `replaces` (CardReadOptions `said`), checked for their form only: whether
 * each number is a request of the thread is the store's check (core/org/reply-said.ts). Pure.
 */
export function saidPlaces(thread: string, state: string, continues: string | undefined, replaces: string | undefined): { card: Pick<CardTag, 'continues' | 'replaces'> } | { error: string } {
  const card: Pick<CardTag, 'continues' | 'replaces'> = {};
  if (continues !== undefined) {
    const list = requestNumbers(continues);
    if (!list) return { error: `${thread}: continues names his requests by number, as "#57" or "#56 #57", not "${continues}"` };
    if (list.length > CONTINUES_MAX) return { error: `${thread}: continues names at most ${CONTINUES_MAX} requests, not ${list.length}` };
    card.continues = list;
  }
  if (replaces !== undefined) {
    const [no, name, ...more] = replaces.split(/\s+/u).filter(Boolean);
    const req = REQUEST_NO.exec(no ?? '')?.[1];
    if (!req || more.length || (name !== undefined && !REPLY_NAME.test(name))) return { error: `${thread}: replaces names one request, and the reply there when not the newest, as "#57" or "#57 A2", not "${replaces}"` };
    // A correction is of a result or news; holding words have none, and a decision is asked again with decision="same|new".
    if (state === 'working' || state === 'waiting' || state === 'needs') return { error: `${thread}: replaces goes with state="answered", "done" or "update" (the reply it corrects), not "${state}"` };
    card.replaces = { req: Number(req), ...(name ? { name } : {}) };
  }
  return { card };
}
