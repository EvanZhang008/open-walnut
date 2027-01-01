/**
 * A task its maker called private carries the private mark whatever its project: one that syncs, one
 * that syncs nowhere, the Inbox (birth.ts). Every privacy rule reads that one mark (Task.sync_hold), so
 * the class guard walks the ways such a task is made and asks each reader. A task merely made in a
 * project that syncs nowhere, a launch's default Local included, is not private and gets no mark.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-test-private-local'));

import {
  addTask, createFolder, ensureProject, getStoreProjects, listGroups, placeInFolderBeside, getTask, makeTaskLocal, releaseSyncHold, updateTask, _resetForTesting, settleBackgroundPushes,
} from '../../../src/core/task-manager.js';
import { applyTaskOp } from '../../../src/core/task-outbox.js';
import { createForkSiblingTask } from '../../../src/core/sessions/session-controls.js';
import { newOnSharedHost } from '../../../src/core/transfer/private-consent.js';
import { keptFromHosts } from '../../../src/core/replication/host-private.js';
import { keptFromProviders, providerFolderNames } from '../../../src/core/private-tasks/visibility.js';
import { keptFromAgents } from '../../../src/core/private-tasks/agents-kept.js';
import { listTasks } from '../../../src/core/task-manager.js';
import { updateConfig } from '../../../src/core/config-manager.js';
import { settleSyncGates } from '../../../src/core/private-tasks/sync-gate.js';
import { WALNUT_HOME } from '../../../src/constants.js';
import { registry } from '../../../src/core/integration-registry.js';
import { createSpySync, createMockPlugin } from '../plugin-test-utils.js';
import type { Task } from '../../../src/core/types.js';

const PLUGIN = 'fake-list';
/** Where a task can be made: a project that syncs, one that does not, one with no row yet, the Inbox. */
const PLACES = { Errands: PLUGIN, Home: 'local', 'Brand New': 'local', Inbox: 'local' } as const;
const LOCAL_PLACES = Object.keys(PLACES).filter((p) => p !== 'Errands');

let sync: ReturnType<typeof createSpySync>;
let n = 0;

/** What the companion hands over for a task made there with its hold. */
async function fromCompanion(project: string, asked: boolean): Promise<Task> {
  const at = new Date().toISOString();
  const id = `companion-${++n}`;
  await applyTaskOp({ opId: `op-${id}`, type: 'create', at, task: {
    id, title: 'Made on the companion', status: 'todo', phase: 'TODO', priority: 'none', project: project === 'Inbox' ? '' : project, source: 'local',
    created_at: at, updated_at: at, description: '', note: '', summary: '',
    sync_hold: { target: 'local', state: 'chosen', by: 'user', ...(asked ? { asked: 'private' } : {}), reason: 'Kept local when it was created', at },
  } as never });
  return getTask(id);
}

const ask = (project: string, extra: Record<string, unknown> = {}) =>
  addTask({ title: 'Asked private', project, source: 'local', private_asked: true, ...extra } as never).then((r) => r.task);

/** Every way a private task comes to be. */
const WAYS: Record<string, (project: string) => Promise<Task>> = {
  'its maker said so': (p) => ask(p),
  'made on the companion': (p) => fromCompanion(p, true),
  'a subtask of a private task': async (p) => (await addTask({ title: 'Under it', project: p, parent_task_id: (await ask(p)).id } as never)).task,
  'a fork of a private task': async (p) => (await createForkSiblingTask((await ask(p)).id, { source: 'test', childTitle: 'Its fork' } as never)).task,
  'made local later': async (p) => {
    const { task } = await addTask({ title: 'Plain first', project: p, source: 'local' } as never);
    await makeTaskLocal(task.id, { state: 'chosen', by: 'user', at: new Date().toISOString(), reason: 'You made it local' });
    return getTask(task.id);
  },
};

describe('a private task carries its mark in every project', () => {
  beforeEach(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true });
    _resetForTesting();
    if (registry.has(PLUGIN)) registry.unregister(PLUGIN);
    sync = createSpySync();
    registry.register(PLUGIN, createMockPlugin({ id: PLUGIN, sync }));
    await ensureProject('Errands', PLUGIN);
    await ensureProject('Home', 'local');
  });
  afterEach(async () => {
    await settleSyncGates();
    await settleBackgroundPushes();
    registry.unregister(PLUGIN);
    await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  });

  for (const [way, make] of Object.entries(WAYS)) {
    for (const [project, target] of Object.entries(PLACES)) {
      it(`${way}, in ${project}: marked, and every privacy rule sees it`, async () => {
        const task = await getTask((await make(project)).id);
        expect(task.source).toBe('local');
        expect(task.sync_hold).toMatchObject({ state: 'chosen', target });
        expect(await newOnSharedHost(task, 'devbox')).toBe(false);
        await updateConfig({ shared_hosts: { 'shared-box': true } });
        expect(await newOnSharedHost(task, 'shared-box')).toBe(true);
        expect(keptFromHosts(task)).toBe(true);
        expect(keptFromProviders(task, await getStoreProjects())).toBe(true);
        // Kept from other agents too: a task its maker called private is never one that only stays local (agents-kept.ts).
        expect(keptFromAgents(task, new Map((await listTasks()).map((t) => [t.id, t])))).toBe(true);
        await settleSyncGates();
        expect((await getTask(task.id)).sync_hold).toMatchObject({ state: 'chosen' });
        expect(sync.createTask).not.toHaveBeenCalled();
      });
    }
  }

  it('a task merely made where nothing syncs has no mark: a default Local, a plain create, and one from the companion', async () => {
    await updateConfig({ shared_hosts: { 'shared-box': true } });
    for (const project of LOCAL_PLACES) {
      const made = [
        (await addTask({ title: 'A launch', project, source: 'local' } as never)).task,
        (await addTask({ title: 'Plain', project } as never)).task,
        await fromCompanion(project, false),
      ];
      for (const t of made) {
        const task = await getTask(t.id);
        expect(task.sync_hold, `${project}: ${task.title}`).toBeUndefined();
        expect(await newOnSharedHost(task, 'shared-box')).toBe(false);
        expect(keptFromHosts(task)).toBe(false);
        expect(keptFromAgents(task, new Map())).toBe(false);
      }
    }
  });

  it('the mark follows the task: held for the service of a project it moves to, and still its own back where nothing syncs', async () => {
    const task = await ask('Home');
    await updateTask(task.id, { project: 'Errands' } as never);
    await settleBackgroundPushes();
    expect(await getTask(task.id)).toMatchObject({ source: 'local', sync_hold: { state: 'chosen', target: PLUGIN } });
    expect(sync.createTask).not.toHaveBeenCalled();
    await updateTask(task.id, { project: 'Home' } as never);
    expect((await getTask(task.id)).sync_hold).toMatchObject({ state: 'chosen' });
    // A Sync asked for where nothing syncs sends nothing and lifts nothing.
    expect(await releaseSyncHold(task.id, undefined, 'user')).toMatchObject({ released: false, reason: 'project_local' });
    expect((await getTask(task.id)).sync_hold).toBeDefined();
  });

  it('a sync plugin reads the name of a folder only when it may read every task in it', async () => {
    const plain = async (title: string) => (await addTask({ title, project: 'Errands' } as never)).task.id;
    const [a, b, c, d] = [await plain('Buy nails'), await plain('Buy paint'), await plain('Buy rope'), (await ask('Errands', { title: 'Hidden bed' })).id];
    const open = await placeInFolderBeside(a, b, 'Buy nails');
    const named = await placeInFolderBeside(d, c, 'Hidden bed', { nest: true });
    const empty = await createFolder('Left empty', 'Errands');
    const seen = async () => (await listGroups()).filter(await providerFolderNames()).map((g) => g.group_id);
    expect(await seen()).toContain(open.group_id);
    expect(await seen()).not.toContain(named.group_id);
    expect(await seen()).not.toContain(empty.group_id);
    // The kept task leaves for another project: the folder still bears its title.
    await updateTask(d, { project: 'Home' } as never);
    expect((await listGroups()).find((g) => g.group_id === named.group_id)?.member_ids ?? []).not.toContain(d);
    expect(await seen()).not.toContain(named.group_id);
  });
});
