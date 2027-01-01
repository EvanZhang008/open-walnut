/**
 * A card holding its task's ask keeps it while the task's session answers a question he typed in one
 * of the card's boxes (2026-12-08 review, C2: a Follow up from a box turned the card Working and
 * folded it, because the held ask is read through the task's status, and the status shows no ask
 * while a turn takes his words). His box question is about that box; the decision is still his.
 *
 * Read here, and nothing else (never the session's running mark):
 *  - the task's stored report still asks this decision (its decision id is the thread's place id);
 *  - the status shows no ask of its own now: it is not in needs, and no answer is recorded for the
 *    ask (answeredFor), no other task asks it (sameAsk), nobody put it aside (snoozed);
 *  - he typed in a box of this thread since the task began asking this decision (the start of its
 *    run of asks: the report's `since`, else the place's time), in a box (typedInBox: `inBox` or
 *    `re`), his own words (no agent's on his behalf), not dropped. The run's start, not the current
 *    report's turn: a session that answers his box question writes its report during that turn,
 *    after his question, and the card must not fold to Working until the turn ends (review P9).
 * The caller (thread-report-ask.ts withHeldAsk) also keeps it only while the thread is open, not put
 * aside, and holds no word of his outside a box since the current report asked it (askedSince, a
 * stricter clock: his words in the decision's field before the task asked again are no answer).
 *
 * Released by what releases a held decision today: his answer to it (a choice, or words typed
 * outside a box: repliedSinceAsk), a report naming another decision or none (the place no longer
 * matches; keepAskOnThread takes it off), a close, an answer recorded for the ask, a snooze, the task
 * done. A restart mid-turn changes none of these facts: the card keeps the decision until the turn's
 * report says otherwise. Pure.
 */
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';
import type { TaskAsk } from './thread-report-ask.js';
import { typedInBox } from './reads-nothing.js';
import { askSinceOf } from '../sessions/user-spoke.js';

/** What stands under the question on the task's own card, as taskAskNow cuts it. */
const MORE_MAX = 1200;

type Asking = Pick<Task, 'phase' | 'status' | 'user_status'> & Partial<Pick<Task, 'status_report'>>;

/**
 * When the task's current report asked the decision placed on `t` (2026-12-08 review, P4: his words
 * in the decision's own field before the task asked again are no reply to this ask): the report's own
 * turn, the earlier of its time and its turn's end (so a word typed after that turn ended still
 * counts). Not the run's start (`since`, ask_since): a task that answers his words and asks the same
 * decision again continues the run, and the spec measured the card let go by it. Pure.
 */
export function askedSince(task: Pick<Task, 'status_report'> | null | undefined, t: Pick<OrgThread, 'reportAsk'>, reported: Pick<TaskAsk, 'since'>): string | undefined {
  const r = task?.status_report;
  return (r ? askSinceOf({ at: r.at, turn_ended_at: r.turn_ended_at }) : null) ?? reported.since ?? t.reportAsk?.at;
}

/** He typed in a box of the thread after `since`: his own words, sent. */
export function boxQuestionSince(t: Pick<OrgThread, 'messages'>, since: string): boolean {
  return t.messages.some((m) => m.at > since && typedInBox(m) && m.delivery?.state !== 'dropped' && (!m.delivery?.by || m.delivery.by === 'human'));
}

/**
 * The decision `t` keeps through a turn that answers his box question: the report's ask (`reported`,
 * reportAskOf of the task's report), its detail and choices from that report; null when any fact
 * above does not hold.
 */
export function askHeldThroughBox(task: Asking | null | undefined, t: Pick<OrgThread, 'reportAsk' | 'messages'>, reported: TaskAsk | null): TaskAsk | null {
  if (!task || task.phase === 'COMPLETE' || task.status === 'done' || !reported) return null;
  const s = task.user_status;
  // A Needs you that is a card's (source thread) is no ask of the task's own: it may be this very card's question, held here.
  if (!s || (s.state === 'needs' && s.source !== 'thread') || s.sameAsk || s.answeredFor || s.snoozed) return null;
  const place = t.reportAsk;
  const since = reported.since ?? place?.at;
  if (!place || !since || place.id !== reported.id || !boxQuestionSince(t, since)) return null;
  const r = task.status_report;
  const more = r?.ask_more?.trim() ? r.ask_more.trim().slice(0, MORE_MAX) : undefined;
  return { id: reported.id, ask: reported.ask, ...(more ? { more } : {}), ...(r?.ask_options?.length ? { options: r.ask_options } : {}) };
}
