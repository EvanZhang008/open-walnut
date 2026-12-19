/**
 * A task records the host its folder lives on (Task.cwd_host, sessions/folder-record.ts), and a
 * start that names no place reads it (task-start.ts recordedPlace, launch-place.ts). 2026-12-19: a
 * move of a task to another host ran its new session there, but task.cwd named no host, so the
 * next fresh start went back to the old host's folder.
 *
 * An older row (a folder with no host) resolves exactly as before: where the task's sessions ran
 * in it, else the project's default host. Real task and session stores in an isolated home; the
 * folder probe on each host is a test seam.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-task-cwd-host'));
vi.mock('../../../src/core/config-manager.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/config-manager.js')>();
  return { ...real, getConfig: async () => ({ ...(await real.getConfig()), hosts: { cloud: { hostname: 'cloud.example.test', enabled: true } } }) };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { folderRecord } from '../../../src/core/sessions/folder-record.js';
import { recordedPlace } from '../../../src/core/sessions/task-start.js';
import { __setFolderExistsForTesting, ancestorFolderYields, recordedCwdOnHost, unnamedStartPlace } from '../../../src/core/sessions/launch-place.js';
import { resolveTaskLaunchReadOnly } from '../../../src/core/sessions/task-launch-plan.js';
import { _resetForTesting, addTask, getTask, updateTask, updateTaskRaw } from '../../../src/core/task-manager.js';
import { closeDb } from '../../../src/core/task-db.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import { _resetSessionTrackerForTesting, createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js';

/** Which folders exist on which host (`host\0dir`). */
const exists = new Set<string>();

beforeEach(async () => {
  closeDb(); closeSessionDb(); _resetForTesting(); _resetSessionTrackerForTesting();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  exists.clear();
  __setFolderExistsForTesting(async (host, dir) => exists.has(`${host}\0${dir}`));
});
afterEach(() => { __setFolderExistsForTesting(null); closeDb(); closeSessionDb(); });

async function make(extra: { cwd?: string; cwd_host?: string | null; parent_task_id?: string; project?: string } = {}) {
  const { task } = await addTask({ title: 'Speed up the parser', project: 'marina', ...extra });
  return getTask(task.id);
}

describe('folderRecord', () => {
  it('names the folder with its normalized host; null is a host not known', () => {
    expect(folderRecord('/w/a', 'cloud')).toEqual({ cwd: '/w/a', cwd_host: 'cloud' });
    for (const here of [undefined, '', 'local', '__local__']) expect(folderRecord('/w/a', here)).toEqual({ cwd: '/w/a', cwd_host: '__local__' });
    expect(folderRecord('/w/a', null)).toEqual({ cwd: '/w/a', cwd_host: null });
  });
});

describe('the task row keeps the host with the folder', () => {
  it('a create records it, normalized; only with a folder', async () => {
    expect(await make({ cwd: '/srv/marina', cwd_host: 'cloud' })).toMatchObject({ cwd: '/srv/marina', cwd_host: 'cloud' });
    expect((await make({ cwd: '/w/marina', cwd_host: 'local' })).cwd_host).toBe('__local__');
    expect((await make({ cwd_host: 'cloud' })).cwd_host).toBeUndefined();
  });

  it('an update with a host records it; a new folder with none clears it; the same folder keeps it; no folder, no host', async () => {
    const t = await make({ cwd: '/srv/marina', cwd_host: 'cloud' });
    await updateTask(t.id, folderRecord('/srv/marina-b', 'cloud'));
    expect(await getTask(t.id)).toMatchObject({ cwd: '/srv/marina-b', cwd_host: 'cloud' });
    // A person picking a folder names no host: unknown, resolved as an older row is.
    await updateTask(t.id, { cwd: '/w/picked' });
    expect((await getTask(t.id)).cwd_host).toBeUndefined();
    await updateTask(t.id, folderRecord('/w/picked', '__local__'));
    await updateTask(t.id, { cwd: '/w/picked' });
    expect((await getTask(t.id)).cwd_host).toBe('__local__');
    await updateTask(t.id, { cwd: '' });
    const cleared = await getTask(t.id);
    expect(cleared.cwd).toBeUndefined();
    expect(cleared.cwd_host).toBeUndefined();
  });
});

describe('a raw write of the folder', () => {
  it('that names no host leaves it not known, never the old folder\'s; the same folder or a named host is kept', async () => {
    const t = await make({ cwd: '/srv/marina', cwd_host: 'cloud' });
    // A sync pull or a replica's queued write naming the folder alone.
    await updateTaskRaw(t.id, { cwd: '/srv/marina' }, { source: 'fixture' });
    expect((await getTask(t.id)).cwd_host).toBe('cloud');
    await updateTaskRaw(t.id, { cwd: '/w/elsewhere' }, { source: 'fixture' });
    expect((await getTask(t.id)).cwd_host).toBeUndefined();
    await updateTaskRaw(t.id, { cwd: '/srv/marina', cwd_host: 'local' }, { source: 'fixture' });
    expect((await getTask(t.id)).cwd_host).toBe('__local__');
    await updateTaskRaw(t.id, { cwd: null }, { source: 'fixture' });
    expect((await getTask(t.id)).cwd_host).toBeUndefined();
  });
});

describe('recordedPlace', () => {
  it('a folder recorded with its host names it; an older row names none', async () => {
    const moved = await make({ cwd: '/srv/marina', cwd_host: 'cloud' });
    expect(await recordedPlace(moved)).toEqual({ cwd: '/srv/marina', ownerId: moved.id, host: 'cloud' });
    const old = await make({ cwd: '/w/marina' });
    expect(await recordedPlace(old)).toEqual({ cwd: '/w/marina', ownerId: old.id });
  });

  it('an ancestor\'s folder comes down with its host', async () => {
    const lead = await make({ cwd: '/srv/marina', cwd_host: 'cloud' });
    const child = await make({ parent_task_id: lead.id });
    expect(await recordedPlace(child)).toEqual({ cwd: '/srv/marina', ownerId: lead.id, host: 'cloud' });
  });
});

describe('a start that names no host', () => {
  it('an older row resolves as before: on the default host when the folder is there, else it gives way', async () => {
    exists.add('__local__\0/w/marina');
    const here = await make({ cwd: '/w/marina' });
    expect(await unnamedStartPlace(here, undefined)).toEqual({ cwd: '/w/marina' });
    // A session of the task ran in it on cloud, and the default host (this machine) lacks it.
    const ran = await make({ cwd: '/srv/marina' });
    await createSessionRecord('ran-sid', ran.id, 'marina', '/srv/marina');
    await updateSessionRecord('ran-sid', { host: 'cloud' } as never);
    expect(await unnamedStartPlace(ran, undefined)).toBeUndefined();
    expect(await recordedCwdOnHost(ran, 'cloud', undefined)).toBe('/srv/marina');
  });

  it('a folder recorded on another host starts there, with no probe and no session needed', async () => {
    const moved = await make({ cwd: '/srv/marina', cwd_host: 'cloud' });
    expect(await unnamedStartPlace(moved, undefined)).toEqual({ cwd: '/srv/marina', host: 'cloud' });
    // On the default host it is the start's own host: nothing to name.
    expect(await unnamedStartPlace(moved, 'cloud')).toEqual({ cwd: '/srv/marina' });
    // A folder recorded on this machine, in a project whose default host is cloud, stays here.
    const local = await make({ cwd: '/w/marina', cwd_host: '__local__' });
    expect(await unnamedStartPlace(local, 'cloud')).toEqual({ cwd: '/w/marina', host: '__local__' });
  });

  it('a recorded host no longer configured is not known: the start resolves as for an older row', async () => {
    const t = await make({ cwd: '/srv/marina', cwd_host: 'retired-box' });
    expect(await unnamedStartPlace(t, undefined)).toEqual({ cwd: '/srv/marina' });
  });

  it('the plan of a fresh start picks the recorded host and folder', async () => {
    const moved = await make({ cwd: '/srv/marina', cwd_host: 'cloud' });
    expect(await resolveTaskLaunchReadOnly(moved, { taskIdPrefix: moved.id, source: 'fixture' })).toMatchObject({ host: 'cloud', cwd: '/srv/marina' });
    // An older row with the same folder: this machine, as before (the project names no default host).
    const old = await make({ cwd: '/srv/marina' });
    const plan = await resolveTaskLaunchReadOnly(old, { taskIdPrefix: old.id, source: 'fixture' });
    expect(plan.cwd).toBe('/srv/marina');
    expect(plan.host || '').toBe('');
  });
});

describe('a start that names a host', () => {
  it('takes a recorded folder on its own host, or the same path on the named one', async () => {
    const moved = await make({ cwd: '/srv/marina', cwd_host: 'cloud' });
    expect(await recordedCwdOnHost(moved, 'cloud', undefined)).toBe('/srv/marina');
    expect(await recordedCwdOnHost(moved, '__local__', undefined)).toBeUndefined();
    exists.add('__local__\0/srv/marina');
    expect(await recordedCwdOnHost(moved, '__local__', undefined)).toBe('/srv/marina');
  });

  it('the recorded host wins over where an earlier session ran', async () => {
    const t = await make({ cwd: '/srv/marina', cwd_host: 'cloud' });
    await createSessionRecord('old-sid', t.id, 'marina', '/srv/marina');
    expect(await recordedCwdOnHost(t, 'cloud', undefined)).toBe('/srv/marina');
  });
});

describe('an ancestor\'s folder recorded with its host', () => {
  it('gives way to a caller on another host, and stays for one on its own host', async () => {
    const lead = await make({ cwd: '/srv/marina', cwd_host: 'cloud' });
    const child = await make({ parent_task_id: lead.id });
    expect(await ancestorFolderYields(child, '__local__', undefined)).toBe(true);
    expect(await ancestorFolderYields(child, 'cloud', undefined)).toBe(false);
    // The task's own folder never gives way.
    expect(await ancestorFolderYields(lead, '__local__', undefined)).toBe(false);
  });
});
