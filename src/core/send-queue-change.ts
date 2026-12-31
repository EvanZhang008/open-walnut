/**
 * Cloud REPLICA: a person's Edit or Delete of a queued message while the Mac cannot make it
 * (PATCH and DELETE /api/v1/sessions/:id/queue/:messageId).
 *
 * Where the message is decides who changes it:
 *   held here, nothing ever carried it   this box alone: its row is reworded or removed
 *   held here, a relay may have carried  the Mac's queue may hold a copy: the session's host keeps the
 *   it, or in the Mac's queue            change for the Mac first (leader/host-session-control.ts queue),
 *                                        which this box may ask only while it leads that host
 *   in the CLI                           no longer queued: refused, as the Mac refuses it
 * Anything else is the Mac's to answer, as before (null).
 *
 * The sweep (send-queue-sweep.ts) reads a row and delivers what it read. So it takes each row in hand
 * first, and a row in hand is not changed; a row changed while it was being read is read again.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { SEND_QUEUE_DIR } from '../constants.js';
import { log } from '../logging/index.js';
import { writeJsonFile } from '../utils/fs.js';
import type { HostControlAnswer, LeadHost } from './leader/host-session-control.js';
import { bankedSendFor, type QueuedSessionSend } from './send-queue.js';
import { markSendOutcome, readSendOutcome } from './send-outcomes.js';
import { keptFor, callerIsPerson, PERSON_WORDS_KEPT, type RowCaller } from './sessions/person-row-guard.js';

/** What the phone is told for a message it removed here before it ran. */
export const REMOVED_BEFORE_SENT = 'Not sent: you removed it before it ran.';
const CANCELLED_UNREAD = 'Not sent: the turn it waited behind was stopped before the session read it. Send it again.';

/** Rows a delivery pass holds now, rows being changed now, and how many changes began. */
const inHand = new Map<string, number>();
const changing = new Set<string>();
let changes = 0;

/** One delivery pass's hold on the row it is working on: one at a time. */
export function rowHand(): { mark: () => number; take: (messageId: string, mark: number) => boolean; release: () => void } {
  let held: string | null = null;
  const release = (): void => {
    if (held === null) return;
    const left = (inHand.get(held) ?? 1) - 1;
    if (left > 0) inHand.set(held, left); else inHand.delete(held);
    held = null;
  };
  return {
    /** Asked right before the row is read. */
    mark: () => { release(); return changes; },
    /** False: the row is being changed, or was since `mark`: what was read may be the old words. */
    take: (messageId, mark) => {
      release();
      if (changing.has(messageId) || changes !== mark) return false;
      held = messageId;
      inHand.set(messageId, (inHand.get(messageId) ?? 0) + 1);
      return true;
    },
    release,
  };
}

export interface LeadQueue {
  target: LeadHost;
  control: { takesActs: (t: LeadHost) => boolean; queue: (t: LeadHost, messageId: string, change: QueueChange) => Promise<HostControlAnswer> };
}
export type QueueChange = { remove: true } | { text: string };

const refuse = (status: number, code: string, message: string): HostControlAnswer => ({ status, body: { error: { code, message } } });
const inTheSession = (): HostControlAnswer => refuse(409, 'conflict', 'Message not changed: it already went into the session');

/** Null: not this box's to answer; the caller relays it to the Mac. */
export async function changeQueuedHere(sessionId: string, messageId: string, change: QueueChange, caller: RowCaller, lead: LeadQueue | null): Promise<HostControlAnswer | null> {
  const host = lead && lead.control.takesActs(lead.target) ? lead : null;
  const row = await bankedSendFor(messageId);
  if (row?.sessionId === sessionId) return changeHeld(row, change, caller, host);
  // This box cannot read whose words a row of the Mac's holds: only the person himself changes one from here.
  if (!host || !callerIsPerson(caller)) return null;
  const prior = await readSendOutcome(sessionId, messageId);
  if (prior && prior.state !== 'relayed' && prior.state !== 'maybe-relayed') return inTheSession();
  const answer = await host.control.queue(host.target, messageId, change);
  // A retry of the send, and the phone asking after it, hear that it never went.
  if (answer.status === 200 && 'remove' in change && prior) await markSendOutcome(sessionId, messageId, 'not-sent', { code: 'removed', message: REMOVED_BEFORE_SENT });
  return answer;
}

async function changeHeld(row: QueuedSessionSend, change: QueueChange, caller: RowCaller, host: LeadQueue | null): Promise<HostControlAnswer | null> {
  const { sessionId, messageId } = row;
  const kept = keptFor({ sentBy: row.person ? 'person' : undefined }, caller, 'remove' in change ? 'remove' : 'edit');
  if (kept) return refuse(409, PERSON_WORDS_KEPT, kept);
  const { directSendRunning } = await import('./sessions/direct-host-send.js');
  const { relayStillOut } = await import('./send-order.js');
  if (inHand.has(messageId) || changing.has(messageId) || directSendRunning(messageId)) {
    return refuse(409, 'conflict', 'This message is being handed to the session right now. Try again in a moment.');
  }
  changing.add(messageId);
  changes++;
  try {
    const prior = await readSendOutcome(sessionId, messageId);
    if (prior && prior.state !== 'maybe-relayed' && prior.state !== 'withdrawn') return inTheSession();
    // The Mac gave it back and takes it no more, or nothing ever carried it: no copy of it is elsewhere.
    const elsewhere = prior?.state !== 'withdrawn' && (row.provablyUnsent !== true || prior?.state === 'maybe-relayed' || relayStillOut(messageId));
    if (elsewhere) {
      if (!host) return null;
      const answer = await host.control.queue(host.target, messageId, change);
      if (answer.status !== 200) return answer;
    }
    const file = path.join(SEND_QUEUE_DIR, `${row.opId}.json`);
    if ('remove' in change) {
      // What the phone is told first, then the row: never neither held nor accounted for.
      await markSendOutcome(sessionId, messageId, 'not-sent', { code: 'removed', message: REMOVED_BEFORE_SENT });
      await fsp.rm(file, { force: true });
      if (row.heldImages?.length) await (await import('./sessions/cloud-images.js')).removeHeldImages(row.opId, row.heldImages.length);
    } else {
      const { rewordedRow } = await import('./sessions/queue-edit-frame.js');
      await writeJsonFile(file, { ...row, message: rewordedRow(row.message, change.text) }, { durable: true });
    }
    log.session.info('send-queue: a held send was changed by its person', { opId: row.opId, sessionId, messageId, change: 'remove' in change ? 'removed' : 'edited', elsewhere });
    return { status: 200, body: { ok: true, viaCompanion: true } };
  } finally {
    changing.delete(messageId);
  }
}

/** Messages this box delivered that a person's stop took out of the CLI's queue unread: they did not go after all. */
export async function noteCancelledUnread(sessionId: string, messageIds: readonly string[]): Promise<void> {
  for (const id of messageIds) {
    if ((await readSendOutcome(sessionId, id))?.state !== 'delivered-direct') continue;
    await markSendOutcome(sessionId, id, 'not-sent', { code: 'cancelled_unread', message: CANCELLED_UNREAD });
  }
}
