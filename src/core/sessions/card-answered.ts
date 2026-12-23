/**
 * A task that pointed its decision at a card (org/card-pointer.ts) is told when he answered there:
 * his words reach only the card's own task (thread-reply.ts), and the pointing task has no clock of
 * its own. One note per pointer, to its session stopped or not (a wait's clock resumes one too),
 * marked on its report before the send. A fold made by words alone is not this (ask-answer.ts
 * tellFoldAnswered).
 */
import { log } from '../../logging/index.js';
import { hisWordsSince } from '../org/card-pointer.js';

/** His words on the card, at most this many characters. */
const WORDS_MAX = 400;
const q = (s: string, max: number) => {
  const chars = Array.from(s.replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : chars.join('');
};

export async function tellCardAnswered(taskId: string): Promise<boolean> {
  const { getTask, taskStoreSnapshot } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  const ref = task?.status_report?.decision_owner;
  if (!task || !ref?.thread || ref.told_at || task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only) return false;
  const { readThreads } = await import('../org/threads-store.js');
  const card = (await readThreads(ref.taskId)).threads.find((t) => t.id === ref.thread);
  const words = card ? hisWordsSince(card, ref.at) : [];
  if (!card || !words.length) return false;
  const all = await taskStoreSnapshot();
  // A team he stopped is not woken (team_stop); nor is an Org node while the org is off.
  if (all.some((t) => t.team_stop?.members?.some((m) => m.id === taskId))) return false;
  const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
  if (isOrgNode(task) && !(await isOrgEnabled())) return false;
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { pickDeliverySession } = await import('../routines/session-target.js');
  const target = pickDeliverySession(await getSessionsForTask(taskId).catch(() => []));
  if (!target) return false;
  // Marked first: two passes never send two notes.
  const { markCardAnswerTold } = await import('./report-set.js');
  if (!(await markCardAnswerTold(taskId, ref.thread))) return false;
  const holder = all.find((t) => t.id === ref.taskId);
  const body = [
    `He answered on card ${card.id} "${q(card.title, 80)}" of "${q(holder?.title ?? ref.taskId, 80)}" (${ref.taskId}), which you said asks your decision.`,
    `His words there: "${q(words.join(' / '), WORDS_MAX)}"`,
    'Act on it, do not ask him again. The task that holds the card may write to you too.',
  ].join('\n');
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
  const { sendMessageToSession } = await import('../session-message-queue.js');
  const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
  try {
    await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
      kind: 'trigger', attrs: { from: 'Walnut: your decision was answered', note: 'he answered on the card you pointed at' }, body,
    }), { source: WAIT_UNTIL_SEND_SOURCE, taskId });
  } catch (err) {
    log.task.warn('card answered: note not delivered', { taskId, threadId: card.id, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
  log.task.info('card answered: the task that pointed at it told', { taskId, holder: ref.taskId, threadId: card.id });
  return true;
}
