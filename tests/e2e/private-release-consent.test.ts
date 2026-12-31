/**
 * Every way a session could take a private task's mark off, against a real server and a fake sync
 * plugin (src/core/private-tasks/release-consent.ts): the mark keeps the task's text out of an
 * outside service, and a quote nobody wrote once took it off (the route read only that user_words
 * was filled in). Each refusal leaves the mark on and sends nothing.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('private-release-consent', { IS_EPHEMERAL: true }));
import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';
import { registry } from '../../src/core/integration-registry.js';
import { ensureProject, getTask, settleBackgroundPushes } from '../../src/core/task-manager.js';
import { getConfig } from '../../src/core/config-manager.js';
import { createSessionRecord } from '../../src/core/session-tracker.js';
import { createSpySync, createMockPlugin } from '../core/plugin-test-utils.js';
import { setPrivacyJudgeForTest } from '../../src/core/private-tasks/privacy-judge.js';
import { settleSyncGates } from '../../src/core/private-tasks/sync-gate.js';
import { settleEditStops } from '../../src/core/private-tasks/edit-stop.js';
import { setLocalProofModeForTest, localProofMode } from '../../src/web/routes/local-person-proof.js';
import { userWrote } from '../helpers/user-wrote.js';

const PLUGIN = 'fake-tracker';
const ASKED = 'Please send the greenhouse plan to the team tracker now';
let server: Server;
let root = '';
let sync: ReturnType<typeof createSpySync>;
let n = 0;

async function api(path: string, body: unknown, sid?: string, method = 'POST') {
  const res = await fetch(`${root}${path}`, {
    method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : {}) as Record<string, any> };
}
const settle = async () => { for (let i = 0; i < 2; i++) { await settleSyncGates(); await settleBackgroundPushes(); await settleEditStops(); } };
const codeOf = (r: { json: Record<string, any> }) => r.json.error?.code ?? r.json.code;

/** A task with a session of its own; `local`: kept private at its create. */
async function task(title: string, local: boolean): Promise<{ id: string; sid: string }> {
  const made = await api('/api/v1/tasks', { title, project: 'Work', ...(local ? { local: true } : {}) });
  expect(made.status).toBe(201);
  const id = made.json.task.id as string;
  const sid = `${String(++n).padStart(8, '0')}-4444-4bbb-8ccc-dddddddddddd`;
  await createSessionRecord(sid, id, 'Work', WALNUT_HOME);
  await settle();
  return { id, sid };
}
async function expectStillPrivate(id: string, title: string) {
  await settle();
  expect(await getTask(id)).toMatchObject({ source: 'local', sync_hold: { state: 'chosen' } });
  expect(JSON.stringify(Object.values(sync).flatMap((fn) => (fn as { mock?: { calls: unknown[] } }).mock?.calls ?? []))).not.toContain(title);
}
const release = (id: string, user_words: unknown, sid?: string) => api(`/api/v1/tasks/${id}/sync-to-project`, { user_words }, sid);

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true });
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  setPrivacyJudgeForTest(async () => ({ private: false, reason: 'team work' }));
  sync = createSpySync();
  sync.createTask.mockImplementation(async () => ({ [PLUGIN]: { id: `r-${++n}` } }));
  registry.register(PLUGIN, createMockPlugin({ id: PLUGIN, sync }));
  await ensureProject('Work', PLUGIN);
});
afterAll(async () => {
  await settle();
  setPrivacyJudgeForTest(null);
  registry.unregister(PLUGIN);
  await stopServer();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

describe('a private task keeps its mark', () => {
  it('sync-to-project: words the user never wrote are refused, to the task itself and to another', async () => {
    const own = await task('Greenhouse one', true);
    const other = await task('Other work one', false);
    for (const sid of [own.sid, other.sid, 'no-such-session']) {
      const r = await release(own.id, ASKED, sid);
      expect(r.status, sid).toBe(403);
      expect(codeOf(r)).toBe('user_decision');
    }
    await expectStillPrivate(own.id, 'Greenhouse one');
  });

  it('sync-to-project: his real words pass for the task itself only, and only those written since it was kept', async () => {
    const own = await task('Greenhouse two', true);
    const other = await task('Other work two', false);
    await userWrote(own.id, 'ok');
    await userWrote(own.id, ASKED);
    await userWrote(other.id, ASKED);
    expect((await release(own.id, ASKED, other.sid)).status, 'another task, though he wrote it').toBe(403);
    expect((await release(own.id, 'ok', own.sid)).status, 'too short to be this ask').toBe(403);
    expect((await release(own.id, undefined, own.sid)).status).toBe(403);
    // Kept local again after he wrote: the older yes is spent.
    expect((await api(`/api/v1/tasks/${own.id}/make-local`, {}, own.sid)).status).toBe(200);
    expect((await release(own.id, ASKED, own.sid)).status, 'words older than the mark').toBe(403);
    await expectStillPrivate(own.id, 'Greenhouse two');
    await userWrote(own.id, `${ASKED} please`);
    const ok = await release(own.id, `${ASKED} please`, own.sid);
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect((await getTask(own.id)).source).toBe(PLUGIN);
  });

  it('a script that names no session is not the person', async () => {
    const own = await task('Greenhouse three', true);
    const before = localProofMode();
    setLocalProofModeForTest('enforce');
    try {
      expect((await release(own.id, ASKED)).status).toBe(403);
    } finally { setLocalProofModeForTest(before); }
    await expectStillPrivate(own.id, 'Greenhouse three');
  });

  it('task_merge: no session merges a private task away, its own included, nor into another task\'s private one', async () => {
    const own = await task('Greenhouse four', true);
    const other = await task('Other work four', false);
    const spare = await task('Other work spare', false);
    const cases: Array<[string, string, string]> = [
      [other.id, own.id, other.sid], [other.id, own.id, own.sid], [own.id, spare.id, other.sid],
    ];
    for (const [survivor, victim, sid] of cases) {
      const r = await api(`/api/tasks/${survivor}/merge`, { victim_ids: [victim] }, sid);
      expect(r.status).toBe(403);
      expect(r.json.error).toMatchObject({ code: 'kept_private', kept_private: [own.id] });
      expect(JSON.stringify(r.json)).not.toContain('Greenhouse');
    }
    await expectStillPrivate(own.id, 'Greenhouse four');
    expect((await api(`/api/tasks/${other.id}/merge`, { victim_ids: [spare.id] }, other.sid)).status, 'ordinary tasks merge').toBe(200);
    expect((await api(`/api/tasks/${other.id}/merge`, { victim_ids: [own.id] })).status, 'the person merges').toBe(200);
  });

  it('settings: a session cannot turn a provider\'s check off, which gives its kept tasks back', async () => {
    const own = await task('Greenhouse five', true);
    for (const private_tasks of [{ providers: { [PLUGIN]: { check: false } } }, { audience: { [PLUGIN]: 'self' } }]) {
      const r = await api('/api/config', { private_tasks }, own.sid, 'PUT');
      expect(r.status).toBe(403);
      expect(r.json.code).toBe('human_only');
    }
    expect((await getConfig()).private_tasks?.providers?.[PLUGIN]?.check).toBeUndefined();
    expect((await api('/api/config', { private_tasks: { providers: { [PLUGIN]: { ai_rule: 'Keep paint colours out' } } } }, own.sid, 'PUT')).status, 'the rest stays open to an agent').toBe(200);
    expect((await api('/api/config', { private_tasks: { providers: { [PLUGIN]: { check: false } } } }, undefined, 'PUT')).status, 'the person turns it off').toBe(200);
  });

  it('moves, edits and a raw source keep the mark', async () => {
    const own = await task('Greenhouse six', true);
    const other = await task('Other work six', false);
    await ensureProject('Shed', 'local');
    for (const body of [{ project: 'Shed' }, { project: 'Work' }, { sync_hold: null, source: PLUGIN, title: 'Greenhouse six' }]) {
      await api(`/api/v1/tasks/${own.id}`, body, other.sid, 'PATCH');
      await api(`/api/tasks/${own.id}`, body, other.sid, 'PATCH');
      expect(await getTask(own.id)).toMatchObject({ source: 'local', sync_hold: { state: 'chosen' } });
    }
    await expectStillPrivate(own.id, 'Greenhouse six');
  });
});

describe('guard: one door out', () => {
  it('every caller of releaseSyncHold is the person\'s press, a consent-checked route, or the privacy check', async () => {
    const { execFileSync } = await import('node:child_process');
    const files = execFileSync('grep', ['-rlE', '\\breleaseSyncHold\\(', 'src'], { encoding: 'utf8' }).trim().split('\n').sort();
    expect(files, 'A new way out: check the person\'s words with releaseConsent, then list it here.').toEqual([
      'src/core/private-tasks/provider-rules.ts', 'src/core/private-tasks/sync-gate.ts', 'src/core/task-manager.ts', 'src/web/routes/private-tasks-v1.ts',
    ]);
    const merge = execFileSync('grep', ['-rlE', '\\bmergeTasksInto\\(', 'src'], { encoding: 'utf8' }).trim().split('\n').sort();
    expect(merge).toEqual(['src/core/task-manager.ts', 'src/web/routes/tasks.ts']);
    expect(await fs.readFile('src/web/routes/private-tasks-v1.ts', 'utf8')).toMatch(/releaseConsent\([\s\S]*releaseSyncHold\(/);
    expect(await fs.readFile('src/web/routes/tasks.ts', 'utf8')).toMatch(/refusePrivateMerge\([\s\S]*mergeTasksInto\(/);
  });
});
