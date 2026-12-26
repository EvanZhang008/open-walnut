/**
 * An open question to the user outlives a report that asks nothing (2026-12-24: a task's report asked him to decide; four
 * minutes later it wrote where the work stood, asking nothing, and Walnut closed the card of the question with no reason,
 * so it was gone and nobody told him why). THE rule for when the question a task's report asks is over, for both writers of
 * a report (sessions/report-set.ts, sessions/status-question.ts):
 *  1. he answered: a pick or words on its card, a message of his in the task's chat since it was asked, or an answer
 *     given for him;
 *  2. the agent says it is over and why (`close_why`, org/thread-node-close.ts closeWhyOf: the one field for that);
 *  3. a new question replaces it (the report asks something itself), or he set the task's line himself.
 * Else the new report keeps it as it was asked, its id and times with it, beside the new report's own words, so the task
 * reads Needs you by the report as before (user-status.ts openAskOf) and its card keeps its place.
 *
 * How it ended goes on the memory of the decision (`last_ask.over`), and from there on its card (org/ask-threads.ts).
 * A question kept on another place (`decision_owner`) is that place's to end.
 */
import type { Task } from './types.js';
import type { StatusReport } from './user-status.js';
import { ASK_OVER, memoryOf, type AskOver } from './ask-decision.js';
import { OWN_ASK_FIELDS } from './sessions/own-ask-write.js';
import { closeWhyOf } from './org/thread-node-close.js';

/** What he did about the open question since it was asked. */
export interface AskFacts { onCard?: boolean; inChat?: boolean; /** Who answered it for him. */ forHim?: string }

/** The report asks him a question of its own that can be lost: never one another place holds, nor a line he wrote himself. Pure. */
export function openQuestion(r: StatusReport | null | undefined): r is StatusReport & { ask: string } {
  return r?.state === 'needs' && !!r.ask?.trim() && !r.kindless_ask && r.by !== 'human' && !(r.decision_owner && !r.decision_owner.apart);
}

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
  if (facts.inChat) return end({ why: ASK_OVER.chat });
  if (report.by === 'human') return end({ why: ASK_OVER.set });
  const { waiting_kind: _kind, waiting_on: on, kindless_ask: _kindless, ...rest } = said;
  const kept = { ...rest, state: 'needs', ...(on && !rest.next ? { next: on } : {}) } as StatusReport;
  for (const f of OWN_ASK_FIELDS) if (prev[f] !== undefined) (kept as unknown as Record<string, unknown>)[f] = prev[f];
  return { report: kept, kept: true };
}

/** `report`, stamped (ask-decision.ts), remembering how the decision `prev` asked ended. Pure. */
export function withAskOver(report: StatusReport, prev: StatusReport | null | undefined, over: AskOver | undefined): StatusReport {
  const memory = over && !report.ask ? report.last_ask ?? memoryOf(prev) : null;
  return memory ? { ...report, last_ask: { ...memory, over } } : report;
}

/** What he did about the question the task's report asks (`prev`), read from its card, its chat and its answers. A card that cannot be read is no answer. */
export async function askFactsOf(task: Pick<Task, 'id' | 'ask_answered' | 'asks_answered'>, prev: StatusReport & { ask: string }, chatInputAt: string | undefined): Promise<AskFacts> {
  const { answerContextOf, answerFor, answersOf } = await import('./same-ask.js');
  const { repliedSinceAsk } = await import('./org/ask-threads.js');
  const { decisionSinceOf } = await import('./sessions/user-spoke.js');
  const since = decisionSinceOf(prev) ?? prev.at;
  const given = answerFor(answersOf(task), prev.ask, Date.now(), answerContextOf(prev));
  const { readThreads } = await import('./org/threads-store.js');
  const threads = (await readThreads(task.id).catch(() => null))?.threads ?? [];
  // What he typed on a card reaches the session too, about that card: only the chat's own input counts as said in the chat.
  const spoke = Date.parse(chatInputAt ?? '');
  return {
    onCard: threads.some((t) => (t.reportAsk?.id === prev.ask_id && repliedSinceAsk(t, since)) || t.messages.some((m) => !!m.answers && m.answers.ask_id === prev.ask_id && !m.answers.stale && !m.delivery?.withdrawn && m.at > since)),
    inChat: Number.isFinite(spoke) && spoke > Date.parse(since),
    ...(given ? { forHim: given.byTitle || 'another task' } : {}),
  };
}
