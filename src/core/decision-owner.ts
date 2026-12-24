/**
 * Resolve a same-decision pointer to its open root, within one task team and incoming-item area, or
 * to the place the standing pass told the task to leave its decision to (sessions/standing-pointer.ts).
 */
import type { Task } from './types.js';
import type { StatusReport } from './user-status.js';
import { askKey, FOLDABLE_SOURCES } from './same-ask.js';
import { tasksByIdOf, teamKeysOf, treeAround } from './same-ask-tree.js';
import { sameTaskArea } from './router/same-area.js';
import { reportDecision } from './ask-decision.js';
import { THREAD_ID_RE, type OrgThread } from './org/threads-model.js';
import { askThreadsServed } from './org/ask-threads.js';
import { cardAsk, cardPointed, cardStillAsks, cardsFor, goneOn, openCardsOf, pointerTo, type DecisionPointer, type PointedAsk } from './org/card-pointer.js';
import { decisionOnThread, holderThreadsOf, type HolderThreads, type ThreadDecision } from './org/thread-held-decision.js';
import { namesFollowed, standingHeld, standingPlaceFor } from './sessions/standing-pointer.js';

type Ref = DecisionPointer;
/** What a fold reads of a holder's threads (org/thread-held-decision.ts), by task id. */
export type HolderThreadsOf = (taskId: string) => HolderThreads | undefined;

/**
 * Stored decision identity still belongs to this task, even while its visible status is a pointer,
 * or while an open needs thread of its own carries it (`onThread`, org/thread-held-decision.ts).
 */
function holds(task: Task, ref: Ref, onThread: ThreadDecision | null): boolean {
  // Found by the ref itself (decisionOnThread): its id, or the key of its words.
  if (onThread) return true;
  const s = task.user_status;
  const decision = s?.decision ?? reportDecision(task.status_report, task.due_date);
  const ask = s?.state === 'needs' ? s.ask : task.status_report?.state === 'needs' ? task.status_report.ask : undefined;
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
  const leads = all.filter((t) => t.org_role === 'lead' && !finished(t));
  for (const k of teamKeysOf(task, tasksByIdOf(all), leads)) if (k.startsWith('lead:')) ids.add(k.slice(5));
  ids.delete(task.id);
  return ids;
}

/** A standing pointer as a fold reads it: another team's place, so no word of its question, and its title only where it may be told. */
function standingPointed(task: Task, owner: Task | undefined, ref: Ref): PointedAsk | undefined {
  const held = standingHeld(task, ref.standing!);
  return held ? { id: ref.taskId, title: ref.quiet || !owner ? `the task ${ref.taskId}` : owner.title, ask: '', elsewhere: true, ...held } : undefined;
}

/**
 * `hint`: the asking task's own words, for a pointer that names no decision yet (same_as): of the
 * owner's needs threads, the one asking that in other words is the decision it names, else the only
 * one that names the asking task.
 */
export function resolveDecisionOwner(task: Task, ownerId: string, all: readonly Task[], binding?: Ref, threadsOf?: HolderThreadsOf, hint?: string, tasksById?: ReadonlyMap<string, Task>): PointedAsk | undefined {
  // `tasksById`: the tasks as the caller reads them now (a pass that wrote onto copies of some of `all`'s rows); `all` is for the tree.
  const byId = tasksById ?? tasksByIdOf(all);
  if (binding?.standing) return standingPointed(task, byId.get(ownerId), binding);
  const allowed = reachOf(task, all);
  const seen = new Set([task.id]);
  let id = ownerId;
  let ref = binding;
  let settled: PointedAsk | undefined;
  for (let hops = 0; hops < 12; hops++) {
    const owner = byId.get(id);
    const held = owner ? threadsOf?.(id) : undefined;
    if (!owner || seen.has(id) || !allowed.has(id) || !sameTaskArea(task, owner)) return undefined;
    // A pointer to a card is read from that card alone (org/card-pointer.ts).
    if (ref?.thread) return held ? cardPointed(owner, held.threads, ref) : undefined;
    // The decision a needs thread of its own carries (org/thread-held-decision.ts): the one the ref names, else the asking words'.
    const want = ref ? { ...(ref.decisionId ? { id: ref.decisionId } : {}), key: ref.askKey } : hint ? { ask: hint } : null;
    const onThread = want ? decisionOnThread(owner, held, want) : null;
    if (ref && !holds(owner, ref, onThread)) return undefined;
    seen.add(id);
    if (settled) return owner.user_status?.state === 'needs' ? undefined : { ...settled, id: owner.id, title: owner.title };
    const cards = !ref && held ? openCardsOf(owner, held.threads) : [];
    const { words, naming } = cardsFor(cards, task.id, hint);
    // An Org node shows no ask of its own: its cards are where he answers, whatever its chat points at.
    const direct = owner.org_role ? words ?? (naming.length === 1 ? naming[0] : undefined) : undefined;
    if (direct && !finished(owner)) return cardAsk(owner, direct);
    if (finished(owner)) return undefined;
    const s = owner.user_status;
    const stored = owner.status_report?.state === 'needs' ? owner.status_report.decision_owner : undefined;
    // It gave way to another team's place: whoever waits on it keeps waiting on it. Once that pointer
    // holds nothing, the decision is its own again, never a hop into that team.
    if (stored?.standing) {
      // Never back to the asker: each would wait on the other, and nobody would show the decision.
      const held = seen.has(stored.taskId) ? undefined : standingPointed(owner, byId.get(stored.taskId), stored);
      if (held) return { id: owner.id, title: owner.title, ask: owner.status_report!.ask!, ...(held.answered ? { answered: true } : {}) };
    } else {
      if (s?.sameAsk?.answered) {
        settled = { id: s.sameAsk.id, title: s.sameAsk.title, ask: s.sameAsk.ask, answered: true };
        id = s.sameAsk.id; ref = undefined; continue;
      }
      if (stored) { id = stored.taskId; ref = stored; continue; }
      if (s?.sameAsk) { id = s.sameAsk.id; ref = undefined; continue; }
      // Legacy self reports may name an owner before this build has bound them.
      if (owner.status_report?.state === 'needs' && owner.status_report.same_as) {
        id = owner.status_report.same_as; ref = undefined; continue;
      }
    }
    // Its decision is on its own thread now, where he answers it: still the one to wait on.
    if (onThread) return threadAsk(owner, onThread);
    if (s?.state === 'needs' && s.ask && s.source && FOLDABLE_SOURCES.has(s.source)) {
      return { id: owner.id, title: owner.title, ask: s.ask, ...(s.decision ? { decision: s.decision } : {}) };
    }
    // A pointer that names no decision, to a task whose decision is on a card: the words', or the one naming the asker.
    // Never a card for being the only one: it may ask about something else.
    const card = words ?? (naming.length === 1 ? naming[0] : undefined);
    return card ? cardAsk(owner, card) : undefined;
  }
  return undefined;
}

export function bindDecisionOwner(task: Task, report: StatusReport, all: readonly Task[], threadsOf?: HolderThreadsOf): StatusReport | null {
  if (!report.same_as || report.state !== 'needs') return report;
  const owner = resolveDecisionOwner(task, report.same_as, all, undefined, threadsOf, report.ask);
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

/** The card `threadId` on a Threads list in the asker's reach, and the task that holds it. */
async function cardInReach(task: Task, threadId: string, all: readonly Task[]): Promise<{ owner: Task; card: OrgThread } | null> {
  const { readThreads, threadTaskIds } = await import('./org/threads-store.js');
  const reach = reachOf(task, all);
  const byId = tasksByIdOf(all);
  for (const id of await threadTaskIds()) {
    const owner = reach.has(id) ? byId.get(id) : undefined;
    if (!owner || !sameTaskArea(task, owner)) continue;
    const rows = await readThreads(id).then((f) => f.threads, () => []);
    const card = askThreadsServed(owner, rows).find((t) => t.id === threadId && !t.movedTo);
    if (card) return { owner, card };
  }
  return null;
}

/** The threads of the tasks a pointer walks, Org nodes' and finished tasks' too. */
const pointedThreads = (tasks: readonly Task[]) => holderThreadsOf(tasks, undefined, new Set(tasks.map((t) => t.id)));

/**
 * The one way a report's same_as becomes a stored pointer (tests/core/decision-pointer-doors.test.ts).
 * It names a task (its shown ask, or a card of its) or a card (`th-...`); what the named tasks'
 * threads carry is read at any hop. `task.status_report` is the report before this one. Null: no
 * pointer (unboundReason says why).
 */
export async function bindDecisionOwnerNow(task: Task, report: StatusReport, all: readonly Task[]): Promise<StatusReport | null> {
  if (!report.same_as || report.state !== 'needs') return report;
  let named = report.same_as.toLowerCase();
  // The place the standing pass told it to leave its decision to, first: one note tells it how that ends.
  const place = await standingPlaceFor(task, named, report.ask ?? '', all);
  if (place) {
    const held = task.status_report?.decision_owner;
    const pointer = held?.standing === place.with && held.taskId === place.node ? held
      // Keyed by its own words: not one word of the other place's question is kept on this task.
      : { taskId: place.node, askKey: askKey(report.ask ?? ''), at: new Date().toISOString(), standing: place.with, ...(place.quiet ? { quiet: true as const } : {}) };
    return { ...report, same_as: place.node, decision_owner: pointer };
  }
  // The card pointer it already holds stays when the session's own write is carried over a turn end,
  // when it names that card again while it still reads it (it asks, or is set aside for his question),
  // and while his answer there has not reached it (sessions/card-answered.ts). Told, and that card
  // asks him the same decision now: a fresh one, never the told one carried over, so the pick he makes
  // now is one it waits for.
  const prev = task.status_report?.decision_owner;
  if (prev?.thread && (named === prev.thread || report.same_as === prev.taskId)) {
    const owners = await pointedThreads(all.filter((t) => t.id === prev.taskId));
    const now = resolveDecisionOwner(task, prev.taskId, all, prev, (id) => owners.get(id));
    const carried = report.decision_owner?.thread === prev.thread;
    const card = owners.get(prev.taskId)?.threads.find((t) => t.id === prev.thread);
    if (carried && prev.told_at && card && cardStillAsks(card) && !goneOn(card, prev)) named = prev.thread;
    else if (now && (carried || (!prev.told_at && (named === prev.thread || now.answered)))) return { ...report, same_as: prev.taskId, decision_owner: prev };
  }
  if (THREAD_ID_RE.test(named)) {
    const found = await cardInReach(task, named, all);
    if (!found || finished(found.owner) || !cardStillAsks(found.card)) return null;
    const ask = cardAsk(found.owner, found.card);
    return { ...report, same_as: found.owner.id, decision_owner: pointerTo(ask) };
  }
  const held = await pointedThreads(ownerChain(report.same_as, tasksByIdOf(all)));
  return bindDecisionOwner(task, report, all, (id) => held.get(id));
}

/** Why `sameAs` bound to nothing, and what to pass instead. */
export async function unboundReason(task: Task, sameAs: string, all: readonly Task[]): Promise<string> {
  const named = sameAs.toLowerCase();
  if (namesFollowed(task, named)) return 'That place no longer asks him that: it is no pointer. Ask what is still open in your own words, without same_as.';
  if (THREAD_ID_RE.test(named)) {
    const found = await cardInReach(task, named, all);
    return found
      ? `Card ${named} of "${found.owner.title.slice(0, 80)}" is closed or no longer asks him: it is no pointer. Ask what is still open in your own words, without same_as.`
      : `No card ${named} on a Threads list in your team. Pass the id of a card or task above or beside you that asks this decision.`;
  }
  const owner = reachOf(task, all).has(sameAs) ? tasksByIdOf(all).get(sameAs) : undefined;
  if (!owner || !sameTaskArea(task, owner)) return `No task or card ${sameAs.slice(0, 40)} in your team.`;
  const held = (await pointedThreads([owner])).get(owner.id);
  const cards = held ? openCardsOf(owner, held.threads) : [];
  const { naming } = cardsFor(cards, task.id, undefined);
  const ids = (list: readonly OrgThread[]) => `${list.slice(0, 20).map((c) => c.id).join(', ')}${list.length > 20 ? ', ...' : ''}`;
  if (naming.length > 1) return `Several open cards of "${owner.title.slice(0, 80)}" name you (${ids(naming)}): pass the id of the one that asks your decision as same_as.`;
  if (cards.length && !naming.length) return `No open card of "${owner.title.slice(0, 80)}" names you or asks your words. Open there: ${ids(cards)}. If one of them asks your decision, pass its id as same_as; else ask in your own words, without same_as.`;
  return 'same_as must name the open task in this team that owns the decision, not another pointer, or the id (th-...) of the card that asks it.';
}
