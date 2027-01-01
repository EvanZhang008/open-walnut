/**
 * The cards a call names by their id, for as long as it runs: one past its week, which no list shows
 * (threads-week.ts), is then there for the call's own reads and writes of its node (threads-store.ts
 * readThreads, mutateThreads), so an old link opens it and it can be reopened. A call that names none
 * (a list, a count, what an agent is told of its open threads) sees what is in sight alone.
 *
 * Named by: a request of the Threads routes (web/routes/threads-named-by-request.ts), the lookup of
 * where an id lives (thread-holder-find.ts), his reply on a thread (thread-reply.ts replyOnThread) and the card lines of a
 * turn (reply-card.ts, reply-card-stop.ts).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { THREAD_ID_RE } from './threads-model.js';

interface Scope { ids: ReadonlySet<string>; live: boolean }
const ambient = new AsyncLocalStorage<Scope>();
const NONE: ReadonlySet<string> = new Set();

/** The ids the call running now names. */
export const threadsNamed = (): ReadonlySet<string> => { const s = ambient.getStore(); return s?.live ? s.ids : NONE; };

/** The scope of `ids` and of those named around it, for a caller that says itself when its work ends (`end`). */
export function namingScope(ids: Iterable<string>): { run: <T>(fn: () => T) => T; end: () => void } | null {
  const all = new Set([...threadsNamed(), ...[...ids].filter((id) => THREAD_ID_RE.test(id))]);
  if (!all.size) return null;
  const scope: Scope = { ids: all, live: true };
  return { run: (fn) => ambient.run(scope, fn), end: () => { scope.live = false; } };
}

/** `fn` run to its promise's end with the cards `ids` named. */
export async function namingThreads<T>(ids: Iterable<string>, fn: () => Promise<T>): Promise<T> {
  const scope = namingScope(ids);
  if (!scope) return fn();
  try { return await scope.run(fn); } finally { scope.end(); }
}

/** The thread ids a text holds (a reply's card lines). */
export const threadIdsIn = (text: string | undefined): string[] => text?.match(/\bth-[a-f0-9]{6,32}\b/g) ?? [];
