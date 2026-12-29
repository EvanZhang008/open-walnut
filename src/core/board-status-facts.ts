/**
 * What the user-status sync reads of the whole board that depends only on the board's rows: every
 * title, the matter index (ask-matter.ts), the asks shown now, each task's open workers, the team
 * stops, the project leads, the teammates index of the same-ask fold and who folds under whom. Worked out by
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
import { foldOf } from './same-ask.js';
import { isFrozenList } from '../lib/frozen-list.js';
import { tasksByIdOf } from './task-tree-index.js';

export interface BoardFacts {
  /** Task id -> title. */
  titles: Pick<ReadonlyMap<string, string>, 'get'>;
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
  /** The teammates index of the same-ask fold, per whether Threads are on, which widens it (same-ask-tree.ts relativeAsksTeammates). */
  teammates: (withThreads: boolean) => (task: Task) => Task[];
  /** Task id -> the tasks that wait behind it (waitsBehind), in board order: they read its status again when it changes. */
  sameAskFollowers: ReadonlyMap<string, readonly string[]>;
}

const closed = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done';

/**
 * The task (or letter) whose place `t` leaves its question to: the one its status folds under, else the one its report
 * names, also while its status asks him itself because that place does not (2026-12-27: read from the status alone, a task
 * whose card above came back in his sight went on asking beside it until the sweep). Pure.
 */
export function waitsBehind(t: Task): string | undefined {
  if (closed(t)) return undefined;
  return foldOf(t.user_status)?.id ?? (t.status_report?.state === 'needs' ? t.status_report.decision_owner?.taskId : undefined);
}

/** The board's facts worked out from `everything`, `orgOn`: the org is enabled (org/org-enabled.ts). */
export function buildBoardFacts(everything: readonly Task[], orgOn: boolean): BoardFacts {
  const byId = tasksByIdOf(everything);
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
  const sameAskFollowers = new Map<string, string[]>();
  for (const t of everything) {
    const holder = waitsBehind(t);
    if (holder) (sameAskFollowers.get(holder) ?? sameAskFollowers.set(holder, []).get(holder)!).push(t.id);
  }
  const teammatesOf = new Map<boolean, (task: Task) => Task[]>();
  return {
    titles: { get: (id) => byId.get(id)?.title },
    matter: matterIndex(everything),
    shownAsks: everything.filter((t) => !closed(t) && !t.plugin_only && !t.org_role
      && t.user_status?.state === 'needs' && !!t.user_status.ask && (t.user_status.source === 'session' || t.user_status.source === 'choice')),
    openWorkers, workersAtWork, teamStopped, projectLeads, sameAskFollowers,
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
  if (!snapshot || !isFrozenList(everything)) { built += 1; return buildBoardFacts(everything, orgOn); }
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

/**
 * The board's tasks by id with the pass's copies in place of their rows: a new Map of the snapshot's
 * shared one (references only, ~0.5 MB for 8.6k tasks), built only when the pass holds copies. A
 * wrapper class that answered ReadonlyMap was tried and refused by the web type check (its newer lib
 * wants MapIterator from values/entries/keys), so it is a plain Map.
 */
export function layeredTasksById(base: ReadonlyMap<string, Task>, overlay: PassOverlay): ReadonlyMap<string, Task> {
  const out = new Map(base);
  for (const [id, t] of overlay) if (out.has(id)) out.set(id, t);
  return out;
}

/** What a status reads of a task's subtasks: their rows by parent id. */
export interface ChildrenOf { get(parentId: string): readonly Task[] | undefined }

/** A task's children (the snapshot's shared index) as the pass sees them. */
export function childrenInPass(base: ReadonlyMap<string, readonly Task[]>, overlay: PassOverlay): ChildrenOf {
  if (!overlay.size) return base;
  const seen = seenInPass(overlay);
  return { get: (id) => base.get(id)?.map(seen) };
}
