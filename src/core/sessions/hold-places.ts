/**
 * An item of a close's hold (hold-items.ts) that stands for a letter of the task or a choice on a Board. He is asked it there,
 * with its own options, so the hold does not ask it a second time while that place shows it to him (user-status-sync.ts
 * heldForHim, by quietLetters here), and the item is over with the letter or the choice, however that ended: nothing is left
 * there for him to answer. Where the hold itself asks a letter, in a box of its own, his words there are his reply to that letter:
 * it is answered with the item, and asks him again once he takes them back (letterOfItem, answerLetterInBox, letterAsksAgain).
 */
import { log } from '../../logging/index.js';
import { wordsSettle } from '../human-inbox/open-decision.js';
import { openOwed, type HeldPlace, type TaskOwed } from '../peers/structured-reply.js';
import type { Task } from '../types.js';
import { endHeldItems } from './hold-items.js';

export const letterItemText = (subject: string): string => `Answer the letter "${subject}"`.replace(/\s+/g, ' ').trim();
export const choiceItemText = (title: string): string => `Answer the Board choice "${title}"`.replace(/\s+/g, ' ').trim();
/** The end of an item whose letter or Board choice is over. */
export const PLACE_OVER = { letter: 'Its letter no longer waits for you.', choice: 'Its Board choice no longer waits for you.' } as const;

/** The place of an item, as the hold keeps it. One an older Walnut wrote with none, that placeOldItems found none for, asks him itself. Pure. */
export function placeOf(owed: Pick<TaskOwed, 'places'>, item: string): HeldPlace | undefined {
  return owed.places?.[item];
}

/**
 * At start: the place of an item of an open hold that a Walnut before 2026-12-29 wrote, which kept none, so its item asked him
 * still once he had answered the letter. Only by the very line Walnut itself writes for one letter or one waiting choice of that
 * task, and only when a single one has that line; any other item stays as it is. The place is kept, so this ends with the old holds.
 */
export async function placeOldItems(): Promise<number> {
  const { listTasks, updateTaskRaw } = await import('../task-manager.js');
  const all = await listTasks();
  const placeless = (t: Pick<Task, 'result_report'>): string[] => { const owed = openOwed(t.result_report); return owed?.items.filter((i) => !owed.places?.[i]) ?? []; };
  const old = all.filter((t) => placeless(t).length);
  if (!old.length) return 0;
  const [{ listLetters }, { readStatusFacts }] = await Promise.all([import('../human-inbox/store.js'), import('../user-status-sync.js')]);
  const letters = [...(await listLetters({ archived: false })).letters, ...(await listLetters({ archived: true })).letters];
  const choices = (await readStatusFacts(old, all.map((t) => t.id))).choices;
  let placed = 0;
  for (const task of old) {
    const lines: Array<{ text: string; place: HeldPlace }> = [
      ...letters.filter((l) => l.sender?.taskId === task.id).map((l) => ({ text: letterItemText(l.subject), place: { letter: l.id } })),
      ...(choices?.get(task.id) ?? []).map((c) => ({ text: choiceItemText(c.title), place: { choice: c.id, board: c.board } })),
    ];
    const found = Object.fromEntries(placeless(task).flatMap((item) => { const of = lines.filter((x) => x.text === item); return of.length === 1 ? [[item, of[0].place]] : []; }));
    if (!Object.keys(found).length) continue;
    const { changed } = await updateTaskRaw(task.id, (cur) => {
      const owed = openOwed(cur.result_report);
      return owed ? { result_report: { ...cur.result_report!, owed: { ...owed, places: { ...found, ...owed.places } } } } : null;
    }, { emitEvent: true, source: 'status-report' });
    if (!changed) continue;
    placed++;
    await endHeldPlaces(task.id);
  }
  return placed;
}

/** How that letter or choice ended, `human` when he answered it himself. Undefined: it waits for him, or cannot be read and may wait still. */
async function placeEnd(place: HeldPlace): Promise<{ by?: 'human' } | undefined> {
  if ('letter' in place) {
    const { readPointedLetters, letterStillAsks, hisAnswerAt } = await import('./letter-pointer.js');
    const l = (await readPointedLetters([place]))(place.letter);
    if (l === undefined || (l && letterStillAsks(l))) return undefined;
    return l && hisAnswerAt(l) !== undefined ? { by: 'human' } : {};
  }
  const [{ getBoardView }, { choiceSpecs }] = await Promise.all([import('../boards/board-store.js'), import('../boards/board-html.js')]);
  const board = await getBoardView(place.board).catch(() => undefined);
  if (board === undefined) return undefined;
  const said = board?.choices?.[place.choice];
  if (said) return !said.over && !(said.option ? said.by : said.text_by) ? { by: 'human' } : {};
  return board?.html && place.choice in choiceSpecs(board.html) ? undefined : {};
}

/**
 * The letters the open holds of `tasks` keep that ask him still while nothing shows them to him: he read one a while ago and did
 * not answer it, so his Needs you (`shown`, by task) lists it no more, and no card holds it. The hold asks those itself. Letters that
 * cannot be read are asked by it too: he may see one twice for a while, never nowhere.
 */
export async function quietLetters(tasks: readonly Task[], shown: ReadonlyMap<string, ReadonlyArray<{ id: string }>>): Promise<Set<string>> {
  const kept = tasks.flatMap((t) => Object.values(openOwed(t.result_report)?.places ?? {}).flatMap((p) => ('letter' in p && !shown.get(t.id)?.some((l) => l.id === p.letter) ? [{ letter: p.letter, taskId: t.id }] : [])));
  if (!kept.length) return new Set();
  const [{ readPointedLetters, letterStillAsks }, { lettersOnCards }] = await Promise.all([import('./letter-pointer.js'), import('../human-inbox/letter-threads.js')]);
  const lettersOf = await readPointedLetters(kept).catch((err: unknown) => {
    log.task.warn('letters a close left him could not be read: the hold asks them', { letters: kept.length, error: err instanceof Error ? err.message : String(err) });
    return () => undefined;
  });
  const waits = kept.filter(({ letter }) => { const l = lettersOf(letter); return l === undefined || (l && letterStillAsks(l)); });
  const onCard = await lettersOnCards(waits.map(({ letter, taskId }) => ({ id: letter, taskId }))).then((c) => c?.counted, () => undefined);
  return new Set(waits.flatMap(({ letter }) => (onCard?.has(letter) ? [] : [letter])));
}

/** Take the items whose letter or Board choice is over off the open hold of `taskId`. Never throws; true when it changed. */
export async function endHeldPlaces(taskId: string): Promise<boolean> {
  try {
    const { getTask, updateTaskRaw } = await import('../task-manager.js');
    const owed = openOwed((await getTask(taskId)).result_report);
    if (!owed) return false;
    const over: Array<{ item: string; note: string; by?: 'human' }> = [];
    for (const item of owed.items) {
      const place = placeOf(owed, item);
      const end = place && await placeEnd(place);
      if (end) over.push({ item, note: 'letter' in place ? PLACE_OVER.letter : PLACE_OVER.choice, ...end });
    }
    if (!over.length) return false;
    const at = new Date().toISOString();
    return (await updateTaskRaw(taskId, (cur) => {
      const next = over.reduce<Pick<Task, 'result_report'>>((r, o) => ({ ...r, ...endHeldItems(r.result_report, [o.item], { at, note: o.note, ...(o.by ? { by: o.by } : {}) }) }), { result_report: cur.result_report });
      return next.result_report === cur.result_report ? null : next;
    }, { emitEvent: true, source: 'status-report' })).changed;
  } catch {
    return false;
  }
}

/** The letter `item` of the open hold stands for, and whether words of his settle it: not a sign-in, nor one only a pick settles, which asks him still whatever he writes. */
export async function letterOfItem(owed: TaskOwed | undefined, item: string | undefined): Promise<{ id: string; byWords: boolean } | undefined> {
  const place = item === undefined ? undefined : owed?.places?.[item];
  if (!place || !('letter' in place)) return undefined;
  const { readPointedLetters, letterStillAsks } = await import('./letter-pointer.js');
  const l = (await readPointedLetters([place]))(place.letter);
  return l && letterStillAsks(l) ? { id: l.id, byWords: wordsSettle(l) } : undefined;
}

/** His words in the item's box, which went to the task as the row `sent.id`, on the letter as his reply. The task has them from that row, so the letter delivers nothing. */
export async function answerLetterInBox(letter: string, sent: { id: string; sessionId: string; text: string; images?: string[] }): Promise<void> {
  const { humanReplyAndDeliver } = await import('../human-inbox/letter-ops.js');
  await humanReplyAndDeliver(letter, { text: sent.text, clientId: sent.id, ...(sent.images?.length ? { images: sent.images } : {}), whileWaiting: true, delivered: { status: 'queued', sessionId: sent.sessionId, messageId: sent.id } });
}

/** He took back the words that went as `row`: the letter keeps them as a reply that never went, and asks him again. */
export async function letterAsksAgain(letter: string, row: string): Promise<void> {
  const { getLetter, recordTurnDelivery } = await import('../human-inbox/store.js');
  const l = await getLetter(letter, { deferBodies: true }), turn = l?.thread.findIndex((t) => t.from === 'human' && t.clientId === row) ?? -1;
  if (!l || turn < 0) return;
  await recordTurnDelivery(letter, turn, { at: l.thread[turn]!.at }, { status: 'failed', at: Date.now(), reason: 'taken_back' });
  const { bus } = await import('../event-bus.js');
  bus.emit('human-inbox:state', { letterId: letter, field: 'read', value: !!l.read }, [], { source: 'human-inbox' });
}
