/**
 * Giving way to a place of another team: a task may point its decision at one it was told of and named
 * (standing-asks.ts marks); a card of another team it is on it names as any card (decision-owner.ts otherTeamCard). decision-owner.ts binds and
 * resolves that pointer with every other; what is read of the mark is here. The mark alone ends it:
 * runStandingEnded wakes the task once, and nothing else of the pointer tells it anything. Not one
 * word of that place's question is copied onto the task, and its title only where it may be told as
 * the line that names it is written (readToldPlaces), never as it was when the pointer was bound.
 */
import { asksHim } from '../org/ask-alike.js';
import { cardNow } from '../org/card-pointer.js';
import type { OrgThread } from '../org/threads-model.js';
import { askedInWords } from '../same-ask.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';
import { mayBeTold } from './card-end.js';
import { endedHow } from './standing-asks.js';
import { followedPlace } from './standing-follow.js';
import type { StandingAsk } from './task-record-types.js';

/** A mark the task still follows, whose place `named` (lower case) says: its task or node id, or its card's. */
const follows = (m: StandingAsk, named: string): boolean =>
  !!m.ask && !m.ended && !!m.node && (m.node.toLowerCase() === named || m.threadId?.toLowerCase() === named);

/** The mark a standing pointer is held by, by its `with`: the newest. */
const markOf = (task: Pick<Task, 'standing_asks'>, withPlace: string): StandingAsk | undefined => (task.standing_asks ?? []).filter((m) => m.ask && m.with === withPlace).at(-1);

/** Whether `named` is a place `task` was told to leave its decision to, and it still follows. */
export const namesFollowed = (task: Pick<Task, 'standing_asks'>, named: string): boolean =>
  (task.standing_asks ?? []).some((m) => follows(m, named.toLowerCase()));

/** Whether the place of `m` asks him that decision now (a snoozed one does), by its own record. */
function asksThere(m: StandingAsk, keeper: Task, threads: readonly OrgThread[] | undefined): boolean {
  if (endedHow(m, { task: keeper, ...(threads ? { threads } : {}) })) return false;
  if (!m.threadId) return keeper.status_report?.state === 'needs' && (!keeper.status_report.decision_owner || !!keeper.status_report.decision_owner.apart);
  const card = threads?.find((t) => t.id === m.threadId);
  return !!card && asksHim(card);
}

export interface StandingPlace {
  /** The place's task or org node. */
  node: string;
  /** The mark's `with`: how the pointer finds its mark again. */
  with: string;
  /** The place's title may not be told to this task now. Kept on the pointer for an older Walnut, which reads it there; this one asks again (readToldPlaces). */
  quiet?: true;
}

const threadsAt = async (node: string): Promise<readonly OrgThread[] | undefined> => (await import('../org/threads-store.js')).readThreads(node).then((f) => f.threads, () => undefined);

/** Whether `task` may be told the title of `node`, where the place of its mark `m` is now (`there`), its Threads being `threads`: a card that could not be read lists nobody knows whom. */
const mayName = (task: Task, node: string, m: StandingAsk, there: StandingAsk, threads: readonly OrgThread[] | undefined, all: readonly Task[]): Promise<boolean> =>
  mayBeTold(task, node, there.threadId && !threads ? null : [m.node!, ...(threads?.find((t) => t.id === there.threadId)?.tasks ?? [])], all);

/**
 * The tasks of `tasks` that point at a place of another team, one they were told of or a card (`cardsOf`: a node's Threads as
 * the caller read them), and may be told its title now (decision-owner.ts standingPointed, otherTeamCard).
 */
export async function readToldPlaces(tasks: Iterable<Task>, all: readonly Task[], cardsOf?: (node: string) => readonly OrgThread[] | undefined): Promise<ReadonlySet<string>> {
  const told = new Set<string>();
  for (const task of tasks) {
    const ref = task.status_report?.decision_owner;
    if (ref?.thread && !ref.letter && !ref.standing) {
      const card = cardNow(cardsOf?.(ref.taskId) ?? [], ref.thread);
      if (card && await mayBeTold(task, ref.taskId, card.tasks, all)) told.add(task.id);
      continue;
    }
    const m = ref?.standing ? markOf(task, ref.standing) : undefined;
    if (!ref || !m?.node) continue;
    const { mark: there, threads } = await followedPlace(m, threadsAt);
    if (await mayName(task, ref.taskId, m, there, threads, all)) told.add(task.id);
  }
  return told;
}

/**
 * The place `task` may point at by naming `named` with the words `ask`, or null. The one it points at
 * already stays while its mark is open (the end note is on its way), and after he answered there for
 * the very words it pointed with. A new pointer needs the place to ask him now.
 */
export async function standingPlaceFor(task: Task, named: string, ask: string, all: readonly Task[]): Promise<StandingPlace | null> {
  const marks = (task.standing_asks ?? []).filter((m) => m.ask && m.node);
  if (!marks.length) return null;
  const prev = task.status_report?.decision_owner;
  const held = prev?.standing ? marks.filter((m) => m.with === prev.standing).at(-1) : undefined;
  if (held && prev && (held.node!.toLowerCase() === named || held.threadId?.toLowerCase() === named || prev.taskId.toLowerCase() === named)
    && (!held.ended || (!!held.how && askedInWords(ask, task.status_report?.ask)))) {
    const { mark: there, threads } = await followedPlace(held, threadsAt);
    return { node: prev.taskId, with: held.with, ...(await mayName(task, prev.taskId, held, there, threads, all) ? {} : { quiet: true }) };
  }
  const byId = tasksByIdOf(all);
  // The newest first: of two places of one node, the one it was told of last.
  for (const m of marks.filter((x) => follows(x, named)).reverse()) {
    // A card moved or merged since is read where it is now; one that came to this task itself is no place to wait on.
    const { mark: there, threads } = await followedPlace(m, threadsAt);
    const keeper = byId.get(there.node!);
    if (!keeper || keeper.id === task.id || !asksThere(there, keeper, threads)) continue;
    return { node: keeper.id, with: m.with, ...(await mayName(task, keeper.id, m, there, threads, all) ? {} : { quiet: true }) };
  }
  return null;
}

/**
 * Where a standing pointer of `task` stands, by its mark `with`: held while the mark is open, answered
 * once the place ended with his words there (`spoke`: words to read first, no choice of his), else (closed,
 * asking something else, or `apart` by an older Walnut) not at all, and the task's own ask is on him again.
 */
export function standingHeld(task: Pick<Task, 'standing_asks'>, withPlace: string): { answered?: true; spoke?: true } | null {
  const m = markOf(task, withPlace);
  if (!m || (m.ended ? !m.how : m.apart)) return null;
  return m.ended ? { answered: true, ...(m.how === 'spoke' ? { spoke: true as const } : {}) } : {};
}
