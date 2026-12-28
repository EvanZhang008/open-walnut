/**
 * Resolve a same-decision pointer to its open root, within one task team and incoming-item area, or
 * to the place the standing pass told the task to leave its decision to (sessions/standing-pointer.ts),
 * or to an open letter that asks it (sessions/letter-pointer.ts).
 *
 * Every kind of place in POINTER_KINDS has an end that reaches the task: a note, or its own ask back on
 * him (tests/e2e/ask-points-at-letter.test.ts fails for a kind with neither).
 */
import { threadsOnNow } from './org/keeps-threads.js';
import type { Task } from './types.js';
import { reportIsCurrent, type StatusReport, type UserStatus } from './user-status.js';
import { owedToHim } from './peers/structured-reply.js';
import { askKey, FOLDABLE_SOURCES, holdIsReportAsk, withdrawnAtOf } from './same-ask.js';
import { leadsOver, tasksByIdOf, treeAround } from './same-ask-tree.js';
import { sameTaskArea } from './router/same-area.js';
import { reportDecision, type StatusDecision } from './ask-decision.js';
import { THREAD_ID_RE, threadIdNow, type OrgThread } from './org/threads-model.js';
import { decisionsAsked } from './org/ask-alike.js';
import { askThreadsServed } from './org/ask-threads.js';
import { askedInstead, askedOnThrough, cardAsk, cardAsking, cardNow, cardPointed, cardStillAsks, cardsFor, goneOn, openCardsOf, pointerTo, pointsAtCard, type DecisionPointer, type PointedAsk } from './org/card-pointer.js';
import { decisionOnThread, holderThreadsOf, type HolderThreads, type ThreadDecision } from './org/thread-held-decision.js';
import { LETTER_REFUSALS, letterFor, letterIdOf, letterPointed, lettersOnCard, readPointedLetters, type LettersOf } from './sessions/letter-pointer.js';
import { mayBeTold } from './sessions/card-end.js';
import { standingPassKnownOff } from './sessions/standing-asks.js';
import { passReader } from './sessions/standing-reads.js';
import { namesFollowed, standingHeld, standingPlaceFor } from './sessions/standing-pointer.js';
import { log } from '../logging/index.js';
import { cardSays } from './org/thread-said.js';

type Ref = DecisionPointer;
/** The kinds of place a stored pointer names, by the field that says so (`task`: none of them). */
export const POINTER_KINDS = ['task', 'thread', 'standing', 'letter'] as const;
/** What a fold reads of a holder's threads (org/thread-held-decision.ts), by task id. */
export type HolderThreadsOf = (taskId: string) => HolderThreads | undefined;

/**
 * Whether a status shown from each source is a decision that waits on him. The others (a prompt, a
 * failure, an approval) only cover the ask its report still holds. A new source must say which it is.
 */
export const DECISION_SOURCES: Readonly<Record<NonNullable<UserStatus['source']>, boolean>> = {
  session: true, choice: true, letter: true, thread: true, prompt: false, error: false, approval: false,
};

/** A pointer that names a task and the decision it asked, not one card, letter or place of another team. */
export const isTaskPointer = (ref: Ref | undefined): ref is Ref => !!ref && !ref.thread && !leftOutside(ref);

/** What it left for him at its close stands before the question of its report: it shows so (heldAsk), or will once its turn or its prompt is over. */
const holdStandsFirst = (t: Task): boolean => !!t.user_status?.heldAsk
  || (!!owedToHim(t.result_report) && !holdIsReportAsk(owedToHim(t.result_report), t.status_report) && !reportIsCurrent({ report: t.status_report, phaseChangedAt: t.phase_changed_at }));

/**
 * Every decision `owner` asks him now, wherever: its status first, then its open cards. In a turn, or under a prompt, its report's.
 * Never what it left for him at its close, nor the question of its report that this stands before (holdStandsFirst). Pure.
 */
export function ownerAsksNow(owner: Task, held: HolderThreads | undefined): PointedAsk[] {
  if (finished(owner)) return [];
  const s = owner.user_status;
  const r = holdStandsFirst(owner) ? undefined : owner.status_report;
  const own = (ask: string, decision: StatusDecision | null | undefined, card?: string): PointedAsk => ({ id: owner.id, title: owner.title, ask, ...(card ? { card } : {}), ...(decision ? { decision } : {}) });
  const out: PointedAsk[] = [];
  const covered = !!s && (s.state === 'working' || !!s.transient || (s.state === 'needs' && !!s.source && !DECISION_SOURCES[s.source]));
  if (s?.heldAsk) { /* no decision of a report */ }
  else if (s?.state === 'needs' && s.ask && s.source && DECISION_SOURCES[s.source]) out.push(own(s.ask, s.decision, s.source === 'thread' ? s.threads?.id : undefined));
  else if (s?.snoozed?.ask) out.push(own(s.snoozed.ask, undefined));
  else if (covered && r?.state === 'needs' && r.ask?.trim()) out.push(own(r.ask, reportDecision(r, owner.due_date)));
  for (const d of held?.decisions ?? []) {
    if (d.open && !out.some((a) => a.card === d.thread || (!!d.id && a.decision?.id === d.id))) out.push(threadAsk(owner, d));
  }
  return out;
}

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
  return !!ask && (ref.decisionId ? decision?.id === ref.decisionId : askKey(ask) === ref.askKey);
}

const finished = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done';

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
 * `hint`: the asking task's own words, for a pointer that names no decision yet (same_as): of the
 * owner's needs threads, the one asking that in other words is the decision it names, else the only
 * one that names the asking task.
 *
 * `follow`: a task whose ask has another id or another place by now (reworded, put on a card, in a
 * letter) is still the one to wait on while it asks him anything; whether that is the pointed decision is
 * read later, by meaning (sessions/owner-reask.ts; 2026-12-24, one task said its ask in other words and
 * the two that waited on it asked him too). Not while that read is off: nobody would say when it is another.
 * What it found then has `unread`: the one word on whether an ask was read as the pointed decision, for the
 * fold (same-ask.ts) and for the pass (movedOwner) alike; `noReader` with it when the pass leaves this
 * task alone (sessions/standing-reads.ts), so nothing of the task may be hidden on it.
 */
export function resolveDecisionOwner(task: Task, ownerId: string, all: readonly Task[], binding?: Ref, threadsOf?: HolderThreadsOf, hint?: string, tasksById?: ReadonlyMap<string, Task>, lettersOf?: LettersOf, follow = false, toldPlaces?: ReadonlySet<string>): PointedAsk | undefined {
  if (binding?.apart) return undefined;
  const goesOn = follow && !standingPassKnownOff();
  // `tasksById`: the tasks as the caller reads them now (a pass that wrote onto copies of some of `all`'s rows); `all` is for the tree.
  const byId = tasksById ?? tasksByIdOf(all);
  if (binding && leftOutside(binding)) return outsidePointed(task, byId.get(ownerId), binding, lettersOf, toldPlaces);
  const allowed = reachOf(task, all);
  const seen = new Set([task.id]);
  let id = ownerId;
  let ref = binding;
  /** Whose pointer `ref` is, and the first of them that names an ask its place no longer has. */
  let holder = task.id;
  let unread: string | undefined;
  const found = (a: PointedAsk | undefined): PointedAsk | undefined => (a && unread ? { ...a, unread, ...(passReader(all)(task) ? {} : { noReader: true as const }) } : a);
  let settled: PointedAsk | undefined;
  for (let hops = 0; hops < 12; hops++) {
    const owner = byId.get(id);
    const held = owner ? threadsOf?.(id) : undefined;
    if (!owner || seen.has(id) || !allowed.has(id) || !sameTaskArea(task, owner)) return undefined;
    // A pointer to a card is read from that card alone (org/card-pointer.ts).
    if (ref?.thread) {
      const card = held ? cardPointed(owner, held.threads, ref) : undefined;
      if (card || !goesOn) return found(card);
      // An Org node's cards are many matters: only the one itself, or those filed instead of it.
      const choices = owner.org_role && held ? askedInstead(owner, held.threads, ref) : [];
      if (!choices.length && !leftCard(owner, held, ref)) return undefined;
      unread ??= holder;
      if (choices.length) return found({ ...choices[0]!, choices });
      ref = undefined;
    }
    // The decision a needs thread of its own carries (org/thread-held-decision.ts): the one the ref names, else the asking words'.
    let onThread = decisionFor(owner, held, ref, hint);
    if (ref && !holds(owner, ref, onThread)) {
      if (!goesOn) return undefined;
      // Read as a pointer that names no decision yet: the ask as it is now, wherever it is.
      unread ??= holder;
      ref = undefined;
      onThread = decisionFor(owner, held, ref, hint);
    }
    seen.add(id);
    if (settled) return owner.user_status?.state === 'needs' && !owner.user_status.heldAsk ? undefined : found({ ...settled, id: owner.id, title: owner.title });
    const cards = !ref && held ? openCardsOf(owner, held.threads) : [];
    const { words, naming } = cardsFor(cards, task.id, hint);
    // An Org node shows no ask of its own: its cards are where he answers, whatever its chat points at.
    const direct = owner.org_role ? words ?? (naming.length === 1 ? naming[0] : undefined) : undefined;
    if (direct && !finished(owner)) return found(cardAsk(owner, direct));
    if (finished(owner)) return undefined;
    const s = owner.user_status;
    const left = owner.status_report?.state === 'needs' ? owner.status_report.decision_owner : undefined;
    // One that holds no more: the decision is its own.
    const stored = left?.apart ? undefined : left;
    // It gave way to another team's place, or to a letter: whoever waits on it keeps waiting on it. Once
    // that pointer holds nothing, the decision is its own again, never a hop into that team.
    if (stored && leftOutside(stored)) {
      // Never back to the asker: each would wait on the other, and nobody would show the decision.
      const held = seen.has(stored.taskId) ? undefined : outsidePointed(owner, byId.get(stored.taskId), stored, lettersOf);
      // He only wrote there: its own words to read first, and no answer to whoever waits on it (2026-12-24, a
      // review: the last one of a chain was told "answered there, do not ask again" on words about another question).
      if (held && !held.spoke) return found({ id: owner.id, title: owner.title, ask: owner.status_report!.ask!, ...(held.answered ? { answered: true } : {}) });
    } else {
      if (s?.sameAsk?.answered) {
        settled = { id: s.sameAsk.id, title: s.sameAsk.title, ask: s.sameAsk.ask, answered: true };
        id = s.sameAsk.id; ref = undefined; continue;
      }
      holder = owner.id;
      if (stored) { id = stored.taskId; ref = stored; continue; }
      if (s?.sameAsk) { id = s.sameAsk.id; ref = undefined; continue; }
      // Legacy self reports may name an owner before this build has bound them.
      if (owner.status_report?.state === 'needs' && owner.status_report.same_as && !left) {
        id = owner.status_report.same_as; ref = undefined; continue;
      }
    }
    // Its decision is on its own thread now, where he answers it: still the one to wait on.
    if (onThread) return found(threadAsk(owner, onThread));
    if (s?.state === 'needs' && s.ask && !s.heldAsk && s.source && FOLDABLE_SOURCES.has(s.source)) {
      return found({ id: owner.id, title: owner.title, ask: s.ask, ...(s.decision ? { decision: s.decision } : {}) });
    }
    // A pointer that names no decision, to a task whose decision is on a card: the words', or the one naming the asker.
    // Never a card for being the only one: it may ask about something else.
    const card = words ?? (naming.length === 1 ? naming[0] : undefined);
    if (card) return found(cardAsk(owner, card));
    // The pointed ask is in its report, which shows nowhere while the hold stands first.
    if (!goesOn || (ref && holdStandsFirst(owner))) return undefined;
    const [asks] = ownerAsksNow(owner, held);
    // The pointed ask itself, held by its report beneath what its status shows; without one, whatever it asks now.
    const r = owner.status_report;
    if (asks && ref && r?.state === 'needs' && r.ask?.trim()) return found({ id: owner.id, title: owner.title, ask: r.ask, decision: reportDecision(r, owner.due_date) ?? undefined });
    unread ??= holder;
    return found(asks);
  }
  return undefined;
}

/**
 * The place of a pointer that names a task, once this task was told that he answered there (sessions/owner-reask.ts
 * tellOwnerAnswered; an end that is no answer is marked `apart`). A card and a letter keep his answer themselves; what a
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

/** The decision a needs thread of `owner` carries: the one `ref` names, else the one asking the words `hint`. */
function decisionFor(owner: Task, held: HolderThreads | undefined, ref: Ref | undefined, hint: string | undefined): ThreadDecision | null {
  const want = ref ? { ...(ref.decisionId ? { id: ref.decisionId } : {}), key: ref.askKey } : hint ? { ask: hint } : null;
  return want ? decisionOnThread(owner, held, want) : null;
}

/** The task took its ask off its own card, which is still there: it may ask it elsewhere now. Never an Org node's (askedInstead). */
function leftCard(owner: Task, held: HolderThreads | undefined, ref: Ref): boolean {
  const card = owner.org_role || !held ? undefined : cardNow(held.threads, ref.thread!);
  return !!card && !card.movedTo && !card.mergedInto;
}

/** Where a task asks him now, when the pointer to it names an ask it no longer has. */
export interface MovedOwner {
  owner: Task;
  /** What the pointing task waits on now: the owner's ask, or that of the place the owner left it to; `more`: what he reads under it; `tasks`: those its card lists, for who may be told its words. */
  asks: Array<PointedAsk & { more?: string; tasks?: readonly string[] }>;
  /** The task whose pointer holds no more: the pointing one, or one in between, whose own read may put it right. */
  by: string;
}

/** What `task` waits on unread (resolveDecisionOwner): the ask at the end of its pointers is not the one that was pointed at. Null: they hold, or nothing is asked. */
export async function movedOwner(task: Task, all: readonly Task[]): Promise<MovedOwner | null> {
  const ref = task.status_report?.decision_owner;
  const owner = ref && !leftOutside(ref) ? tasksByIdOf(all).get(ref.taskId) : undefined;
  if (!ref || !owner) return null;
  const chain = ownerChain(owner.id, tasksByIdOf(all));
  const [threads, lettersOf] = await Promise.all([pointedThreads(chain), readPointedLetters(pointedLettersOf(chain))]);
  const now = resolveDecisionOwner(task, owner.id, all, { ...ref, apart: undefined }, (id) => threads.get(id), task.status_report?.ask, undefined, lettersOf, true);
  if (!now?.unread || now.answered) return null;
  const pointsOn = !!owner.status_report?.decision_owner && !owner.status_report.decision_owner.apart;
  const asks = now.choices ?? (now.id === owner.id && !pointsOn ? ownerAsksNow(owner, threads.get(owner.id)) : [now]);
  const beside = (a: PointedAsk): { more?: string; tasks?: readonly string[] } => {
    const card = a.card ? threads.get(a.id)?.threads.find((t) => t.id === a.card) : undefined;
    return card ? { more: cardSays(cardAsking(card, a))?.text, tasks: card.tasks } : { more: !a.card && a.ask === owner.status_report?.ask ? owner.status_report.ask_more : undefined };
  };
  return { owner, asks: asks.map((a) => ({ ...a, ...beside(a) })), by: now.unread };
}

/** The pointer kept once `ask` was read to be the pointed decision: the same task, by its ask of now. A task's own card is not named: its ask may leave it again. */
export function followedPointer(ask: PointedAsk, all: readonly Task[]): DecisionPointer {
  const { thread, ...pointer } = pointerTo(ask);
  // A card's own time: what he wrote there while it was read is his reply to it.
  return thread && (tasksByIdOf(all).get(ask.id)?.org_role || !threadsOnNow()) ? { ...pointer, thread, ...(ask.since ? { at: ask.since } : {}) } : pointer;
}

export function bindDecisionOwner(task: Task, report: StatusReport, all: readonly Task[], threadsOf?: HolderThreadsOf, lettersOf?: LettersOf): StatusReport | null {
  if (!report.same_as || report.state !== 'needs') return report;
  const owner = resolveDecisionOwner(task, report.same_as, all, undefined, threadsOf, report.ask, undefined, lettersOf);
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

/** The card `threadId` names now (cardNow) on a Threads list in the asker's reach, and the task that holds it. `goesOn`: it asks what the card of that id asked (askedOnThrough). */
async function cardInReach(task: Task, threadId: string, all: readonly Task[]): Promise<{ owner: Task; card: OrgThread; goesOn: boolean } | null> {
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
  return null;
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
  // A pointer to a task carried over with the session's own ask, which named no place anew: never moved
  // to another ask here (sessions/owner-reask.ts reads that), nor bound again once it was found apart.
  const kept = report.decision_owner;
  if (kept?.apart || (isTaskPointer(kept) && kept.told_at)) return null;
  const named = report.same_as.toLowerCase();
  const prev = task.status_report?.decision_owner;
  const owners = prev?.thread ? await pointedThreads(all.filter((t) => t.id === prev.taskId)) : new Map<string, HolderThreads>();
  const rows = prev ? owners.get(prev.taskId)?.threads ?? [] : [];
  /** The card its pointer names, named once more by an id of it. */
  const again = !!prev && THREAD_ID_RE.test(named) && pointsAtCard(prev, prev.taskId, named, rows);
  // The card asks another question than the pointed one, and nobody read yet whether it is the same decision:
  // the pointer stays as it is, carried over or named again, and the pass judges (sessions/owner-reask.ts).
  // One found apart is named anew: that is what its note says to do.
  const still = kept?.thread ? kept : again && !prev.apart ? prev : undefined;
  if (still && await movedOwner(task, all)) return { ...report, same_as: still.taskId, decision_owner: still };
  if (isTaskPointer(kept)) {
    const chain = ownerChain(kept.taskId, tasksByIdOf(all));
    const [held, lettersOf] = await Promise.all([pointedThreads(chain), readPointedLetters(pointedLettersOf(chain))]);
    if (resolveDecisionOwner(task, kept.taskId, all, kept, (id) => held.get(id), report.ask, undefined, lettersOf, true)) return { ...report, same_as: kept.taskId };
  }
  const letter = letterIdOf(named);
  if (letter) return bindLetter(task, report, letter, all);
  // The place the standing pass told it to leave its decision to, first: one note tells it how that ends.
  const place = await standingPlaceFor(task, named, report.ask ?? '', all);
  if (place) {
    const held = task.status_report?.decision_owner;
    const pointer = held?.standing === place.with && held.taskId === place.node ? { ...held, quiet: place.quiet }
      // Keyed by its own words: not one word of the other place's question is kept on this task.
      : { taskId: place.node, askKey: askKey(report.ask ?? ''), at: new Date().toISOString(), standing: place.with, ...(place.quiet ? { quiet: true as const } : {}) };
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
    const ask = cardAsk(found.owner, found.card);
    // Of a card that asks two, which one its session means is not said.
    const sure = (THREAD_ID_RE.test(named) || !!prev?.named) && decisionsAsked(found.card).length === 1;
    return { ...report, same_as: found.owner.id, decision_owner: { ...pointerTo(ask), ...(sure ? { named: true as const } : {}) } };
  }
  const chain = ownerChain(report.same_as, tasksByIdOf(all));
  const [held, lettersOf] = await Promise.all([pointedThreads(chain), readPointedLetters(pointedLettersOf(chain))]);
  const bound = bindDecisionOwner(task, report, all, (id) => held.get(id), lettersOf);
  // Found by its words on the Threads of the task it named.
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
  return { ...report, same_as: letter, decision_owner: { taskId: letter, letter, askKey: askKey(report.ask ?? ''), at: new Date().toISOString(), ...at } };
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
    const found = await cardInReach(task, named, all);
    const into = found && mergedAndAsks(named, found);
    return found
      ? { code: 'card_ended', say: `Card ${named} of ${await ownerName(task, found.owner, all)} is closed or no longer asks him: it is no pointer. ${into ? `It was merged into ${into}, which asks him now: read it (thread_get {"id":"${into}","task":"${found.owner.id}"}), and if that is your decision, pass its id as same_as. Else ask` : 'Ask'} what is still open in your own words, without same_as.` }
      : { code: 'card_unknown', say: `No card ${named} on a Threads list in your team. Pass the id of a card or task above or beside you that asks this decision.` };
  }
  const owner = reachOf(task, all).has(sameAs) ? tasksByIdOf(all).get(sameAs) : undefined;
  if (!owner || !sameTaskArea(task, owner)) return { code: 'task_unknown', say: `No task or card ${sameAs.slice(0, 40)} in your team.` };
  const held = (await pointedThreads([owner])).get(owner.id);
  const cards = held ? openCardsOf(owner, held.threads) : [];
  const { naming } = cardsFor(cards, task.id, undefined);
  const ids = (list: readonly OrgThread[]) => `${list.slice(0, 20).map((c) => c.id).join(', ')}${list.length > 20 ? ', ...' : ''}`;
  const whose = await ownerName(task, owner, all);
  if (naming.length > 1) return { code: 'cards_several', say: `Several open cards of ${whose} name you (${ids(naming)}): pass the id of the one that asks your decision as same_as.` };
  if (cards.length && !naming.length) return { code: 'cards_none_match', say: `No open card of ${whose} names you or asks your words. Open there: ${ids(cards)}. If one of them asks your decision, pass its id as same_as; else ask in your own words, without same_as.` };
  return { code: 'task_asks_nothing', say: 'same_as must name the open task in this team that owns the decision, not another pointer, or the id of the card (th-...) or the letter (lt-...) that asks it.' };
}
