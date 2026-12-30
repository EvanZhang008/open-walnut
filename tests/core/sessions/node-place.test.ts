/**
 * Where a VP, lead or router node itself runs (Task.node_place, sessions/folder-record.ts): apart
 * from its task.cwd, the folder its subtasks inherit. 2026-12-19: a lead moved to another host ran
 * its next fresh start on its folder's host again, since its own task directory is no folder of the
 * task and a move recorded none. A move (engine-switch-place.ts takeoverPlace) and its starts record
 * the host it runs on; its next start that names no host runs there, in its own task directory.
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-node-place'));
vi.mock('../../../src/core/config-manager.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/config-manager.js')>();
  return { ...real, getConfig: async () => ({ ...(await real.getConfig()), hosts: { cloud: { hostname: 'cloud.example.test', enabled: true }, off: { hostname: 'off.example.test', enabled: false } } }) };
});
// Each host's task directory root, as its process manager would say it.
vi.mock('../../../src/core/sessions/task-dir-place.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/sessions/task-dir-place.js')>();
  const dir = async (id: string, host?: string | null) => (!host || host === '__local__' || host === 'local' ? `/home/me/tasks/${id}` : `/srv/tasks/${id}`);
  return { ...real, taskDirForHost: dir };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { folderRecord, nodeRecord, recordedNodeHost } from '../../../src/core/sessions/folder-record.js';
import { nodeHostNow } from '../../../src/core/sessions/folder-host.js';
import { takeoverPlace } from '../../../src/core/sessions/engine-switch-place.js';
import { recordedPlace } from '../../../src/core/sessions/task-start.js';
import { resolveTaskLaunchReadOnly } from '../../../src/core/sessions/task-launch-plan.js';
import { readMachineId, setMachineIdHomeForTest } from '../../../src/core/machine-id.js';
import { _resetForTesting, addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js';
import { closeDb } from '../../../src/core/task-db.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import { _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { taskStartPlace } from '../../../web/src/components/workspaces/workspace-text.js';

let idHome = '';
beforeAll(async () => { idHome = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-node-place-id-')); setMachineIdHomeForTest(idHome); });
afterAll(async () => { setMachineIdHomeForTest(null); await fs.rm(idHome, { recursive: true, force: true }); });
beforeEach(async () => {
  closeDb(); closeSessionDb(); _resetForTesting(); _resetSessionTrackerForTesting();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});
afterEach(() => { closeDb(); closeSessionDb(); });

/** A lead whose folder (the repo its subtasks inherit) is on this machine. */
async function lead() {
  const { task } = await addTask({ title: 'Parser team', project: 'marina', ...folderRecord('/Users/me/marina', '__local__') });
  await updateTaskRaw(task.id, { org_role: 'lead' }, { source: 'fixture' });
  return getTask(task.id);
}
const moveTo = (task: Awaited<ReturnType<typeof getTask>>, host: string, ranIn: string) =>
  updateTaskRaw(task.id, (cur) => takeoverPlace(cur, { move: true, to: { engine: 'claude' } }, '__local__', host, ranIn), { source: 'fixture' });

describe('a lead moved to another host', () => {
  it('records the host it runs on, apart from its folder', async () => {
    const t = await lead();
    await moveTo(t, 'cloud', `/srv/tasks/${t.id}`);
    const moved = await getTask(t.id);
    expect(moved.node_place).toEqual({ host: 'cloud' });
    // Its folder stays the repo its subtasks work in.
    expect(moved.cwd).toBe('/Users/me/marina');
    expect(moved.cwd_place).toMatchObject({ host: '__local__', cwd: '/Users/me/marina' });
  });

  it('its next fresh start runs on that host, in its own task directory there', async () => {
    const t = await lead();
    await moveTo(t, 'cloud', `/srv/tasks/${t.id}`);
    const plan = await resolveTaskLaunchReadOnly(await getTask(t.id), { taskIdPrefix: t.id, source: 'fixture' });
    expect(plan).toMatchObject({ host: 'cloud', cwd: `/srv/tasks/${t.id}`, createTaskDir: true });
    // The console's Start sends that host too (the server puts the node in its own directory there).
    expect(taskStartPlace(await getTask(t.id)).host).toBe('cloud');
  });

  it('a start that names a host still wins, and before any move the lead starts on its folder\'s host', async () => {
    const t = await lead();
    const before = await resolveTaskLaunchReadOnly(t, { taskIdPrefix: t.id, source: 'fixture' });
    expect([before.host || '', before.cwd]).toEqual(['', `/home/me/tasks/${t.id}`]);
    await moveTo(t, 'cloud', `/srv/tasks/${t.id}`);
    const named = await resolveTaskLaunchReadOnly(await getTask(t.id), { taskIdPrefix: t.id, host: '__local__', source: 'fixture' });
    expect([named.host || '', named.cwd]).toEqual(['', `/home/me/tasks/${t.id}`]);
  });

  it('its subtask still inherits the repo folder on its host, never the node\'s host', async () => {
    const t = await lead();
    await moveTo(t, 'cloud', `/srv/tasks/${t.id}`);
    const { task: sub } = await addTask({ title: 'Speed up the lexer', project: 'marina', parent_task_id: t.id });
    const child = await getTask(sub.id);
    expect(child.node_place).toBeUndefined();
    expect(await recordedPlace(child)).toEqual({ cwd: '/Users/me/marina', ownerId: t.id, host: '__local__' });
    expect(await nodeHostNow(child)).toBeUndefined();
  });

  it('a plain task records no node host on a move', async () => {
    const { task } = await addTask({ title: 'Plain', project: 'marina', ...folderRecord('/Users/me/marina', '__local__') });
    await moveTo(await getTask(task.id), 'cloud', '/srv/marina');
    expect((await getTask(task.id)).node_place).toBeUndefined();
  });
});

describe('recordedNodeHost', () => {
  it('only for a node or an ask; a removed or turned-off host, or a __local__ another machine wrote, is not known', async () => {
    const here = await readMachineId();
    const t = await lead();
    await updateTaskRaw(t.id, nodeRecord('local'), { source: 'fixture' });
    // A write naming this machine is stamped with it.
    expect((await getTask(t.id)).node_place).toEqual({ host: '__local__', machine: here });
    expect(await nodeHostNow(await getTask(t.id))).toBe('__local__');
    expect(recordedNodeHost({ org_role: 'lead', node_place: { host: '__local__', machine: 'other' } }, { here })).toBeUndefined();
    for (const host of ['off', 'retired-box']) {
      expect(await nodeHostNow({ org_role: 'lead', node_place: { host } }), host).toBeUndefined();
    }
    // Main and an ask keep the host a move took them to, though they have no folder of their own.
    expect(recordedNodeHost({ org_role: 'main', node_place: { host: 'cloud' } })).toBe('cloud');
    expect(recordedNodeHost({ walnut_agent: true, node_place: { host: 'cloud' } })).toBe('cloud');
    expect(recordedNodeHost({ node_place: { host: 'cloud' } })).toBeUndefined();
    expect(recordedNodeHost({ org_role: 'router', node_place: { host: 'cloud' } })).toBe('cloud');
  });
});
