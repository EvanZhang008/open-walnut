/**
 * The date of a hand-back at a session's turn's end, heard after this server was away: one rule for every way such an
 * end comes in (phase.ts movePhase, which they all pass).
 *
 * While the companion led, a session or a person changed a task's phase through it, and that is written in its journal
 * with the time it was done. A host's word of the turn's end may be heard first: by the adoption of a session, the
 * connection's look, a live end, the health look. A hand-back dated now would win over what is not read yet, and a task
 * its session had set to wait would read "needs you" for good. Nothing waits for that journal, since a task whose
 * session is over reads "It stopped, and nothing will wake it" until it is handed back. So while it may hold a word of
 * the absence (companionUnread, the question an owed start asks), the hand-back is dated no later than the phase it
 * ends: whatever was made of the task after that stands, whenever it is drained.
 *
 * What is drained then may be a phase its session took up again before that end. Once the journal is read to its end
 * such a task is handed back again, dated now (handBackAgainOnceRead). In memory: after a restart the 30 s look does
 * it, by when the phase was made (task-field-times.ts phaseMadeAt). A phase a person picked is their last word, and
 * neither takes it back.
 */
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { log } from '../../logging/index.js';
import { isFollower } from '../server-role.js';
import { phaseAskedAt, phaseMadeAt, phaseTimeOf } from '../task-field-times.js';
import type { Task } from '../types.js';
import { companionConfigured } from './companion-read.js';
import { companionUnread } from './companion-start-wait.js';

/** Tasks handed back before the companion's journal was read: whose turn ended, when that was heard, and whether cleanly. */
const early = new Map<string, { sid: string; heardAt: number; clean: boolean }>();

/** The companion may hold a word of the absence that is not read here yet. Never throws: where that cannot be told, it may. In memory once it was read; else the kept answer whether one is set up. */
async function companionMayHold(): Promise<boolean> {
  try {
    return !isFollower() && await companionUnread() && await companionConfigured();
  } catch {
    return true;
  }
}

/**
 * When a hand-back of `task` counts from, or undefined: now. A message that asked for the task since its phase began
 * is part of what ends: what was made of the task before it is over.
 */
export async function handBackDate(task: Readonly<Task>): Promise<number | undefined> {
  const since = Math.max(phaseTimeOf(task), phaseAskedAt(task));
  return since && await companionMayHold() ? since : undefined;
}

/** A hand-back dated by handBackDate was made. */
export function noteEarlyHandBack(taskId: string, sid: string, clean: boolean): void {
  early.set(taskId, { sid, heardAt: Date.now(), clean });
}

/** A drain of the companion's journal ended (offline-handover.ts): read to its end, what it put back to work before the turn's end heard here is handed back. Never throws. */
export function handBackAgainOnceRead(): Promise<void> {
  return again = handBackAgain();
}
let again: Promise<void> = Promise.resolve();

async function handBackAgain(): Promise<void> {
  if (!early.size || homeWritesStopped() || await companionMayHold()) return;
  const tasks = [...early];
  early.clear();
  const [{ getTask }, { handBackTaskOnSessionEnd }] = await Promise.all([import('../task-manager.js'), import('../phase.js')]);
  for (const [taskId, { sid, heardAt, clean }] of tasks) {
    try {
      const putBack = (t: Readonly<Task>): boolean => t.phase === 'IN_PROGRESS' && phaseMadeAt(t) <= heardAt;
      if (putBack(await getTask(taskId))) await handBackTaskOnSessionEnd(taskId, sid, 'companion-read', { turnEnd: clean, shouldApply: putBack });
    } catch (err) {
      log.session.info('offline handover: a task the companion\'s journal put back to work was not handed back; the next look at its session does it', { taskId, sessionId: sid, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

/** Tests only: what the last read of the companion's journal handed back again is over. */
export const _handedBackAgainForTesting = (): Promise<void> => again;

/** Tests only. */
export function _resetHandBackDateForTesting(): void {
  early.clear();
}
