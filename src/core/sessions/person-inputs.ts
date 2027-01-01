/**
 * Whether what he sent a task's sessions spoke to ONE question of the task. SessionRecord.humanInputAt says only when he
 * last wrote. A task may have two questions for him, one on a card and one in its report: his press on the card is his input
 * to the session too, and read by its time alone it counted as his word on the report's question, which then went out of his
 * sight with no answer (2026-12-28: that card turned Snoozed, its question and choices gone).
 *
 * So the session keeps, beside the time, the queue row of each of his last inputs (`personInputs`, person-input-stamp.ts), and the
 * message filed for that row says which question it speaks to, by id, never by its words (org/same-question.ts spokeOf): the one it
 * names, else that of the card he typed it on. A line in the chat that names none speaks to every question, and so does one Walnut
 * cannot tell (no row kept: an older host's stamp; no message found). One typed in the box of something a close left him speaks to
 * that alone (`to`, hold-box.ts). One made neither there nor on a card (a letter's answer) speaks to none.
 *
 * Every reader of "he wrote since" that ends or hides a question asks here. Pure but for the one that reads the stores.
 */
import type { Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import { wordsItemId } from '../action-needed.js';
import { besideAsks } from '../ask-decision.js';
import { hisOwnMessage, wentAs } from '../org/thread-answer-facts.js';
import { askMarkId } from '../org/ask-thread-mark.js';
import { spokeOf } from '../org/same-question.js';
import type { OrgThread } from '../org/threads-model.js';
import type { InputRecord } from './person-input-stamp.js';

type Ids = readonly (string | undefined)[];

/** The ids his answer to the question of report `r` may name it by: the decision's own, those it was asked under before its task said they are one, and the one its card goes by while it stands from an older report (action-needed.ts wordsItemId). Pure. */
export const reportQuestionIds = (r: Pick<StatusReport, 'ask_id' | 'ask' | 'ask_also'>): Array<string | undefined> => [r.ask_id, ...(r.ask_also ?? []), ...(r.ask ? [wordsItemId(r.ask)] : [])];

const among = (to: readonly string[], ids: Ids): boolean => to.some((x) => ids.some((id) => id?.toLowerCase() === x.toLowerCase()));

/** The report `r` asks him the question that goes by `id`. Pure. */
export const asksByName = (r: StatusReport | null | undefined, id: string): r is StatusReport & { ask: string } => !!r?.ask && among([id], reportQuestionIds(r));

/** The report `r` asks him the question that goes by `id`, or keeps it beside its own (ask-decision.ts besideAsks). Pure. */
export const asksSomewhere = (r: StatusReport | null | undefined, id: string): boolean => [r, ...besideAsks(r)].some((x) => asksByName(x, id));

/** His message `m` on card `t` speaks to the decision that goes by one of `ids`, or to every question. Pure. */
export function speaksTo(t: OrgThread, m: OrgThread['messages'][number], ids: Ids): boolean {
  const to = spokeOf(t, m, askMarkId(t));
  return !to || among(to, ids);
}

/**
 * When he wrote to these sessions in words that speak to the decision that goes by one of `ids` (none known: only what speaks to
 * every question). `threads`: the task's own, where his messages are filed. `named`: only words that name it, as those typed in
 * its own box or on its card do; a line in the chat is about it for all Walnut knows, and ends nothing a close left him. Pure.
 */
export function spokeTimes(recs: readonly InputRecord[], threads: readonly OrgThread[], ids: Ids, named = false): string[] {
  // His words on that very question, where they are filed: they count however many inputs came since.
  const out = threads.flatMap((t) => t.messages.filter((m) => hisOwnMessage(m) && among(spokeOf(t, m, askMarkId(t)) ?? [], ids)).map((m) => m.at));
  for (const rec of recs) {
    const kept = rec.personInputs ?? [], last = rec.chatInputAt;
    if (!named && last && last > (kept.at(-1)?.at ?? '')) out.push(last);
    for (const { at, row, chat, to } of kept) {
      if (to) { if (chat && among([to], ids)) out.push(at); continue; }
      const said = row ? threads.flatMap((t) => [...t.messages.filter((m) => wentAs(m, row)).map((m) => spokeOf(t, m, askMarkId(t))), ...(t.movedTo?.said ?? []).filter((s) => s.rows.includes(row)).map((s) => s.to)]) : [];
      if (said.length ? said.some((asks) => (asks ? among(asks, ids) : chat && !named)) : chat && !named) out.push(at);
    }
  }
  return out;
}

/** The newest of `spokeTimes`, or undefined. Pure. */
export const spokeAt = (...args: Parameters<typeof spokeTimes>): string | undefined => spokeTimes(...args).sort().pop();

/**
 * When he last answered the decision that goes by one of `ids`: his press, his words from its own box, or words its task said
 * answer it. Any other line on its card is none, though it is filed on the question that card asked by then: the card may ask
 * on beside it. Undefined: never. Pure.
 */
export function answeredAt(recs: readonly InputRecord[], threads: readonly OrgThread[], ids: Ids): string | undefined {
  const answered = (m: OrgThread['messages'][number]): string | undefined =>
    (m.delivery?.withdrawn ? undefined : m.answers?.ask_id ?? m.repick?.askId ?? (m.onQuestion?.named && !m.onQuestion.thanks ? m.onQuestion.askId : undefined));
  const isOne = (id: string | undefined): boolean => !!id && among([id], ids);
  return [
    ...threads.flatMap((t) => t.messages.filter((m) => hisOwnMessage(m) && isOne(answered(m))).map((m) => m.at)),
    ...recs.flatMap((r) => (r.personInputs ?? []).filter((i) => i.chat && isOne(i.to)).map((i) => i.at)),
  ].sort().pop();
}

/** Whether what these sessions keep of his inputs (since `since`) needs the task's threads to be read. Pure. */
export const namesRows = (recs: readonly InputRecord[], since = ''): boolean => recs.some((r) => r.personInputs?.some((i) => i.row && i.at >= since));

/** When he last wrote in `task`, over all its sessions; `ids`: in words that speak to that decision, `named`: that name it (spokeTimes). What cannot be read tells nothing. */
export async function personInputAtOf(task: Pick<Task, 'id' | 'session_id' | 'session_ids'>, ids?: readonly (string | undefined)[], named = false): Promise<string | undefined> {
  try {
    const { listSessionsForTasks } = await import('../session-tracker.js');
    const recs = await listSessionsForTasks(new Set([task.id]), new Set([task.session_id, ...(task.session_ids ?? [])].filter((x): x is string => !!x)));
    if (!ids) return recs.map((r) => r.humanInputAt).filter((at): at is string => !!at).sort().pop();
    const threads = namesRows(recs) ? (await (await import('../org/threads-store.js')).readThreads(task.id).catch(() => ({ threads: [] }))).threads : [];
    return spokeAt(recs, threads, ids, named);
  } catch {
    return undefined;
  }
}
