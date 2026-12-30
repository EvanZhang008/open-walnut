/**
 * The questions a task's report has waiting on him now, and which of them his words in the chat end.
 *
 * A line he types in the task's chat names no question, so it speaks to every one its report asks (person-inputs.ts speaksTo)
 * and they are over by it, whatever it was about. The task must be told which, and that he chose nothing: it had two
 * questions out, he wrote one line on one of them, and it took the other for still open or for answered. What it is told is
 * the sentence a card's own words are told with (org/thread-capture.ts endedQuestionWords). A card's question is not here:
 * his line in the chat ends none of those.
 */
import { answerContextOf } from '../ask-decision.js';
import { answerFor, answersOf, exactWords } from '../same-ask.js';
import { cardAnswerReadings } from '../card-answer.js';
import { askFormFrom } from '../user-status.js';
import { reportAsksOwn } from '../user-ask-park.js';
import { isDecisionAck } from '../org/decision-ack.js';
import { pickedLabel } from '../org/card-answer-thread.js';
import { repliedSinceAsk } from '../org/ask-threads.js';
import type { OrgThread } from '../org/threads-model.js';
import type { Task } from '../types.js';
import { personInputAtOf, reportQuestionIds } from './person-inputs.js';

/** A question the report asks him: its decision id, its words, and the labels of its choices. */
export interface ReportAsk { id?: string; ask: string; labels: readonly string[] }

type AskingTask = Pick<Task, 'id' | 'session_id' | 'session_ids' | 'status_report' | 'ask_answered' | 'asks_answered' | 'due_date'>;

/**
 * The questions of the task's report that wait on him: none he answered in the task's chat, on the card that holds it, or
 * through a task above. Read from the records, never from words. `threads`: the task's own, when they are read already.
 */
export async function reportAsksWaiting(task: AskingTask, threads?: readonly OrgThread[]): Promise<ReportAsk[]> {
  const r = task.status_report;
  // First, with no read: a task that asks nothing is the usual one, and each of his messages passes here.
  if (!r || !reportAsksOwn(r)) return [];
  if (answerFor(answersOf(task), r.ask, Date.now(), answerContextOf(r, task.due_date))) return [];
  const own = threads ?? (await (await import('../org/threads-store.js')).readThreads(task.id).catch(() => ({ threads: [] }))).threads;
  if (r.ask_id && own.some((t) => t.reportAsk?.id === r.ask_id && repliedSinceAsk(t, r.at))) return [];
  // His answer to another question of the task is no word on this one.
  const spoke = await personInputAtOf(task, reportQuestionIds(r));
  if (spoke && Date.parse(spoke) >= Date.parse(r.at)) return [];
  const form = askFormFrom(r.ask!, r.ask_kind, r.ask_options);
  const labels = form.kind === 'yes_no' ? ['Yes', 'No'] : (form.options ?? []).map((o) => o.label);
  return [{ ...(r.ask_id ? { id: r.ask_id } : {}), ask: r.ask!.trim(), labels }];
}

/** A question his chat message ended. `named`: the note may name it as one he chose nothing of. */
export interface EndedAsk extends ReportAsk { named: boolean }

/**
 * What his chat message `text` ends of `asks`: every one, but for one whose own card sent it with a choice of his, which is
 * his pick and told as that (org/thread-pressed.ts); his Acknowledge says itself what it closes. A line that opens with the
 * label of a choice may be his choice of it or an answer to something else ("Yes"): it is told as ended, never as "no option
 * chosen", and the session reads which of the two it is. Pure.
 */
export function endedByLine(asks: readonly ReportAsk[], text: string): EndedAsk[] {
  if (!asks.length || isDecisionAck(text)) return [];
  const readings = cardAnswerReadings(text);
  return asks.flatMap((a) => {
    // Sent from the question's own card, the message quotes it first: his words are what follows.
    const asIs = [exactWords(a.ask), exactWords(askFormFrom(a.ask).summary)];
    const quoted = readings.filter((x) => asIs.includes(exactWords(x.ask))).at(-1)?.words;
    const chose = !!pickedLabel(quoted ?? text, a.labels);
    return chose && quoted !== undefined ? [] : [{ ...a, named: !chose }];
  });
}
