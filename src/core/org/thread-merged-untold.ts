/**
 * The questions that tasks put on cards themselves, brought under another task's card by a merge and answered by the user there, whose task has no
 * record that it was told: his words went to the session of the card's own task. Counted and never touched. Since sessions/decision-twins.ts
 * followMerged, such a task follows its question (Task.card_follows) and is told; one brought before that follows nothing.
 *
 * Asked for once, right after followMerged came: a question it told of may count here again once its card has ended, as the follow is gone.
 *
 * Numbers only, by the day of the merge. Whether another word reached that task is stored nowhere, so the count is the most it can be. A
 * question a report asked is told by the report's own pointer (leftToMerged): it is left out while the merged card or the report still shows
 * it was one, and is counted in `card_gone` once neither does.
 */
import type { Task } from '../types.js';
import { sameDecisionId } from './ask-id-words.js';
import type { OrgThread } from './threads-model.js';
import { isAskThread } from './ask-thread-mark.js';
import { askKey } from '../same-ask.js';
import { hisRepliesSince } from './card-pointer.js';
import { repliesOn } from './thread-return.js';

export interface MergedUntold {
  /** Questions of other tasks that a merge brought onto a card, and of those the ones he wrote to or picked on there since. */
  brought: number; answered: number;
  /** Of `answered`: told by another record (a report's own question, or one its task follows). */
  told_otherwise: number;
  /** Of `answered`: nothing says the task was told, by the time of the merge. */
  never_told: { last_7_days: number; older: number };
  /** Of `never_told`: the task that asked is completed; and the merged card's own record is gone, so it may have been a report's question. */
  task_done: number; card_gone: number;
}

export const nothingMerged = (): MergedUntold => ({ brought: 0, answered: 0, told_otherwise: 0, never_told: { last_7_days: 0, older: 0 }, task_done: 0, card_gone: 0 });

const WEEK = 7 * 86_400_000;

/** The card `t` of `node`, among its cards `rows`, counted into what `into` gives for the task that asked. Pure. */
export function countMerged(t: OrgThread, node: string, rows: readonly OrgThread[], byId: ReadonlyMap<string, Task>, now: number, into: (asker: string) => MergedUntold): void {
  if (t.movedTo || t.mergedInto) return;
  for (const r of repliesOn(t)) {
    const by = r.by?.startsWith('task:') ? r.by.slice(5).split(' ')[0]! : undefined, from = r.was?.thread;
    if (r.kind !== 'ask' || !r.askId || !r.ask || !from || !by || by === node) continue;
    const to = into(by), at = t.wasBy?.[from]?.at ?? r.at, asker = byId.get(by), card = rows.find((x) => x.id === from);
    to.brought += 1;
    if (!hisRepliesSince(t, { taskId: node, thread: t.id, at, decisionId: r.askId, askKey: askKey(r.ask) }).length) continue;
    to.answered += 1;
    if ((card && isAskThread(card)) || sameDecisionId(asker?.status_report?.ask_id, r.askId)
      || [...(asker?.card_follows ?? []), ...(asker?.pick_follows ?? [])].some((f) => f.node === node && f.threadId === t.id && sameDecisionId(f.decision, r.askId))) { to.told_otherwise += 1; continue; }
    to.never_told[now - Date.parse(at) <= WEEK ? 'last_7_days' : 'older'] += 1;
    if (asker?.phase === 'COMPLETE') to.task_done += 1;
    if (!card) to.card_gone += 1;
  }
}
