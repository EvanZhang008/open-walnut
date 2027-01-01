/**
 * Phase 4 — task ops over the bridge RPC, with the offline queue as fallback.
 *
 * Locked down here:
 *   1. applyTaskOp (the extracted apply-one-op core, PRIMARY side): create /
 *      update-with-whitelist / delete / LWW-stale / replay short-circuit, all
 *      reported through the { applied, reason } contract the RPC returns.
 *   2. dispatchTaskOp (CLOUD side) happy path: one `server.tasks.apply` relay
 *      call, NOTHING left on disk. While the call is out, the op waits on disk in case this process stops (write-ahead).
 *   3. bridge_offline → the op lands in cache/task-queue/ (NON-git) and NOT in
 *      the git tasks/outbox/.
 *   4. needs_upgrade → the DUAL fallback: queue file AND the legacy git outbox
 *      file, because an old primary can never answer this action and a
 *      queue-only fallback would strand the op until the Mac upgrades.
 *   5. A domain rejection is dropped (a retry would fail identically forever).
 *   6. flushTaskQueue: drains oldest-first, deletes on success, keeps on
 *      transport failure, drops unreadable files, and caps a sweep.
 *
 * Real files, real task store — constants redirected to a temp home. Only the
 * relay (network) is mocked, at the v1-control-relay seam.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import { removeTempTree } from '../helpers/temp-home.js';

const constantsBase = createMockConstants('walnut-task-queue');

type RelayReply =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; failure: { kind: 'needs_upgrade' | 'bridge_offline'; message: string } }
  | { ok: false; failure: { kind: 'error'; status: number; code: string; message: string } };

const relayCalls: Array<{ action: string; sessionId: string; params: unknown }> = [];
let relayReply: RelayReply = { ok: true, result: { applied: true, reason: 'created' } };
let relayImpl: ((action: string, params: unknown) => RelayReply) | null = null;
/** Captured by the bridge-registry mock — the cloud's reconnect drain trigger. */
let bridgeConnectedHandler: (() => void) | null = null;

vi.mock('../../src/web/routes/v1-control-relay.js', () => ({
  callPrimaryControl: async (action: string, sessionId: string, params: unknown) => {
    relayCalls.push({ action, sessionId, params });
    return relayImpl ? relayImpl(action, params) : relayReply;
  },
}));

type Modules = {
  queue: typeof import('../../src/core/task-queue.js');
  outbox: typeof import('../../src/core/task-outbox.js');
  tm: typeof import('../../src/core/task-manager.js');
  taskDb: typeof import('../../src/core/task-db.js');
};

async function load(cloud: boolean, extraMocks?: () => void): Promise<Modules> {
  vi.resetModules();
  vi.doUnmock('../../src/core/companion-journal.js');
  extraMocks?.();
  vi.doMock('../../src/constants.js', () => ({ ...constantsBase, CLOUD_MODE: cloud }));
  vi.doMock('../../src/web/routes/v1-control-relay.js', () => ({
    callPrimaryControl: async (action: string, sessionId: string, params: unknown) => {
      relayCalls.push({ action, sessionId, params });
      return relayImpl ? relayImpl(action, params) : relayReply;
    },
  }));
  vi.doMock('../../src/web/ws/bridge-registry.js', () => ({
    setPrimaryBridgeConnectedHandler: (h: (() => void) | null) => { bridgeConnectedHandler = h; },
  }));
  return {
    queue: await import('../../src/core/task-queue.js'),
    outbox: await import('../../src/core/task-outbox.js'),
    tm: await import('../../src/core/task-manager.js'),
    taskDb: await import('../../src/core/task-db.js'),
  };
}

const QUEUE_DIR = constantsBase.TASK_QUEUE_DIR as string;
const OUTBOX_DIR = path.join(constantsBase.TASKS_DIR as string, 'outbox');

async function listJson(dir: string): Promise<string[]> {
  try {
    return (await fsp.readdir(dir)).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

let current: Modules | undefined;

async function wipeHome(mods?: Modules): Promise<void> {
  if (mods) {
    mods.taskDb.closeDb();
    mods.tm._resetForTesting();
  }
  await removeTempTree(constantsBase.WALNUT_HOME as string);
  await fsp.mkdir(constantsBase.TASKS_DIR as string, { recursive: true });
}

beforeEach(async () => {
  await wipeHome(current);
  relayCalls.length = 0;
  relayImpl = null;
  bridgeConnectedHandler = null;
  relayReply = { ok: true, result: { applied: true, reason: 'created' } };
});

afterEach(async () => {
  await wipeHome(current);
  current = undefined;
  vi.resetModules();
});

function snapshot(over: Record<string, unknown> = {}): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    id: 'op-task-1', title: 'from the phone', status: 'todo', phase: 'TODO', priority: 'none',
    project: '', source: 'local', session_ids: [],
    description: '', summary: '', note: '', created_at: now, updated_at: now,
    ...over,
  };
}

// ── PRIMARY side: the extracted apply-one-op core ───────────────────────────

describe('applyTaskOp (primary apply core)', () => {
  it('create inserts with the SAME id and reports reason "created"', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const res = await outbox.applyTaskOp({
      opId: 'a1', type: 'create', at: new Date().toISOString(),
      task: snapshot({ project: 'Walnut' }) as never,
    });
    expect(res).toEqual({ applied: true, reason: 'created' });
    const created = await tm.getTask('op-task-1');
    expect(created.title).toBe('from the phone');
    expect(created.project).toBe('Walnut');
  });

  // 2026-10-29: a worker's create on the companion (which holds no folders) names its
  // session, and the primary files it beside its leader's folder as its own create does.
  it('a create naming a worker session joins its leader\'s folder; one without stays loose', async () => {
    current = await load(false);
    const { outbox, tm } = current;
    const { createSessionRecord } = await import('../../src/core/session-tracker.js');
    const { task: lead } = await tm.addTask({ title: 'Platform lead', project: 'Walnut', pinned: true });
    const folder = await tm.createFolder('Rearchitecture', 'Walnut');
    await tm.addToGroup(folder.group_id, [lead.id]);
    const sid = '33333333-4444-5555-6666-777777777701';
    await createSessionRecord(sid, lead.id, 'Walnut', '/repo/walnut', { title: lead.title });

    const res = await outbox.applyTaskOp({
      opId: 'w1', type: 'create', at: new Date().toISOString(), callerSid: sid,
      task: snapshot({ id: 'op-worker-1', project: 'Walnut', parent_task_id: lead.id }) as never,
    });
    expect(res).toEqual({ applied: true, reason: 'created' });
    expect((await tm.getTask('op-worker-1')).group_id).toBe(folder.group_id);

    // No session named (a phone's create), or a parent that is not the session's task: no folder.
    await outbox.applyTaskOp({
      opId: 'w2', type: 'create', at: new Date().toISOString(),
      task: snapshot({ id: 'op-worker-2', project: 'Walnut', parent_task_id: lead.id }) as never,
    });
    expect((await tm.getTask('op-worker-2')).group_id).toBeUndefined();
    // Filed in another project as the user asked: the folder does not follow.
    await outbox.applyTaskOp({
      opId: 'w3', type: 'create', at: new Date().toISOString(), callerSid: sid,
      task: snapshot({ id: 'op-worker-3', project: 'Elsewhere', parent_task_id: lead.id }) as never,
    });
    expect((await tm.getTask('op-worker-3')).group_id).toBeUndefined();
  });

  it('a REPLAYED opId short-circuits without touching the store', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const op = {
      opId: 'replay-1', type: 'create' as const, at: new Date().toISOString(),
      task: snapshot() as never,
    };
    expect((await outbox.applyTaskOp(op)).applied).toBe(true);
    // Local edit after the op; a replay must not undo it.
    await tm.updateTask('op-task-1', { title: 'local edit' });
    expect(await outbox.applyTaskOp(op)).toEqual({ applied: false, reason: 'replay' });
    expect((await tm.getTask('op-task-1')).title).toBe('local edit');
  });

  it('update applies whitelisted fields only; a stale snapshot reports "stale"', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'local truth', source: 'local' });
    const localAt = (await tm.getTask(task.id)).updated_at;

    const staleAt = new Date(Date.parse(localAt) - 60_000).toISOString();
    expect(await outbox.applyTaskOp({
      opId: 's1', type: 'update', at: staleAt,
      task: { ...task, title: 'STALE', updated_at: staleAt } as never,
    })).toEqual({ applied: false, reason: 'stale' });
    expect((await tm.getTask(task.id)).title).toBe('local truth');

    const freshAt = new Date(Date.parse(localAt) + 60_000).toISOString();
    expect(await outbox.applyTaskOp({
      opId: 'f1', type: 'update', at: freshAt,
      task: {
        ...task, title: 'phone rename', updated_at: freshAt,
        source: 'ms-todo', external_url: 'https://evil.example',
      } as never,
    })).toEqual({ applied: true, reason: 'updated' });
    const after = await tm.getTask(task.id);
    expect(after.title).toBe('phone rename');
    expect(after.source).toBe('local');          // not whitelisted
    expect(after.external_url).toBeUndefined();  // not whitelisted
  });

  it('delete removes the row; deleting a missing row reports "missing" (idempotent)', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'doomed', source: 'local' });
    expect(await outbox.applyTaskOp({
      opId: 'd1', type: 'delete', at: new Date().toISOString(), id: task.id,
    })).toEqual({ applied: true, reason: 'deleted' });
    await expect(tm.getTask(task.id)).rejects.toThrow(/No task found/);

    expect(await outbox.applyTaskOp({
      opId: 'd2', type: 'delete', at: new Date().toISOString(), id: 'never-existed',
    })).toEqual({ applied: false, reason: 'missing' });
  });

  it('a delete that meets a running session keeps the task, which says so; one that names the session as ended deletes it', async () => {
    current = await load(false);
    const { outbox, tm } = current;
    const sessions = await import('../../src/core/session-tracker.js');
    const { task } = await tm.addTask({ title: 'Bed of leeks', source: 'local' });
    const sid = '7d0c6c1e-3a75-4b52-8a86-0c8b8a5f2b01';
    await sessions.createSessionRecord(sid, task.id, '', undefined, { provider: 'sdk' });
    await sessions.updateSessionRecord(sid, { process_status: 'running' });
    await tm.linkSession(task.id, sid);
    expect(await outbox.applyTaskOp({ opId: 'd3', type: 'delete', at: '2027-01-01T10:20:00.000Z', id: task.id })).toEqual({ applied: false, reason: 'blocked' });
    expect((await tm.getTask(task.id)).note).toContain('A delete of this task, asked for at 10:20 UTC on 2027-01-01');
    // It ran on after that word: the word is old, and the session stands.
    expect(await outbox.applyTaskOp({ opId: 'd4', type: 'delete', at: '2027-01-01T10:20:00.000Z', id: task.id, ended: [sid] })).toEqual({ applied: false, reason: 'blocked' });
    expect((await tm.getTask(task.id)).note!.match(/A delete of this task/g)).toHaveLength(1);
    expect(await outbox.applyTaskOp({ opId: 'd5', type: 'delete', at: new Date(Date.now() + 1_000).toISOString(), id: task.id, ended: [sid] })).toEqual({ applied: true, reason: 'deleted' });
  });
});

// ── CLOUD side: dispatch + fallback ladder ──────────────────────────────────

describe('dispatchTaskOp (cloud → primary RPC, with fallbacks)', () => {
  it('happy path: one server.tasks.apply relay call and NOTHING left on disk', async () => {
    current = await load(true);
    const { queue } = current;

    await queue.dispatchTaskOp({ type: 'create', task: snapshot() as never });

    expect(relayCalls.length).toBe(1);
    expect(relayCalls[0].action).toBe('server.tasks.apply');
    expect(relayCalls[0].sessionId).toBe('__server__');
    const sent = (relayCalls[0].params as { op: { type: string; task: { id: string } } }).op;
    expect(sent.type).toBe('create');
    expect(sent.task.id).toBe('op-task-1');
    // The whole point: no git outbox file, no queue file.
    expect(await listJson(OUTBOX_DIR)).toEqual([]);
    expect(await listJson(QUEUE_DIR)).toEqual([]);
  });

  it('the queued create carries only an explicit human action time', async () => {
    current = await load(true);
    const task = snapshot() as never;
    expect(current.queue.buildTaskOp({ type: 'create', task })).not.toHaveProperty('humanTouchAt');
    expect(current.queue.buildTaskOp({ type: 'create', task, humanTouchAt: '2026-11-09T20:00:00Z' })).toHaveProperty('humanTouchAt', '2026-11-09T20:00:00Z');
  });

  it('bridge offline → op queued under cache/task-queue, git outbox untouched', async () => {
    current = await load(true);
    const { queue } = current;
    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'no live bridge' } };

    await queue.dispatchTaskOp({ type: 'update', task: snapshot() as never });

    const queued = await listJson(QUEUE_DIR);
    expect(queued.length).toBe(1);
    expect(await listJson(OUTBOX_DIR)).toEqual([]);
    const op = JSON.parse(await fsp.readFile(path.join(QUEUE_DIR, queued[0]), 'utf-8'));
    expect(op.type).toBe('update');
    expect(op.task.id).toBe('op-task-1');
    expect(await queue.queuedTaskOpCount()).toBe(1);
  });

  it('a delete the primary did not do, for a session runs there, is no delete here any more', async () => {
    current = await load(true);
    const { queue } = current;
    relayReply = { ok: true, result: { applied: false, reason: 'blocked' } };
    await queue.dispatchTaskOp({ type: 'delete', id: 'kept-1' });
    expect(queue.hasDeleteTombstone('kept-1')).toBe(false);
    relayReply = { ok: true, result: { applied: true, reason: 'deleted' } };
    await queue.dispatchTaskOp({ type: 'delete', id: 'gone-2' });
    expect(queue.hasDeleteTombstone('gone-2')).toBe(true);
  });

  it('needs_upgrade → DUAL fallback: queue file AND the legacy git outbox file', async () => {
    current = await load(true);
    const { queue } = current;
    relayReply = { ok: false, failure: { kind: 'needs_upgrade', message: 'Unknown control action' } };

    await queue.dispatchTaskOp({ type: 'delete', id: 'gone-1' });

    const queued = await listJson(QUEUE_DIR);
    const legacy = await listJson(OUTBOX_DIR);
    expect(queued.length).toBe(1);
    expect(legacy.length).toBe(1);
    // Same op in both lanes — idempotent apply makes double delivery safe.
    expect(queued[0]).toBe(legacy[0]);
    const op = JSON.parse(await fsp.readFile(path.join(OUTBOX_DIR, legacy[0]), 'utf-8'));
    expect(op).toMatchObject({ type: 'delete', id: 'gone-1' });
  });

  it('a domain rejection is dropped — never queued, never retried', async () => {
    current = await load(true);
    const { queue } = current;
    relayReply = { ok: false, failure: { kind: 'error', status: 400, code: 'bad_request', message: 'op too large' } };

    await queue.dispatchTaskOp({ type: 'create', task: snapshot() as never });

    expect(await listJson(QUEUE_DIR)).toEqual([]);
    expect(await listJson(OUTBOX_DIR)).toEqual([]);
  });

  it('is a no-op on the primary box (dispatch only exists on the replica)', async () => {
    current = await load(false);
    await current.queue.dispatchTaskOp({ type: 'create', task: snapshot() as never });
    expect(relayCalls.length).toBe(0);
    expect(await listJson(QUEUE_DIR)).toEqual([]);
  });
});

describe('flushTaskQueue', () => {
  it('drains the queue oldest-first on success and deletes each sent file', async () => {
    current = await load(true);
    const { queue } = current;

    // Bank three ops while the bridge is down.
    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    for (const id of ['q-1', 'q-2', 'q-3']) {
      await queue.dispatchTaskOp({ type: 'create', task: snapshot({ id }) as never });
    }
    expect(await queue.queuedTaskOpCount()).toBe(3);

    // Bridge comes back.
    relayCalls.length = 0;
    relayReply = { ok: true, result: { applied: true, reason: 'created' } };
    expect(await queue.flushTaskQueue()).toBe(3);
    expect(await queue.queuedTaskOpCount()).toBe(0);
    const sentIds = relayCalls.map((c) => (c.params as { op: { task?: { id: string } } }).op.task?.id);
    expect(sentIds).toEqual(['q-1', 'q-2', 'q-3']); // oldest-first (opIds sort chronologically)
  });

  it('keeps the ops when the bridge is still down, and stops after the first failure', async () => {
    current = await load(true);
    const { queue } = current;

    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    for (const id of ['k-1', 'k-2']) {
      await queue.dispatchTaskOp({ type: 'create', task: snapshot({ id }) as never });
    }
    relayCalls.length = 0;
    expect(await queue.flushTaskQueue()).toBe(0);
    expect(await queue.queuedTaskOpCount()).toBe(2); // nothing lost
    expect(relayCalls.length).toBe(1);               // bailed after the first failure
  });

  it('a successful dispatch opportunistically drains what the outage banked', async () => {
    current = await load(true);
    const { queue } = current;

    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    await queue.dispatchTaskOp({ type: 'create', task: snapshot({ id: 'banked-1' }) as never });
    expect(await queue.queuedTaskOpCount()).toBe(1);

    relayReply = { ok: true, result: { applied: true, reason: 'created' } };
    await queue.dispatchTaskOp({ type: 'create', task: snapshot({ id: 'live-1' }) as never });
    // The flush is fire-and-forget inside dispatch — give it a tick.
    await vi.waitFor(async () => {
      expect(await queue.queuedTaskOpCount()).toBe(0);
    }, { timeout: 10_000, interval: 25 });
  });

  it('a new op for a task with an older op still queued goes behind it, in order (WP13)', async () => {
    current = await load(true);
    const { queue } = current;

    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    await queue.dispatchTaskOp({ type: 'update', task: snapshot({ id: 'ord-1', title: 'older' }) as never, touched: ['title'] });
    expect(await queue.queuedTaskOpCount()).toBe(1);

    // The Mac answers again; the newer edit of the same task must not overtake the queued one.
    relayCalls.length = 0;
    relayReply = { ok: true, result: { applied: true, reason: 'updated' } };
    await queue.dispatchTaskOp({ type: 'update', task: snapshot({ id: 'ord-1', title: 'newer' }) as never, touched: ['title'] });
    await vi.waitFor(async () => {
      expect(await queue.queuedTaskOpCount()).toBe(0);
    }, { timeout: 10_000, interval: 25 });
    const sent = relayCalls.map((c) => (c.params as { op: { task: { title: string }; flush?: string; sentAt?: number } }).op);
    expect(sent.map((o) => o.task.title)).toEqual(['older', 'newer']);
    // One flush, one name: the Mac merges them as one drain (one letter); each carries this box's clock.
    expect(sent[0].flush).toMatch(/^f[0-9a-z]+-[0-9a-z]+$/);
    expect(sent[1].flush).toBe(sent[0].flush);
    for (const o of sent) expect(typeof o.sentAt).toBe('number');
    // Another task's op is not held behind it.
    relayCalls.length = 0;
    await queue.dispatchTaskOp({ type: 'update', task: snapshot({ id: 'ord-2', title: 'other' }) as never, touched: ['title'] });
    expect(relayCalls.length).toBe(1);
    expect((relayCalls[0].params as { op: { flush?: string } }).op.flush).toBeUndefined();
  });

  it('a write of a task whose create is still on its way reaches the Mac after the create', async () => {
    current = await load(true);
    const { queue } = current;
    let release: () => void = () => {};
    const held = new Promise<void>((r) => { release = r; });
    const order: string[] = [];
    // The create's RPC hangs until released (the mock relay awaits what this returns).
    relayImpl = ((_action: string, params: unknown) => {
      const type = (params as { op: { type: string } }).op.type;
      order.push(`${type}:sent`);
      const reply = { ok: true as const, result: { applied: true, reason: type === 'create' ? 'created' : 'updated' } };
      return (type === 'create' ? held.then(() => { order.push('create:answered'); return reply; }) : reply) as never;
    }) as typeof relayImpl;
    const created = queue.dispatchTaskOp({ type: 'create', task: snapshot({ id: 'inflight-1' }) as never });
    // The close made meanwhile (task_complete answered by the companion's own copy) must not overtake it.
    const closed = queue.dispatchTaskOp({ type: 'update', task: snapshot({ id: 'inflight-1', phase: 'COMPLETE', status: 'done' }) as never, touched: ['status', 'phase'], fields: { phase: { base: 'TODO', value: 'COMPLETE', at: Date.now() }, status: { base: 'todo', value: 'done', at: Date.now() } } });
    // And a reopen right after it: the two keep their order behind the create.
    const reopened = queue.dispatchTaskOp({ type: 'update', task: snapshot({ id: 'inflight-1', phase: 'TODO', status: 'todo' }) as never, touched: ['status', 'phase'], fields: { phase: { base: 'COMPLETE', value: 'TODO', at: Date.now() }, status: { base: 'done', value: 'todo', at: Date.now() } } });
    // The create is on the wire; the two writes wait on it (nothing else can send them before its answer).
    await vi.waitFor(() => expect(order).toEqual(['create:sent']), { timeout: 10_000, interval: 10 });
    expect(queue.createInFlight('inflight-1')).toBe(true);
    release();
    await Promise.all([created, closed, reopened]);
    expect(order).toEqual(['create:sent', 'create:answered', 'update:sent', 'update:sent']);
    const phases = relayCalls.map((c) => (c.params as { op: { type: string; task: { phase: string } } }).op).filter((o) => o.type === 'update').map((o) => o.task.phase);
    expect(phases).toEqual(['COMPLETE', 'TODO']);
    expect(queue.createInFlight('inflight-1')).toBe(false);
  });

  it('the companion\'s close with a report of a task it made while away goes into its journal, past a queued note', async () => {
    const journaled: Array<{ taskId: string; fields: Record<string, unknown> }> = [];
    current = await load(true, () => {
      vi.doMock('../../src/core/companion-journal.js', () => ({
        macDrains: () => true,
        companionJournalTaskIds: () => new Set(['away-1']),
        companionJournalRecords: () => [],
        journalTaskFields: (input: { taskId: string; fields: Record<string, unknown> }) => { journaled.push(input); return { ok: true, opId: 'x', seq: 1 }; },
        journalTaskCreate: () => ({ ok: true, opId: 'x', seq: 1 }),
      }));
    });
    const { queue } = current;
    const made = snapshot({ id: 'away-1', title: 'Marina review' }) as never as import('../../src/core/types.js').Task;
    queue.noteKnownTaskRows([made]);
    // A note appended meanwhile: never journaled, so it waits in the queue behind the task's journal records.
    const noteFields = queue.companionFieldWrites({ ...made, note: 'n' } as never, ['note']);
    await queue.dispatchTaskOp({ type: 'update', task: { ...made, note: 'n' } as never, touched: ['note'], append: { note: 'n' }, ...(noteFields ? { fields: noteFields } : {}) });
    expect(await queue.queuedTaskOpCount()).toBe(1);
    // The close as the companion's outbox builds it from task-v1.ts's event (a report was written).
    const closed = { ...made, phase: 'COMPLETE', status: 'done', completed_at: new Date().toISOString(), result_report: { result: 'done' } } as never as import('../../src/core/types.js').Task;
    const touched = ['status', 'phase', 'completed_at', 'result_report'];
    const fields = queue.companionFieldWrites(closed, touched);
    await queue.dispatchTaskOp({ type: 'update', task: closed, touched, ...(fields ? { fields } : {}), by: { kind: 'walnut' } });
    expect(journaled.map((j) => [j.taskId, Object.keys(j.fields).sort()])).toEqual([['away-1', ['phase', 'status']]]);
    expect(await queue.queuedTaskOpCount()).toBe(1);
    expect(relayCalls).toEqual([]);
  });

  it('a queued op file never stores the flush name or the send clock', async () => {
    current = await load(true);
    const { queue } = current;
    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    await queue.dispatchTaskOp({ type: 'update', task: snapshot({ id: 'file-1', title: 'x' }) as never, touched: ['title'] });
    await queue.flushTaskQueue();
    const [name] = await listJson(QUEUE_DIR);
    const stored = JSON.parse(await fsp.readFile(path.join(QUEUE_DIR, name), 'utf-8')) as Record<string, unknown>;
    expect(stored.flush).toBeUndefined();
    expect(stored.sentAt).toBeUndefined();
  });

  it('drops an unreadable queue file instead of wedging behind it', async () => {
    current = await load(true);
    const { queue } = current;

    await fsp.mkdir(QUEUE_DIR, { recursive: true });
    await fsp.writeFile(path.join(QUEUE_DIR, '000000000000001-0000.json'), '{{{ not json');
    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    await queue.dispatchTaskOp({ type: 'create', task: snapshot({ id: 'good-1' }) as never });

    relayReply = { ok: true, result: { applied: true, reason: 'created' } };
    expect(await queue.flushTaskQueue()).toBe(1); // the good one
    expect(await queue.queuedTaskOpCount()).toBe(0); // garbage removed too
  });
});

// The relay may hold an op for seconds (a redial, a Mac asleep with its link open). A restart
// then lost every write already answered to the phone (2026-12-24).
describe('a restart while an op is on its way to the Mac', () => {
  type Input = Parameters<Modules['queue']['dispatchTaskOp']>[0];
  const update = snapshot({ id: 'away-1', title: 'renamed' }) as never;
  const at = Date.UTC(2026, 11, 24);
  // Every kind: a new one does not compile until it is here.
  const inputs: Record<Input['type'] | 'update-append', Input> = {
    create: { type: 'create', task: snapshot({ id: 'away-1' }) as never },
    update: { type: 'update', task: update, touched: ['title'], fields: { title: { base: 'x', value: 'renamed', at } } },
    'update-append': { type: 'update', task: update, touched: ['note'], append: { note: 'n' }, fields: { note: { base: '', value: 'n', at } } },
    delete: { type: 'delete', id: 'away-1' },
    reorder: { type: 'reorder', project: 'Acme', taskIds: ['away-1', 'away-2'] },
    'reorder-pins': { type: 'reorder-pins', taskIds: ['away-1', 'away-2'] },
  };

  it.each(Object.entries(inputs))('%s: on disk before the route answers, sent once with its own id after', async (_kind, input) => {
    current = await load(true);
    let sent: Record<string, unknown> | undefined;
    // The Mac never answers this process.
    relayImpl = ((_action: string, params: unknown) => { sent = (params as { op: Record<string, unknown> }).op; return new Promise(() => {}); }) as never;
    void current.queue.dispatchTaskOp(input);
    // Nothing awaited since: the route that made the write has not answered yet.
    const files = fs.readdirSync(QUEUE_DIR);
    expect(files).toHaveLength(1);
    await vi.waitFor(() => expect(sent).toBeDefined(), { timeout: 10_000, interval: 10 });
    expect(files[0]).toBe(`${String(sent!.opId)}.json`);
    // Still on its way: no reader takes it for a queued op, and no sweep sends it a second time.
    expect(await current.queue.queuedTaskOpCount()).toBe(0);
    expect(await current.queue.listQueuedOps()).toEqual([]);
    expect(await current.queue.flushTaskQueue()).toBe(0);
    expect(relayCalls).toHaveLength(1);

    // The process stops here: the next one has only the disk.
    current.taskDb.closeDb();
    current = await load(true);
    expect((await current.queue.listQueuedOps()).map((o) => o.opId)).toEqual([sent!.opId]);
    relayCalls.length = 0;
    relayImpl = null;
    expect(await current.queue.flushTaskQueue()).toBe(1);
    expect(relayCalls.map((c) => (c.params as { op: { opId: string } }).op.opId)).toEqual([sent!.opId]);
    expect(fs.readdirSync(QUEUE_DIR)).toEqual([]);
  });

  it('a write waiting behind its task\'s create is on disk too, after it', async () => {
    current = await load(true);
    relayImpl = (() => new Promise(() => {})) as never;
    void current.queue.dispatchTaskOp(inputs.create);
    void current.queue.dispatchTaskOp(inputs.update);
    current.taskDb.closeDb();
    current = await load(true);
    expect((await current.queue.listQueuedOps()).map((o) => o.type)).toEqual(['create', 'update']);
  });

  it('an op the disk refuses is still sent', async () => {
    current = await load(true);
    await fsp.mkdir(path.dirname(QUEUE_DIR), { recursive: true });
    await fsp.writeFile(QUEUE_DIR, 'a file where the queue folder goes');
    await current.queue.dispatchTaskOp(inputs.create);
    expect(relayCalls).toHaveLength(1);
  });
});

// ── PRIMARY side: the RPC entry point (payload validation) ──────────────────

describe('server.tasks.apply relay handler', () => {
  async function relay(params: unknown): Promise<Record<string, unknown>> {
    const { handleSessionControlRelay } = await import('../../src/core/sessions/session-controls.js');
    return await handleSessionControlRelay('server.tasks.apply', '__server__', params) as
      unknown as Record<string, unknown>;
  }

  it('applies a valid op and returns { applied, reason, opId }', async () => {
    current = await load(false);
    const { tm } = current;

    const out = await relay({ op: { opId: 'rpc-1', type: 'create', at: new Date().toISOString(), task: snapshot() } });
    expect(out.ok).toBe(true);
    expect(out.result).toMatchObject({ applied: true, reason: 'created', opId: 'rpc-1' });
    expect((await tm.getTask('op-task-1')).title).toBe('from the phone');
  });

  it('rejects a malformed op with a bad_request errorKind (never throws)', async () => {
    current = await load(false);

    // Missing opId.
    expect(await relay({ op: { type: 'create', task: snapshot() } }))
      .toMatchObject({ ok: false, errorKind: 'bad_request' });
    // Unknown type.
    expect(await relay({ op: { opId: 'x', type: 'frobnicate', task: snapshot() } }))
      .toMatchObject({ ok: false, errorKind: 'bad_request' });
    // create without a task.
    expect(await relay({ op: { opId: 'x', type: 'create' } }))
      .toMatchObject({ ok: false, errorKind: 'bad_request' });
    // delete without an id.
    expect(await relay({ op: { opId: 'x', type: 'delete' } }))
      .toMatchObject({ ok: false, errorKind: 'bad_request' });
    // No updated_at → the LWW clock is missing, which could clobber a newer row.
    expect(await relay({ op: { opId: 'x', type: 'update', task: { ...snapshot(), updated_at: undefined } } }))
      .toMatchObject({ ok: false, errorKind: 'bad_request' });
  });

  it('rejects an oversized op instead of relaying it', async () => {
    current = await load(false);
    const huge = await relay({
      op: {
        opId: 'big-1', type: 'create',
        task: snapshot({ description: 'x'.repeat(300 * 1024) }),
      },
    });
    expect(huge).toMatchObject({ ok: false, errorKind: 'bad_request' });
    expect(String(huge.error)).toMatch(/too large/i);
  });

  it('an OLD primary (unknown action) answers the needs_upgrade ladder verbatim', async () => {
    current = await load(false);
    const { handleSessionControlRelay } = await import('../../src/core/sessions/session-controls.js');
    const out = await handleSessionControlRelay('server.tasks.apply.v99', '__server__', {});
    expect(out.ok).toBe(false);
    // classifyRelayReply keys off exactly this prefix → 'needs_upgrade'.
    expect(String((out as { error: string }).error)).toMatch(/^Unknown control action/);
  });
});

// ── Drain triggers ──────────────────────────────────────────────────────────

describe('startTaskQueueFlush drain triggers', () => {
  it('drains the queue when the primary bridge reconnects (no 60s wait)', async () => {
    current = await load(true);
    const { queue } = current;

    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    await queue.dispatchTaskOp({ type: 'create', task: snapshot({ id: 'reconnect-1' }) as never });
    expect(await queue.queuedTaskOpCount()).toBe(1);

    const handle = queue.startTaskQueueFlush();
    try {
      // The hook registration is async (dynamic import of the transport module).
      await vi.waitFor(() => {
        expect(typeof bridgeConnectedHandler).toBe('function');
      }, { timeout: 10_000, interval: 25 });

      relayReply = { ok: true, result: { applied: true, reason: 'created' } };
      bridgeConnectedHandler?.();
      await vi.waitFor(async () => {
        expect(await queue.queuedTaskOpCount()).toBe(0);
      }, { timeout: 10_000, interval: 25 });
    } finally {
      handle.stop();
    }
    // stop() unhooks so a stopped server can't be re-entered by a late redial.
    expect(bridgeConnectedHandler).toBeNull();
  });

  it('sends what the last process left at once, with no reconnect and no 60s wait', async () => {
    current = await load(true);
    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    await current.queue.dispatchTaskOp({ type: 'create', task: snapshot({ id: 'left-1' }) as never });
    current.taskDb.closeDb();
    current = await load(true);
    const { queue } = current;
    relayReply = { ok: true, result: { applied: true, reason: 'created' } };
    const handle = queue.startTaskQueueFlush();
    try {
      await vi.waitFor(async () => expect(await queue.queuedTaskOpCount()).toBe(0), { timeout: 10_000, interval: 25 });
    } finally {
      handle.stop();
    }
  });

  it('needs_upgrade keeps the queued copy and writes the legacy file exactly ONCE', async () => {
    current = await load(true);
    const { queue } = current;
    relayReply = { ok: false, failure: { kind: 'needs_upgrade', message: 'Unknown control action' } };

    await queue.dispatchTaskOp({ type: 'create', task: snapshot({ id: 'skew-1' }) as never });
    const legacy = await listJson(OUTBOX_DIR);
    expect(legacy.length).toBe(1);
    const firstWrite = (await fsp.stat(path.join(OUTBOX_DIR, legacy[0]))).mtimeMs;

    // Repeated sweeps against the same old primary must NOT re-touch the
    // git-tracked file (that churn is exactly what Phase 4 removes).
    await new Promise((r) => setTimeout(r, 10));
    await queue.flushTaskQueue();
    await queue.flushTaskQueue();
    expect(await listJson(OUTBOX_DIR)).toEqual(legacy);
    expect((await fsp.stat(path.join(OUTBOX_DIR, legacy[0]))).mtimeMs).toBe(firstWrite);
    // The queued copy survives — it is what converges once the Mac upgrades.
    expect(await queue.queuedTaskOpCount()).toBe(1);

    // Mac upgraded: the very next sweep applies it and clears the queue.
    relayReply = { ok: true, result: { applied: true, reason: 'created' } };
    expect(await queue.flushTaskQueue()).toBe(1);
    expect(await queue.queuedTaskOpCount()).toBe(0);
  });
});

// ── Scoped update ops (touched / append / order) — write-parity 2026-08 ─────

describe('applyTaskOp: scoped updates (touched)', () => {
  it('a touched-scoped op applies ONLY the named fields — untouched blobs survive', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'primary truth', source: 'local' });
    await tm.updateDescription(task.id, 'primary description');
    await tm.updateNote(task.id, 'primary note');
    const row = await tm.getTask(task.id);

    // A replica title edit: the replica row is projection-blind (description/
    // note are ''), and its snapshot says so — but touched scopes the patch.
    const freshAt = new Date(Date.parse(row.updated_at) + 60_000).toISOString();
    expect(await outbox.applyTaskOp({
      opId: 'sc-1', type: 'update', at: freshAt, touched: ['title'],
      task: { ...row, title: 'phone title', description: '', note: '', summary: '', updated_at: freshAt } as never,
    })).toEqual({ applied: true, reason: 'updated' });
    const after = await tm.getTask(task.id);
    expect(after.title).toBe('phone title');
    expect(after.description).toBe('primary description');
    expect(after.note).toBe('primary note');
  });

  it('a touched field ABSENT from the snapshot is an explicit clear (unpin case)', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'pinned one', source: 'local' });
    await tm.togglePin(task.id);
    const row = await tm.getTask(task.id);
    expect(row.pinned).toBe(true);

    const freshAt = new Date(Date.parse(row.updated_at) + 60_000).toISOString();
    const { pinned: _p, pin_order: _o, focus_tier: _f, ...unpinned } = row as Record<string, unknown>;
    expect(await outbox.applyTaskOp({
      opId: 'sc-2', type: 'update', at: freshAt,
      touched: ['pinned', 'pin_order', 'focus_tier'],
      task: { ...unpinned, pinned: false, updated_at: freshAt } as never,
    })).toEqual({ applied: true, reason: 'updated' });
    const after = await tm.getTask(task.id);
    expect(after.pinned).toBe(false);
    expect(after.pin_order).toBeUndefined();
    expect(after.focus_tier).toBeUndefined();
  });

  it('LEGACY op (no touched): empty note/description are skipped, summary never applies', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'legacy target', source: 'local' });
    await tm.updateDescription(task.id, 'real description');
    await tm.updateNote(task.id, 'real note');
    await tm.updateSummary(task.id, 'full summary the projection would truncate');
    const row = await tm.getTask(task.id);

    const freshAt = new Date(Date.parse(row.updated_at) + 60_000).toISOString();
    expect(await outbox.applyTaskOp({
      opId: 'lg-1', type: 'update', at: freshAt,
      task: {
        ...row, title: 'legacy rename', updated_at: freshAt,
        description: '', note: '', summary: 'truncated…',
      } as never,
    })).toEqual({ applied: true, reason: 'updated' });
    const after = await tm.getTask(task.id);
    expect(after.title).toBe('legacy rename');
    expect(after.description).toBe('real description');   // '' skipped
    expect(after.note).toBe('real note');                  // '' skipped
    expect(after.summary).toBe('full summary the projection would truncate'); // never applied
  });

  it('append.note concatenates onto the PRIMARY note instead of replacing it', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'note target', source: 'local' });
    await tm.updateNote(task.id, 'existing primary note');
    const row = await tm.getTask(task.id);

    const freshAt = new Date(Date.parse(row.updated_at) + 60_000).toISOString();
    expect(await outbox.applyTaskOp({
      opId: 'ap-1', type: 'update', at: freshAt, touched: ['note'],
      append: { note: 'appended from the phone' },
      task: { ...row, note: 'appended from the phone', updated_at: freshAt } as never,
    })).toEqual({ applied: true, reason: 'updated' });
    expect((await tm.getTask(task.id)).note).toMatch(/^existing primary note\n\n## Kept Entries\n### \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\nappended from the phone$/);
  });

  it('a touched human reopen un-completes a terminal primary row', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'done one', source: 'local' });
    await tm.completeTask(task.id);
    const row = await tm.getTask(task.id);
    expect(row.phase).toBe('COMPLETE');

    const freshAt = new Date(Date.parse(row.updated_at) + 60_000).toISOString();
    expect(await outbox.applyTaskOp({
      opId: 'ro-1', type: 'update', at: freshAt, touched: ['status', 'phase'],
      task: { ...row, status: 'todo', phase: 'TODO', completed_at: undefined, updated_at: freshAt } as never,
    })).toEqual({ applied: true, reason: 'updated' });
    const after = await tm.getTask(task.id);
    expect(after.phase).toBe('TODO');
    expect(after.status).toBe('todo');
  });

  it('a project move mints the registry row (same as create)', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'mover', source: 'local' });
    const row = await tm.getTask(task.id);
    const freshAt = new Date(Date.parse(row.updated_at) + 60_000).toISOString();
    expect(await outbox.applyTaskOp({
      opId: 'pm-1', type: 'update', at: freshAt, touched: ['project'],
      task: { ...row, project: 'BrandNewProject', updated_at: freshAt } as never,
    })).toEqual({ applied: true, reason: 'updated' });
    expect((await tm.getTask(task.id)).project).toBe('BrandNewProject');
    expect(await tm.getProjectRecord('brandnewproject')).toMatchObject({ name: 'BrandNewProject' });
  });

  it('depends_on rides a touched op through cycle validation', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task: a } = await tm.addTask({ title: 'dep A', source: 'local' });
    const { task: b } = await tm.addTask({ title: 'dep B', source: 'local' });
    const rowA = await tm.getTask(a.id);
    const freshAt = new Date(Date.parse(rowA.updated_at) + 60_000).toISOString();
    expect(await outbox.applyTaskOp({
      opId: 'dp-1', type: 'update', at: freshAt, touched: ['depends_on'],
      task: { ...rowA, depends_on: [b.id], updated_at: freshAt } as never,
    })).toEqual({ applied: true, reason: 'updated' });
    expect((await tm.getTask(a.id)).depends_on).toEqual([b.id]);

    // A self-cycle is refused by validation but still CONSUMES the op.
    const rowB = await tm.getTask(b.id);
    const at2 = new Date(Date.parse(rowB.updated_at) + 60_000).toISOString();
    await outbox.applyTaskOp({
      opId: 'dp-2', type: 'update', at: at2, touched: ['depends_on'],
      task: { ...rowB, depends_on: [a.id], updated_at: at2 } as never, // b→a while a→b = cycle
    });
    expect((await tm.getTask(b.id)).depends_on).toBeUndefined();
  });
});

// ── depends_on: a validation refusal vs an INFRASTRUCTURE failure ───────────
//
// These two must not share a fate. The depends_on write is the one field
// applyTaskOp routes back through updateTask (for existence + cycle checks), so
// it is the one field whose failure can be misread. An unconditional catch there
// relabelled a write-lock timeout / EIO as "validation rejected", dropped the
// field, and then let the fall-through updateTaskRaw report `applied: true` —
// which stood BOTH safety layers down at once:
//
//   1. PRIMARY: rememberOpId() ran, so a re-delivery of the same opId is
//      refused as a replay for the whole 500-op window.
//   2. REPLICA: task-queue's dispatch returns early WITHOUT enqueue() on a
//      truthy outcome, so no copy was ever banked.
//
// Nobody held the user's dependency edit, and there was no error to act on. The
// (a) test below pins the primary half (the op must NOT be consumed) and the
// replica half (a primary 5xx must be queued, not dropped as a refusal); (b)
// pins that a genuine validation refusal still consumes the op, because a retry
// would be refused identically forever.
describe('applyTaskOp: depends_on failure is classified, not swallowed', () => {
  it('(a) an INFRA failure propagates — the op is NOT consumed and a retry lands the edge', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task: a } = await tm.addTask({ title: 'infra A', source: 'local' });
    const { task: b } = await tm.addTask({ title: 'infra B', source: 'local' });
    const rowA = await tm.getTask(a.id);
    const freshAt = new Date(Date.parse(rowA.updated_at) + 60_000).toISOString();
    const op = {
      opId: 'infra-1', type: 'update' as const, at: freshAt, touched: ['depends_on'],
      task: { ...rowA, depends_on: [b.id], updated_at: freshAt } as never,
    };

    // Spy on the REAL task-manager singleton, never a vi.mock module factory:
    // task-outbox reaches it through `await import('./task-manager.js')`, which
    // a factory does not reliably rebind (see 751a8f3f — the miss is silent).
    const spy = vi.spyOn(tm, 'updateTask').mockRejectedValueOnce(new Error('withWriteLock timeout'));
    try {
      await expect(outbox.applyTaskOp(op)).rejects.toThrow(/withWriteLock timeout/);
    } finally {
      spy.mockRestore();
    }
    // The edge did not land, and — the part that used to lose data — the op was
    // never marked consumed, so the SAME op still applies on a retry.
    expect((await tm.getTask(a.id)).depends_on).toBeUndefined();
    expect(await outbox.applyTaskOp(op)).toEqual({ applied: true, reason: 'updated' });
    expect((await tm.getTask(a.id)).depends_on).toEqual([b.id]);
  });

  it('(a2) REPLICA half: a primary 5xx is banked for retry, not dropped as a refusal', async () => {
    current = await load(true);
    const { queue } = current;

    // What the relay actually reports when applyTaskOp throws: errorKind
    // 'internal' → status 500. Classifying that as a domain refusal would drop
    // the op and re-open the loss from the other end.
    relayReply = {
      ok: false,
      failure: { kind: 'error', status: 500, code: 'internal', message: 'withWriteLock timeout' },
    };
    await queue.dispatchTaskOp({ type: 'update', task: snapshot({ id: 'infra-op-1' }) as never });
    expect(await queue.queuedTaskOpCount()).toBe(1);

    // …and it converges once the primary recovers.
    relayReply = { ok: true, result: { applied: true, reason: 'updated' } };
    expect(await queue.flushTaskQueue()).toBe(1);
    expect(await queue.queuedTaskOpCount()).toBe(0);

    // Contrast: a 4xx refusal is still dropped (a retry is refused identically).
    relayReply = {
      ok: false,
      failure: { kind: 'error', status: 400, code: 'bad_request', message: 'op too large' },
    };
    await queue.dispatchTaskOp({ type: 'update', task: snapshot({ id: 'refused-1' }) as never });
    expect(await queue.queuedTaskOpCount()).toBe(0);
  });

  it('(b) a VALIDATION refusal consumes the op — other fields apply, a replay is refused', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    // Real cycle: A depends on B, then the op asks for B → A.
    const { task: a } = await tm.addTask({ title: 'cycle A', source: 'local' });
    const { task: b } = await tm.addTask({ title: 'cycle B', source: 'local' });
    await tm.updateTask(a.id, { set_depends_on: [b.id] });

    const rowB = await tm.getTask(b.id);
    const freshAt = new Date(Date.parse(rowB.updated_at) + 60_000).toISOString();
    const op = {
      opId: 'cyc-1', type: 'update' as const, at: freshAt, touched: ['depends_on', 'title'],
      task: { ...rowB, title: 'renamed anyway', depends_on: [a.id], updated_at: freshAt } as never,
    };

    expect(await outbox.applyTaskOp(op)).toEqual({ applied: true, reason: 'updated' });
    const after = await tm.getTask(b.id);
    expect(after.depends_on).toBeUndefined();      // the cycle was refused
    expect(after.title).toBe('renamed anyway');    // the rest of the op still landed
    // Consumed: replaying it changes nothing (a retry would be refused too).
    expect(await outbox.applyTaskOp(op)).toEqual({ applied: false, reason: 'replay' });
    expect((await tm.getTask(b.id)).depends_on).toBeUndefined();
  });

  it('(b2) a non-existent dependency target is a validation refusal too, not an infra error', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'dangling dep', source: 'local' });
    const row = await tm.getTask(task.id);
    const freshAt = new Date(Date.parse(row.updated_at) + 60_000).toISOString();
    // Must not throw: the target id will never exist, so retrying forever is
    // pointless — consume the op and keep the rest of the edit.
    expect(await outbox.applyTaskOp({
      opId: 'dangle-1', type: 'update', at: freshAt, touched: ['depends_on', 'title'],
      task: { ...row, title: 'renamed', depends_on: ['no-such-task-9999'], updated_at: freshAt } as never,
    })).toEqual({ applied: true, reason: 'updated' });
    const after = await tm.getTask(task.id);
    expect(after.depends_on).toBeUndefined();
    expect(after.title).toBe('renamed');
  });
});

describe('applyTaskOp: order ops', () => {
  it('reorder permutes a project group; reorder-pins rewrites pin_order', async () => {
    current = await load(false);
    const { outbox, tm } = current;

    const t1 = (await tm.addTask({ title: 'r1', source: 'local' })).task;
    const t2 = (await tm.addTask({ title: 'r2', source: 'local' })).task;
    const t3 = (await tm.addTask({ title: 'r3', source: 'local' })).task;

    expect(await outbox.applyTaskOp({
      opId: 'or-1', type: 'reorder', at: new Date().toISOString(),
      project: '', taskIds: [t3.id, t1.id, t2.id],
    })).toEqual({ applied: true, reason: 'reordered' });
    // An older replica's '' names the Inbox, whose tasks now say `Inbox` (inbox-project.ts).
    const inbox = (await tm.listTasks()).filter((t) => t.project === 'Inbox').map((t) => t.id);
    expect(inbox).toEqual([t3.id, t1.id, t2.id]);
    expect(await outbox.applyTaskOp({
      opId: 'or-1b', type: 'reorder', at: new Date().toISOString(),
      project: 'Inbox', taskIds: [t2.id, t3.id, t1.id],
    })).toEqual({ applied: true, reason: 'reordered' });
    expect((await tm.listTasks()).filter((t) => t.project === 'Inbox').map((t) => t.id)).toEqual([t2.id, t3.id, t1.id]);

    await tm.togglePin(t1.id);
    await tm.togglePin(t2.id);
    expect(await outbox.applyTaskOp({
      opId: 'or-2', type: 'reorder-pins', at: new Date().toISOString(),
      taskIds: [t2.id, t1.id],
    })).toEqual({ applied: true, reason: 'reordered' });
    const pinned = await tm.getPinnedTasks();
    expect(pinned.map((t) => t.id)).toEqual([t2.id, t1.id]);
  });

  it('relay handler validates order ops (shape + project required for reorder)', async () => {
    current = await load(false);
    const { handleSessionControlRelay } = await import('../../src/core/sessions/session-controls.js');
    const relay = async (op: unknown) =>
      await handleSessionControlRelay('server.tasks.apply', '__server__', { op }) as Record<string, unknown>;

    expect(await relay({ opId: 'x', type: 'reorder', taskIds: [] }))
      .toMatchObject({ ok: false, errorKind: 'bad_request' });
    expect(await relay({ opId: 'x', type: 'reorder', taskIds: ['a'] })) // no project
      .toMatchObject({ ok: false, errorKind: 'bad_request' });
    expect(await relay({ opId: 'x', type: 'reorder-pins', taskIds: [42] }))
      .toMatchObject({ ok: false, errorKind: 'bad_request' });
    const ok = await relay({ opId: 'ok-1', type: 'reorder', project: '', taskIds: ['nope'] });
    expect(ok.ok).toBe(true); // unknown ids self-heal to a no-op, still consumed
  });
});

describe('dispatchTaskOp: order ops and the legacy lane', () => {
  it('order ops queue on bridge_offline but NEVER write the legacy git outbox on needs_upgrade', async () => {
    current = await load(true);
    const { queue } = current;

    relayReply = { ok: false, failure: { kind: 'needs_upgrade', message: 'Unknown control action' } };
    await queue.dispatchTaskOp({ type: 'reorder', project: '', taskIds: ['a', 'b'] });
    expect(await queue.queuedTaskOpCount()).toBe(1);
    expect(await listJson(OUTBOX_DIR)).toEqual([]); // an old primary can't parse it

    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    await queue.dispatchTaskOp({ type: 'reorder-pins', taskIds: ['a'] });
    expect(await queue.queuedTaskOpCount()).toBe(2);
  });

  // The Mac takes an order by arrival, so an older one a restart or an outage left must never come last.
  const orders = () => relayCalls.map((c) => (c.params as { op: { taskIds: string[] } }).op.taskIds);
  const away: RelayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
  const back: RelayReply = { ok: true, result: { applied: true, reason: 'reordered' } };
  const project = (name: string, taskIds: string[]) => ({ type: 'reorder' as const, project: name, taskIds });
  const pins = (taskIds: string[]) => ({ type: 'reorder-pins' as const, taskIds });
  /** The queue as the last process left it, read by a new one. */
  async function leftBehind(...ops: Array<ReturnType<typeof project> | ReturnType<typeof pins>>): Promise<Modules['queue']> {
    current = await load(true);
    relayReply = away;
    for (const op of ops) await current.queue.dispatchTaskOp(op);
    current.taskDb.closeDb();
    current = await load(true);
    relayCalls.length = 0;
    relayReply = back;
    return current.queue;
  }
  const settled = (queue: Modules['queue'], sent: number) => vi.waitFor(async () => {
    expect(relayCalls).toHaveLength(sent);
    expect(await queue.queuedTaskOpCount()).toBe(0);
  }, { timeout: 10_000, interval: 10 });

  it.each([
    ['a project', project('Acme', ['ba', 'ab']), project('Acme', ['ab', 'ba'])],
    ['a project spelled another way', project('Acme', ['ba', 'ab']), project('ACME', ['ab', 'ba'])],
    ['the Inbox under its two names', project('', ['ba', 'ab']), project('Inbox', ['ab', 'ba'])],
    ['the pins, with a task more', pins(['ba', 'ab']), pins(['ab', 'c', 'ba'])],
  ])('a new order of %s replaces the older one left in the queue', async (_what, older, newer) => {
    const queue = await leftBehind(older);
    await queue.dispatchTaskOp(newer);
    await queue.flushTaskQueue();
    await settled(queue, 1);
    expect(orders()).toEqual([newer.taskIds]);
  });

  it('an older order naming a task the new one does not is sent first, not dropped', async () => {
    const queue = await leftBehind(project('Acme', ['c', 'ba', 'ab']));
    await queue.dispatchTaskOp(project('Acme', ['ab', 'ba']));
    await settled(queue, 2);
    expect(orders()).toEqual([['c', 'ba', 'ab'], ['ab', 'ba']]);
  });

  it('an order of another project, or of the pins, is not replaced', async () => {
    const queue = await leftBehind(project('Globex', ['x']), pins(['x']));
    await queue.dispatchTaskOp(project('Acme', ['x', 'y']));
    await settled(queue, 3);
    expect(orders()).toEqual([['x', 'y'], ['x'], ['x']]);
  });

  it('an order made while an older one waits for the Mac goes after it, also when that one fails', async () => {
    current = await load(true);
    const { queue } = current;
    let fail: (r: RelayReply) => void = () => {};
    relayImpl = (() => (relayCalls.length === 1 ? new Promise<RelayReply>((r) => { fail = r; }) : back)) as never;
    const older = queue.dispatchTaskOp(project('Acme', ['ba', 'ab']));
    const newer = queue.dispatchTaskOp(project('Acme', ['ab', 'ba']));
    await vi.waitFor(() => expect(relayCalls).toHaveLength(1), { timeout: 10_000, interval: 10 });
    fail(away);
    await Promise.all([older, newer]);
    await queue.flushTaskQueue();
    await settled(queue, 2);
    expect(orders()).toEqual([['ba', 'ab'], ['ab', 'ba']]);
  });

  it('an order made while a sweep sends an older one goes after it', async () => {
    const queue = await leftBehind(project('Acme', ['ba', 'ab']));
    let answer: (r: RelayReply) => void = () => {};
    relayImpl = (() => (relayCalls.length === 1 ? new Promise<RelayReply>((r) => { answer = r; }) : back)) as never;
    const sweep = queue.flushTaskQueue();
    await vi.waitFor(() => expect(relayCalls).toHaveLength(1), { timeout: 10_000, interval: 10 });
    await queue.dispatchTaskOp(project('Acme', ['ab', 'ba']));
    // Not on the wire beside the older one.
    expect(orders()).toEqual([['ba', 'ab']]);
    answer(back);
    await sweep;
    await settled(queue, 2);
    expect(orders()).toEqual([['ba', 'ab'], ['ab', 'ba']]);
  });

  it('update dispatch carries touched + append through to the relay payload', async () => {
    current = await load(true);
    const { queue } = current;

    await queue.dispatchTaskOp({
      type: 'update', task: snapshot() as never,
      touched: ['note'], append: { note: 'appended entry' },
    });
    const sent = (relayCalls[0].params as { op: Record<string, unknown> }).op;
    expect(sent.touched).toEqual(['note']);
    expect(sent.append).toEqual({ note: 'appended entry' });
  });
});

describe('delete tombstones + projection-import guards', () => {
  it('a dispatched delete leaves a tombstone that blocks the projection echo', async () => {
    current = await load(true);
    const { queue } = current;

    relayReply = { ok: true, result: { applied: true, reason: 'deleted' } };
    await queue.dispatchTaskOp({ type: 'delete', id: 'tomb-1' });
    expect(queue.hasDeleteTombstone('tomb-1')).toBe(true);
    expect(queue.hasDeleteTombstone('someone-else')).toBe(false);
  });

  it('importProjectionOnCloud skips rows with a QUEUED op and tombstoned deletes', async () => {
    current = await load(true);
    const { queue, outbox, tm, taskDb } = current;

    // Local replica edit banked while offline (queued op) + a local delete.
    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    const { task: edited } = await tm.addTask({ title: 'replica edit', source: 'local' });
    await tm.updateTask(edited.id, { title: 'replica newer title' });
    await queue.dispatchTaskOp({ type: 'update', task: await tm.getTask(edited.id) });
    await queue.dispatchTaskOp({ type: 'delete', id: 'deleted-on-replica' });

    // A projection frame built BEFORE those local writes arrives late.
    const staleAt = new Date(Date.now() + 60_000).toISOString(); // newer clock — would win LWW without the guard
    const projection = {
      version: 2, exportedAt: new Date().toISOString(),
      tasks: [
        { id: edited.id, title: 'stale echo title', status: 'todo', phase: 'TODO', priority: 'none', project: '', created_at: staleAt, updated_at: staleAt },
        { id: 'deleted-on-replica', title: 'zombie', status: 'todo', phase: 'TODO', priority: 'none', project: '', created_at: staleAt, updated_at: staleAt },
      ],
    };
    const { writeProjectionCache } = await import('../../src/core/projection-cache.js');
    await writeProjectionCache('tasks', projection);
    await outbox.importProjectionOnCloud();

    expect((await tm.getTask(edited.id)).title).toBe('replica newer title'); // queued-op guard
    await expect(tm.getTask('deleted-on-replica')).rejects.toThrow(/No task found/); // tombstone
    void taskDb;
  });

  it('the projection import adopts the custom-tier registry', async () => {
    current = await load(true);
    const { outbox, tm } = current;

    const projection = {
      version: 2, exportedAt: new Date().toISOString(), tasks: [],
      custom_tiers: [{ id: 'ct_abc12345', label: 'Deep Work' }],
    };
    const { writeProjectionCache } = await import('../../src/core/projection-cache.js');
    await writeProjectionCache('tasks', projection);
    await outbox.importProjectionOnCloud();
    expect(await tm.getCustomTiers()).toEqual([{ id: 'ct_abc12345', label: 'Deep Work' }]);
  });

  it('the projection import removes a primary-deleted row (guarded: never a fresh or pending one)', async () => {
    current = await load(true);
    const { queue, outbox, tm } = current;

    // Three replica rows: one stale (primary deleted it), one with a queued op,
    // one fresh. Backdate the stale + queued rows so only the guards differ.
    const old = new Date(Date.now() - 60 * 60_000).toISOString();
    await tm.addTasksBulk([
      { id: 'gone-on-mac', title: 'deleted on the Mac', status: 'todo', phase: 'TODO', priority: 'none', project: '', source: 'local', session_ids: [], description: '', summary: '', note: '', created_at: old, updated_at: old } as never,
      { id: 'queued-edit', title: 'has a banked op', status: 'todo', phase: 'TODO', priority: 'none', project: '', source: 'local', session_ids: [], description: '', summary: '', note: '', created_at: old, updated_at: old } as never,
    ]);
    const { task: fresh } = await tm.addTask({ title: 'fresh replica create', source: 'local' });
    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    await queue.dispatchTaskOp({ type: 'update', task: await tm.getTask('queued-edit') });

    // Projection built now, WITHOUT any of the three rows.
    const { writeProjectionCache } = await import('../../src/core/projection-cache.js');
    await writeProjectionCache('tasks', { version: 2, exportedAt: new Date().toISOString(), tasks: [] });
    await outbox.importProjectionOnCloud();

    await expect(tm.getTask('gone-on-mac')).rejects.toThrow(/No task found/); // reconciled away
    expect((await tm.getTask('queued-edit')).title).toBe('has a banked op');  // pending-op guard
    expect((await tm.getTask(fresh.id)).title).toBe('fresh replica create');  // safety window
  });

  it('the projection import adopts the primary row ORDER (skipped after a local reorder)', async () => {
    current = await load(true);
    const { queue, outbox, tm } = current;

    const t1 = (await tm.addTask({ title: 'o1', source: 'local' })).task;
    const t2 = (await tm.addTask({ title: 'o2', source: 'local' })).task;
    const now = new Date(Date.now() - 60_000).toISOString(); // older than local rows → upserts skip
    const mkRow = (id: string, title: string) => ({
      id, title, status: 'todo', phase: 'TODO', priority: 'none', project: '',
      created_at: now, updated_at: now,
    });
    const { writeProjectionCache } = await import('../../src/core/projection-cache.js');

    // Primary says t2 before t1 → replica store aligns.
    await writeProjectionCache('tasks', {
      version: 2, exportedAt: new Date().toISOString(), tasks: [mkRow(t2.id, 'o2'), mkRow(t1.id, 'o1')],
    });
    await outbox.importProjectionOnCloud();
    expect((await tm.listTasks()).map((t) => t.id)).toEqual([t2.id, t1.id]);

    // Replica-side reorder → a late stale projection must NOT re-impose its order.
    relayReply = { ok: false, failure: { kind: 'bridge_offline', message: 'down' } };
    await queue.dispatchTaskOp({ type: 'reorder', project: '', taskIds: [t1.id, t2.id] });
    await tm.reorderTasks('', [t1.id, t2.id]);
    await writeProjectionCache('tasks', {
      version: 2, exportedAt: new Date().toISOString(), tasks: [mkRow(t2.id, 'o2'), mkRow(t1.id, 'o1')],
    });
    await outbox.importProjectionOnCloud();
    expect((await tm.listTasks()).map((t) => t.id)).toEqual([t1.id, t2.id]); // local order kept
  });
});

describe('server.tasks.get (full-row readback relay, primary side)', () => {
  it('answers the full task row; 404s an unknown id', async () => {
    current = await load(false);
    const { tm } = current;
    const { handleSessionControlRelay } = await import('../../src/core/sessions/session-controls.js');

    const { task } = await tm.addTask({ title: 'readback target', source: 'local' });
    await tm.updateDescription(task.id, 'full primary description');

    const ok = await handleSessionControlRelay('server.tasks.get', '__server__', { id: task.id });
    expect(ok.ok).toBe(true);
    const row = (ok as { result: { task: Record<string, unknown> } }).result.task;
    expect(row.id).toBe(task.id);
    expect(row.description).toBe('full primary description');

    const missing = await handleSessionControlRelay('server.tasks.get', '__server__', { id: 'nope-1234' });
    expect(missing).toMatchObject({ ok: false, errorKind: 'not_found' });
  });
});

// WP13 review: a live op on its way to the Mac holds its task's base the way a queued
// op does. Before, a copy round that landed while the op was in flight took the Mac's
// row from before the write as the base, and the next write here read as a second
// writer on the Mac (a false conflict letter).
describe('a live op on its way holds its task\'s base against a copy round (WP13)', () => {
  const iso = (ms: number): string => new Date(ms).toISOString();

  it.each([
    ['the Mac applies it', { ok: true, result: { applied: true, reason: 'updated' } }],
    ['it is queued', { ok: false, failure: { kind: 'bridge_offline', message: 'down' } }],
  ] as const)('until %s', async (_until, reply) => {
    current = await load(true);
    const { queue } = current;
    const store = await import('../../src/core/replication/task-replica-store.js');
    const bases = await import('../../src/core/companion-bases.js');
    try {
      const mac = snapshot({ id: 'inflight-1', title: 'Mac title', updated_at: iso(1_000) });
      // The copy took the Mac's row: the base of the next write here.
      expect(await store.replicaPut({ kind: 'tasks', rows: [mac] })).toMatchObject({ ok: true, stored: 1, held: 0 });
      const written = { ...mac, title: 'Phone title', updated_at: iso(2_000), field_at: { title: iso(2_000) } };
      const fields = queue.companionFieldWrites(written as never, ['title']);
      expect(fields?.title).toMatchObject({ base: 'Mac title', value: 'Phone title' });

      // The relay answers only when the test says so: the op is on its way.
      const gate: { answer: ((r: RelayReply) => void) | null } = { answer: null };
      relayImpl = (() => new Promise<RelayReply>((resolve) => { gate.answer = resolve; })) as never;
      const sending = queue.dispatchTaskOp({ type: 'update', task: written as never, touched: ['title'], fields });
      for (let i = 0; i < 100 && !gate.answer; i++) await new Promise((r) => setTimeout(r, 5));
      expect(gate.answer).not.toBeNull();
      expect(queue.taskOpInFlight('inflight-1')).toBe(true);
      expect(queue.liveTaskOpsInFlight()).toBe(1);

      // A copy round lands meanwhile, with the Mac's row from before this write: the row
      // is held (as for a queued op), and so is the base, also when the round's put had
      // already chosen its rows before the write (noteKnownTaskRows itself).
      expect(await store.replicaPut({ kind: 'tasks', rows: [mac] })).toMatchObject({ ok: true, stored: 0, held: 1 });
      queue.noteKnownTaskRows([mac as never]);
      queue.forgetKnownTaskRows(['inflight-1']);

      gate.answer!(reply as RelayReply);
      await sending;
      expect(queue.taskOpInFlight('inflight-1')).toBe(false);
      expect(queue.liveTaskOpsInFlight()).toBe(0);

      // The next write here goes with this box's own last write as its base.
      const next = queue.companionFieldWrites({ ...written, title: 'Again', updated_at: iso(3_000), field_at: { title: iso(3_000) } } as never, ['title']);
      expect(next?.title).toMatchObject({ base: 'Phone title', value: 'Again' });
    } finally {
      bases._closeCompanionBasesForTesting();
    }
  });
});
