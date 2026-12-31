/**
 * A question joined to an earlier one that asks something else, taken apart again, and put back
 * (experiment threads_request_response). The agent says which of his messages ask one question
 * (request-words-write.ts); when it joined two that are not, he takes the later one out in its card's menu,
 * or an agent does as he says so (the card line's same=""). It becomes a Request of its own on the same
 * thread: his words, its number and its answers stay where they are, only the pointer goes, and where it
 * pointed is kept (`apartFrom`), so "back" puts it exactly where it was. Pure but for the write.
 */
import { headsOf, saidAgain } from './same-question.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { isPointerThread, requestKey } from './thread-requests.js';
import { ThreadError, type OrgThread } from './threads-model.js';

export type Within = 'apart' | 'back';

const keyIn = (m: Msg): string | null => (m.req === undefined || m.reactsTo ? null : requestKey(m.req, m.reqNode));

/** `t` with the question of message `id` a Request of its own (`apart`), or joined again where it was (`back`). Itself when it stands so already. Pure. */
export function withinThread(t: OrgThread, id: string, how: Within): OrgThread {
  if (t.closed) throw new ThreadError('thread_closed', 409, `Thread ${t.id} is closed.`);
  const e = new Edit(t);
  const key = keyIn(e.msgs.find((m) => m.id === id) ?? ({} as Msg));
  if (!key) throw new ThreadError('no_message', 404, `${id} is no question of his on ${t.id}.`);
  const own = e.msgs.flatMap((m, i) => (keyIn(m) === key ? [{ m, i }] : []));
  if (how === 'back') {
    const was = own.find(({ m }) => m.apartFrom), to = was?.m.apartFrom, at = to && (headsOf(e.msgs).get(to) ?? to);
    // Where it was may stand in its own Request now (put there since): back would join the two to each other.
    if (was && !own.some(({ m }) => (m.sameAs && m.sameAs !== m.id) || m.id === at) && e.msgs.some((m) => m.id === to)) e.setMessage(was.i, { sameAs: to, apartFrom: undefined });
    return e.t;
  }
  if (joinedIn(own)) return takenOut(t, id);
  if (headsOf(e.msgs).has(id)) throw new ThreadError('first_request', 409, `${id} asked it first: take the later one out instead.`);
  return t;
}

const joinedIn = (own: ReadonlyArray<{ m: Msg; i: number }>): { m: Msg; i: number } | undefined => own.find(({ m }) => m.sameAs && m.sameAs !== m.id);

/**
 * `t` with message `id`, which a pointer put in another's Request, out of it with every line of its request number. `his`: he took it
 * out, so where it was is kept for "back" and nothing placed later moves it; what an agent took out keeps nothing, so it can move it again.
 * What pointed at it stays behind, together: where it pointed itself, else with the first of them. Pure.
 */
export function takenOut(t: OrgThread, id: string, his = true): OrgThread {
  const e = new Edit(t), key = keyIn(e.msgs.find((m) => m.id === id) ?? ({} as Msg)), own = key ? e.msgs.flatMap((m, i) => (keyIn(m) === key ? [{ m, i }] : [])) : [];
  const joined = own.filter(({ m }) => m.sameAs), ids = new Set(own.map(({ m }) => m.id));
  // Those joined through it. One that asks nothing is a line of the message it stands on, wherever that goes (request-groups.ts linesOf).
  const through = e.msgs.flatMap((m, i) => (m.sameAs && ids.has(m.sameAs) && !ids.has(m.id) && !m.asksNothing ? [{ m, i }] : []));
  // The last pointer of a request number speaks for it (headsOf).
  const last = joined[joined.length - 1], to = last?.m.sameAs ?? through.find(({ m }) => keyIn(m))?.m.id;
  // Only the place: what he asked again stays said as it was (saidAgain).
  const said = through.map(({ m }) => [...saidAgain(e.msgs, m)]);
  through.forEach(({ i }, j) => e.setMessage(i, { sameAs: to, asksAgain: said[j]! }));
  for (const j of joined) e.setMessage(j.i, j === last && his ? { sameAs: undefined, apartFrom: to } : { sameAs: undefined });
  return e.t;
}

/** The same, written on `taskId`'s thread; answers the thread as it stands now. */
export async function writeWithinThread(taskId: string, threadId: string, message: string, how: Within): Promise<OrgThread> {
  const { writeThreadsFor } = await import('./threads-store.js');
  return writeThreadsFor(taskId, (cur) => {
    const t = cur.threads.find((x) => x.id === threadId && !isPointerThread(x));
    if (!t) throw new ThreadError('no_thread', 404, `No thread ${threadId} on ${taskId}.`);
    const out = withinThread(t, message, how);
    return out === t ? { file: cur, out } : { file: { ...cur, threads: cur.threads.map((x) => (x === t ? out : x)) }, out, changed: { kind: 'updated' as const, threadId } };
  });
}
