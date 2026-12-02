/**
 * His replies on a thread that moved to another node's Threads go with it, to the session of the node
 * that owns the matter now (2026-12-02 audit of the 11-30 loss, item 1). Every move runs through
 * threads-store.ts moveThread (a move by hand, the follow rule, a merge across the tree, a topic's
 * host), which calls this once both nodes are written. `left` is the thread as it left the old node,
 * under its lock: each reply's way there as it stood then.
 *
 *   pending    stays pending on the new node; that node's wake sends it to its own session
 *   claimed    its row waits in the old owner's queue (after that turn): taken out of it before anything
 *              read it, here or on the host that runs it, and the reply goes back to pending on the new
 *              node, so it is sent to the new owner (its old rows stay named: thread-reply-rows.ts
 *              backToPending). Other replies that rode the same row go back to pending on the old node
 *              and are sent there again. A row not taken out (in its CLI's hands, already written and
 *              gone from the queue, or on a host that could not be asked) stays: his words reach the
 *              old owner once, never nobody and never twice; the claim stands on the new node, and the
 *              row's delivered event settles it there (thread-reply.ts followMovedRow), else the sweep
 *              by the ledger.
 *   delivered, dropped   as they were
 *
 * The copy a move leaves behind keeps no open delivery (threads-model.ts leftBehind), so nothing goes
 * from both nodes. Never throws: a failure is logged, and the sweep still finds every pending reply.
 */
import { log } from '../../logging/index.js';
import { deliveryOpen, type OrgThread, type ThreadDelivery } from './threads-model.js';
import { backToPending, rowsOf, takeBackAllRows, takeBackRow } from './thread-reply-rows.js';

/**
 * The claimed reply's current row was taken out of a queue before anything read it (`taken`), and its
 * earlier rows (each taken back before it was sent again: backToPending) are not live either. A row
 * already gone from the queue (written to its CLI, or settled) is no take-back: his words went there.
 */
async function takenBack(d: ThreadDelivery, oldSid: string | undefined): Promise<boolean> {
  if (!d.queued || !(await takeBackAllRows(rowsOf(d).filter((r) => r !== d.queued), () => oldSid))) return false;
  return (await takeBackRow(d.queued, oldSid)).taken;
}

export async function repliesFollowMove(from: string, to: string, threadId: string, left: OrgThread): Promise<void> {
  const open = left.messages.filter(deliveryOpen);
  if (!open.length) return;
  try {
    const store = await import('./threads-store.js');
    const { followMovedRow, sessionOf, wakeOwner } = await import('./thread-reply.js');
    const at = new Date().toISOString();
    const oldSid = open.some((m) => m.delivery!.state === 'claimed') ? (await sessionOf(from).catch(() => null))?.claudeSessionId : undefined;
    const next = new Map<string, ThreadDelivery>();
    const taken = new Set<string>();
    for (const m of open) {
      const d = m.delivery!;
      if (d.state === 'claimed' && await takenBack(d, oldSid)) {
        for (const r of rowsOf(d)) taken.add(r);
        next.set(m.id, backToPending(d, at));
        continue;
      }
      next.set(m.id, d);
      // Not taken back (in its CLI's hands, written already, or on a host that did not answer): the
      // claim stands on the new node, and that row's delivered event, or his take-back, settles it there.
      if (d.state === 'claimed' && d.queued) followMovedRow(d.queued, to);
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
