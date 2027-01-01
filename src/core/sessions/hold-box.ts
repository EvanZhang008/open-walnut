/**
 * The box of one item a close left him (result_report.owed, hold-items.ts). An item is no question of a card, so its box has no
 * thread to file his words under; it names the item instead, by the id the hold gave it (TaskOwed.item_ids), in the field a
 * card's box names its question in (org/box-ref.ts PressRef). His words there speak to that item alone and end it: the input
 * keeps the item's id (PersonInput.to, read by person-inputs.ts), so no question of the task takes them as an answer.
 *
 * The question the task's report asks is one of the items too. No card may hold it, so its box names it by its own id
 * (ActionItem.hold): his words there answer it, and end its item. The box of one it asks beside that on no card names that one alone.
 *
 * An item that is a decision a card elsewhere asks (hold-items.ts askedElsewhere: the card of a lead the report left it to, or one
 * that names this task) is that decision: his words are filed on that card too, as a reply typed in its own box is
 * (org/thread-reply.ts replyOnThread), so the card reads answered and whoever waits on it is told. By the id alone: with the card
 * closed, or asking that decision no more, or with a task that may not be told them, his words are to this task only. Taken back here, they are taken back there.
 *
 * An item that is a letter the hold asks itself is answered with that letter: his words in its box are his reply there
 * (hold-places.ts answerLetterInBox). One his words cannot settle (a sign-in, one only a pick settles) stays his, for it asks him still.
 *
 * An older page and the phone name nothing: their words are a line in the chat, and end no item. But for a question the hold keeps
 * with its choices (TaskOwed.forms), which is asked beside another: the sentence their words are framed in
 * (user-status.ts askAnswerText) says which of the two they answer, word for word.
 */
import { log } from '../../logging/index.js';
import { askedElsewhere, endHeldItems, heldAgain, heldItems, heldWords, isItemBox, itemOfBox, withForms } from './hold-items.js';
import { answerLetterInBox, letterOfItem } from './hold-places.js';
import { saysGivenBack } from './given-back.js';
import { inputSpeaksTo } from './person-input-stamp.js';
import { asksByName, asksSomewhere } from './person-inputs.js';
import { besideAsks } from '../ask-decision.js';
import { holdsDecisionId, sameDecisionId } from '../org/ask-id-words.js';
import { quotesAsk } from '../org/card-answer-thread.js';
import { spokeOf } from '../org/same-question.js';
import { wentAs } from '../org/thread-answer-facts.js';
import type { HeldCardEnd } from '../org/held-on-card.js';
import { openOwed, type HeldDecision, type HeldItemEnd } from '../peers/structured-reply.js';
import { askFormFrom, cardAnswerReadings, cardAnswerWordsOn } from '../user-status.js';
import { askedInWords } from '../same-ask.js';
import type { Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import type { PressRef } from '../org/box-ref.js';

/** The end of an item he answered in its own box. */
export const ANSWERED_IN_BOX = 'You answered it in its own box.';

const failed = (what: string, at: object) => (err: unknown): void => log.session.warn(what, { ...at, error: err instanceof Error ? err.message : String(err) });

/** The question of the task's report, or `r`, one it asks beside that, is one of the things a close left for him. Only words that name it end it. Pure. */
export function leftQuestion(task: Pick<Task, 'status_report' | 'result_report'>, r: Pick<StatusReport, 'state' | 'ask' | 'ask_id'> | null | undefined = task.status_report): boolean {
  return r?.state === 'needs' && heldItems(openOwed(task.result_report), { ask: r.ask, id: r.ask_id }).length > 0;
}

/** The items of the open hold the box `ask` is of: the one of that box, the question of the report that goes by that id, or the one the hold has by it (a page drew its box while the report asked it). */
function itemsOfBox(cur: Pick<Task, 'result_report' | 'status_report'>, ask: string): string[] {
  const item = isItemBox(ask) ? itemOfBox(cur.result_report, ask) : undefined, r = cur.status_report, owed = openOwed(cur.result_report);
  return item !== undefined ? [item] : asksByName(r, ask) ? heldItems(owed, { ask: r.ask, id: r.ask_id }) : heldItems(owed, { id: ask });
}

/** `ask` names a thing a close left him, over or not, that the task's report asks no more: his words there are to that thing alone. */
export const namesLeft = (cur: Pick<Task, 'result_report' | 'status_report'>, ask: string): boolean =>
  isItemBox(ask) || (!asksByName(cur.status_report, ask) && heldItems(openOwed(cur.result_report), { id: ask }).length > 0)
  || (!asksSomewhere(cur.status_report, ask) && !!cur.result_report?.owed?.ended?.some((e) => e.id?.toLowerCase() === ask.toLowerCase()));

/** `ask` names a question the task asks, or a thing its close left him, over or not. */
const namesOne = (cur: Pick<Task, 'result_report' | 'status_report'>, ask: string): boolean => namesLeft(cur, ask) || asksSomewhere(cur.status_report, ask);

/** The sentences his words from the box of `item` may be framed in: the whole one, and a long one as its box shows it. */
const framesOf = (item: string): string[] => [item, heldWords(item), askFormFrom(heldWords(item)).summary];

/** What he sent from a box: the queue row it went as, its words and pictures, and when, where this leader hears of it later. */
interface SentWords { id: string; sessionId: string; text: string; images?: string[]; at?: string }

/**
 * Whether the task `holder`, and so its card, may be told what he said to `taskId` (same-ask-tree.ts toldIn: a task above it always, another
 * team's never what a private one, or one under it, was told). Where it may not, his words stay in the task they were said to, and that card goes on asking.
 */
async function toldOnCard(taskId: string, holder: string): Promise<boolean> {
  const [{ taskStoreSnapshot }, { toldTo }] = await Promise.all([import('../task-manager.js'), import('../same-ask-tree.js')]);
  const may = await toldTo(holder, (await taskStoreSnapshot()))({ taskId });
  if (!may) log.session.info('words in the box of a thing a close left him stay off the card that asks it: its task may not be told them', { taskId, holder });
  return may;
}

/** His words in the box of `item`, filed on the card that asks that decision, under the row they went to `taskId` as. The task has them from its box, so no line tells it. */
async function answerOnCard(taskId: string, sent: SentWords, { item, asked }: { item: string; asked: HeldDecision }, at: string): Promise<void> {
  const [{ readThreads }, { askingById }, { replyOnThread }] = await Promise.all([import('../org/threads-store.js'), import('../org/answered-twins.js'), import('../org/thread-reply.js')]);
  // A letter or a Board choice is answered at its own place alone.
  const card = (await readThreads(asked.task)).threads.find((t) => !t.letter && !t.choice && askingById(t, asked.id));
  if (!card || !(await toldOnCard(taskId, asked.task))) return;
  await replyOnThread({ viewer: taskId, node: asked.task, threadId: card.id, text: cardAnswerWordsOn(sent.text, framesOf(item)), ...(sent.images?.length ? { images: sent.images } : {}), askId: asked.id, by: 'human', at, key: sent.id, viewerHeard: true });
}

/** The box of the question of the open hold that `text`, sent with no id, answers by the sentence it is framed in; undefined: none, or the one the report asks, which such words answer there. */
export function questionFramed(task: Pick<Task, 'result_report' | 'status_report'>, text: string): string | undefined {
  const owed = openOwed(task.result_report), r = task.status_report, said = owed?.forms ? cardAnswerReadings(text) : [];
  const asked = r?.state === 'needs' ? heldItems(owed, { ask: r.ask, id: r.ask_id }) : [];
  const item = said.length ? owed!.items.find((i) => owed!.forms![i] && !asked.includes(i) && said.some((x) => framesOf(i).some((f) => askedInWords(x.ask, f)))) : undefined;
  return item && (owed!.ids?.[item] ?? owed!.item_ids?.[item]);
}

/**
 * The question of the report that `sent`, with no id, answers by the sentence an older page and the phone frame it in. None where the same
 * words may be for another: one asked in those very words waits too, or the words were filed on another (which question he meant is known there alone).
 */
async function reportQuestionFramed(task: Pick<Task, 'id' | 'status_report'>, sent: SentWords): Promise<string | undefined> {
  const r = task.status_report, id = r?.ask_id, asks = (ask: string | undefined): boolean => !!ask && quotesAsk(ask, sent.text);
  if (r?.state !== 'needs' || !id || !asks(r.ask) || besideAsks(r).some((q) => !sameDecisionId(q.ask_id, id) && asks(q.ask))) return undefined;
  const [{ readThreads }, { repliesOn }] = await Promise.all([import('../org/threads-store.js'), import('../org/thread-return.js')]);
  const other = (await readThreads(task.id)).threads.some((t) => t.messages.some((m) => wentAs(m, sent.id) && (spokeOf(t, { ...m, via: undefined }, undefined) ?? []).some((x) => !sameDecisionId(x, id)))
    || (!t.closed && !t.movedTo && repliesOn(t).some((q) => q.kind === 'ask' && !q.acted && !q.voidWhy && !holdsDecisionId(q, id) && asks(q.ask))));
  return other ? undefined : id;
}

/**
 * He sent `sent` from the box `named` names, or one it answers by its sentence: when that is an item `taskId` left him, it is over. Called once the words are queued,
 * or, where the session had them without this leader, when it hears of them (`at`: when he sent them). Never throws.
 */
export async function saidInHoldBox(taskId: string | undefined, sent: SentWords, named: PressRef | undefined): Promise<boolean> {
  if (!taskId || (!named && !cardAnswerReadings(sent.text).length)) return false;
  try {
    const { getTask, updateTaskRaw } = await import('../task-manager.js');
    const task = await getTask(taskId), press = named?.ask ?? questionFramed(task, sent.text);
    if (!press) {
      const id = await reportQuestionFramed(task, sent);
      if (id) await inputSpeaksTo(sent.sessionId, sent.id, id, sent.at ?? new Date().toISOString());
      return false;
    }
    // A question asked no more: his words are to it alone, and the one asked since waits on.
    if (!namesOne(task, press)) { if (named) await inputSpeaksTo(sent.sessionId, sent.id, press, sent.at ?? new Date().toISOString()); return false; }
    const at = new Date().toISOString(), [boxed] = itemsOfBox(task, press), letter = await letterOfItem(openOwed(task.result_report), boxed).catch((err: unknown) => { failed('the letter of a thing a close left him was not read', { taskId })(err); return undefined; });
    let there: { item: string; asked: HeldDecision } | undefined;
    const { changed } = letter && !letter.byWords ? { changed: false } : await updateTaskRaw(taskId, (cur) => {
      const over = itemsOfBox(cur, press), asked = over[0] !== undefined ? askedElsewhere(cur, over[0]) : undefined;
      there = asked && { item: over[0]!, asked };
      const next = endHeldItems(cur.result_report, over, { at, by: 'human', note: ANSWERED_IN_BOX, row: sent.id, ...(asked ? { asked } : {}) });
      return next.result_report ? next : null;
    }, { emitEvent: true, source: 'status-report' });
    // Over already, answered on another page: the words are to it all the same, never to a question asked since.
    await inputSpeaksTo(sent.sessionId, sent.id, press, sent.at ?? at);
    if (changed && there) await answerOnCard(taskId, sent, there, at).catch(failed('words in the box of a thing a close left him were not filed on the card that asks it', { taskId, messageId: sent.id }));
    if (changed && letter) await answerLetterInBox(letter.id, { ...sent, text: cardAnswerWordsOn(sent.text, framesOf(boxed!)) }).catch(failed('words in the box of a letter a close left him were not put on the letter', { taskId, letterId: letter.id, messageId: sent.id }));
    return changed;
  } catch (err) {
    failed('words in the box of a thing a close left him ended nothing', { taskId, messageId: sent.id })(err);
    return false;
  }
}

/**
 * The question of the open hold of `taskId` that a card of its own asks is over there (org/held-on-card.ts): by his words, which are his answer
 * on the card elsewhere that asks it too, as words in its box are; or by the close of that card. Never throws.
 */
export async function endedOnCard(taskId: string, { id, said, closed: _how, place: _place, ...end }: HeldCardEnd): Promise<void> {
  try {
    const { updateTaskRaw } = await import('../task-manager.js');
    let there: { item: string; asked: HeldDecision } | undefined;
    const { changed } = await updateTaskRaw(taskId, (cur) => {
      const over = heldItems(openOwed(cur.result_report), { id }), asked = said && over[0] !== undefined ? askedElsewhere(cur, over[0]) : undefined;
      // Said on that very card, his words are there already, and are taken back there.
      const onIt = asked?.id.toLowerCase() === id.toLowerCase();
      there = asked && !onIt ? { item: over[0]!, asked } : undefined;
      const next = endHeldItems(withForms(cur.result_report, over, cur.status_report), over, { ...end, ...(said && !onIt ? { row: said.id } : {}), ...(asked ? { asked } : {}) });
      return next.result_report ? next : null;
    }, { emitEvent: true, source: 'status-report' });
    if (changed && there) await answerOnCard(taskId, { ...said!, sessionId: '' }, there, end.at);
  } catch (err) { failed('a question a card ended was not ended where the close left it', { taskId, ask: id })(err); }
}

/** What went as `rows` was taken back before the task read it, by him or by the companion that delivers it another way: an item those words ended is his again. Never throws. */
export async function holdBoxTakenBack(taskId: string | undefined, rows: readonly string[], { byHim = true }: { byHim?: boolean } = {}): Promise<void> {
  if (taskId) await heldTakenBack(taskId, (e) => !!e.row && rows.includes(e.row), byHim);
}

/** The items of `taskId` whose end `was` says he took back are his again, and his words are off the card elsewhere they were filed on. Not `byHim`: the
 * companion sends them another way, so no task is told he changed his mind. Never throws. */
export async function heldTakenBack(taskId: string, was: (e: HeldItemEnd) => boolean, byHim = true): Promise<void> {
  const { updateTask, updateTaskRaw } = await import('../task-manager.js');
  let filed: Array<{ task: string; row: string }> = [], letters: string[] = [], ends: HeldItemEnd[] = [];
  const { task } = await updateTaskRaw(taskId, (cur) => {
    const its = (cur.result_report?.owed?.ended ?? []).filter(was);
    ends = its;
    filed = its.flatMap((e) => (e.asked && e.row ? [{ task: e.asked.task, row: e.row }] : []));
    letters = its.flatMap((e) => (e.place && 'letter' in e.place && e.row ? [e.row] : []));
    const next = heldAgain(cur.result_report, (e) => its.includes(e));
    return next.result_report ? next : null;
  }, { emitEvent: true, source: 'status-report' }).catch((err: unknown) => { failed('a thing a close left him was not put back', { taskId })(err); return { task: undefined }; });
  // Closed meanwhile on the answer he took back: what it left him is open again, and a closed task shows him nothing.
  if (byHim && task?.phase === 'COMPLETE' && openOwed(task.result_report)) await updateTask(taskId, { phase: 'NEED_ACTION' }, { source: 'api', ifPhase: 'COMPLETE' }).catch(failed('a task closed on an answer he took back was not opened again', { taskId }));
  if (byHim) for (const e of ends) saysGivenBack(e.row, [{ kind: 'held', task: taskId, id: e.item }, ...(e.id ? [{ kind: 'ask' as const, task: taskId, id: e.id }] : [])]);
  if (letters.length) await (await import('./item-taken-back.js')).lettersTakenBack(letters, byHim);
  for (const f of filed) await (await import('../org/thread-reply.js')).takeBackReply(f.task, f.row, byHim).catch(failed('his words were not taken back from the card that asks it', { taskId, messageId: f.row }));
}
