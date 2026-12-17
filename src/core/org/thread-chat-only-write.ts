/**
 * threads_chat_first (thread-chat-first.ts): one rule for every write, run in the store's one write
 * path (threads-store.ts mutateThreads). A chat-only thread that a write changes is the node's (or
 * his) from then on: its `chatOnly` mark goes, so it is a card and no turn end removes it. `forNow`
 * stays and goes by the turn end's own rules (thread-for-now.ts settleForNow), which keep a reason to
 * keep it apart. Only his own message's filing and Walnut's own bookkeeping (delivery, numbers, the
 * chat's answer under his message, read and told marks, entry stamps, the turn's marks) keep the mark:
 * such a write says so (`keepsChatOnly`), and tests/core/org/chat-only-write-guard.test.ts lists
 * every write that does, so a new write clears the mark unless it is listed there with its reason.
 * A thread the write itself made keeps its mark (the filing made it; a split's new thread has none).
 * No imports but types: the store imports this.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';

/** The same thread, field for field (a write that rebuilt it with the same content changed nothing). */
const same = (a: OrgThread, b: OrgThread): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** `made` with the `chatOnly` mark taken off each thread the write changed from `read`. Pure. */
export function chatOnlyAfterWrite(read: Pick<ThreadsFile, 'threads'>, made: ThreadsFile): ThreadsFile {
  if (!made.threads.some((t) => t.chatOnly)) return made;
  const before = new Map(read.threads.map((t) => [t.id, t] as const));
  let changed = false;
  const threads = made.threads.map((t) => {
    const was = t.chatOnly ? before.get(t.id) : undefined;
    if (!was || same(was, t)) return t;
    changed = true;
    const { chatOnly: _c, ...rest } = t;
    return rest as OrgThread;
  });
  return changed ? { ...made, threads } : made;
}
