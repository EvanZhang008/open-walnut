/**
 * An answer ends every place that asks the user the same decision. Otherwise a decision answered in a task stays open on the
 * card of the task above, or the other way round, and a task's report can open a second card for what a card above asks
 * already. The places: the cards of the answered task, and of the tasks above and below it in the task tree (never beside
 * it), and the question a report of theirs asks. The same only by a decision id both hold for certain, or by the card a
 * session named itself (alsoNamed), never by equal words (org/answered-twins.ts asksWhatHeSaid): a miss asks twice, a guess
 * ends what was never answered. Who does what:
 *  - the cards of the very task: in the write of the answer (org/undecided-write.ts endDecided);
 *  - the others: here, after that write, each by a write of its own that hands endDecided the answer (`there`);
 *  - a report's own question: off its report, with why (`last_ask.over`), once its card holds it as answered;
 *  - the question of the task's own report whose card the user closed: off that report in the same way, at that close, and asked again
 *    once the card is opened again (closedOnReport; whichever switches are on);
 *  - the task of each is told once what was answered (org rule: card-end.ts mayBeTold), and hears a later pick there
 *    (pick-follow.ts, which keeps what is owed to a task that cannot be told yet, from before the question ends). A task that
 *    left its own decision to a card that ended so is moved to the answered card, whose
 *    note it gets (card-answered.ts);
 *  - a later pick replaces the one before it in each place (answered-twins.ts), and an answer taken back
 *    opens each again.
 * A report that names by its id a decision a card above or below it waits on the user for is left to that card from the start
 * (pointedAtTwin), by the pointer a session names itself with same_as.
 *
 * Only while the experiment asks_once_across_org is on. One change at a time, in the order the answers were written. A miss (a
 * restart in between, a write that failed) leaves the decision asked twice, never less. Threads are read only of tasks that hold some, and
 * pointers are looked for once.
 */
import { log } from '../../logging/index.js';
import { askedOnCard, memoryOf, stampSaidDecision, type AskFields, type AskOver } from '../ask-decision.js';
import { openQuestion } from '../open-ask-kept.js';
import { asksOnceOn } from '../ask-repeat.js';
import { whyThere, type AnswerThere, type TakenThere } from '../org/answered-there.js';
import { askingById, asksWhatHeSaid, type AnswersMoved } from '../org/answered-twins.js';
import type { HeldCardEnd, HeldOnCard } from '../org/held-on-card.js';
import { asksHim, offersMore, threadWords } from '../org/ask-alike.js';
import { choiceShapes } from '../org/ask-card.js';
import { replyAsksDecision, sameDecisionId } from '../org/ask-id-words.js';
import { withoutOwnAsk } from '../org/ask-taken-report.js';
import { askThreadsServed, isCardOfAsk } from '../org/ask-threads.js';
import { asksOwn, reportWords } from '../org/card-decision.js';
import { cardAsk, isKeyOf, pointerTo, pointsAtCard, type DecisionPointer } from '../org/card-pointer.js';
import { threadsOnNow } from '../org/keeps-threads.js';
import { cardsShowAsks, placeGivenBack, placeWhereItStands, withHeldAsk } from '../org/thread-report-ask.js';
import { eachMessageRead } from '../org/reads-nothing.js';
import { validReplies } from '../org/thread-requests.js';
import type { OrgThread } from '../org/threads-model.js';
import { sameAskReasonOf, exactWords } from '../same-ask.js';
import { taskByIdIn, treeAround } from '../same-ask-tree.js';
import { askFieldsOf, besideQuestion } from '../turn-said.js';
import type { Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import { KEPT_MAX as FOLLOWS_MAX, tellCardFollowers } from './card-answered.js';
import { mayBeTold, quoted } from './card-end.js';
import { moveOwed, oweAnswer } from './pick-follow.js';
import { snoozedNow } from '../org/thread-view.js';
import { openOwed, type HeldItemEnd } from '../peers/structured-reply.js';
import { endHeld, heldItems, type HoldChange } from './hold-items.js';

type Given = AnswersMoved['given'][number];

/** The tasks above and below `taskId`, the nearest above first (treeAround). */
const aboveAndBelow = (taskId: string, all: readonly Task[]): Task[] => treeAround(taskId, all).flatMap((r) => (r.relation === 'ancestor' || r.relation === 'descendant' ? [r.task] : []));
const over = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done';
const failed = (what: string, taskId: string) => (err: unknown): void => log.task.warn(`decision twins: ${what}`, { taskId, error: err instanceof Error ? err.message : String(err) });

let line: Promise<unknown> = Promise.resolve();
/** His answers on the cards of `node` changed (threads-store.ts, after the write): carried to every other place that asks the same. Never throws. */
export function answersMovedOn(node: string, moved: AnswersMoved, held?: HeldOnCard | null): Promise<void> {
  // Read as the write is made, not when its turn in the line comes: a turn that ends in between changes what the card shows.
  const all = held?.over ?? [], ends = all.length ? endsShown(node, all) : undefined;
  ends?.catch(() => {});
  const run = async (): Promise<void> => {
    if (held && ends) held = { ...held, over: await ends };
    await heldMoved(moved, held).catch(failed('what a task left him at its close was not read', node));
    if (held) await shutOnCards(node, all, held.over).catch(failed('the question he closed a card on was not kept on it', node));
    if (held) await closedOnReport(node, held).catch(failed('the report was not told that its card was closed', node));
    if (!eachMessageRead() || !(await asksOnceOn())) return;
    if (moved.back.length) await takeBack(node, moved.back);
    if (moved.given.length) await endTwins(node, moved.given);
  };
  const mine = line.then(run).catch(failed('not carried', node));
  line = mine;
  return mine;
}

/**
 * Those of the ends made on a card that keeps a question's place which he made with that question before him. With neither switch on no
 * card shows one (cardsShowAsks); with one, a card of something else shows it only while the task asks it (withHeldAsk): not while a turn
 * runs, and its close then is about that something else. Put aside, it was put aside with the question on it, so it is read as it stood before the
 * snooze: its close ends the question, asleep or not. A card that waits to answer words written to the question shows it no more, and is closed on it all
 * the same. His words there are read by the box they name.
 */
async function endsShown(node: string, ends: readonly HeldCardEnd[]): Promise<HeldCardEnd[]> {
  if (!ends.some((e) => e.place)) return [...ends];
  if (!cardsShowAsks()) return ends.filter((e) => !e.place);
  const task = ends.some((e) => e.closed && e.place?.lent) ? taskByIdIn(await (await import('../task-manager.js')).taskStoreSnapshot(), node) : undefined;
  // The question sleeps with that card (ask-threads.ts askAsideOf), so the status asks it no more by then: its item still names it.
  const seen = (t: OrgThread): boolean => !!withHeldAsk(task, [t])[0]?.heldAsk || (snoozedNow(t) && !!task?.user_status?.actions?.some((i) => i.kind === 'ask' && [i.id, i.decision].some((id) => sameDecisionId(id, t.reportAsk?.id))));
  return ends.filter((e) => !e.closed || !e.place?.lent || e.place.answering || seen(e.place.lent));
}

/**
 * Each card of something else in `all` that he closed with the task's question on it. Before him as he closed it (`shown`), the question is kept
 * there as closed by him, so the same one asked again is known for it (ask-repeat.ts). Else the question goes on, and the closed card gives its
 * place back: kept there, the task reads Needs you with no card that asks. One write judges both, or a pass in between asks it on a second card.
 */
async function shutOnCards(node: string, all: readonly HeldCardEnd[], shown: readonly HeldCardEnd[]): Promise<void> {
  const his = all.filter((e) => e.closed && e.by === 'human' && e.place?.lent?.reportAsk);
  if (!his.length || !cardsShowAsks()) return;
  const [{ writeThreadsFor }, { questionShut }] = await Promise.all([import('../org/threads-store.js'), import('../org/thread-requests-write.js')]);
  const at = new Date().toISOString();
  await writeThreadsFor(node, (cur) => {
    const threads = cur.threads.map((t) => his.filter((e) => e.place!.lent!.id === t.id).reduce((x, e) => (shown.includes(e) ? questionShut(x, e.place!.lent!.reportAsk!, e.at, at) : placeGivenBack(x, e.id, e.at)), t));
    const changed = threads.find((t, i) => t !== cur.threads[i]);
    return { file: changed ? { ...cur, threads } : cur, out: undefined, ...(changed ? { changed: { kind: 'updated' as const, threadId: changed.id } } : {}) };
  });
}

/**
 * What a task left him at its refused close (hold-items.ts), by the decision id alone: an item ends with his answer to it on any card,
 * and with his words on the card that asks it or that card's close (org/held-on-card.ts); it is his again once he takes that back.
 */
async function heldMoved({ given, back }: AnswersMoved, held?: HeldOnCard | null): Promise<void> {
  const [{ taskStoreSnapshot, updateTaskRaw }, { endedOnCard, heldTakenBack }] = await Promise.all([import('../task-manager.js'), import('./hold-box.js')]);
  const gone = new Set([...back.map((g) => g.at), ...(held?.back ?? [])]), takenOff = (e: HeldItemEnd): boolean => e.by === 'human' && gone.has(e.at);
  const change = (cur: Pick<Task, 'result_report'>): HoldChange => given.filter((a) => a.said.certain && a.said.decision)
    .reduce<HoldChange>((h, a) => ({ ...h, ...endHeld(h.result_report ?? cur.result_report, { id: a.said.decision }, { at: a.said.at, by: 'human', note: whyThere(a) }) }), {});
  for (const task of await taskStoreSnapshot()) {
    const owed = task.result_report?.owed;
    if (over(task) || !owed) continue;
    if (owed.ended?.some(takenOff)) await heldTakenBack(task.id, takenOff);
    // Before a choice he picked: the card elsewhere that asks the same is told by this one.
    for (const end of held?.over ?? []) if (heldItems(openOwed(task.result_report), { id: end.id }).length) await endedOnCard(task.id, end);
    if (change(task).result_report) await updateTaskRaw(task.id, (cur) => { const next = change(cur); return next.result_report ? next : null; }, { emitEvent: true, source: 'status-report' });
  }
}

/**
 * He closed the card of the question the report of `node` asks (open-ask-kept.ts: his close is its end): it is off the report at
 * once, not at the task's next one, which may never come, and his row asks him no more. He opens that card again: it is asked
 * as it was, from that moment on (a new line of his on it opens the card alone: held-on-card.ts), unless the report asks something else by now: every reader measures his words against the
 * report's time, and what he wrote before (the very words that closed it) is no answer to it. By the decision id alone; a report set after his close stands.
 */
async function closedOnReport(node: string, { over: ends, back, reopened }: HeldOnCard): Promise<void> {
  const its = (r: StatusReport): HeldCardEnd | undefined => (openQuestion(r) ? ends.find((e) => e.closed && e.by === 'human' && sameDecisionId(e.id, r.ask_id) && (r.own_write_at ?? r.at) <= e.at) : undefined);
  const again = (r: StatusReport): AskFields | undefined => (!r.ask && r.last_ask?.over?.asked && back.includes(r.last_ask.over.at) ? r.last_ask.over.asked : undefined);
  const task = taskByIdIn(await (await import('../task-manager.js')).taskStoreSnapshot(), node), r = task?.status_report;
  if (!r || !(its(r) || again(r))) return;
  let asksAgain = false;
  await (await import('./report-set.js')).changeReportAsk(node, (now) => {
    const end = its(now), asked = again(now);
    if (end) return askEnded(now, (fields) => ({ why: end.note, at: end.at, asked: fields }));
    if (!asked) return null;
    asksAgain = true;
    const { last_ask: _over, own_write_at: _own, ...rest } = now, at = reopened ?? rest.at;
    return { ...besideQuestion(rest, { ...asked, ask_since: at }), at, needs_since: at, turn_ended_at: rest.turn_ended_at ?? rest.at };
  });
  if (asksAgain) await placeWhereItStands(node);
}

async function endTwins(node: string, given: readonly Given[]): Promise<void> {
  const [{ taskStoreSnapshot }, { endAnsweredThere, readThreads, threadTaskIds }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js')]);
  const all = await taskStoreSnapshot(), self = taskByIdIn(all, node);
  if (!self) return;
  const answers = given.map((a) => alsoNamed(self.status_report, a));
  const holders = new Set(await threadTaskIds()), waiting = pointersOf(all);
  for (const task of [self, ...aboveAndBelow(node, all)]) {
    if (over(task)) continue;
    const here = task.id === node;
    try {
      const said = here ? answers : await Promise.all(answers.map(async (a): Promise<Given> => ({ ...a, task: { id: node, title: self.title }, ...(await mayBeTold(task, node, a.lists, all) ? {} : { byIds: true as const }) })));
      // What the task is to be told is kept first, and told by the one line of card-answered.ts: whatever comes between, its pass tells it.
      const owe = (ended: readonly Ended[]): Promise<void> => owed(task, node, said, ended);
      if (!here && said.some((a) => a.was)) await moveOwed(task.id, node, said);
      // The cards of the task he answered in ended with the write of his answer.
      const cards = here || !holders.has(task.id) ? [] : await endAnsweredThere(task.id, said, owe);
      // Answered on the very card of the report's question, that is an answer like any other: its session reads it.
      const rows = here && asksOwn(task.status_report) ? (await readThreads(node)).threads : [], its = (a: Given): boolean => rows.some((t) => t.id === a.thread && isCardOfAsk(t, task.status_report?.ask_id));
      const asked = await endReportAsk(task, said.filter((a) => !its(a)), async (by) => { if (!here && !cards.some((c) => c.by === by)) await owe([{ id: '', ask: task.status_report!.ask!, by }]); });
      if (!here && (cards.length || asked)) for (const thread of new Set([...cards.map((c) => c.by), ...(asked ? [asked] : [])].map((a) => a.thread))) await tellCardFollowers(node, thread);
      const behind = waiting.get(task.id);
      if (behind) await movePointers(task.id, (await readThreads(task.id)).threads, behind);
    } catch (err) { failed('a task was not reached', task.id)(err); }
  }
}

/**
 * `a`, his answer to the question of the report `r` on a card of its own task, as one to the card above or below its session named
 * for it too: that card went out of his sight, the task got a card of its own, and he answered there (2026-12-27).
 */
function alsoNamed(r: StatusReport | null | undefined, a: Given): Given {
  const ref = r?.decision_owner;
  return ref?.named && ref.decisionId && !ref.apart && a.said.certain && a.said.decision === r!.ask_id ? { ...a, said: { ...a.said, same: ref.decisionId } } : a;
}

/** The tasks that left their decision to a card and were told no answer to it yet, by the task of that card. */
function pointersOf(all: readonly Task[]): Map<string, Task[]> {
  const out = new Map<string, Task[]>();
  for (const t of all) {
    const ref = t.status_report?.decision_owner;
    if (ref?.thread && !ref.told_at && !over(t)) out.set(ref.taskId, [...(out.get(ref.taskId) ?? []), t]);
  }
  return out;
}

/** The question the report of `task` asks him of its own, when he answered it in one of `said`: off the report, with why; one that is off by an answer another took the place of says the one that stands. `first`: runs with that answer before any write. */
async function endReportAsk(task: Task, said: readonly AnswerThere[], first: (by: AnswerThere) => Promise<void>): Promise<AnswerThere | null> {
  const was = said.find((a) => !!a.was && overBy(task.status_report, { thread: a.thread, task: a.task?.id, at: a.was }));
  const { changeReportAsk } = await import('./report-set.js');
  if (was) {
    await changeReportAsk(task.id, (r) => (overBy(r, { thread: was.thread, task: was.task?.id, at: was.was! }) ? { ...r, last_ask: { ...r.last_ask!, over: { ...r.last_ask!.over!, why: whyThere(was), there: { ...r.last_ask!.over!.there!, at: was.said.at } } } } : null));
    return null;
  }
  const by = reportAnswered(task.status_report, said);
  if (!by) return null;
  await first(by);
  const changed = await changeReportAsk(task.id, (r) => (reportAnswered(r, [by]) ? askEndedThere(r, by, new Date().toISOString()) : null));
  if (changed) log.task.info('decision twins: the report\'s question was answered on another card', { taskId: task.id, threadId: by.thread });
  return changed ? by : null;
}

/** Whether the question `r` asked last ended by his answer of that time on that card. */
const overBy = (r: StatusReport | null | undefined, g: TakenThere): boolean => { const at = r?.last_ask?.over?.there; return !!at && !r!.ask && g.thread === at.thread && g.task === at.task && g.at === at.at; };

/** Which of `said` answers the question `r` asks, as a card that asks it would be judged. */
function reportAnswered(r: StatusReport | null | undefined, said: readonly AnswerThere[]): AnswerThere | undefined {
  if (!asksOwn(r)) return undefined;
  const card = { id: 'report', title: '', state: 'needs', ask: r.ask, options: choiceShapes(r.ask_options, r.ask_kind).map(({ label }, i) => ({ id: String(i + 1), label })), ...(r.ask_id ? { askId: r.ask_id } : {}), needsAt: r.ask_since ?? r.needs_since ?? r.at, messages: [] } as unknown as OrgThread;
  return said.find((a) => !!asksWhatHeSaid(card, a.said));
}

/** `r` asking nothing of its own, its question remembered whole with how it ended. No state is left of one that only asked: it says nothing of where the work stands till its task does. */
export function askEnded(r: StatusReport, over: (asked: AskFields) => AskOver): StatusReport {
  const said = withoutOwnAsk(r);
  if (said.state === 'needs') delete said.state;
  const next = stampSaidDecision(said, r), memory = next.last_ask ?? memoryOf(r);
  return memory ? { ...next, last_ask: { ...memory, over: over(askFieldsOf(r)) } } : next;
}
const askEndedThere = (r: StatusReport, by: AnswerThere, at: string): StatusReport =>
  askEnded(r, (asked) => ({ why: whyThere(by), at, there: { thread: by.thread, ...(by.task ? { task: by.task.id } : {}), at: by.said.at, asked } }));

/** A card, or a report's question (`id` empty), that ended by his answer `by`. */
interface Ended { id: string; ask: string; by: AnswerThere }

/** Keep that `task` is to be told what he answered on `node`'s cards: one note for each answer, with every question of its own that ended by it. */
async function owed(task: Task, node: string, said: readonly Given[], ended: readonly Ended[]): Promise<void> {
  await oweAnswer(task.id, said.flatMap((a) => {
    const its = ended.filter((e) => e.by === a);
    return its.length ? [{ node, threadId: a.thread, ...(a.said.certain && a.said.decision ? { decision: a.said.decision } : {}), pick: '', owed: { at: a.said.at, key: exactWords(a.said.ask), ask: quoted(its[0]!.ask, 160), cards: its.flatMap((e) => (e.id ? [e.id] : [])) } }] : [];
  }));
}

/** The tasks `waiting` that left their decision to a card of `node` that ended by his answer elsewhere wait on that card from now on: its own note tells them (card-answered.ts). */
async function movePointers(node: string, rows: readonly OrgThread[], waiting: readonly Task[]): Promise<void> {
  const { movePointer } = await import('./report-set.js');
  for (const task of waiting) {
    const ref: DecisionPointer = task.status_report!.decision_owner!;
    const card = rows.find((t) => pointsAtCard(ref, node, t.id, rows)), there = card && endedBy(card, ref);
    // Its own card, or no card at all: nothing to wait on there.
    if (!there || (there.task ?? node) === task.id) continue;
    await movePointer(task.id, ref, { ...ref, taskId: there.task ?? node, thread: there.thread });
  }
}

/** Where he answered what `ref` points at on `card`, when that ended it there: the question of the id it names; one that names none (an older pointer, or a card with none) by the words it was set on. */
function endedBy(card: OrgThread, ref: DecisionPointer): { thread: string; task?: string } | undefined {
  const asks = [card.opener, ...card.messages].flatMap((h) => (h as { replies?: Array<{ ask?: string; askId?: string; askIdAlike?: true; acted?: { there?: { thread: string; task?: string } } }> } | undefined)?.replies ?? []);
  return asks.find((r) => !!r?.acted?.there && (ref.decisionId ? replyAsksDecision(r, ref.decisionId) : isKeyOf(ref.askKey, r.ask ?? '')))?.acted!.there;
}

/** He took those answers back: what each ended on the tasks above and below waits on him again. */
async function takeBack(node: string, gone: readonly TakenThere[]): Promise<void> {
  const [{ taskStoreSnapshot }, { reopenAnsweredThere, threadTaskIds }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js')]);
  const holders = new Set(await threadTaskIds());
  const all = await taskStoreSnapshot(), self = taskByIdIn(all, node);
  for (const task of [...(self ? [self] : []), ...aboveAndBelow(node, all)]) {
    const there = task.id === node ? gone : gone.map((g) => ({ ...g, task: node }));
    try {
      if (task.id !== node) await moveOwed(task.id, node, [], gone);
      const back = task.id !== node && holders.has(task.id) ? await reopenAnsweredThere(task.id, there) : [];
      await reportAsksAgain(task, there);
    } catch (err) { failed('a question he took his answer back on is not before him again', task.id)(err); }
  }
}

/**
 * A report's question that no card holds is asked by the report again, as it is remembered. One a card holds waits on that
 * card again: the report only stops saying he answered it there (2026-12-27: the card asked him again while the report still
 * read "You answered this on ...").
 */
async function reportAsksAgain(task: Task, gone: readonly TakenThere[]): Promise<void> {
  const its = (r: StatusReport | null | undefined): boolean => gone.some((g) => overBy(r, g));
  if (!its(task.status_report)) return;
  const { readThreads } = await import('../org/threads-store.js');
  const { changeReportAsk } = await import('./report-set.js');
  const id = task.status_report!.last_ask!.id;
  if ((await readThreads(task.id)).threads.some((t) => [t.opener, ...t.messages].some((h) => ((h as { replies?: Array<{ askId?: string }> } | undefined)?.replies ?? []).some((r) => r?.askId === id)))) {
    await changeReportAsk(task.id, (r) => { if (!its(r)) return null; const { over: _answered, ...asked } = r.last_ask!; return { ...r, last_ask: { ...asked, since: new Date().toISOString() } }; });
    return;
  }
  await changeReportAsk(task.id, (r) => {
    if (!its(r)) return null;
    const { last_ask, ...rest } = r;
    return besideQuestion(rest, last_ask!.over!.there!.asked ?? { ask: last_ask!.ask, ask_id: last_ask!.id });
  });
}

/**
 * `report`, whose session names by its id (`named`) a decision a card of a task above or below asks him already, left to that
 * card: he is asked once, and the task is told his answer there (same_as, decision-owner.ts). As it was when it names none, when
 * it says it is another decision, when it asks that one itself already, when no such card asks it, when it offers a choice that
 * card does not, when that card only retells this task's own question, or when the task may not be told that card's words.
 * `input`: the write, for its same_ask_reason. Never throws.
 */
export async function pointedAtTwin(task: Task, report: StatusReport, named: string | undefined, all: readonly Task[], input?: { same_ask_reason?: unknown } | null, o: { said?: true } = {}): Promise<StatusReport> {
  try {
    const prev = task.status_report;
    if (!named || !asksOwn(report) || report.ask_distinct || sameAskReasonOf(input) || (asksOwn(prev) && prev.ask_id?.toLowerCase() === named.toLowerCase()) || !threadsOnNow() || !(await asksOnceOn())) return report;
    const { readThreads, threadTaskIds } = await import('../org/threads-store.js');
    const holders = new Set(await threadTaskIds()), words = reportWords(report, named);
    for (const owner of aboveAndBelow(task.id, all)) {
      if (over(owner) || !holders.has(owner.id)) continue;
      // Only the cards he sees: a task whose Threads are off shows those Walnut opened for its questions alone.
      // Nor one that lists this task: such a card reads as a pointer to the task's question (thread-task-ask.ts threadAskedIn), and each would leave it to the other.
      const seen = askThreadsServed(owner, (await readThreads(owner.id)).threads).filter((t) => !t.tasks?.includes(task.id) && t.askOwner?.task !== task.id);
      // `said`: an agent said by a field that the two are one (a merge's decision "same"): other choices do not keep it asking beside.
      const on = seen.flatMap((card) => { const as = askingById(card, named); return as && (o.said || !offersMore(words, threadWords(as))) ? [{ card, as }] : []; })[0];
      if (!on || !(await mayBeTold(task, owner.id, on.card.tasks, all))) continue;
      log.task.info('decision twins: the report asks what a card asks him already, left to it', { taskId: task.id, holder: owner.id, threadId: on.card.id });
      return { ...report, same_as: owner.id, decision_owner: pointerTo(cardAsk(owner, on.as)) };
    }
  } catch (err) { failed('the cards around a report were not read', task.id)(err); }
  return report;
}

/**
 * A merge an agent said joins one decision (thread_update decision "same") took the card of another task's question, its place
 * `placeId`, under `keep` of `node`, which asks him its own: that task's report is left to `keep` by its pointer (pointedAtTwin,
 * said by a field), so he is asked once there and that task is told his answer, as his own words (card-answered.ts). By ids alone.
 * The node's own question is held on the kept card itself, once (thread-merge-way.ts carriedDecision). Never throws.
 */
export async function leftToMerged(node: string, keep: OrgThread, placeId: string): Promise<void> {
  try {
    const asked = keep.askId;
    if (!asked || !asksHim(keep)) return;
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const all = await taskStoreSnapshot();
    const asker = all.find((t) => t.id !== node && asksOwn(t.status_report) && t.status_report!.ask_id === placeId && !t.status_report!.decision_owner);
    if (!asker) return;
    const left = await pointedAtTwin(asker, asker.status_report!, asked, all, null, { said: true });
    if (!left.decision_owner) return;
    const { changeReportAsk } = await import('./report-set.js');
    await changeReportAsk(asker.id, (r) => (r.ask_id === placeId && !r.decision_owner ? { ...r, same_as: left.same_as, decision_owner: left.decision_owner } : null));
  } catch (err) { failed('a merged question was not left to the card that stays', node)(err); }
}

/**
 * A merge brought the card `gone`, with questions that tasks other than `node` had put on it themselves, under the card `keep` of `node`. He answers
 * them there, and his words go to the session of `node` alone: each such task follows its own question on that card (Task.card_follows), so that it is
 * told them once, as its own answer (card-answered.ts), or it would wait for good. A question of its report is linked by leftToMerged. By ids alone.
 * Never throws.
 */
export async function followMerged(node: string, keep: OrgThread, gone: string): Promise<void> {
  try {
    const brought = [keep.opener, ...keep.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)).flatMap((r) => {
      const by = r.by?.startsWith('task:') ? r.by.slice(5).split(' ')[0]! : undefined;
      return r.kind === 'ask' && r.askId && r.ask && !r.acted && r.was?.thread === gone && by && by !== node ? [{ by, asked: { id: r.askId, ask: r.ask } }] : [];
    });
    if (!brought.length) return;
    const { updateTaskRaw } = await import('../task-manager.js'), now = Date.now();
    // A follow is known by its card and its time, so two questions of one task get two times.
    for (const [i, { by, asked }] of brought.entries()) {
      const at = new Date(now - i).toISOString();
      await updateTaskRaw(by, (cur) => (sameDecisionId(cur.status_report?.ask_id, asked.id) ? {} : {
        card_follows: [...(cur.card_follows ?? []).filter((f) => !(f.node === node && f.threadId === keep.id && sameDecisionId(f.decision, asked.id))), { node, threadId: keep.id, at, decision: asked.id, key: exactWords(asked.ask), asked }].slice(-FOLLOWS_MAX),
      }), { push: false, source: 'card-answered' });
    }
  } catch (err) { failed('a merged card\'s own question is not followed for its task', node)(err); }
}

/**
 * That merge taken back (thread-merge-back.ts splitBack, the one way every Undo of a merge goes): the questions `held` are on their
 * own card again, so the task whose report leftToMerged left to `kept` of `node` asks its own question again at once, apart
 * from the kept card's (the Undo says they are two). Its pointer comes off before he answered there (no told_at), with a new
 * `at`, as the status folds a question by it (same-ask.ts stampOf). By ids alone. Never throws.
 */
export async function mergeTakenBack(node: string, kept: string, held: ReadonlySet<string>): Promise<void> {
  try {
    const rows = (await (await import('../org/threads-store.js')).readThreads(node)).threads;
    const leftHere = (r: StatusReport | undefined): boolean => !!r?.ask_id && held.has(r.ask_id) && pointsAtCard(r.decision_owner, node, kept, rows) && !r.decision_owner!.told_at;
    const asker = (await (await import('../task-manager.js')).taskStoreSnapshot()).find((t) => leftHere(t.status_report));
    if (!asker) return;
    const { changeReportAsk } = await import('./report-set.js');
    await changeReportAsk(asker.id, (r) => {
      if (!leftHere(r)) return null;
      const { same_as: _same, decision_owner: _owner, ...own } = r;
      return { ...own, ask_distinct: true, at: new Date().toISOString() };
    });
  } catch (err) { failed('a merge taken back gave no question back to its task', node)(err); }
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
