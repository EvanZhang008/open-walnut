/**
 * A task that left its decision to another task (`same_as`, decision-owner.ts), whose ask then changed.
 *
 * 2026-12-24: one task asked him to sign in again, and two others stopped by the same thing waited on
 * it. Hours later its turn ended asking the same in other words, on a card of its own. The two pointers
 * named the ask by its old id, so within a second all three asked him.
 *
 * While the owner asks him anything, the task stays behind it (decision-owner.ts `follow`). Whether the
 * ask of now is still its decision is read here, on the clock of the standing pass and with its reader
 * (standing-asks.ts), never on the path that computes a status:
 *  - the same: the pointer names the ask of now, and nobody is told;
 *  - another decision, or no verdict in UNREAD_MAX passes: the pointer is marked `apart`, so the task's
 *    own ask is his again, and the task is told once, never in the middle of its turn;
 *  - another decision, and he had written in the owner's chat while it asked the pointed one
 *    (SameAskFold.pointed): those words were about that one, so the task is told it was answered there.
 *
 * Until then that ask only keeps the task's own off him (SameAskFold.unread). Two rules (2026-12-24, a
 * review: he answered another question of the owner before it was read, and the task was told "answered
 * there, do not ask again"):
 *  - an ask nobody read answers nothing here. Ended before a verdict, whether he answered it or it was
 *    taken back, it puts the task's own ask before him again and the task is told that (`ended`);
 *  - the task's ask is off him only while a pass reads the pair soon: a task the pass leaves alone is not
 *    kept behind it (standing-reads.ts), one in between that the pass leaves
 *    alone (snoozed, stopped, in a long turn) is passed over by the second pass, and the owner's own turn
 *    is not waited for: its question stands in its report all the while.
 *
 * That he answered the pointed ask itself reaches a task that named it whether or not its session runs,
 * as with a card (card-answered.ts), and before anything else is read for that task.
 */
import { log } from '../../logging/index.js';
import { openAsksNow, privacyAllows, type HisAnswer, type OpenNow } from '../ask-repeat.js';
import { isTaskPointer, movedOwner, followedPointer, type MovedOwner } from '../decision-owner.js';
import { registerMemoryHolder } from '../observability/memory-ledger.js';
import { cardAsk, endedInstead, type DecisionPointer, type PointedAsk } from '../org/card-pointer.js';
import { askKey, type SameAskFold } from '../same-ask.js';
import type { Task } from '../types.js';
import { sendPointerNote, sessionToTell } from './card-answered.js';
import { mayBeTold, mayBeToldIn, quoted, readCard } from './card-end.js';
import { movePointer } from './report-set.js';
import { standingPassKnownOff } from './standing-asks.js';
import { passReader } from './standing-reads.js';

/** Passes that may end with no verdict (no model, a timeout, words it may not read) before the task is told. */
export const UNREAD_MAX = 3;
/** How much of the owner's ask a note quotes. */
const ASK_MAX = 200;

/** What the standing pass says of the asks of `places` and the one of `gives`: the place that asks the same, `other` when each was read as another decision, `later` when its calls were spent before it was read, null when it could not say. */
export type ReadSame = (gives: HisAnswer, places: readonly HisAnswer[]) => Promise<HisAnswer | 'other' | 'later' | null>;

/** Passes that ended with nothing for a task, by task and the pointer it left its decision with: never by what is asked there now, or each new card there began the count again (2026-12-25, a review: a task stayed hidden for nine passes). */
const unread = new Map<string, number>();
const UNREAD_KEPT = 500;
const UNREAD_KEY_CHARS = 300;
registerMemoryHolder({ name: 'owner-reask.unread', budgetBytes: UNREAD_KEPT * (UNREAD_KEY_CHARS * 2 + 16), read: () => ({ entries: unread.size, chars: [...unread.keys()].reduce((n, k) => n + k.length, 0) }) });
/** Tests: forget the passes counted. */
export function __resetOwnerReask(): void { unread.clear(); }
/** A pointer as it is counted: another one, or the same place pointed at anew, begins again. */
const pointerKey = (ref: DecisionPointer | undefined): string => (ref ? [ref.taskId, ref.thread ?? '', ref.decisionId ?? ref.askKey, ref.at ?? ''].join('|') : '');
/** One more pass that ended with nothing for `key`: how many there were. */
function passesOf(key: string): number {
  const passes = (unread.get(key) ?? 0) + 1;
  unread.set(key, passes);
  while (unread.size > UNREAD_KEPT) unread.delete(unread.keys().next().value as string);
  return passes;
}

export const finished = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done';

/** One ask as the pass reads it. Its place is the ask itself, a card's too: the owner may ask another thing on the same card. */
export const placeOf = (task: Pick<Task, 'id' | 'title'>, ask: string, id: string, more: string | undefined, nowMs: number): HisAnswer => ({
  node: task.id, threadId: '', title: task.title, ask, decision: 'open', certain: false, chose: '', open: true, at: new Date(nowMs).toISOString(), tasks: [task.id],
  statusId: id, ...(more?.trim() ? { more } : {}),
});

/**
 * The one rule for an ask that changed at a place `task` left its decision to, a task's or a place of
 * another team (standing-reask.ts): the place among `places` that still asks `mine`, `other`, `unread`
 * after UNREAD_MAX passes with no verdict, or null: nothing changes yet. `left`: the pointer or mark it left
 * the ask with, which the passes are counted for. `may`: the words may be read.
 */
export async function readChanged(o: { task: Task; now: OpenNow; same: ReadSame; mine: HisAnswer; places: readonly HisAnswer[]; left: string; may: boolean }): Promise<HisAnswer | 'other' | 'unread' | null> {
  const found = o.may ? await o.same(o.mine, o.places) : null;
  if (found === 'later') return null;
  if (found && found !== 'other') return found;
  if (!found && passesOf(`${o.task.id}|${o.left}`) < UNREAD_MAX) return null;
  // In a turn it writes its next report soon, which may name the place again: the next pass sees.
  if ((await sessionToTell(o.task, o.now.everything))?.inTurn) return null;
  return found ?? 'unread';
}

type Apart = NonNullable<DecisionPointer['apart']>;
/** What became of the ask a task left its decision to, by why its pointer holds no more: `note` in the note that tells it (`words`: that ask, quoted), `line` in its next status question. */
const APART: Readonly<Record<Apart, { from: string; note: (words: string) => string; line: string }>> = {
  other: { from: 'asks something else', note: (w) => `It asks him another decision now${w}.`, line: 'asks him another decision now' },
  unread: { from: 'asks something else', note: (w) => `It asks him in other words now, and it could not be read whether that is still yours${w}.`, line: 'asks him in other words now, and it could not be read whether that is still yours' },
  ended: { from: 'asked something else', note: (w) => `It asked him something else since${w}. That ended before Walnut read whether it was your decision.`, line: 'asked him something else since, which ended before it was read whether that was yours' },
};

/** Which of `asks` the words may be read of for `task`, one by one (`tasksOf`: whose words an ask holds): one that may not never keeps the others unread. With none, all of them, and `may` false: no verdict is ever found. */
export function readableOf<A>(task: Task, asks: readonly A[], tasksOf: (a: A) => readonly string[], now: Pick<OpenNow, 'byId' | 'projects'>): { asks: readonly A[]; may: boolean } {
  const readable = asks.filter((a) => privacyAllows(task, { tasks: [...new Set(tasksOf(a))] }, now.byId, now.projects));
  return readable.length ? { asks: readable, may: true } : { asks, may: false };
}

/** What a task does first about words of his it was not told, at the place `id`. */
const readThere = (id: string): string => `Read what he wrote there (task_history ${id}): if it settles your decision, act on it and take your ask off him`;

/** The note that the owner asks him the decision no more. `at`: the task that asks (the owner, or the one it waits on itself), and `card`: the one of its cards, for an Org node, which has many; `ask`: its words, only where they may be told; `ended`: a newer card there that ended before a pass read it, and `read`: the call that reads it, for a task that may not be told it. Pure. */
export function apartNote(owner: Pick<Task, 'id' | 'title'>, o: { how: Apart; ask?: string; named: boolean; ended?: { id: string; read?: string }; at?: Pick<Task, 'id' | 'title'>; card?: string }): { from: string; note: string; body: string } {
  const who = (t: Pick<Task, 'id' | 'title'>) => (o.named ? `"${quoted(t.title, 80)}" (${t.id})` : `task ${t.id}`);
  const at = o.at ?? owner;
  const via = at.id === owner.id ? '' : `, which waits on ${who(at)}`;
  const what = APART[o.how].note(o.ask ? `: "${quoted(o.ask, ASK_MAX)}"` : '');
  const newer = !o.ended ? '' : ` A newer card there (${o.ended.id}${o.ended.read ? `: ${o.ended.read} reads it` : ''}) ended before Walnut read whether it was your decision.`;
  return {
    from: `Walnut: the task you left your decision to ${APART[o.how].from}`, note: 'your own ask is before him again',
    body: [
      `You left your decision to ${who(owner)}${via}. ${what}${newer}`,
      o.how === 'ended'
        ? `So that he is still asked yours, your own ask is before him again. ${readThere(at.id)}; else keep yours only if you still need it.`
        : `So that he is still asked yours, your own ask is before him again. ${newer ? `${readThere(owner.id)}. ` : ''}If that task does ask your decision, report needs with same_as ${o.card ?? at.id} once more; else keep yours only if you still need it.`,
    ].join('\n'),
  };
}

/** Why its own ask is on him, for a task whose pointer to another task holds no more and that was not told (card-end.ts pointerEndLine). `named`: it may be told that task's title (mayBeTold); else its id, with the call that reads it. Pure. */
export function ownerEndLine(ref: DecisionPointer, owner: Pick<Task, 'id' | 'title' | 'user_status'> | undefined, named: boolean): string {
  const who = !owner ? `task ${ref.taskId}, which is gone` : named ? `"${quoted(owner.title, 80)}" (${owner.id})` : `task ${owner.id} (task_get ${owner.id} reads it)`;
  // Not followed while the pass is off (decision-owner.ts): it may well ask him the same in other words.
  const asks = ref.apart ? APART[ref.apart].line : owner?.user_status?.state === 'needs' ? 'asks him in other words, or something else, now' : 'asks him nothing now';
  return `You had left this decision to ${who}. That task ${asks}, so your own ask is before him again: keep it only if you still need it.`;
}

/** An ask of the owner as a note names it; `tasks`: those its card lists. */
type AskedThere = Pick<PointedAsk, 'id' | 'ask' | 'card'> & { tasks?: readonly string[] };
/** The tasks whose words an ask holds: its own, and those its card lists. */
const wordsFrom = (a: AskedThere): string[] => [a.id, ...(a.tasks ?? [])];

/** Tell `task`, whose pointer `ref` is apart, once: marked before the send, taken back when it fails. `asks`: what is or was asked there, when known. */
async function tellApart(task: Task, ref: DecisionPointer & { apart: Apart }, now: OpenNow, asks: readonly AskedThere[]): Promise<boolean> {
  const owner = now.byId.get(ref.taskId);
  const to = await sessionToTell(task, now.everything);
  if (!owner || !to || to.inTurn) return false;
  const told = { ...ref, told_at: new Date().toISOString() };
  if (!(await movePointer(task.id, ref, told))) return false;
  // Down a chain the ask is on another holder than the owner: each is asked about by its own.
  const may = mayBeToldIn(task, owner.id, [], now) && asks.every((a) => mayBeToldIn(task, a.id, a.tasks, now));
  // Beside what was read: he may have answered the decision on another card filed since, before a pass came to that.
  const ended = ref.apart === 'ended' ? [] : endedInstead(owner, await rowsOf(owner), ref).filter((t) => !asks.some((a) => a.card === t.id));
  const newer = ended.find((t) => mayBeToldIn(task, owner.id, t.tasks, now));
  const card = newer ?? ended[0];
  const at = asks[0] ? now.byId.get(asks[0].id) : undefined;
  const note = apartNote(owner, { how: ref.apart, named: may, ...(card ? { ended: { id: card.id, ...(newer ? {} : { read: readCard(card.id, owner.id) }) } } : {}), ...(at ? { at } : {}), ...(at?.org_role && asks[0]!.card ? { card: asks[0]!.card } : {}), ...(may && asks[0] ? { ask: asks[0].ask } : {}) });
  if (await sendPointerNote(task, to.sid, note, { holder: owner.id, end: 'apart', how: ref.apart })) return true;
  await movePointer(task.id, told, ref);
  return false;
}

/** The pointer of `task` holds no more (`how`): its ask is his from here on, whether or not a session is there to hear why. True: it was told. */
async function setApart(task: Task, ref: DecisionPointer, how: Apart, now: OpenNow, asks: readonly AskedThere[]): Promise<boolean> {
  const apart = { ...ref, apart: how };
  if (!(await movePointer(task.id, ref, apart))) return false;
  log.task.info('owner asks again: not known to be the same decision, the task asks him itself', { taskId: task.id, owner: ref.taskId, how });
  return tellApart(task, apart, now, asks);
}

/** The question `task` was kept behind (`fold`, unread) ended before a pass read it (user-status-sync.ts, as its own ask came back on him). */
export async function tellEndedUnread(taskId: string, fold: Pick<SameAskFold, 'id' | 'ask'>): Promise<boolean> {
  // Off, nothing ended: its own ask is his because nobody reads the pair any more.
  if (standingPassKnownOff()) return false;
  const now = await openAsksNow();
  const task = now?.byId.get(taskId);
  const ref = task?.status_report?.decision_owner;
  if (!now || !task || !ref || ref.standing || ref.letter || ref.apart || ref.told_at || finished(task)) return false;
  // Left alone by the pass by now: its own ask is his because nobody reads the pair, not because that one ended.
  if (!passReader(now.everything)(task)) return false;
  // Read as the same decision just before it ended: it was the pointed one.
  if (ref.askKey === askKey(fold.ask)) return false;
  return setApart(task, ref, 'ended', now, await endedThere(now.byId.get(fold.id), fold));
}

const rowsOf = async (owner: Pick<Task, 'id'>) => (await import('../org/threads-store.js')).readThreads(owner.id).then((f) => f.threads, () => []);

/** What ended at `owner`, with the tasks its card lists. An Org node asks on its cards alone: with none found, nothing says whose words they are, and none are told. */
async function endedThere(owner: Task | undefined, fold: Pick<SameAskFold, 'id' | 'ask'>): Promise<AskedThere[]> {
  const rows = owner ? await rowsOf(owner) : [];
  const card = rows.find((t) => askKey(cardAsk(owner!, t).ask) === askKey(fold.ask));
  return card ? [{ ...fold, card: card.id, tasks: card.tasks }] : owner?.org_role ? [] : [fold];
}

/** Whether `task` may be told what it was folded behind (`fold`): that ask's words, who answered it and what. A fold is made by one team or one matter, so also between tasks that may not be told. */
export async function foldMayBeTold(task: Task, fold: Pick<SameAskFold, 'id' | 'ask'>, all: readonly Task[]): Promise<boolean> {
  const asks = await endedThere(all.find((t) => t.id === fold.id), fold);
  const may = await Promise.all(asks.map((a) => mayBeTold(task, a.id, a.tasks, all)));
  return may.length > 0 && may.every(Boolean);
}

/** What the pass does with one task whose owner's ask moved. True: it was told. */
async function readMoved(task: Task, ref: DecisionPointer, moved: MovedOwner, now: OpenNow, nowMs: number, same: ReadSame): Promise<boolean> {
  const { owner } = moved;
  // One whose words this task may not be told is not read either.
  const { asks, may: readable } = readableOf(task, moved.asks, wordsFrom, now);
  const may = readable && privacyAllows(owner, { tasks: [task.id] }, now.byId, now.projects);
  const r = task.status_report!;
  const mine = placeOf(task, r.ask!, r.ask_id ?? askKey(r.ask), r.ask_more, nowMs);
  const places = asks.map((a) => placeOf(now.byId.get(a.id) ?? owner, a.ask, `${a.card ?? ''}${a.decision?.id ?? askKey(a.ask)}`, a.more, nowMs));
  const found = await readChanged({ task, now, same, mine, places, left: pointerKey(ref), may });
  if (!found) return false;
  if (found !== 'other' && found !== 'unread') {
    const { told_at: _told, ...next } = followedPointer(asks[places.indexOf(found)]!, now.everything) as DecisionPointer;
    if (await movePointer(task.id, ref, next)) log.task.info('owner asks again: the same decision, the pointer follows it', { taskId: task.id, owner: owner.id, threadId: asks[places.indexOf(found)]!.card ?? null });
    return false;
  }
  // The model took its time, and a status lags a store: as it stands now, never over an answer of his on its way,
  // and an ask that ended meanwhile is told as ended.
  const { deriveUserStatuses } = await import('../user-status-sync.js');
  const s = (await deriveUserStatuses(new Set([task.id]))).get(task.id);
  if (s?.sameAsk?.answered) return false;
  if (found === 'other' && s?.sameAsk?.pointed) {
    // The status reads "answered there" from here on, and that is what tells the task (user-status-sync.ts, runOwnerAnswers).
    if (await movePointer(task.id, ref, { ...ref, answered_at: new Date().toISOString() })) log.task.info('owner asks again: another decision, and he had written there about the one the task left', { taskId: task.id, owner: owner.id });
    return false;
  }
  return setApart(task, ref, s?.state === 'needs' && !s.sameAsk ? 'ended' : found, now, asks);
}

/** The pass's step: every task that left its decision to a task whose ask changed since. The tasks told now. `reads`: the tasks the pass reads. */
export async function readMovedOwners(now: OpenNow, nowMs: number, same: ReadSame, reads: (t: Task) => boolean, max: number): Promise<string[]> {
  const told: string[] = [];
  for (const task of now.everything) {
    if (told.length >= max) break;
    const r = task.status_report;
    const ref = r?.state === 'needs' && r.ask?.trim() ? r.decision_owner : undefined;
    if (!ref || ref.standing || ref.letter || finished(task) || !reads(task)) continue;
    try {
      if (ref.apart) {
        if (!ref.told_at && await tellApart(task, { ...ref, apart: ref.apart }, now, [])) told.push(task.id);
        continue;
      }
      // He answered the decision it left there: that is told first (runOwnerAnswers), whatever is asked there since.
      if (task.user_status?.sameAsk?.answered) continue;
      const moved = await movedOwner(task, now.everything);
      if (!moved) continue;
      // The pointer that holds no more is that of a task in between: its own read puts both right, for one pass.
      if (moved.by !== task.id && passesOf(`${task.id}>${moved.by}|${pointerKey(now.byId.get(moved.by)?.status_report?.decision_owner)}`) < 2) continue;
      if (await readMoved(task, ref, moved, now, nowMs, same)) told.push(task.id);
    } catch (err) {
      log.task.warn('owner asks again: one task was not read', { taskId: task.id, owner: ref.taskId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return told;
}

/** He answered there: `task`, which named that task, is told once, its session stopped or not (ask-answer.ts tellFoldAnswered writes the words). */
export async function tellOwnerAnswered(task: Task, ref: DecisionPointer, all: readonly Task[], body: string): Promise<boolean> {
  if (ref.told_at || finished(task) || task.plugin_only) return false;
  const to = await sessionToTell(task, all);
  if (!to) return false;
  const told = { ...ref, told_at: new Date().toISOString() };
  if (!(await movePointer(task.id, ref, told))) return false;
  if (await sendPointerNote(task, to.sid, { from: 'Walnut', note: 'your ask was answered in a teammate', body }, { holder: ref.taskId, end: 'answered' })) return true;
  await movePointer(task.id, told, ref);
  return false;
}

/** The clock's pass of the same, for a send that failed, a session that was not there or a restart. A pointer with no time (an older Walnut set it) was told then, or not: never again. */
export async function runOwnerAnswers(): Promise<string[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const { tellFoldAnswered } = await import('./ask-answer.js');
  const told: string[] = [];
  for (const t of await taskStoreSnapshot()) {
    const ref = t.status_report?.decision_owner;
    const fold = t.user_status?.sameAsk;
    if (isTaskPointer(ref) && ref.at && !ref.told_at && fold?.answered && await tellFoldAnswered(t, fold)) told.push(t.id);
  }
  return told;
}
