/**
 * Whether what he sent a task's sessions spoke to ONE question of the task. SessionRecord.humanInputAt says only when he
 * last wrote. A task may have two questions for him, one on a card and one in its report: his press on the card is his input
 * to the session too, and read by its time alone it counted as his word on the report's question, which then went out of his
 * sight with no answer (2026-12-28: that card turned Snoozed, its question and choices gone).
 *
 * So the session keeps, beside the time, the queue row of each of his last inputs (`personInputs`, person-input-stamp.ts), and the message filed
 * for that row says which decision it answers (its id, never its words). An input that names a decision speaks to that one
 * alone, and to none once he took it back; one that names none (a chat line) speaks to every question, as it always did, and
 * so does one Walnut cannot tell (no row kept: an older host's stamp; no message found).
 *
 * Every reader of "he wrote since" that ends or hides a question asks here. Pure but for the two that read the stores.
 */
import type { Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import { wordsItemId } from '../action-needed.js';
import { decisionNamedIn, wentAs } from '../org/thread-answer-facts.js';
import { answeredAsk } from '../org/same-question.js';
import type { OrgThread } from '../org/threads-model.js';
import type { InputRecord } from './person-input-stamp.js';

type Said = Pick<OrgThread, 'messages'>;

/** The ids his answer to the question of report `r` may name it by: the decision's own, and the one its card goes by while it stands from an older report (action-needed.ts wordsItemId). Pure. */
export const reportQuestionIds = (r: Pick<StatusReport, 'ask_id' | 'ask'>): Array<string | undefined> => [r.ask_id, ...(r.ask ? [wordsItemId(r.ask)] : [])];

/** The decision a message of his is about, by its id: the one it answers or whose pick it changes, else the one his thanks were typed on. */
const decisionOf = (m: OrgThread['messages'][number]): string | undefined => decisionNamedIn(m) ?? answeredAsk(m) ?? (m.onQuestion ? answeredAsk({ took: m.took }) : undefined);

/** His message `m` speaks to the decision that goes by one of `ids`: it names that one and he has not taken it back, or it names none. Pure. */
export function speaksTo(m: OrgThread['messages'][number], ids: readonly (string | undefined)[]): boolean {
  const named = decisionOf(m)?.toLowerCase();
  return !named || (!m.delivery?.withdrawn && ids.some((id) => id?.toLowerCase() === named));
}

/**
 * When he wrote to these sessions in words that speak to the decision that goes by one of `ids` (none known: every input that
 * names another speaks to that other alone). `threads`: the task's own, where his messages are filed. `chat`: only what he
 * typed into the chat. Pure.
 */
export function spokeTimes(recs: readonly InputRecord[], threads: readonly Said[], ids: readonly (string | undefined)[], opts: { chat?: boolean } = {}): string[] {
  const out: string[] = [];
  for (const rec of recs) {
    const last = opts.chat ? rec.chatInputAt : rec.humanInputAt, kept = (rec.personInputs ?? []).filter((i) => !opts.chat || i.chat);
    if (last && !kept.some((i) => i.at === last)) out.push(last);
    for (const { at, row } of kept) {
      const said = row ? threads.flatMap((t) => t.messages.filter((m) => wentAs(m, row))) : [];
      if (!said.length || said.some((m) => speaksTo(m, ids))) out.push(at);
    }
  }
  return out;
}

/** The newest of `spokeTimes`, or undefined. Pure. */
export const spokeAt = (...args: Parameters<typeof spokeTimes>): string | undefined => spokeTimes(...args).sort().pop();

/** Whether what these sessions keep of his inputs (since `since`) needs the task's threads to be read. Pure. */
export const namesRows = (recs: readonly InputRecord[], since = ''): boolean => recs.some((r) => r.personInputs?.some((i) => i.row && i.at >= since));

/** When he last wrote in `task`, over all its sessions; `ids`: in words that speak to that decision (spokeTimes). What cannot be read tells nothing. */
export async function personInputAtOf(task: Pick<Task, 'id' | 'session_id' | 'session_ids'>, ids?: readonly (string | undefined)[]): Promise<string | undefined> {
  try {
    const { listSessionsForTasks } = await import('../session-tracker.js');
    const recs = await listSessionsForTasks(new Set([task.id]), new Set([task.session_id, ...(task.session_ids ?? [])].filter((x): x is string => !!x)));
    if (!ids) return recs.map((r) => r.humanInputAt).filter((at): at is string => !!at).sort().pop();
    const threads = namesRows(recs) ? (await (await import('../org/threads-store.js')).readThreads(task.id).catch(() => ({ threads: [] }))).threads : [];
    return spokeAt(recs, threads, ids);
  } catch {
    return undefined;
  }
}
