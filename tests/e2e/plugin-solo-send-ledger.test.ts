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

  it('a ledger that cannot be read back refuses every counted send until the person says they checked, and who said so is kept', async () => {
    // Damage with no op id in it and no good copy: the one case with nothing left to hold the ids.
    await stopServer();
    await fs.rm(`${LEDGER()}.bak`, { force: true });
    await fs.writeFile(LEDGER(), Buffer.from([0x00, 0xff, 0xfe, 0x00, 0x01]));
    server = await startServer({ port: 0, dev: true });
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'mail' ? 'devbox' : null) });
    await vi.waitFor(async () => expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'blocked-1' })).status).not.toBe(404), { timeout: 30_000, interval: 100 });
    const refused = await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'blocked-2' });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(refused.json)).toMatch(/damaged|cannot be read/);
    const { listNotifications } = await import('../../src/core/notifications/store.js');
    await vi.waitFor(async () => expect((await listNotifications()).feed.some((n) => n.dedupKey === 'solo-send-ledger-blocked')).toBe(true), { timeout: 15_000, interval: 100 });

    // Only an explicit "I checked" starts it again.
    expect((await api('POST', '/api/plugin-runtime/send-ledger/reset', {})).status).toBe(400);
    expect((await api('POST', '/api/plugin-runtime/send-ledger/reset', { checked: true })).status).toBe(200);
    expect((await ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId: 'after-reset' })).status).toBe(200);
    const file = JSON.parse(await fs.readFile(LEDGER(), 'utf8')) as { resets?: Array<{ by: string; at: string }> };
    expect(file.resets).toHaveLength(1);
    expect(file.resets![0]!.by).toBeTruthy();
    // A good ledger is never wiped by the same route.
    expect((await api('POST', '/api/plugin-runtime/send-ledger/reset', { checked: true })).status).toBe(409);
    await vi.waitFor(async () => expect((await listNotifications()).feed.find((n) => n.dedupKey === 'solo-send-ledger-blocked')?.resolved).toBe('recovered'), { timeout: 15_000, interval: 100 });
  });
});
