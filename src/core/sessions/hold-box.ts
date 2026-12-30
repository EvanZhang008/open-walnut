/**
 * The box of one item a close left him (result_report.owed, hold-items.ts). An item is no question of a card, so its box has no
 * thread to file his words under; it names the item instead, by the id the hold gave it (TaskOwed.item_ids), in the field a
 * card's box names its question in (org/box-ref.ts PressRef). His words there speak to that item alone and end it: the input
 * keeps the item's id (PersonInput.to, read by person-inputs.ts), so no question of the task takes them as an answer.
 *
 * The question the task's report asks is one of the items too. No card may hold it, so its box names it by its own id
 * (ActionItem.hold): his words there answer it, and end its item.
 *
 * An older page and the phone name nothing: their words are a line in the chat, and end no item.
 */
import { log } from '../../logging/index.js';
import { endHeldItems, heldAgain, heldItems, isItemBox, itemOfBox } from './hold-items.js';
import { inputSpeaksTo } from './person-input-stamp.js';
import { asksByName } from './person-inputs.js';
import { openOwed } from '../peers/structured-reply.js';
import type { Task } from '../types.js';
import type { PressRef } from '../org/box-ref.js';

/** The end of an item he answered in its own box. */
export const ANSWERED_IN_BOX = 'You answered it in its own box.';

const failed = (what: string, at: object) => (err: unknown): void => log.session.warn(what, { ...at, error: err instanceof Error ? err.message : String(err) });

/** The question of the task's report is one of the things a close left for him. Only words that name it end it. Pure. */
export function leftQuestion(task: Pick<Task, 'status_report' | 'result_report'>): boolean {
  const r = task.status_report;
  return r?.state === 'needs' && heldItems(openOwed(task.result_report), { ask: r.ask, id: r.ask_id }).length > 0;
}

/** The items of the open hold the box `ask` is of: the one of that box, or the question of the report that goes by that id. */
function itemsOfBox(cur: Pick<Task, 'result_report' | 'status_report'>, ask: string): string[] {
  const item = isItemBox(ask) ? itemOfBox(cur.result_report, ask) : undefined, r = cur.status_report;
  return item !== undefined ? [item] : asksByName(r, ask) ? heldItems(openOwed(cur.result_report), { ask: r.ask, id: r.ask_id }) : [];
}

/**
 * He sent `row` from the box `press` names: when that is an item `taskId` left him, it is over. Called once the words are queued,
 * or, where the session had them without this leader, when it hears of them (`at`: when he sent them). Never throws.
 */
export async function saidInHoldBox(taskId: string | undefined, sent: { id: string; sessionId: string; at?: string }, press: PressRef | undefined): Promise<boolean> {
  if (!taskId || !press) return false;
  try {
    const { getTask, updateTaskRaw } = await import('../task-manager.js');
    if (!isItemBox(press.ask) && !asksByName((await getTask(taskId)).status_report, press.ask)) return false;
    const at = new Date().toISOString();
    const { changed } = await updateTaskRaw(taskId, (cur) => {
      const next = endHeldItems(cur.result_report, itemsOfBox(cur, press.ask), { at, by: 'human', note: ANSWERED_IN_BOX, row: sent.id });
      return next.result_report ? next : null;
    }, { emitEvent: true, source: 'status-report' });
    // Over already, answered on another page: the words are to it all the same, never to a question asked since.
    await inputSpeaksTo(sent.sessionId, sent.id, press.ask, sent.at ?? at);
    return changed;
  } catch (err) {
    failed('words in the box of a thing a close left him ended nothing', { taskId, messageId: sent.id })(err);
    return false;
  }
}

/** What went as `rows` was taken back before the task read it, by him or by the companion that delivers it another way: an item those words ended is his again. Never throws. */
export async function holdBoxTakenBack(taskId: string | undefined, rows: readonly string[]): Promise<void> {
  if (!taskId) return;
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => {
    const next = heldAgain(cur.result_report, (e) => !!e.row && rows.includes(e.row));
    return next.result_report ? next : null;
  }, { emitEvent: true, source: 'status-report' }).catch(failed('a thing a close left him was not put back', { taskId }));
}
