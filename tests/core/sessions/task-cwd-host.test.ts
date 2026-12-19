/**
 * A task records the host its folder lives on, bound to that folder (Task.cwd_place,
 * sessions/folder-record.ts), and a start that names no place reads it (task-start.ts
 * recordedPlace, launch-place.ts) while the folder is still the one it was recorded with. 2026-12-19: a
 * move of a task to another host ran its new session there, but task.cwd named no host, so the
 * next fresh start went back to the old host's folder.
 *
 * An older row (a folder with no host) resolves exactly as before: where the task's sessions ran
 * in it, else the project's default host. Real task and session stores in an isolated home; the
 * folder probe on each host is a test seam.
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-task-cwd-host'));
vi.mock('../../../src/core/config-manager.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/config-manager.js')>();
  return { ...real, getConfig: async () => ({ ...(await real.getConfig()), hosts: { cloud: { hostname: 'cloud.example.test', enabled: true }, off: { hostname: 'off.example.test', enabled: false } } }) };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { folderRecord, recordedFolderHost } from '../../../src/core/sessions/folder-record.js';
import { folderHostNow } from '../../../src/core/sessions/folder-host.js';
import { readMachineId, setMachineIdHomeForTest } from '../../../src/core/machine-id.js';
import os from 'node:os';
import path from 'node:path';
import { recordedPlace } from '../../../src/core/sessions/task-start.js';
import { __setFolderExistsForTesting, ancestorFolderYields, recordedCwdOnHost, unnamedStartPlace } from '../../../src/core/sessions/launch-place.js';
import { resolveTaskLaunchReadOnly } from '../../../src/core/sessions/task-launch-plan.js';
import { _resetForTesting, addTask, getTask, updateTask, updateTaskRaw } from '../../../src/core/task-manager.js';
import { closeDb } from '../../../src/core/task-db.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import { _resetSessionTrackerForTesting, createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js';

// This machine's stable id from a home of the test's own (task-manager stamps it on '__local__' places).
let idHome = '';
beforeAll(async () => { idHome = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-cwd-host-id-')); setMachineIdHomeForTest(idHome); });
afterAll(async () => { setMachineIdHomeForTest(null); await fs.rm(idHome, { recursive: true, force: true }); });

/** Which folders exist on which host (`host\0dir`). */
const exists = new Set<string>();

beforeEach(async () => {
  closeDb(); closeSessionDb(); _resetForTesting(); _resetSessionTrackerForTesting();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  exists.clear();
  __setFolderExistsForTesting(async (host, dir) => exists.has(`${host}\0${dir}`));
});
afterEach(() => { __setFolderExistsForTesting(null); closeDb(); closeSessionDb(); });

/** A task; `host` records its folder on that host (`cwd_place`), `place` a raw one. */
async function make(extra: { cwd?: string; host?: string; place?: { host: string; cwd: string }; parent_task_id?: string; project?: string } = {}) {
  const { host, place, ...rest } = extra;
  const cwd_place = place ?? (host !== undefined && rest.cwd !== undefined ? { host, cwd: rest.cwd } : undefined);
  const { task } = await addTask({ title: 'Speed up the parser', project: 'marina', ...rest, ...(cwd_place ? { cwd_place } : {}) });
  return getTask(task.id);
}
const hostOf = async (id: string) => (await getTask(id)).cwd_place?.host;

describe('folderRecord and recordedFolderHost', () => {
  it('names the folder with its normalized host; null is a host not known', () => {
    expect(folderRecord('/w/a', 'cloud')).toEqual({ cwd: '/w/a', cwd_place: { host: 'cloud', cwd: '/w/a' } });
    for (const here of ['', 'local', '__local__']) expect(folderRecord('/w/a', here)).toEqual({ cwd: '/w/a', cwd_place: { host: '__local__', cwd: '/w/a' } });
    expect(folderRecord('/w/a', null)).toEqual({ cwd: '/w/a', cwd_place: null });
  });

  it('trusts the host only for the folder it was recorded with', () => {
    expect(recordedFolderHost({ cwd: '/srv/a', cwd_place: { host: 'cloud', cwd: '/srv/a' } })).toBe('cloud');
    expect(recordedFolderHost({ cwd: '/srv/a/', cwd_place: { host: 'cloud', cwd: '/srv/a' } })).toBe('cloud');
    // A folder an older Walnut (or a writer naming no host) put in cwd: another folder's host is no host.
    expect(recordedFolderHost({ cwd: '/w/b', cwd_place: { host: 'cloud', cwd: '/srv/a' } })).toBeUndefined();
    expect(recordedFolderHost({ cwd: '/srv/a' })).toBeUndefined();
    expect(recordedFolderHost({ cwd_place: { host: 'cloud', cwd: '/srv/a' } })).toBeUndefined();
    expect(recordedFolderHost({ cwd: '/srv/a', cwd_place: { host: 'local', cwd: '/srv/a' } })).toBe('__local__');
    // A host `usable` says is gone is not known; this machine always is.
    expect(recordedFolderHost({ cwd: '/srv/a', cwd_place: { host: 'cloud', cwd: '/srv/a' } }, { usable: () => false })).toBeUndefined();
    expect(recordedFolderHost({ cwd: '/srv/a', cwd_place: { host: '__local__', cwd: '/srv/a' } }, { usable: () => false })).toBe('__local__');
    // This machine's name written on another machine (a leader switch an older Walnut made moves no host).
    const local = (machine?: string) => ({ cwd: '/srv/a', cwd_place: { host: '__local__', cwd: '/srv/a', ...(machine ? { machine } : {}) } });
    expect(recordedFolderHost(local('m-a'), { here: 'm-a' })).toBe('__local__');
    expect(recordedFolderHost(local('m-a'), { here: 'm-b' })).toBeUndefined();
    // No stamp, or no machine to compare with (the web): taken as written.
    expect(recordedFolderHost(local(), { here: 'm-b' })).toBe('__local__');
    expect(recordedFolderHost(local('m-a'))).toBe('__local__');
    // A damaged record reads as none.
    expect(recordedFolderHost({ cwd: '/srv/a', cwd_place: 'cloud' as never })).toBeUndefined();
  });
});

describe('the task row keeps the host with the folder', () => {
  it('a create records it, normalized; only with a folder', async () => {
    expect(await make({ cwd: '/srv/marina', host: 'cloud' })).toMatchObject({ cwd: '/srv/marina', cwd_place: { host: 'cloud', cwd: '/srv/marina' } });
    expect((await make({ cwd: '/w/marina', host: 'local' })).cwd_place).toMatchObject({ host: '__local__', cwd: '/w/marina' });
    expect((await make({ place: { host: 'cloud', cwd: '/srv/marina' } })).cwd_place).toBeUndefined();
  });

  it('an update with a host records it; a new folder with none clears it; the same folder keeps it; no folder, no host', async () => {
    const t = await make({ cwd: '/srv/marina', host: 'cloud' });
    await updateTask(t.id, folderRecord('/srv/marina-b', 'cloud'));
    expect(await getTask(t.id)).toMatchObject({ cwd: '/srv/marina-b', cwd_place: { host: 'cloud', cwd: '/srv/marina-b' } });
    // A person picking a folder names no host: unknown, resolved as an older row is.
    await updateTask(t.id, { cwd: '/w/picked' });
    expect((await getTask(t.id)).cwd_place).toBeUndefined();
    await updateTask(t.id, folderRecord('/w/picked', '__local__'));
    await updateTask(t.id, { cwd: '/w/picked' });
    expect(await hostOf(t.id)).toBe('__local__');
    await updateTask(t.id, { cwd: '' });
    const cleared = await getTask(t.id);
    expect(cleared.cwd).toBeUndefined();
    expect(cleared.cwd_place).toBeUndefined();
  });
});

describe('a raw write of the folder', () => {
  it('that names no host leaves it not known, never the old folder\'s; the same folder or a named host is kept', async () => {
    const t = await make({ cwd: '/srv/marina', host: 'cloud' });
    // A sync pull or a replica's queued write naming the folder alone.
    await updateTaskRaw(t.id, { cwd: '/srv/marina' }, { source: 'fixture' });
    expect(await hostOf(t.id)).toBe('cloud');
    await updateTaskRaw(t.id, { cwd: '/w/elsewhere' }, { source: 'fixture' });
    expect((await getTask(t.id)).cwd_place ?? undefined).toBeUndefined();
    await updateTaskRaw(t.id, { cwd: '/srv/marina', cwd_place: { host: 'local', cwd: '/srv/marina' } }, { source: 'fixture' });
    expect((await getTask(t.id)).cwd_place).toMatchObject({ host: '__local__', cwd: '/srv/marina' });
    await updateTaskRaw(t.id, { cwd: null }, { source: 'fixture' });
    expect((await getTask(t.id)).cwd_place ?? undefined).toBeUndefined();
  });
});

describe('recordedPlace', () => {
  it('a folder recorded with its host names it; an older row names none', async () => {
    const moved = await make({ cwd: '/srv/marina', host: 'cloud' });
    expect(await recordedPlace(moved)).toEqual({ cwd: '/srv/marina', ownerId: moved.id, host: 'cloud' });
    const old = await make({ cwd: '/w/marina' });
    expect(await recordedPlace(old)).toEqual({ cwd: '/w/marina', ownerId: old.id });
  });

  it('an ancestor\'s folder comes down with its host', async () => {
    const lead = await make({ cwd: '/srv/marina', host: 'cloud' });
    const child = await make({ parent_task_id: lead.id });
    expect(await recordedPlace(child)).toEqual({ cwd: '/srv/marina', ownerId: lead.id, host: 'cloud' });
  });
});

describe('a host recorded for another folder, or one Settings no longer has', () => {
  it('a folder an older Walnut changed keeps no host: the start resolves as for an older row', async () => {
    const t = await make({ cwd: '/w/marina', place: { host: 'cloud', cwd: '/srv/marina' } });
    expect(await folderHostNow(t)).toBeUndefined();
    expect(await recordedPlace(t)).toEqual({ cwd: '/w/marina', ownerId: t.id });
    exists.add('__local__\0/w/marina');
    expect(await unnamedStartPlace(t, undefined)).toEqual({ cwd: '/w/marina' });
    expect(await recordedCwdOnHost(t, 'cloud', undefined)).toBeUndefined();
  });

  it('a removed or turned-off host is not known to any reader', async () => {
    for (const host of ['retired-box', 'off']) {
      const t = await make({ cwd: '/srv/marina', host });
      expect(recordedFolderHost(t), host).toBe(host);
      expect(await folderHostNow(t), host).toBeUndefined();
      expect(await recordedPlace(t), host).toEqual({ cwd: '/srv/marina', ownerId: t.id });
    }
    expect(await folderHostNow(await make({ cwd: '/srv/marina', host: 'cloud' }))).toBe('cloud');
  });
});

describe('a folder recorded on this machine names the machine that wrote it', () => {
  it("a write stamps it; a '__local__' another machine wrote reads as not known", async () => {
    const here = await readMachineId();
    const t = await make({ cwd: '/w/marina', host: '__local__' });
    expect(t.cwd_place).toEqual({ host: '__local__', cwd: '/w/marina', machine: here });
    expect(await folderHostNow(t)).toBe('__local__');
    // A remote host carries no stamp.
    expect((await make({ cwd: '/srv/marina', host: 'cloud' })).cwd_place).toEqual({ host: 'cloud', cwd: '/srv/marina' });
    // A raw write naming this machine stamps it too, whatever machine it carried.
    await updateTaskRaw(t.id, { cwd: '/w/marina', cwd_place: { host: 'local', cwd: '/w/marina', machine: 'elsewhere' } }, { source: 'fixture' });
    expect((await getTask(t.id)).cwd_place).toEqual({ host: '__local__', cwd: '/w/marina', machine: here });
    // The row as an older Walnut's leader switch leaves it on the new leader: written on another machine.
    const switched = { ...t, cwd_place: { host: '__local__', cwd: '/w/marina', machine: 'f'.repeat(32) } };
    expect(await folderHostNow(switched)).toBeUndefined();
    expect(await recordedPlace(switched as never)).toEqual({ cwd: '/w/marina', ownerId: t.id });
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
    const moved = await make({ cwd: '/srv/marina', host: 'cloud' });
    expect(await unnamedStartPlace(moved, undefined)).toEqual({ cwd: '/srv/marina', host: 'cloud' });
    // On the default host it is the start's own host: nothing to name.
    expect(await unnamedStartPlace(moved, 'cloud')).toEqual({ cwd: '/srv/marina' });
    // A folder recorded on this machine, in a project whose default host is cloud, stays here.
    const local = await make({ cwd: '/w/marina', host: '__local__' });
    expect(await unnamedStartPlace(local, 'cloud')).toEqual({ cwd: '/w/marina', host: '__local__' });
  });

  it('a recorded host no longer configured is not known: the start resolves as for an older row', async () => {
    const t = await make({ cwd: '/srv/marina', host: 'retired-box' });
    expect(await unnamedStartPlace(t, undefined)).toEqual({ cwd: '/srv/marina' });
  });

  it('the plan of a fresh start picks the recorded host and folder', async () => {
    const moved = await make({ cwd: '/srv/marina', host: 'cloud' });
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
    const moved = await make({ cwd: '/srv/marina', host: 'cloud' });
    expect(await recordedCwdOnHost(moved, 'cloud', undefined)).toBe('/srv/marina');
    expect(await recordedCwdOnHost(moved, '__local__', undefined)).toBeUndefined();
    exists.add('__local__\0/srv/marina');
    expect(await recordedCwdOnHost(moved, '__local__', undefined)).toBe('/srv/marina');
  });

  it('the recorded host wins over where an earlier session ran', async () => {
    const t = await make({ cwd: '/srv/marina', host: 'cloud' });
    await createSessionRecord('old-sid', t.id, 'marina', '/srv/marina');
    expect(await recordedCwdOnHost(t, 'cloud', undefined)).toBe('/srv/marina');
  });
});

describe('an ancestor\'s folder recorded with its host', () => {
  it('gives way to a caller on another host, and stays for one on its own host', async () => {
    const lead = await make({ cwd: '/srv/marina', host: 'cloud' });
    const child = await make({ parent_task_id: lead.id });
    expect(await ancestorFolderYields(child, '__local__', undefined)).toBe(true);
    expect(await ancestorFolderYields(child, 'cloud', undefined)).toBe(false);
    // The task's own folder never gives way.
    expect(await ancestorFolderYields(lead, '__local__', undefined)).toBe(false);
  });
});
