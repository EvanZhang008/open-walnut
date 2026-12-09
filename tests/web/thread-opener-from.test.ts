import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openerFrom, openerFromStore, openerTaskId, TASK_NOT_FOUND } from '@/components/org/thread-opener-from';
import { resetEntityLabelsForTesting, setTaskLabelFetcher, syncTasks, type TaskLookupAnswer } from '@/stores/entity-label-store';
import { PHASE_ORDER } from '../../src/core/phase';

/**
 * A thread a task opened names that task by its name in every phase, never by its id (QA recheck
 * 2026-12-09: the new screen's source line read "A task: " and the full id of a task parked in
 * WAITING). The cause: the line printed the opener's `ref` as it was stored, with no lookup at all.
 * Only a task nobody can read reads "From a task below". Invented garden data.
 */

const OPENER = (ref: string) => ({ from: 'task', ref });

describe('openerFrom (pure)', () => {
  it('names the task, or says a task below when the name is unknown, never the id', () => {
    const id = 'mvgard3n-0001';
    expect(openerFrom(OPENER(id), 'Prune the roses')).toBe('From Prune the roses');
    expect(openerFrom(OPENER(id), null)).toBe(TASK_NOT_FOUND);
    expect(openerFrom(OPENER(id), '  ')).toBe(TASK_NOT_FOUND);
    expect(openerFrom(OPENER(id))).not.toContain(id);
  });

  it('every other source keeps its label and what it points at', () => {
    expect(openerFrom({ from: 'mail', ref: 'Seed order shipped' })).toBe('Mail: Seed order shipped');
    expect(openerFrom({ from: 'letter', ref: 'lt-abc123' })).toBe('A letter: lt-abc123');
    expect(openerFrom({ from: 'trigger' })).toBe('A trigger');
    expect(openerFrom({ from: 'node' })).toBe('Its own finding');
    expect(openerFrom({ from: 'unknown-kind' })).toBe('Its own finding');
  });

  it('a task ref of plain words is no id: it is said as written', () => {
    expect(openerTaskId({ from: 'task', ref: 'the compost task' })).toBeNull();
    expect(openerFrom({ from: 'task', ref: 'the compost task' })).toBe('A task: the compost task');
    expect(openerFrom({ from: 'task' })).toBe('A task');
  });

  it("a task's question thread (no ref, the writer task:<id>) names the task, never its id", () => {
    const id = 'mvgard3n-0002';
    const opener = { from: 'task', by: `task:${id}` };
    expect(openerTaskId(opener)).toBe(id);
    expect(openerFrom(opener, 'Sow the beans')).toBe('From Sow the beans');
    expect(openerFrom(opener, null)).toBe(TASK_NOT_FOUND);
    // A writer that is no task, or a non-task source, names nothing.
    expect(openerTaskId({ from: 'task', by: 'node' })).toBeNull();
    expect(openerTaskId({ from: 'mail', by: `task:${id}` })).toBeNull();
  });
});

describe('openerFromStore: the one id-to-name store', () => {
  beforeEach(() => { vi.useFakeTimers(); resetEntityLabelsForTesting(); });
  afterEach(() => { setTaskLabelFetcher(null); vi.useRealTimers(); resetEntityLabelsForTesting(); });

  it('a task in the list is named in every phase', () => {
    // Every phase there is (src/core/phase.ts PHASE_ORDER): a new phase is covered here by itself.
    const tasks = PHASE_ORDER.map((phase, i) => ({ id: `mvgard3n-${String(i + 10).padStart(4, '0')}`, title: `Water bed ${i + 1}`, phase }));
    syncTasks(tasks);
    expect(PHASE_ORDER).toContain('WAITING');
    for (const t of tasks) expect(openerFromStore(OPENER(t.id)), t.phase).toBe(`From ${t.title}`);
  });

  it('a task outside the list (an old completed one) is read from the server and then named', async () => {
    const outside = 'mvgard3n-0099';
    const calls: string[][] = [];
    setTaskLabelFetcher(async (tokens): Promise<TaskLookupAnswer[]> => {
      calls.push(tokens);
      return tokens.map((token) => (token === outside ? { token, task: { id: outside, title: 'Mulch the beds' } } : { token }));
    });
    syncTasks([{ id: 'mvgard3n-0001', title: 'Other bed' }]);
    // Until the answer comes: no id on screen.
    expect(openerFromStore(OPENER(outside))).toBe(TASK_NOT_FOUND);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual([[outside]]);
    expect(openerFromStore(OPENER(outside))).toBe('From Mulch the beds');
  });

  it('a task nobody can read (removed) reads "From a task below"', async () => {
    const gone = 'mvgard3n-0404';
    setTaskLabelFetcher(async (tokens) => tokens.map((token) => ({ token })));
    syncTasks([{ id: 'mvgard3n-0001', title: 'Other bed' }]);
    openerFromStore(OPENER(gone));
    await vi.advanceTimersByTimeAsync(100);
    expect(openerFromStore(OPENER(gone))).toBe(TASK_NOT_FOUND);
  });
});
