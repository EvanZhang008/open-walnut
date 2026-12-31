/**
 * The Request a call titles: thread_update `request` {"in":"#18","title":"...","about":"..."} (threads_request_response).
 * `in` is a message of his on that thread, by its number or its own id (tm-...): the Request it is in is opened by the title, or titled again
 * (request-titles.ts, the one write). The route takes one or a list, so a thread is titled in one write. All of it is
 * written or none: a call with no title, or with a number that is no message of his there, is refused in one sentence
 * that holds the call that works.
 *
 * `messages` names messages of his that go in that Request: with `in` the one that message is in, else a new one, headed by the
 * oldest of them. THE door for words no line gave a place, or that the server gave one: only the place is written (request-place.ts
 * withPlace), so no word, number, time, reply, read mark or decision moves, and one taken out again is where it was. What he
 * placed himself, in a box or by taking it out, stays, and so does one that has a title of its own.
 */
import { aboutText, asksLine } from '../../lib/card-said-places.js';
import { takenOut } from './request-apart.js';
import { requestNamed, requestsOn, withPlace, type PlacedRequest } from './request-place.js';
import { askedKey, groupOf, titledHome, titledNow, titleOwnHead, titleRequest, writeTitles } from './request-titles.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { splitRequestKey } from './thread-requests.js';
import { unansweredCount } from './thread-owed.js';
import { status5Of, type MessageStatus5 } from './thread-status5.js';
import { requestAt, requestHomes } from './thread-requests-said.js';
import { ThreadError, type OrgThread, type ThreadsFile } from './threads-model.js';

type Named = number | string;
export interface RequestCall { in: Named; title: string; about?: string }
/** The same with his messages that go in it. `in` left out: a new Request of them; `title` left out: the one it has stays. */
export interface PlaceCall { in?: Named; title?: string; about?: string; messages: Named[] }
type Call = RequestCall | PlaceCall;
const places = (c: Call): c is PlaceCall => 'messages' in c;
/** At most this many titled in one call. */
export const REQUEST_CALLS_MAX = 50;
const NO = /^#?([1-9]\d{0,8})$/u, ID = /^tm-[A-Za-z0-9-]{1,64}$/u;
const shown = (n: number | string): string => (typeof n === 'number' ? `#${n}` : n);
const FORM = '{"in":"#18","title":"<what is wanted, in a few words>","about":"<what and why, in a line>"}';
const PLACE = '{"title":"<what is wanted, in a few words>","messages":["#12","#15"]}, or {"in":"#18","messages":["#12"]} for the Request #18 is in';
const refuse = (why: string, call: string): never => { throw new ThreadError('bad_input', 400, `request: ${why}, so nothing was written: send ${call}.`); };
const said = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** The message a call names: its number, or its own id. */
function namedBy(v: unknown): Named | undefined {
  if (typeof v !== 'number' && typeof v !== 'string') return undefined;
  const text = String(v).trim(), no = NO.exec(text)?.[1];
  return no ? Number(no) : ID.test(text) ? text : undefined;
}

/** The call's `request` read, one or a list, or a refusal; null when it gives none. Pure. */
export function requestCallOf(v: unknown): Call[] | null {
  if (v === undefined || v === null) return null;
  const list = Array.isArray(v) ? v : [v];
  if (!list.length || list.length > REQUEST_CALLS_MAX) refuse(`it names ${list.length} Requests, not 1 to ${REQUEST_CALLS_MAX}`, FORM);
  return list.map((x: unknown) => {
    const { in: at, title, about, messages } = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const line = asksLine(said(title) ?? ''), more = said(about) ? { about: aboutText(said(about)!) } : {};
    if (messages !== undefined) {
      const its = Array.isArray(messages) ? messages : [messages], bad = its.find((m) => namedBy(m) === undefined);
      if (!its.length || its.length > REQUEST_CALLS_MAX) return refuse(`it names ${its.length} messages, not 1 to ${REQUEST_CALLS_MAX}`, PLACE);
      if (bad !== undefined || its.includes(undefined)) return refuse(`messages are numbers of his ("#12") or ids (tm-...), not ${JSON.stringify(bad)}`, PLACE);
      if (at !== undefined && namedBy(at) === undefined) return refuse(`in is the number of a message of his ("#18") or its id (tm-...), not ${JSON.stringify(at)}`, PLACE);
      if (at === undefined && !line) return refuse('a new Request is given no title', PLACE);
      return { ...(at === undefined ? {} : { in: namedBy(at)! }), ...(line ? { title: line } : {}), ...more, messages: [...new Set(its.map((m) => namedBy(m)!))] };
    }
    const to = namedBy(at);
    if (to === undefined) return refuse(`in is the number of a message of his ("#18") or its id (tm-...), not ${JSON.stringify(at) ?? 'left out'}`, FORM);
    if (!line) return refuse(`${shown(to)} is given no title`, FORM.replace('#18', () => shown(to)));
    return { in: to, title: line, ...more };
  });
}

/** The message of his that `n` names on the thread, or a refusal. */
function hisNamed(e: Edit, n: Named, threads: readonly OrgThread[]): Msg {
  const at = typeof n === 'number' ? requestAt(e, n) : null;
  const m = typeof n === 'string' ? e.msgs.find((x) => x.id === n && askedKey(x)) : at && !at.meant ? e.msgs.find((x) => askedKey(x) === at.key) : undefined;
  return m ?? refuse(...missing(e, n, threads));
}

/** `t` with every Request of `calls` titled, and holding the messages it is given (itself when all stands so already), or a refusal of them all. Pure. */
export function withRequestCalls(t: OrgThread, calls: readonly Call[], threads: readonly OrgThread[] = [t]): OrgThread {
  const titled = new Map<string, Named>(), placed = new Map<string, Named>();
  let now = t;
  for (const c of calls) {
    if (places(c)) { now = withMessages(now, c, placed, threads); continue; }
    const e = new Edit(now), { in: n, title, about } = c;
    const g = groupOf(e, hisNamed(e, n, threads)), before = titled.get(g.head);
    if (before !== undefined) return refuse(`${shown(before)} and ${shown(n)} are ${before === n ? 'the same message' : 'one Request'}, which has one title`, `one of them: {"in":"${shown(n)}","title":"..."}`);
    titled.set(g.head, n);
    titleRequest(e, g, { title, about });
    now = e.t;
  }
  return now;
}

/** The Request his message `id` is in; none while no agent titled it. */
const requestOf = (t: OrgThread, id: string): PlacedRequest | undefined => requestsOn(t).find((r) => r.ids.includes(id));

/** `t` with the messages `c` names in one Request. Pure. */
function withMessages(t: OrgThread, c: PlaceCall, placed: Map<string, Named>, threads: readonly OrgThread[]): OrgThread {
  const e = new Edit(t), its = c.messages.map((n) => ({ n, m: hisNamed(e, n, threads) }));
  for (const { n, m } of its) {
    if (placed.has(m.id)) return refuse(`${shown(n)} is given two places`, 'it in one of them');
    placed.set(m.id, n);
  }
  const oldest = its.reduce((a, b) => (e.msgs.indexOf(b.m) < e.msgs.indexOf(a.m) ? b : a));
  let now = c.in === undefined ? opened(t, oldest.m.id, c) : titledAt(t, c.in, c, threads);
  const id = c.in === undefined ? oldest.m.id : undefined;
  const to = id ? requestOf(now, id) : requestOn(now, c.in!, threads);
  if (!to) return refuse(`${shown(c.in!)} is in no Request yet`, `the title that opens it too: {"in":"${shown(c.in!)}","title":"...","messages":[...]}`);
  for (const { n, m } of its) {
    if (m.id === id || to.ids.includes(m.id)) continue;
    // One that has a title takes nothing else along: the messages under it are named too, or it stays.
    const own = requestOf(now, m.id);
    if (own && own.head === m.id && now.messages.some((x) => x.id !== m.id && own.ids.includes(x.id) && !its.some((y) => y.m.id === x.id || (!!askedKey(x) && askedKey(x) === askedKey(y.m))))) return refuse(`${shown(n)} opens a Request that holds more, ${JSON.stringify(own.title)}`, 'all of its messages, or the others without it');
    // Messages sent before any reply share one request number: each of them moves, or the one left behind keeps the request where it was.
    for (const x of now.messages as readonly Msg[]) if (askedKey(x) === askedKey(m) && !(x.re || x.replyTo || x.onQuestion)) now = withPlace(now, x.id, to);
  }
  const holds = requestsOn(now).find((r) => r.head === to.head), left = its.find(({ m }) => !holds?.ids.includes(m.id));
  return left ? refuse(`${shown(left.n)} stands where he put it himself (typed in a box, or taken out of that Request)`, 'the others without it') : now;
}

/** `t` with his message `id` heading a Request of its own, titled so: out of the one it was put in, where that is another's. */
function opened(t: OrgThread, id: string, w: { title?: string; about?: string }): OrgThread {
  const own = requestOf(t, id);
  // Every line of that request number comes out of the Request a pointer joined it to; an agent took it out, so a later call may move it again.
  const out = own && own.head !== id ? takenOut(t, id, false) : t;
  const e = new Edit(out), i = e.msgs.findIndex((m) => m.id === id), has = titledNow(e, groupOf(e, e.msgs[i]!));
  // Its title stands on it, not on the newest of the lines he sent before anything came back: the call says which are one.
  titleRequest(e, has?.id === id ? groupOf(e, e.msgs[i]!) : { ids: [id], times: 1, head: id }, w);
  return e.t;
}

/** The Request `n` names, by any message in it, his or the agent's. */
function requestOn(t: OrgThread, n: Named, threads: readonly OrgThread[]): PlacedRequest | undefined {
  return (typeof n === 'number' ? requestNamed(t, n) : undefined) ?? requestOf(t, hisNamed(new Edit(t), n, threads).id);
}

/** `t` with that Request titled as `w` says; with no title there, as it is. */
function titledAt(t: OrgThread, n: Named, w: { title?: string; about?: string }, threads: readonly OrgThread[]): OrgThread {
  if (!w.title && !w.about) return t;
  const to = requestOn(t, n, threads);
  if (to?.own || to?.post) return titleOwnHead(t, to.head, w) ?? t;
  const e = new Edit(t), m = to ? e.msgs.find((x) => x.id === to.head)! : hisNamed(e, n, threads);
  titleRequest(e, groupOf(e, m), w);
  return e.t;
}

/** Why number `n` is no message of his on this thread, and the call that works. */
function missing(e: Edit, n: number | string, threads: readonly OrgThread[]): [string, string] {
  const id = e.t.id, call = (no: number, on = id) => `thread_update {"id":"${on}","request":{"in":"#${no}","title":"..."}}`;
  const his = [...new Set(e.msgs.flatMap((m) => { const k = askedKey(m); return k ? [splitRequestKey(k).req] : []; }))];
  const at = typeof n === 'number' ? requestAt(e, n) : null, on = typeof n === 'number' ? requestHomes(threads).get(n) : undefined;
  if (on && on.id !== id && on.messages.some((m) => askedKey(m as never) === `#${n}`)) return [`#${n} is on ${on.id}, not on ${id}`, call(n as number, on.id)];
  if (!his.length) return [`${id} holds no numbered message of his, so ${shown(n)} is none`, `it on the thread his message is on`];
  // The place of a message of his on the card, taken for its number: the call that titles that one.
  if (at?.meant) return [`#${n} is no message of his on ${id} by its number, but the place there of his message in #${splitRequestKey(at.key).req}`, call(splitRequestKey(at.key).req)];
  return [`${shown(n)} is no message of his on ${id} (his there: ${his.map((x) => `#${x}`).join(', ')})`, call(his[his.length - 1]!)];
}

const step = (calls: readonly Call[]) => (home: OrgThread, read: ThreadsFile): ReadonlyMap<OrgThread, OrgThread> => {
  const to = withRequestCalls(home, calls, read.threads);
  return new Map(to === home ? [] : [[home, to]]);
};

/** Refuses what the write would, before anything of the call is written. */
export async function checkRequestCalls(taskId: string, threadId: string, calls: readonly Call[]): Promise<void> {
  const file = await (await import('./threads-store.js')).readThreads(taskId);
  step(calls)(titledHome(file, taskId, threadId), file);
}

/** The Requests of `calls` titled on thread `threadId` of `taskId`; answers the thread as stored. */
export async function writeRequestCalls(taskId: string, threadId: string, calls: readonly Call[]): Promise<OrgThread> {
  const id = await writeTitles(taskId, threadId, step(calls));
  return titledHome(await (await import('./threads-store.js')).readThreads(taskId), taskId, id);
}

/** A card counted for the one who places its messages: his in no Request, its Requests, the messages still his to read or decide, and his that wait for an answer. */
export interface RequestCount { loose: number; requests: number; to_decide: number; to_read: number; unanswered: number }
export function requestCount(t: OrgThread, now = Date.now()): RequestCount {
  const held = new Set(requestsOn(t).flatMap((r) => r.ids)), status5 = status5Of(t, now);
  const loose = (t.messages as readonly Msg[]).filter((m) => askedKey(m) && !held.has(m.id) && !(m as { asksNothing?: unknown }).asksNothing);
  const are = (s: MessageStatus5): number => Object.values(status5.messages).filter((x) => x === s).length;
  return { loose: loose.length, requests: requestsOn(t).length, to_decide: are('decide'), to_read: are('read'), unanswered: unansweredCount({ ...t, status5 }) };
}

/** What `calls` would make of the thread, counted before and after; nothing is written. */
export async function tryRequestCalls(taskId: string, threadId: string, calls: readonly Call[]): Promise<{ before: RequestCount; after: RequestCount }> {
  const file = await (await import('./threads-store.js')).readThreads(taskId), home = titledHome(file, taskId, threadId);
  return { before: requestCount(home), after: requestCount(withRequestCalls(home, calls, file.threads)) };
}

/** What the call did, a sentence for each Request. Pure. */
export const requestDone = (calls: readonly Call[]): string[] => calls.map((c) => {
  if (!places(c)) return `The Request of ${shown(c.in)} is titled "${c.title}".`;
  const its = c.messages.map(shown).join(', ');
  return `${its} ${c.messages.length > 1 ? 'are' : 'is'} in ${c.in === undefined ? `a Request of ${c.messages.length > 1 ? 'their' : 'its'} own` : `the Request of ${shown(c.in)}`}${c.title ? `, titled "${c.title}"` : ''}.`;
});
