/**
 * The Request a call titles: thread_update `request` {"in":"#18","title":"...","about":"..."} (threads_request_response).
 * `in` is a message of his on that thread, by its number: the Request it is in is opened by the title, or titled again
 * (request-titles.ts, the one write). The route takes one or a list, so a thread is titled in one write. All of it is
 * written or none: a call with no title, or with a number that is no message of his there, is refused in one sentence
 * that holds the call that works.
 */
import { aboutText, asksLine } from '../../lib/card-said-places.js';
import { askedKey, groupOf, titledHome, titleRequest, writeTitles } from './request-titles.js';
import { Edit } from './thread-requests-edit.js';
import { splitRequestKey } from './thread-requests.js';
import { keyOf, requestHomes } from './thread-requests-said.js';
import { ThreadError, type OrgThread, type ThreadsFile } from './threads-model.js';

export interface RequestCall { in: number; title: string; about?: string }
/** At most this many titled in one call. */
export const REQUEST_CALLS_MAX = 50;
const NO = /^#?([1-9]\d{0,8})$/u;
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
    if (!no) return refuse(`in is the number of a message of his ("#18"), not ${JSON.stringify(at) ?? 'left out'}`, FORM);
    const line = asksLine(said(title) ?? '');
    if (!line) return refuse(`#${no} is given no title`, FORM.replace('#18', () => `#${no}`));
    return { in: Number(no), title: line, ...(said(about) ? { about: aboutText(said(about)!) } : {}) };
  });
}

/** `t` with every Request of `calls` titled (itself when each stands so already), or a refusal of them all. Pure. */
export function withRequestCalls(t: OrgThread, calls: readonly RequestCall[], threads: readonly OrgThread[] = [t]): OrgThread {
  const e = new Edit(t), titled = new Map<string, number>();
  for (const { in: n, title, about } of calls) {
    const key = keyOf(e, n), m = key ? e.msgs.find((x) => askedKey(x) === key) : undefined;
    if (!m) return refuse(...missing(e, n, threads));
    const g = groupOf(e, m), before = titled.get(g.head);
    if (before !== undefined) return refuse(`#${before} and #${n} are ${before === n ? 'the same message' : 'one Request'}, which has one title`, `one of them: {"in":"#${n}","title":"..."}`);
    titled.set(g.head, n);
    titleRequest(e, g, { title, about });
  }
  return e.t;
}

/** Why number `n` is no message of his on this thread, and the call that works. */
function missing(e: Edit, n: number, threads: readonly OrgThread[]): [string, string] {
  const id = e.t.id, call = (no: number, on = id) => `thread_update {"id":"${on}","request":{"in":"#${no}","title":"..."}}`;
  const his = [...new Set(e.msgs.flatMap((m) => { const k = askedKey(m); return k ? [splitRequestKey(k).req] : []; }))];
  const on = requestHomes(threads).get(n);
  if (on && on.id !== id && on.messages.some((m) => askedKey(m as never) === `#${n}`)) return [`#${n} is on ${on.id}, not on ${id}`, call(n, on.id)];
  if (!his.length) return [`${id} holds no numbered message of his, so #${n} is none`, `it on the thread his message is on`];
  return [`#${n} is no message of his on ${id} (his there: ${his.map((x) => `#${x}`).join(', ')})`, call(his[his.length - 1]!)];
}

const step = (calls: readonly RequestCall[]) => (home: OrgThread, read: ThreadsFile): ReadonlyMap<OrgThread, OrgThread> => {
  const to = withRequestCalls(home, calls, read.threads);
  return new Map(to === home ? [] : [[home, to]]);
};

/** What a closed thread's refusal goes on with: a title goes on an open one, so the call opens it too. */
const whenClosed = (id: string, calls: readonly RequestCall[]): string => `, so nothing was written: send thread_update {"id":"${id}","reopen":true,"request":{"in":"#${calls[0]?.in ?? 18}","title":"..."}}`;

/** Refuses what the write would, before anything of the call is written. */
export async function checkRequestCalls(taskId: string, threadId: string, calls: readonly RequestCall[], closedToo = false): Promise<void> {
  const file = await (await import('./threads-store.js')).readThreads(taskId);
  step(calls)(titledHome(file, taskId, threadId, closedToo, whenClosed(threadId, calls)), file);
}

/** The Requests of `calls` titled on thread `threadId` of `taskId`; answers the thread as stored. */
export async function writeRequestCalls(taskId: string, threadId: string, calls: readonly RequestCall[], closedToo = false): Promise<OrgThread> {
  const id = await writeTitles(taskId, threadId, step(calls), { closedToo, whenClosed: whenClosed(threadId, calls) });
  return titledHome(await (await import('./threads-store.js')).readThreads(taskId), taskId, id, true);
}

/** What the call did, a sentence for each Request. Pure. */
export const requestDone = (calls: readonly RequestCall[]): string[] => calls.map((c) => `The Request of #${c.in} is titled "${c.title}".`);
