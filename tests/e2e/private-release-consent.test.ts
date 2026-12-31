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
import { addTask, ensureProject, getTask, setTaskSyncHold, settleBackgroundPushes, updateNote, updateTaskRaw } from '../../src/core/task-manager.js';
import { getConfig } from '../../src/core/config-manager.js';
import { getLetter, listLetters } from '../../src/core/human-inbox/store.js';
import { createSessionRecord } from '../../src/core/session-tracker.js';
import { releaseHoldsOfUnsharedServices } from '../../src/core/private-tasks/provider-rules.js';
import { tendHolds } from '../../src/core/private-tasks/hold-tending.js';
import type { SyncHold } from '../../src/core/types.js';
import { createSpySync, createMockPlugin } from '../core/plugin-test-utils.js';
import { setPrivacyJudgeForTest } from '../../src/core/private-tasks/privacy-judge.js';
import { settleSyncGates } from '../../src/core/private-tasks/sync-gate.js';
import { settleEditStops } from '../../src/core/private-tasks/edit-stop.js';
import { setLocalProofModeForTest, localProofMode } from '../../src/web/routes/local-person-proof.js';
import { userWrote } from '../helpers/user-wrote.js';

const PLUGIN = 'fake-tracker';
/** A service only the user reads: nothing is checked before it. */
const OWN_LIST = 'fake-own-list';
const ASKED = 'Please send the greenhouse plan to the team tracker now';
let server: Server;
let root = '';
let sync: ReturnType<typeof createSpySync>;
let ownList: ReturnType<typeof createSpySync>;
let n = 0;

async function api(path: string, body: unknown, sid?: string, method = 'POST') {
  const res = await fetch(`${root}${path}`, {
    method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : {}) as Record<string, any> };
}
const sentText = () => JSON.stringify([...Object.values(sync), ...Object.values(ownList)].flatMap((fn) => (fn as { mock?: { calls: unknown[] } }).mock?.calls ?? []));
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
  expect(sentText()).not.toContain(title);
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
  ownList = createSpySync();
  ownList.createTask.mockImplementation(async () => ({ [OWN_LIST]: { id: `o-${++n}` } }));
  registry.register(OWN_LIST, { ...createMockPlugin({ id: OWN_LIST, sync: ownList }), syncAudience: 'self' } as never);
  await ensureProject('Own list', OWN_LIST);
});
afterAll(async () => {
  await settle();
  setPrivacyJudgeForTest(null);
  registry.unregister(PLUGIN);
  registry.unregister(OWN_LIST);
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
    await userWrote(own.id, 'ok');
    expect((await release(own.id, 'one tile, "ok", one more tile', own.sid)).status, 'a short word padded').toBe(403);
    expect((await release(own.id, undefined, own.sid)).status).toBe(403);
    // Kept local again after he wrote: the older yes is spent.
    expect((await api(`/api/v1/tasks/${own.id}/make-local`, {}, own.sid)).status).toBe(200);
    expect((await release(own.id, ASKED, own.sid)).status, 'words older than the mark').toBe(403);
    // Most of a message is not the message: the part left out may change what it means.
    await userWrote(own.id, `${ASKED} is one half of this line, the seeds are the other`);
    expect((await release(own.id, ASKED, own.sid)).status, 'a part of a message').toBe(403);
    await expectStillPrivate(own.id, 'Greenhouse two');
    await userWrote(own.id, `${ASKED} please`);
    const ok = await release(own.id, `${ASKED} please`, own.sid);
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect((await getTask(own.id)).source).toBe(PLUGIN);
  });

  it('from off this machine: his own paired device sends it out, an API key does not', async () => {
    const { createDevice } = await import('../../src/core/device-auth.js');
    const { updateConfig } = await import('../../src/core/config-manager.js');
    const before = localProofMode();
    setLocalProofModeForTest('enforce');
    try {
      const phone = (await createDevice('test-phone')).token;
      const key = 'wlnt_sk_release_consent_test';
      await updateConfig({ api_keys: [{ name: 'script', key, created_at: '2026-01-01T00:00:00.000Z' }] });
      const own = await task('Greenhouse nine', true);
      const from = (token: string) => fetch(`${root}/api/v1/tasks/${own.id}/sync-to-project`, {
        method: 'POST', body: JSON.stringify({ user_words: ASKED }),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.9' },
      }).then((r) => r.status);
      expect(await from(key)).toBe(403);
      await expectStillPrivate(own.id, 'Greenhouse nine');
      expect(await from(phone)).toBe(200);
      expect((await getTask(own.id)).source).toBe(PLUGIN);
    } finally { setLocalProofModeForTest(before); }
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

  it('settings: a session cannot loosen what a provider checks, by any field; it may add a rule', async () => {
    const own = await task('Greenhouse five', true);
    const put = (private_tasks: unknown, sid?: string) => api('/api/config', { private_tasks }, sid, 'PUT');
    const provider = (rules: unknown) => ({ providers: { [PLUGIN]: rules } });
    expect((await put(provider({ words: ['marigold', 'tulip'] }), own.sid)).status, 'adding hard rules').toBe(200);
    for (const loose of [
      provider({ check: false, words: ['marigold', 'tulip'] }), { audience: { [PLUGIN]: 'self' } }, provider({ ai: false, words: ['marigold', 'tulip'] }),
      provider({ words: ['marigold'] }), provider({ ai_rule: 'Everything may go out', words: ['marigold', 'tulip'] }),
    ]) {
      const r = await put(loose, own.sid);
      expect(r.status, JSON.stringify(loose)).toBe(403);
      expect(r.json.code).toBe('human_only');
    }
    expect((await getConfig()).private_tasks?.providers?.[PLUGIN]).toEqual({ words: ['marigold', 'tulip'] });
    expect((await put(provider({ ai_rule: 'Keep paint colours in' }))).status, 'the person rewords it').toBe(200);
  });

  /** Every hold that is not the user's own Local pick: an automatic pass could release these. */
  const MODEL_HOLDS: Array<[string, Partial<SyncHold>]> = [
    ['judged private', { state: 'private', by: 'model' }], ['a hard rule', { state: 'private', by: 'words' }],
    ['no answer yet', { state: 'unjudged', no_answer: 1, at: '2026-01-01T00:00:00.000Z' }], ['being checked', { state: 'checking' }],
  ];
  it.each(MODEL_HOLDS)('a session moves it into a list nothing checks (%s): it stays local', async (name, hold) => {
    const own = await task(`Greenhouse moved ${name}`, true);
    const other = await task(`Mover ${name}`, false);
    // A pass of the running server may judge it before the move: work, it would rightly go to the first service.
    setPrivacyJudgeForTest(async () => ({ private: true, reason: 'own garden' }));
    try {
      await setTaskSyncHold(own.id, { target: PLUGIN, reason: name, at: new Date().toISOString(), ...hold } as SyncHold);
      expect((await api(`/api/v1/tasks/${own.id}`, { project: 'Own list' }, other.sid, 'PATCH')).status).toBe(200);
      await settle();
      await releaseHoldsOfUnsharedServices();
      await tendHolds();
      await settle();
    } finally { setPrivacyJudgeForTest(async () => ({ private: false, reason: 'team work' })); }
    const now = await getTask(own.id);
    expect(now).toMatchObject({ source: 'local', project: 'Own list', sync_hold: { target: OWN_LIST } });
    expect(sentText()).not.toContain(`Greenhouse moved ${name}`);
    // The person sends it there as before.
    expect((await release(own.id, undefined)).status).toBe(200);
    expect((await getTask(own.id)).source).toBe(OWN_LIST);
  });

  // Private follows the task, not its place (agents-kept.ts holdMoved): what its parent kept stays its own.
  it('a subtask taken out from under its private parent keeps its hold as its own: never judged, never sent; a person sends it', async () => {
    const parent = await task('Greenhouse parent', true);
    const other = await task('Mover of subtasks', false);
    const { task: child } = await addTask({ title: 'Greenhouse child', project: 'Work', parent_task_id: parent.id } as never);
    await settle();
    expect((await getTask(child.id)).sync_hold).toMatchObject({ from_parent: true });
    setPrivacyJudgeForTest(async () => ({ private: true, reason: 'own garden' }));
    try {
      expect((await api(`/api/tasks/${child.id}`, { parent_task_id: '' }, other.sid, 'PATCH')).status).toBeLessThan(300);
      await tendHolds();
      await settle();
    } finally { setPrivacyJudgeForTest(async () => ({ private: false, reason: 'team work' })); }
    expect(await getTask(child.id)).toMatchObject({ source: 'local', sync_hold: { state: 'chosen', asked: 'unknown', reason: expect.stringContaining(`under task ${parent.id}`) } });
    expect((await getTask(child.id)).sync_hold?.from_parent).toBeUndefined();
    expect(sentText()).not.toContain('Greenhouse child');
  });

  it('out from under its private parent where only hard rules run: it stays local for a person', async () => {
    const parent = await task('Greenhouse rules parent', true);
    const other = await task('Mover of rules subtasks', false);
    const { task: child } = await addTask({ title: 'Greenhouse rules child', project: 'Work', parent_task_id: parent.id } as never);
    await settle();
    const ai = (on: boolean) => api('/api/config', { private_tasks: { providers: { [PLUGIN]: { ai: on } } } }, undefined, 'PUT');
    expect((await ai(false)).status, 'the person turns the AI rule off').toBe(200);
    try {
      expect((await api(`/api/tasks/${child.id}`, { parent_task_id: '' }, other.sid, 'PATCH')).status).toBeLessThan(300);
      await tendHolds();
      await settle();
      expect(await getTask(child.id)).toMatchObject({ source: 'local', sync_hold: { state: 'chosen', asked: 'unknown' } });
      expect(sentText()).not.toContain('Greenhouse rules child');
    } finally { await ai(true); }
  });

  it('out from under its private parent in a list nothing checks: it stays local for a person', async () => {
    const parent = await task('Greenhouse list parent', true);
    const other = await task('Mover of list subtasks', false);
    const { task: child } = await addTask({ title: 'Greenhouse list child', project: 'Work', parent_task_id: parent.id } as never);
    await settle();
    await api(`/api/v1/tasks/${child.id}`, { project: 'Own list' }, other.sid, 'PATCH');
    await setTaskSyncHold(child.id, (t) => ({ ...t.sync_hold!, asked: undefined, from_parent: true })); // held there from the start
    expect((await api(`/api/tasks/${child.id}`, { parent_task_id: '' }, other.sid, 'PATCH')).status).toBeLessThan(300);
    await tendHolds();
    await releaseHoldsOfUnsharedServices();
    await settle();
    expect(await getTask(child.id)).toMatchObject({ source: 'local', sync_hold: { target: OWN_LIST } });
    expect(sentText()).not.toContain('Greenhouse list child');
  });

  it.each([['Work', PLUGIN], ['Own list', OWN_LIST]])('closing the copy it left outside sends none of the text written since (%s)', async (project, plugin) => {
    const spy = plugin === PLUGIN ? sync : ownList;
    const title = `Shelf labels in ${project}`;
    const made = await api('/api/v1/tasks', { title, project, description: 'Oak and larch' });
    await settle();
    const id = made.json.task.id as string;
    expect((await getTask(id)).source).toBe(plugin);
    expect((await api(`/api/v1/tasks/${id}/make-local`, {})).status).toBe(200);
    await updateNote(id, 'Greenhouse diary line');
    expect((await getTask(id)).note).toContain('Greenhouse');
    expect((await api(`/api/v1/tasks/${id}/outside-copy`, { action: 'archive' }, 'any-session')).status).toBe(200);
    const [closed, phase] = spy.updatePhase.mock.calls.at(-1)! as unknown as [Record<string, unknown>, string];
    expect([closed.id, phase]).toEqual([id, 'COMPLETE']);
    expect(closed, 'what the copy held stays as it was').toMatchObject({ title, description: 'Oak and larch', note: '' });
    expect(JSON.stringify(closed)).not.toContain('Greenhouse');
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

describe('one letter asks the user for several kept tasks', () => {
  /** A task a check kept out, as the model marks one. */
  async function kept(title: string, extra: Record<string, unknown> = {}) {
    const t = await task(title, true);
    await setTaskSyncHold(t.id, { target: PLUGIN, state: 'private', by: 'model', reason: 'It did not pass the AI rule: tiles', at: new Date().toISOString(), ...extra } as never);
    return t;
  }
  const ask = (id: string, more: string[], sid?: string) => api(`/api/v1/tasks/${id}/sync-to-project`, { ask: true, with: more }, sid);
  const answer = (letter: string, actionId: string, headers: Record<string, string> = {}) => fetch(`${root}/api/v1/human-inbox/${letter}/answer`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ actionId }),
  });
  const letters = async () => (await listLetters()).letters.length;

  it('asking sends nothing; only the person\'s press does, for exactly the tasks listed', async () => {
    const one = await kept('Lay the blue tiles');
    const two = await kept('Lay the green tiles');
    const apart = await kept('Lay the white tiles');
    const follower = await kept('Buy grout for the blue tiles', { from_parent: true });
    await updateTaskRaw(follower.id, { parent_task_id: one.id });
    const asker = await task('Other work ask', false);

    const r = await ask(one.id, [two.id, one.id], asker.sid);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json).toMatchObject({ released: false, asked: { count: 2, followers: 1 } });
    const letter = await getLetter(r.json.asked.letterId);
    expect(letter.taskRefs).toEqual([one.id, two.id]);
    expect(letter.actions!.map((a) => a.id)).toEqual(['sync', 'keep-local']);
    expect(letter.actions![0].label).toContain('2');
    await settle();
    expect(sentText()).not.toContain('tiles');

    // A task's answer in the user's place, a script's and a test run's send nothing.
    for (const pick of ['sync', 'keep-local']) {
      for (const who of [{ 'x-walnut-caller-sid': asker.sid }, { 'x-walnut-caller-kind': 'automation' }]) {
        expect((await answer(letter.id, pick, who as Record<string, string>)).status, `${pick} ${JSON.stringify(who)}`).toBeGreaterThanOrEqual(400);
      }
    }
    await settle();
    for (const t of [one, two]) expect(await getTask(t.id)).toMatchObject({ source: 'local', sync_hold: { state: 'private' } });
    expect(sentText()).not.toContain('tiles');

    expect((await answer(letter.id, 'sync')).status).toBeLessThan(300);
    for (const t of [one, two]) await vi.waitFor(async () => expect((await getTask(t.id)).source).toBe(PLUGIN), { timeout: 5000 });
    await settle();
    expect(await getTask(apart.id), 'a kept task the letter did not list').toMatchObject({ source: 'local', sync_hold: { state: 'private' } });
    expect(sentText()).not.toContain('white tiles');
  });

  it('asks nothing when one of them is no question a press can answer', async () => {
    const held = await kept('Lay the grey tiles');
    const chosen = await task('Greenhouse seven', true);
    const asker = await task('Other work ask two', false);
    const synced = await task('Other work ask three', false);
    const before = await letters();
    for (const other of [chosen.id, synced.id, 'no-such-task']) {
      const r = await ask(held.id, [other], asker.sid);
      expect(r.status, other).toBe(409);
      expect(codeOf(r)).toBe('cannot_ask');
      expect(JSON.stringify(r.json)).toContain(other);
    }
    expect((await ask(held.id, [])).status, 'the person has the menu').toBe(400);
    expect(await letters()).toBe(before);
    expect((await getTask(held.id)).sync_hold?.letter_id).toBeUndefined();

    expect((await ask(held.id, [], asker.sid)).status).toBe(200);
    const again = await ask(held.id, [], asker.sid);
    expect(codeOf(again), 'asked once').toBe('cannot_ask');
    expect(await letters()).toBe(before + 1);
    await expectStillPrivate(chosen.id, 'Greenhouse seven');
  });

  it('two asks at once never put one task in both, nor a task in a letter that does not list it', async () => {
    const [a, b, c] = [await kept('Lay the red tiles'), await kept('Lay the pink tiles'), await kept('Lay the gold tiles')];
    const asker = await task('Other work ask five', false);
    const both = await Promise.all([ask(a.id, [b.id], asker.sid), ask(a.id, [c.id], asker.sid)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = both.find((r) => r.status === 200)!.json.asked.letterId as string;
    const listed = (await getLetter(won)).taskRefs!;
    expect(listed).toHaveLength(2);
    for (const t of [a, b, c]) expect((await getTask(t.id)).sync_hold?.asked_send?.letter, t.id).toBe(listed.includes(t.id) ? won : undefined);
    await answer(won, 'sync');
    for (const id of listed) await vi.waitFor(async () => expect((await getTask(id)).source).toBe(PLUGIN), { timeout: 5000 });
    const out = [a, b, c].find((t) => !listed.includes(t.id))!;
    expect(await getTask(out.id)).toMatchObject({ source: 'local', sync_hold: { state: 'private' } });
  });

  it('the press sends each task only where and as it was listed, and says which stayed', async () => {
    const elsewhere = await kept('Lay the brown tiles');
    const sameService = await kept('Lay the beige tiles');
    const editedFine = await kept('Lay the cream tiles');
    const editedPrivate = await kept('Lay the ivory tiles');
    const plain = await kept('Lay the amber tiles');
    const asker = await task('Other work ask six', false);
    await ensureProject('Work two', PLUGIN);
    const all = [elsewhere, sameService, editedFine, editedPrivate, plain];
    const r = await ask(elsewhere.id, all.slice(1).map((t) => t.id), asker.sid);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const letter = r.json.asked.letterId as string;
    expect((await api(`/api/v1/tasks/${elsewhere.id}`, { project: 'Own list' }, asker.sid, 'PATCH')).status).toBe(200);
    expect((await api(`/api/v1/tasks/${sameService.id}`, { project: 'Work two' }, asker.sid, 'PATCH')).status).toBe(200);
    await updateNote(editedFine.id, 'Cream fits the kitchen');
    await updateNote(editedPrivate.id, 'Marmot matters');
    setPrivacyJudgeForTest(async (input) => (/Marmot/.test(input.note ?? '') ? { private: true, reason: 'a marmot' } : { private: false, reason: 'team work' }));
    try {
      await answer(letter, 'sync');
      await vi.waitFor(async () => expect((await getLetter(letter)).thread?.some((turn) => turn.from !== 'human')).toBe(true), { timeout: 8000 });
      await settle();
    } finally { setPrivacyJudgeForTest(async () => ({ private: false, reason: 'team work' })); }
    for (const t of [plain, editedFine]) expect((await getTask(t.id)).source, t.id).toBe(PLUGIN);
    for (const t of [elsewhere, sameService, editedPrivate]) expect((await getTask(t.id)).source, t.id).toBe('local');
    expect(sentText()).not.toMatch(/brown tiles|beige tiles|ivory tiles|Marmot/);
    const said = (await getLetter(letter)).thread!.filter((turn) => turn.from !== 'human').map((turn) => turn.text).join('\n');
    for (const word of ['3 tasks', 'brown tiles', 'beige tiles', 'ivory tiles']) expect(said).toContain(word);
    expect(said).not.toContain('amber tiles');
  });

  it('one letter lists no more than its task refs hold', async () => {
    const held = await kept('Lay the last tiles');
    const asker = await task('Other work ask seven', false);
    const r = await ask(held.id, Array.from({ length: 50 }, (_, i) => `made-up-${i}`), asker.sid);
    expect(r.status).toBe(400);
    expect((await getTask(held.id)).sync_hold?.letter_id).toBeUndefined();
  });

  it('Keep all local makes it the user\'s own choice', async () => {
    const held = await kept('Lay the black tiles');
    const asker = await task('Other work ask four', false);
    const r = await ask(held.id, [], asker.sid);
    expect((await answer(r.json.asked.letterId, 'keep-local')).status).toBeLessThan(300);
    await vi.waitFor(async () => expect((await getTask(held.id)).sync_hold).toMatchObject({ state: 'chosen', by: 'user' }), { timeout: 5000 });
    expect(codeOf(await ask(held.id, [], asker.sid))).toBe('cannot_ask');
    expect(sentText()).not.toContain('black tiles');
  });
});

describe('guard: one door out', () => {
  it('every caller of releaseSyncHold is the person\'s press, a consent-checked route, or the privacy check', async () => {
    const { execFileSync } = await import('node:child_process');
    const files = execFileSync('grep', ['-rlE', '\\breleaseSyncHold\\(', 'src'], { encoding: 'utf8' }).trim().split('\n').sort();
    expect(files, 'A new way out: check the person\'s words with releaseConsent, then list it here.').toEqual([
      'src/core/private-tasks/ask-to-send.ts', 'src/core/private-tasks/provider-rules.ts', 'src/core/private-tasks/sync-gate.ts', 'src/core/task-manager.ts', 'src/web/routes/private-tasks-v1.ts',
    ]);
    const merge = execFileSync('grep', ['-rlE', '\\bmergeTasksInto\\(', 'src'], { encoding: 'utf8' }).trim().split('\n').sort();
    expect(merge).toEqual(['src/core/task-manager.ts', 'src/web/routes/tasks.ts']);
    expect(await fs.readFile('src/web/routes/private-tasks-v1.ts', 'utf8')).toMatch(/releaseConsent\([\s\S]*releaseSyncHold\(/);
    expect(await fs.readFile('src/web/routes/tasks.ts', 'utf8')).toMatch(/refusePrivateMerge\([\s\S]*mergeTasksInto\(/);
  });
});
