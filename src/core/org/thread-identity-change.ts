/**
 * What one write did to the identity of a node's threads (experiment reply_turn_threads): a merge, a
 * move or a split, the only changes that move where a chat's thread lines point
 * (src/lib/threads-change.ts LINE_KINDS). threads-store.ts mutateThreads compares the file before and
 * after every write and tells the change as its own event when the door that wrote it tells none of
 * these kinds itself (a status line's merges and splits, a branch out filed with his message, a merge
 * recorded on the node a thread left, the joins and one-reply merges a write makes on the way).
 * A close, a reopen or a drop changes no identity: none is told here. Pure.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';

export type IdentityKind = 'merged' | 'moved' | 'split';
export interface IdentityChange { kind: IdentityKind; threadId?: string }

/** The change `after` made to `before`'s threads' identity, or null. One event: a merge outranks a move, a move a split; `threadId` only when one thread is named. */
export function identityChange(before: ThreadsFile, after: ThreadsFile): IdentityChange | null {
  if (before === after || before.threads === after.threads) return null;
  const was = new Map<string, OrgThread>(before.threads.map((t) => [t.id, t]));
  let home: Map<string, string> | null = null;
  const homeOf = (): Map<string, string> => {
    if (home) return home;
    home = new Map();
    for (const t of before.threads) for (const m of t.messages) if (!home.has(m.id)) home.set(m.id, t.id);
    return home;
  };
  const hits: Array<{ kind: IdentityKind; threadId: string }> = [];
  for (const t of after.threads) {
    const old = was.get(t.id);
    if (old === t) continue;
    if (t.mergedInto && t.mergedInto.id !== old?.mergedInto?.id) hits.push({ kind: 'merged', threadId: t.mergedInto.id });
    else if (t.movedTo?.merged && t.movedTo.merged !== old?.movedTo?.merged) hits.push({ kind: 'merged', threadId: t.movedTo.merged });
    else if (t.movedTo && t.movedTo.task !== old?.movedTo?.task) hits.push({ kind: 'moved', threadId: t.id });
    // A message that was on another thread: a merge into a thread that was here, or a split into a new one.
    const came = t.messages.some((m) => { const from = homeOf().get(m.id); return from !== undefined && from !== t.id && !old?.messages.some((o) => o.id === m.id); });
    if (came) hits.push({ kind: old ? 'merged' : 'split', threadId: t.id });
  }
  if (!hits.length) return null;
  const kind: IdentityKind = hits.some((h) => h.kind === 'merged') ? 'merged' : hits.some((h) => h.kind === 'moved') ? 'moved' : 'split';
  const ids = new Set(hits.filter((h) => h.kind === kind).map((h) => h.threadId));
  return ids.size === 1 ? { kind, threadId: [...ids][0]! } : { kind };
}
