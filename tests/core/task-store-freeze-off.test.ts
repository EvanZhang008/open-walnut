/**
 * WALNUT_STORE_FREEZE=0, the way back without a revert (docs/reference/production-server.md): the
 * cached task rows are not frozen and every whole-store write encodes and compares every task, as
 * before the frozen store (src/core/task-cache-rows.ts).
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

vi.hoisted(() => { process.env.WALNUT_STORE_FREEZE = '0'; });

import { createMockConstants } from '../helpers/mock-constants.js';
import Database from '../../src/lib/sqlite.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-freeze-off'));

import {
  addNote, addTask, addTaskFull, appendConversationLog, bulkMigrateTasks, derivedFromTasks, getTask, slimTaskOf, listTasks, listTasksSlim, taskStoreForReplica, _dropTaskStoreCacheForTesting, _resetForTesting, _rowShadowForTesting, _storeStatsForTesting,
} from '../../src/core/task-manager.js';
import { TASK_DB_PATH } from '../../src/core/task-db.js';
import { guardSync, setSyncGuardHooksForTest, TASK_ARG_METHODS, TASK_LIST_METHODS } from '../../src/core/private-tasks/sync-guard.js';
import type { IntegrationSync } from '../../src/core/integration-types.js';
import type { Task } from '../../src/core/types.js';

describe('with the frozen task store off', () => {
  const ids: string[] = [];
  beforeAll(async () => {
    _resetForTesting();
    for (let i = 0; i < 12; i++) ids.push((await addTask({ title: `off ${i}`, project: 'Off', source: 'local', tags: ['label:one'] })).task.id);
    _dropTaskStoreCacheForTesting();
    await listTasks({});
  });

  it('every whole-store write encodes every task, and writes only the changed one', async () => {
    const n = (await listTasks({})).length;
    const before = _storeStatsForTesting();
    await appendConversationLog(ids[1], '**User:** hi');
    const after = _storeStatsForTesting();
    expect(after.fingerprintedRows - before.fingerprintedRows).toBe(n);
    expect(after.rowsWritten - before.rowsWritten).toBe(1);
  });

  it('the slim list reads the table, as before', async () => {
    await listTasks({});
    const before = _storeStatsForTesting().viewReads;
    expect((await listTasksSlim({ minimal: true })).length).toBeGreaterThanOrEqual(12);
    expect(_storeStatsForTesting().viewReads).toBe(before);
  });

  it('a cached row is not frozen, and a row changed in place under the snapshot is written', async () => {
    await addNote(ids[2], 'seed');
    const cached = (await taskStoreForReplica()).tasks.find((t) => t.id === ids[3])!;
    expect(Object.isFrozen(cached)).toBe(false);
    (cached.tags as string[]).push('label:two');
    const before = _storeStatsForTesting().rowsWritten;
    await addNote(ids[2], 'again');
    expect(_storeStatsForTesting().rowsWritten - before).toBe(2);
    const db = new Database(TASK_DB_PATH, { readonly: true });
    try {
      const stored = db.prepare('SELECT tags FROM tasks WHERE id = ?').get(ids[3]) as { tags: string };
      expect(JSON.parse(stored.tags)).toEqual(['label:one', 'label:two']);
    } finally { db.close(); }
  });
});

describe('with the frozen task store off, a derivation that keeps slim rows', () => {
  it('keeps the presence flags the slim list gave a row (the project leads, src/web/routes/projects.ts)', async () => {
    const lead = await addTaskFull({
      title: 'off lead', project: 'Off svc', source: 'svc', phase: 'TODO', org_role: 'lead', note: 'n',
      summary: 's', description: 'd', ext: { svc: { id: 'r1' } },
    } as unknown as Omit<Task, 'id'>);
    const listed = (await listTasksSlim({ minimal: true })).find((t) => t.id === lead.id)!;
    const flags = (t: Record<string, unknown>) => ({
      has_note: t.has_note, has_summary: t.has_summary, has_description: t.has_description, has_ext: t.has_ext, has_synced: t.has_synced,
    });
    expect(flags(listed)).toEqual({ has_note: true, has_summary: true, has_description: true, has_ext: true, has_synced: true });
    // The derivation is handed the slim rows; projecting one again must not reset its flags.
    const kept = await derivedFromTasks(Symbol('leads'), (tasks) => tasks.filter((t) => t.id === lead.id).map(slimTaskOf), { minimal: true });
    expect(kept.map(flags)).toEqual([flags(listed)]);
  });
});

describe('with the frozen task store off, a load', () => {
  it('builds no row shadow from the rows it read (the first write builds its own, as before)', async () => {
    _resetForTesting();
    await listTasks({});
    expect(_rowShadowForTesting()).toBeNull();
  });
});

describe('with the frozen task store off, the plugin boundary is as before it', () => {
  const SVC = 'team-tracker';
  const task = (): Task => ({
    id: 't-off', source: SVC, title: 'Book the room', tags: ['label:one'], ext: { [SVC]: { id: 'remote-1' } },
    session_ids: [], note: '', summary: '', description: '',
  } as unknown as Task);
  afterEach(() => { setSyncGuardHooksForTest(null); });

  it('a task-carrying sync method gets the caller\'s very task, and a list method the very tasks', async () => {
    setSyncGuardHooksForTest({ readWords: async () => [], onStop: () => {}, modelCheck: false });
    for (const method of TASK_ARG_METHODS) {
      const seen: unknown[] = [];
      const raw = new Proxy({}, {
        get: (_t, prop) => (prop !== method ? undefined : async (...args: unknown[]) => {
          seen.push(args[0]);
          ((args[0] as Task).ext as Record<string, Record<string, unknown>>)[SVC].id = `remote-${method}`;
          return null;
        }),
      }) as IntegrationSync;
      const held = task();
      await (guardSync(SVC, raw) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method](held, method === 'updateNote' ? '' : held);
      // No copy: the plugin's write is on the caller's task itself (a masked copy, when masks are on, carries back as before).
      expect(seen[0], method).toBe(held);
      expect((held.ext as Record<string, { id: string }>)[SVC].id, method).toBe(`remote-${method}`);
    }
    for (const method of TASK_LIST_METHODS) {
      const listed: unknown[] = [];
      const lister = { [method]: async (args: { tasks: unknown[] }) => { listed.push(...args.tasks); return null; } } as unknown as IntegrationSync;
      const one = task();
      await (guardSync(SVC, lister) as unknown as Record<string, (a: { tasks: unknown[] }) => Promise<unknown>>)[method]({ tasks: [one] });
      expect(listed, method).toEqual([one]);
      expect(listed[0], method).toBe(one);
    }
  });

  it('a migration gets readStore\'s clones, as before (no deep copy)', async () => {
    const { task: t } = await addTask({ title: 'migrate off', project: 'Off', source: 'local', tags: ['label:old'] });
    const seenTags: unknown[] = [];
    await bulkMigrateTasks((tasks) => {
      const x = tasks.find((y) => y.id === t.id)!;
      seenTags.push(x.tags);
      x.tags = [...(x.tags ?? []), 'label:new'];
      return tasks;
    });
    const cached = (await taskStoreForReplica()).tasks.find((y) => y.id === t.id)!;
    expect(Object.isFrozen(cached)).toBe(false);
    expect((await getTask(t.id)).tags).toEqual(['label:old', 'label:new']);
  });
});
