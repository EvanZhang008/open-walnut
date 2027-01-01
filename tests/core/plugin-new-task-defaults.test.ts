/**
 * prepareNewTask: a plugin defaults the fields it owns on a task that enters its domain.
 *
 * The motivating case is a tracker that wants every task created in one of its projects
 * to land in the current sprint. Core knows nothing about sprints, so the whole contract
 * is "return a patch, core applies what it is allowed to and what is still empty".
 *
 * Effects are read from the real store (SQLite) and from the plugin's own pushTask spy,
 * because the point of the hook is that the FIRST push already carries the defaults.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('plugin-new-task-defaults'));

vi.mock('../../src/core/session-tracker.js', () => ({
  listSessions: vi.fn(async () => []),
  unlinkSessionsFromTasks: vi.fn(async () => 0),
  relinkSessionsToTask: vi.fn(async () => 0),
  completeTaskSessions: vi.fn(async () => 0),
}));

import { SYNC_DIR, WALNUT_HOME } from '../../src/constants.js';
import { bus, EventNames } from '../../src/core/event-bus.js';
import { registry } from '../../src/core/integration-registry.js';
import {
  _resetForTesting,
  addTask,
  addTaskFull,
  ensureProject,
  getTask,
  releaseSyncHold,
  updateTask,
} from '../../src/core/task-manager.js';
import { closeDb } from '../../src/core/task-db.js';
import { createMockPlugin, createNoopSync } from './plugin-test-utils.js';
import { settleBackgroundPushes } from '../../src/core/task-manager.js';
import type { IntegrationSync, RegisteredPlugin } from '../../src/core/integration-types.js';
import type { Task } from '../../src/core/types.js';

const PLUGIN_ID = 'tracker';
const OTHER_ID = 'other-tracker';
const PROJECT = 'Tracker Proj';
const OTHER_PROJECT = 'Other Proj';

/** Tasks as the plugin saw them at push time: the assertion that the create carried the default. */
let pushed: Task[] = [];
/** Every ('created' | 'moved') the hook was invoked with, in order. */
let hookCalls: Array<{ taskId: string; reason: string }> = [];
/** TASK_UPDATED events delivered to web-ui, so "no extra write" is observable. */
let webUiUpdates: Array<{ source: string; fields?: string[] }> = [];

function installPlugin(
  id: string,
  prepareNewTask?: IntegrationSync['prepareNewTask'],
): RegisteredPlugin {
  const sync = createNoopSync();
  sync.pushTask = async (task: Task) => {
    pushed.push(structuredClone(task));
    return { serverTimestamp: new Date().toISOString() };
  };
  sync.createTask = async (task: Task) => {
    pushed.push(structuredClone(task));
    return { [id]: { id: `remote-${task.id}` } };
  };
  if (prepareNewTask) {
    sync.prepareNewTask = (task, ctx) => {
      hookCalls.push({ taskId: task.id, reason: ctx.reason });
      return prepareNewTask(task, ctx);
    };
  }
  const plugin = createMockPlugin({ id, sync });
  if (registry.has(id)) registry.unregister(id);
  registry.register(id, plugin);
  return plugin;
}

beforeEach(() => {
  closeDb();
  _resetForTesting();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  fs.mkdirSync(SYNC_DIR, { recursive: true });
  pushed = [];
  hookCalls = [];
  webUiUpdates = [];
  bus.subscribe('web-ui', (event) => {
    if (event.name !== EventNames.TASK_UPDATED) return;
    const data = event.data as { fields?: string[] };
    webUiUpdates.push({ source: event.source, fields: data.fields });
  });
});

afterEach(async () => {
  // An asyncPush test's push lands after it returns: let it finish before the next test's reset.
  await settleBackgroundPushes();
  bus.unsubscribe('web-ui');
  for (const id of [PLUGIN_ID, OTHER_ID]) if (registry.has(id)) registry.unregister(id);
  closeDb();
  _resetForTesting();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

describe('a task created in a project the plugin claims gets the plugin defaults', () => {
  it('sprint lands on the returned task, in the store, and in the first push', async () => {
    installPlugin(PLUGIN_ID, () => ({ sprint: 'Sprint 42' }));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Write the migration', project: PROJECT });

    expect(task.source).toBe(PLUGIN_ID);
    expect(hookCalls).toEqual([{ taskId: task.id, reason: 'created' }]);
    // The object the caller holds.
    expect(task.sprint).toBe('Sprint 42');
    // The row on disk.
    expect((await getTask(task.id))?.sprint).toBe('Sprint 42');
    // The task the plugin was asked to create, the whole reason the hook runs pre-push.
    expect(pushed).toHaveLength(1);
    expect(pushed[0].sprint).toBe('Sprint 42');
  });

  it('every defaultable field is applied, and the console is told once', async () => {
    installPlugin(PLUGIN_ID, () => ({
      sprint: 'Sprint 42',
      priority: 'important',
      due_date: '2026-10-01',
      start_date: '2026-09-20',
      end_date: '2026-09-21',
      tags: ['triage'],
    }));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Everything at once', project: PROJECT });

    const stored = await getTask(task.id);
    expect(stored?.sprint).toBe('Sprint 42');
    expect(stored?.priority).toBe('important');
    expect(stored?.due_date).toBe('2026-10-01');
    expect(stored?.start_date).toBe('2026-09-20');
    expect(stored?.end_date).toBe('2026-09-21');
    expect(stored?.tags).toEqual(['label:triage']);

    const fromDefaults = webUiUpdates.filter((u) => u.source === 'plugin-defaults');
    expect(fromDefaults).toHaveLength(1);
    expect(fromDefaults[0].fields).toEqual(
      expect.arrayContaining(['sprint', 'priority', 'due_date', 'start_date', 'end_date', 'tags']),
    );
  });

  it('the async-push branch defaults before the push too', async () => {
    installPlugin(PLUGIN_ID, () => ({ sprint: 'Sprint 42' }));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Quick add', project: PROJECT, asyncPush: true });

    // asyncPush returns before the round-trip; the default is already on the row.
    expect(task.sprint).toBe('Sprint 42');
    expect((await getTask(task.id))?.sprint).toBe('Sprint 42');
  });
});

describe('an explicit value always wins over a default', () => {
  it('a task created with sprint S1 keeps S1 when the hook returns S2', async () => {
    installPlugin(PLUGIN_ID, () => ({ sprint: 'S2' }));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Explicit sprint', project: PROJECT, sprint: 'S1' });

    expect(task.sprint).toBe('S1');
    expect((await getTask(task.id))?.sprint).toBe('S1');
    expect(pushed[0].sprint).toBe('S1');
    // The hook still ran (the plugin may want to default OTHER fields).
    expect(hookCalls).toHaveLength(1);
  });

  it('an explicit priority is not overwritten, while the untouched sprint still defaults', async () => {
    installPlugin(PLUGIN_ID, () => ({ priority: 'backlog', sprint: 'Sprint 42' }));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Mixed', project: PROJECT, priority: 'immediate' });

    const stored = await getTask(task.id);
    expect(stored?.priority).toBe('immediate');
    expect(stored?.sprint).toBe('Sprint 42');
  });

  it("priority 'none' counts as empty, so a plugin can default it", async () => {
    installPlugin(PLUGIN_ID, () => ({ priority: 'important' }));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'No priority yet', project: PROJECT });

    expect((await getTask(task.id))?.priority).toBe('important');
  });

  it('an empty tag array is empty, but a tag the caller set is not', async () => {
    installPlugin(PLUGIN_ID, () => ({ tags: ['from-plugin'] }));
    await ensureProject(PROJECT, PLUGIN_ID);

    const bare = await addTask({ title: 'No tags', project: PROJECT });
    const tagged = await addTask({ title: 'Has tags', project: PROJECT, tags: ['mine'] });

    expect((await getTask(bare.task.id))?.tags).toEqual(['label:from-plugin']);
    expect((await getTask(tagged.task.id))?.tags).toEqual(['label:mine']);
  });
});

describe('the hook cannot reach outside the defaultable set', () => {
  it('title, project and ext are dropped and the task is unchanged for them', async () => {
    installPlugin(PLUGIN_ID, () => ({
      title: 'Rewritten by the plugin',
      project: 'Somewhere Else',
      ext: { [PLUGIN_ID]: { id: 'forged' } },
      source: OTHER_ID,
      phase: 'COMPLETE',
      sprint: 'Sprint 42',
    } as Partial<Task>));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Keep my title', project: PROJECT });

    const stored = await getTask(task.id);
    expect(stored?.title).toBe('Keep my title');
    expect(stored?.project).toBe(PROJECT);
    expect(stored?.source).toBe(PLUGIN_ID);
    expect(stored?.phase).toBe('TODO');
    // ext holds only what the push wrote, never the forged id.
    expect((stored?.ext?.[PLUGIN_ID] as { id?: string } | undefined)?.id).not.toBe('forged');
    // The one allowed field still landed.
    expect(stored?.sprint).toBe('Sprint 42');
  });

  it('a patch of only disallowed keys writes nothing at all', async () => {
    installPlugin(PLUGIN_ID, () => ({ title: 'nope' } as Partial<Task>));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Untouched', project: PROJECT });

    expect((await getTask(task.id))?.title).toBe('Untouched');
    expect(webUiUpdates.filter((u) => u.source === 'plugin-defaults')).toEqual([]);
  });
});

describe('a badly behaved hook never costs the user their task', () => {
  it('a throwing hook does not fail creation, and the push still happens', async () => {
    installPlugin(PLUGIN_ID, () => { throw new Error('sprint API is down'); });
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task, syncResult } = await addTask({ title: 'Survives a bad hook', project: PROJECT });

    expect(task.id).toBeTruthy();
    expect(syncResult.success).toBe(true);
    expect((await getTask(task.id))?.title).toBe('Survives a bad hook');
    expect(pushed).toHaveLength(1);
  });

  it('a rejected promise is treated the same way', async () => {
    installPlugin(PLUGIN_ID, async () => { throw new Error('timed out'); });
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Async bad hook', project: PROJECT });
    expect((await getTask(task.id))?.sprint).toBeUndefined();
  });

  it('undefined and a non-object are both "no defaults"', async () => {
    installPlugin(PLUGIN_ID, () => undefined);
    await ensureProject(PROJECT, PLUGIN_ID);
    const a = await addTask({ title: 'Undefined patch', project: PROJECT });
    expect((await getTask(a.task.id))?.sprint).toBeUndefined();

    installPlugin(PLUGIN_ID, () => ('nope' as unknown as Partial<Task>));
    const b = await addTask({ title: 'Garbage patch', project: PROJECT });
    expect((await getTask(b.task.id))?.sprint).toBeUndefined();
    expect(webUiUpdates.filter((u) => u.source === 'plugin-defaults')).toEqual([]);
  });
});

describe('a plugin without the hook pays nothing', () => {
  it('no plugin-defaults write and no extra web-ui event', async () => {
    installPlugin(PLUGIN_ID); // no prepareNewTask
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Plain create', project: PROJECT });

    expect(hookCalls).toEqual([]);
    expect(webUiUpdates.filter((u) => u.source === 'plugin-defaults')).toEqual([]);
    // ONE web-ui update in total: the push writing back the remote id. A defaults
    // write would show up as a second one (see the "every defaultable field" case).
    expect(webUiUpdates.map((u) => u.source)).toEqual(['sync']);
    const stored = await getTask(task.id);
    // Nothing but the create touched the row: still exactly as it was born.
    expect(stored?.updated_at).toBe(task.created_at);
    expect(stored?.sprint).toBeUndefined();
  });

  it('a local task in a claimed project never enters anybody domain', async () => {
    installPlugin(PLUGIN_ID, () => ({ sprint: 'Sprint 42' }));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Local by choice', project: PROJECT, source: 'local' });

    expect(task.source).toBe('local');
    expect(hookCalls).toEqual([]);
    expect((await getTask(task.id))?.sprint).toBeUndefined();
  });

  it('_skipPluginOps suppresses the hook', async () => {
    installPlugin(PLUGIN_ID, () => ({ sprint: 'Sprint 42' }));
    await ensureProject(PROJECT, PLUGIN_ID);

    const { task } = await addTask({ title: 'Internal create', project: PROJECT, _skipPluginOps: true });

    expect(hookCalls).toEqual([]);
    expect((await getTask(task.id))?.sprint).toBeUndefined();
  });
});

describe('a task the plugin imported from the remote is not a new task', () => {
  it('the sync-pull path (addTaskFull) never calls the hook', async () => {
    installPlugin(PLUGIN_ID, () => ({ sprint: 'Sprint 42' }));
    await ensureProject(PROJECT, PLUGIN_ID);

    // This is exactly what SyncPollContext.addTask does (src/web/server.ts).
    const imported = await addTaskFull({
      title: 'Pulled from the remote',
      status: 'todo',
      phase: 'TODO',
      priority: 'none',
      project: PROJECT,
      source: PLUGIN_ID,
      session_ids: [],
      description: '',
      summary: '',
      note: '',
      created_at: '2026-09-01T00:00:00.000Z',
      updated_at: '2026-09-01T00:00:00.000Z',
      ext: { [PLUGIN_ID]: { id: 'r-imported' } },
    } as unknown as Omit<Task, 'id'>);

    expect(hookCalls).toEqual([]);
    expect((await getTask(imported.id))?.sprint).toBeUndefined();
    // And no push was triggered either, because addTaskFull is a pull-side write.
    expect(pushed).toEqual([]);
  });
});

describe("a task moved into another plugin's project is defaulted once, when it is synced there", () => {
  it('a provider-to-provider move stays local and held; the Sync choice defaults through the new plugin before its first push', async () => {
    installPlugin(PLUGIN_ID); // origin plugin, no defaults of its own
    installPlugin(OTHER_ID, () => ({ sprint: 'Sprint 42' }));
    await ensureProject(PROJECT, PLUGIN_ID);
    await ensureProject(OTHER_PROJECT, OTHER_ID);

    const { task } = await addTask({ title: 'Repaint the shed', project: PROJECT });
    expect(task.source).toBe(PLUGIN_ID);
    pushed = [];
    hookCalls = [];

    // A move never sends a task to a new service: it stays local, held for the new one.
    const { task: moved } = await updateTask(task.id, { project: OTHER_PROJECT }, { source: 'api' });
    expect(moved.source).toBe('local');
    expect(moved.sync_hold?.target).toBe(OTHER_ID);
    expect(hookCalls).toEqual([]);
    expect(pushed.filter((t) => t.source === OTHER_ID)).toEqual([]);

    // The person's Sync: the new plugin's defaults ride the first push to it, once.
    const released = await releaseSyncHold(task.id, undefined, 'user');
    expect(released.released).toBe(true);
    expect(released.task?.source).toBe(OTHER_ID);
    expect(hookCalls).toEqual([{ taskId: task.id, reason: 'created' }]);
    expect((await getTask(task.id))?.sprint).toBe('Sprint 42');
    expect(pushed.at(-1)?.source).toBe(OTHER_ID);
    expect(pushed.at(-1)?.sprint).toBe('Sprint 42');
  });

  it('a move between two projects of the SAME plugin is not entering the domain', async () => {
    installPlugin(PLUGIN_ID, () => ({ sprint: 'Sprint 42' }));
    await ensureProject(PROJECT, PLUGIN_ID);
    await ensureProject('Second Tracker Proj', PLUGIN_ID);

    const { task } = await addTask({ title: 'Stays inside', project: PROJECT });
    hookCalls = [];

    await updateTask(task.id, { project: 'Second Tracker Proj' }, { source: 'api' });

    expect(hookCalls).toEqual([]);
  });
});

describe('a task created from the phone (cloud outbox op) is defaulted like any other new task', () => {
  it('the primary applies the defaults before the create is pushed', async () => {
    installPlugin(PLUGIN_ID, () => ({ sprint: 'Sprint 42' }));
    await ensureProject(PROJECT, PLUGIN_ID);
    const { applyTaskOp } = await import('../../src/core/task-outbox.js');
    const now = new Date().toISOString();

    const outcome = await applyTaskOp({
      opId: 'phone-create-1', type: 'create', at: now,
      task: {
        id: 'phone-task-1', title: 'Filed from the phone', status: 'todo', phase: 'TODO',
        priority: 'none', project: PROJECT, source: 'local', session_ids: [],
        description: '', summary: '', note: '', created_at: now, updated_at: now,
      } as never,
    } as never);
    expect(outcome).toEqual({ applied: true, reason: 'created' });

    // The push is fire-and-forget on this path; wait for it.
    await vi.waitFor(() => {
      expect(pushed.map((t) => t.sprint)).toEqual(['Sprint 42']);
    }, { timeout: 10_000, interval: 10 });
    expect(hookCalls).toEqual([{ taskId: 'phone-task-1', reason: 'created' }]);

    // One made local only on the companion stays here: nothing of it is pushed.
    await applyTaskOp({
      opId: 'phone-create-2', type: 'create', at: now,
      task: {
        id: 'phone-task-2', title: 'Kept off the tracker', status: 'todo', phase: 'TODO',
        priority: 'none', project: PROJECT, source: 'local', session_ids: [],
        sync_hold: { target: PLUGIN_ID, state: 'chosen', by: 'user', at: now },
        description: '', summary: '', note: '', created_at: now, updated_at: now,
      } as never,
    } as never);
    expect(await getTask('phone-task-2')).toMatchObject({ source: 'local', sync_hold: { state: 'chosen', target: PLUGIN_ID } });
    expect(pushed.map((t) => t.id)).not.toContain('phone-task-2');

    // Nor one a plugin keeps for itself.
    await applyTaskOp({
      opId: 'phone-create-3', type: 'create', at: now,
      task: {
        id: 'phone-task-3', title: 'A plugin run', status: 'todo', phase: 'TODO', priority: 'none', project: PROJECT,
        source: 'local', session_ids: [], plugin_only: OTHER_ID, description: '', summary: '', note: '', created_at: now, updated_at: now,
      } as never,
    } as never);
    expect(await getTask('phone-task-3')).toMatchObject({ source: 'local', plugin_only: OTHER_ID });
    expect(pushed.map((t) => t.id)).not.toContain('phone-task-3');
    expect((await getTask('phone-task-1'))?.sprint).toBe('Sprint 42');
  });
});

describe('a task the companion journaled while this server was away', () => {
  const CREATES = 'task-create-says-not-local';

  /** One drain of the companion's journal holding `records`, against its real order of rounds. The kinds each round named. */
  async function drainOf(records: Array<Record<string, unknown>>, writes: string[], hostKey = 'companion'): Promise<string[][]> {
    const { runOfflineHandover } = await import('../../src/core/offline-handover.js');
    let left = [...records];
    const named: string[][] = [];
    await runOfflineHandover({
      hostKey, journalV2: true,
      send: async (cmd: string, params?: Record<string, unknown>) => {
        const kinds = (params?.kinds as string[] | undefined) ?? [];
        if (cmd === 'offline.ack') { left = left.filter((r) => !(params?.seqs as number[]).includes(r.seq as number)); return { ok: true, remaining: left.length }; }
        if (cmd !== 'offline.drain') return { ok: true };
        named.push(kinds);
        return { ok: true, records: left.filter((r) => kinds.includes(r.kind as string)), more: false, now: Date.now(), writes };
      },
    } as never);
    expect(left).toEqual([]);
    return named;
  }
  const create = (seq: number, id: string, extra: Record<string, unknown> = {}) => ({
    v: 2, seq, opId: `00179839614797${seq}-0000`, rev: 1, at: Date.now(), kind: 'task-create', taskId: id, fields: { title: `Task ${seq}` }, placement: { project: PROJECT }, ...extra,
  });

  it('from a build that does not say whether it was to stay local: kept off the outside service, and that build is told to journal no more of them', async () => {
    const { _resetCompanionWritesForTesting } = await import('../../src/core/offline-merge/apply-v2.js');
    _resetCompanionWritesForTesting();
    installPlugin(PLUGIN_ID, () => ({}));
    await ensureProject(PROJECT, PLUGIN_ID);
    const named = await drainOf([create(1, 'away-old-1')], ['approval-state']);
    expect(named[0]).toContain('task-create');
    expect(named.at(-1)).not.toContain('task-create');
    expect(named.at(-1)).toContain('task-fields');
    expect(await getTask('away-old-1')).toMatchObject({ source: 'local', sync_hold: { state: 'unjudged', target: PLUGIN_ID } });

    // A build that says so, and a record that does: created and pushed as ever, every round naming the kind.
    const later = await drainOf([create(2, 'away-new-2', { notLocal: true })], ['approval-state', CREATES]);
    expect(later.every((kinds) => kinds.includes('task-create'))).toBe(true);
    await vi.waitFor(() => { expect(pushed.map((t) => t.id)).toContain('away-new-2'); }, { timeout: 10_000, interval: 10 });
    // A record its older build left in the journal is still held after the upgrade.
    await drainOf([create(3, 'away-left-3')], ['approval-state', CREATES]);
    expect(await getTask('away-left-3')).toMatchObject({ source: 'local', sync_hold: { state: 'unjudged' } });
    expect(pushed.map((t) => t.id)).not.toEqual(expect.arrayContaining(['away-old-1']));
    expect(pushed.map((t) => t.id)).not.toEqual(expect.arrayContaining(['away-left-3']));
  });

  it('from a host: a person\'s record that does not say is held (its quick start, local by default, drops the choice); one that says, and a session\'s, are as asked', async () => {
    installPlugin(PLUGIN_ID, () => ({}));
    await ensureProject(PROJECT, PLUGIN_ID);
    const { createDevice, listDeviceRecords } = await import('../../src/core/device-auth.js');
    await createDevice('marina-phone');
    const actor = { kind: 'device', deviceId: (await listDeviceRecords()).find((d) => d.name === 'marina-phone')!.id };
    await drainOf([
      create(4, 'host-quick-4', { actor }), create(5, 'host-local-5', { actor, localOnly: true }), create(6, 'host-synced-6', { actor, notLocal: true }),
      create(7, 'host-routine-7', { actor: { kind: 'trigger', id: 'cj-morning' } }),
    ], [], 'build-box');
    await vi.waitFor(() => { expect(pushed.map((t) => t.id)).toContain('host-synced-6'); }, { timeout: 10_000, interval: 10 });
    expect(await getTask('host-quick-4')).toMatchObject({ source: 'local', sync_hold: { state: 'unjudged' } });
    expect(await getTask('host-local-5')).toMatchObject({ source: 'local', sync_hold: { state: 'chosen' } });
    expect(await getTask('host-routine-7')).toMatchObject({ source: 'local', sync_hold: { state: 'chosen' } });
    expect(pushed.map((t) => t.id)).not.toContain('host-routine-7');
    // The sweep that gives tasks back to a service whose check is off (at boot, after a settings write) leaves them.
    const { releaseHoldsOfUnsharedServices, syncRulesFor } = await import('../../src/core/private-tasks/provider-rules.js');
    const { updateConfig, getConfig } = await import('../../src/core/config-manager.js');
    await updateConfig({ private_tasks: { providers: { [PLUGIN_ID]: { check: false } } } } as never);
    expect((await syncRulesFor(await getConfig(), PLUGIN_ID)).check).toBe(false);
    expect(await releaseHoldsOfUnsharedServices()).toEqual([]);
    expect(pushed.map((t) => t.id)).not.toContain('host-quick-4');
    expect(pushed.map((t) => t.id)).not.toContain('host-local-5');
  });

  it('a subtask whose parent is gone by the drain is held, though its record says it was not to stay local: the parent decided', async () => {
    installPlugin(PLUGIN_ID, () => ({}));
    await ensureProject(PROJECT, PLUGIN_ID);
    const { createDevice, listDeviceRecords } = await import('../../src/core/device-auth.js');
    await createDevice('pier-phone');
    const actor = { kind: 'device', deviceId: (await listDeviceRecords()).find((d) => d.name === 'pier-phone')!.id };
    // It waits for that parent first (create-below-local.test.ts); here the wait is over.
    const { _setHandoverBackoffForTesting } = await import('../../src/core/offline-handover.js');
    _setHandoverBackoffForTesting([1, 1], { notYetTries: 0 });
    try {
      await drainOf([create(8, 'host-orphan-8', { actor, notLocal: true, placement: { project: PROJECT, parentTaskId: 'gone-parent-1' } })], [], 'build-box');
    } finally { _setHandoverBackoffForTesting(null); }
    expect(await getTask('host-orphan-8')).toMatchObject({ source: 'local', sync_hold: { state: 'unjudged' } });
    expect(pushed.map((t) => t.id)).not.toContain('host-orphan-8');
  });

  it('from a host that says it: its quick start is local, one whose maker picked the service is pushed, a plain create too; the host and the drain are the real ones', async () => {
    const { createAskLaunch } = await import('../../src/replica/ask-launch.js');
    const { createWritePort } = await import('../../src/replica/write-port.js');
    const { linkWrite } = await import('../../src/replica/ws-writes.js');
    const { CREATE_LOCAL_CAP } = await import('../../src/replica/away-create-placement.js');
    const { JHOME, journalTmpDir, cleanupJournalDirs, journalHost, jslice } = await import('../helpers/offline-journal-harness.js');
    installPlugin(PLUGIN_ID, () => ({}));
    await ensureProject(PROJECT, PLUGIN_ID);
    const { createDevice, listDeviceRecords } = await import('../../src/core/device-auth.js');
    await createDevice('harbour-phone');
    const actor = { kind: 'device' as const, deviceId: (await listDeviceRecords()).find((d) => d.name === 'harbour-phone')!.id };
    const dir = journalTmpDir();
    try {
      const { host } = journalHost(dir, { now: Date.now() });
      host.configure(jslice());
      const port = createWritePort({
        task: async () => null, createdHere: () => false, board: async () => null, noteWritten: () => {}, capabilities: () => [CREATE_LOCAL_CAP],
      });
      const write = () => {
        const w = linkWrite({
          request: async (_cmd, params) => {
            const r = host.handleFollower(JHOME, params as never);
            return r.ok ? { ok: true, ...r.result } : { ok: false, error: r.error.message, errorKind: r.error.code };
          },
          linked: () => true, log: () => {},
        });
        // The start itself is the host's process manager's; only the task it is made for matters here.
        return { ...w, submit: w.submit.bind(w), call: async (_cmd: string, params: Record<string, unknown>) => ({ kind: 'applied' as const, reply: { sid: params.sid, taskId: params.taskId } }) };
      };
      const launch = createAskLaunch({
        port, actorOf: () => actor, hostKey: 'devbox', capabilities: () => ['replica-start-v1'],
        persona: async () => ({ agentId: 'general', name: 'Walnut', systemPrompt: 'You are Walnut.', systemPromptMode: 'append', allowedTools: [] }),
        request: async () => ({ sessions: [] }), broadcast: () => {}, sessionContext: async () => '',
        startCaller: { sessionMode: async () => undefined, vouchedJob: () => null }, log: () => {},
      } as never);
      const ask = (path: string, taskMeta?: Record<string, unknown>) => new Promise<number>((resolve, reject) => {
        const body = { walnutAgent: true, message: 'Check the tides', project: PROJECT, ...(taskMeta ? { taskMeta } : {}) };
        const res = { headersSent: false, status: (code: number) => ({ json: () => resolve(code) }) };
        launch.handler({ method: 'POST', path, body, replicaWrite: write(), headers: {}, get: () => undefined } as never, res as never, (() => reject(new Error('not taken'))) as never);
      });
      expect(await ask('/sessions/quick-start', { pinTier: null })).toBe(200);
      expect(await ask('/sessions/quick-start', { pinTier: null, sync: 'project' })).toBe(200);
      expect(await port.taskCreate(write(), actor, { title: 'Buy rope', project: PROJECT })).toMatchObject({ status: 201 });
      launch.stop();
      const records = host.drain(JHOME, ['task-create']).records as unknown as Array<Record<string, unknown>>;
      expect(records.map((r) => [r.localOnly, r.notLocal])).toEqual([[true, undefined], [undefined, true], [undefined, true]]);
      const [local, picked, plain] = records.map((r) => r.taskId as string);
      await drainOf(records, [], 'build-box');
      await vi.waitFor(() => { expect(pushed.map((t) => t.id)).toEqual(expect.arrayContaining([picked, plain])); }, { timeout: 10_000, interval: 10 });
      expect(await getTask(local)).toMatchObject({ source: 'local', sync_hold: { state: 'chosen' } });
      expect(pushed.map((t) => t.id)).not.toContain(local);
    } finally { cleanupJournalDirs(); }
  });
});
