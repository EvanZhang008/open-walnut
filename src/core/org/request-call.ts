/**
 * The Request a call titles: thread_update `request` {"in":"#18","title":"...","about":"..."} (threads_request_response).
 * `in` is a message of his on that thread, by its number or its own id (tm-...): the Request it is in is opened by the title, or titled again
 * (request-titles.ts, the one write). The route takes one or a list, so a thread is titled in one write. All of it is
 * written or none: a call with no title, or with a number that is no message of his there, is refused in one sentence
 * that holds the call that works.
 */
import { aboutText, asksLine } from '../../lib/card-said-places.js';
import { askedKey, groupOf, titledHome, titleRequest, writeTitles } from './request-titles.js';
import { Edit } from './thread-requests-edit.js';
import { splitRequestKey } from './thread-requests.js';
import { requestAt, requestHomes } from './thread-requests-said.js';
import { ThreadError, type OrgThread, type ThreadsFile } from './threads-model.js';

export interface RequestCall { in: number | string; title: string; about?: string }
/** At most this many titled in one call. */
export const REQUEST_CALLS_MAX = 50;
const NO = /^#?([1-9]\d{0,8})$/u, ID = /^tm-[A-Za-z0-9-]{1,64}$/u;
const shown = (n: number | string): string => (typeof n === 'number' ? `#${n}` : n);
const FORM = '{"in":"#18","title":"<what is wanted, in a few words>","about":"<what and why, in a line>"}';
const refuse = (why: string, call: string): never => { throw new ThreadError('bad_input', 400, `request: ${why}, so nothing was written: send ${call}.`); };
const said = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** The call's `request` read, one or a list, or a refusal; null when it gives none. Pure. */
export function requestCallOf(v: unknown): RequestCall[] | null {
  if (v === undefined || v === null) return null;
  const list = Array.isArray(v) ? v : [v];
  if (!list.length || list.length > REQUEST_CALLS_MAX) refuse(`it names ${list.length} Requests, not 1 to ${REQUEST_CALLS_MAX}`, FORM);
  return list.map((x: unknown) => {
    const { in: at, title, about } = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const no = typeof at === 'number' || typeof at === 'string' ? NO.exec(String(at).trim())?.[1] : undefined;
    const id = typeof at === 'string' && ID.test(at.trim()) ? at.trim() : undefined, given = id ?? `#${no}`;
    if (!no && !id) return refuse(`in is the number of a message of his ("#18") or its id (tm-...), not ${JSON.stringify(at) ?? 'left out'}`, FORM);
    const line = asksLine(said(title) ?? '');
    if (!line) return refuse(`${given} is given no title`, FORM.replace('#18', () => given));
    return { in: id ?? Number(no), title: line, ...(said(about) ? { about: aboutText(said(about)!) } : {}) };
  });
}

/** `t` with every Request of `calls` titled (itself when each stands so already), or a refusal of them all. Pure. */
export function withRequestCalls(t: OrgThread, calls: readonly RequestCall[], threads: readonly OrgThread[] = [t]): OrgThread {
  const e = new Edit(t), titled = new Map<string, number | string>();
  for (const { in: n, title, about } of calls) {
    const at = typeof n === 'number' ? requestAt(e, n) : null;
    const m = typeof n === 'string' ? e.msgs.find((x) => x.id === n && askedKey(x)) : at && !at.meant ? e.msgs.find((x) => askedKey(x) === at.key) : undefined;
    if (!m) return refuse(...missing(e, n, threads));
    const g = groupOf(e, m), before = titled.get(g.head);
    if (before !== undefined) return refuse(`${shown(before)} and ${shown(n)} are ${before === n ? 'the same message' : 'one Request'}, which has one title`, `one of them: {"in":"${shown(n)}","title":"..."}`);
    titled.set(g.head, n);
    titleRequest(e, g, { title, about });
  }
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

const step = (calls: readonly RequestCall[]) => (home: OrgThread, read: ThreadsFile): ReadonlyMap<OrgThread, OrgThread> => {
  const to = withRequestCalls(home, calls, read.threads);
  return new Map(to === home ? [] : [[home, to]]);
};

/** Refuses what the write would, before anything of the call is written. */
export async function checkRequestCalls(taskId: string, threadId: string, calls: readonly RequestCall[]): Promise<void> {
  const file = await (await import('./threads-store.js')).readThreads(taskId);
  step(calls)(titledHome(file, taskId, threadId), file);
}

/** The Requests of `calls` titled on thread `threadId` of `taskId`; answers the thread as stored. */
export async function writeRequestCalls(taskId: string, threadId: string, calls: readonly RequestCall[]): Promise<OrgThread> {
  const id = await writeTitles(taskId, threadId, step(calls));
  return titledHome(await (await import('./threads-store.js')).readThreads(taskId), taskId, id);
}

/** What the call did, a sentence for each Request. Pure. */
export const requestDone = (calls: readonly RequestCall[]): string[] => calls.map((c) => `The Request of #${c.in} is titled "${c.title}".`);
