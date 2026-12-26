/**
 * An open question to the user outlives a report that asks nothing (2026-12-24: a task's report asked him to decide; four
 * minutes later it wrote where the work stood, asking nothing, and Walnut closed the card of the question with no reason,
 * so it was gone and nobody told him why). THE rule for when the question a task's report asks is over, for both writers of
 * a report (sessions/report-set.ts, sessions/status-question.ts):
 *  1. he answered: a pick or words on its card, a message of his in the task's chat since it was asked, an answer given
 *     for him, or his own close of its card (thread-report-ask.ts closedOnHisWord, as for a question a card took);
 *  2. the agent says it is over and why (`close_why`, org/thread-node-close.ts closeWhyOf: the one field for that);
 *  3. a new question replaces it (the report asks something itself), or he set the task's line himself.
 * Else the new report keeps it as it was asked, every field of it (what he put aside stays so: its id does not move), beside the new report's own words, so the task
 * reads Needs you by the report as before (user-status.ts openAskOf) and its card keeps its place.
 *
 * For now not kept by a report that says done or waits on the lead (`tellsLead`): what tells a lead reads the task's status
 * alone, and a kept question made that Needs you, so the lead was told of neither (2026-12-26, live for an hour).
 *
 * How it ended goes on the memory of the decision (`last_ask.over`), and from there on its card (org/ask-threads.ts).
 * A question kept on another place (`decision_owner`) is that place's to end.
 */
import type { Task } from './types.js';
import type { StatusReport } from './user-status.js';
import { ASK_OVER, memoryOf, stampSaidDecision, type AskOver } from './ask-decision.js';
import { ASK_FIELDS } from './org/ask-taken-report.js';
import { closeWhyOf } from './org/thread-node-close.js';

/** What he did about the open question since it was asked. */
export interface AskFacts { onCard?: boolean; inChat?: boolean; /** He closed its card. */ closed?: boolean; /** Who answered it for him. */ forHim?: string }

/** The report asks him a question of its own that can be lost: never one another place holds, nor a line he wrote himself. Pure. */
export function openQuestion(r: StatusReport | null | undefined): r is StatusReport & { ask: string } {
  return r?.state === 'needs' && !!r.ask?.trim() && !r.kindless_ask && r.by !== 'human' && !(r.decision_owner && !r.decision_owner.apart);
}

/** It has something for the lead above: finished, or waiting on it. */
const tellsLead = (r: StatusReport): boolean => r.state === 'done' || (r.state === 'waiting' && r.waiting_kind === 'lead');

/** Whether `report` leaves the question `prev` asks without a word: only then are the facts read. Pure. */
export const leavesQuestion = (report: StatusReport, prev: StatusReport | null | undefined): prev is StatusReport & { ask: string } =>
  openQuestion(prev) && !(report.state === 'needs' && !!report.ask?.trim());

/**
 * `report` as it is stored after `prev`: with the open question kept (`kept`), or with how it ended (`over`). `by`: the task
 * that writes it, for a question it ends with `close_why` (never stored on the report). Pure.
 */
export function withOpenQuestion(report: StatusReport, prev: StatusReport | null | undefined, facts: AskFacts, by: string, at: string): { report: StatusReport; kept?: true; over?: AskOver } {
  const { close_why, ...said } = report;
  if (!leavesQuestion(said, prev)) return { report: said };
  const why = closeWhyOf(close_why);
  const end = (over: Omit<AskOver, 'at'>) => ({ report: said, over: { ...over, at } });
  if (facts.onCard) return end({ why: ASK_OVER.card });
  if (facts.forHim) return end({ why: `Answered for you by ${facts.forHim}.` });
  if (typeof why === 'string') return end({ why, by });
  if (facts.closed) return end({ why: ASK_OVER.closed });
  if (facts.inChat) return end({ why: ASK_OVER.chat });
  if (report.by === 'human') return end({ why: ASK_OVER.set });
  if (tellsLead(said)) return end({ why: ASK_OVER.unasked });
  const { waiting_kind: _kind, waiting_on: on, kindless_ask: _kindless, ...rest } = said;
  const next = [on, rest.next].filter((x) => x?.trim()).join('; ');
  const kept = { ...rest, state: 'needs', ...(next ? { next } : {}) } as StatusReport;
  for (const f of ASK_FIELDS) if (prev[f] !== undefined) (kept as unknown as Record<string, unknown>)[f] = prev[f];
  return { report: kept, kept: true };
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
export async function askFactsOf(task: Pick<Task, 'id' | 'session_id' | 'session_ids' | 'ask_answered' | 'asks_answered'>, prev: StatusReport & { ask: string }): Promise<AskFacts> {
  const { answerContextOf, answerFor, answersOf } = await import('./same-ask.js');
  const { isCardOfAsk, repliedSinceAsk } = await import('./org/ask-threads.js');
  const { closedOnHisWord } = await import('./org/thread-report-ask.js');
  const { listSessionsForTasks } = await import('./session-tracker.js');
  const { decisionSinceOf } = await import('./sessions/user-spoke.js');
  const since = decisionSinceOf(prev) ?? prev.at;
  const given = answerFor(answersOf(task), prev.ask, Date.now(), answerContextOf(prev));
  const { readThreads } = await import('./org/threads-store.js');
  const threads = (await readThreads(task.id).catch(() => null))?.threads ?? [];
  // What he typed on a card reaches the session too, about that card: only the chat's own input counts as said in the chat.
  const sessions = await listSessionsForTasks(new Set([task.id]), new Set([task.session_id, ...(task.session_ids ?? [])].filter((x): x is string => !!x))).catch(() => []);
  return {
    onCard: threads.some((t) => (t.reportAsk?.id === prev.ask_id && repliedSinceAsk(t, since)) || t.messages.some((m) => !!m.answers && m.answers.ask_id === prev.ask_id && !m.answers.stale && !m.delivery?.withdrawn && m.at > since)),
    inChat: sessions.some((s) => Date.parse(s.chatInputAt ?? '') > Date.parse(since)),
    closed: threads.some((t) => isCardOfAsk(t, prev.ask_id) && !t.movedTo && closedOnHisWord(t) && t.closed!.at > since),
    ...(given ? { forHim: given.byTitle || 'another task' } : {}),
  };
}
