/**
 * Where Walnut's rule says a thread he acknowledged goes (experiment ack_means_known): ONE rule,
 * read by the node at his Acknowledge as Walnut's own reading (thread-ack.ts ackLine), by the
 * fallback that places it when the node has not decided in KNOWN_CLOSE_MS (thread-ack.ts
 * settleKnown), by the read (thread-ack.ts withAwaits: what it waits on) and by the follow pass
 * that settles one Walnut placed. An acknowledged thread belongs in closed, waiting or working,
 * and one with nothing left to wait for or work on is closed.
 *
 *   working  a task the thread lists is still working
 *   waiting  it waits on someone or something or a time: a task it lists is
 *            waiting (its waitingOn, until when) or asks him, his reply has not reached the node
 *            yet, or a decision letter on it still waits
 *   closed   otherwise: its own result is delivered and he acknowledged it, so it is over
 *
 * Working outranks waiting: while work runs on it, it is Working. The link alone says a listed task
 * works on it, whatever either is titled: the node unlinks one that moved on (thread_update
 * drop_tasks), so a card never closes while a task it lists still runs. A task COMPLETE, or one
 * whose status says its result is in (read, done) or that waits only for his review
 * (NEED_ACTION), holds nothing. Pure.
 */
import { replyUnread, type OrgThread } from './threads-model.js';
import { liveLetter } from './letter-thread-model.js';
import { storedUserState, type UserStatus } from '../user-status.js';
import type { AckPlace, AckWaits } from './thread-known.js';

/** What a task the thread lists says, as the store holds it. */
export interface AckTask {
  id: string;
  title: string;
  phase?: string;
  description?: string;
  note?: string;
  user_status?: (Partial<Pick<UserStatus, 'toRead' | 'snoozed'>> & { state?: UserStatus['state']; waitingOn?: string; until?: string }) | null;
}

export type AckOutcome = AckPlace;

/**
 * What a task says of its own work: still working, waiting on someone or something (not started
 * yet included), or nothing open. Its stored status first (read as every reader does:
 * storedUserState); an open task with none is still in work. Pure.
 */
export function taskStands(task: AckTask): 'working' | 'waiting' | null {
  if (task.phase === 'COMPLETE') return null;
  const s = task.user_status;
  const us = s?.state ? storedUserState({ state: s.state, toRead: s.toRead, snoozed: s.snoozed }) : undefined;
  if (us === 'working') return 'working';
  if (us === 'waiting' || us === 'needs') return 'waiting';
  if (us === 'read' || us === 'done') return null;
  // No stored status (an older row): its work is open, never read off the phase as a state
  // (tests/core/task-state-ratchet.test.ts: the status decides needs and waiting).
  return 'working';
}

/**
 * Where `t` goes at his Acknowledge, and what holds it there (null when closed): `tasks` the tasks
 * it lists (by id) as the store holds them; one missing from the map is gone or unknown and holds
 * nothing. Pure.
 */
/** Walnut's reading of a thread: where it goes and what holds it there. */
export interface AckReading { outcome: AckOutcome; waits: AckWaits | null }

export function ackOutcome(t: OrgThread, tasks: ReadonlyMap<string, AckTask>): AckReading {
  const held: Array<AckWaits['tasks'][number] & { stands: 'working' | 'waiting' }> = [];
  for (const id of t.tasks ?? []) {
    const task = tasks.get(id);
    const stands = task ? taskStands(task) : null;
    if (!task || !stands) continue;
    const us = task.user_status;
    held.push({
      id, title: task.title, stands,
      ...(stands === 'waiting' && us?.waitingOn ? { waitingOn: us.waitingOn } : {}),
      ...(stands === 'waiting' && us?.until ? { until: us.until } : {}),
    });
  }
  const replies = t.messages.some(replyUnread);
  const letter = liveLetter(t);
  const working = held.some((x) => x.stands === 'working');
  if (!working && !held.length && !replies && !letter) return { outcome: 'closed', waits: null };
  const list = held.filter((x) => (working ? x.stands === 'working' : true)).map(({ stands: _s, ...x }) => x);
  return { outcome: working ? 'working' : 'waiting', waits: { tasks: list, replies, letter } };
}

const q = (s: string): string => `\u201c${s}\u201d`;

/**
 * The rule's reason in a few words, for the card's line when Walnut places it ("waits on \u201cX\u201d",
 * "\u201cX\u201d is still at work", "nothing on it was still open"). The card's wait list says the
 * rest (on what, until when). Pure.
 */
export function ackWhy(r: AckReading): string {
  const w = r.waits;
  if (r.outcome === 'closed' || !w) return 'nothing on it was still open';
  const first = w.tasks[0];
  const more = w.tasks.length > 1 ? ` and ${w.tasks.length - 1} more` : '';
  if (first) return r.outcome === 'working' ? `${q(first.title)}${more} still at work on it` : `waits on ${q(first.title)}${more}`;
  if (w.replies) return 'your reply has not reached it yet';
  return 'its letter waits on your decision';
}
