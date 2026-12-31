/**
 * A snoozed card returns to view when its snooze ends or Unsnooze is pressed. Its newest reply becomes unread
 * again, the same state "Mark unread" leaves (thread-ack-undo.ts), so the card stands in Needs you by the one rule
 * of its status. Nothing is added where the card already has something waiting for the user, or holds no reply.
 */
import { log } from '../../logging/index.js';
import { hisOpenWords } from './thread-ended.js';
import { stillHis, validReplies } from './thread-requests.js';
import type { OrgThread } from './threads-model.js';

/** Returns `t` of `node` as it stands afterwards. `since` (ISO): a reply marked unread or acted on at or after it stays as it is, because it has already been in view since then. */
export async function backToHim(node: string, t: OrgThread, since?: string): Promise<OrgThread> {
  if (stillHis(t)) return t;
  const heads = [t.opener, ...t.messages] as Array<{ replies?: unknown } | undefined>;
  const said = heads.flatMap((h) => validReplies(h?.replies)).filter((r) => r.id && (r.kind === 'answer' || r.kind === 'update')).sort((a, b) => a.at.localeCompare(b.at));
  // Replies the agent marked as needing no reading, during the snooze or before it, are not what was snoozed; they are used only when the card has no other reply.
  const newest = said.filter((r) => r.acted?.how !== 'done').at(-1) ?? said.at(-1);
  if (!newest || (since && [newest.unread?.at, newest.acted?.at].some((at) => !!at && at >= since))) return t;
  const { patchThread, readThreads } = await import('./threads-store.js');
  try { await patchThread(node, t.id, { unack: { boxes: [newest.id!] } }, 'agent'); } catch (err) {
    log.task.warn('org threads: a card he had put aside not back in his sight', { taskId: node, threadId: t.id, error: err instanceof Error ? err.message : String(err) });
    return t;
  }
  return (await readThreads(node)).threads.find((x) => x.id === t.id) ?? t;
}

/** `t` after Unsnooze: it is wanted now. A card with no reply for the user is its node's to answer (the overdue reminder asks), never snoozed again. */
export async function unsnoozedByHim(node: string, t: OrgThread): Promise<OrgThread> {
  const back = await backToHim(node, t);
  if (back.state !== 'pending' || stillHis(back) || !hisOpenWords(back).length) return back;
  return (await import('./threads-store.js')).patchThread(node, t.id, { state: 'working' }, 'agent');
}
