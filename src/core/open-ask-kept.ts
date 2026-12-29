/**
 * An open question to the user outlives a report that asks nothing (2026-12-24: a task's report asked him to decide; four
 * minutes later it wrote where the work stood, asking nothing, and Walnut closed the card of the question with no reason,
 * so it was gone and nobody told him why). THE rule for when the question a task's report asks is over, for both writers of
 * a report (sessions/report-set.ts, sessions/status-question.ts):
 *  1. he answered: a pick or words on its card or in its box, a message of his in the task's chat since it was asked, an answer
 *     given for him, or his own close of its card (thread-report-ask.ts closedOnHisWord, as for a question a card took).
 *     A message in the chat that names no question ends it here alone (ASK_OVER.chat): where a refused close left it to him, it
 *     is asked there from then on (sessions/hold-items.ts heldAfterReport);
 *  2. the agent says it is over and why (`close_why`, org/thread-node-close.ts closeWhyOf: the one field for that);
 *  3. a new question replaces it (the report asks something itself), or he set the task's line himself.
 * Else the new report keeps it as it was asked, every field of it (what he put aside stays so: its id does not move), beside the new report's own words, so the task
 * reads Needs you by the report as before (user-status.ts openAskOf) and its card keeps its place.
 *
 * What the new report said of the work itself (done, waiting on its lead, working) stays beside the question, for its lead
 * and whoever asks where the work stands (turn-said.ts).
 *
 * How it ended goes on the memory of the decision (`last_ask.over`), and from there on its card (org/ask-threads.ts).
 * A question kept on another place (`decision_owner`) is that place's to end, but for one a card of the task's own holds now
 * (thread-report-ask.ts askHereOf: that place went out of his sight): it is kept as any other, with the place it was left to,
 * so it is left to it again once he sees it (2026-12-27: the next report dropped it, and no card asked him anywhere).
 */
import type { Task } from './types.js';
import type { StatusReport } from './user-status.js';
import { answerContextOf, ASK_OVER, memoryOf, stampSaidDecision, type AskOver } from './ask-decision.js';
import { besideQuestion } from './turn-said.js';
import { closeWhyOf } from './org/thread-node-close.js';

/** What he did about the open question since it was asked. */
export interface AskFacts { /** A card of the task's own holds it now. */ onOwnCard?: boolean; /** On its card, or in words that name it. */ onCard?: boolean; inChat?: boolean; /** He closed its card. */ closed?: boolean; /** Who answered it for him. */ forHim?: string }

/** The report asks him a question that can be lost: never a line he wrote himself. Pure. */
export function openQuestion(r: StatusReport | null | undefined): r is StatusReport & { ask: string } {
  return r?.state === 'needs' && !!r.ask?.trim() && !r.kindless_ask && r.by !== 'human';
}

/** The report leaves its question to another place, which holds it unless a card of the task's own does. Pure. */
export const leftElsewhere = (r: StatusReport): boolean => !!r.decision_owner && !r.decision_owner.apart;

/** Whether `report` leaves the question `prev` asks without a word: only then are the facts read. Pure. */
export const leavesQuestion = (report: StatusReport, prev: StatusReport | null | undefined): prev is StatusReport & { ask: string } =>
  openQuestion(prev) && !(report.state === 'needs' && !!report.ask?.trim());

/**
 * `report` as it is stored after `prev`: with the open question kept (`kept`), or with how it ended (`over`). `by`: the task
 * that writes it, for a question it ends with `close_why` (never stored on the report). Pure.
 */
export function withOpenQuestion(report: StatusReport, prev: StatusReport | null | undefined, facts: AskFacts, by: string, at: string): { report: StatusReport; kept?: true; over?: AskOver } {
  const { close_why, ...said } = report;
  if (!leavesQuestion(said, prev) || (leftElsewhere(prev) && !facts.onOwnCard)) return { report: said };
  const why = closeWhyOf(close_why);
  const end = (over: Omit<AskOver, 'at'>) => ({ report: said, over: { ...over, at } });
  if (facts.onCard) return end({ why: ASK_OVER.card });
  if (facts.forHim) return end({ why: `Answered for you by ${facts.forHim}.` });
  if (why) return end({ why, by });
  if (facts.closed) return end({ why: ASK_OVER.closed });
  if (facts.inChat) return end({ why: ASK_OVER.chat });
  if (report.by === 'human') return end({ why: ASK_OVER.set });
  return { report: besideQuestion(said, prev), kept: true };
}

/**
 * `report`, as withOpenQuestion left it (`open`), with the decision it asks: a kept question is the one it was, never one the
 * session names now (its id told as said would be another item of his list); any other is stamped (ask-decision.ts), and
 * remembers how the decision `prev` asked ended. Pure.
 */
export function askStamped(said: StatusReport, prev: StatusReport | null | undefined, { kept, over }: { kept?: true; over?: AskOver }): StatusReport {
  if (kept && said.ask_id) return said;
  const report = stampSaidDecision(said, prev);
  const memory = over && !report.ask ? report.last_ask ?? memoryOf(prev) : null;
  return memory ? { ...report, last_ask: { ...memory, over } } : report;
}

/** What he did about the question the task's report asks (`prev`), read from its card, the chat of each session the task had, and its answers. What cannot be read is no answer. */
export async function askFactsOf(task: Pick<Task, 'id' | 'session_id' | 'session_ids' | 'ask_answered' | 'asks_answered' | 'due_date'>, prev: StatusReport & { ask: string }): Promise<AskFacts> {
  const { answerFor, answersOf } = await import('./same-ask.js');
  const { isCardOfAsk, repliedSinceAsk } = await import('./org/ask-threads.js');
  const { closedOnHisWord } = await import('./org/thread-report-ask.js');
  const { listSessionsForTasks } = await import('./session-tracker.js');
  const { decisionSinceOf } = await import('./sessions/user-spoke.js');
  const { reportQuestionIds, spokeTimes } = await import('./sessions/person-inputs.js');
  const since = decisionSinceOf(prev) ?? prev.at;
  const given = answerFor(answersOf(task), prev.ask, Date.now(), answerContextOf(prev, task.due_date));
  const { readThreads } = await import('./org/threads-store.js');
  const file = await readThreads(task.id).catch(() => null), threads = file?.threads ?? [];
  // What he typed on a card reaches the session too, about that card: only the chat's own input counts as said in the chat.
  const sessions = await listSessionsForTasks(new Set([task.id]), new Set([task.session_id, ...(task.session_ids ?? [])].filter((x): x is string => !!x))).catch(() => []);
  const spoke = (named: boolean): boolean => spokeTimes(sessions, threads, reportQuestionIds(prev), named).some((at) => Date.parse(at) > Date.parse(since));
  return {
    // Unread, it is kept: asked twice at worst, never nowhere.
    onOwnCard: !file || threads.some((t) => !!t.reportAsk && t.reportAsk.id === prev.ask_id && !t.movedTo),
    onCard: threads.some((t) => (t.reportAsk?.id === prev.ask_id && repliedSinceAsk(t, since)) || t.messages.some((m) => !!m.answers && m.answers.ask_id === prev.ask_id && !m.answers.stale && !m.delivery?.withdrawn && m.at > since)) || spoke(true),
    // A press on a card goes through his chat too: it says only what it answers, there (sessions/person-inputs.ts).
    inChat: spoke(false),
    closed: threads.some((t) => isCardOfAsk(t, prev.ask_id) && !t.movedTo && closedOnHisWord(t) && t.closed!.at > since),
    ...(given ? { forHim: given.byTitle || 'another task' } : {}),
  };
}
