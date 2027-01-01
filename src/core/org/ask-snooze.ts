/**
 * A Snooze pressed on a question a card of the task asks (the row's, or the card's own key, which is the question's): it is the
 * card that is put aside, so the one snooze is read by both. The row reads it from the card (ask-threads.ts askAsideOf), the card
 * says Snoozed with its time and takes it back, and asks with its choices again when it ends. Kept on the task's item alone, the
 * row slept while the card had no question, no choices and no time on it, and read as work in hand (2027-01-01). A question no card
 * asks, and every other kind of item, keeps its snooze on the item (action-needed.ts writeSnooze).
 */
import type { Task } from '../types.js';
import { askCardsAside, askPlacesOf, standingAskId } from './ask-threads.js';
import { ThreadError, type ThreadWriter } from './threads-model.js';

/** The card whose snooze is the snooze of the item `item` of `task`: the one that asks it, or, to bring it back, the one put aside with it. */
async function cardOf(task: Task, item: string, until: string | null): Promise<string | undefined> {
  const { readThreads } = await import('./threads-store.js'), { threads } = await readThreads(task.id);
  // The status's own item may go by its words (standingAskId), asleep too: the card holds it by its report's id.
  const s = task.user_status, its = s?.actions?.find((a) => a.id === item);
  const standing = its?.kind === 'ask' ? standingAskId({ ...s!, state: 'needs', source: 'session', ask: its.summary }, task.status_report) : undefined;
  const ids = [item, ...(standing ? [standing] : [])];
  const places = until ? askPlacesOf(task, threads) : new Map<string, string>(), aside = askCardsAside(task, threads);
  for (const id of ids) { const on = places.get(id) ?? aside.get(id)?.id; if (on) return on; }
  return undefined;
}

/**
 * Put the card that asks `item` aside until `until`, or bring it back (`null`). Answers until when the card is put aside now: his own
 * snooze of it stands through a task's `null` (threads-model.ts hisSnoozeRuns). Null: no card asks it, or the card is gone by now.
 */
export async function snoozeAskOnCard(task: Task, item: string, until: string | null, by: ThreadWriter): Promise<{ until: string | null } | null> {
  const card = await cardOf(task, item, until);
  if (!card) return null;
  try { return { until: (await (await import('./threads-store.js')).patchThread(task.id, card, { snooze: until ?? '' }, by)).snoozed?.until ?? null }; } catch (err) {
    if (err instanceof ThreadError && (err.code === 'thread_closed' || err.code === 'no_thread')) return null;
    throw err;
  }
}
