/**
 * The pass that closes a completed task's answered threads (src/core/org/thread-complete-close-run.ts,
 * threads_complete_task_closes): the cap of COMPLETE_CLOSES_MAX holds across the nodes of one pass,
 * the rest close on the next; a node with nothing to close is never written. The threads store is an
 * in-memory stand-in; the rule and the pass are real. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js';
import type { Task } from '../../../src/core/types.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-complete-close-run'));

const store = vi.hoisted(() => ({
  files: new Map<string, ThreadsFile>(),
  writes: [] as string[],
}));
vi.mock('../../../src/core/org/threads-store.js', () => ({
  threadTaskIds: async () => [...store.files.keys()],
  readThreads: async (taskId: string) => store.files.get(taskId)!,
  writeThreadsFor: async <R>(taskId: string, mutate: (cur: ThreadsFile) => { file: ThreadsFile; out: R }) => {
    const r = mutate(store.files.get(taskId)!);
    store.files.set(taskId, r.file);
    store.writes.push(taskId);
    return r.out;
  },
}));
// What his view adds (nodeView): nothing on these threads.
vi.mock('../../../src/core/org/thread-settle-run.js', () => ({ extrasOf: async () => new Map() }));

const { closeCompletedTaskThreads } = await import('../../../src/core/org/thread-complete-close-run.js');
const { COMPLETE_CLOSES_MAX } = await import('../../../src/core/org/thread-complete-close.js');
const { setExperimentConfigReader } = await import('../../../src/core/experimental-cache.js');
const { _resetOrgEnabledForTesting } = await import('../../../src/core/org/org-enabled.js');

const { numbered } = await import('../../helpers/numbered-threads.js');

const DAY = 24 * 3600_000;
const NOW = Date.UTC(2026, 11, 10, 9, 0, 0);
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, title: `Bed ${id}`, phase: 'COMPLETE', completed_at: iso(3 * DAY), ...extra }) as Task;

/** `n` answered threads of node `node`, two days quiet, each its own answer, which he has read. */
function fileOf(node: string, n: number): ThreadsFile {
  const threads: OrgThread[] = Array.from({ length: n }, (_, i) => {
    const id = `th-${node}-${String(i).padStart(3, '0')}`;
    const answer = { text: `Straw for ${id}.`, at: iso(2 * DAY) };
    return { id, title: `Mulch ${id}`, state: 'answered', createdAt: iso(2 * DAY + 60_000), updatedAt: iso(2 * DAY), by: `task:${node}`,
      messages: [{ id: `tm-${id}`, at: iso(2 * DAY + 60_000), text: 'Should it get mulch?', via: 'chat', answer }] } as OrgThread;
  });
  return numbered({ version: 1, taskId: node, threads }, iso(2 * DAY), Object.fromEntries(threads.map((t) => [t.id, iso(DAY)])));
}

const closedIn = (node: string) => store.files.get(node)!.threads.filter((t) => t.closed).length;

beforeAll(() => {
  setExperimentConfigReader(async () => ({ experimental: { threads_complete_task_closes: true } }));
  _resetOrgEnabledForTesting(true);
});
afterAll(() => _resetOrgEnabledForTesting());

describe('the pass closes at most COMPLETE_CLOSES_MAX across all nodes', () => {
  it('three nodes of 30: 50 in the first pass, node order kept, the last 40 on the next; a node with nothing to close is not written', async () => {
    for (const node of ['beans', 'peas', 'leeks']) store.files.set(node, fileOf(node, 30));
    // A working task's node, read by none of the passes: never written.
    store.files.set('onions', fileOf('onions', 5));
    const all = [task('beans'), task('peas'), task('leeks'), task('onions', { phase: 'IN_PROGRESS', completed_at: undefined })];

    expect(await closeCompletedTaskThreads(all, NOW)).toBe(COMPLETE_CLOSES_MAX);
    expect([closedIn('beans'), closedIn('peas'), closedIn('leeks')]).toEqual([30, 20, 0]);
    expect(store.writes).toEqual(['beans', 'peas']);

    expect(await closeCompletedTaskThreads(all, NOW)).toBe(40);
    expect([closedIn('beans'), closedIn('peas'), closedIn('leeks'), closedIn('onions')]).toEqual([30, 30, 30, 0]);
    // beans had nothing left to close on the second pass: read, not written.
    expect(store.writes).toEqual(['beans', 'peas', 'peas', 'leeks']);

    expect(await closeCompletedTaskThreads(all, NOW)).toBe(0);
    expect(store.writes).toHaveLength(4);
  });
});
