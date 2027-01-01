/**
 * A queued message whose editor is open is not sent until the edit is saved or given up.
 *
 * Without it a message opened for an edit while its task changed engine went into the new session with the words
 * the person was changing: they were answered, and the edit came too late.
 *
 * The page with the editor says so again and again (web/src/hooks/queued-edit-hold.ts); here each such message has a
 * lease that ends EDIT_LEASE_MS after the last word of it, so a tab closed on unchanged words never holds one for good.
 * Changed words hold it on through the silence: a computer that sleeps says nothing either, and the message then went
 * out in the words its person had already changed. They are known from the page's own word and, after a restart too,
 * from the draft it keeps here (routes/drafts.ts); the editor opens on them again with the page. A take that
 * meets a leased row sets it aside in its queue under EDIT_HELD_REASON (the switch that lands it, engine-switch-io.ts
 * deliverableThere; the hand-outs of this server, session-message-queue.ts) and the rows behind it go on. The saved
 * edit, a Cancel or the end of the lease puts it back in line. The lease is in memory, the hold in the queue file: after a
 * restart each row held there, or still in line with changed words, gets one lease, in which an editor still open says so again.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { readJsonFileKept } from '../../utils/json-kept.js';
import { EDIT_HELD_REASON } from '../relay-fates.js';
import { leaveParked, leftParked, parkRow } from '../queue-held-spans.js';
import type { QueuedMessage } from '../session-queue-store.js';

/** Longer than the minute between two timers of a page in a hidden tab. */
export const EDIT_LEASE_MS = 90_000;
/** A release whose write failed is tried again after this. */
const RETRY_MS = 30_000;
/** An edit saved while its message is on its way to the next session waits this long for it to land. */
const LAND_WAIT_MS = 90_000;

/** Message id -> the end of its lease. */
const leases = new Map<string, ReturnType<typeof setTimeout>>();
/** The leased messages whose page said that their words are changed and not saved, each with when it last said so. */
const changed = new Map<string, number>();

/**
 * What the drafts every page keeps here (`draft:queued-edit:<message id>:…`) say of each message: changed words not saved
 * yet (`true`), or when the last of them were saved or called off. A Cancel whose own word never came is known by it.
 */
async function keptEdits(): Promise<Map<string, true | number>> {
  const drafts = await readJsonFileKept<Record<string, { v?: unknown; ts?: unknown } | null>>(path.join(WALNUT_HOME, 'local', 'drafts.json'), {});
  const kept = new Map<string, true | number>();
  for (const [key, d] of Object.entries(drafts ?? {})) {
    if (!key.startsWith('draft:queued-edit:')) continue;
    const id = key.split(':')[2]!, was = kept.get(id);
    if (typeof d?.v === 'string' && d.v.trim()) kept.set(id, true);
    else if (was !== true && typeof d?.ts === 'number') kept.set(id, Math.max(was ?? 0, d.ts));
  }
  return kept;
}

/** Whether the words of `messageId` are changed and not saved: a draft holds them, or its page said so after the last draft went. */
function leftChanged(messageId: string, kept: Map<string, true | number>): boolean {
  const draft = kept.get(messageId), said = changed.get(messageId);
  return draft === true || (said !== undefined && said >= (draft ?? 0));
}

export function isBeingEdited(messageId: string): boolean {
  return leases.has(messageId);
}

/** The editor of `messageId` is open: nothing sends it before its lease ends. `isChanged`: its words are changed (not told: as before). */
export function noteBeingEdited(messageId: string, ms = EDIT_LEASE_MS, isChanged?: boolean): void {
  clearTimeout(leases.get(messageId));
  if (isChanged) changed.set(messageId, Date.now());
  else if (isChanged === false) changed.delete(messageId);
  const end = setTimeout(() => { void leaseOver(messageId, ms, end); }, ms);
  end.unref?.();
  leases.set(messageId, end);
}

/** No page spoke for the message in its lease: it goes as it is, unless its person left it with changed words. */
async function leaseOver(messageId: string, ms: number, lease: ReturnType<typeof setTimeout>): Promise<void> {
  let wait: boolean;
  try {
    wait = leftChanged(messageId, await keptEdits()) && await stillWaits(messageId);
  } catch (err) {
    log.session.warn('edit hold: the drafts could not be read; the message waits on', { messageId, error: err instanceof Error ? err.message : String(err) });
    wait = true;
  }
  // Its editor spoke again, or the edit ended, meanwhile.
  if (leases.get(messageId) !== lease) return;
  if (wait) { noteBeingEdited(messageId, ms); return; }
  log.session.info('edit hold: no editor speaks for the message any more; it goes as it is', { messageId });
  await endEditHold(messageId);
}

/** Whether the message is in a queue, or on its way to one. */
async function stillWaits(messageId: string): Promise<boolean> {
  const { getStore } = await import('../session-queue-store.js');
  const { rowOnTheWay } = await import('../session-queue-transit.js');
  return Object.values((await getStore()).queues).some((rows) => rows.some((r) => r.id === messageId)) || !!(await rowOnTheWay(messageId));
}

export function isEditHold(row: Pick<QueuedMessage, 'status' | 'parkedReason'>): boolean {
  return row.status === 'parked' && row.parkedReason === EDIT_HELD_REASON;
}

/** `row` as a take may have it now: set aside while its editor is open, in line again once it is not. */
export function asEdited(row: QueuedMessage): QueuedMessage {
  if (isEditHold(row)) return isBeingEdited(row.id) ? row : { ...leftParked(row), status: 'pending' };
  if (row.status !== 'pending' || !isBeingEdited(row.id)) return row;
  const held = { ...row };
  parkRow(held, EDIT_HELD_REASON);
  return held;
}

/** The waiting rows of a queue whose editor is open, set aside in place (inside the store's write). A line that went out once goes again as it was. */
export function setAsideEdited(queue: readonly QueuedMessage[]): void {
  if (!leases.size) return;
  for (const r of queue) if (r.status === 'pending' && !r.lineUuid && !r.lineInDoubt && isBeingEdited(r.id)) parkRow(r, EDIT_HELD_REASON);
}

/** The edit of `messageId` is saved or given up, or nobody speaks for it any more: it goes, wherever it waits. */
export async function endEditHold(messageId: string): Promise<void> {
  clearTimeout(leases.get(messageId));
  leases.delete(messageId);
  changed.delete(messageId);
  // This server hands over: the next one finds the row in the queue file.
  if (homeWritesStopped()) return;
  try {
    const { mutateStore, readQueueFileFresh } = await import('../session-queue-store.js');
    const held = Object.entries((await readQueueFileFresh()).queues).find(([, rows]) => rows.some((r) => r.id === messageId && isEditHold(r)));
    if (!held) return;
    const sessionId = held[0];
    const { canCarry, carrying, deliverLanded, fenceNow, pendingSwitchContext } = await import('./engine-switch-io.js');
    const fence = await fenceNow(sessionId);
    // A switch that had only this message to land left what it carries on the record, for the session's next message: this one.
    const context = await pendingSwitchContext(sessionId);
    const out = await mutateStore((s) => {
      const row = s.queues[sessionId]?.find((r) => r.id === messageId);
      if (!row || !isEditHold(row) || isBeingEdited(messageId)) return null;
      leaveParked(row);
      row.status = 'pending';
      if (fence === null) delete row.stopFence;
      else if (fence !== undefined) row.stopFence = fence;
      const carries = !!context && canCarry(row);
      if (carries) row.message = carrying(row, context.text);
      return { carries };
    }, true, true);
    if (!out) return;
    if (out.carries) await context!.markTold();
    log.session.info('edit hold: the message goes', { sessionId, messageId });
    await deliverLanded(sessionId);
  } catch (err) {
    log.session.warn('edit hold: the message could not be put back in line; trying again', { messageId, error: err instanceof Error ? err.message : String(err) });
    noteBeingEdited(messageId, RETRY_MS);
  }
}

/** At boot: every message an earlier server held for its editor, and every waiting one whose changed words are not saved, gets one lease to be spoken for again. */
export async function resumeEditHolds(ms = EDIT_LEASE_MS): Promise<number> {
  const { readQueueFileFresh } = await import('../session-queue-store.js');
  const waiting = Object.values((await readQueueFileFresh()).queues).flat().filter((r) => r.status === 'pending' || isEditHold(r));
  if (!waiting.length) return 0;
  const kept = await keptEdits().catch(() => new Map<string, true | number>());
  const held = waiting.filter((r) => isEditHold(r) || kept.get(r.id) === true);
  for (const r of held) if (!isBeingEdited(r.id)) noteBeingEdited(r.id, ms);
  return held.length;
}

/**
 * The session whose queue holds the message being edited: a switch may have taken it on from `sessionId`, where its
 * editor was opened. One on its way there is waited for, held all the while, so the saved words are its own when it lands.
 */
export async function queueOfEdited(sessionId: string, messageId: string, maxMs = LAND_WAIT_MS): Promise<string> {
  if (!isBeingEdited(messageId)) return sessionId;
  const { getStore } = await import('../session-queue-store.js');
  const { rowOnTheWay } = await import('../session-queue-transit.js');
  for (const until = Date.now() + maxMs; ;) {
    const { queues } = await getStore();
    const at = Object.keys(queues).find((sid) => queues[sid]!.some((r) => r.id === messageId));
    if (at) return at;
    if (Date.now() >= until || !(await rowOnTheWay(messageId))) return sessionId;
    noteBeingEdited(messageId);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Tests only. */
export function _resetEditHoldsForTesting(): void {
  for (const t of leases.values()) clearTimeout(t);
  leases.clear();
  changed.clear();
}
