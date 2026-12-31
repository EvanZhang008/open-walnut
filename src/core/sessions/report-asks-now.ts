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
import { askFormFrom, type StatusReport } from '../user-status.js';
import { reportAsksOwn } from '../user-ask-park.js';
import { isDecisionAck } from '../org/decision-ack.js';
import { choiceIn } from '../ask-options.js';
import { repliedSinceAsk } from '../org/ask-threads.js';
import { cardsShowAsks } from '../org/thread-report-ask.js';
import { formButtons } from '../org/thread-pressed.js';
import type { PressRef } from '../org/box-ref.js';
import type { OrgThread } from '../org/threads-model.js';
import { reportAfterReopen } from '../org/ask-taken-report.js';
import type { Task } from '../types.js';
import { leftQuestion, namesLeft, questionFramed } from './hold-box.js';
import { heldAsks, reportBeside } from './hold-items.js';
import { asksByName, personInputAtOf, reportQuestionIds } from './person-inputs.js';

/** A question the report asks him: its decision id, its words, the labels of its choices. */
export interface ReportAsk { id?: string; ask: string; labels: readonly string[] }

type AskingTask = Pick<Task, 'id' | 'session_id' | 'session_ids' | 'status_report' | 'ask_answered' | 'asks_answered' | 'due_date' | 'result_report'>;

/** The questions the task's report asks him itself: its own first, then each that waits beside it on no card of the task, the newest first. Not one the hold of a refused close asks (hold-items.ts). Pure. */
const askedByReport = (task: AskingTask): StatusReport[] => { const r = task.status_report; return [...(r && reportAsksOwn(r) ? [r] : []), ...reportBeside(r, task.result_report)]; };

/** Whether `q`, one of them, still waits on him. The report's own, where a close left it to him too, is ended by words that name it alone (hold-box.ts leftQuestion). */
async function waitsOnHim(task: AskingTask, q: StatusReport, own: readonly OrgThread[]): Promise<boolean> {
  if (answerFor(answersOf(task), q.ask, Date.now(), answerContextOf(q, task.due_date))) return false;
  if (q.ask_id && cardsShowAsks() && own.some((t) => t.reportAsk?.id === q.ask_id && repliedSinceAsk(t, q.at))) return false;
  // His answer to another question of the task is no word on this one.
  const spoke = await personInputAtOf(task, reportQuestionIds(q), leftQuestion(task, q));
  return !(spoke && Date.parse(spoke) >= Date.parse(q.at));
}

function asReportAsk(q: StatusReport): ReportAsk {
  const form = askFormFrom(q.ask!, q.ask_kind, q.ask_options), labels = formButtons(form).map((o) => o.label);
  return { ...(q.ask_id ? { id: q.ask_id } : {}), ask: q.ask!.trim(), labels };
}

/** Those of `asked` that wait on him. `threads`: the task's own, when they are read already. */
async function waitingOf(task: AskingTask, asked: readonly StatusReport[], threads?: readonly OrgThread[]): Promise<ReportAsk[]> {
  // First, with no read: a task that asks nothing is the usual one, and each of his messages passes here.
  if (!asked.length) return [];
  const own = threads ?? (await (await import('../org/threads-store.js')).readThreads(task.id).catch(() => ({ threads: [] }))).threads;
  const waits = await Promise.all(asked.map((q) => waitsOnHim(task, q, own)));
  return asked.filter((_q, i) => waits[i]).map(asReportAsk);
}

/**
 * The questions of the task's report that wait on him, its own first: none he answered in the task's chat, on the card that holds
 * it, or through a task above. One that waits on a card beside them is that card's. Read from the records, never from words.
 */
export const reportAsksWaiting = (task: AskingTask, threads?: readonly OrgThread[]): Promise<ReportAsk[]> => waitingOf(task, askedByReport(task), threads);

/**
 * Those of them a line he types in the task's chat ends. `box`: the question or thing whose own box he typed it in, by the id
 * that names it (org/box-ref.ts PressRef, sessions/hold-box.ts): it speaks to that alone, as `words` with no box do
 * when they are framed in the sentence of a question the hold asks. A question a close left him is ended
 * by its own box only, and told then (user-status-sync.ts readSpokeToReport), and the others by the line all the same. One a completed task
 * asked before a close that stood is over already: this send opens the task again without it (reportAfterReopen).
 */
export async function reportAsksLineEnds(task: AskingTask & Pick<Task, 'phase' | 'completed_at'>, box?: string, words = ''): Promise<ReportAsk[]> {
  const to = box ?? questionFramed(task, words), held = to === undefined ? [] : heldAsks(task.status_report, task.result_report).filter((q) => asksByName(q, to));
  if (to !== undefined && namesLeft(task, to)) return waitingOf(task, held);
  const asked = askedByReport(task);
  if (!asked.length || (task.phase === 'COMPLETE' && reportAfterReopen(task.status_report, task.completed_at, new Date().toISOString()))) return [];
  // A box of a question the report asks no more speaks to that one alone too, and the ones asked since wait on (hold-box.ts saidInHoldBox).
  return waitingOf(task, asked.filter((q) => (box !== undefined ? asksByName(q, box) : !leftQuestion(task, q))));
}

/**
 * A question his chat message ended. `maybeChose`: his line may be his choice of an option, so the note leaves out that none was
 * chosen. Never read as a choice: which it is, the session reads in his words.
 */
export interface EndedAsk extends ReportAsk { maybeChose?: true }

/**
 * What his chat message `text` ends of `asks`: every one, but for one whose own card sent it with a choice of his, which is
 * his pick and told as that (org/thread-pressed.ts pressedOnAsk, by the same test); his Acknowledge says itself what it closes. A line that begins as a choice
 * does may be his choice of it or an answer to something else ("Yes please"): it is told as ended, never as "no option chosen",
 * and the session reads which of the two it is. `press`: what the send named (org/box-ref.ts PressRef). Pure.
 */
export function endedByLine(asks: readonly ReportAsk[], text: string, press?: PressRef): EndedAsk[] {
  if (!asks.length || isDecisionAck(text)) return [];
  const readings = cardAnswerReadings(text);
  return asks.flatMap((a) => {
    // Sent from the question's own card, the message quotes it first: his words are what follows.
    const asIs = [exactWords(a.ask), exactWords(askFormFrom(a.ask).summary)];
    const quoted = readings.filter((x) => asIs.includes(exactWords(x.ask))).at(-1)?.words;
    if (quoted !== undefined && choiceIn(quoted, a.labels, { card: true, pressed: press?.pick !== undefined })) return [];
    const said = exactWords(quoted ?? text);
    return [{ ...a, ...(a.labels.some((l) => said.startsWith(exactWords(l))) ? { maybeChose: true as const } : {}) }];
  });
}
