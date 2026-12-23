/**
 * The status sync's facts of the whole board (src/core/board-status-facts.ts) are worked out once for
 * the store's snapshot and shared by every pass of that generation (2026-12-05: a pass of one task
 * rebuilt the matter index and the teammates index of 8.6k rows, about 15 of its 18 MB of garbage).
 *
 * - a second pass over the same snapshot works out nothing; a list that is not the snapshot
 *   (a test's, a status check's) is worked out fresh each time; a snapshot of another generation
 *   (a task written) works out its own;
 * - what the shared facts say is what a fresh build says, for every task;
 * - a pass of the store hits: two passes of one generation build the board facts once, and a write
 *   in between makes the next one build again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('walnut-board-status-facts'));
import { WALNUT_HOME } from '../../src/constants.js';
import { addTask, taskStoreSnapshot, updateTask } from '../../src/core/task-manager.js';
import { _boardFactsBuiltForTesting, childrenInPass } from '../../src/core/board-status-facts.js';
import { tasksByParentOf } from '../../src/core/same-ask-tree.js';
import { childrenByParent, completeStatusFacts, deriveUserStatuses, statusOf, type StatusFacts } from '../../src/core/user-status-sync.js';
import type { Task } from '../../src/core/types.js';
import type { UserStatus } from '../../src/core/user-status.js';

const NOW = Date.parse('2026-12-05T01:00:00Z');
const ASK = 'Which database should the garden planner use?';

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id, title: `Task ${id}`, phase: 'NEED_ACTION', session_id: `s-${id}`, project: 'Garden', created_at: `2026-12-0${id.length}T00:00:00Z`, ...extra,
} as Task);
const asking = (id: string, extra: Partial<Task> = {}): Task => task(id, {
  user_status: { state: 'needs', kind: 'ask', ask: ASK, source: 'session' }, tags: ['ticket:GARDEN-12'], ...extra,
});
const BOARD: Task[] = [
  task('lead', { org_role: 'lead', phase: 'IN_PROGRESS' }),
  asking('a'), asking('bb'), task('ccc', { parent_task_id: 'a', phase: 'IN_PROGRESS' }), task('dddd', { parent_task_id: 'a', phase: 'WAITING' }),
  task('done', { phase: 'COMPLETE' }),
];

function freshFacts(tasks: readonly Task[]): StatusFacts {
  return {
    sessions: new Map(tasks.map((t) => [t.session_id!, { processStatus: 'idle' }])),
    sessionsOf: new Map(tasks.map((t) => [t.id, [t.session_id!]])), titles: new Map(),
    letters: new Map(), choices: new Map(), requestsFrom: new Map(), triggers: new Map(), schedules: new Map(),
  } as unknown as StatusFacts;
}

describe('the facts of a board list', () => {
  it('are worked out once for a snapshot, and every time for any other list', () => {
    const snapshot = Object.freeze([...BOARD]);
    const before = _boardFactsBuiltForTesting();
    const a = freshFacts(snapshot);
    const b = freshFacts(snapshot);
    completeStatusFacts(a, snapshot, { snapshot: true });
    completeStatusFacts(b, snapshot, { snapshot: true });
    expect(_boardFactsBuiltForTesting()).toBe(before + 1);
    expect(b.matter).toBe(a.matter);
    expect(b.openWorkers).toBe(a.openWorkers);
    expect(b.tasksById).toBe(a.tasksById);
    // A list the caller may edit (not the store's snapshot, or not frozen) is never kept.
    completeStatusFacts(freshFacts(BOARD), BOARD);
    completeStatusFacts(freshFacts(BOARD), BOARD, { snapshot: true });
    completeStatusFacts(freshFacts(BOARD), BOARD);
    expect(_boardFactsBuiltForTesting()).toBe(before + 4);
    // Another list of the same rows is another entry (a list is kept by itself, never by its rows).
    completeStatusFacts(freshFacts(snapshot), Object.freeze([...snapshot]), { snapshot: true });
    expect(_boardFactsBuiltForTesting()).toBe(before + 5);
  });

  it('say what a fresh build says, for every task', () => {
    const snapshot = Object.freeze([...BOARD]);
    const shared = freshFacts(snapshot);
    completeStatusFacts(shared, snapshot, { snapshot: true });
    const fresh = freshFacts(BOARD);
    completeStatusFacts(fresh, [...BOARD]);
    expect([...shared.openWorkers!]).toEqual([...fresh.openWorkers!]);
    expect([...shared.workersAtWork!]).toEqual([...fresh.workersAtWork!]);
    expect([...shared.teamStopped!]).toEqual([...fresh.teamStopped!]);
    expect([...shared.projectLeads!]).toEqual([...fresh.projectLeads!]);
    expect(shared.hasMain).toBe(fresh.hasMain);
    expect(shared.shownAsks!.map((t) => t.id)).toEqual(fresh.shownAsks!.map((t) => t.id));
    const keys = [...BOARD.map((t) => t.id), 'garden-12', 'garden-13'];
    const knownIn = (f: StatusFacts) => keys.filter((k) => f.matter!.known.has(k));
    expect(knownIn(shared)).toEqual(knownIn(fresh));
    expect(knownIn(shared)).toContain('garden-12');
    for (const t of BOARD) expect(shared.matter!.own(t.id)).toEqual(fresh.matter!.own(t.id));
    expect(shared.shownAsks!.length).toBe(2);
    expect(shared.openWorkers!.get('a')).toBe(2);
    const childrenOf = childrenByParent(BOARD);
    for (const t of BOARD) {
      expect(shared.relativeAsks!(t)).toEqual(fresh.relativeAsks!(t));
      expect(statusOf(t, shared, childrenOf, NOW).status).toEqual(statusOf(t, fresh, childrenOf, NOW).status);
    }
    // A task named that is not in the pass keeps its title.
    expect(shared.boardTitles!.get('bb')).toBe('Task bb');
  });
});

describe('a pass that writes onto copies of the tasks it derives (leader_status_follows_workers)', () => {
  it('reads those copies everywhere, as a pass over a list holding the copies does', () => {
    const snapshot = Object.freeze([...BOARD]);
    const copies = new Map(['a', 'lead', 'ccc'].map((id) => [id, { ...BOARD.find((t) => t.id === id)! }] as const));
    const list = BOARD.map((t) => copies.get(t.id) ?? t);
    // What the pass did before: every fact worked out from its own list of copies.
    const old = freshFacts(list);
    completeStatusFacts(old, list);
    const now = freshFacts(snapshot);
    completeStatusFacts(now, snapshot, { snapshot: true, overlay: copies });
    // The pass accepts a status onto a copy: both read it from there.
    copies.get('a')!.user_status = { state: 'working', kind: 'task' } as UserStatus;
    copies.get('ccc')!.user_status = { state: 'waiting', kind: 'task', waitingOn: 'A reply' } as UserStatus;
    expect(now.tasksById!.get('a')).toBe(copies.get('a'));
    expect(now.tasksById!.get('bb')).toBe(BOARD[2]);
    expect([...now.tasksById!.values()]).toEqual(list);
    expect(now.tasksById!.size).toBe(BOARD.length);
    expect(now.shownAsks!.map((t) => t.id)).toEqual(old.shownAsks!.map((t) => t.id));
    expect(now.shownAsks!.find((t) => t.id === 'a')).toBe(copies.get('a'));
    const kids = childrenInPass(tasksByParentOf(snapshot), copies);
    const oldKids = childrenByParent(list);
    expect(kids.get('a')).toEqual(oldKids.get('a'));
    expect(kids.get('a')![0]).toBe(copies.get('ccc'));
    expect(kids.get('bb')).toBeUndefined();
    for (const t of list) {
      expect(now.relativeAsks!(t)).toEqual(old.relativeAsks!(t));
      expect(statusOf(t, now, kids, NOW).status).toEqual(statusOf(t, old, oldKids, NOW).status);
    }
  });
});

describe('the class: no pass builds a whole-board index of its own', () => {
  // A new index built in the pass itself, from every task, is a per-pass rebuild again (2026-12-05): it
  // belongs in board-status-facts.ts, worked out once per snapshot.
  const src = fsSync.readFileSync(path.resolve(__dirname, '../../src/core/user-status-sync.ts'), 'utf8');
  it('the sync builds none of the board indexes itself', () => {
    expect(src).not.toMatch(/\b(matterIndex|relativeAsksIndex|teammatesIndex|relativeAsksTeammates)\(/);
  });
  it('a pass reads the store\'s snapshot, never its own list of every task', () => {
    const pass = src.slice(src.indexOf('async function readPass('), src.indexOf('export async function deriveUserStatuses('));
    expect(pass).toContain('taskStoreSnapshot()');
    expect(pass).not.toMatch(/taskStoreForReplica|listTasks\(/);
    expect(pass).not.toMatch(/\bview\.map\(|board\.map\(\(t\) => \(/);
  });
});

describe('passes of the store', () => {
  beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

  it('share the facts of one generation of the store, and a write makes the next pass work them out again', async () => {
    const { task: one } = await addTask({ title: 'Plan the beds', project: 'Garden' });
    const { task: two } = await addTask({ title: 'Order the seeds', project: 'Garden' });
    const snapshot = await taskStoreSnapshot();
    expect(await taskStoreSnapshot()).toBe(snapshot);
    await deriveUserStatuses(new Set([one.id]), NOW);
    const built = _boardFactsBuiltForTesting();
    await deriveUserStatuses(new Set([two.id]), NOW);
    await deriveUserStatuses(new Set([one.id, two.id]), NOW);
    expect(_boardFactsBuiltForTesting()).toBe(built);
    await updateTask(one.id, { title: 'Plan the raised beds' });
    await deriveUserStatuses(new Set([one.id]), NOW);
    expect(_boardFactsBuiltForTesting()).toBe(built + 1);
  });
});
