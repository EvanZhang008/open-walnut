/**
 * Which of the user's messages in a task are over, so that a compaction may give one back as a line in
 * place of its words (user-words-readback.ts). Only what a record says he did himself, or the task's own
 * completion while it stands: a message still in force given as a line loses his words, one given whole
 * too often costs characters. So nothing here reads what his words mean, and in doubt a message is whole:
 *
 *   closed      he closed every thread that holds it (`by` human), not a close made for him by a reaction,
 *               a session's close that quotes him, or Walnut's
 *   pressed     he pressed Acknowledge on the result there (ThreadReply.acted `by`), and nothing on the card
 *               is open or asked: no word of his unanswered, no task it went to still running, no decision
 *   complete    it was open when the task completed, and the task IS complete: one that opened again goes on
 *               with every word he gave it
 *
 * Whatever else is recorded, a decision of his still asked on the card keeps it whole. The card is read as he
 * sees it (node-view.ts): a decision its task asks stands there and is not in the stored thread.
 */
import type { Task } from '../types.js';
import type { UserAsk } from './user-asks-model.js';
import type { SettledAsk } from './user-words-readback.js';
import { SAME_MESSAGE_MS, sameSend } from './user-asks-threads.js';
import { heldWhy, HOLDS } from '../org/thread-ended.js';
import { requestsOf, type RequestThread, type ThreadRequestView } from '../org/thread-requests.js';
import type { OrgThread } from '../org/thread-types.js';

/** What of the board a card's standing depends on. */
export interface SettleFacts {
  /** The node task is complete now. */
  complete: boolean;
  /** Whether a task a card went to is complete; one not on record is not known to be. */
  done: (taskId: string) => boolean;
}

/** The thread's requests as they stood before any close of it. */
const requestsBeforeClose = (t: OrgThread) => requestsOf({ ...t, closed: undefined } as unknown as RequestThread);

/** A decision of his is still out on an open card: its own, its task's, a letter's, or one asked in another task. */
function asksHim(t: OrgThread): boolean {
  if (t.closed) return false;
  const asked = (t as unknown as RequestThread).askedIn;
  return t.state === 'needs' || (!!asked && !asked.answered) || Object.values(HOLDS).some((holds) => holds(t))
    || requestsBeforeClose(t).some((r) => r.status === 'needs');
}

/** The act on a request's last result. */
const actOn = (r: ThreadRequestView) => [...r.replies].reverse().find((x) => x.kind === 'answer')?.acted;

/** He put it away himself: his close, or his Acknowledge of the newest result with nothing left open there. */
function putAwayByHim(t: OrgThread, facts: SettleFacts, now: number): boolean {
  if (t.closed && (t.movedTo || t.mergedInto)) return false;
  if (t.closed?.by === 'human' && !t.closed.reacted) return true;
  const requests = requestsBeforeClose(t);
  if (!requests.length || t.tasks?.some((id) => !facts.done(id))) return false;
  // Pending with his Acknowledge is where his press leaves a card; every other hold is something open on it.
  if (heldWhy({ ...t, closed: undefined }, now, new Set(['acknowledged'] as const)) !== null) return false;
  const pressed = (r: ThreadRequestView): boolean => { const a = actOn(r); return a?.how === 'ack' && a.by === 'human'; };
  // An earlier result he answered in words is behind him once he acknowledged the newest.
  return pressed(requests[requests.length - 1]) && requests.every((r) => r.status === 'done' && (pressed(r) || actOn(r)?.how === 'reply'));
}

/** The asks that are over, by id (see the header). Never an open one. Pure. */
export function settledAsksOf(asks: readonly UserAsk[], threads: readonly OrgThread[], facts: SettleFacts, now = Date.now()): Map<string, SettledAsk> {
  const out = new Map<string, SettledAsk>();
  const rows = threads.flatMap((t) => t.messages.map((m) => ({ t, m, at: Date.parse(m.at) })));
  const kept = (read: (t: OrgThread) => boolean) => {
    const known = new Map<OrgThread, boolean>();
    return (t: OrgThread): boolean => { if (!known.has(t)) known.set(t, read(t)); return known.get(t)!; };
  };
  const decides = kept(asksHim);
  const away = kept((t) => putAwayByHim(t, facts, now));
  for (const a of asks) {
    if (a.state === 'open') continue;
    const at = Date.parse(a.at);
    // The cheap half of sameSend first: a lead's store holds thousands of messages.
    const held = rows.filter((r) => ((a.key && r.m.key) || Math.abs(r.at - at) <= SAME_MESSAGE_MS) && sameSend(a, r.m));
    const on = [...new Set(held.map((r) => r.t))];
    if (on.some(decides)) continue;
    const byHim = on.length > 0 && on.every(away);
    if (!byHim && !(facts.complete && a.closedBy === 'complete')) continue;
    const t = on.length === 1 ? on[0] : undefined;
    out.set(a.id, { by: byHim ? 'him' : 'complete', ...(t ? { thread: { id: t.id, name: `Thread ${t.tno ? `#${t.tno} ` : ''}"${t.title}"` } } : {}) });
  }
  return out;
}

/** settledAsksOf on the task as it stands. Never throws: what cannot be read settles nothing. */
export async function settledAsksFor(task: Pick<Task, 'id' | 'phase'>, asks: readonly UserAsk[]): Promise<Map<string, SettledAsk>> {
  try {
    const [{ nodeThreadsView }, { taskStoreSnapshot }] = await Promise.all([import('../org/node-view.js'), import('../task-manager.js')]);
    const [view, tasks] = await Promise.all([nodeThreadsView(task.id, { carry: false, reader: 'words-readback' }), taskStoreSnapshot()]);
    const done = new Set(tasks.filter((t) => t.phase === 'COMPLETE').map((t) => t.id));
    // The node itself may be listed on its own card: it is what does the work there, never work it waits on.
    return settledAsksOf(asks, view.threads, { complete: task.phase === 'COMPLETE', done: (id) => id === task.id || done.has(id) });
  } catch {
    return new Map();
  }
}
