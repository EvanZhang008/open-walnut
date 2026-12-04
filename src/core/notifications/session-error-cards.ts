/**
 * The lifecycle of a session's error cards (keyed `session:<sid>`, or `task:<id>` for a start
 * that never made a session): which are failing, which task each session card belongs to, and
 * which success signal retires them.
 *
 * A card retires on its session's next clean result, or when its task moves on: a clean turn in
 * another of the task's sessions, or the task completing. That second way needs the card's task,
 * and not every producer knows it: a parked delivery's error carries only its session id
 * (providers/claude-code-session.ts reportParkedBatch), as do cards the log bridge raises on its
 * own. 2026-12-04: a reviewer task was sent a message after its folder was removed; the parked
 * message's card had no task, so the sender closing that task retired nothing, and the card kept
 * the sessions health alarm red. So the task is read from the session's own record whenever a
 * producer leaves it out (markFailing), for every producer at once.
 *
 * Its own module so the lifecycle is unit-testable without booting the server
 * (tests/core/notifications/session-error-cards.test.ts).
 */

import { createRecoveryTransitionTracker } from './recovery-transition.js';

export interface SessionErrorCardsDeps {
  /** The task a session belongs to, from its record (null: unknown or none). */
  taskOfSession: (sessionId: string) => Promise<string | null | undefined>;
  /** Whether a task is finished (COMPLETE or gone): nothing of it waits on a card any more. */
  taskDone: (taskId: string) => Promise<boolean>;
  /** Retire the cards of these condition keys (the server's publishRecovery). */
  publishRecovery: (keys: string[]) => unknown;
}

export interface SessionErrorCards {
  /** The condition key of a session's error family. */
  keyOf: (sessionId: string) => string;
  /**
   * A card for `key` was raised: mark it failing and, for a session card, tie it to its task
   * (`taskId` when the producer knows it, else the session record's). Resolves to that task and
   * whether the card still stands: not when a clean result retired it during the lookup, nor when
   * its task already finished (its completion's retire ran before this card existed). A card that
   * no longer stands is not published.
   */
  markFailing: (key: string, taskId?: string | null) => Promise<{ taskId?: string; stands: boolean }>;
  /** Tie a session's card to its task (the boot seeding from the store). */
  tieToTask: (taskId: string, sessionId: string) => void;
  /**
   * A clean result of `sessionId`, or `taskId` moved on (`taskMovedOn`: a clean turn of the task
   * elsewhere, or its completion): retire what that settles. Cheap for what never failed.
   */
  recover: (sessionId: string | undefined, taskId: string | undefined, opts?: { taskMovedOn?: boolean }) => void;
  isFailing: (key: string) => boolean;
  /** The sessions with a failing card, by task (tests). */
  sessionsOf: (taskId: string) => ReadonlySet<string> | undefined;
}

const SESSION_PREFIX = 'session:';

export function createSessionErrorCards(deps: SessionErrorCardsDeps): SessionErrorCards {
  const tracker = createRecoveryTransitionTracker();
  const failingByTask = new Map<string, Set<string>>();
  const keyOf = (sessionId: string) => `${SESSION_PREFIX}${sessionId}`;

  const tieToTask = (taskId: string, sessionId: string) => {
    const set = failingByTask.get(taskId) ?? new Set<string>();
    set.add(sessionId);
    failingByTask.set(taskId, set);
  };

  return {
    keyOf,
    tieToTask,
    isFailing: (key) => tracker.isFailing(key),
    sessionsOf: (taskId) => failingByTask.get(taskId),

    async markFailing(key, taskId) {
      tracker.observe(key, true);
      const sessionId = key.startsWith(SESSION_PREFIX) ? key.slice(SESSION_PREFIX.length) : '';
      const tid = taskId || (sessionId ? (await deps.taskOfSession(sessionId).catch(() => null)) : null) || undefined;
      // A clean result that landed during the lookup already retired it.
      if (!tracker.isFailing(key)) return { taskId: tid, stands: false };
      // Its task finished before the card existed: the completion's retire already ran, so a card
      // raised now would wait on nothing for good.
      if (tid && await deps.taskDone(tid).catch(() => false)) {
        tracker.forget(key);
        return { taskId: tid, stands: false };
      }
      if (tid && sessionId && tracker.isFailing(key)) tieToTask(tid, sessionId);
      return { taskId: tid, stands: tracker.isFailing(key) };
    },

    recover(sessionId, taskId, opts = {}) {
      const keys: string[] = [];
      if (sessionId && tracker.isFailing(keyOf(sessionId))) {
        tracker.forget(keyOf(sessionId));
        keys.push(keyOf(sessionId));
      }
      // The task's work went on without the session that failed (a clean turn in another of its
      // sessions, or the task completed): that session's error is over too.
      // 2026-11-05: cards of sessions killed while they booted stayed after their tasks ran again
      // elsewhere, since only the dead session's own next result retired them.
      if (taskId && opts.taskMovedOn) {
        for (const sid of failingByTask.get(taskId) ?? []) {
          if (sid === sessionId) continue;
          if (tracker.isFailing(keyOf(sid))) {
            tracker.forget(keyOf(sid));
            keys.push(keyOf(sid));
          }
        }
        failingByTask.delete(taskId);
      } else if (taskId && sessionId) {
        failingByTask.get(taskId)?.delete(sessionId);
      }
      if (taskId && tracker.isFailing(`task:${taskId}`)) {
        tracker.forget(`task:${taskId}`);
        keys.push(`task:${taskId}`);
      }
      if (keys.length > 0) void deps.publishRecovery(keys);
    },
  };
}
