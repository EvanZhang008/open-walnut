/**
 * A card line's word on its reply (CardReadOptions `said`): the form of its `continues` and
 * `replaces`, and of its words on his message (requestPlaces, CardReadOptions `request`, threads_request_response; card-tag.ts stateLine reads them). Moved out of card-tag.ts to keep it under 500 lines.
 */
import type { CardTag } from './card-tag-types.js';
/** A request's number as a line names it: "#57". */
const REQUEST_NO = /^#([1-9][0-9]{0,8})$/u;
/** One of his messages by its own id, as thread_get and the notes give it: "tm-1a2b3c4d5e6f". */
const MESSAGE_ID = /^tm-[A-Za-z0-9-]{1,64}$/u;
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

/** What a line names of his: numbers of Requests, and ids of his messages. Null when no word is given or any word is neither. Pure. */
function hisNamed(words: string): { nos: number[]; ids: string[] } | null {
  const list = words.split(/[\s,]+/u).filter(Boolean), ids = [...new Set(list.filter((w) => MESSAGE_ID.test(w)))], rest = list.filter((w) => !MESSAGE_ID.test(w));
  const nos = rest.length ? requestNumbers(rest) : [];
  return list.length && nos ? { nos, ids } : null;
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

/** A Request's description: at most this long (longer is cut at a word). */
export const REQUEST_ABOUT_MAX = 300;
/** A description: plain words, cut at a word where it is longer than its room. Pure. */
export function aboutText(v: string): string {
  const flat = v.replace(/\s+/gu, ' ').trim();
  if ([...flat].length <= REQUEST_ABOUT_MAX) return flat;
  return `${[...flat].slice(0, REQUEST_ABOUT_MAX - 1).join('').replace(/\s+\S*$/u, '')}\u2026`;
}

/** The Request a new thread's first message starts, as thread_create gives it; undefined for none, or one with no title. Pure. */
export function startsRequest(v: unknown): { title: string; about?: string } | undefined {
  const { title, about } = (v && typeof v === 'object' ? v : {}) as { title?: unknown; about?: unknown };
  const line = typeof title === 'string' ? asksLine(title) : '';
  return line ? { title: line, ...(typeof about === 'string' && about.trim() ? { about: aboutText(about) } : {}) } : undefined;
}

/** The value of `request` where it names one or more messages of his, by number or id; undefined for "new", and for a form this cannot read. Pure. */
export const requestAlone = (v: string | undefined): string | undefined => (v?.trim() && v.trim() !== 'new' && hisNamed(v) ? v : undefined);

/**
 * The Request a line titles (CardReadOptions `request`): `request`, "new" or a number of his, then `title`, what is wanted
 * in a few words, and `about`, its description. A title with no request= is the thread's own, as it always was. A form this
 * cannot read is 0, so its title is written nowhere and the note says so. Pure.
 */
export function requestTitled(v: { request?: string; title?: string; about?: string }): Pick<CardTag, 'request' | 'requestTitle' | 'requestAbout' | 'byId'> {
  const about = v.about?.trim() ? { requestAbout: aboutText(v.about) } : {};
  if (v.request === undefined) return about;
  // Of several the first: words that answer both are of one Request (core/org/request-place.ts requestLines).
  const named = v.request.trim().split(/[\s,]+/u)[0]!;
  return { ...(MESSAGE_ID.test(named) ? { byId: { request: named } } : {}), request: named === 'new' ? named : Number(REQUEST_NO.exec(named)?.[1] ?? 0), ...(v.title?.trim() ? { requestTitle: asksLine(v.title) } : {}), ...about };
}

/**
 * What a line says of his newest message there (CardReadOptions `request`): `same`, his messages it asks
 * again; `follows`, the one it goes on from as a new question (an empty value, or "none", takes either
 * off); `asks`, the question in one plain line. Extra words on a line that carries a reply: one in a form
 * this cannot read is left out, and never costs the line its state and words. Whether each number is a
 * message of his on the thread is the store's check (core/org/request-words-write.ts). Pure.
 */
export function requestPlaces(same: string | undefined, follows?: string, asks?: string): Pick<CardTag, 'same' | 'follows' | 'asks' | 'byId'> {
  const card: Pick<CardTag, 'same' | 'follows' | 'asks' | 'byId'> = {};
  for (const [name, v, max] of [['same', same, CONTINUES_MAX], ['follows', follows, 1]] as const) {
    if (v === undefined) continue;
    const off = !v.trim() || v.trim() === NONE;
    const { nos, ids } = (!off && hisNamed(v)) || { nos: [], ids: [] }, list = nos.slice(0, max), by = ids.slice(0, max - list.length);
    if (off || list.length) card[name] = list;
    if (by.length) card.byId = { ...card.byId, [name]: by };
  }
  const line = asks && asksLine(asks);
  if (line) card.asks = line;
  return card;
}

/**
 * A line's `continues` and `replaces` (CardReadOptions `said`), checked for their form only: whether
 * each number is a request of the thread is the store's check (core/org/reply-said.ts). Pure.
 */
export function saidPlaces(thread: string, state: string, continues: string | undefined, replaces: string | undefined, word: 'continues' | 'request' = 'continues'): { card: Pick<CardTag, 'continues' | 'replaces' | 'byId'> } | { error: string } {
  const card: Pick<CardTag, 'continues' | 'replaces' | 'byId'> = {};
  if (continues !== undefined) {
    const his = hisNamed(continues);
    if (!his) return { error: `${thread}: ${word} names his requests by number, as "#57" or "#56 #57", or a message of his by its id (tm-...), not "${continues}"` };
    if (his.nos.length + his.ids.length > CONTINUES_MAX) return { error: `${thread}: ${word} names at most ${CONTINUES_MAX} requests, not ${his.nos.length + his.ids.length}` };
    if (his.nos.length) card.continues = his.nos;
    if (his.ids.length) card.byId = { continues: his.ids };
  }
  if (replaces !== undefined) {
    const [no, name, ...more] = replaces.split(/\s+/u).filter(Boolean);
    const req = REQUEST_NO.exec(no ?? '')?.[1], id = MESSAGE_ID.test(no ?? '') ? no! : undefined;
    if ((!req && !id) || more.length || (name !== undefined && !REPLY_NAME.test(name))) return { error: `${thread}: replaces names one request, and the reply there when not the newest, as "#57" or "#57 A2", not "${replaces}"` };
    // A correction is of a result or news; holding words have none, and a decision is asked again with decision="same|new".
    if (state === 'working' || state === 'waiting' || state === 'needs') return { error: `${thread}: replaces corrects a reply: give state="done", or needs="you" when the work goes on` };
    if (id) card.byId = { ...card.byId, replaces: { id, ...(name ? { name } : {}) } };
    else card.replaces = { req: Number(req), ...(name ? { name } : {}) };
  }
  return { card };
}
