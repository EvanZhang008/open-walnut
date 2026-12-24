/**
 * A task that pointed its decision at a card (org/card-pointer.ts) is told when he replied there:
 * his words reach only the card's own task (thread-reply.ts), and the pointing task has no clock of
 * its own. One note per pointer, to its session stopped or not (a wait's clock resumes one too),
 * marked on its report before the send and unmarked when the send fails. Tried when its status
 * changes (user-status-sync.ts) and again on every pass of the needs re-check clock until it went
 * (runCardAnswers). A fold made by words alone is not this (ask-answer.ts tellFoldAnswered).
 */
import { log } from '../../logging/index.js';
import { withoutCredentials } from '../credential-text.js';
import { hisAnswersSince } from '../org/card-pointer.js';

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
  const words = card ? hisAnswersSince(card, ref) : [];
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
  const toldAt = new Date().toISOString();
  if (!(await markCardAnswerTold(taskId, ref.thread, toldAt))) return false;
  const holder = all.find((t) => t.id === ref.taskId);
  const body = [
    `He replied on card ${card.id} "${q(card.title, 80)}" of "${q(holder?.title ?? ref.taskId, 80)}" (${ref.taskId}), which you said asks your decision.`,
    // Masked before the cut, so no part of a value survives it.
    `He wrote there: "${q(withoutCredentials(words.join(' / ')), WORDS_MAX)}"`,
    // Why a new ask: any reply of his ends the decision a card asked (his words, 2026-12-23).
    'His reply ended that decision there. If it decides yours, act on it and do not ask him again; if you still need him after the card\'s task answered him, ask it as a new decision.',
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
    await markCardAnswerTold(taskId, ref.thread, toldAt, true);
    return false;
  }
  log.task.info('card answered: the task that pointed at it told', { taskId, holder: ref.taskId, threadId: card.id });
  return true;
}

/**
 * Every task whose pointer to a card reads answered and was not told: the clock's catch-up for a
 * send that failed, a session that was not there, or a restart between the status and the mark.
 * The tasks told now. Exported for the clock and tests.
 */
export async function runCardAnswers(): Promise<string[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const due = (await taskStoreSnapshot()).filter((t) => {
    const ref = t.status_report?.decision_owner;
    return !!ref?.thread && !ref.told_at && !!t.user_status?.sameAsk?.answered && t.user_status.sameAsk.id === ref.taskId;
  });
  const told: string[] = [];
  for (const task of due) if (await tellCardAnswered(task.id)) told.push(task.id);
  return told;
}
