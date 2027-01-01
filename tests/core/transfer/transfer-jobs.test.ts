import { describe, it, expect, beforeEach, vi } from 'vitest';

const st = vi.hoisted(() => ({ tasks: [] as Array<Record<string, unknown>>, reads: 0 }));
vi.mock('../../../src/core/task-manager.js', () => ({ listTasks: async () => { st.reads++; return st.tasks; } }));

import {
  getTransferJob, startTransferJob, stillChecking, unconfirmedTransferJob, waitForTransferJob, _resetTransferJobsForTesting, MAX_WAIT_MS,
} from '../../../src/core/transfer/transfer-jobs.js';
import { TransferError } from '../../../src/core/transfer/planner.js';
import type { TransferResult } from '../../../src/core/transfer/transfer.js';

beforeEach(() => { _resetTransferJobsForTesting(); st.tasks = []; st.reads = 0; });

/** The delays of the timers set while `fn` runs: what a wait was told to wait. */
async function timersSetBy(fn: () => Promise<unknown>): Promise<unknown[]> {
  const set = vi.spyOn(globalThis, 'setTimeout');
  try {
    await fn();
    return set.mock.calls.map((c) => c[1]);
  } finally {
    set.mockRestore();
  }
}

function deferred<T>() {
  let resolve!: (v: T) => void; let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

const result = { taskId: 'new', title: 'New', sourceTaskId: 't1', sourceCompleted: true, history: 'carried', target: { engine: 'codex', host: '__local__', cwd: '/w' } } as TransferResult;

describe('transfer jobs', () => {
  it('a fault is said plainly, its raw line in a field of its own; a refusal keeps its words and its detail', async () => {
    const fault = startTransferJob({ taskId: 't-fault' }, async () => { throw new TypeError("Cannot read properties of undefined (reading 'cwd')"); });
    await waitForTransferJob(fault, 1000);
    expect(fault.error).toMatchObject({ status: 500, detail: { detail: "Cannot read properties of undefined (reading 'cwd')" } });
    expect(fault.error!.message).toMatch(/^Walnut hit a problem on its side/);

    const refused = startTransferJob({ taskId: 't-refused' }, async () => {
      throw new TransferError('Codex is not installed on Build box.', 409, 'engine_not_on_host', { detail: 'codex is not installed' });
    });
    await waitForTransferJob(refused, 1000);
    expect(refused.error).toEqual({ status: 409, code: 'engine_not_on_host', message: 'Codex is not installed on Build box.', detail: { detail: 'codex is not installed' } });
  });

  it('a slow transfer answers "running" when the wait runs out, then done once it finishes', async () => {
    const d = deferred<TransferResult>();
    let gotId = '';
    const job = startTransferJob({ taskId: 't1' }, (_req, id) => { gotId = id; return d.promise; });
    expect(job.id).toBe(gotId);
    // The wait was its own 50 ms, not the 25 s cap.
    const delays = await timersSetBy(async () => { expect((await waitForTransferJob(job, 50)).state).toBe('running'); });
    expect(delays).toContain(50);
    expect(delays).not.toContain(MAX_WAIT_MS);
    d.resolve(result);
    const done = await waitForTransferJob(getTransferJob(job.id)!, 1000);
    expect(done).toMatchObject({ state: 'done', result: { taskId: 'new' } });
    expect(done.finishedAt).toBeTruthy();
  });

  it('a second start for the same task joins the running job instead of moving the work twice', async () => {
    const d = deferred<TransferResult>();
    let runs = 0;
    const run = () => { runs++; return d.promise; };
    const a = startTransferJob({ taskId: 't1' }, run);
    const b = startTransferJob({ taskId: 't1', engine: 'codex' }, run);
    expect(b.id).toBe(a.id);
    expect(runs).toBe(1);
    d.resolve(result);
    await waitForTransferJob(a, 1000);
    // Once finished, a new start is a new job.
    expect(startTransferJob({ taskId: 't1' }, run).id).not.toBe(a.id);
  });

  it('a refusal keeps its status and code', async () => {
    const job = startTransferJob({ taskId: 't1' }, async () => { throw new TransferError('runs on this machine only', 409, 'engine_host_unsupported'); });
    expect(await waitForTransferJob(job, 1000)).toMatchObject({
      state: 'error', error: { status: 409, code: 'engine_host_unsupported', message: 'runs on this machine only' },
    });
  });

  it('an unexpected crash is a 500', async () => {
    const job = startTransferJob({ taskId: 't1' }, async () => { throw new Error('boom'); });
    expect((await waitForTransferJob(job, 1000)).error).toEqual({ message: expect.stringMatching(/^Walnut hit a problem/), status: 500, detail: { detail: 'boom' } });
  });

  it('no wait is longer than 25 seconds', async () => {
    const job = startTransferJob({ taskId: 't1' }, () => new Promise(() => {}));
    // The cap is what bounds it: a ten-minute ask sets a 25 s timer.
    let p: Promise<unknown> | undefined;
    expect(await timersSetBy(async () => { p = waitForTransferJob(job, 10 * 60_000); })).toEqual([MAX_WAIT_MS]);
    expect(MAX_WAIT_MS).toBe(25_000);
    // A zero wait returns at once: no timer at all.
    expect(await timersSetBy(async () => { expect((await waitForTransferJob(job, 0)).state).toBe('running'); })).toEqual([]);
    void p;
  });
});

// A transfer an older version ran as a new task, which a restart left pending: the job is gone, the task says so.
describe('a transfer no job holds any more', () => {
  const XF = 'xf-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  it('a pending task for that id reads as unconfirmed; reading it changes nothing', async () => {
    const made = { id: 'made', transferred_from: 'src-task', transfer_state: 'pending', transfer: { id: XF }, created_at: '2026-10-24T00:00:00Z' };
    st.tasks = [made];
    const before = JSON.stringify(st.tasks);
    expect(await unconfirmedTransferJob(XF)).toMatchObject({ id: XF, state: 'unconfirmed', taskId: 'src-task', newTaskId: 'made', startedAt: '2026-10-24T00:00:00Z' });
    expect(JSON.stringify(st.tasks)).toBe(before);
  });

  it('a done task, an unknown id, or a malformed id: none (a malformed id reads no task)', async () => {
    st.tasks = [{ id: 'made', transfer_state: 'done', transfer: { id: XF } }];
    expect(await unconfirmedTransferJob(XF)).toBeUndefined();
    expect(await unconfirmedTransferJob('xf-ffffffff-ffff-4fff-8fff-ffffffffffff')).toBeUndefined();
    const reads = st.reads;
    expect(await unconfirmedTransferJob('../etc')).toBeUndefined();
    expect(st.reads).toBe(reads);
  });
});

describe('a running transfer its task does not show yet', () => {
  it('is checking until a switch asked for since it began stands on the task, running or waiting', () => {
    const job = { state: 'running' as const, startedAt: '2026-10-20T10:00:00.000Z' };
    const on = (task: object) => stillChecking(job, task as never);
    expect(on({})).toBe(true);
    expect(on({ engine_switch: { at: '2026-10-20T09:00:00.000Z' } })).toBe(true); // the switch before it
    expect(on({ engine_switch: { at: '2026-10-20T10:00:03.000Z' } })).toBe(false);
    expect(on({ engine_switch: { at: '2026-10-20T09:00:00.000Z' }, engine_picks: [{ at: '2026-10-20T10:00:03.000Z' }] })).toBe(false);
    expect(stillChecking({ ...job, state: 'error' }, {} as never)).toBe(false);
    expect(stillChecking(job, null)).toBe(false);
  });
});
