/**
 * His answer ends every place that asks him the same decision (2026-12-27, three walks with made-up cards: he answered a
 * decision in a task, and the card of the task above went on asking it, and the other way round; a task's report opened a
 * second card for what a card above asked already). The places: the cards of the task he answered in, and of the tasks above
 * and below it in the task tree (never beside it), and the question a report of theirs asks. The same for certain only
 * (org/card-decision.ts decisionOn). Who does what:
 *  - the cards of the very task: in the write of his answer (org/undecided-write.ts endDecided);
 *  - the others: here, after that write, each by a write of its own that hands endDecided his answer (`there`);
 *  - a report's own question: off its report, with why (`last_ask.over`), once its card holds it as answered;
 *  - the task of each is told once what he answered (org rule: card-end.ts mayBeTold), and hears another pick of his there
 *    (pick-follow.ts). A task that left its own decision to a card that ended so is moved to the card he answered on, whose
 *    note it gets (card-answered.ts);
 *  - an answer he takes back puts each back before him.
 * A question a report asks while a card above or below it waits on him for the same is left to that card from the start
 * (pointedAtTwin), by the pointer a session names itself with same_as.
 *
 * Only while the experiment asks_once_across_org is on. One change at a time, in the order his words were written. A miss (a
 * restart in between, a write that failed) leaves him asked twice, never less.
 */
import { log } from '../../logging/index.js';
import { askedOnCard, memoryOf, stampSaidDecision } from '../ask-decision.js';
import { asksOnceOn } from '../ask-repeat.js';
import { whyThere, type AnswerThere, type TakenThere } from '../org/answered-there.js';
import { asksWhatHeSaid, type AnswersMoved } from '../org/answered-twins.js';
import { withoutOwnAsk } from '../org/ask-taken-report.js';
import { isCardOfAsk } from '../org/ask-threads.js';
import { asksOwn, decisionOn, reportWords } from '../org/card-decision.js';
import { cardAsk, pointerTo, pointsAtCard, type DecisionPointer } from '../org/card-pointer.js';
import { hisChoice } from '../org/his-answers.js';
import { eachMessageRead } from '../org/reads-nothing.js';
import { replyTagNow } from '../org/reply-card-switch.js';
import type { OrgThread } from '../org/threads-model.js';
import { askKey, sameAskReasonOf } from '../same-ask.js';
import { taskByIdIn, treeAround } from '../same-ask-tree.js';
import type { Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import { sendPointerNote, sessionToTell } from './card-answered.js';
import { cardFor, mayBeTold, quoted, readCard } from './card-end.js';

type Given = AnswersMoved['given'][number];

/** The tasks above and below `taskId`, the nearest above first (treeAround). */
const aboveAndBelow = (taskId: string, all: readonly Task[]): Task[] => treeAround(taskId, all).flatMap((r) => (r.relation === 'ancestor' || r.relation === 'descendant' ? [r.task] : []));
const over = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done';
const failed = (what: string, taskId: string) => (err: unknown): void => log.task.warn(`decision twins: ${what}`, { taskId, error: err instanceof Error ? err.message : String(err) });

let line: Promise<unknown> = Promise.resolve();
/** His answers on the cards of `node` changed (threads-store.ts, after the write): carried to every other place that asks the same. Never throws. */
export function answersMovedOn(node: string, moved: AnswersMoved): Promise<void> {
  const run = async (): Promise<void> => {
    if (!eachMessageRead() || !replyTagNow() || !(await asksOnceOn())) return;
    if (moved.back.length) await takeBack(node, moved.back);
    if (moved.given.length) await endTwins(node, moved.given);
  };
  const mine = line.then(run).catch(failed('not carried', node));
  line = mine;
  return mine;
}

async function endTwins(node: string, given: readonly Given[]): Promise<void> {
  const [{ taskStoreSnapshot }, { endAnsweredThere, readThreads, threadTaskIds }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js')]);
  const all = await taskStoreSnapshot(), self = taskByIdIn(all, node);
  if (!self) return;
  const holders = new Set(await threadTaskIds());
  for (const task of [self, ...aboveAndBelow(node, all)]) {
    if (over(task)) continue;
    const here = task.id === node;
    try {
      const said = here ? [...given] : await Promise.all(given.map(async (a): Promise<Given> => ({ ...a, task: { id: node, title: self.title }, ...(await mayBeTold(task, node, a.lists, all) ? {} : { byIds: true as const }) })));
      // The cards of the task he answered in ended with the write of his answer.
      const cards = here || !holders.has(task.id) ? [] : await endAnsweredThere(task.id, said);
      // Answered on the very card of the report's question, that is an answer like any other: its session reads it.
      const rows = here ? (await readThreads(node)).threads : [], its = (a: Given): boolean => rows.some((t) => t.id === a.thread && isCardOfAsk(t, task.status_report?.ask_id));
      const asked = await endReportAsk(task, said.filter((a) => !its(a)));
      if (!here && (cards.length || asked)) await tell(task, node, said, cards.length ? cards : [{ id: '', ask: asked!.ask, by: asked!.by }], all);
      await movePointers(task.id, (await readThreads(task.id)).threads, all);
    } catch (err) { failed('a task was not reached', task.id)(err); }
  }
}

/** The question the report of `task` asks him of its own, when he answered it in one of `said`: off the report, with why. */
async function endReportAsk(task: Task, said: readonly AnswerThere[]): Promise<{ ask: string; by: AnswerThere } | null> {
  const by = reportAnswered(task.status_report, said);
  if (!by) return null;
  const { changeReportAsk } = await import('./report-set.js');
  const changed = await changeReportAsk(task.id, (r) => (reportAnswered(r, [by]) ? askEndedThere(r, by, new Date().toISOString()) : null));
  if (changed) log.task.info('decision twins: the report\'s question was answered on another card', { taskId: task.id, threadId: by.thread });
  return changed ? { ask: task.status_report!.ask!, by } : null;
}

/** Which of `said` answers the question `r` asks, as a card that asks it would be judged. */
function reportAnswered(r: StatusReport | null | undefined, said: readonly AnswerThere[]): AnswerThere | undefined {
  if (!asksOwn(r)) return undefined;
  const words = reportWords(r, r.ask_id);
  const card = { id: 'report', title: '', state: 'needs', ask: words.ask, options: (words.options ?? []).map((label, i) => ({ id: String(i + 1), label })), ...(r.ask_id ? { askId: r.ask_id } : {}), needsAt: r.ask_since ?? r.needs_since ?? r.at, messages: [] } as unknown as OrgThread;
  return said.find((a) => !!asksWhatHeSaid(card, a.said));
}

/** `r` asking nothing of its own, its question remembered with how it ended. */
function askEndedThere(r: StatusReport, by: AnswerThere, at: string): StatusReport {
  const next = stampSaidDecision(withoutOwnAsk(r), r), memory = next.last_ask ?? memoryOf(r);
  return memory ? { ...next, last_ask: { ...memory, over: { why: whyThere(by), at, there: { thread: by.thread, ...(by.task ? { task: by.task.id } : {}), at: by.said.at } } } } : next;
}

/** A card, or a report's question (`id` empty), that ended by his answer `by`. */
interface Ended { id: string; ask: string; by: AnswerThere }

/** The one note to `task`: what he answered there, and which question of its own that ends. By ids alone where it may not be told. */
async function tell(task: Task, node: string, said: readonly Given[], ended: readonly Ended[], all: readonly Task[]): Promise<void> {
  const to = await sessionToTell(task, all);
  if (!to) { log.task.info('decision twins: no session to tell', { taskId: task.id, holder: node }); return; }
  for (const a of said) {
    const its = ended.filter((e) => e.by.thread === a.thread && e.by.said.at === a.said.at);
    if (!its.length) continue;
    const own = its.flatMap((e) => (e.id ? [e.id] : [])), asks = own.length ? `your card${own.length > 1 ? 's' : ''} ${own.join(', ')} asked him too` : 'you asked him too';
    const body = [
      `He answered on ${cardFor({ id: a.thread, title: a.title }, node, all, !a.byIds)} what ${asks}: "${quoted(its[0]!.ask, 160)}".`,
      a.byIds ? `Read his answer (${readCard(a.thread, node)}), act on it, and do not ask him again.` : `He chose: "${quoted(hisChoice(a.said), 400)}". Act on it and do not ask him again.`,
    ].join('\n');
    const sent = await sendPointerNote(task, to.sid, { from: 'Walnut: your decision was answered', note: 'he answered it on another card', body }, { holder: node, threadId: a.thread, ended: own.length || 1 });
    // Another pick of his there, or this one taken back, is told by the one rule for a pick a task was told of.
    if (sent) await (await import('./pick-follow.js')).followPick(task.id, { node, threadId: a.thread, at: a.said.at, ...(a.said.decision ? { decision: a.said.decision } : {}), ask: askKey(a.said.ask) });
  }
}

/** The tasks that left their decision to a card of `node` that ended by his answer elsewhere wait on that card from now on: its own note tells them (card-answered.ts). */
async function movePointers(node: string, rows: readonly OrgThread[], all: readonly Task[]): Promise<void> {
  const waiting = all.filter((t) => { const ref = t.status_report?.decision_owner; return ref?.taskId === node && !!ref.thread && !ref.told_at && !over(t); });
  if (!waiting.length) return;
  const { movePointer } = await import('./report-set.js');
  for (const task of waiting) {
    const ref: DecisionPointer = task.status_report!.decision_owner!;
    const card = rows.find((t) => pointsAtCard(ref, node, t.id, rows)), there = card && endedBy(card, ref);
    // Its own card, or no card at all: nothing to wait on there.
    if (!there || (there.task ?? node) === task.id) continue;
    await movePointer(task.id, ref, { ...ref, taskId: there.task ?? node, thread: there.thread });
  }
}

/** Where he answered what `ref` points at on `card`, when that ended it there. */
function endedBy(card: OrgThread, ref: DecisionPointer): { thread: string; task?: string } | undefined {
  const asks = [card.opener, ...card.messages].flatMap((h) => (h as { replies?: Array<{ ask?: string; acted?: { there?: { thread: string; task?: string } } }> } | undefined)?.replies ?? []);
  return asks.find((r) => !!r?.acted?.there && askKey(r.ask ?? '') === ref.askKey)?.acted!.there;
}

/** He took those answers back: what each ended on the tasks above and below waits on him again. */
async function takeBack(node: string, gone: readonly TakenThere[]): Promise<void> {
  const [{ taskStoreSnapshot }, { reopenAnsweredThere, threadTaskIds }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js')]);
  const all = await taskStoreSnapshot(), holders = new Set(await threadTaskIds());
  const self = taskByIdIn(all, node);
  for (const task of [...(self ? [self] : []), ...aboveAndBelow(node, all)]) {
    const there = task.id === node ? gone : gone.map((g) => ({ ...g, task: node }));
    try {
      const back = task.id !== node && holders.has(task.id) ? await reopenAnsweredThere(task.id, there) : [];
      if (!back.length) await reportAsksAgain(task, there);
    } catch (err) { failed('a question he took his answer back on is not before him again', task.id)(err); }
  }
}

/** A report's question that no card holds is asked by the report again, as it is remembered. */
async function reportAsksAgain(task: Task, gone: readonly TakenThere[]): Promise<void> {
  const its = (r: StatusReport | null | undefined): boolean => { const at = r?.last_ask?.over?.there; return !!at && !r!.ask && gone.some((g) => g.thread === at.thread && g.task === at.task && g.at === at.at); };
  if (!its(task.status_report)) return;
  const { readThreads } = await import('../org/threads-store.js');
  const id = task.status_report!.last_ask!.id;
  if ((await readThreads(task.id)).threads.some((t) => [t.opener, ...t.messages].some((h) => ((h as { replies?: Array<{ askId?: string }> } | undefined)?.replies ?? []).some((r) => r?.askId === id)))) return;
  const { changeReportAsk } = await import('./report-set.js');
  await changeReportAsk(task.id, (r) => {
    if (!its(r)) return null;
    const { last_ask, ...rest } = r, was = last_ask!;
    return { ...rest, state: 'needs', ask: was.ask, ask_id: was.id, ...(was.kind ? { ask_kind: was.kind } : {}), ...(was.options?.length ? { ask_options: was.options.map((label, i) => ({ id: String(i + 1), label })) } : {}) };
  });
}

/**
 * `report`, whose question a card of a task above or below asks him already for certain, left to that card: he is asked
 * once, and the task is told his answer there (same_as, decision-owner.ts). As it was when it says it is another decision,
 * when it asked first (it stands already), when nothing asks it, or when the task may not be told that card's words. `input`: the write, for its
 * same_ask_reason. Never throws.
 */
export async function pointedAtTwin(task: Task, report: StatusReport, all: readonly Task[], input?: { same_ask_reason?: unknown } | null): Promise<StatusReport> {
  try {
    const prev = task.status_report;
    if (!asksOwn(report) || report.ask_distinct || sameAskReasonOf(input) || (asksOwn(prev) && askKey(prev.ask) === askKey(report.ask)) || !replyTagNow() || !(await asksOnceOn())) return report;
    const { readThreads, threadTaskIds } = await import('../org/threads-store.js');
    const holders = new Set(await threadTaskIds()), words = reportWords(report, report.ask_said ? report.ask_id : undefined);
    for (const owner of aboveAndBelow(task.id, all)) {
      if (over(owner) || !holders.has(owner.id)) continue;
      const on = decisionOn((await readThreads(owner.id)).threads, words);
      // Only a card that asks him that very question now, never one his words ended (decisionOn answers those by likeness).
      if (!on || (on.as === on.card && on.card.state !== 'needs') || !(await mayBeTold(task, owner.id, on.card.tasks, all))) continue;
      log.task.info('decision twins: the report asks what a card asks him already, left to it', { taskId: task.id, holder: owner.id, threadId: on.card.id });
      return { ...report, same_as: owner.id, decision_owner: pointerTo(cardAsk(owner, on.as)) };
    }
  } catch (err) { failed('the cards around a report were not read', task.id)(err); }
  return report;
}

/** Where the question of `taskId`'s report is asked now, as its own card says it: the place its pointer names, by ids alone where the task may not be told it. Never throws. */
export async function askedThereNow(taskId: string, ref: DecisionPointer): Promise<string> {
  if (ref.letter) return `It is asked in the letter ${ref.letter} now.`;
  const byIds = `It is asked ${ref.thread ? `on the card ${ref.thread} of` : 'by'} the task ${ref.taskId} now.`;
  try {
    const all = await (await import('../task-manager.js')).taskStoreSnapshot(), task = taskByIdIn(all, taskId), owner = taskByIdIn(all, ref.taskId);
    const rows = ref.thread ? (await (await import('../org/threads-store.js')).readThreads(ref.taskId)).threads : [];
    const card = rows.find((t) => pointsAtCard(ref, ref.taskId, t.id, rows));
    if (ref.standing || !task || !owner || (ref.thread && !card) || !(await mayBeTold(task, owner.id, card?.tasks, all))) return byIds;
    return card ? askedOnCard(card.title, owner.title) : `It is asked by "${quoted(owner.title, 80)}" now.`;
  } catch (err) { failed('where a question is asked now was not read', taskId)(err); return byIds; }
}
