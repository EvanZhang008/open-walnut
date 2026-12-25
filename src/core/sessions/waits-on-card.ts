/**
 * The line on a session's next message that says which card its ask to the user waits on, for a session
 * that pointed it there in a side question (ask-repeat.ts): its conversation holds no word of it. Starts no turn.
 *
 * Its key names the card, and it rides only while it is true, read as each message is sent
 * (status-push.ts pendingLiveStatusNote): the stored report points at that card, the card holds that
 * decision, and the note with his answer has not gone. However the wait ends (the card closed, merged into
 * another matter, moved or gone, the session asks something else), nothing has to take the line back
 * (2026-12-25, a review: a card closed with no answer left it up, and his answer in the task itself
 * came behind "he answers it there").
 */
import { log } from '../../logging/index.js';
import { rideLine, unrideLine } from './status-riding.js';

const PREFIX = 'waits-on:';
const keyOf = (taskId: string, threadId: string): string => `${PREFIX}${taskId}:${threadId}`;

/** Whether the task's stored ask waits on that card now, with no note of his answer there sent yet. What cannot be read does not. */
async function waitsOn(taskId: string, threadId: string): Promise<boolean> {
  try {
    const [{ getTask }, { readThreads }, { cardPointed, pointsAtCard }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js'), import('../org/card-pointer.js')]);
    const report = (await getTask(taskId)).status_report;
    const ref = report?.state === 'needs' ? report.decision_owner : undefined;
    if (!ref?.thread || ref.told_at || ref.apart) return false;
    const [owner, { threads }] = await Promise.all([getTask(ref.taskId), readThreads(ref.taskId)]);
    return pointsAtCard(ref, ref.taskId, threadId, threads) && !!cardPointed(owner, threads, ref);
  } catch (err) {
    log.session.debug('waits on card: the pointer was not read', { taskId, threadId, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** Put `line` on the session's next message, once the report is stored and only when it points at that card. */
export async function rideWaitsOn(sessionId: string, taskId: string, threadId: string, line: string): Promise<void> {
  if (await waitsOn(taskId, threadId)) rideLine(sessionId, keyOf(taskId, threadId), line);
}

/** The session was told how that card went: the line on it is over. */
export function endWaitsOn(sessionId: string, taskId: string, threadId: string): void {
  unrideLine(sessionId, keyOf(taskId, threadId));
}

/** Of the keys riding a session's next message, the lines of this kind that are not true now. */
export async function untrueWaits(keys: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const key of keys) {
    if (!key.startsWith(PREFIX)) continue;
    const at = key.lastIndexOf(':');
    if (!(await waitsOn(key.slice(PREFIX.length, at), key.slice(at + 1)))) out.add(key);
  }
  return out;
}
