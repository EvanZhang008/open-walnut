/**
 * The experiment `leader_status_follows_workers` (src/core/experimental.ts): a leader's status
 * reads from its open workers instead of its own session alone, because its task is not done
 * while theirs is open. Seen 2026-11-11: a leader with five workers working read as Completed.
 *
 * Order, first match wins:
 *  1. Its own status stands when it has no workers, is Completed or snoozed, asks the user
 *     itself, answered the user's message (To read, `answer`), or holds a same-ask fold or an
 *     answer given above (same-ask.ts: `sameAsk`, `answeredFor`), whose memory lives on it.
 *  2. An ask of the user anywhere below, rolled up into `asks` (rollUpAsks, askRollsUp): Needs
 *     you, the asks naming their owners. A worker's approval or a Needs you with no ask is no
 *     question for the leader: it never makes the leader Needs you, so the leader's own report
 *     stands (2026-12-17: a leader read Needs you with no ask over its own Working while a worker
 *     waited on an approval). A worker whose approval came up mid-turn still works (approvalAtWork);
 *     one idle on it is named in the leader's wait.
 *  3. The leader itself, or any worker, is Working: Working.
 *  4. Every worker finished (Completed, or reported done for its lead to close): a leader with a
 *     lead of its own waits on that lead to check and close it, as a finished worker does; one
 *     with none reads To read (Can close). A leader still waiting on its own thing keeps that wait:
 *     its build, a deploy, a time, or another task or a watch that will wake it (`wakes`; 2026-12-25:
 *     a task with a reply due, five triggers and a clock read "its lead, to check the result and close
 *     it" for one reviewer that had finished two weeks before, and woke its lead five times a night).
 *  5. A worker has a result to read: To read.
 *  6. Otherwise (every open worker waits or is snoozed): Waiting.
 * When the answer is the state the leader already reads, its own status stays as it is (its own
 * words are the more exact ones). Only the display changes: phases and worker rows are untouched,
 * and a routine run's self-close is judged on the leader's own status (user-status-sync.ts).
 */
import { LEAD_CLOSE_WAIT, approvalAtWork, type UserStatus, type WaitKind } from './user-status.js';

/** A wait of the leader's own that its workers finishing does not end. */
const OWN_WAITS: ReadonlySet<WaitKind> = new Set<WaitKind>(['outside', 'machine', 'own', 'time']);

const finished = (s: UserStatus): boolean => s.state === 'done' || (s.kind === 'lead' && s.waitingOn === LEAD_CLOSE_WAIT);

function ownStands(own: UserStatus, workers: readonly UserStatus[]): boolean {
  return !workers.length || own.state === 'done' || own.state === 'needs' || !!own.snoozed
    || (own.state === 'read' && own.toRead === 'answer') || !!own.sameAsk || !!own.answeredFor;
}

/** Waits that are its own only while something will wake it (user-status.ts wakesByItself): another
 *  task may be one of the workers that finished, and `other` is a watch or a park with nothing behind it. */
const WAITS_IF_WOKEN: ReadonlySet<WaitKind> = new Set<WaitKind>(['task', 'other']);

function waitsOnItsOwn(own: UserStatus, wakes: boolean): boolean {
  if (own.state !== 'waiting' || !own.kind) return false;
  return OWN_WAITS.has(own.kind) || !!own.transient || (wakes && WAITS_IF_WOKEN.has(own.kind));
}

/** `wakes`: something the leader itself waits on will wake it (user-status.ts wakesByItself). */
export function workerStatus(own: UserStatus, workers: readonly UserStatus[], opts: { hasLeader?: boolean; wakes?: boolean } = {}): UserStatus {
  if (ownStands(own, workers)) return own;
  const keep = (next: UserStatus): UserStatus => (next.state === own.state && next.kind === own.kind ? own : next);
  // No `ask` of its own: the asks stay their owners' (`asks`), or the leader above would carry
  // each one twice (rollUpAsks reads a needs row's own ask too).
  if (own.asks?.length) {
    return keep({ ...words(own), state: 'needs' });
  }
  if (own.state === 'working') return own;
  const open = workers.filter((s) => !finished(s));
  if (open.some((s) => !s.snoozed && (s.state === 'working' || approvalAtWork(s)))) {
    return keep({ ...words(own), state: 'working', waitingOn: 'Its workers are working' });
  }
  if (!open.length) {
    if (waitsOnItsOwn(own, !!opts.wakes)) return own;
    if (opts.hasLeader) return keep({ ...words(own), state: 'waiting', kind: 'lead', waitingOn: LEAD_CLOSE_WAIT });
    return keep({ ...words(own), state: 'read', toRead: 'result', category: 'close',
      waitingOn: 'Its workers have finished: check their results and close it' });
  }
  if (open.some((s) => s.state === 'read')) {
    return keep({ ...words(own), state: 'read', toRead: 'result', category: 'look', waitingOn: 'A worker has a result to read' });
  }
  if (open.some((s) => !s.snoozed && s.state === 'needs' && s.source === 'approval')) {
    return keep({ ...words(own), state: 'waiting', kind: 'task', waitingOn: 'A worker waits on your approval' });
  }
  return keep({ ...words(own), state: 'waiting', kind: 'task', waitingOn: 'Its open workers are waiting or snoozed' });
}

/** Keep context and rolled asks; drop the former state's reason, line and decision. */
function words(s: UserStatus): Pick<UserStatus, 'now' | 'next' | 'at' | 'reportAt' | 'checkedAt' | 'reportBy' | 'reportSessionId' | 'asks' | 'threads' | 'due'> {
  const { now, next, at, reportAt, reportBy, reportSessionId, asks, threads, due } = s;
  // The last look at kept words; an ask's own check stays with the ask.
  const checkedAt = s.state === 'needs' ? undefined : s.checkedAt;
  return Object.fromEntries(Object.entries({ now, next, at, reportAt, checkedAt, reportBy, reportSessionId, asks, threads, due }).filter(([, v]) => v !== undefined));
}
