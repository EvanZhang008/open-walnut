/**
 * A hold never outlives its reason (src/core/private-tasks/hold-tending.ts): one taken from a
 * parent goes once the parent is no longer kept local, whichever path freed it, and the task is
 * then judged on its own; a check that had no answer runs again; a hold decided for the task
 * itself, or chosen at its create, never moves; holds an older version left behind send nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-test-hold-tending'));

import {
  addTask, updateTask, updateTaskRaw, getTask, ensureProject, makeTaskLocal, releaseSyncHold, setProjectLocal, setTaskSyncHold,
  deleteTask, fileTasksIntoProject, _resetForTesting, settleBackgroundPushes,
} from '../../../src/core/task-manager.js';
import { WALNUT_HOME } from '../../../src/constants.js';
import { registry } from '../../../src/core/integration-registry.js';
import { createSpySync, createMockPlugin } from '../plugin-test-utils.js';
import { judgeQuestions, setPrivacyJudgeForTest, type PrivacyInput, type PrivacyVerdict } from '../../../src/core/private-tasks/privacy-judge.js';
import { settleSyncGates, resumeSyncGates } from '../../../src/core/private-tasks/sync-gate.js';
import { settleEditStops } from '../../../src/core/private-tasks/edit-stop.js';
import { flushApprovals, resetApprovalsForTest, settlePushChecks } from '../../../src/core/private-tasks/push-check.js';
import { pendingKeptForTest, resetKeptDigestForTest } from '../../../src/core/private-tasks/kept-digest.js';
import { holdNeeds, retryAfterMs, tendHolds } from '../../../src/core/private-tasks/hold-tending.js';
import { SYNC_HOLD_STATES, type SyncHold, type Task } from '../../../src/core/types.js';
import { PARENT_KEPT_LOCAL_REASON } from '../../../src/core/private-tasks/hold-owner.js';

const PLUGIN = 'fake-tracker';
const PROJECT = 'Work';
const HOUR = 3600_000;

describe('holds are kept in line with the rows', () => {
  let sync: ReturnType<typeof createSpySync>;
  let judged: string[];
  let verdict: (input: PrivacyInput) => Promise<PrivacyVerdict>;

  beforeEach(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true });
    _resetForTesting();
    resetApprovalsForTest();
    resetKeptDigestForTest(async () => true);
    judged = [];
    verdict = async (input) => ({ private: /pay phone model/.test(input.title), reason: 'judged' });
    setPrivacyJudgeForTest(async (input) => { judged.push(input.title); return verdict(input); });
    sync = createSpySync();
    let n = 0;
    sync.createTask.mockImplementation(async () => ({ [PLUGIN]: { id: `r-${++n}` } }));
    if (registry.has(PLUGIN)) registry.unregister(PLUGIN);
    registry.register(PLUGIN, createMockPlugin({ id: PLUGIN, sync }));
    await ensureProject(PROJECT, PLUGIN);
    await ensureProject('Home', 'local');
  });

  afterEach(async () => {
    await settle();
    await flushApprovals();
    setPrivacyJudgeForTest(null);
    registry.unregister(PLUGIN);
    await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  });

  async function settle(): Promise<void> {
    await settleSyncGates();
    await settlePushChecks();
    await settleEditStops();
    await settleBackgroundPushes();
  }
  const add = async (title: string, extra: Record<string, unknown> = {}): Promise<Task> => {
    const { task } = await addTask({ title, project: PROJECT, ...extra } as never);
    await settle();
    return getTask(task.id);
  };
  /** A private parent with a work subtask created under it. */
  async function family(): Promise<{ parent: Task; child: Task }> {
    const parent = await add('Plan the pay phone model');
    expect(parent.sync_hold).toMatchObject({ state: 'private' });
    const child = await add('Collect the rota', { parent_task_id: parent.id });
    expect(child).toMatchObject({ source: 'local', sync_hold: { state: 'chosen', from_parent: true } });
    return { parent, child };
  }

  // Every way a parent stops being kept local, or stops being the parent.
  const FREED: Record<string, (parent: Task, child: Task) => Promise<unknown>> = {
    'the parent is sent to its service': (p) => releaseSyncHold(p.id, undefined, 'user'),
    'the parent\'s hold is cleared': (p) => setTaskSyncHold(p.id, null),
    'the parent moves where its hold is a project\'s': async (p) => {
      await setTaskSyncHold(p.id, (t) => ({ ...t.sync_hold!, via: 'project' }));
      await updateTask(p.id, { project: 'Home' });
    },
    'the parent is filed where its hold is a project\'s': async (p) => {
      await setTaskSyncHold(p.id, (t) => ({ ...t.sync_hold!, via: 'project' }));
      await fileTasksIntoProject('Home', [{ id: p.id }]);
    },
    'the subtask gets another parent': async (_p, c) => {
      const other = await add('Run the rota');
      await updateTask(c.id, { parent_task_id: other.id });
    },
    'the subtask leaves its parent': (_p, c) => updateTask(c.id, { parent_task_id: '' }),
  };
  for (const [how, free] of Object.entries(FREED)) {
    it(`a subtask kept local for its parent is judged on its own and synced once ${how}`, async () => {
      const { parent, child } = await family();
      await tendHolds();
      expect((await getTask(child.id)).source).toBe('local'); // nothing changed yet
      expect(judged).not.toContain(child.title);
      await free(parent, child);
      await tendHolds();
      await settle();
      const after = await getTask(child.id);
      expect(judged).toContain(child.title);
      expect(after.source).toBe(PLUGIN);
      expect(after.sync_hold).toBeUndefined();
    });
  }

  // `follows_parent` says only who may read the task (agents-kept.ts): the Local choice under it stays a person's. Were it
  // read as `from_parent`, freeing the parent would judge the subtask anew and could send it to the service.
  for (const [how, free] of Object.entries(FREED)) for (const reason of ['Kept local by hand', PARENT_KEPT_LOCAL_REASON]) {
    it(`a subtask whose Local choice only follows its parent is not judged and not sent once ${how} (${reason})`, async () => {
      const { parent, child } = await family();
      await setTaskSyncHold(child.id, (t) => ({ state: 'chosen', by: 'user', reason, at: t.sync_hold!.at, follows_parent: true }));
      await tendHolds();
      await free(parent, child);
      await tendHolds();
      await settle();
      const after = await getTask(child.id);
      expect(judged).not.toContain(child.title);
      expect(after.source).toBe('local');
      expect(after.sync_hold).toMatchObject({ state: 'chosen', by: 'user' });
      expect(after.sync_hold?.from_parent).toBeUndefined();
      const sent = Object.values(sync).flatMap((f) => f.mock.calls).filter(([t]) => (t as Task | undefined)?.id === child.id)
      expect(sent, 'nothing of it reaches the service').toEqual([]);
    });
  }

  // Private follows the task, not its place (agents-kept.ts holdMoved): a parent kept by his words, not the model.
  for (const [how, move] of Object.entries({
    'gets another parent': async (c: Task) => updateTask(c.id, { parent_task_id: (await add('Run the rota')).id }),
    'leaves its parent': (c: Task) => updateTask(c.id, { parent_task_id: '' }),
  })) {
    it(`a subtask of a parent he called private that ${how} keeps that hold as its own: not judged, not sent`, async () => {
      const { parent, child } = await family();
      await setTaskSyncHold(parent.id, (t) => ({ ...t.sync_hold!, state: 'private', by: 'words' }));
      await move(child);
      await tendHolds();
      await settle();
      const after = await getTask(child.id);
      expect(judged).not.toContain(child.title);
      expect(after.source).toBe('local');
      expect(after.sync_hold).toMatchObject({ state: 'private', by: 'words', asked: 'unknown', reason: expect.stringContaining(`under task ${parent.id}`) });
      expect(after.sync_hold?.from_parent).toBeUndefined();
    });
  }

  it('a freed subtask that is private itself stays local with a hold of its own', async () => {
    const parent = await add('Plan the pay phone model');
    const child = await add('Write the pay phone model notes', { parent_task_id: parent.id });
    await releaseSyncHold(parent.id, undefined, 'user');
    await tendHolds();
    const after = await getTask(child.id);
    expect(after).toMatchObject({ source: 'local', sync_hold: { state: 'private', by: 'model' } });
    expect(after.sync_hold!.from_parent).toBeUndefined();
    await tendHolds();
    expect(judged.filter((t) => t === child.title)).toHaveLength(1);
  });

  it('it goes down the whole chain, each judged after its parent', async () => {
    const { parent, child } = await family();
    const grandchild = await add('Print the rota', { parent_task_id: child.id });
    expect(grandchild.sync_hold).toMatchObject({ from_parent: true });
    await releaseSyncHold(parent.id, undefined, 'user');
    await tendHolds();
    await settle();
    expect((await getTask(child.id)).source).toBe(PLUGIN);
    expect((await getTask(grandchild.id)).source).toBe(PLUGIN);
  });

  it('subtasks made local with their parent come back with it, linked to the same outside copy', async () => {
    const parent = await add('Run the rota');
    const child = await add('Print the rota', { parent_task_id: parent.id });
    const ext = child.ext;
    expect(ext).toBeTruthy();
    await makeTaskLocal(parent.id, { state: 'private', by: 'model', reason: 'It did not pass the AI rule: x', at: new Date().toISOString() });
    expect((await getTask(child.id)).sync_hold).toMatchObject({ from_parent: true, outside: { state: 'kept' } });
    const created = sync.createTask.mock.calls.length;
    await releaseSyncHold(parent.id, undefined, 'user');
    await tendHolds();
    await settle();
    const after = await getTask(child.id);
    expect(after.source).toBe(PLUGIN);
    expect(after.ext).toEqual(ext);
    expect(sync.createTask.mock.calls.length).toBe(created);
  });

  it('a hold decided for the task itself, or chosen at its create, stays when the parent is freed', async () => {
    const { parent } = await family();
    const at = '2026-01-02T03:04:05.000Z';
    const own: string[] = [];
    for (const state of SYNC_HOLD_STATES.filter((s) => s !== 'checking')) {
      for (const by of [undefined, 'words', 'model', 'user'] as Array<SyncHold['by']>) {
        const t = await add(`Own ${state} ${by}`, { parent_task_id: parent.id, source: 'local' });
        await setTaskSyncHold(t.id, { target: PLUGIN, state, ...(by ? { by } : {}), reason: 'Its own', at });
        own.push(t.id);
      }
    }
    const chosen = await add('Kept by its maker', { parent_task_id: parent.id, source: 'local' });
    expect(chosen.sync_hold).toMatchObject({ state: 'chosen', by: 'user', reason: 'Kept local when it was created' });
    const before = await Promise.all([...own, chosen.id].map(async (id) => (await getTask(id)).sync_hold));
    await releaseSyncHold(parent.id, undefined, 'user');
    await tendHolds(Date.now() + 1000 * HOUR);
    const after = await Promise.all([...own, chosen.id].map(async (id) => (await getTask(id)).sync_hold));
    expect(after).toEqual(before);
  });

  it('a person who keeps a subtask local makes the hold its own', async () => {
    const { parent, child } = await family();
    await makeTaskLocal(child.id, { state: 'chosen', by: 'user', reason: 'You made it local', at: new Date().toISOString() });
    await releaseSyncHold(parent.id, undefined, 'user');
    await tendHolds();
    expect(await getTask(child.id)).toMatchObject({ source: 'local', sync_hold: { by: 'user', reason: 'You made it local' } });
  });

  it('a subtask of a private parent that was deleted stays local', async () => {
    const { parent, child } = await family();
    await deleteTask(parent.id);
    await tendHolds();
    expect((await getTask(child.id)).sync_hold).toMatchObject({ from_parent: true });
  });

  it('a check at the create that had no answer runs again later, and the user is told once', async () => {
    verdict = async () => { throw new Error('timed out'); };
    const t = await add('Fix the login retry');
    expect(t.sync_hold).toMatchObject({ state: 'unjudged', no_answer: 1 });
    expect(await pendingKeptForTest()).toEqual([t.id]);
    resetKeptDigestForTest(async () => true);
    await fs.rm(`${WALNUT_HOME}/private-tasks/kept-digest.json`, { force: true });
    await tendHolds(); // not due yet
    expect(judged).toHaveLength(1);
    await tendHolds(Date.now() + retryAfterMs(1) + 1000);
    expect((await getTask(t.id)).sync_hold).toMatchObject({ state: 'unjudged', no_answer: 2 });
    expect(await pendingKeptForTest()).toEqual([]);
    verdict = async () => ({ private: false, reason: 'work' });
    await tendHolds(Date.now() + retryAfterMs(1) + 1000); // the second wait is longer
    expect((await getTask(t.id)).source).toBe('local');
    await tendHolds(Date.now() + retryAfterMs(2) + 1000);
    await settle();
    expect((await getTask(t.id)).source).toBe(PLUGIN);
    expect((await getTask(t.id)).sync_hold).toBeUndefined();
  });

  it('a check on an edit that had no answer runs again too, with its subtasks, and links the same copy', async () => {
    const t = await add('Run the rota');
    const child = await add('Print the rota', { parent_task_id: t.id });
    const ext = (await getTask(t.id)).ext;
    verdict = async () => { throw new Error('timed out'); };
    await updateTask(t.id, { title: 'Run the rota, new steps' }, { source: 'api' });
    await settleEditStops();
    await settle();
    expect((await getTask(t.id)).sync_hold).toMatchObject({ state: 'unjudged', no_answer: 1, outside: { state: 'kept' } });
    const childHold = (await getTask(child.id)).sync_hold!;
    expect(childHold).toMatchObject({ from_parent: true });
    expect(childHold.no_answer).toBeUndefined();
    verdict = async () => ({ private: false, reason: 'work' });
    await tendHolds(Date.now() + HOUR);
    await settle();
    expect(await getTask(t.id)).toMatchObject({ source: PLUGIN, ext });
    expect((await getTask(child.id)).source).toBe(PLUGIN);
  });

  it('holds an older version wrote: a subtask still under a kept parent is only marked; nothing left behind is sent, at any time', async () => {
    const at = '2026-01-02T03:04:05.000Z';
    const { parent, child } = await family();
    await setTaskSyncHold(child.id, { target: PLUGIN, state: 'chosen', by: 'user', reason: 'Its parent task is kept local', at: child.sync_hold!.at });
    const freeParent = await add('Run the rota');
    const orphan = await add('Old rota', { parent_task_id: freeParent.id, source: 'local' });
    const orphanHold: SyncHold = { target: PLUGIN, state: 'private', by: 'model', reason: 'Its parent task was made local', at };
    await setTaskSyncHold(orphan.id, orphanHold);
    const timedOut = await add('Old check', { source: 'local' });
    const timeoutHold: SyncHold = { target: PLUGIN, state: 'unjudged', by: 'model', reason: 'Walnut could not check whether the change is private (timed out)', at };
    await setTaskSyncHold(timedOut.id, timeoutHold);
    await settle();
    judged.length = 0;
    await resumeSyncGates(); // a boot
    await tendHolds(Date.now() + 1000 * HOUR);
    await settle();
    expect(judged).toEqual([]);
    expect((await getTask(orphan.id)).sync_hold).toEqual(orphanHold);
    expect((await getTask(timedOut.id)).sync_hold).toEqual(timeoutHold);
    expect(await getTask(child.id)).toMatchObject({ source: 'local', sync_hold: { from_parent: true, at: child.sync_hold!.at } });
    // The freed parent is kept local again: what the older version left under it is still not its to free.
    await makeTaskLocal(freeParent.id, { state: 'unjudged', by: 'model', no_answer: 1, reason: 'timed out', at: new Date().toISOString() });
    await tendHolds();
    expect((await getTask(orphan.id)).sync_hold).toEqual(orphanHold);
    await tendHolds(Date.now() + HOUR);
    await settle();
    expect((await getTask(freeParent.id)).source).toBe(PLUGIN);
    expect((await getTask(orphan.id)).sync_hold).toEqual(orphanHold);
    // Marked, it goes with its parent's from now on.
    await releaseSyncHold(parent.id, undefined, 'user');
    await tendHolds();
    await settle();
    expect((await getTask(child.id)).source).toBe(PLUGIN);
  });

  it('with the AI rule on and no model to ask, a waiting task stays local until one answers', async () => {
    const t = await add('Print the rota', { source: 'local' });
    await setTaskSyncHold(t.id, { target: PLUGIN, state: 'checking', at: '2026-01-02T03:04:05.000Z' });
    setPrivacyJudgeForTest(null); // a test server has no model
    await tendHolds();
    expect(await getTask(t.id)).toMatchObject({ source: 'local', sync_hold: { state: 'checking' } });
    setPrivacyJudgeForTest(async () => ({ private: false, reason: 'work' }));
    await tendHolds();
    await settle();
    expect((await getTask(t.id)).source).toBe(PLUGIN);
  });

  it('a held task a person keeps local still knows its outside copy: a later Sync links it, never a second one', async () => {
    const t = await add('Run the rota');
    const { ext } = t;
    const at = new Date().toISOString();
    await makeTaskLocal(t.id, { state: 'private', by: 'model', reason: 'x', at });
    await makeTaskLocal(t.id, { state: 'chosen', by: 'user', reason: 'You made it local', at });
    await releaseSyncHold(t.id, undefined, 'user');
    await settle();
    expect(await getTask(t.id)).toMatchObject({ source: PLUGIN, ext });
    expect(sync.createTask).toHaveBeenCalledTimes(1);
  });

  it('a project made local clears what it made, and a subtask freed there is not held for a service it no longer has', async () => {
    const { parent, child } = await family();
    await setTaskSyncHold(parent.id, (t) => ({ ...t.sync_hold!, via: 'project' }));
    await setProjectLocal(PROJECT);
    await tendHolds();
    expect(await getTask(child.id)).toMatchObject({ source: 'local' });
    expect((await getTask(child.id)).sync_hold).toBeUndefined();
    expect(sync.createTask).not.toHaveBeenCalled();
  });

  it('a subtask whose maker\'s Local choice was lost is a person\'s to send, also under a kept parent', async () => {
    const parent = await add('Plan the pay phone model');
    const t = await add('Collect the rota', { parent_task_id: parent.id, localUnknown: true });
    expect(t.sync_hold).toMatchObject({ state: 'unjudged', asked: 'unknown' });
    await releaseSyncHold(parent.id, undefined, 'user');
    await tendHolds(Date.now() + 1000 * HOUR);
    expect((await getTask(t.id)).sync_hold).toEqual(t.sync_hold);
  });

  it('what asking again cannot change is asked once: text the service refuses waits for a person', async () => {
    verdict = async () => { throw new Error('timed out'); };
    const t = await add('Fix the login retry');
    verdict = async () => ({ private: false, reason: 'work' });
    (sync as Record<string, unknown>).validateContent = () => 'not here';
    judged.length = 0;
    await tendHolds(Date.now() + HOUR);
    const after = await getTask(t.id);
    expect(after).toMatchObject({ source: 'local', sync_hold: { state: 'unjudged' } });
    expect(after.sync_hold!.reason).toContain('breaks the rule');
    expect(after.sync_hold!.no_answer).toBeUndefined();
    await tendHolds(Date.now() + 1000 * HOUR);
    expect(judged).toHaveLength(1);
  });

  it('a conversation log that never gets an answer is asked about less and less, though the task goes out between', async () => {
    const { checkPushText } = await import('../../../src/core/private-tasks/push-check.js');
    const text = { title: 'Fix the login retry' };
    const push = (log?: string) => checkPushText({ id: 't-1', project: PROJECT }, text, { target: PLUGIN, ...(log ? { log } : {}) });
    verdict = async () => { throw new Error('refused'); };
    expect(await push('a log')).toMatchObject({ ok: false, misses: 1 });
    verdict = async () => ({ private: false, reason: 'work' });
    expect(await push()).toEqual({ ok: true });
    verdict = async () => { throw new Error('refused'); };
    expect(await push('a log')).toMatchObject({ ok: false, misses: 2 });
  });

  it('a task\'s conversation log goes out with the whole task, so it is judged with it; the user\'s own Sync sends it', async () => {
    verdict = async (input) => ({ private: /zephyr/.test(input.description ?? ''), reason: 'judged' });
    const t = await add('Run the rota', { source: 'local' });
    await updateTaskRaw(t.id, { conversation_log: 'planned the zephyr surprise' });
    await setTaskSyncHold(t.id, { target: PLUGIN, state: 'checking', at: new Date().toISOString() });
    await tendHolds();
    await settle();
    const kept = await getTask(t.id);
    expect(kept).toMatchObject({ source: 'local', sync_hold: { state: 'private' } });
    expect(JSON.stringify(sync.createTask.mock.calls)).not.toContain('zephyr');
    await releaseSyncHold(t.id, undefined, 'user');
    await settle();
    expect((await getTask(t.id)).source).toBe(PLUGIN);
    expect(sync.createTask).toHaveBeenCalledTimes(1);
  });

  it('a project reserved for another service is asked about once, then waits for a person', async () => {
    verdict = async () => { throw new Error('timed out'); };
    const t = await add('Fix the login retry');
    verdict = async () => ({ private: false, reason: 'work' });
    const { updateConfig } = await import('../../../src/core/config-manager.js');
    await updateConfig({ plugins: { 'other-list': { project: PROJECT } } } as never);
    judged.length = 0;
    await tendHolds(Date.now() + HOUR);
    const hold = (await getTask(t.id)).sync_hold!;
    expect(hold).toMatchObject({ state: 'unjudged', reason: 'Its project is reserved for another service' });
    expect(hold.no_answer).toBeUndefined();
    await tendHolds(Date.now() + 1000 * HOUR);
    expect(judged).toHaveLength(1);
  });

  it('all of a task\'s text is asked about, in parts when it is long', () => {
    const last = 'the very last line';
    const parts = judgeQuestions({ title: 'Rota', description: 'd'.repeat(5_000), note: `${'n'.repeat(130_000)}${last}`, summary: 's</task>' });
    expect(parts.length).toBe(3);
    expect(parts.join('').match(/n/g)!.length).toBeGreaterThanOrEqual(130_000);
    expect(parts.join('')).toContain(last);
    for (const p of parts) { expect(p).toContain('Title: Rota'); expect(p.match(/<\/task>/g)).toHaveLength(1); }
    expect(judgeQuestions({ title: 'Rota' })).toEqual(['<task>\nProject: (none)\nTitle: Rota\n</task>']);
  });

  it('the wait between two checks grows and is capped', () => {
    expect([1, 2, 3, 20].map(retryAfterMs)).toEqual([5, 10, 20, 360].map((m) => m * 60_000));
  });

  it('a lead\'s own hold is not its workers\': one taken from it before it led is lifted', () => {
    const hold: SyncHold = { target: PLUGIN, state: 'chosen', from_parent: true, at: '2026-01-02T03:04:05.000Z' };
    const parent = { id: 'p', source: 'local', sync_hold: { target: PLUGIN, state: 'private', at: hold.at } as SyncHold };
    const task = { id: 'a', source: 'local', parent_task_id: 'p', sync_hold: hold };
    expect(holdNeeds(task, () => parent, 0)).toBeNull();
    expect(holdNeeds(task, () => ({ ...parent, org_role: 'lead' as const }), 0)).toBe('check');
  });

  it('a project step\'s own hold is never read as a parent\'s', () => {
    const hold: SyncHold = { target: PLUGIN, state: 'chosen', via: 'project', reason: 'Its parent task was made local', at: '' };
    expect(holdNeeds({ id: 'a', source: 'local', sync_hold: hold }, () => undefined, 0)).toBeNull();
  });
});
