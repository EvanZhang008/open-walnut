/**
 * His replies on a thread that moved to another node's Threads go with it, to the session of the node
 * that owns the matter now (2026-12-02 audit of the 11-30 loss, item 1). Every move runs through
 * threads-store.ts moveThread (a move by hand, the follow rule, a merge across the tree, a topic's
 * host), which calls this once both nodes are written. `left` is the thread as it left the old node,
 * under its lock: each reply's way there as it stood then.
 *
 *   pending    stays pending on the new node; that node's wake sends it to its own session
 *   claimed    its row waits in the old owner's queue (after that turn): taken back there, here or on
 *              the host that runs it, and the reply goes back to pending on the new node, so it is sent
 *              to the new owner (its old rows stay named: thread-reply-rows.ts backToPending). Other
 *              replies that rode the same row go back to pending on the old node and are sent there
 *              again. A row already in its CLI's hands, or one a host could not be asked about, stays:
 *              his words reach the old owner, never nobody, and the sweep settles the claim on the new
 *              node when that row went (thread-reply.ts sweepOnce).
 *   delivered, dropped   as they were
 *
 * The copy a move leaves behind keeps no open delivery (threads-model.ts leftBehind), so nothing goes
 * from both nodes. Never throws: a failure is logged, and the sweep still finds every pending reply.
 */
import { log } from '../../logging/index.js';
import { deliveryOpen, type OrgThread, type ThreadDelivery } from './threads-model.js';
import { backToPending, rowsOf, takeBackAllRows } from './thread-reply-rows.js';

export async function repliesFollowMove(from: string, to: string, threadId: string, left: OrgThread): Promise<void> {
  const open = left.messages.filter(deliveryOpen);
  if (!open.length) return;
  try {
    const store = await import('./threads-store.js');
    const { sessionOf, wakeOwner } = await import('./thread-reply.js');
    const at = new Date().toISOString();
    const oldSid = open.some((m) => m.delivery!.state === 'claimed') ? (await sessionOf(from).catch(() => null))?.claudeSessionId : undefined;
    const next = new Map<string, ThreadDelivery>();
    const taken = new Set<string>();
    for (const m of open) {
      const d = m.delivery!;
      if (d.state === 'claimed' && await takeBackAllRows(rowsOf(d), () => oldSid)) {
        for (const r of rowsOf(d)) taken.add(r);
        next.set(m.id, backToPending(d, at));
      } else next.set(m.id, d);
    }
    // The copy that came in was read before the old node's lock: each reply as it left (unless the new
    // node already sent it on under a row of its own: then that one stands).
    const was = new Map(open.map((m) => [m.id, m.delivery!] as const));
    const moved = await store.updateReplyDeliveries(to, (t, m) => {
      const want = next.get(m.id);
      if (t.id !== threadId || !want || !m.delivery) return undefined;
      const since = m.delivery.queued && !rowsOf(was.get(m.id)).includes(m.delivery.queued);
      if (since || (m.delivery.state !== 'pending' && m.delivery.state !== 'claimed')) return undefined;
      return JSON.stringify(m.delivery) === JSON.stringify(want) ? undefined : want;
    });
    // Replies of other threads that rode a row taken back: sent again from the old node.
    const back = taken.size
      ? await store.updateReplyDeliveries(from, (_t, m) => (m.delivery?.state === 'claimed' && rowsOf(m.delivery).some((r) => taken.has(r)) ? backToPending(m.delivery, at) : undefined))
      : [];
    if ([...next.values()].some((d) => d.state === 'pending')) wakeOwner(to);
    if (back.length) wakeOwner(from);
    log.task.info('org thread replies went with their moved thread', {
      from, to, threadId, replies: open.map((m) => m.id), sentAgainToNewOwner: [...next].filter(([, d]) => d.state === 'pending').map(([id]) => id),
      rowsTakenBack: [...taken], updated: moved.length, sentAgainOnOldNode: back.map((b) => b.message.id),
    });
  } catch (err) {
    log.task.warn('org thread replies: not moved with their thread; the sweep sends them', { from, to, threadId, error: err instanceof Error ? err.message : String(err) });
  }
}
