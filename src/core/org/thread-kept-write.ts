/**
 * What a task may write on a thread kept from it (thread-kept-from.ts has who is kept): plain messages added at its end, and
 * nothing else. No state, decision, answer, task named or dropped, title, TL;DR, close, compact, parent or new thread: each
 * of those is refused whole with the one sentence, and nothing is written.
 *
 * Asked by the store's one write (threads-store.ts mutateThreads) only when a door hands it the task that asked for the
 * write (WriteOpts.asker): a thread door's route, or a card line of the session's own task. It reads what that door's own
 * step changed, before any step of Walnut's own runs on the same write, so what Walnut derives from it (the numbers of a
 * Request, a snooze his news ends, a parent kept) is Walnut's. A write Walnut makes by itself (a status worked out again,
 * a sweep, a timer, a delivery mark) hands no asker and is never refused here.
 */
import { isDeepStrictEqual } from 'node:util';
import { ThreadError, type OrgThread, type ThreadsFile } from './threads-model.js';
import { keptNodeFrom, keptWords } from './thread-kept-from.js';

/** What a plain message moves on its thread beside its messages: the write's time, who wrote last, the next number. */
const MOVED_BY_A_MESSAGE = new Set(['messages', 'updatedAt', 'by', 'nextN']);

/** Whether `after` is `before` with plain messages added at its end (none of them an answer to a decision), and nothing else. Pure. */
export function plainMessagesOnly(before: OrgThread, after: OrgThread): boolean {
  if (before === after) return true;
  const b = before as unknown as Record<string, unknown>, a = after as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) if (!MOVED_BY_A_MESSAGE.has(k) && !isDeepStrictEqual(b[k], a[k])) return false;
  const was = before.messages ?? [], now = after.messages ?? [];
  if (now.length < was.length || was.some((m, i) => !isDeepStrictEqual(m, now[i]))) return false;
  return now.slice(was.length).every((m) => !m.answers && !m.answer);
}

/** Refuses a write of `read` into `made` that changes more than plain messages on a thread kept from the asker. */
export type KeptWriteCheck = (read: ThreadsFile, made: ThreadsFile) => void;

const refused = (id: string): ThreadError => new ThreadError('kept_private', 403, keptWords(id));

/**
 * The check for a write `asker` asked for on `node`, or null when nothing on it is kept from that task (its own node, a node
 * not kept from it, Main). `asker` '' is a session Walnut could not place: kept from every private thread. A thread that
 * names the asker in its `tasks`, as it stood before the write, is the asker's to write whole.
 */
export async function keptWriteCheck(asker: string, node: string): Promise<KeptWriteCheck | null> {
  if (!(await keptNodeFrom(asker, node))) return null;
  return (read, made) => {
    const was = new Map(read.threads.map((t) => [t.id, t]));
    const stays = new Set(made.threads.map((t) => t.id));
    for (const t of made.threads) {
      const before = was.get(t.id);
      if (before?.tasks?.includes(asker)) continue;
      if (!before || !plainMessagesOnly(before, t)) throw refused(t.id);
    }
    for (const [id, t] of was) if (!stays.has(id) && !t.tasks?.includes(asker)) throw refused(id);
  };
}


/** A write of `asker` that would step aside an ask on another node (supersedes): refused before anything is written when that card is kept from it. */
export async function refuseKeptElsewhere(asker: string | undefined, asks: ReadonlyArray<{ id: string; node: string }>): Promise<void> {
  if (asker === undefined) return;
  for (const a of asks) {
    if (!(await keptWriteCheck(asker, a.node))) continue;
    const { readThreads } = await import('./threads-store.js');
    if (!(await readThreads(a.node)).threads.find((t) => t.id === a.id)?.tasks?.includes(asker)) throw refused(a.id);
  }
}

/** A write of `asker` on thread `id` of `node` that is never a plain message (a thread_update): refused before anything is written when the thread is kept from it. */
export async function refuseKeptWrite(asker: string | undefined, node: string, id: string): Promise<void> {
  await refuseKeptElsewhere(asker, [{ id, node }]);
}
