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
import { answerContextOf, ASK_OVER, askedOnCard, handedTo, memoryOf, readDeclared, stampSaidDecision, type AskOver, type DecisionWords } from './ask-decision.js';
import { besideQuestion } from './turn-said.js';
import { sameDecisionExactly } from './org/ask-alike.js';
import { sameDecisionId } from './org/ask-id-words.js';
import { askTakenOf } from './org/ask-taken-report.js';
import { closeWhyOf } from './org/thread-node-close.js';
import type { BesideHeld } from './sessions/hold-items.js';

/** What he did about the open question since it was asked. */
export interface AskFacts { /** A card of the task's own holds it now. */ onOwnCard?: boolean; /** On its card, or in words that name it. */ onCard?: boolean; inChat?: boolean; /** He closed its card. */ closed?: boolean; /** Who answered it for him. */ forHim?: string; /** This report put that very question, and it is asked elsewhere from now on: on `card` of the task's own, or by the `node` it was handed to (their titles). */ takenBy?: { card?: string; node?: string } }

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
  if (facts.takenBy) { const { card, node } = facts.takenBy; return card || node ? end({ why: card ? askedOnCard(card) : handedTo(node!) }) : { report: said }; }
  if (facts.closed) return end({ why: ASK_OVER.closed });
  if (facts.inChat) return end({ why: ASK_OVER.chat });
  if (report.by === 'human') return end({ why: ASK_OVER.set });
  return { report: besideQuestion(said, prev), kept: true };
}

/**
 * withOpenQuestion for both writers, once what the report asks went where it said: `given` is the report as it was said, `report`
 * what is left of it when a card of the task's own took its question (thread-report-ask.ts askOnNeedsThread) or it was handed to a
 * node above (handed-asks.ts). Run before that, the report still asks, reads as a new question in place of the open one, and
 * then asks nothing: the open one was gone, unanswered (2026-12-29, at a turn's end).
 */
export async function keepOpenQuestion(task: Parameters<typeof askFactsOf>[0], given: StatusReport, report: StatusReport, prev: StatusReport | null | undefined, by: string): Promise<ReturnType<typeof withOpenQuestion>> {
  if (!leavesQuestion(report, prev)) return withOpenQuestion(report, prev, {}, by, report.at);
  const facts = await askFactsOf(task, prev), takenBy = asksThatAgain(given, report, prev) ? await takerOf(task.id, report) : undefined;
  return withOpenQuestion(report, prev, { ...facts, ...(takenBy ? { takenBy } : {}) }, by, report.at);
}

const wordsOf = (r: StatusReport): DecisionWords => ({ ask: r.ask, options: r.ask_options?.map((o) => o.label) });

/** `given` puts the question `was` asks, or asked last: by the id it said, or word for word with the same choices. Never by likeness. Pure. */
export function asksItAgain(given: StatusReport, was: StatusReport | null | undefined): boolean {
  const before: DecisionWords | undefined = openQuestion(was) ? { id: was.ask_id, ...wordsOf(was) } : was?.last_ask;
  return !!before && !!given.ask?.trim() && (sameDecisionId(readDeclared(given.ask_id, undefined).id, before.id) || sameDecisionExactly(wordsOf(given), before));
}

/**
 * `given` with the mark that the task asks it knowing his words (StatusReport.ask_heard), where it puts the question `prev` asks: while a report asks a
 * question, his words to it are no answer any more (ask-repeat.ts), so the doors say nothing of them the next time it is said. Pure.
 */
export const heardCarried = (given: StatusReport, prev: StatusReport | null | undefined): StatusReport =>
  prev?.ask_heard && !given.ask_heard && openQuestion(prev) && asksItAgain(given, prev) ? { ...given, ask_heard: true } : given;

/** `given` put the question `prev` asks (asksItAgain), or its card took it under that id. Pure. */
const asksThatAgain = (given: StatusReport, report: StatusReport, prev: StatusReport & { ask: string }): boolean =>
  asksItAgain(given, prev) || (!!given.ask?.trim() && sameDecisionId(askTakenOf(report)?.ask.ask_id, prev.ask_id));

/** Who asks now what the report put: the card of the task's own that took it, else the node it was handed to. */
async function takerOf(taskId: string, report: StatusReport): Promise<{ card?: string; node?: string }> {
  if (report.handed_ask) {
    const node = (await (await import('./task-manager.js')).getTask(report.handed_ask.taskId).catch(() => null))?.title;
    return node ? { node } : {};
  }
  const thread = askTakenOf(report)?.thread;
  const card = thread && (await (await import('./org/threads-store.js')).readThreads(taskId).catch(() => null))?.threads.find((t) => t.id === thread)?.title;
  return card ? { card } : {};
}

/**
 * `report`, as withOpenQuestion left it (`open`), with the decision it asks: a kept question is the one it was, never one the
 * session names now (its id told as said would be another item of his list); any other is stamped (ask-decision.ts), and
 * remembers how the decision `prev` asked ended. `held`: what it is beside the questions a refused close keeps (sessions/hold-items.ts). Pure.
 */
export function askStamped(said: StatusReport, prev: StatusReport | null | undefined, { kept, over }: { kept?: true; over?: AskOver }, held: BesideHeld = {}): StatusReport {
  if (kept && said.ask_id) return said;
  const stamped = stampSaidDecision(held.own ? { ...said, ask_id: 'new' } : said, prev);
  const report: StatusReport = held.again && stamped.ask_id !== held.again ? { ...stamped, ask_id: held.again } : stamped;
  const memory = over && !report.ask ? report.last_ask ?? memoryOf(prev) : null;
  return memory ? { ...report, last_ask: { ...memory, over } } : report;
}

/** What he did about the question the task's report asks (`prev`), read from its card, the chat of each session the task had, and its answers. What cannot be read is no answer. */
export async function askFactsOf(task: Pick<Task, 'id' | 'session_id' | 'session_ids' | 'ask_answered' | 'asks_answered' | 'due_date'>, prev: StatusReport & { ask: string }): Promise<AskFacts> {
  const { answerFor, answersOf } = await import('./same-ask.js');
  const { isAskThread, isCardOfAsk, repliedSinceAsk } = await import('./org/ask-threads.js');
  const { cardsShowAsks, closedOnHisWord } = await import('./org/thread-report-ask.js');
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
  // With neither switch on, a card keeps the place of a question it does not show him.
  const shown = cardsShowAsks();
  return {
    // Unread, it is kept: asked twice at worst, never nowhere.
    onOwnCard: !file || threads.some((t) => !!t.reportAsk && t.reportAsk.id === prev.ask_id && !t.movedTo),
    onCard: threads.some((t) => (shown && t.reportAsk?.id === prev.ask_id && repliedSinceAsk(t, since)) || t.messages.some((m) => !!m.answers && m.answers.ask_id === prev.ask_id && !m.answers.stale && !m.delivery?.withdrawn && m.at > since)) || spoke(true),
    // A press on a card goes through his chat too: it says only what it answers, there (sessions/person-inputs.ts).
    inChat: spoke(false),
    // A card of something else that keeps the question's place shows it at times: its close is read as it is made (sessions/decision-twins.ts endsShown).
    closed: shown && threads.some((t) => isAskThread(t) && isCardOfAsk(t, prev.ask_id) && !t.movedTo && closedOnHisWord(t) && t.closed!.at > since),
    ...(given ? { forHim: given.byTitle || 'another task' } : {}),
  };
}
