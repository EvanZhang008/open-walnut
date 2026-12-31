/**
 * The questions that tasks put on cards themselves, brought under another task's card by a merge and answered by the user there: whether the task
 * that asked was told his answer. His words go to the session of the card's own task, so the asker hears them only by the follow the merge gives it
 * (sessions/decision-twins.ts followMerged, sessions/card-answered.ts). Counted and never touched; one is told again by hand alone (tellMergedAnswer).
 *
 * What says so, by ids: the asker's record of answers it was told (Task.answers_told), a follow that was told something, or one that was not. An
 * answer told before that record was kept, whose follow ended with the card, left nothing: it is `no_record`, neither told nor lost, and so is one
 * brought by a merge that gave no follow. A question a report asked is told by the report's own pointer (leftToMerged): known while the merged card
 * or the report still shows it was one, `no_record` once neither does. Ids, times and numbers only.
 */
import type { Task } from '../types.js';
import { leftUntold } from '../sessions/pick-follow.js';
import { sameDecisionId } from './ask-id-words.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';
import { isAskThread } from './ask-thread-mark.js';
import { exactWords } from '../same-ask.js';
import { hisRepliesSince } from './card-pointer.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { repliesOn } from './thread-return.js';

interface ByAge { last_7_days: number; older: number }
export interface MergedUntold {
  /** Questions of other tasks that a merge brought onto a card, and of those the ones he wrote to or picked on there since. */
  brought: number; answered: number;
  /** Of `answered`: the asker was told, or has it by its report's own pointer. */
  told: number; told_by_report: number;
  /** Of `answered`, by the time of the merge: the asker was not told; and nothing says whether it was. */
  not_told: ByAge; no_record: ByAge;
}

/** One answer whose asker was not told, or of which nothing says it was. */
export interface UntoldAnswer {
  record: 'not_told' | 'no_record';
  asked_by: string; question: string; card: string; card_of: string;
  merged_at: string; answered_at: string; how: 'choice' | 'words';
  /** The asker is open, and no report of it was stored since he answered. */
  still_waits: boolean;
  task_done: boolean;
  /** He wrote on that card after this answer. */
  wrote_later: boolean;
}

export const nothingMerged = (): MergedUntold => ({ brought: 0, answered: 0, told: 0, told_by_report: 0, not_told: { last_7_days: 0, older: 0 }, no_record: { last_7_days: 0, older: 0 } });

const WEEK = 7 * 86_400_000;

/** A question a merge brought there: the task that asked it, his words to it since, and what says that task was told them. */
export interface MergedQuestion { id: string; ask: string; key: string; asker: string; mergedAt: string; replies: ThreadMessage[]; told: 'yes' | 'by_report' | 'no' | 'unknown' }

/** Those of the card `t` of `node`, among its cards `rows`. Pure. */
export function mergedQuestions(t: OrgThread, node: string, rows: readonly OrgThread[], byId: ReadonlyMap<string, Task>): MergedQuestion[] {
  if (t.movedTo || t.mergedInto) return [];
  return repliesOn(t).flatMap((r) => {
    const by = r.by?.startsWith('task:') ? r.by.slice(5).split(' ')[0]! : undefined, from = r.was?.thread;
    if (r.kind !== 'ask' || !r.askId || !r.ask || !from || !by || by === node) return [];
    const mergedAt = t.wasBy?.[from]?.at ?? r.at, key = exactWords(r.ask);
    const replies = hisRepliesSince(t, { taskId: node, thread: t.id, at: mergedAt, decisionId: r.askId, askKey: key });
    return [{ id: r.askId, ask: r.ask, key, asker: by, mergedAt, replies, told: toldOf(t, node, r.askId, replies, byId.get(by), rows.find((x) => x.id === from)) }];
  });
}

function toldOf(t: OrgThread, node: string, id: string, replies: readonly ThreadMessage[], asker: Task | undefined, was: OrgThread | undefined): MergedQuestion['told'] {
  const its = (f: { node: string; threadId: string; decision?: string }): boolean => f.node === node && f.threadId === t.id && sameDecisionId(f.decision, id);
  const follow = asker?.card_follows?.find(its);
  if (asker?.answers_told?.some((x) => sameDecisionId(x.id, id)) || asker?.pick_follows?.some((f) => !f.owed && its(f)) || (follow && !follow.asked)) return 'yes';
  if (follow || (asker && replies.some((m) => leftUntold(asker, node, t.id, t, m)))) return 'no';
  return (was && isAskThread(was)) || sameDecisionId(asker?.status_report?.ask_id, id) ? 'by_report' : 'unknown';
}

/** The card `t` of `node` counted into what `into` gives for the task that asked; each answer nobody is known to have been told goes to `list`. Pure. */
export function countMerged(t: OrgThread, node: string, rows: readonly OrgThread[], byId: ReadonlyMap<string, Task>, now: number, into: (asker: string) => MergedUntold, list: (asker: string, one: UntoldAnswer) => void): void {
  for (const q of mergedQuestions(t, node, rows, byId)) {
    const to = into(q.asker), asker = byId.get(q.asker), first = q.replies[0];
    to.brought += 1;
    if (!first) continue;
    to.answered += 1;
    if (q.told === 'yes') { to.told += 1; continue; }
    if (q.told === 'by_report') { to.told_by_report += 1; continue; }
    const record = q.told === 'no' ? 'not_told' as const : 'no_record' as const, done = asker?.phase === 'COMPLETE';
    to[record][now - Date.parse(q.mergedAt) <= WEEK ? 'last_7_days' : 'older'] += 1;
    list(q.asker, {
      record, asked_by: q.asker, question: q.id, card: t.id, card_of: node, merged_at: q.mergedAt, answered_at: first.at,
      how: repliesOn(t).some((r) => r.kind === 'ask' && sameDecisionId(r.askId, q.id) && !!r.acted?.pick) ? 'choice' : 'words',
      still_waits: !!asker && !done && !((asker.status_report?.at ?? '') > first.at), task_done: done,
      wrote_later: t.messages.some((m) => m.at > first.at && !q.replies.includes(m) && hisOwnMessage(m) && !m.delivery?.withdrawn),
    });
  }
}
