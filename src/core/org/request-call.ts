/**
 * The Request a call titles: thread_update `request` {"in":"#18","title":"...","about":"..."} (threads_request_response).
 * `in` is a message of his on that thread, by its number or its own id (tm-...): the Request it is in is opened by the title, or titled again
 * (request-titles.ts, the one write). The route takes one or a list, so a thread is titled in one write. It is taken as far as it goes, and
 * what could not be is told with why. Refused whole, in one sentence that holds the call that works: one that is not of this form, a new
 * Request with no title, and one of which nothing can be done.
 *
 * `messages` names messages of his that go in that Request: with `in` the one that message is in, else a new one, headed by the
 * oldest of them. THE door for words no line gave a place, or that the server gave one: only the place is written (`sameAs`), so no
 * word, number, time, reply, read mark or decision moves. It places those it names, each with the agent's answers under it, and every
 * other message stays where it was (othersKept); the few that have no place of their own go along and are named (cameAlong). What he took
 * out of a Request himself does not go back in it (request-place.ts tookOut), and one that has a title of its own takes no others along.
 */
import { aboutText, asksLine } from '../../lib/card-said-places.js';
import { takenOut } from './request-apart.js';
import { putAt, requestNamed, requestsOn, tookOut, type PlacedRequest } from './request-place.js';
import { answeredAsk, saidAgain } from './same-question.js';
import { waitsAsBefore } from './unnamed-answer.js';
import { askedKey, groupOf, titledHome, titledNow, titleOwnHead, titleRequest, writeTitles } from './request-titles.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { requestKey, requestOn as placeOn, splitRequestKey } from './thread-requests.js';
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
const NO = /^#?([1-9]\d{0,8})$/u, ID = /^(?:tm|rp)-[A-Za-z0-9-]{1,64}$/u;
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

/** The message of his that `n` names: by its id, or its number; his pick has none of a request, so it is named by its place on the card. */
function hisAt(e: Edit, n: Named): Msg | undefined {
  if (typeof n === 'string') return e.msgs.find((x) => x.id === n);
  const at = requestAt(e, n);
  return at && !at.meant ? e.msgs.find((x) => askedKey(x) === at.key) : e.msgs.find((x) => x.n === n && !!x.reactsTo);
}

/** One of the messages a call names that it cannot place, and why; or one that went along with them. */
export interface PlaceNote { message: string; why: string }
/** A call none of whose messages can be placed. */
export class PlaceRefused extends ThreadError {
  constructor(public notes: readonly PlaceNote[], call: string) { super('bad_input', 400, `request: ${notes.map((x) => x.why).join('; ')}, so nothing was written: send ${call}.`); }
}

/** `t` with every Request of `calls` titled, and holding the messages it is given (itself when all stands so already), as far as they can be; a refusal where nothing can. Pure. */
export const withRequestCalls = (t: OrgThread, calls: readonly Call[], threads: readonly OrgThread[] = [t]): OrgThread => calledOn(t, calls, threads).thread;

/** What one call of a list did: the messages in its Request now that it did not name and that were not there, and what of it was not taken. */
export interface CallDone { /** The messages it names that are in it now, as named. */ its: Named[]; also: PlaceNote[]; refused: Array<Partial<PlaceNote> & { why: string }>; /** Nothing of it was. */ none?: true }

/**
 * The same, with what each call did. Each is taken as far as it goes and what was not is told, so nobody writes it all again; refused only where
 * nothing of any is. Who waits for an answer stays as it was.
 */
function calledOn(t: OrgThread, calls: readonly Call[], threads: readonly OrgThread[]): { thread: OrgThread; done: CallDone[] } {
  const titled = new Map<string, Named>(), placed = new Map<string, Named>(), done: CallDone[] = [], errs: ThreadError[] = [];
  let now = t;
  for (const c of calls) {
    try {
      const was = now, to = places(c) ? withMessages(now, c, placed, threads) : { thread: withTitle(now, c, titled, threads), its: [c.in], refused: [] };
      now = to.thread;
      done.push({ its: to.its, also: cameAlong(was, now, to.its, places(c) && c.in !== undefined ? c.in : to.its[0]!), refused: to.refused });
    } catch (err) {
      if (!(err instanceof ThreadError)) throw err;
      errs.push(err);
      done.push({ its: [], also: [], refused: err instanceof PlaceRefused ? [...err.notes] : [{ why: err.message }], none: true });
    }
  }
  if (errs.length && errs.length === calls.length) throw errs.length === 1 ? errs[0]! : new ThreadError('bad_input', 400, errs.map((x) => x.message).join(' '));
  return { thread: now === t ? t : waitsAsBefore(t as never, now as never, new Date().toISOString()) as never, done };
}

function withTitle(t: OrgThread, c: RequestCall, titled: Map<string, Named>, threads: readonly OrgThread[]): OrgThread {
  const e = new Edit(t), m = hisAt(e, c.in), to = m ? undefined : requestOn(t, c.in);
  if (!m && !to) refuse(...missing(e, c.in, threads));
  const g = m && groupOf(e, m), head = g?.head ?? to!.head, before = titled.get(head);
  if (before !== undefined) return refuse(`${shown(before)} and ${shown(c.in)} are ${before === c.in ? 'the same message' : 'one Request'}, which has one title`, `one of them: {"in":"${shown(c.in)}","title":"..."}`);
  titled.set(head, c.in);
  if (!g) return titledAt(t, to!, c);
  titleRequest(e, g, c);
  // A pick with a title is a Request of its own: a line that leaned through it on the next one stays there.
  return othersKept(t, e.t, (x) => g.ids.includes(x.id) || isOne(x, m!));
}

/** The Request his message `id` is in; none while no agent titled it. */
const requestOf = (t: OrgThread, id: string): PlacedRequest | undefined => requestsOn(t).find((r) => r.ids.includes(id));
/** The number of an ordinary message of his, for each of those that share it; the id of another. */
const calledAs = (m: Msg): string => (askedKey(m) ? shown(m.req!) : m.id);
/** Whether `x` is `m`, or a line of the same number: he sent both before anything came back, and one number takes one answer. */
const isOne = (x: Msg, m: Msg): boolean => x.id === m.id || (!!askedKey(x) && askedKey(x) === askedKey(m));

/** `t` with the messages `c` names in one Request, and every other where it was: those it placed (`its`), and those it could not. `placed`: what the calls before it placed. Pure. */
function withMessages(t: OrgThread, c: PlaceCall, placed: Map<string, Named>, threads: readonly OrgThread[]): { thread: OrgThread; its: Named[]; refused: PlaceNote[] } {
  const e = new Edit(t), refused: PlaceNote[] = [], its = new Map<Msg, Named>(), no = (n: Named, why: string) => { refused.push({ message: shown(n), why }); };
  // Words of his in no Request yet, named by `in`: with a title they are the first of those that go in a new one.
  const at = c.in === undefined ? undefined : requestOn(t, c.in), opens = c.in !== undefined && !at ? hisAt(e, c.in) : undefined;
  if (c.in !== undefined && !at && !opens) refuse(...missing(e, c.in, threads));
  if (opens && !c.title) refuse(`${shown(c.in!)} is in no Request yet`, `the title that opens it too: {"in":"${shown(c.in!)}","title":"...","messages":[...]}`);
  for (const n of opens ? [...new Set([c.in!, ...c.messages])] : c.messages) {
    // By the first line of its number, which stands for them all.
    const at = hisAt(e, n), m = at && e.msgs.find((x) => isOne(x, at));
    if (!m) no(n, missing(e, n, threads)[0]);
    else if (placed.has(m.id)) no(n, `${shown(n)} is given two places`);
    else if (m.req === undefined && !m.reactsTo) no(n, `${shown(n)} has no number yet: it is still on its way`);
    else if (!its.has(m)) its.set(m, n);
  }
  const first = at ? undefined : opens ?? [...its.keys()].sort((a, b) => e.msgs.indexOf(a) - e.msgs.indexOf(b))[0], named = (x: Msg): boolean => [...its.keys()].some((m) => isOne(x, m));
  // The Request they go in, where there is one: what heads a new one may have a title already.
  const had = first && requestOf(t, first.id), into = at ?? (had?.head === first?.id ? had : undefined);
  const why = (m: Msg): string | undefined => {
    const own = requestOf(t, m.id);
    if (m === first || (own && own.head === into?.head)) return undefined;
    if (e.msgs.some((x) => isOne(x, m) && !!x.apartFrom && (x.apartFrom === first?.id || (into && tookOut(x, into))))) return 'stands where he put it himself: he took it out of that Request';
    // One that has a title takes nothing else along: the messages under it are named too, or it stays.
    return own?.head === m.id && e.msgs.some((x) => own.ids.includes(x.id) && !named(x) && !rides(x)) ? `opens a Request that holds more, ${JSON.stringify(own.title)}: name all of its messages, or give it a title that fits all it holds` : undefined;
  };
  // Asked again after each that stays: a Request it is in may hold more than the ones that go.
  for (let m; (m = [...its.keys()].find(why));) { const n = its.get(m)!; no(n, `${shown(n)} ${why(m)}`); its.delete(m); }
  if (![...its.values()].some((n) => c.messages.includes(n))) throw new PlaceRefused(refused, refused.length === 1 && !hisAt(e, c.messages[0]!) ? missing(e, c.messages[0]!, threads)[1] : 'messages of his that can go there');
  let now = first ? opened(titleStays(t, first, named), first.id, c) : titledAt(t, at!, c);
  const to = first ? requestOf(now, first.id)! : at!, there = new Set(into?.ids);
  for (const m of its.keys()) if (m !== first && !there.has(m.id)) {
    now = takenOut(titleStays(now, m, named), m.id, false);
    for (const x of now.messages as readonly Msg[]) if (isOne(x, m)) now = putAt(now, x.id, to.head);
  }
  now = othersKept(t, now, named);
  const holds = requestsOn(now).find((r) => r.head === to.head);
  for (const [m, n] of its) if (holds?.ids.includes(m.id)) placed.set(m.id, n); else { no(n, `${shown(n)} cannot stand in that Request`); its.delete(m); }
  // By the message, however it is called: one named twice is placed once, or refused once.
  const went = (n: Named): boolean => { const m = hisAt(e, n); return !!m && [...its.keys()].some((x) => isOne(x, m)); };
  return { thread: now, its: (opens ? [c.in!, ...c.messages] : c.messages).filter(went), refused };
}

/** `t` with the title of the Request `m` leaves on what heads it, where it stood on `m` and others stay there: they are in that Request still. Pure. */
function titleStays(t: OrgThread, m: Msg, named: (x: Msg) => boolean): OrgThread {
  const r = requestOf(t, m.id), e = new Edit(t), i = e.msgs.findIndex((x) => x.id === r?.head);
  if (!r || i < 0 || r.head === m.id || !e.msgs.some((x) => r.ids.includes(x.id) && !named(x) && !rides(x))) return t;
  const on = titledNow(e, groupOf(e, { id: r.head }));
  if (!on || on.id === r.head || !isOne(on, m)) return t;
  e.setMessage(i, { asks: on.asks, asksAbout: on.asksAbout });
  e.setMessage(e.msgs.findIndex((x) => x.id === on.id), { asks: undefined, asksAbout: undefined });
  return e.t;
}

/** It has no place of its own: his pick, and one that asks nothing, stand where the message they answer or follow stands (request-groups.ts). */
const rides = (m: Msg): boolean => !askedKey(m) || !!m.asksNothing;

/**
 * `now` with each message of his that `named` does not take in the Request it was in on `t`, or in none: an unanswered line leans on the
 * next one, and one typed in another's box is joined to it, so they went where that one went. Pure.
 */
function othersKept(t: OrgThread, now: OrgThread, named: (m: Msg) => boolean): OrgThread {
  const all = (x: OrgThread) => { const rs = requestsOn(x); return (id: string) => rs.find((r) => r.ids.includes(id))?.head; };
  const others = (t.messages as readonly Msg[]).filter((m) => !named(m) && !rides(m)), was = all(t);
  // The last of a run first: those before it lean on it, and stay with it. Each is put once.
  for (let left = others.length; left > 0; left--) {
    const is = all(now), m = [...others].reverse().find((x) => is(x.id) !== was(x.id));
    if (!m) break;
    now = putAt(now, m.id, was(m.id) ?? m.id, saidAgain(now.messages as never, m as never));
  }
  return now;
}

/** The messages in the Request of `n` on `now` that were not in it on `was` and that `its` does not name, each with why. Pure. */
function cameAlong(was: OrgThread, now: OrgThread, its: readonly Named[], n: Named): PlaceNote[] {
  const e = new Edit(was), named = its.flatMap((x) => hisAt(e, x) ?? []), to = requestOn(now, n), before = new Set(to && requestsOn(was).find((r) => r.head === to.head)?.ids);
  // Two lines of one number are both named by it, and one alone by its id.
  const said = (m: Msg): boolean => named.some((x) => x.id === m.id || (isOne(x, m) && its.includes(m.req!)));
  return (now.messages as readonly Msg[]).filter((m) => to?.ids.includes(m.id) && !before.has(m.id) && !said(m)).map((m) => {
    const one = named.find((x) => isOne(x, m));
    return { message: one ? m.id : calledAs(m), why: one ? `it shares the number ${shown(m.req!)} with ${one.id}, sent before anything came back` : m.asksNothing ? 'it asks nothing, so it stands with the message before it' : m.reactsTo ? 'it is his answer to a question asked there' : 'it stood in one box with it' };
  });
}

/** `t` with his message `id` heading a Request of its own, titled so: out of the one it was put in, where that is another's. */
function opened(t: OrgThread, id: string, w: { title?: string; about?: string }): OrgThread {
  // Every line of that request number comes out of the Request a pointer joined it to; an agent took it out, so a later call may move it again.
  const own = requestOf(t, id), e = new Edit(own?.head === id ? t : takenOut(t, id, false));
  // Its title stands on it, not on the newest of the lines he sent before anything came back: the call says which are one.
  titleRequest(e, own?.head === id ? groupOf(e, { id }) : { ids: [id], times: 1, head: id }, w);
  return e.t;
}

/** The Request `n` names, by any message in it, his or the agent's, the first post by its number or its id too. */
function requestOn(t: OrgThread, n: Named): PlacedRequest | undefined {
  const his = hisAt(new Edit(t), n), own = his && requestOf(t, his.id);
  if (own || typeof n === 'number') return own ?? requestNamed(t, n as number);
  const under = (t.messages as readonly Msg[]).find((m) => m.replies?.some((r) => r.id === n));
  return requestsOn(t).find((r) => r.head === n || r.ids.includes(n)) ?? (under && requestOf(t, under.id));
}

/** `t` with Request `to` titled as `w` says; with no title there, as it is. */
function titledAt(t: OrgThread, to: PlacedRequest, w: { title?: string; about?: string }): OrgThread {
  if (!w.title && !w.about) return t;
  if (to.own || to.post) return titleOwnHead(t, to.head, w) ?? t;
  const e = new Edit(t);
  titleRequest(e, groupOf(e, { id: to.head }), w);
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

/** Refuses what the write would, before anything of the call is written; what each call does. */
export async function checkRequestCalls(taskId: string, threadId: string, calls: readonly Call[]): Promise<CallDone[]> {
  const file = await (await import('./threads-store.js')).readThreads(taskId);
  return calledOn(titledHome(file, taskId, threadId), calls, file.threads).done;
}

/**
 * The numbers of his that a reply sent with `calls` answers, as words above request="#57" do: the message `in` names, or, where that is the
 * agent's own, the newest of his in its Request (its first post's number where he wrote none). None where they name several Requests, or one no
 * number names: such a reply answers no message of his. Undefined: no call has `in`, and the reply names nothing. Pure.
 */
export function replyPlace(t: OrgThread, calls: readonly Call[]): number[] | undefined {
  const named = calls.flatMap((c) => (c.in === undefined ? [] : [c.in]));
  if (!named.length) return undefined;
  const e = new Edit(t), of = new Set(named.map((n) => requestOn(t, n)?.head));
  if (of.size > 1) return [];
  const to = hisAt(e, named[0]!) ?? (requestOn(t, named[0]!)?.ids ?? []).flatMap((id) => e.msgs.find((m) => m.id === id && m.req !== undefined) ?? []).at(-1);
  const on = to ? placeOn(to) : requestOn(t, named[0]!)?.post && t.opener?.req !== undefined ? { req: t.opener.req, reqNode: t.opener.reqNode } : null;
  // A number two nodes gave names the other's message: the reply is put under none on a guess.
  return on && requestAt(e, on.req)?.key === requestKey(on.req, on.reqNode) ? [on.req] : [];
}
/** The same for a thread as it is stored. */
export async function replyPlaceOn(taskId: string, threadId: string, calls: readonly Call[]): Promise<number[] | undefined> {
  return replyPlace(titledHome(await (await import('./threads-store.js')).readThreads(taskId), taskId, threadId), calls);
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
  const loose = (t.messages as readonly Msg[]).filter((m) => (askedKey(m) || answeredAsk(m)) && !held.has(m.id) && !(m as { asksNothing?: unknown }).asksNothing);
  const are = (s: MessageStatus5): number => Object.values(status5.messages).filter((x) => x === s).length;
  return { loose: loose.length, requests: requestsOn(t).length, to_decide: are('decide'), to_read: are('read'), unanswered: unansweredCount({ ...t, status5 }) };
}

/** The card before and after, and by the place of each call in the list (from 1) what goes along and what was refused. */
export interface TriedCalls { before: RequestCount; after: RequestCount; also: Array<PlaceNote & { group: number }>; refused: Array<{ group: number; message?: string; why: string }> }
const told = (done: readonly CallDone[], group: (i: number) => number): Pick<TriedCalls, 'also' | 'refused'> =>
  ({ also: done.flatMap((d, i) => d.also.map((x) => ({ group: group(i), ...x }))), refused: done.flatMap((d, i) => d.refused.map((x) => ({ group: group(i), ...x }))) });

/** What `calls` would make of the thread, counted before and after; nothing is written. */
export async function tryRequestCalls(taskId: string, threadId: string, calls: readonly Call[]): Promise<TriedCalls> {
  const file = await (await import('./threads-store.js')).readThreads(taskId), home = titledHome(file, taskId, threadId), to = calledOn(home, calls, file.threads);
  return { before: requestCount(home), after: requestCount(to.thread), ...told(to.done, (i) => i + 1) };
}

/** The same for several `request`s, each as a call of its own after the one before it: what would be refused is left out, and told. */
export async function tryRequestGroups(taskId: string, threadId: string, groups: readonly unknown[]): Promise<TriedCalls> {
  if (!groups.length || groups.length > REQUEST_CALLS_MAX) refuse(`requests names ${groups.length} Requests, not 1 to ${REQUEST_CALLS_MAX}`, `a list of them: [${PLACE.split(', or')[0]}]`);
  const file = await (await import('./threads-store.js')).readThreads(taskId), home = titledHome(file, taskId, threadId), also: TriedCalls['also'] = [], refused: TriedCalls['refused'] = [];
  let now = home;
  groups.forEach((g, i) => {
    const group = i + 1;
    try {
      const to = calledOn(now, requestCallOf(g) ?? requestCallOf([g])!, file.threads);
      now = to.thread;
      const said = told(to.done, () => group);
      also.push(...said.also); refused.push(...said.refused);
    } catch (err) {
      if (!(err instanceof ThreadError)) throw err;
      refused.push(...(err instanceof PlaceRefused ? err.notes.map((x) => ({ group, ...x })) : [{ group, why: err.message }]));
    }
  });
  return { before: requestCount(home), after: requestCount(now), also, refused };
}

/** What the calls did, a sentence for each Request, with the messages that went along and those that could not be placed (`done`). Pure. */
export const requestDone = (calls: readonly Call[], done: readonly CallDone[] = []): string[] => calls.map((c, i) => {
  const { its: placed, also = [], refused = [], none } = done[i] ?? {}, not = refused.map((x) => x.why).join('; ');
  if (none) return `Not done: ${not.replace(/^request: |\.$/gu, '').replace(', so nothing was written: send', '; send')}.`;
  const more = `${also.length ? ` With ${also.length > 1 ? 'them' : 'it'}: ${also.map((x) => `${x.message} (${x.why})`).join(', ')}.` : ''}${not ? ` Not placed: ${not}.` : ''}`;
  if (!places(c)) return `The Request of ${shown(c.in)} is titled "${c.title}".${more}`;
  const names = c.messages.filter((n) => !placed || placed.includes(n)).map(shown), its = names.join(', ');
  return `${its} ${names.length > 1 ? 'are' : 'is'} in ${c.in === undefined ? `a Request of ${names.length > 1 ? 'their' : 'its'} own` : `the Request of ${shown(c.in)}`}${c.title ? `, titled "${c.title}"` : ''}.${more}`;
});
