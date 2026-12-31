/**
 * Resolve a same-decision pointer to its open root, within one task team and incoming-item area, or
 * to a place of another team: one the task was told of and follows (sessions/standing-pointer.ts), or a card that has the task on
 * it (otherTeamCard); or to an open letter that asks it (sessions/letter-pointer.ts).
 *
 * Every kind of place in POINTER_KINDS has an end that reaches the task: a note, or its own ask back on
 * him (tests/e2e/ask-points-at-letter.test.ts fails for a kind with neither).
 */
import type { Task } from './types.js';
import type { StatusReport, UserStatus } from './user-status.js';
import { answersOf, foldOf, foldOfReport, FOLDABLE_SOURCES, withdrawnAtOf, type SameAskFold, askedInWords, exactWords } from './same-ask.js';
import { leadsOver, tasksByIdOf, treeAround } from './same-ask-tree.js';
import { sameTaskArea } from './router/same-area.js';
import { ASK_OVER, reportDecision } from './ask-decision.js';
import { decisionSinceOf } from './sessions/user-spoke.js';
import { THREAD_ID_RE, threadIdNow, type OrgThread } from './org/threads-model.js';
import { decisionsAsked } from './org/ask-alike.js';
import { askThreadsServed } from './org/ask-threads.js';
import { askedOnThrough, cardAsk, cardNow, cardPointed, cardStillAsks, cardsFor, goneOn, openCardsOf, pointerTo, pointsAtCard, putQuestionOn, type DecisionPointer, type PointedAsk } from './org/card-pointer.js';
import { sameDecisionId } from './org/ask-id-words.js';
import { decisionOnThread, holderThreadsOf, type HolderThreads, type ThreadDecision } from './org/thread-held-decision.js';
import { LETTER_REFUSALS, letterFor, letterIdOf, letterPointed, lettersOnCard, readPointedLetters, type LettersOf } from './sessions/letter-pointer.js';
import { mayBeTold } from './sessions/card-end.js';
import { namesFollowed, standingHeld, standingPlaceFor } from './sessions/standing-pointer.js';
import { asksBeside } from './sessions/hold-items.js';
import { log } from '../logging/index.js';

type Ref = DecisionPointer;
/** The kinds of place a stored pointer names, by the field that says so (`task`: none of them). */
export const POINTER_KINDS = ['task', 'thread', 'standing', 'letter'] as const;
/** What a fold reads of a holder's threads (org/thread-held-decision.ts), by task id. */
export type HolderThreadsOf = (taskId: string) => HolderThreads | undefined;

/** A pointer that names a task and the decision it asked, not one card, letter or place of another team. */
export const isTaskPointer = (ref: Ref | undefined): ref is Ref => !!ref && !ref.thread && !leftOutside(ref);

/**
 * Stored decision identity still belongs to this task, even while its visible status is a pointer or what it left for
 * him at its close (heldAsk: words of no decision), or while an open needs thread of its own carries it (`onThread`,
 * org/thread-held-decision.ts).
 */
function holds(task: Task, ref: Ref, onThread: ThreadDecision | null): boolean {
  // Found by the ref itself (decisionOnThread): its id, or the key of its words.
  if (onThread) return true;
  const s = task.user_status;
  const decision = s?.decision ?? reportDecision(task.status_report, task.due_date);
  const ask = s?.state === 'needs' && !s.heldAsk ? s.ask : task.status_report?.state === 'needs' ? task.status_report.ask : undefined;
  return named(ref, decision?.id, ask, s?.state === 'needs' && !s.heldAsk && s.source !== 'session' ? null : decisionSinceOf(task.status_report));
}

/**
 * `ref` names this ask: by the decision id it holds; one stored with none, by its very words, else by the times: that task has asked
 * this very question without a break since before the pointer was set (`since`). An older Walnut kept only some of the words, which
 * equal no question's now.
 */
const named = (ref: Ref, id: string | undefined, ask: string | undefined, since: string | null): boolean =>
  !!ask && (ref.decisionId ? id === ref.decisionId : askedInWords(ask, ref.askKey) || (!!ref.at && !!since && since <= ref.at));

const finished = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done';

/** The question `ref` names that `owner` asks beside the one its report asks now (sessions/hold-items.ts asksBeside): it waits on him there still. Pure. */
const waitsBeside = (owner: Task, ref: Ref | undefined): StatusReport | undefined =>
  (ref?.decisionId && !owner.org_role ? asksBeside(owner.status_report, owner.result_report).find((q) => sameDecisionId(q.ask_id, ref.decisionId)) : undefined);

/** A decision on a needs thread as the fold reads a shown ask. */
const threadAsk = (owner: Task, d: ThreadDecision): PointedAsk => ({ id: owner.id, title: owner.title, ask: d.ask, card: d.thread, ...(d.id ? { decision: { id: d.id, key: d.id } } : {}) });

/**
 * The tasks a pointer may name: the asker's tree (a finished root too, which can still hold an
 * answered decision) and the leads of its project, whose cards the status question lists.
 */
function reachOf(task: Task, all: readonly Task[]): Set<string> {
  const ids = new Set(treeAround(task.id, all, { allOpen: true }).map((row) => row.task.id));
  for (const lead of leadsOver(task, all, tasksByIdOf(all))) ids.add(lead.id);
  ids.delete(task.id);
  return ids;
}


/** A pointer to a place no task tree reaches: another team's, or a letter. */
const leftOutside = (ref: Ref | undefined): boolean => !!ref?.standing || !!ref?.letter;
const outsidePointed = (task: Task, owner: Task | undefined, ref: Ref, lettersOf: LettersOf | undefined, toldPlaces?: ReadonlySet<string>): PointedAsk | undefined =>
  (ref.letter ? letterPointed(ref, lettersOf) : standingPointed(task, owner, ref, toldPlaces));

/** A standing pointer as a fold reads it: another team's place, so no word of its question, and its title only where it may be told now (`toldPlaces`: the tasks that may, standing-pointer.ts readToldPlaces; with none read, nobody). */
function standingPointed(task: Task, owner: Task | undefined, ref: Ref, toldPlaces: ReadonlySet<string> | undefined): PointedAsk | undefined {
  const held = standingHeld(task, ref.standing!);
  return held ? { id: ref.taskId, title: owner && toldPlaces?.has(task.id) ? owner.title : `the task ${ref.taskId}`, ask: '', elsewhere: true, ...held } : undefined;
}

/**
 * The card of another team `task` leaves its decision to: the one `ref` names, or, with none bound yet, the single open card of
 * `owner` that lists the task (card-pointer.ts cardsFor). A pointer once bound holds while the card asks, whoever it
 * lists by then: it is the user's one place for that question. To a stored pointer it reads as another team's place
 * (standingPointed): no word of the card, and its task's title only where that may be told.
 */
function otherTeamCard(task: Task, owner: Task, held: HolderThreads | undefined, ref: Ref | undefined, toldPlaces: ReadonlySet<string> | undefined): PointedAsk | undefined {
  if (!held || (ref && !ref.thread)) return undefined;
  if (ref) {
    const at = cardPointed(owner, held.threads, ref);
    return at && { ...at, title: toldPlaces?.has(task.id) ? owner.title : `the task ${owner.id}`, ask: '', elsewhere: true };
  }
  const { one } = cardsFor(openCardsOf(owner, held.threads), task.id);
  return one && !finished(owner) ? { ...cardAsk(owner, one), elsewhere: true } : undefined;
}

/**
 * A pointer that names no decision yet (same_as with a task's id) means that task's own question, the one
 * its status shows; with none, its one card that lists the asking task (org/card-pointer.ts cardsFor). Nothing
 * else picks a card, one open or several: it is refused, and the session names the card by its id.
 *
 * A task that asks him under another id, or in other words with no id, is not known to ask the pointed
 * decision: the pointer holds nothing then, and the asking task's own ask is on him.
 */
export function resolveDecisionOwner(task: Task, ownerId: string, all: readonly Task[], binding?: Ref, threadsOf?: HolderThreadsOf, tasksById?: ReadonlyMap<string, Task>, lettersOf?: LettersOf, toldPlaces?: ReadonlySet<string>): PointedAsk | undefined {
  if (binding?.apart) return undefined;
  // `tasksById`: the tasks as the caller reads them now (a pass that wrote onto copies of some of `all`'s rows); `all` is for the tree.
  const byId = tasksById ?? tasksByIdOf(all);
  if (binding && leftOutside(binding)) return outsidePointed(task, byId.get(ownerId), binding, lettersOf, toldPlaces);
  const allowed = reachOf(task, all);
  const seen = new Set([task.id]);
  let id = ownerId;
  let ref = binding;
  let settled: PointedAsk | undefined;
  /** The decision the task before this one was folded under, by the id its fold keeps. */
  let folded: string | undefined;
  for (let hops = 0; hops < 12; hops++) {
    const owner = byId.get(id);
    const held = owner ? threadsOf?.(id) : undefined;
    if (!owner || seen.has(id) || !sameTaskArea(task, owner)) return undefined;
    if (!allowed.has(id)) return hops ? undefined : otherTeamCard(task, owner, held, ref, toldPlaces);
    // A pointer to a card is read from that card alone (org/card-pointer.ts).
    if (ref?.thread) return held ? cardPointed(owner, held.threads, ref) : undefined;
    // The decision a needs thread of its own carries (org/thread-held-decision.ts): the one the ref names, or the fold that led here.
    const onThread = decisionFor(owner, held, ref, folded);
    const own = !ref || holds(owner, ref, onThread), beside = own ? undefined : waitsBeside(owner, ref);
    if (!own && !beside) return undefined;
    if (beside && !finished(owner)) return { id: owner.id, title: owner.title, ask: beside.ask!, decision: reportDecision(beside, owner.due_date)! };
    seen.add(id);
    if (settled) return owner.user_status?.state === 'needs' && !owner.user_status.heldAsk ? undefined : { ...settled, id: owner.id, title: owner.title };
    const cards = !ref && held ? openCardsOf(owner, held.threads) : [];
    const { one } = cardsFor(cards, task.id);
    // An Org node shows no ask of its own: its cards are where he answers, whatever its chat points at.
    if (owner.org_role && one && !finished(owner)) return cardAsk(owner, one);
    if (finished(owner)) return undefined;
    const s = owner.user_status;
    const left = owner.status_report?.state === 'needs' ? owner.status_report.decision_owner : undefined;
    // One that holds no more: the decision is its own.
    const stored = left?.apart ? undefined : left;
    // It gave way to another team's place or card, or to a letter: whoever waits on it keeps waiting on it. Once
    // that pointer holds nothing, the decision is its own again, never a hop into that team.
    const there = stored && byId.get(stored.taskId), farCard = !!stored?.thread && !!there && !allowed.has(there.id) && sameTaskArea(owner, there);
    if (stored && (leftOutside(stored) || farCard)) {
      // Never back to the asker: each would wait on the other, and nobody would show the decision.
      const held: PointedAsk | undefined = seen.has(stored.taskId) ? undefined : farCard ? otherTeamCard(owner, there!, threadsOf?.(there!.id), stored, undefined) : outsidePointed(owner, there, stored, lettersOf);
      // He only wrote there: its own words to read first, and no answer to whoever waits on it (2026-12-24, a
      // review: the last one of a chain was told "answered there, do not ask again" on words about another question).
      if (held && !held.spoke) return { id: owner.id, title: owner.title, ask: owner.status_report!.ask!, ...(held.answered ? { answered: true } : {}) };
    } else {
      if (s?.sameAsk?.answered) {
        settled = { id: s.sameAsk.id, title: s.sameAsk.title, ask: s.sameAsk.ask, answered: true };
        id = s.sameAsk.id; ref = undefined; folded = s.sameAsk.decision; continue;
      }
      if (stored) {
        // The pointer is of its report's ask: a report that asks another decision by now, before its status shows it, leads nowhere.
        if (ref && !named(ref, reportDecision(owner.status_report, owner.due_date)?.id, owner.status_report!.ask, decisionSinceOf(owner.status_report))) return undefined;
        id = stored.taskId; ref = stored; continue;
      }
      if (s?.sameAsk) { id = s.sameAsk.id; ref = undefined; folded = s.sameAsk.decision; continue; }
      // Legacy self reports may name an owner before this build has bound them.
      if (owner.status_report?.state === 'needs' && owner.status_report.same_as && !left) {
        id = owner.status_report.same_as; ref = undefined; folded = undefined; continue;
      }
    }
    // Its decision is on its own thread now, where he answers it: still the one to wait on.
    if (onThread) return threadAsk(owner, onThread);
    if (s?.state === 'needs' && s.ask && !s.heldAsk && s.source && FOLDABLE_SOURCES.has(s.source)) {
      return { id: owner.id, title: owner.title, ask: s.ask, ...(s.decision ? { decision: s.decision } : {}) };
    }
    // A pointer that names no decision, to a task that shows no question of its own: its one card that lists the asking task.
    return one ? cardAsk(owner, one) : undefined;
  }
  return undefined;
}

/**
 * The place of a pointer that names a task, once this task was told that he answered there (sessions/owner-answered.ts
 * tellOwnerAnswered; an end that is no answer has no `told_at`). A card and a letter keep his answer themselves; what a
 * task asked goes with its next report, and the fold that remembered the answer goes with the first turn that runs here.
 * Not once the answer to that question was taken back there after that, by the rule that fold reads it by (same-ask.ts
 * withdrawnAtOf); one to another question of that task is no word on this one. Only what this one asked is told. Pure.
 */
export function toldAnswered(report: StatusReport | null | undefined, byId: ReadonlyMap<string, Task> | undefined): PointedAsk | undefined {
  const ref = report?.decision_owner, told = ref?.told_at;
  if (!isTaskPointer(ref) || !told || ref.apart || !report?.ask) return undefined;
  const owner = byId?.get(ref.taskId);
  if ((withdrawnAtOf(owner?.asks_withdrawn, [report.ask, ref.askKey], ref.decisionId) ?? '') > told) return undefined;
  return { id: ref.taskId, title: owner?.title ?? `the task ${ref.taskId}`, ask: report.ask, ...(ref.decisionId ? { decision: { id: ref.decisionId, key: ref.decisionId } } : {}), answered: true };
}

/** The fold of the question a task's report left elsewhere, also while its status shows what a close left for him (UserStatus.heldFold), which keeps none of its words: `ask`, the report's own, stands in. Pure. */
export const foldKept = (s: UserStatus | undefined, ask: string | undefined): SameAskFold | undefined => {
  const fold = foldOf(s);
  return fold && (fold.ask ?? ask) ? { ...fold, ask: fold.ask ?? ask! } : undefined;
};

/**
 * The question left to the task `ref` names is over there by a line of his in that task's chat alone, which names no question:
 * the asker is told, and what its own close left him of it stands (sessions/hold-items.ts).
 */
export async function overByALine(owner: Task | undefined, ref: DecisionPointer): Promise<boolean> {
  const over = owner?.status_report?.last_ask?.over, last = owner?.status_report?.last_ask, us = owner?.user_status, since = ref.at ?? '';
  if (!owner || us?.answeredFor || us?.sameAsk?.answered || answersOf(owner).some((a) => a.at >= since)) return false;
  if (over && last?.id === ref.decisionId) return over.why === ASK_OVER.chat;
  const { personInputAtOf } = await import('./sessions/person-inputs.js');
  const at = (named: boolean) => personInputAtOf(owner, [ref.decisionId], named);
  return ((await at(false)) ?? '') >= since && !(((await at(true)) ?? '') >= since);
}

/** He answered the question `report` asks at the place it left it to: as the status holds it, or as that place reads now. A place where he only wrote is none. */
export async function answeredWhereLeft(task: Task, report: StatusReport | null | undefined): Promise<boolean> {
  const ref = report?.state === 'needs' ? report.decision_owner : undefined, fold = foldKept(task.user_status, task.status_report?.ask);
  if (!ref || ref.apart || (isTaskPointer(ref) && ref.unanswered)) return false;
  if (isTaskPointer(ref) && !ref.told_at && await overByALine(await (await import('./task-manager.js')).getTask(ref.taskId).catch(() => undefined), ref)) return false;
  if ((ref.told_at && !ref.letter && !ref.unanswered) || (fold?.answered && !fold.spoke && fold.id === ref.taskId && (foldOfReport(fold, report!.at) || askedInWords(fold.key, report!.ask)))) return true;
  const all = await (await import('./task-manager.js')).taskStoreSnapshot(), chain = ownerChain(ref.taskId, tasksByIdOf(all));
  const [held, lettersOf] = await Promise.all([pointedThreads(chain), readPointedLetters([...pointedLettersOf(chain), ...(ref.letter ? [ref] : [])])]);
  const there = resolveDecisionOwner(task, ref.taskId, all, ref, (id) => held.get(id), undefined, lettersOf);
  return !!there?.answered && !there.spoke;
}

/** The decision a needs thread of `owner` carries: the one `ref` names, else the one of the decision id `folded`. */
function decisionFor(owner: Task, held: HolderThreads | undefined, ref: Ref | undefined, folded: string | undefined): ThreadDecision | null {
  const want = ref ? { ...(ref.decisionId ? { id: ref.decisionId } : {}), key: ref.askKey, ...(ref.at ? { at: ref.at } : {}) } : folded ? { id: folded } : null;
  return want ? decisionOnThread(owner, held, want) : null;
}

export function bindDecisionOwner(task: Task, report: StatusReport, all: readonly Task[], threadsOf?: HolderThreadsOf, lettersOf?: LettersOf): StatusReport | null {
  if (!report.same_as || report.state !== 'needs') return report;
  const owner = resolveDecisionOwner(task, report.same_as, all, undefined, threadsOf, undefined, lettersOf);
  if (!owner || owner.answered) return null;
  return { ...report, same_as: owner.id, decision_owner: pointerTo(owner) };
}

/**
 * The tasks a pointer reaches from `id`, itself first: each one's own stored owner, fold or same_as
 * after it, a dozen hops at most (the hops resolveDecisionOwner walks). Pure.
 */
export function ownerChain(id: string, byId: ReadonlyMap<string, Task>): Task[] {
  const out: Task[] = [];
  const seen = new Set<string>();
  for (let cur: string | undefined = id, hops = 0; cur && hops < 12 && !seen.has(cur); hops++) {
    seen.add(cur);
    const t = byId.get(cur);
    if (!t) break;
    out.push(t);
    const r = t.status_report?.state === 'needs' ? t.status_report : undefined;
    cur = r?.decision_owner?.taskId ?? t.user_status?.sameAsk?.id ?? r?.same_as;
  }
  return out;
}

/**
 * The card `threadId` names now (cardNow), and the task that holds it: on a Threads list in the asker's reach, or on any other
 * whose card has the asker on it (`far`): the card lists it, or the asker put up the question there, or left it there before, and may be told that card,
 * without which it could not read his answer. With neither, a card it has nothing to do with could take its question off him. `goesOn`: it asks what the card of that id asked (askedOnThrough).
 */
async function cardInReach(task: Task, threadId: string, all: readonly Task[]): Promise<{ owner: Task; card: OrgThread; goesOn: boolean; far?: true } | null> {
  const { readThreads, threadTaskIds } = await import('./org/threads-store.js');
  const reach = reachOf(task, all);
  const byId = tasksByIdOf(all);
  for (const id of await threadTaskIds()) {
    const owner = reach.has(id) ? byId.get(id) : undefined;
    if (!owner || !sameTaskArea(task, owner)) continue;
    const rows = await readThreads(id).then((f) => f.threads, () => []);
    const card = cardNow(askThreadsServed(owner, rows), threadId);
    if (card && !card.movedTo) return { owner, card, goesOn: askedOnThrough(rows, threadId, card) };
  }
  // By its id alone, wherever it is: the team a request came from may be another one than the team that does the work.
  const node = (await (await import('./org/thread-holder-find.js')).findThreadHolder(threadId, task.id).catch(() => null))?.node;
  const owner = node && !reach.has(node) ? byId.get(node) : undefined;
  if (!owner || !sameTaskArea(task, owner)) return null;
  const rows = await readThreads(owner.id).then((f) => f.threads, () => []);
  const card = cardNow(askThreadsServed(owner, rows), threadId);
  // Asked there again once he replied, it is its card's own agent that asks: the task left that question there before.
  const held = task.status_report?.decision_owner, left = !!card && !!held && !held.apart && pointsAtCard(held, owner.id, card.id, rows) && !goneOn(card, held);
  const on = !!card && !card.movedTo && (cardsFor([card], task.id).naming.length > 0 || ((left || putQuestionOn(card, task.id)) && await mayBeTold(task, owner.id, card.tasks, all)));
  return card && on ? { owner, card, goesOn: askedOnThrough(rows, threadId, card), far: true } : null;
}

/** The threads of the tasks a pointer walks, Org nodes' and finished tasks' too. */
const pointedThreads = (tasks: readonly Task[]) => holderThreadsOf(tasks, undefined, new Set(tasks.map((t) => t.id)));

/**
 * The one way a report's same_as becomes a stored pointer (tests/core/decision-pointer-doors.test.ts).
 * It names a task (its shown ask, or a card of its), a card (`th-...`) or a letter (`lt-...`); the
 * sign-in card's id is another name for its letter, which is what is stored (bindSignInCard); what the
 * named tasks' threads carry is read at any hop. `task.status_report` is the report before this one. Null: no
 * pointer (unboundReason says why).
 */
export async function bindDecisionOwnerNow(task: Task, report: StatusReport, all: readonly Task[]): Promise<StatusReport | null> {
  if (!report.same_as || report.state !== 'needs') return report;
  // A pointer to a task carried over with the session's own ask, which named no place anew: never bound again once it was found apart.
  const kept = report.decision_owner;
  if (kept?.apart || (isTaskPointer(kept) && kept.told_at)) return null;
  const named = report.same_as.toLowerCase();
  const prev = task.status_report?.decision_owner;
  const owners = prev?.thread ? await pointedThreads(all.filter((t) => t.id === prev.taskId)) : new Map<string, HolderThreads>();
  const rows = prev ? owners.get(prev.taskId)?.threads ?? [] : [];
  /** The card its pointer names, named once more by an id of it. */
  const again = !!prev && THREAD_ID_RE.test(named) && pointsAtCard(prev, prev.taskId, named, rows);
  if (isTaskPointer(kept)) {
    const chain = ownerChain(kept.taskId, tasksByIdOf(all));
    const [held, lettersOf] = await Promise.all([pointedThreads(chain), readPointedLetters(pointedLettersOf(chain))]);
    if (resolveDecisionOwner(task, kept.taskId, all, kept, (id) => held.get(id), undefined, lettersOf)) return { ...report, same_as: kept.taskId };
  }
  const letter = letterIdOf(named);
  if (letter) return bindLetter(task, report, letter, all);
  // A place of another team it follows, first: one note tells it how that ends.
  const place = await standingPlaceFor(task, named, report.ask ?? '', all);
  if (place) {
    const held = task.status_report?.decision_owner;
    const pointer = held?.standing === place.with && held.taskId === place.node ? { ...held, quiet: place.quiet }
      // Keyed by its own words: not one word of the other place's question is kept on this task.
      : { taskId: place.node, askKey: exactWords(report.ask), at: new Date().toISOString(), standing: place.with, ...(place.quiet ? { quiet: true as const } : {}) };
    return { ...report, same_as: place.node, decision_owner: pointer };
  }
  // The card pointer it already holds stays when the session's own write is carried over a turn end,
  // when it names that card again while it still reads it (it asks, or is set aside for his question),
  // and while his answer there has not reached it (sessions/card-answered.ts). Told, and that card
  // asks him the same decision now: a fresh one, never the told one carried over, so the pick he makes
  // now is one it waits for.
  const card = THREAD_ID_RE.test(named) ? named : prev?.thread && report.same_as === prev.taskId ? prev.thread : undefined;
  const signIn = card ? await bindSignInCard(task, report, card, all) : null;
  if (signIn) return signIn;
  let anew = THREAD_ID_RE.test(named) ? named : undefined;
  if (prev?.thread && (again || report.same_as === prev.taskId)) {
    const now = resolveDecisionOwner(task, prev.taskId, all, prev, (id) => owners.get(id));
    const carried = pointsAtCard(report.decision_owner, prev.taskId, prev.thread, rows);
    const there = cardNow(rows, prev.thread);
    if (prev.told_at && (carried || again) && there && cardStillAsks(there) && !goneOn(there, prev)) anew = there.id;
    else if (now && (carried || (!prev.told_at && (again || now.answered)))) return { ...report, same_as: prev.taskId, decision_owner: prev };
  }
  if (anew) {
    const found = await cardInReach(task, anew, all);
    // An id its card had before a merge, and that card asks another matter now: read by nobody, so no place.
    if (!found || !found.goesOn || finished(found.owner) || !cardStillAsks(found.card)) return null;
    const ask: PointedAsk = { ...cardAsk(found.owner, found.card), ...(found.far ? { elsewhere: true as const } : {}) };
    // Of a card that asks two, which one its session means is not said.
    const sure = (THREAD_ID_RE.test(named) || !!prev?.named) && decisionsAsked(found.card).length === 1;
    return { ...report, same_as: found.owner.id, decision_owner: { ...pointerTo(ask), ...(sure ? { named: true as const } : {}) } };
  }
  const chain = ownerChain(report.same_as, tasksByIdOf(all));
  const [held, lettersOf] = await Promise.all([pointedThreads(chain), readPointedLetters(pointedLettersOf(chain))]);
  const bound = bindDecisionOwner(task, report, all, (id) => held.get(id), lettersOf);
  // The one card that lists it on the Threads of the task it named (cardsFor).
  const onCard = bound?.decision_owner?.thread;
  return (onCard && await bindSignInCard(task, report, onCard, all)) || bound;
}

/** The pointer to the letter the sign-in card `cardId` shows: of several, the first in the card's order (the oldest) that this task could have named itself. Null: no such card before him now, or no such letter, and the card itself is the place. */
async function bindSignInCard(task: Task, report: StatusReport, cardId: string, all: readonly Task[]): Promise<StatusReport | null> {
  for (const letter of await lettersOnCard(cardId)) {
    const bound = await bindLetter(task, report, letter, all);
    if (bound) return bound;
  }
  return null;
}

/** The stored pointers of `tasks` that name a letter. */
export const pointedLettersOf = (tasks: readonly Task[]): DecisionPointer[] => tasks.flatMap((t) => (t.status_report?.decision_owner?.letter ? [t.status_report.decision_owner] : []));

/** The pointer to that letter it holds already stays while it stands and was told no end (its note is on its way), or when its own write is carried over a turn end. */
async function bindLetter(task: Task, report: StatusReport, letter: string, all: readonly Task[]): Promise<StatusReport | null> {
  const prev = task.status_report?.decision_owner;
  if (prev?.letter === letter && (!prev.told_at || report.decision_owner?.letter === letter) && letterPointed(prev, await readPointedLetters([prev]))) {
    return { ...report, same_as: letter, decision_owner: prev };
  }
  const at = await letterFor(task, letter, report.session_id ?? task.session_id, all);
  if ('why' in at) return null;
  return { ...report, same_as: letter, decision_owner: { taskId: letter, letter, askKey: exactWords(report.ask), at: new Date().toISOString(), ...at } };
}

/**
 * `sameAs` names a card of the task itself that asks him now, by the id it has now: its decision is before him there, as the
 * task said. No pointer (a task waits on no card of its own), and nothing that fails to hold either. Never throws.
 */
export async function ownCardAsks(taskId: string, sameAs: string): Promise<boolean> {
  const named = sameAs.toLowerCase();
  if (!THREAD_ID_RE.test(named)) return false;
  const mine = await (await import('./org/threads-store.js')).readThreads(taskId).catch(() => null);
  const card = mine?.threads.find((t) => t.id === threadIdNow(mine, named));
  return !!card && cardStillAsks(card);
}

/**
 * Why `sameAs` bound to nothing, and what to pass instead: both doors say it to the session (a
 * refusal of task_report_set, a line after a turn end), so it is logged here, ids alone.
 */
export async function unboundReason(task: Task, sameAs: string, all: readonly Task[], sessionId = task.session_id): Promise<string> {
  const letter = letterIdOf(sameAs);
  const at = letter ? await letterFor(task, letter, sessionId, all) : undefined;
  const no: Unbound = !at ? await unboundPlace(task, sameAs, all)
    // It asks him by now: it did when read again, not when it was named.
    : 'why' in at ? { code: at.why, say: `${LETTER_REFUSALS[at.why](letter!)} Ask what is still open in your own words, without same_as.` }
      : { code: 'letter_asks_now', say: `Letter ${letter} did not ask him that when it was read, and does now: pass it as same_as again.` };
  const kind = letter ? 'letter' : THREAD_ID_RE.test(sameAs.toLowerCase()) ? 'card' : tasksByIdOf(all).has(sameAs) ? 'task' : 'unknown';
  log.task.info('same_as named no place to leave the decision to', { taskId: task.id, kind, ...(kind === 'unknown' ? {} : { named: sameAs }), reason: no.code });
  return no.say;
}

/** The card the refused id was merged into, while that one asks him. By its id and the call that reads it alone, so whoever asks is told: whether it is the same decision nobody read, and the task reads it itself. */
const mergedAndAsks = (named: string, { owner, card }: { owner: Task; card: OrgThread }): string | undefined =>
  (card.id !== named && !finished(owner) && cardStillAsks(card) ? card.id : undefined);

/** A task of the asker's team in a refusal: its title only where the asker may be told it (card-end.ts mayBeTold), since a team spans projects. */
const ownerName = async (task: Task, owner: Task, all: readonly Task[]): Promise<string> =>
  (await mayBeTold(task, owner.id, [], all) ? `"${owner.title.slice(0, 80)}"` : `the task ${owner.id}`);

interface Unbound { code: string; say: string }
async function unboundPlace(task: Task, sameAs: string, all: readonly Task[]): Promise<Unbound> {
  const named = sameAs.toLowerCase();
  if (namesFollowed(task, named)) return { code: 'standing_ended', say: 'That place no longer asks him that: it is no pointer. Ask what is still open in your own words, without same_as.' };
  if (THREAD_ID_RE.test(named)) {
    const mine = await (await import('./org/threads-store.js')).readThreads(task.id).catch(() => null), own = mine?.threads.find((t) => t.id === threadIdNow(mine, named)), r = task.status_report;
    if (own?.reportAsk && own.reportAsk.id === r?.ask_id && r.ask) return { code: 'card_own_report', say: `Card ${named} shows the question of this task's own report (${r.ask_id}): for that question pass ask_id "${r.ask_id}", for another leave same_as out.` };
    if (own) return { code: 'card_own_ended', say: `Card ${named} is this task's own and asks him nothing now: it is no pointer. Ask what is still open in your own words, without same_as.` };
    const found = await cardInReach(task, named, all);
    const into = found && mergedAndAsks(named, found);
    return found
      ? { code: 'card_ended', say: `Card ${named} of ${await ownerName(task, found.owner, all)} is closed or no longer asks him: it is no pointer. ${into ? `It was merged into ${into}, which asks him now: read it (thread_get {"id":"${into}","task":"${found.owner.id}"}), and if that is your decision, pass its id as same_as. Else ask` : 'Ask'} what is still open in your own words, without same_as.` }
      : { code: 'card_unknown', say: `No card ${named} on a Threads list in your team, nor one of another team that lists you. Pass the id of a card or task above or beside you that asks this decision.` };
  }
  const at = tasksByIdOf(all).get(sameAs), owner = at && sameTaskArea(task, at) ? at : undefined, near = reachOf(task, all).has(sameAs);
  const held = owner && (await pointedThreads([owner])).get(owner.id);
  const cards = owner && held ? openCardsOf(owner, held.threads) : [];
  const { naming } = cardsFor(cards, task.id);
  if (!owner || (!near && naming.length < 2)) return { code: 'task_unknown', say: `No task or card ${sameAs.slice(0, 40)} in your team.` };
  const ids = (list: readonly OrgThread[]) => `${list.slice(0, 20).map((c) => c.id).join(', ')}${list.length > 20 ? ', ...' : ''}`;
  const whose = await ownerName(task, owner, all);
  if (naming.length > 1) return { code: 'cards_several', say: `Several open cards of ${whose} name you (${ids(naming)}): pass the id of the one that asks your decision as same_as.` };
  if (cards.length && !naming.length) return { code: 'cards_none_match', say: `No open card of ${whose} names you. Open there: ${ids(cards)}. If one of them asks your decision, pass its id as same_as; else ask in your own words, without same_as.` };
  return { code: 'task_asks_nothing', say: 'same_as must name the open task in this team that owns the decision, not another pointer, or the id of the card (th-...) or the letter (lt-...) that asks it.' };
}
