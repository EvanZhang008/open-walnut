/**
 * Tests for task-outbox.ts — two-way cloud⇄primary task sync over git-sync.
 *
 * CLOUD_MODE is a compile-time constant read at import, so the two sides are
 * exercised in separate describe blocks via vi.resetModules() + doMock with a
 * different CLOUD_MODE override, against the same tmp WALNUT_HOME.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createMockConstants } from '../helpers/mock-constants.js';

const tmpBase = path.join(os.tmpdir(), `walnut-outbox-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const constantsBase = createMockConstants('walnut-outbox');
// Pin all paths to ONE tmp home for both mode variants.
for (const [k, v] of Object.entries(constantsBase)) {
  if (typeof v === 'string' && v.includes('walnut-outbox')) {
    (constantsBase as Record<string, unknown>)[k] = v; // keep
  }
}

type Modules = {
  outbox: typeof import('../../src/core/task-outbox.js');
  tm: typeof import('../../src/core/task-manager.js');
  taskDb: typeof import('../../src/core/task-db.js');
  projection: typeof import('../../src/core/task-projection.js');
  recentTouch: typeof import('../../src/core/recent-task-touch.js');
};

async function loadWithCloudMode(cloud: boolean): Promise<Modules> {
  vi.resetModules();
  vi.doMock('../../src/constants.js', () => ({ ...constantsBase, CLOUD_MODE: cloud }));
  const outbox = await import('../../src/core/task-outbox.js');
  const tm = await import('../../src/core/task-manager.js');
  const taskDb = await import('../../src/core/task-db.js');
  const projection = await import('../../src/core/task-projection.js');
  const recentTouch = await import('../../src/core/recent-task-touch.js');
  return { outbox, tm, taskDb, projection, recentTouch };
}

async function wipeHome(mods?: Modules): Promise<void> {
  if (mods) {
    mods.taskDb.closeDb();
    mods.tm._resetForTesting();
  }
  await fsp.rm(constantsBase.WALNUT_HOME as string, { recursive: true, force: true });
  await fsp.mkdir(constantsBase.TASKS_DIR as string, { recursive: true });
}

let current: Modules | undefined;

beforeEach(async () => {
  await wipeHome(current);
});

afterEach(async () => {
  await wipeHome(current);
  current = undefined;
  vi.resetModules();
});

// ── Cloud side: recordTaskOp + importProjectionOnCloud ─────────────────────

describe('task-outbox: cloud side', () => {
  it('recordTaskOp drops one op file per mutation; primary-mode recordTaskOp is a no-op', async () => {
    current = await loadWithCloudMode(true);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'born on cloud', source: 'local' });
    await outbox.recordTaskOp({ type: 'create', task });
    await outbox.recordTaskOp({ type: 'update', task: { ...task, title: 'renamed' } });
    await outbox.recordTaskOp({ type: 'delete', id: task.id });

    const files = (await fsp.readdir(outbox.OUTBOX_DIR)).filter((f) => f.endsWith('.json')).sort();
    expect(files.length).toBe(3);
    const ops = await Promise.all(files.map(async (f) =>
      JSON.parse(await fsp.readFile(path.join(outbox.OUTBOX_DIR, f), 'utf-8'))));
    expect(ops.map((o) => o.type)).toEqual(['create', 'update', 'delete']);

    // Primary mode: no-op
    current = await loadWithCloudMode(false);
    await current.outbox.recordTaskOp({ type: 'delete', id: 'nope' });
    const after = (await fsp.readdir(current.outbox.OUTBOX_DIR)).filter((f) => f.endsWith('.json'));
    expect(after.length).toBe(3); // unchanged
  });

  it('importProjectionOnCloud upserts projection rows, never deletes, skips ids with pending ops', async () => {
    current = await loadWithCloudMode(true);
    const { outbox, tm, projection } = current;

    // A cloud-born task with a pending op — must NOT be clobbered by import.
    const { task: cloudTask } = await tm.addTask({ title: 'cloud pending', source: 'local' });
    await outbox.recordTaskOp({ type: 'update', task: cloudTask });

    const now = new Date().toISOString();
    await fsp.mkdir(path.dirname(projection.PROJECTION_FILE), { recursive: true });
    await fsp.writeFile(projection.PROJECTION_FILE, JSON.stringify({
      version: projection.PROJECTION_VERSION,
      exportedAt: now,
      tasks: [
        { id: 'mac-task-1', title: 'from mac', status: 'todo', phase: 'TODO', priority: 'none',
          project: 'Walnut', created_at: now, updated_at: now },
        // Same id as the cloud task but "newer" — must be skipped (pending op).
        { id: cloudTask.id, title: 'MAC CLOBBER', status: 'todo', phase: 'TODO', priority: 'none',
          project: '', created_at: now,
          updated_at: new Date(Date.now() + 60_000).toISOString() },
      ],
    }));

    const changed = await outbox.importProjectionOnCloud();
    expect(changed).toBe(1); // only mac-task-1

    const all = await tm.listTasks();
    expect(all.find((t) => t.id === 'mac-task-1')?.title).toBe('from mac');
    expect(all.find((t) => t.id === cloudTask.id)?.title).toBe('cloud pending'); // not clobbered

    // Unchanged mtime → cheap skip (returns 0 without re-reading).
    expect(await outbox.importProjectionOnCloud()).toBe(0);
  });

  // The delete-reconcile pass infers "the primary deleted it" from ABSENCE, so
  // it is only sound against a complete list. These two cases are a pair: the
  // same absent row must be deleted by a complete projection and survive a
  // truncated one, otherwise the exporter's byte budget would silently delete
  // live tasks on the replica instead of merely omitting them.
  async function seedAbsentRowAndImport(truncated: boolean): Promise<{ mods: Modules; id: string }> {
    const mods = await loadWithCloudMode(true);
    const { outbox, tm, projection } = mods;
    const { task: local } = await tm.addTask({ title: 'only on the replica', source: 'local' });
    // exportedAt comfortably past the row's write → clears IMPORT_DELETE_SAFETY_MS.
    await fsp.mkdir(path.dirname(projection.PROJECTION_FILE), { recursive: true });
    await fsp.writeFile(projection.PROJECTION_FILE, JSON.stringify({
      version: projection.PROJECTION_VERSION,
      exportedAt: new Date(Date.now() + 20 * 60_000).toISOString(),
      ...(truncated ? { truncated: true } : {}),
      tasks: [],
    }));
    await outbox.importProjectionOnCloud();
    return { mods, id: local.id };
  }

  it('a COMPLETE projection reconciles a primary-side delete (row absent → removed locally)', async () => {
    const { mods, id } = await seedAbsentRowAndImport(false);
    current = mods;
    expect((await mods.tm.listTasks()).some((t) => t.id === id)).toBe(false);
  });

  it('a TRUNCATED projection must NOT delete the rows its budget dropped', async () => {
    const { mods, id } = await seedAbsentRowAndImport(true);
    current = mods;
    expect((await mods.tm.listTasks()).some((t) => t.id === id)).toBe(true);
  });

  // Pin retirement (core/task-pin-retirement.ts) is the one primary write that
  // deliberately leaves `updated_at` alone — bumping 1,100 finished rows would
  // sort the junk it just retired to the top of every recency surface. The
  // `updated_at` LWW gate would therefore drop the unpin, and since a finished
  // task never gets another edit the replica would keep every retired pin
  // forever. These three cases pin the equal-clock branch that closes that hole
  // WITHOUT weakening LWW for anything else.
  async function seedPinnedReplicaRow(): Promise<{
    mods: Modules; id: string; updatedAt: string;
    writeProjection: (row: Record<string, unknown>) => Promise<void>;
  }> {
    const mods = await loadWithCloudMode(true);
    const { tm, projection } = mods;
    const { task } = await tm.addTask({ title: 'finished pin', source: 'local' });
    await tm.updateTaskRaw(task.id, {
      pinned: true, pin_order: 3, focus_tier: 'focus',
      phase: 'COMPLETE', status: 'done',
      completed_at: new Date(Date.now() - 9 * 86_400_000).toISOString(),
    });
    const row = (await tm.listTasks()).find((t) => t.id === task.id)!;
    const writeProjection = async (projected: Record<string, unknown>): Promise<void> => {
      await fsp.mkdir(path.dirname(projection.PROJECTION_FILE), { recursive: true });
      await fsp.writeFile(projection.PROJECTION_FILE, JSON.stringify({
        version: projection.PROJECTION_VERSION,
        exportedAt: new Date().toISOString(),
        // truncated: absence must not be read as a primary-side delete here —
        // this fixture ships exactly one row on purpose.
        truncated: true,
        tasks: [projected],
      }));
    };
    return { mods, id: task.id, updatedAt: row.updated_at, writeProjection };
  }

  it('applies a clock-silent primary unpin (pin retirement) at an EQUAL updated_at', async () => {
    const { mods, id, updatedAt, writeProjection } = await seedPinnedReplicaRow();
    current = mods;
    // Exactly what the primary exports after the sweep: same clock, no pin keys.
    await writeProjection({
      id, title: 'finished pin', status: 'done', phase: 'COMPLETE', priority: 'none',
      project: '', created_at: updatedAt, updated_at: updatedAt,
    });

    expect(await mods.outbox.importProjectionOnCloud()).toBe(1);
    const after = (await mods.tm.listTasks()).find((t) => t.id === id)!;
    expect(after.pinned).toBeFalsy();
    expect(after.pin_order).toBeUndefined();
    expect(after.focus_tier).toBeUndefined();
    // The pin-only patch must not move the replica's clock either — that is what
    // keeps the pass idempotent instead of ping-ponging with the next export.
    expect(after.updated_at).toBe(updatedAt);
  });

  it('does nothing when the clocks AND the pin state already agree', async () => {
    const { mods, id, updatedAt, writeProjection } = await seedPinnedReplicaRow();
    current = mods;
    await writeProjection({
      id, title: 'finished pin', status: 'done', phase: 'COMPLETE', priority: 'none',
      project: '', created_at: updatedAt, updated_at: updatedAt,
      pinned: true, pin_order: 3, focus_tier: 'focus',
    });

    expect(await mods.outbox.importProjectionOnCloud()).toBe(0);
    const after = (await mods.tm.listTasks()).find((t) => t.id === id)!;
    expect(after.pinned).toBe(true);
    expect(after.focus_tier).toBe('focus');
  });

  it('never reverts a replica-side pin edit that has not reached the primary yet', async () => {
    const { mods, id, updatedAt, writeProjection } = await seedPinnedReplicaRow();
    current = mods;
    // The replica unpinned by hand, which moves ITS clock forward (togglePin
    // stamps updated_at) — so the older projection still claiming the pin must
    // lose, and the equal-clock branch must not fire on a NEWER local row.
    const replicaClock = new Date(Date.parse(updatedAt) + 60_000).toISOString();
    await mods.tm.updateTaskRaw(id, {
      pinned: false, pin_order: null, focus_tier: null, updated_at: replicaClock,
    } as never);
    await writeProjection({
      id, title: 'finished pin', status: 'done', phase: 'COMPLETE', priority: 'none',
      project: '', created_at: updatedAt, updated_at: updatedAt,
      pinned: true, pin_order: 3, focus_tier: 'focus',
    });

    expect(await mods.outbox.importProjectionOnCloud()).toBe(0);
    const after = (await mods.tm.listTasks()).find((t) => t.id === id)!;
    expect(after.pinned).toBeFalsy();
    expect(after.updated_at).toBe(replicaClock);
  });

  // The session machine is the OTHER clock-silent primary writer: applySessionPhase
  // rides updateTaskRaw, which stamps phase_changed_at and leaves updated_at alone.
  // Every turn moves a task IN_PROGRESS ⇄ NEED_ACTION that way, and the LWW gate
  // dropped all of it — the replica showed each task's phase as of its last
  // clock-moving edit. 2026-10-03: a phone on the cloud read "handed back" on a
  // task whose session the user had just messaged and whose header read "Running".
  async function seedReplicaRowInPhase(
    phase: 'NEED_ACTION' | 'IN_PROGRESS' | 'WAITING' | 'COMPLETE',
  ): Promise<{
    mods: Modules; id: string; updatedAt: string;
    writeProjection: (row: Record<string, unknown>) => Promise<void>;
  }> {
    const mods = await loadWithCloudMode(true);
    const { tm, projection } = mods;
    const { task } = await tm.addTask({ title: 'session task', source: 'local' });
    // The raw path, like the primary: phase moves, the clock does not.
    const status = phase === 'COMPLETE' ? 'done' : phase === 'WAITING' ? 'todo' : 'in_progress';
    await tm.updateTaskRaw(task.id, {
      phase, status, unread: phase === 'NEED_ACTION',
      ...(phase === 'COMPLETE' ? { completed_at: new Date().toISOString() } : {}),
      ...(phase === 'WAITING' ? { wait_until: new Date(Date.now() + 86_400_000).toISOString() } : {}),
    } as never);
    const row = (await tm.listTasks()).find((t) => t.id === task.id)!;
    const writeProjection = async (projected: Record<string, unknown>): Promise<void> => {
      await fsp.mkdir(path.dirname(projection.PROJECTION_FILE), { recursive: true });
      await fsp.writeFile(projection.PROJECTION_FILE, JSON.stringify({
        version: projection.PROJECTION_VERSION,
        exportedAt: new Date().toISOString(),
        truncated: true,
        tasks: [projected],
      }));
    };
    return { mods, id: task.id, updatedAt: row.updated_at, writeProjection };
  }

  it('adopts a clock-silent primary phase change (a human sent the task more work) at an EQUAL updated_at', async () => {
    const { mods, id, updatedAt, writeProjection } = await seedReplicaRowInPhase('NEED_ACTION');
    current = mods;
    // What the primary exports after session:input: IN_PROGRESS, read, same clock.
    await writeProjection({
      id, title: 'session task', status: 'in_progress', phase: 'IN_PROGRESS', priority: 'none',
      project: '', created_at: updatedAt, updated_at: updatedAt,
    });

    expect(await mods.outbox.importProjectionOnCloud()).toBe(1);
    const after = (await mods.tm.listTasks()).find((t) => t.id === id)!;
    expect(after.phase).toBe('IN_PROGRESS');
    expect(after.status).toBe('in_progress');
    expect(after.unread).toBeFalsy();
    // Idempotent: the clock stays, so the next export sees matching state.
    expect(after.updated_at).toBe(updatedAt);
    await writeProjection({
      id, title: 'session task', status: 'in_progress', phase: 'IN_PROGRESS', priority: 'none',
      project: '', created_at: updatedAt, updated_at: updatedAt,
    });
    expect(await mods.outbox.importProjectionOnCloud()).toBe(0);
  });

  it('adopts the hand-back too (IN_PROGRESS → NEED_ACTION with its unread marker)', async () => {
    const { mods, id, updatedAt, writeProjection } = await seedReplicaRowInPhase('IN_PROGRESS');
    current = mods;
    await writeProjection({
      id, title: 'session task', status: 'in_progress', phase: 'NEED_ACTION', priority: 'none',
      project: '', created_at: updatedAt, updated_at: updatedAt, unread: true,
    });

    expect(await mods.outbox.importProjectionOnCloud()).toBe(1);
    const after = (await mods.tm.listTasks()).find((t) => t.id === id)!;
    expect(after.phase).toBe('NEED_ACTION');
    expect(after.unread).toBe(true);
    expect(after.updated_at).toBe(updatedAt);
  });

  it('a WAITING row woken on the primary leaves the held phase through the reopen pass', async () => {
    const { mods, id, updatedAt, writeProjection } = await seedReplicaRowInPhase('WAITING');
    current = mods;
    // task-wait-until fired on the primary: raw NEED_ACTION, clock untouched.
    await writeProjection({
      id, title: 'session task', status: 'in_progress', phase: 'NEED_ACTION', priority: 'none',
      project: '', created_at: updatedAt, updated_at: updatedAt, unread: true,
    });

    await mods.outbox.importProjectionOnCloud();
    const after = (await mods.tm.listTasks()).find((t) => t.id === id)!;
    expect(after.phase).toBe('NEED_ACTION');
  });

  it('never reverts a replica-side phase edit that has not reached the primary yet', async () => {
    const { mods, id, updatedAt, writeProjection } = await seedReplicaRowInPhase('NEED_ACTION');
    current = mods;
    // The phone's phase picker goes through updateTask, which moves the replica's
    // clock — so the older projection still claiming NEED_ACTION must lose.
    const replicaClock = new Date(Date.parse(updatedAt) + 60_000).toISOString();
    await mods.tm.updateTaskRaw(id, {
      phase: 'IN_PROGRESS', status: 'in_progress', unread: false, updated_at: replicaClock,
    } as never);
    await writeProjection({
      id, title: 'session task', status: 'in_progress', phase: 'NEED_ACTION', priority: 'none',
      project: '', created_at: updatedAt, updated_at: updatedAt, unread: true,
    });

    expect(await mods.outbox.importProjectionOnCloud()).toBe(0);
    const after = (await mods.tm.listTasks()).find((t) => t.id === id)!;
    expect(after.phase).toBe('IN_PROGRESS');
    expect(after.updated_at).toBe(replicaClock);
  });
});

// ── Primary side: applyOutboxOnPrimary ──────────────────────────────────────

describe('task-outbox: primary side', () => {
  async function writeOp(dir: string, name: string, op: unknown): Promise<void> {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, name), JSON.stringify(op));
  }

  it('an offline human create keeps its original Recent time; an agent create never joins', async () => {
    current = await loadWithCloudMode(false);
    const { outbox, tm, recentTouch } = current;
    // A create waits at most recentTouchWait for its Recent save; each read waits for every save.
    const at = '2026-11-09T20:00:00Z';
    const snapshot = { id: 'offline-person', title: 'Phone task', status: 'todo', phase: 'TODO', priority: 'none',
      project: '', source: 'local', created_at: at, updated_at: at, description: '', note: '', summary: '' };
    await outbox.applyTaskOp({ opId: 'human-create', type: 'create', at, task: snapshot as never, humanTouchAt: at });
    const prefFile = constantsBase.UI_PREFS_FILE as string;
    await recentTouch._settleRecentTouchesForTesting();
    const before = await fsp.readFile(prefFile, 'utf8');
    expect(JSON.parse(JSON.parse(before)['walnut-todo-recent-opened'].v)).toEqual([{ id: snapshot.id, at, human: true }]);
    await outbox.applyTaskOp({ opId: 'automatic-create', type: 'create', at, task: { ...snapshot, id: 'offline-agent' } as never });
    expect(await tm.getTask('offline-agent')).toBeDefined();
    await recentTouch._settleRecentTouchesForTesting();
    expect(await fsp.readFile(prefFile, 'utf8')).toBe(before);
    await outbox.applyTaskOp({ opId: 'human-create', type: 'create', at, task: snapshot as never, humanTouchAt: at });
    await recentTouch._settleRecentTouchesForTesting();
    expect(await fsp.readFile(prefFile, 'utf8')).toBe(before);
  });

  it("a test run's task from the companion brings a test project, and never marks one that is there", async () => {
    current = await loadWithCloudMode(false);
    const { outbox, tm } = current;
    await tm.ensureProject('Harbour', 'local');
    const at = '2026-12-28T19:00:00Z';
    const create = (id: string, project: string, mark: Record<string, unknown>) => outbox.applyTaskOp({ opId: `op-${id}`, type: 'create', at, task: {
      id, title: id, status: 'todo', phase: 'TODO', priority: 'none', project, source: 'local', created_at: at, updated_at: at, description: '', note: '', summary: '', ...mark } as never });
    await create('gulls-1', 'Gull Count', { plugin_only: '@test-run' });
    await create('gulls-2', 'Harbour', { plugin_only: '@test-run' });
    await create('lights-1', 'Lighthouse', {});
    const moved = await tm.getTask('gulls-1');
    await outbox.applyTaskOp({ opId: 'op-move', type: 'update', at, task: { ...moved, project: 'Gull Archive', updated_at: '2027-01-01T00:00:00Z' } as never });
    expect((await tm.getTask('gulls-1')).project).toBe('Gull Archive');
    const projects = await tm.getStoreProjects();
    expect(projects['Gull Archive']?.metadata?.test_run).toBeTruthy();
    expect(Object.fromEntries(['Gull Count', 'Harbour', 'Lighthouse'].map((p) => [p, !!projects[p]?.metadata?.test_run])))
      .toEqual({ 'Gull Count': true, Harbour: false, Lighthouse: false });
    expect((await tm.getTask('gulls-1')).plugin_only).toBe('@test-run');
  });

  it('create op inserts with the SAME id, ensures the project registry row, deletes the op file', async () => {
    current = await loadWithCloudMode(false);
    const { outbox, tm } = current;

    const now = new Date().toISOString();
    const snapshot = {
      id: 'cloud-born-1', title: 'phone task', status: 'todo', phase: 'TODO', priority: 'none',
      project: 'Walnut', source: 'local', session_ids: [],
      description: 'from the phone', summary: '', note: '', created_at: now, updated_at: now,
    };
    await writeOp(outbox.OUTBOX_DIR, '001.json', { opId: '001', type: 'create', at: now, task: snapshot });

    const applied = await outbox.applyOutboxOnPrimary();
    expect(applied).toBe(1);

    const created = await tm.getTask('cloud-born-1');
    expect(created.title).toBe('phone task');
    expect(created.description).toBe('from the phone');
    expect(created.project).toBe('Walnut');
    // The create path registers the project (ensureProject) so the group exists.
    expect(await tm.getProjectRecord('walnut')).toMatchObject({ name: 'Walnut', source: 'local' });
    // Op file consumed.
    const left = (await fsp.readdir(outbox.OUTBOX_DIR)).filter((f) => f.endsWith('.json'));
    expect(left.length).toBe(0);
    // Idempotent second pass.
    expect(await outbox.applyOutboxOnPrimary()).toBe(0);
  });

  it('update op applies whitelisted fields via LWW; a STALE snapshot never clobbers a newer local edit', async () => {
    current = await loadWithCloudMode(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'local truth', source: 'local' });
    // Local edit happens AFTER the phone snapshot was taken.
    await new Promise((r) => setTimeout(r, 5));
    await tm.updateTask(task.id, { title: 'local newer edit' });
    const localNow = (await tm.getTask(task.id)).updated_at;

    // Stale phone snapshot (older updated_at) — must be skipped.
    const staleAt = new Date(Date.parse(localNow) - 60_000).toISOString();
    await writeOp(outbox.OUTBOX_DIR, '001.json', {
      opId: '001', type: 'update', at: staleAt,
      task: { ...task, title: 'STALE PHONE TITLE', updated_at: staleAt },
    });
    await outbox.applyOutboxOnPrimary();
    expect((await tm.getTask(task.id)).title).toBe('local newer edit');

    // Fresh phone snapshot — applies, but only whitelisted fields.
    const freshAt = new Date(Date.parse(localNow) + 60_000).toISOString();
    await writeOp(outbox.OUTBOX_DIR, '002.json', {
      opId: '002', type: 'update', at: freshAt,
      task: {
        ...task, title: 'phone rename', updated_at: freshAt,
        // NOT whitelisted — must never land on the primary row:
        source: 'ms-todo', external_url: 'https://evil.example', session_id: 'hijack',
      },
    });
    await outbox.applyOutboxOnPrimary();
    const after = await tm.getTask(task.id);
    expect(after.title).toBe('phone rename');
    expect(after.source).toBe('local');
    expect(after.external_url).toBeUndefined();
    expect(after.session_id).toBeUndefined();
  });

  it('delete op removes the task; deleting a missing task is a clean no-op', async () => {
    current = await loadWithCloudMode(false);
    const { outbox, tm } = current;

    const { task } = await tm.addTask({ title: 'to delete', source: 'local' });
    const now = new Date().toISOString();
    await writeOp(outbox.OUTBOX_DIR, '001.json', { opId: '001', type: 'delete', at: now, id: task.id });
    await writeOp(outbox.OUTBOX_DIR, '002.json', { opId: '002', type: 'delete', at: now, id: 'never-existed' });

    const applied = await outbox.applyOutboxOnPrimary();
    expect(applied).toBe(2);
    await expect(tm.getTask(task.id)).rejects.toThrow(/No task found/);
    const left = (await fsp.readdir(outbox.OUTBOX_DIR)).filter((f) => f.endsWith('.json'));
    expect(left.length).toBe(0);
  });

  it('malformed op files are dropped without wedging the queue', async () => {
    current = await loadWithCloudMode(false);
    const { outbox, tm } = current;

    const now = new Date().toISOString();
    await writeOp(outbox.OUTBOX_DIR, '000-bad.json', 'not json at all');
    await fsp.writeFile(path.join(outbox.OUTBOX_DIR, '000-bad.json'), '{{{ not json');
    const snapshot = {
      id: 'ok-1', title: 'good op', status: 'todo', phase: 'TODO', priority: 'none',
      project: '', source: 'local', session_ids: [],
      description: '', summary: '', note: '', created_at: now, updated_at: now,
    };
    await writeOp(outbox.OUTBOX_DIR, '001.json', { opId: '001', type: 'create', at: now, task: snapshot });

    const applied = await outbox.applyOutboxOnPrimary();
    expect(applied).toBe(1);
    expect((await tm.getTask('ok-1')).title).toBe('good op');
    const left = (await fsp.readdir(outbox.OUTBOX_DIR)).filter((f) => f.endsWith('.json'));
    expect(left.length).toBe(0); // bad file dropped too
  });
});
