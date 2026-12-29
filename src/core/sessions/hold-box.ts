/**
 * The box of one item a close left him (result_report.owed, hold-items.ts). An item is no question of a card, so its box has no
 * thread to file his words under; it names the item instead, by the id the hold gave it (TaskOwed.item_ids), in the field a
 * card's box names its question in (org/box-ref.ts PressRef). His words there speak to that item alone and end it: the input
 * keeps the item's id (PersonInput.to, read by person-inputs.ts), so no question of the task takes them as an answer.
 *
 * An older page and the phone name nothing: their words are a line in the chat, and end no item.
 */
import { log } from '../../logging/index.js';
import { endHeldItems, heldAgain, isItemBox, itemOfBox } from './hold-items.js';
import { inputSpeaksTo } from './person-input-stamp.js';
import type { PressRef } from '../org/box-ref.js';

/** The end of an item he answered in its own box. */
export const ANSWERED_IN_BOX = 'You answered it in its own box.';

const failed = (what: string, at: object) => (err: unknown): void => log.session.warn(what, { ...at, error: err instanceof Error ? err.message : String(err) });

/** He sent `row` from the box `press` names: when that is an item `taskId` left him, it is over. Called once the words are queued. Never throws. */
export async function saidInHoldBox(taskId: string | undefined, sent: { id: string; sessionId: string }, press: PressRef | undefined): Promise<boolean> {
  if (!taskId || !press || !isItemBox(press.ask)) return false;
  try {
    const { updateTaskRaw } = await import('../task-manager.js');
    const at = new Date().toISOString();
    const { changed } = await updateTaskRaw(taskId, (cur) => {
      const item = itemOfBox(cur.result_report, press.ask), next = item === undefined ? {} : endHeldItems(cur.result_report, [item], { at, by: 'human', note: ANSWERED_IN_BOX, row: sent.id });
      return next.result_report ? next : null;
    }, { emitEvent: true, source: 'status-report' });
    // Over already, answered on another page: the words are to it all the same, never to a question asked since.
    await inputSpeaksTo(sent.sessionId, sent.id, press.ask, at);
    return changed;
  } catch (err) {
    failed('words in the box of a thing a close left him ended nothing', { taskId, messageId: sent.id })(err);
    return false;
  }
}

/** He took back what went as `rows` before the task read it: an item those words ended is his again. Never throws. */
export async function holdBoxTakenBack(taskId: string | undefined, rows: readonly string[]): Promise<void> {
  if (!taskId) return;
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => {
    const next = heldAgain(cur.result_report, (e) => !!e.row && rows.includes(e.row));
    return next.result_report ? next : null;
  }, { emitEvent: true, source: 'status-report' }).catch(failed('a thing a close left him was not put back', { taskId }));
}
