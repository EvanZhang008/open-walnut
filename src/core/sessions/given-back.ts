/**
 * An answer of his that he took back stands in his chat box again (a Stop hands it back, web hooks/handed-back.ts). Once he
 * answers the same thing anywhere else, those words are what he decided against, and one press of Enter would send them. So the
 * box is told what they answered, and asks whether he has answered it since (web hooks/useGivenBack.ts).
 *
 * What an answer was to is known where it is taken back, and each such place says it here (`saysGivenBack`): a letter, a Board
 * choice, a question by its decision id, a thing a close left him. A line he typed in the chat answered nothing by name, and
 * stays in his box as his own. Whether he answered since is read from the same records the cards are drawn from, by id and
 * time, never from words; what cannot be read is no answer, and his words stay.
 */
import { bus, EventNames } from '../event-bus.js';
import { ASK_OVER } from '../ask-decision.js';
import { decisionNamedIn, decisionReply, hisOwnMessage, mayAnswer, wentAs } from '../org/thread-answer-facts.js';
import { askMarkId } from '../org/ask-thread-mark.js';
import { answeredAsk, spokeOf } from '../org/same-question.js';
import { sameDecisionId } from '../org/ask-id-words.js';
import type { OrgThread } from '../org/threads-model.js';

/** What an answer was to. `task`: the one that holds the Board, the question or the hold. */
export type AnswerTo = { kind: 'letter'; id: string } | { kind: 'choice' | 'ask' | 'held'; task: string; id: string };

const KINDS = ['letter', 'choice', 'ask', 'held'] as const;

/** One of them as a client sent it, or null. Pure. */
export function answerToOf(raw: unknown): AnswerTo | null {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const kind = KINDS.find((k) => k === r.kind);
  if (!kind || typeof r.id !== 'string' || !r.id) return null;
  if (kind === 'letter') return { kind, id: r.id };
  return typeof r.task === 'string' && r.task ? { kind, task: r.task, id: r.id } : null;
}

/** He took back the row `row`, which answered `to`: his chat box hears it. */
export function saysGivenBack(row: string | undefined, to: readonly AnswerTo[]): void {
  if (row && to.length) bus.emit(EventNames.SESSION_ANSWER_GIVEN_BACK, { row, to: [...to], at: new Date(heard.get(row) ?? Date.now()).toISOString() }, ['web-ui'], { source: 'given-back' });
}

/** When he took each row back: what it had answered is told after a store or two is written, and an answer he gave meanwhile is a later one. */
const heard = new Map<string, number>();
const HEARD_MAX = 200;
/** He took `rows` back just now (item-taken-back.ts hears it). */
export function heardTakenBack(rows: readonly string[]): void {
  for (const r of rows) heard.set(r, Date.now());
  for (const r of heard.keys()) { if (heard.size <= HEARD_MAX) break; heard.delete(r); }
}

/**
 * The questions his words `m` on card `t` answered, by name: the one the message keeps, wherever on the card it was typed. One that keeps
 * none speaks to the card's own question, but not from another box of the card, which leaves its decision open (thread-answer-facts.ts
 * decisionReply). Pure.
 */
const answeredBy = (t: OrgThread, m: OrgThread['messages'][number]): string[] => {
  const said = { ...m, delivery: m.delivery?.by ? { by: m.delivery.by } : undefined };
  if (!hisOwnMessage(said) || !mayAnswer(said) || m.onQuestion?.thanks || m.answers?.stale) return [];
  const named = decisionNamedIn(m) ?? answeredAsk(m);
  return named ? [named] : decisionReply(said) ? spokeOf(t, { ...m, delivery: undefined }, askMarkId(t)) ?? [] : [];
};

/** The questions the words sent as `row` had answered on these threads, by name: read once they are marked taken back. Pure. */
export function askedByRow(threads: readonly OrgThread[], row: string): string[] {
  const ids = threads.flatMap((t) => t.messages.filter((m) => wentAs(m, row)).flatMap((m) => answeredBy(t, m)));
  return [...new Set(ids)];
}

/** Whether he himself answered `to` after `since` (epoch ms), on whatever page or device. Never throws. */
export async function answeredElsewhereSince(to: AnswerTo, since: number): Promise<boolean> {
  const after = (at: string | number | undefined): boolean => (typeof at === 'number' ? at : Date.parse(at ?? '')) > since;
  try {
    if (to.kind === 'letter') {
      const l = await (await import('../human-inbox/store.js')).getLetter(to.id, { deferBodies: true });
      if (!l) return false;
      return (!!l.answered && !l.answered.by && after(l.answered.at)) || (await import('../human-inbox/open-decision.js')).userWroteBack({ ...l, thread: l.thread.filter((t) => after(t.at)) });
    }
    if (to.kind === 'choice') {
      const c = (await (await import('../boards/board-store.js')).getBoard(to.task))?.choices?.[to.id];
      return !!c && !c.over && ((!c.by && after(c.at)) || (!!c.text && !c.text_by && after(c.text_at)));
    }
    const task = await (await import('../task-manager.js')).getTask(to.task);
    const ended = (task.result_report?.owed?.ended ?? []).some((e) => e.by === 'human' && after(e.at) && (to.kind === 'held' ? e.item === to.id : sameDecisionId(e.id, to.id)));
    if (ended || to.kind === 'held') return ended;
    // Answered on this task's card, or on the card of another task that asks the same, which ends it here with where.
    const last = task.status_report?.last_ask;
    if (last?.over && sameDecisionId(last.id, to.id) && (last.over.there || last.over.why === ASK_OVER.card) && after(last.over.there?.at ?? last.over.at)) return true;
    const { threads } = await (await import('../org/threads-store.js')).readThreads(to.task);
    return threads.some((t) => t.messages.some((m) => after(m.at) && m.delivery?.state !== 'dropped' && !m.delivery?.withdrawn && answeredBy(t, m).some((id) => sameDecisionId(id, to.id))));
  } catch {
    return false;
  }
}
