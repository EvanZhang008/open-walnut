/**
 * The mark of a place that ended with words of his (standing-asks.ts writes it), read by a write that
 * asks that decision again: refused once, naming where to read (ask-repeat.ts refuseAfterEnd).
 */
import type { Task } from '../types.js';
import { readCard } from './card-end.js';
import type { StandingAsk } from './task-record-types.js';
import { flat, sameWords } from './standing-asks.js';

/** How long an ended mark holds a repeat of its decision back: as long as an answer of his (same-ask.ts ASK_ANSWER_HOLD_MS). */
const ENDED_HOLD_MS = 7 * 24 * 60 * 60_000;

/**
 * The mark of `task` whose place ended with words of his (his choice, or words to read), for a write
 * that asks that decision again: the write is refused once and told where to read (ask-repeat.ts
 * refuseAfterEnd), since no record anywhere else holds what he typed in a chat. Pure.
 */
export function endedMarkFor(task: Pick<Task, 'standing_asks'>, texts: readonly string[], nowMs = Date.now()): StandingAsk | undefined {
  return (task.standing_asks ?? []).find((m) => !!m.ended && !!m.how && !m.again && nowMs - Date.parse(m.ended) <= ENDED_HOLD_MS && texts.some((x) => sameWords(m, x)));
}

/** The line a write that repeats an ended mark's decision is refused with. `title`: the place's task, told only when its words may be. Pure. */
export function endedMarkLine(m: StandingAsk, title: string): string {
  const whose = m.quiet ? `the task ${m.node}` : `${flat(title, 40)} (${m.node})`;
  const where = m.threadId ? `on the card ${m.threadId} of ${whose}` : `in the task ${whose}`;
  const read = m.threadId ? readCard(m.threadId, m.node!) : `task_history ${m.node}`;
  if (m.how === 'answered') {
    return `You left this decision to the ask ${where}, and the user answered it there${m.chose ? `: he chose "${m.chose}"` : ` (${read})`}. `
      + 'If yours is that decision, do not ask it again: act on his choice, only for what that place asked.';
  }
  return `You left this decision to the ask ${where}, and the user wrote there after that. Read what he wrote first (${read}): if it answers your question, do not ask it again.`;
}

/** The task asked its ended mark's decision again and was refused: the same write goes through next time. Never throws. */
export async function markAskedAgain(taskId: string, mark: StandingAsk, nowMs = Date.now()): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const at = new Date(nowMs).toISOString();
  await updateTaskRaw(taskId, (cur) => ({
    standing_asks: (cur.standing_asks ?? []).map((k) => (k.with === mark.with && k.ended === mark.ended && !k.again ? { ...k, again: at } : k)),
  }), { push: false, source: 'standing-asks' }).catch(() => {});
}
