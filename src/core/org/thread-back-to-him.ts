/**
 * A card he had put aside is his to see again (2026-12-25): his snooze ended, or he pressed Unsnooze. Its newest
 * reply is unread again, as his own "Mark unread" would leave it (thread-ack-undo.ts), so the card stands in Needs
 * you by the one rule of its status. Nothing is added where something on it is his already, or where it holds no reply.
 */
import { log } from '../../logging/index.js';
import { hisOpenWords } from './thread-ended.js';
import { stillHis, validReplies } from './thread-requests.js';
import type { OrgThread } from './threads-model.js';

/** `t` of `node` as it stands then. `since` (ISO): a reply brought back or acted on after it stays as it is, for he has had it before him since. */
export async function backToHim(node: string, t: OrgThread, since?: string): Promise<OrgThread> {
  if (stillHis(t)) return t;
  const heads = [t.opener, ...t.messages] as Array<{ replies?: unknown } | undefined>;
  const said = heads.flatMap((h) => validReplies(h?.replies)).filter((r) => r.id && (r.kind === 'answer' || r.kind === 'update')).sort((a, b) => a.at.localeCompare(b.at));
  // Words the agent wrote as none he need read, under his snooze or before it, are not what he put aside; alone on the card they are all there is.
  const newest = said.filter((r) => r.acted?.how !== 'done').at(-1) ?? said.at(-1);
  if (!newest || (since && [newest.unread?.at, newest.acted?.at].some((at) => !!at && at >= since))) return t;
  const { patchThread, readThreads } = await import('./threads-store.js');
  try { await patchThread(node, t.id, { unack: { boxes: [newest.id!] } }, 'agent'); } catch (err) {
    log.task.warn('org threads: a card he had put aside not back in his sight', { taskId: node, threadId: t.id, error: err instanceof Error ? err.message : String(err) });
    return t;
  }
  return (await readThreads(node)).threads.find((x) => x.id === t.id) ?? t;
}

/** `t`, whose snooze he took off: he wants it now. One with no reply for him is its node's to answer (the overdue reminder asks), never put aside again. */
export async function unsnoozedByHim(node: string, t: OrgThread): Promise<OrgThread> {
  const back = await backToHim(node, t);
  if (back.state !== 'pending' || stillHis(back) || !hisOpenWords(back).length) return back;
  return (await import('./threads-store.js')).patchThread(node, t.id, { state: 'working' }, 'agent');
}
