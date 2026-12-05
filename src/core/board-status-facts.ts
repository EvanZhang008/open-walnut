/**
 * What the user-status sync reads of the whole board that depends only on the board's rows: every
 * title, the matter index (ask-matter.ts), the asks shown now, each task's open workers, the team
 * stops, the project leads and the teammates index of the same-ask fold. Worked out by
 * user-status-sync.ts completeStatusFacts at the start of a pass.
 *
 * For the store's snapshot (task-manager.ts taskStoreSnapshot: the same frozen list for one
 * generation of the store, rows nobody edits) they are worked out once per list and shared by
 * every pass of that generation: a pass of one task rebuilt all of them from the 8.6k rows of a
 * real board, about 15 of its 18 MB of garbage (2026-12-05; matterIndex alone 11 MB), and a
 * burst of task changes runs a pass per change. Any other list (a test's, a status check's) is
 * worked out fresh, as before.
 */
import type { Task } from './types.js';
import { matterIndex, type MatterIndex } from './ask-matter.js';
import { relativeAsksTeammates } from './same-ask-tree.js';

export interface BoardFacts {
  /** Task id -> title. */
  titles: ReadonlyMap<string, string>;
  matter: MatterIndex;
  /** Open tasks showing their own ask (a session's question, a Board choice), no org node and no plugin's own. */
  shownAsks: readonly Task[];
  /** Task id -> how many of its direct subtasks are open. */
  openWorkers: ReadonlyMap<string, number>;
  /** Task id -> the titles of its direct subtasks at work (in progress or parked on a wait of their own). */
  workersAtWork: ReadonlyMap<string, readonly string[]>;
  /** Task id -> when the team stop that holds it was made. */
  teamStopped: ReadonlyMap<string, string>;
  /** Project keys (trimmed, lower case) that have an open lead. */
  projectLeads: ReadonlySet<string>;
  /** The org is on and has an open Main. */
  hasMain: boolean;
  /** The teammates index of the same-ask fold, per whether threads_reply_tag widens it (same-ask-tree.ts relativeAsksTeammates). */
  teammates: (withThreads: boolean) => (task: Task) => Task[];
}

const closed = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done';

/** The board's facts worked out from `everything`, `orgOn`: the org is enabled (org/org-enabled.ts). */
export function buildBoardFacts(everything: readonly Task[], orgOn: boolean): BoardFacts {
  const titles = new Map(everything.map((t) => [t.id, t.title] as const));
  const openWorkers = new Map<string, number>();
  const workersAtWork = new Map<string, string[]>();
  for (const t of everything) {
    if (!t.parent_task_id || closed(t)) continue;
    openWorkers.set(t.parent_task_id, (openWorkers.get(t.parent_task_id) ?? 0) + 1);
    // At work: running its own turn or parked on a wait of its own. One handed back (NEED_ACTION)
    // or not started (TODO) is its parent's to look at, never a wait of the parent's.
    if (t.phase === 'IN_PROGRESS' || t.phase === 'WAITING') {
      workersAtWork.set(t.parent_task_id, [...(workersAtWork.get(t.parent_task_id) ?? []), t.title]);
    }
  }
  const teamStopped = new Map<string, string>();
  // A pause of the wake sources only (sessions:"keep") leaves the sessions running: not a stop to show.
  for (const t of everything) if (!t.team_stop?.keptSessions) for (const m of t.team_stop?.members ?? []) teamStopped.set(m.id, t.team_stop!.at);
  const projectLeads = new Set<string>();
  for (const t of everything) {
    // With the org off no VP or Main hears a task (status-push.ts followContext), so none takes its failure.
    if (!orgOn || t.org_role !== 'lead' || closed(t)) continue;
    for (const p of [t.project, ...(t.org_leads ?? [])]) {
      const key = (p ?? '').trim().toLowerCase();
      if (key) projectLeads.add(key);
    }
  }
  const teammatesOf = new Map<boolean, (task: Task) => Task[]>();
  return {
    titles,
    matter: matterIndex(everything),
    shownAsks: everything.filter((t) => !closed(t) && !t.plugin_only && !t.org_role
      && t.user_status?.state === 'needs' && !!t.user_status.ask && (t.user_status.source === 'session' || t.user_status.source === 'choice')),
    openWorkers, workersAtWork, teamStopped, projectLeads,
    hasMain: orgOn && everything.some((t) => t.org_role === 'main' && !closed(t)),
    teammates: (withThreads) => teammatesOf.get(withThreads) ?? teammatesOf.set(withThreads, relativeAsksTeammates(everything, withThreads)).get(withThreads)!,
  };
}

const idLists = new WeakMap<readonly Task[], string[]>();
/** The ids of a board list, in its order, kept per list. Never edit it. */
export function boardIdsOf(board: readonly Task[]): readonly string[] {
  let ids = idLists.get(board);
  if (!ids) idLists.set(board, ids = board.map((t) => t.id));
  return ids;
}

const kept = new WeakMap<readonly Task[], Map<boolean, BoardFacts>>();
/** Boards worked out (memo misses), for tests: a second pass over the same snapshot works out none. */
let built = 0;
export function _boardFactsBuiltForTesting(): number { return built; }

/**
 * The facts of `everything`; kept per list when `snapshot` says it is the store's (frozen, its rows
 * never edited), and per org switch, which the facts read. Never edit what it returns.
 */
export function boardFactsOf(everything: readonly Task[], orgOn: boolean, snapshot: boolean): BoardFacts {
  if (!snapshot || !Object.isFrozen(everything)) { built += 1; return buildBoardFacts(everything, orgOn); }
  let byOrg = kept.get(everything);
  if (!byOrg) kept.set(everything, byOrg = new Map());
  let facts = byOrg.get(orgOn);
  if (!facts) { built += 1; byOrg.set(orgOn, facts = buildBoardFacts(everything, orgOn)); }
  return facts;
}

/**
 * The tasks a pass derives, as the pass sees them: while leader_status_follows_workers is on, a pass
 * copies the tasks it derives and writes each accepted status onto its copy, so a parent later in the
 * pass reads the status its worker was just given (user-status-sync.ts derivePass). Everything else
 * of the board is the store's own row, so the pass keeps only the copies (`overlay`) and reads the
 * rest through the snapshot's shared indexes. With the experiment off the overlay is empty.
 */
export type PassOverlay = ReadonlyMap<string, Task>;

/** The row as the pass sees it: its copy while it has one. */
export const seenInPass = (overlay: PassOverlay) => (t: Task): Task => overlay.get(t.id) ?? t;

/** The board's tasks by id (the snapshot's shared map) with the pass's copies in place of their rows. Never edit it. */
export class LayeredTasks implements ReadonlyMap<string, Task> {
  constructor(private readonly base: ReadonlyMap<string, Task>, private readonly overlay: PassOverlay) {}
  get size(): number { return this.base.size; }
  get(id: string): Task | undefined { return this.overlay.get(id) ?? this.base.get(id); }
  has(id: string): boolean { return this.base.has(id); }
  *values(): IterableIterator<Task> { for (const t of this.base.values()) yield this.overlay.get(t.id) ?? t; }
  *entries(): IterableIterator<[string, Task]> { for (const [id, t] of this.base) yield [id, this.overlay.get(id) ?? t]; }
  keys(): IterableIterator<string> { return this.base.keys(); }
  [Symbol.iterator](): IterableIterator<[string, Task]> { return this.entries(); }
  forEach(fn: (t: Task, id: string, map: ReadonlyMap<string, Task>) => void): void { for (const [id, t] of this.entries()) fn(t, id, this); }
}

/** What a status reads of a task's subtasks: their rows by parent id. */
export interface ChildrenOf { get(parentId: string): readonly Task[] | undefined }

/** A task's children (the snapshot's shared index) as the pass sees them. */
export function childrenInPass(base: ReadonlyMap<string, readonly Task[]>, overlay: PassOverlay): ChildrenOf {
  if (!overlay.size) return base;
  const seen = seenInPass(overlay);
  return { get: (id) => base.get(id)?.map(seen) };
}
