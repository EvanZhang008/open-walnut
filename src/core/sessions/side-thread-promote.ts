/**
 * Promote a side thread into a real, visible session.
 *
 * A side thread is a taskless hidden fork; promotion is the one transition that
 * makes it ordinary — create the task, point the record at it, and DROP the lane.
 * Losing the lane is what un-hides it: `isListableSession` keys off `lane`, and so
 * do the leak guards (session_list, send targets, frequent dirs, keep-awake, hook
 * dispatch), so a promoted session re-enters all of them for free.
 *
 * The task it creates is exactly what session Fork creates, because a side thread
 * IS a fork: a SIBLING of the parent session's task, grouped with it in the parent
 * task's folder (reusing that folder when it has one). Never a subtask: the two
 * have independent lifecycles, and the shared shape lives in
 * session-controls.createForkSiblingTask.
 *
 * No spawn happens here. The fork's CLI either still runs or cold-`--resume`s on
 * the next send, exactly as any other session does.
 *
 * The task, its project and the lane are written where the session's row is written
 * (session-binding.ts): on a thread a host runs they are that host's fields, and written here they
 * were left out, so the "promoted" session stayed a hidden side thread with no task (2026-12-25).
 *
 * In order: the host is asked what the session is bound to (a read: a host that cannot answer
 * refuses the promote with nothing written), the task is made, the thread is stamped with it, the
 * session is bound to it. A bind its host did not confirm leaves the stamp with the session still
 * a side thread: the thread is offered Promote again and the next promote finishes it with that
 * same task (promoteOwedTo), never a second one.
 */

import { credentialFreeText } from '../credential-text.js';
import { bus, EventNames } from '../event-bus.js';
import { SessionControlError, createForkSiblingTask } from './session-controls.js';
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';

export interface PromoteSideThreadResult {
  taskId: string;
  /** The parent session's task the new task was filed NEXT TO (fork semantics).
   *  Absent when the parent had no task: then it is a top-level Inbox task. */
  siblingOfTaskId?: string;
  /** Folder holding both tasks (reused or freshly created). Absent when the
   *  grouping call failed or there was no sibling to group with. */
  groupId?: string;
  sessionId: string;
}

/** One promote of a thread at a time: its look at the stamp and the stamp itself are a task made and a host asked apart, so two asks side by side would each make a task. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (turns.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  turns.set(key, tail);
  void tail.then(() => { if (turns.get(key) === tail) turns.delete(key); });
  return run;
}

/**
 * The task a stamped promote still owes this thread's session to, if any: the stamp names a task
 * that exists while the session's row still wears a side lane or names no task. Its bind was not
 * confirmed (its host went away just then), or it was promoted on a host before 2026-12-25, when
 * the bind was written on the leader only. The thread list offers Promote again for it
 * (side-thread-manager.ts listThreads) and the next promote finishes it. Nothing is owed once
 * that task has taken another session: a task has one.
 */
export async function promoteOwedTo(
  promotedTaskId: string | undefined,
  row: Pick<SessionRecord, 'claudeSessionId' | 'lane' | 'taskId' | 'legacyTaskId'> | null | undefined,
): Promise<Task | undefined> {
  if (!promotedTaskId || !row) return undefined;
  // Bound to a task now, or once (a merge or a split took it off its task since): it was promoted.
  if (!row.lane && (row.taskId || row.legacyTaskId)) return undefined;
  const { listTasksByIds } = await import('../task-manager.js');
  const task = (await listTasksByIds([promotedTaskId]))[0];
  if (!task) return undefined;
  const { otherTaskSessionIdFor } = await import('./task-session-claim.js');
  return (await otherTaskSessionIdFor(task.id, row.claudeSessionId)) ? undefined : task;
}

/** A refusal with what it leaves behind said after it (the host's own words stay first). */
function refusedSaying(err: unknown, after: string, extra: Record<string, unknown> = {}): unknown {
  if (!(err instanceof SessionControlError)) return err;
  return new SessionControlError(`${err.message} ${after}`, err.statusCode, { ...err.extra, ...extra });
}

/** Whether the parent or the thread works in an incoming-item area. Unknown counts as in one. */
async function sideThreadInArea(parentAreaId: string | undefined, threadAreaId: string | undefined, parentTaskId: string | undefined): Promise<boolean> {
  if (parentAreaId || threadAreaId) return true;
  if (!parentTaskId) return false;
  try {
    const { mayShareTaskContext } = await import('../router/context-sharing.js');
    return !await mayShareTaskContext(parentTaskId, undefined);
  } catch {
    return true;
  }
}

export async function promoteSideThread(
  parentSid: string,
  threadId: string,
  opts?: { title?: string; source?: string },
): Promise<PromoteSideThreadResult> {
  return inTurn(`${parentSid}\n${threadId}`, async () => {
    const { getSideQuestion, markThreadPromoted } = await import('../side-questions.js');
    const entry = await getSideQuestion(parentSid, threadId);
    if (!entry?.threadSessionId) throw new SessionControlError('Side thread not found', 404);
    const sessionId = entry.threadSessionId;

    const { getSessionByClaudeId, updateSessionRecord, emitSessionStatusChanged } =
      await import('../session-tracker.js');
    const threadRecord = await getSessionByClaudeId(sessionId);
    if (!threadRecord) throw new SessionControlError('Side thread session not found', 404);
    // A second promote would mint a second task and re-point the record at it,
    // orphaning the first — refuse instead (double-click, stale client). One whose
    // session never joined its task is finished instead, with that task.
    const owed = await promoteOwedTo(entry.promotedTaskId, threadRecord);
    if (entry.promotedTaskId && !owed) {
      throw new SessionControlError('Side thread already promoted', 409, { code: 'already_promoted' });
    }

    // A thread on a session that is working a task becomes a SIBLING of that task,
    // grouped with it (identical to session Fork); an ad-hoc session's thread has
    // nothing to be a sibling of, so it becomes a top-level Inbox task.
    const parentRecord = await getSessionByClaudeId(parentSid);
    const siblingOfTaskId = parentRecord?.taskId?.trim() || undefined;
    // A side thread of incoming-item area work may answer questions, but promoting it would
    // make an ordinary task outside the area holding the area's conversation. Refused before
    // any write (router/context-sharing.ts keeps the area rule).
    if (await sideThreadInArea(parentRecord?.profile?.areaId, threadRecord.profile?.areaId, siblingOfTaskId)) {
      throw new SessionControlError('A side thread of incoming-item area work stays a side thread. Nothing was promoted.', 409, { code: 'area_scoped' });
    }
    // A thread its host cannot bind to a task is refused here, before the task is made: a task
    // made for a thread that then stays a side thread is a task nobody can work. A read there.
    const { hostBindingOf, bindSession } = await import('./session-binding.js');
    if (!owed) {
      const asked = await hostBindingOf(sessionId).catch((err: unknown) => { throw refusedSaying(err, 'Nothing was promoted.'); });
      // The host took its time: the thread is read again (deleted meanwhile, it is not promoted).
      if (asked) {
        const now = await getSideQuestion(parentSid, threadId);
        if (!now?.threadSessionId) throw new SessionControlError('Side thread not found', 404);
        entry.archivedAt = now.archivedAt;
      }
    }
    // A thread's label is a NAME only when someone (a human, or the auto-titler)
    // actually named it. The client mints the chip's label by truncating the
    // question itself, and passing THAT through as the task title is how a task —
    // and the session record promote points at it — ended up wearing 100+ chars of
    // raw prompt in the shape `<first 48 chars of the question>… - fork of <source>`
    // (2026-09-11, session 85acbbad: unreadable in session_list, and another session
    // picked the wrong recipient off that list). isDerivedLabel is the same "nobody
    // has named this yet" test the auto-titler uses. Undefined here hands the naming
    // to createForkSiblingTask: `Fork of <source>` now, `<2-4 word label> - fork of
    // <source>` moments later, and the session record follows both.
    const rawLabel = opts?.title?.trim() || entry.title?.trim() || undefined;
    const { isDerivedLabel } = await import('./side-thread-title.js');
    const threadLabel = rawLabel && !isDerivedLabel(rawLabel, entry.question)
      ? rawLabel
      : undefined;

    const { addTask, linkSession, linkSessionSlot } = await import('../task-manager.js');
    let groupId: string | undefined;
    let task: Task;
    if (owed) {
      task = owed;
      log.session.info('side thread promote: finishing one whose session never joined its task', {
        parentSid, threadId, sessionId, taskId: task.id,
      });
    } else if (siblingOfTaskId) {
      const created = await createForkSiblingTask(siblingOfTaskId, {
        // A known label short-circuits the background refine; without one the
        // thread's first question is what gets summarized (same as a fork's message).
        titlePrefix: threadLabel,
        prompt: entry.question,
        description: entry.question,
        source: 'side-thread-promote',
      });
      task = created.task;
      groupId = created.groupId;
    } else {
      ({ task } = await addTask({
        // A code or a password never names the task (credential-text.ts).
        title: threadLabel || credentialFreeText(entry.question),
        description: entry.question,
        // A person clicked "promote" — same board default as any hand-made task.
        pinned: true,
      }));
    }

    if (!owed) {
      await (await import('../recent-task-touch.js')).recordRecentTaskTouch(task.id, opts?.source ?? 'ui', task.created_at);

      // Stamp BEFORE the record update: the guard above keys off this stamp, so
      // a partial failure below must leave the guard armed — a retry after a failed
      // record write would otherwise mint a SECOND task (the exact outcome the 409
      // refuses). A stamped-but-hidden thread is recoverable (the next promote
      // finishes it with this task); a duplicate task is not.
      const stamped = await markThreadPromoted(parentSid, threadId, task.id);
      if (!stamped) {
        log.session.warn('side thread promote: entry vanished before stamp — promote proceeds, 409 guard is unarmed', {
          parentSid, threadId, taskId: task.id,
        });
      }
    }

    // Promoting a FILED thread implies restoring it: "this aside is real work now" is
    // strictly stronger than "keep it around". Without this, a thread promoted out of
    // the Archived shelf would hand its task a dead, archived session — a task that
    // can never be worked. Cheaper and clearer than refusing the promote.
    if (entry.archivedAt) {
      const { setSideThreadArchived } = await import('../side-questions.js');
      await setSideThreadArchived(parentSid, threadId, false);
    }
    // Taking the lane off un-hides the session (see the file header). The row and the live
    // session take the binding together, on the server that judges the session.
    const binding = { lane: null, taskId: task.id, project: task.project ?? '' };
    await bindSession(sessionId, binding)
      // A lost answer: the same binding again changes nothing where it was taken.
      .catch((err: unknown) => {
        if (err instanceof SessionControlError && err.extra?.code === 'host_unconfirmed') return bindSession(sessionId, binding);
        throw err;
      })
      .catch((err: unknown) => {
        log.session.warn('side thread promote: the task is made, its session is not bound to it yet', {
          parentSid, threadId, sessionId, taskId: task.id, error: err instanceof Error ? err.message : String(err),
        });
        // Only a host that did not take the binding leaves something to try again.
        const byHost = err instanceof SessionControlError && String(err.extra?.code ?? '').startsWith('host_');
        throw byHost
          ? refusedSaying(err, 'The task is made and waits for this side thread: press Promote again once its host answers.', { taskId: task.id })
          : err;
      });
    const updated = await updateSessionRecord(sessionId, {
      title: task.title,
      archived: false,
      archive_reason: '',
    });
    // The session was invisible until this write, so nothing else would tell the
    // UI it now exists.
    emitSessionStatusChanged(updated, {}, ['*']);

    // The background title refine (createForkSiblingTask) races this re-point: if it
    // landed FIRST, `task.title` above is already stale and its own session sync
    // found a row still wearing the `Side: …` label. Re-reading the TASK converges
    // both orders on the same answer, and it may only replace the title written
    // just above. AFTER the emit, so the UI never receives the stale one last.
    const { adoptForkTaskTitle } = await import('./fork-session-title.js');
    await adoptForkTaskTitle(task.id, [task.title]);

    // Same two-step link the runner performs when a fork's session starts: the slot
    // drives the task's session badge, `linkSession` fills session_ids.
    try {
      await linkSessionSlot(task.id, sessionId, 'exec');
      const { task: linked } = await linkSession(task.id, sessionId);
      bus.emit(EventNames.TASK_UPDATED, { task: linked }, ['web-ui'], { source: 'side-thread-promote' });
    } catch (err) {
      log.session.warn('side thread promote: task link failed', {
        taskId: task.id, sessionId, error: err instanceof Error ? err.message : String(err),
      });
    }

    log.session.info('side thread: promoted to task', {
      parentSid, threadId, sessionId, taskId: task.id, siblingOfTaskId, groupId,
    });

    return {
      taskId: task.id,
      ...(siblingOfTaskId ? { siblingOfTaskId } : {}),
      ...(groupId ? { groupId } : {}),
      sessionId,
    };
  });
}
