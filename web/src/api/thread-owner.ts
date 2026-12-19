/**
 * Which task's record a write from a node's Threads list names (`owner`): a card of a task below
 * names that task, so the server writes its record and never the node's own by the same id
 * (src/core/org/thread-id-place.ts namedPlace). Pure, and kept apart from the API client so a test
 * that stands in for the client still runs them.
 */
import type { OrgThread } from './org-threads';

/**
 * The `owner` a write on node `taskId` sends: the task whose record the card that sent it drew (its
 * row's `owner`, a card of a task below), so the server writes that record and never this node's by
 * the same id. Named by the card itself, never looked up by id: one id can be drawn twice, the
 * node's own card and a task's card (2026-12-19). None for this node's own card, as before. Pure.
 */
export function ownerField(owner: string | undefined, taskId: string): { owner?: string } {
  return owner && owner !== taskId ? { owner } : {};
}

/**
 * The task a write of `threadId` names when its caller named none (an Undo, a Reopen, a Watch): the
 * owner of the one row of the list drawn by that id, when it is a card of a task below. None when the
 * list draws two rows of that id (the node's own and a task's card: only the card itself knows which
 * it is, and names it through WriteOpts.owner) or when the row is the node's own. Pure.
 */
export function onlyRowOwner(rows: ReadonlyArray<Pick<OrgThread, 'id' | 'owner'>> | null | undefined, threadId: string, taskId: string): string | undefined {
  const by = (rows ?? []).filter((t) => t.id === threadId);
  const owner = by.length === 1 ? by[0]!.owner?.task_id : undefined;
  return owner && owner !== taskId ? owner : undefined;
}
