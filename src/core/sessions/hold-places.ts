/**
 * An item of a close's hold (hold-items.ts) that stands for a letter of the task or a choice on a Board. He is asked it there,
 * with its own options, so the hold never asks it a second time (user-status-sync.ts heldForHim), and the item is over with the
 * letter or the choice, however that ended: nothing is left there for him to answer.
 */
import type { LetterRecord } from '../human-inbox/types.js';
import { openOwed, type HeldPlace, type TaskOwed } from '../peers/structured-reply.js';
import type { Task } from '../types.js';
import { endHeldItems } from './hold-items.js';

export const letterItemText = (subject: string): string => `Answer the letter "${subject}"`.replace(/\s+/g, ' ').trim();
export const choiceItemText = (title: string): string => `Answer the Board choice "${title}"`.replace(/\s+/g, ' ').trim();
/** The end of an item whose letter or Board choice is over. */
export const PLACE_OVER = { letter: 'Its letter no longer waits for you.', choice: 'Its Board choice no longer waits for you.' } as const;

/** An item with no place is `words` of a letter or a choice: the item Walnut words after them, or, as the status showed it, they alone. */
const isPlaceItem = (item: string, words: string, text: (words: string) => string): boolean => item === text(words) || item === words.replace(/\s+/g, ' ').trim();

/** The place of an item: as the hold keeps it, or, on a hold an older Walnut wrote, the one Walnut words the item after. Pure. */
export function placeOf(owed: Pick<TaskOwed, 'places' | 'item_ids'>, item: string, open: { letters: ReadonlyArray<{ id: string; subject: string }>; choices: ReadonlyArray<{ id: string; board: string; title: string }> }): HeldPlace | undefined {
  const kept = owed.places?.[item];
  if (kept) return kept;
  if (owed.item_ids) return undefined;
  const letter = open.letters.find((l) => isPlaceItem(item, l.subject, letterItemText));
  if (letter) return { letter: letter.id };
  const choice = open.choices.find((c) => isPlaceItem(item, c.title, choiceItemText));
  return choice && { choice: choice.id, board: choice.board };
}

/** That letter or choice waits for him no more. One that cannot be read may wait still. */
async function placeOver(place: HeldPlace): Promise<boolean> {
  if ('letter' in place) {
    const { readPointedLetters, letterStillAsks } = await import('./letter-pointer.js');
    const l = (await readPointedLetters([place]))(place.letter);
    return l === null || (l !== undefined && !letterStillAsks(l));
  }
  const [{ getBoardView }, { choiceSpecs }] = await Promise.all([import('../boards/board-store.js'), import('../boards/board-html.js')]);
  const board = await getBoardView(place.board).catch(() => undefined);
  return board !== undefined && (!board?.html || !!board.choices?.[place.choice] || !(place.choice in choiceSpecs(board.html)));
}

/** The letters of `taskId` that `items` of an older Walnut's hold, which kept no place, stand for: by the words Walnut gives such an item. */
async function lettersBefore(taskId: string, items: readonly string[]): Promise<LetterRecord[]> {
  const { listLetters } = await import('../human-inbox/store.js');
  const all = await Promise.all([false, true].map((archived) => listLetters({ archived }).then((l) => l.letters, () => [] as LetterRecord[])));
  return all.flat().filter((l) => l.sender?.taskId === taskId && items.some((i) => isPlaceItem(i, l.subject, letterItemText)));
}

/** Take the items whose letter or Board choice is over off the open hold of `taskId`. Never throws; true when it changed. */
export async function endHeldPlaces(taskId: string): Promise<boolean> {
  try {
    const { getTask, updateTaskRaw } = await import('../task-manager.js');
    const owed = openOwed((await getTask(taskId)).result_report);
    if (!owed) return false;
    const old = owed.item_ids ? [] : await lettersBefore(taskId, owed.items);
    const over: Array<{ item: string; note: string }> = [];
    for (const item of owed.items) {
      const place = placeOf(owed, item, { letters: old, choices: [] });
      if (place && await placeOver(place)) over.push({ item, note: 'letter' in place ? PLACE_OVER.letter : PLACE_OVER.choice });
    }
    if (!over.length) return false;
    const at = new Date().toISOString();
    return (await updateTaskRaw(taskId, (cur) => {
      const next = over.reduce<Pick<Task, 'result_report'>>((r, o) => ({ ...r, ...endHeldItems(r.result_report, [o.item], { at, note: o.note }) }), { result_report: cur.result_report });
      return next.result_report === cur.result_report ? null : next;
    }, { emitEvent: true, source: 'status-report' })).changed;
  } catch {
    return false;
  }
}
