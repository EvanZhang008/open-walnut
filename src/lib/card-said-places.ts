/**
 * A card line's word on its reply (CardReadOptions `said`, threads_reply_said): the form of its `continues` and
 * `replaces` (card-tag.ts stateLine reads them). Moved out of card-tag.ts to keep it under 500 lines.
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
