/**
 * His messages a turn read and its line, or its emoji, left waiting (ThreadMessage.needsLine). The chat's own reader gives a message the
 * words of the turn that first spoke after it (thread-answer-rows.ts), and a message of lines alone is no row it sees: so the next turn's
 * words, maybe of one a reminder or another task's message started ("Read."), stood on the card as the answer to his question. The turn's end
 * knows which messages it had read (reply-card-saw.ts) by the order the session took them in, which no two clocks tell.
 */
import type { ThreadMessage } from './thread-message-types.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { waitsOnceBack } from './unnamed-answer.js';

/** `file` with the mark on each message of his on a thread of `ids` that still waits though the turn had it (`saw`); `file` itself where there is none. Pure. */
export function withNeedsLine(file: ThreadsFile, ids: ReadonlySet<string>, saw: (t: OrgThread, m: ThreadMessage) => boolean): ThreadsFile {
  let changed = false;
  const threads = file.threads.map((t) => {
    if (!ids.has(t.id) || t.closed) return t;
    const left = new Set(waitsOnceBack(t as never, t.messages.filter((m) => !m.needsLine && saw(t, m)).map((m) => m.id)));
    if (!left.size) return t;
    changed = true;
    return { ...t, messages: t.messages.map((m) => (left.has(m.id) ? { ...m, needsLine: true as const } : m)) };
  });
  return changed ? { ...file, threads } : file;
}

/** Write it on the threads the turn's lines and emoji named (`ids`), each where it is held. */
export async function markNeedsLine(taskId: string, ids: readonly string[], saw: (t: OrgThread, m: ThreadMessage) => boolean): Promise<void> {
  if (!ids.length) return;
  const store = await import('./threads-store.js'), own = new Set((await store.readThreads(taskId)).threads.filter((t) => !t.movedTo).map((t) => t.id));
  const there = await (await import('./thread-elsewhere.js')).holdersOf(taskId, ids.filter((id) => !own.has(id)));
  const at = new Map<string, Set<string>>([[taskId, new Set(ids.filter((id) => own.has(id)))]]);
  for (const x of there.values()) if (x) at.set(x.node, (at.get(x.node) ?? new Set()).add(x.thread.id));
  for (const [node, on] of at) {
    const now = await store.readThreads(node);
    if (!on.size || withNeedsLine(now, on, saw) === now) continue;
    await store.writeThreadsFor(node, (cur) => { const file = withNeedsLine(cur, on, saw); return { file, out: undefined, ...(file !== cur ? { changed: { kind: 'swept' as const } } : {}) }; });
  }
}
