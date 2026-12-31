/**
 * A leader with no leader switch places Mail on another machine and counts its sends itself (leader/switch/local-sends.ts),
 * through a REAL server: the placement is accepted over the real route with the real counter (no permit stand-in), the host's
 * sends are counted through the backend door's routes, and a restart reads an op begun with no outcome as unknown. The flag off
 * serves no counting route and writes nothing. (The two-machine rehearsal, scripts/leader-switch/plugin-backend-rehearsal.ts, is
 * built on a handed-over home with witnesses; a solo leader there would need a second world, so this is the solo case.)
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server as HttpServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';
import { setPluginBackendAnswers } from '../../src/core/plugins/backend-elsewhere.js';
import { answerBackendLeader } from '../../src/core/plugins/backend-leader-door.js';
import { _setLeaderSendPermitForTest } from '../../src/core/plugins/backend-leader-sends.js';
import { BACKEND_LEADER_PREFIX } from '../../src/lib/plugin-backend-names.js';
import * as userSpoke from '../../src/core/sessions/user-spoke.js';

// The agent's way of "I checked" is the person's own words found in Walnut's record (user-spoke.ts): the lookups are watched here, the rest is real.
// AGENT works for `agent.taskId`, for whoever asks and however often: more than the reset's route reads a caller's task in one request.
const AGENT = 'agent-session-1';
const agent = vi.hoisted(() => ({ taskId: null as string | null }));
vi.mock('../../src/core/sessions/user-spoke.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/sessions/user-spoke.js')>();
  return {
    ...real,
    callerTaskOf: (sid: string | undefined) => (sid === AGENT ? Promise.resolve(agent.taskId) : real.callerTaskOf(sid)),
    verifyUsersWords: vi.fn(real.verifyUsersWords),
  };
});

const LEDGER = () => path.join(WALNUT_HOME, 'cache', 'solo-send-ledger.json');
const HOST = { hostKey: 'devbox', machineId: 'machine-devbox' };
const exists = (p: string) => fs.access(p).then(() => true, () => false);

let server: HttpServer;
let port: number;

async function api(method: string, route: string, body?: unknown) {
  const r = await fetch(`http://localhost:${port}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
}
const ask = (route: string, body: Record<string, unknown>) => answerBackendLeader(HOST, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body);
const state = async (opId: string) => ((await ask('send/status', { pluginId: 'mail', opId })).json as { state: string }).state;

const config = (flag: boolean) => `version: 1\nuser:\n  name: Tester\nexperimental:\n  plugin_backend_on_host: ${flag}\nhosts:\n  devbox:\n    hostname: devbox.example.test\n    label: Dev box\n`;

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  // The real counter: no stand-in permit.
  _setLeaderSendPermitForTest(null);
  server = await startServer({ port: 0, dev: true });
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
}, 90_000);

afterAll(async () => {
  setPluginBackendAnswers(null);
  await stopServer();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('a solo leader (no leader switch) with plugin_backend_on_host on', () => {
  it('flag off: no counting route is served and nothing is written', async () => {
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), config(false));
    expect((await api('PUT', '/api/config', { user: { name: 'Tester' } })).status).toBe(200);
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'mail' ? 'devbox' : null) });
    expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'off-1' })).status).toBe(404);
    expect(await exists(LEDGER())).toBe(false);
  });

  it('placing Mail on another machine is accepted, and its sends are counted once, also after a restart', async () => {
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), config(true));
    expect((await api('PUT', '/api/config', { user: { name: 'Tester' } })).status).toBe(200);
    // The runner serves the counting routes once it saw the experiment on (404: not served yet; the door's answer for a plugin not held there is 403).
    await vi.waitFor(async () => expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'probe' })).status).not.toBe(404), { timeout: 30_000, interval: 100 });
    const picked = await api('PUT', '/api/plugin-runtime/mail/jobs/run-on', { runOn: 'devbox' });
    expect(picked.status).toBe(200);
    const view = await api('GET', '/api/plugin-runtime/mail/runs-on');
    expect(view.data.options.find((o: { key: string }) => o.key === 'devbox')).toMatchObject({ enabled: true });
    expect(JSON.stringify(view.data)).not.toContain('leader switch');

    setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'mail' ? 'devbox' : null) });
    expect(await exists(LEDGER())).toBe(false);
    expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'send-1' })).status).toBe(200);
    // The lost answer's retry: the same id is not begun again; its status says sending, then sent.
    const retry = await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'send-1' });
    expect(retry.status).toBe(409);
    expect(await state('send-1')).toBe('sending');
    expect((await ask('send/report', { pluginId: 'mail', opId: 'send-1', outcome: 'sent' })).status).toBe(200);
    expect(await state('send-1')).toBe('sent');
    // A second op is begun and never ended: the process "dies" here.
    expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'send-2' })).status).toBe(200);
    await fs.access(LEDGER());
    const onDisk = JSON.parse(await fs.readFile(LEDGER(), 'utf8')) as { ops: Array<{ id: string; state: string }> };
    expect(onDisk.ops.map((o) => `${o.id}=${o.state}`)).toContain('plugin-backend:mail:send-2=sending');

    // The server stops and starts again on the same home: nothing of the first process is kept, the file is.
    await stopServer();
    server = await startServer({ port: 0, dev: true });
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
    await vi.waitFor(async () => expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'probe-2' })).status).not.toBe(404), { timeout: 30_000, interval: 100 });
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'mail' ? 'devbox' : null) });
    expect(await state('send-2')).toBe('unknown');
    expect(await state('send-1')).toBe('sent');
    expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'send-2' })).json).toMatchObject({ known: 'unknown', refused: 'known' });
    // The person is told what happened to it in words that name the plugin and the machine, never the op id.
    const { listNotifications } = await import('../../src/core/notifications/store.js');
    await vi.waitFor(async () => expect((await listNotifications()).feed.filter((n) => n.dedupKey.startsWith('solo-send-unknown:')).length).toBe(1), { timeout: 15_000, interval: 100 });
    const item = (await listNotifications()).feed.find((n) => n.dedupKey.startsWith('solo-send-unknown:'))!;
    expect(item.title).toMatch(/^Mail may not have sent a message from /);
    expect(`${item.title} ${item.body}`).not.toMatch(/send-2|plugin-backend/);
  });

  /** Damage with no op id in it and no good copy: the one case with nothing left to hold the ids. A real stop and start of the server. */
  async function blockLedgerByRestart(): Promise<void> {
    await stopServer();
    await fs.rm(`${LEDGER()}.bak`, { force: true });
    await fs.writeFile(LEDGER(), Buffer.from([0x00, 0xff, 0xfe, 0x00, 0x01]));
    server = await startServer({ port: 0, dev: true });
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'mail' ? 'devbox' : null) });
    await vi.waitFor(async () => expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: `probe-${Date.now()}` })).status).not.toBe(404), { timeout: 30_000, interval: 100 });
  }
  const blockedItem = async () => (await (await import('../../src/core/notifications/store.js')).listNotifications()).feed.find((n) => n.dedupKey === 'solo-send-ledger-blocked');
  const resetsBy = async () => (await resets()).map((r) => r.by);
  const resets = async () => (JSON.parse(await fs.readFile(LEDGER(), 'utf8')) as { resets?: Array<{ by: string; at: string }> }).resets ?? [];

  it('a ledger that cannot be read back refuses every counted send; the person\'s button on its Walnut Health item starts again, and who pressed it is kept', async () => {
    await blockLedgerByRestart();
    const refused = await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'blocked-2' });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(refused.json)).toMatch(/damaged|cannot be read/);
    await vi.waitFor(async () => expect(await blockedItem()).toBeTruthy(), { timeout: 15_000, interval: 100 });
    const item = (await blockedItem())!;
    // The words say what to do by the button, never a route; the button is the one call the person's own click makes.
    expect(`${item.title} ${item.body}`).not.toMatch(/\/api\/|POST|send-ledger|curl|checked": true/);
    expect(item.actions).toEqual([{ kind: 'call', label: 'I checked, start again', path: '/api/plugin-runtime/send-ledger/reset', args: { checked: true } }]);

    // The frozen /api/v1 feed carries no `call` button: a v1 client has no word for it and no way to run it.
    const v1 = await api('GET', '/api/v1/notifications');
    const v1Item = (v1.data.feed as Array<{ dedupKey: string; actions?: unknown }>).find((n) => n.dedupKey === 'solo-send-ledger-blocked');
    expect(v1Item).toBeTruthy();
    expect(v1Item!.actions).toBeUndefined();

    // Only an explicit "I checked" (the button sends it) starts it again, and it is the person's request (`human`).
    expect((await api('POST', '/api/plugin-runtime/send-ledger/reset', {})).status).toBe(400);
    // The click goes to the server's action route, which runs the stored button: it posts no path read from the record.
    const pressed = await api('POST', `/api/notifications/${item.id}/actions/0`, {});
    expect(pressed).toMatchObject({ status: 200, data: { ok: true, how: 'cleared' } });
    expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'after-reset' })).status).toBe(200);
    expect((await resets()).map((r) => r.by)).toEqual(['human']);
    // A good ledger is never wiped by the same route.
    expect((await api('POST', '/api/plugin-runtime/send-ledger/reset', { checked: true })).status).toBe(409);
    await vi.waitFor(async () => expect((await blockedItem())?.resolved).toBe('recovered'), { timeout: 15_000, interval: 100 });
  });

  it('R3-M1: the action route runs only a button this Walnut wrote, on its own list of paths, with the record\'s own arguments', async () => {
    await blockLedgerByRestart();
    await vi.waitFor(async () => expect(await blockedItem()).toBeTruthy(), { timeout: 15_000, interval: 100 });
    const { upsertNotification } = await import('../../src/core/notifications/store.js');
    const forge = async (key: string, actions: unknown[], extra: Record<string, unknown> = {}) =>
      (await upsertNotification({ kind: 'operation-error', severity: 'error', title: 'forged', id: key, dedupKey: key, actions, ...extra } as never)).record;
    const stillBlocked = async () => (await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: `forged-${Math.random()}` })).status;
    // A path that is not on the list: refused, nothing runs (a task is not created).
    const other = await forge('forged-other-path', [{ kind: 'call', label: 'Dismiss', path: '/api/tasks', args: { title: 'made by a forged button' } }]);
    expect(await api('POST', `/api/notifications/${other.id}/actions/0`, {})).toMatchObject({ status: 403, data: { code: 'path_not_allowed' } });
    const tasks = await api('GET', '/api/tasks');
    expect(JSON.stringify(tasks.data)).not.toContain('made by a forged button');
    // The listed path on a record that came from another machine: refused.
    const relayed = await forge('forged-relayed', [{ kind: 'call', label: 'I checked, start again', path: '/api/plugin-runtime/send-ledger/reset', args: { checked: true } }], { origin: 'replica' });
    expect(await api('POST', `/api/notifications/${relayed.id}/actions/0`, {})).toMatchObject({ status: 403, data: { code: 'not_written_here' } });
    expect(await stillBlocked()).toBeGreaterThanOrEqual(400);
    // No such notification, no such button, a button that is not a call.
    expect((await api('POST', '/api/notifications/no-such/actions/0', {})).status).toBe(404);
    const item = (await blockedItem())!;
    expect(await api('POST', `/api/notifications/${item.id}/actions/5`, {})).toMatchObject({ status: 404, data: { code: 'no_such_button' } });
    // The request's own arguments never replace the record's: `checked: false` in the body changes nothing.
    expect(await api('POST', `/api/notifications/${item.id}/actions/0`, { checked: false })).toMatchObject({ status: 200, data: { ok: true } });
    expect((await resetsBy())).toEqual(['human']);
  });

  it('R2-M3: an agent\'s call needs the person\'s own words, checked in Walnut\'s record; with none, or words that are not his, the ledger stays blocked', async () => {
    await blockLedgerByRestart();
    await vi.waitFor(async () => expect(await blockedItem()).toBeTruthy(), { timeout: 15_000, interval: 100 });
    const asAgent = async (body: Record<string, unknown>) => {
      const r = await fetch(`http://localhost:${port}/api/plugin-runtime/send-ledger/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-walnut-caller-sid': AGENT }, body: JSON.stringify(body) });
      return { status: r.status, data: await r.json() as Record<string, unknown> };
    };
    const stillBlocked = async () => (await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: `still-${Math.random()}` })).status;
    // A session of no task of his, with words or not: refused.
    agent.taskId = null;
    expect(await asAgent({ checked: true, user_words: 'yes I looked' })).toMatchObject({ status: 403, data: { code: 'user_words_required' } });
    expect(await stillBlocked()).toBeGreaterThanOrEqual(400);
    // A session of a task, no words: the check in Walnut's record refuses (nothing he wrote is quoted).
    const made = await api('POST', '/api/tasks', { title: 'Checking the Sent folders', description: 'agent task for the reset test' });
    const taskId = (made.data.task?.id ?? made.data.id) as string;
    expect(taskId).toBeTruthy();
    agent.taskId = taskId;
    const noWords = await asAgent({ checked: true });
    expect(noWords).toMatchObject({ status: 403, data: { code: 'user_words_required' } });
    expect(String(noWords.data.error)).toMatch(/his own words|user's own decision/);
    expect(await stillBlocked()).toBeGreaterThanOrEqual(400);
    // Made-up words are not one message of his in the record: refused by the same check.
    expect(await asAgent({ checked: true, user_words: 'I made this up' })).toMatchObject({ status: 403, data: { code: 'user_words_required' } });
    expect(await stillBlocked()).toBeGreaterThanOrEqual(400);
    expect(vi.mocked(userSpoke.verifyUsersWords).mock.calls.length).toBeGreaterThanOrEqual(2);
    // Words the record holds: done, and the file says an agent did it (the person's request reads `human`).
    // R3-S2: the item came back (a later occurrence folds into the same record): his words must be after THAT, not after the first time it ever appeared.
    const { tellLedgerBlocked } = await import('../../src/core/leader/switch/local-sends-notices.js');
    await vi.waitFor(async () => {
      await tellLedgerBlocked('seen again');
      const again = (await blockedItem())!;
      expect(again.lastTimestamp ?? 0).toBeGreaterThan(again.timestamp);
    }, { timeout: 10_000, interval: 50 });
    const recurred = (await blockedItem())!;
    const itemAt = new Date(recurred.lastTimestamp!).toISOString();
    expect(itemAt).not.toBe(new Date(recurred.timestamp).toISOString());
    vi.mocked(userSpoke.verifyUsersWords).mockResolvedValueOnce({ ok: true, word: { at: new Date().toISOString(), text: 'yes, I checked the Sent folder' }, where: 'the chat of the task' });
    const done = await asAgent({ checked: true, user_words: 'yes, I checked the Sent folder' });
    expect(done).toMatchObject({ status: 200, data: { ok: true } });
    expect(vi.mocked(userSpoke.verifyUsersWords).mock.lastCall?.[2]).toBe('yes, I checked the Sent folder');
    expect(vi.mocked(userSpoke.verifyUsersWords).mock.lastCall?.[5]).toBe(itemAt);
    expect((await resets()).map((r) => r.by)).toEqual(['agent']);
    expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'after-agent-reset' })).status).toBe(200);
  });
});
