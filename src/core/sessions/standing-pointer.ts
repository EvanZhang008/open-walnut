/**
 * Giving way: a task may point its decision at the place the standing pass told it to leave it to
 * (standing-asks.ts marks), the one place of another team it may name. decision-owner.ts binds and
 * resolves that pointer with every other; what is read of the mark is here. The mark alone ends it:
 * runStandingEnded wakes the task once, and nothing else of the pointer tells it anything. Not one
 * word of that place's question is copied onto the task, and its title only where it may be told.
 */
import { asksOnceOn, privacyAllows } from '../ask-repeat.js';
import { asksHim } from '../org/ask-alike.js';
import type { OrgThread } from '../org/threads-model.js';
import { askKey } from '../same-ask.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';
import { endedHow, standingTellOn, standingPassKnownOff } from './standing-asks.js';
import { followedPlace } from './standing-follow.js';
import type { StandingAsk } from './task-record-types.js';

/** A mark of the pass the task still follows, whose place `named` (lower case) says: its task or node id, or its card's. */
const follows = (m: StandingAsk, named: string): boolean =>
  !!m.ask && !m.ended && !!m.node && (m.node.toLowerCase() === named || m.threadId?.toLowerCase() === named);

/** Whether `named` is a place the pass told `task` to leave its decision to, and it still follows. */
export const namesFollowed = (task: Pick<Task, 'standing_asks'>, named: string): boolean =>
  (task.standing_asks ?? []).some((m) => follows(m, named.toLowerCase()));

/** Whether the place of `m` asks him that decision now (a snoozed one does), by its own record. */
function asksThere(m: StandingAsk, keeper: Task, threads: readonly OrgThread[] | undefined): boolean {
  const ended = endedHow(m, { task: keeper, ...(threads ? { threads } : {}) }, []);
  // In other words by now it asks him still: the pass reads whether that is the same decision.
  if (ended && ended.how !== 'reasked') return false;
  if (!m.threadId) return keeper.status_report?.state === 'needs' && (!keeper.status_report.decision_owner || !!keeper.status_report.decision_owner.apart);
  const card = threads?.find((t) => t.id === m.threadId);
  return !!card && asksHim(card);
}

export interface StandingPlace {
  /** The place's task or org node. */
  node: string;
  /** The mark's `with`: how the pointer finds its mark again. */
  with: string;
  /** The place's title may not be told to this task (the privacy rule). */
  quiet?: true;
}

/**
 * The place `task` may point at by naming `named` with the words `ask`, or null. The one it points at
 * already stays while its mark is open (the end note is on its way), and after he answered there for
 * the very words it pointed with. A new pointer needs the place to ask him now, and the pass that tells
 * its end on (else nobody would wake the task).
 */
export async function standingPlaceFor(task: Task, named: string, ask: string, all: readonly Task[]): Promise<StandingPlace | null> {
  const marks = (task.standing_asks ?? []).filter((m) => m.ask && m.node);
  if (!marks.length || !(await standingTellOn()) || !(await asksOnceOn())) return null;
  const prev = task.status_report?.decision_owner;
  const held = prev?.standing ? marks.filter((m) => m.with === prev.standing).at(-1) : undefined;
  if (held && prev && (held.node!.toLowerCase() === named || held.threadId?.toLowerCase() === named || prev.taskId.toLowerCase() === named)
    && (!held.ended || (!!held.how && askKey(ask) === askKey(task.status_report?.ask)))) {
    return { node: prev.taskId, with: held.with, ...(prev.quiet ? { quiet: true } : {}) };
  }
  const byId = tasksByIdOf(all);
  const threadsOf = async (node: string) => (await import('../org/threads-store.js')).readThreads(node).then((f) => f.threads, () => undefined);
  // The newest first: of two places of one node, the one it was told of last.
  for (const m of marks.filter((x) => follows(x, named)).reverse()) {
    // A card moved or merged since is read where it is now; one that came to this task itself is no place to wait on.
    const { mark: there, threads } = await followedPlace(m, threadsOf);
    const keeper = byId.get(there.node!);
    if (!keeper || keeper.id === task.id || !asksThere(there, keeper, threads)) continue;
    const card = threads?.find((t) => t.id === there.threadId);
    const { getStoreProjects } = await import('../task-manager.js');
    const told = privacyAllows(task, { tasks: [...new Set([m.node!, keeper.id, ...(card?.tasks ?? [])])] }, byId, await getStoreProjects());
    return { node: keeper.id, with: m.with, ...(told ? {} : { quiet: true }) };
  }
  return null;
}

/**
 * Where a standing pointer of `task` stands, by its mark `with`: held while the mark is open, answered
 * once the place ended with his words there (`spoke`: words to read first, no choice of his), else (closed, read as another decision, or the pass or its
 * telling off, so no end is ever told) not at all, and the task's own ask is on him again.
 */
export function standingHeld(task: Pick<Task, 'standing_asks'>, withPlace: string): { answered?: true; spoke?: true } | null {
  const m = (task.standing_asks ?? []).filter((k) => k.ask && k.with === withPlace).at(-1);
  if (!m || standingPassKnownOff() || (m.ended ? !m.how : m.apart)) return null;
  return m.ended ? { answered: true, ...(m.how === 'spoke' ? { spoke: true as const } : {}) } : {};
}
