/**
 * How a paced resume (resume-pace.ts) shows: the task's `start_queue` line, so its status, its page and
 * task_get say in one line that the message waits for an overloaded machine and goes on by itself, and
 * the reason under the waiting message in the session. Only what is shown: the wait itself is read from
 * the queue, and an entry nothing waits behind any more is dropped by the start queue's pass (servePaced).
 */
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import { thisMachine } from '../own-machine.js';
import { overloadWaitReason, OVERLOAD_WAIT_PREFIX } from '../../providers/host-wait-words.js';
import type { StartQueueEntry, Task } from '../types.js';
import { LOCAL_HOST } from './host-admission.js';
import { thisHostKey } from './session-row-owner.js';

export const RESUME_PACE_SOURCE = 'resume-pace';

export interface ShownWait { sessionId: string; taskId?: string; host: string; reason: string; rowIds?: string[] }

/** A host as its reader knows it: on a host's own server, by the name the leader gave it. */
const nameOf = (host: string): string => (host === LOCAL_HOST ? thisHostKey() || thisMachine() : host);

async function writeEntry(taskId: string, patch: (cur: Task) => Partial<Task> | null): Promise<void> {
  // A host's own server keeps a copy of the tasks: the leader writes the line (writeLine).
  if (thisHostKey()) return;
  const { updateTaskRaw } = await import('../task-manager.js');
  const { START_QUEUE_SOURCE } = await import('./start-queue.js');
  await updateTaskRaw(taskId, patch, { emitEvent: true, push: false, source: START_QUEUE_SOURCE });
}

/** The task's line. Alone, for a session its host delivers to: that host keeps the messages and says so in the chat. */
export async function writeLine(w: ShownWait, still: () => boolean = () => true): Promise<void> {
  if (!w.taskId) return;
  await writeEntry(w.taskId, (cur) => {
    const had = cur.start_queue;
    // A finished task shows Done; a start that waits has its own line.
    if (!still() || cur.phase === 'COMPLETE' || (had && !had.paced)) return null;
    if (had?.held_session === w.sessionId && had.host === w.host && had.reason === w.reason) return null;
    const entry: StartQueueEntry = {
      at: had?.held_session === w.sessionId ? had.at : new Date().toISOString(), parent_id: cur.id, caller_sid: '',
      source: RESUME_PACE_SOURCE, host: w.host, reason: w.reason, held_session: w.sessionId, paced: true, params: {},
    };
    return { start_queue: entry };
  });
}

/** `still`: asked again as it is written, for the wait may have ended meanwhile. Never throws. */
export async function showResumeWait(w: ShownWait, still: () => boolean): Promise<void> {
  try {
    const { noteHeld } = await import('../../providers/line-consumption.js');
    const rowIds = w.rowIds ?? (await (await import('../session-message-queue.js')).getQueue(w.sessionId)).filter((r) => r.status === 'pending').map((r) => r.id);
    if (!still()) return;
    const reason = overloadWaitReason(nameOf(w.host), w.reason);
    noteHeld(w.sessionId, rowIds, reason);
    bus.emit(EventNames.SESSION_DELIVERY_HELD, { sessionId: w.sessionId, messageIds: rowIds, reason }, ['main-ai'], { source: RESUME_PACE_SOURCE });
    await writeLine(w, still);
  } catch (err) {
    log.session.warn('paced resume: the wait could not be shown', { sessionId: w.sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The wait is over: the line goes, and so does the reason under its messages. Never throws. */
export async function hideResumeWait(sessionId: string, taskId: string | undefined, over: () => boolean): Promise<void> {
  try {
    const { heldRows, releaseHeld } = await import('../../providers/line-consumption.js');
    if (!over()) return;
    releaseHeld(sessionId, [...(heldRows(sessionId) ?? [])].filter(([, why]) => why.startsWith(OVERLOAD_WAIT_PREFIX)).map(([id]) => id));
    if (taskId) await writeEntry(taskId, (cur) => (over() && cur.start_queue?.paced && cur.start_queue.held_session === sessionId ? { start_queue: null as never } : null));
  } catch (err) {
    log.session.warn('paced resume: the ended wait still shows', { sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The host that runs this session says it waits there for room (session-channel/host-live.ts). */
async function hostSaysItWaits(sessionId: string): Promise<boolean> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  return sessionRunner.deliveryWait(sessionId)?.reason.startsWith(OVERLOAD_WAIT_PREFIX) === true;
}

/** A line younger than this stays while its wait is being read again: a restart fills the index first. */
const FRESH_MS = 60_000;
const seen = new Map<string, number>();

/** The start queue's pass over a paced line (start-queue.ts): 'held' while its message waits, else it goes. */
export async function servePaced(task: Pick<Task, 'id'>, entry: StartQueueEntry): Promise<'held' | 'dropped'> {
  const sid = entry.held_session!;
  const { waitsForRoom } = await import('./resume-pace.js');
  if (waitsForRoom(sid) || await hostSaysItWaits(sid)) { seen.set(sid, Date.now()); return 'held'; }
  const first = seen.get(sid) ?? Date.now();
  seen.set(sid, first);
  if (Date.now() - first < FRESH_MS) return 'held';
  seen.delete(sid);
  await writeEntry(task.id, (cur) => (cur.start_queue?.paced && cur.start_queue.at === entry.at ? { start_queue: null as never } : null));
  return 'dropped';
}

/** A person's Start now (true) or Cancel (false) on that line. */
export async function personEndsPace(task: Pick<Task, 'id' | 'title'>, entry: StartQueueEntry, startNow: boolean): Promise<{ taskId: string; title: string; started: boolean; sessionId?: string }> {
  const sid = entry.held_session!;
  const { cancelResumeWait, resumeNow, waitsForRoom } = await import('./resume-pace.js');
  if (!startNow && !waitsForRoom(sid) && await hostSaysItWaits(sid)) {
    const { QuickStartError } = await import('./quick-start.js');
    throw new QuickStartError(`Not cancelled: the message waits on ${entry.host}, which runs this session. Cancel the message itself in the session.`, 409);
  }
  let started = startNow ? await resumeNow(sid) : (await cancelResumeWait(sid), false);
  // Its messages are on the host that runs it: a person's kick there lets them go (its Cancel is each message's own).
  if (startNow && !started && await hostSaysItWaits(sid)) {
    bus.emit(EventNames.SESSION_SEND, { sessionId: sid, taskId: task.id, message: '' }, ['session-runner'], { source: 'web-ui-retry' });
    started = true;
  }
  await writeEntry(task.id, (cur) => (cur.start_queue?.paced && cur.start_queue.held_session === sid ? { start_queue: null as never } : null));
  return { taskId: task.id, title: task.title, started, sessionId: sid };
}
