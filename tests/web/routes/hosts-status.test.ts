/**
 * /api/hosts — the hydrate + retry endpoints behind the host status UI.
 *
 * Two contracts pinned here: the GET is CHEAP and side-effect free (a status
 * read that dialled would turn every render into an ssh storm), and the POST is
 * the deliberate human retry (clear the throttle cache, hand the host to the
 * warmup, answer immediately — progress arrives over the WS).
 *
 * The daemon is faked at the module boundary: no ssh is spawned.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';

let cloudMode = false;
vi.mock('../../../src/constants.js', () => {
  const base = createMockConstants('walnut-hosts-route');
  return { ...base, get CLOUD_MODE() { return cloudMode; } };
});

// Where each host's connect stands, per test.
let states: Record<string, { connected?: boolean; phase?: string; phaseElapsedMs?: number; connectElapsedMs?: number; error?: string; retryInMs?: number }> = {};
const clearFailureCache = vi.fn();
const getDaemonConnection = vi.fn(async () => ({}));
// The pooled connection the host preflight asks (null = not connected).
let pooled: Record<string, { hasCapability: (c: string) => boolean; send: ReturnType<typeof vi.fn> } | null> = {};

vi.mock('../../../src/providers/daemon-connection.js', () => ({
  clearDaemonFailureCache: (host?: string) => clearFailureCache(host),
  // Wrapped: host-connect-action.ts imports this module at load, before the
  // vi.fn above is initialized (a bare reference would hit the TDZ).
  getDaemonConnection: (...args: unknown[]) => (getDaemonConnection as (...a: unknown[]) => unknown)(...args),
  cancelReconnectBackoff: () => false,
  reconnectHostNow: () => null,
  getConnectedDaemonConnection: (host: string) => pooled[host] ?? null,
  getDaemonConnectState: (host: string) => ({
    host,
    connected: states[host]?.connected ?? false,
    phase: states[host]?.phase ?? 'idle',
    phaseElapsedMs: states[host]?.phaseElapsedMs ?? 0,
    connectElapsedMs: states[host]?.connectElapsedMs ?? 0,
    ...(states[host]?.error ? { error: states[host]!.error } : {}),
    ...(states[host]?.retryInMs !== undefined ? { retryInMs: states[host]!.retryInMs } : {}),
  }),
}));

let bridgeConnected = new Set<string>();
const bridgeRequest = vi.fn();
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeForHost: (alias: string) => ({ connected: bridgeConnected.has(alias) }),
  bridgeRequest: (...args: unknown[]) => bridgeRequest(...args),
}));

vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({
    hosts: {
      devbox: { hostname: 'devbox.example.test', user: 'builder', label: 'Big dev box' },
      marina: { hostname: 'marina.example.test' },
      off: { hostname: 'off.example.test', enabled: false },
      'acme-1': { hostname: 'acme-1.example.test', discovered: true },
      __local__: { hostname: 'localhost' },
    },
  }),
}));

import express from 'express';
import request from 'supertest';
import { signInReminderAt } from '../../../src/core/hosts/cert-warning-time.js';
import { hostsRouter } from '../../../src/web/routes/hosts.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { setHostWarmup } from '../../../src/core/hosts/host-warmup-registry.js';
import type { HostWarmup } from '../../../src/core/hosts/host-warmup.js';
import type { HostStatus } from '../../../src/core/hosts/host-status.js';
import { clearHostReadiness, getHostReadiness, hostAutofixRound, refreshHostReadiness } from '../../../src/core/hosts/host-readiness.js';
import { claudeCliFloorFor } from '../../../src/core/hosts/claude-version-floor.js';
import { DEFAULT_MODEL } from '../../../src/model/providers/defaults.js';

/** The mocked config names no model, so hosts are judged by the built-in default's floor, whichever model that is. */
const FLOOR = claudeCliFloorFor(DEFAULT_MODEL)!;

/** A fresh AL2-class host: npm claude, no working node, no compiler, no dtach. */
const NPM_NO_NODE_REPLY = {
  ok: true,
  claude: { found: true, path: '/home/dev/.local/bin/claude', kind: 'npm', needsNode: true, nodeFound: false },
  compiler: { found: false },
  dtach: { found: false },
};
function preflightConn(caps: string[] = ['preflight-v1'], reply: Record<string, unknown> = NPM_NO_NODE_REPLY) {
  return { hasCapability: (c: string) => caps.includes(c), send: vi.fn(async () => reply) };
}

/**
 * A host whose daemon can fix things (hostfix-v1) but whose fixes both fail: the
 * installer cannot download, and sudo wants a password. Nothing runs anywhere.
 */
function fixingConn() {
  const send = vi.fn(async (cmd: string, params: Record<string, unknown> = {}) => {
    if (cmd === 'host.preflight') return NPM_NO_NODE_REPLY;
    if (params.action === 'install-claude-native') {
      return { ok: true, result: { action: 'install-claude-native', ok: false, error: 'download-failed', manualCommand: 'curl -fsSL https://claude.ai/install.sh | bash', log: 'curl: (6) Could not resolve host', durationMs: 4 } };
    }
    return { ok: true, result: { action: 'install-compiler', ok: false, error: 'needs-password', needsPassword: true, manualCommand: 'sudo yum install -y gcc glibc-devel', log: 'sudo: a password is required', durationMs: 2 } };
  });
  return { hasCapability: (c: string) => c === 'preflight-v1' || c === 'hostfix-v1', send };
}
const fixCalls = (send: ReturnType<typeof vi.fn>) => send.mock.calls.filter((c) => c[0] === 'host.fix').map((c) => (c[1] as { action: string }).action);

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/hosts', hostsRouter);
  app.use(errorHandler);
  return app;
}

const kick = vi.fn(async () => {});
function installWarmup(snapshot: Record<string, { state: string; at: number }> = {}) {
  setHostWarmup({
    kick,
    snapshot: () => snapshot,
    stateOf: (key: string) => snapshot[key]?.state,
    credentialRetryAt: () => undefined,
  } as unknown as HostWarmup);
}

function byHost(hosts: HostStatus[]): Record<string, HostStatus> {
  return Object.fromEntries(hosts.map((h) => [h.host, h]));
}

beforeEach(() => {
  cloudMode = false;
  states = {};
  bridgeConnected = new Set();
  bridgeRequest.mockReset();
  clearFailureCache.mockClear();
  getDaemonConnection.mockClear();
  kick.mockClear();
  setHostWarmup(null);
  pooled = {};
  clearHostReadiness();
});

describe('GET /api/hosts/status', () => {
  it('lists the picker hosts: disabled excluded, discovered included, __local__ never', async () => {
    const res = await request(createApp()).get('/api/hosts/status');
    expect(res.status).toBe(200);
    expect(res.body.hosts.map((h: HostStatus) => h.host).sort()).toEqual(['acme-1', 'devbox', 'marina']);
  });

  it('never starts a connect (a status read must not dial)', async () => {
    await request(createApp()).get('/api/hosts/status');
    expect(getDaemonConnection).not.toHaveBeenCalled();
  });

  it('answers idle for a host nothing has touched yet', async () => {
    const res = await request(createApp()).get('/api/hosts/status');
    const devbox = byHost(res.body.hosts).devbox;
    expect(devbox).toMatchObject({
      host: 'devbox', label: 'Big dev box', hostname: 'devbox.example.test',
      user: 'builder', connected: false, phase: 'idle',
    });
    expect(devbox.steps.every((s) => s.status === 'todo')).toBe(true);
    expect(devbox.note).toBeUndefined();
  });

  it('answers a mid-connect host with its step list and the first-connect note', async () => {
    states.devbox = { phase: 'upload', phaseElapsedMs: 8_000, connectElapsedMs: 21_000 };
    const res = await request(createApp()).get('/api/hosts/status');
    const devbox = byHost(res.body.hosts).devbox;
    expect(devbox.phase).toBe('upload');
    expect(devbox.phaseLabel).toContain('Big dev box');
    expect(devbox.steps.find((s) => s.phase === 'upload')?.status).toBe('active');
    expect(devbox.steps.find((s) => s.phase === 'ssh')?.status).toBe('done');
    expect(devbox.steps.find((s) => s.phase === 'tunnel')?.status).toBe('todo');
    expect(devbox.note).toContain('minute');
    expect(devbox.connectElapsedMs).toBe(21_000);
  });

  it('answers a failed host with the cause, the next step and the retry clock', async () => {
    states.devbox = { phase: 'failed', error: 'Permission denied (publickey)', retryInMs: 38_000 };
    const res = await request(createApp()).get('/api/hosts/status');
    const devbox = byHost(res.body.hosts).devbox;
    expect(devbox).toMatchObject({
      phase: 'failed', kind: 'auth', error: 'Permission denied (publickey)', retryInMs: 38_000,
    });
    expect(devbox.hint).toContain('ssh builder@devbox.example.test');
  });

  it('answers a connected host with every step done', async () => {
    states.marina = { connected: true, phase: 'connected' };
    const res = await request(createApp()).get('/api/hosts/status');
    const marina = byHost(res.body.hosts).marina;
    expect(marina.connected).toBe(true);
    expect(marina.steps.every((s) => s.status === 'done')).toBe(true);
    expect(marina.label).toBe('marina');   // no label configured → the alias
  });

  it('carries the readiness problems of a connected host whose daemon has preflight-v1', async () => {
    states.devbox = { connected: true, phase: 'connected' };
    pooled.devbox = preflightConn();
    await refreshHostReadiness('devbox');
    const res = await request(createApp()).get('/api/hosts/status');
    const devbox = byHost(res.body.hosts).devbox;
    expect(devbox.readiness?.claude).toMatchObject({ found: true, kind: 'npm', needsNode: true, nodeFound: false });
    expect(devbox.readiness?.problems.map((p) => p.kind)).toEqual(['claude_needs_node', 'compiler_missing']);
    expect(devbox.readiness?.problems[0].commands).toEqual(['curl -fsSL https://claude.ai/install.sh | bash']);
    // Other hosts say nothing.
    expect(byHost(res.body.hosts).marina.readiness).toBeUndefined();
  });

  it('carries sign-in and the version floor: the new claude fields ride the status, worded with the configured host', async () => {
    states.devbox = { connected: true, phase: 'connected' };
    pooled.devbox = preflightConn(['preflight-v1'], {
      ok: true,
      claude: {
        found: true, path: '/home/builder/.local/bin/claude', kind: 'native', needsNode: false, version: '2.1.258',
        auth: 'not-logged-in', authDetail: 'claude auth status: not logged in', versionOk: false, minVersion: FLOOR.minVersion, installMethod: 'native',
      },
      compiler: { found: true, name: 'gcc' },
      dtach: { found: true, path: '/usr/bin/dtach' },
    });
    await refreshHostReadiness('devbox', { autofix: false });
    const res = await request(createApp()).get('/api/hosts/status');
    const r = byHost(res.body.hosts).devbox.readiness!;
    expect(r.claude).toMatchObject({ auth: 'not-logged-in', versionOk: false, minVersion: FLOOR.minVersion, installMethod: 'native', version: '2.1.258' });
    expect(r.problems).toEqual([
      { kind: 'claude_outdated', message: `Claude Code on Big dev box is 2.1.258, but ${FLOOR.model} needs ${FLOOR.minVersion} or newer.`, commands: ['claude update'] },
      {
        kind: 'claude_not_logged_in',
        message: 'Claude Code on Big dev box is not signed in. Run `ssh -t builder@devbox.example.test claude` once and sign in, then Check again.',
        commands: ['ssh -t builder@devbox.example.test claude'],
      },
    ]);
  });

  it('carries the automatic fixes: each failed one keeps its line, says why, and hands over the exact command', async () => {
    const saved = process.env.WALNUT_HOST_AUTOFIX;
    delete process.env.WALNUT_HOST_AUTOFIX;
    try {
      states.devbox = { connected: true, phase: 'connected' };
      const conn = fixingConn();
      pooled.devbox = conn;
      installWarmup();
      await refreshHostReadiness('devbox');
      await hostAutofixRound('devbox');
      // Walnut's own parts are fixed by themselves; Claude Code waits for its Install click.
      expect(fixCalls(conn.send)).toEqual(['install-compiler']);
      const before = byHost((await request(createApp()).get('/api/hosts/status')).body.hosts).devbox.readiness!;
      expect(before.problems[0]).toMatchObject({ kind: 'claude_needs_node', commands: ['curl -fsSL https://claude.ai/install.sh | bash'] });
      expect(before.problems[0]!.fix).toBeUndefined();
      // The Install click: POST /connect { agents: true }.
      await request(createApp()).post('/api/hosts/devbox/connect').send({ agents: true });
      await vi.waitFor(() => expect(fixCalls(conn.send)).toEqual(['install-compiler', 'install-claude-native', 'install-compiler']));
      await hostAutofixRound('devbox');
      const res = await request(createApp()).get('/api/hosts/status');
      const r = byHost(res.body.hosts).devbox.readiness!;
      expect(r.fixing).toBeUndefined();
      expect(r.fixes.map((f) => [f.action, f.ok, f.needsPassword ?? false])).toEqual([
        ['install-compiler', false, true], ['install-claude-native', false, false], ['install-compiler', false, true],
      ]);
      expect(r.problems).toEqual([
        expect.objectContaining({
          kind: 'claude_needs_node', commands: ['curl -fsSL https://claude.ai/install.sh | bash'],
          fix: expect.objectContaining({ state: 'failed', text: 'Could not install Claude Code automatically (the installer could not be downloaded)' }),
        }),
        expect.objectContaining({
          kind: 'compiler_missing', commands: ['sudo yum install -y gcc glibc-devel'],
          fix: expect.objectContaining({ state: 'failed', needsPassword: true, text: 'Could not install gcc automatically (sudo needs a password)' }),
        }),
      ]);
    } finally {
      if (saved !== undefined) process.env.WALNUT_HOST_AUTOFIX = saved;
    }
  });

  it('an old daemon without preflight-v1: never asked, no readiness field, no error', async () => {
    states.devbox = { connected: true, phase: 'connected' };
    pooled.devbox = preflightConn([]);
    await refreshHostReadiness('devbox');
    const res = await request(createApp()).get('/api/hosts/status');
    expect(res.status).toBe(200);
    expect(pooled.devbox!.send).not.toHaveBeenCalled();
    expect(byHost(res.body.hosts).devbox.readiness).toBeUndefined();
  });

  it('drops readiness while the host is down (the connect error is what to show)', async () => {
    states.devbox = { connected: true, phase: 'connected' };
    pooled.devbox = preflightConn();
    await refreshHostReadiness('devbox');
    states.devbox = { phase: 'failed', error: 'no route to host' };
    const res = await request(createApp()).get('/api/hosts/status');
    expect(byHost(res.body.hosts).devbox.readiness).toBeUndefined();
  });

  it('reflects the warmup snapshot, including a discovered host it deliberately skips', async () => {
    installWarmup({
      'acme-1': { state: 'skipped', at: 1 },
      devbox: { state: 'running', at: 2 },
    });
    const res = await request(createApp()).get('/api/hosts/status');
    const hosts = byHost(res.body.hosts);
    expect(hosts['acme-1']).toMatchObject({ warmup: 'skipped', discovered: true });
    expect(hosts.devbox.warmup).toBe('running');
    expect(hosts.marina.warmup).toBeUndefined();  // no snapshot entry → no field
  });

  it('omits warmup entirely when no warmup is running (vitest / ephemeral / replica)', async () => {
    const res = await request(createApp()).get('/api/hosts/status');
    expect(res.body.hosts.every((h: HostStatus) => h.warmup === undefined)).toBe(true);
  });
});

describe('POST /api/hosts/:host/connect', () => {
  it('rejects __local__ and a blank host with 400', async () => {
    installWarmup();
    expect((await request(createApp()).post('/api/hosts/__local__/connect')).status).toBe(400);
    expect((await request(createApp()).post('/api/hosts/%20/connect')).status).toBe(400);
    expect(kick).not.toHaveBeenCalled();
    expect(clearFailureCache).not.toHaveBeenCalled();
  });

  it('404s an unknown host, prototype keys included', async () => {
    installWarmup();
    const res = await request(createApp()).post('/api/hosts/nope/connect');
    expect(res.status).toBe(404);
    expect(res.body.error).toContain('nope');
    // `hosts['__proto__']` is a truthy lookup; it must not read as a configured host.
    expect((await request(createApp()).post('/api/hosts/__proto__/connect')).status).toBe(404);
    expect((await request(createApp()).post('/api/hosts/constructor/connect')).status).toBe(404);
    expect(kick).not.toHaveBeenCalled();
    expect(clearFailureCache).not.toHaveBeenCalled();
  });

  it('409s a disabled host with the reason (the warmup would skip it silently)', async () => {
    installWarmup();
    const res = await request(createApp()).post('/api/hosts/off/connect');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('host_disabled');
    expect(res.body.error).toMatch(/enable it/i);
    expect(kick).not.toHaveBeenCalled();
  });

  it('connects a ~/.ssh/config host on request — the human asked for this one', async () => {
    installWarmup();
    const res = await request(createApp()).post('/api/hosts/acme-1/connect');
    expect(res.status).toBe(200);
    expect(kick).toHaveBeenCalledWith('acme-1');
  });

  it('answers "queued" once the warmup has taken the host, not the idle it was a moment ago', async () => {
    const snapshot: Record<string, { state: string; at: number }> = {};
    setHostWarmup({
      kick: vi.fn(async (host: string) => { snapshot[host] = { state: 'queued', at: Date.now() }; }),
      snapshot: () => snapshot,
      stateOf: (key: string) => snapshot[key]?.state,
      credentialRetryAt: () => undefined,
    } as unknown as HostWarmup);
    const res = await request(createApp()).post('/api/hosts/marina/connect');
    expect(res.status).toBe(200);
    expect(res.body.status.phase).toBe('queued');
    expect(res.body.status.phaseLabel).toMatch(/another host/i);
    expect(res.body.status.warmup).toBe('queued');
  });

  it('clears the failure throttle, kicks the warmup, and answers the current status', async () => {
    states.devbox = { phase: 'failed', error: 'no route to host', retryInMs: 12_000 };
    installWarmup();
    const res = await request(createApp()).post('/api/hosts/devbox/connect');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(clearFailureCache).toHaveBeenCalledWith('devbox');
    expect(kick).toHaveBeenCalledWith('devbox');
    // The reply is the CURRENT state; progress arrives over the host:status WS event.
    expect(res.body.status).toMatchObject({ host: 'devbox', label: 'Big dev box' });
  });

  it('dials the host itself when no warmup exists to kick (WALNUT_HOST_WARMUP=0)', async () => {
    const res = await request(createApp()).post('/api/hosts/devbox/connect');
    expect(res.status).toBe(200);
    expect(clearFailureCache).toHaveBeenCalledWith('devbox');
    // A deliberate connect with nobody to hand it to must still connect something.
    expect(getDaemonConnection).toHaveBeenCalledWith('devbox', { hostname: 'devbox.example.test', user: 'builder', port: undefined });
  });

  it('on an already-connected host re-runs the preflight (the user just installed the fix)', async () => {
    states.devbox = { connected: true, phase: 'connected' };
    pooled.devbox = preflightConn();
    installWarmup();
    const res = await request(createApp()).post('/api/hosts/devbox/connect');
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(getHostReadiness('devbox')).toBeDefined());
    // The configured model (here the built-in default) sets the Claude Code floor the host is asked about.
    expect(pooled.devbox!.send).toHaveBeenCalledWith('host.preflight', { minClaudeVersion: FLOOR.minVersion }, expect.any(Number));
  });

  it('"Check again" lets every failed automatic fix run once more; a plain reconnect does not', async () => {
    const saved = process.env.WALNUT_HOST_AUTOFIX;
    delete process.env.WALNUT_HOST_AUTOFIX;
    try {
      states.devbox = { connected: true, phase: 'connected' };
      const conn = fixingConn();
      pooled.devbox = conn;
      installWarmup();
      await refreshHostReadiness('devbox');
      await hostAutofixRound('devbox');
      await refreshHostReadiness('devbox');   // a reconnect: the failures stand
      await hostAutofixRound('devbox');
      expect(fixCalls(conn.send)).toEqual(['install-compiler']);
      await request(createApp()).post('/api/hosts/devbox/connect');
      await vi.waitFor(() => expect(fixCalls(conn.send)).toHaveLength(2));
      await hostAutofixRound('devbox');
      expect(getHostReadiness('devbox')!.fixes).toHaveLength(2);
      // A plain Connect never installs Claude Code: only the Install click's { agents: true } does.
      expect(fixCalls(conn.send)).toEqual(['install-compiler', 'install-compiler']);
    } finally {
      if (saved !== undefined) process.env.WALNUT_HOST_AUTOFIX = saved;
    }
  });

  it('"Check again" on a host that is down still clears the tried fixes, so the next handshake runs them', async () => {
    const saved = process.env.WALNUT_HOST_AUTOFIX;
    delete process.env.WALNUT_HOST_AUTOFIX;
    try {
      states.devbox = { connected: true, phase: 'connected' };
      const conn = fixingConn();
      pooled.devbox = conn;
      installWarmup();
      await refreshHostReadiness('devbox');
      await hostAutofixRound('devbox');
      expect(fixCalls(conn.send)).toHaveLength(1);
      // The host drops; the user presses Install while it is down.
      states.devbox = { connected: false, phase: 'failed' };
      await request(createApp()).post('/api/hosts/devbox/connect').send({ agents: true });
      expect(fixCalls(conn.send)).toHaveLength(1);
      // The reconnect's handshake refresh is what runs them again, the asked install included.
      states.devbox = { connected: true, phase: 'connected' };
      await refreshHostReadiness('devbox');
      await hostAutofixRound('devbox');
      expect(fixCalls(conn.send)).toEqual(['install-compiler', 'install-claude-native', 'install-compiler']);
    } finally {
      if (saved !== undefined) process.env.WALNUT_HOST_AUTOFIX = saved;
    }
  });

  it('never runs a preflight for a host that is not connected yet (the handshake listener does that)', async () => {
    pooled.devbox = preflightConn();
    installWarmup();
    await request(createApp()).post('/api/hosts/devbox/connect');
    expect(pooled.devbox!.send).not.toHaveBeenCalled();
  });

  it('never dials directly while a warmup exists (one connect at a time is the warmup\'s job)', async () => {
    installWarmup();
    await request(createApp()).post('/api/hosts/devbox/connect');
    expect(getDaemonConnection).not.toHaveBeenCalled();
  });
});

describe('POST /api/hosts/:host/check', () => {
  it('a first failure answers with an unknown snapshot and the next check recovers', async () => {
    states.devbox = { connected: true, phase: 'connected' };
    pooled.devbox = preflightConn(['preflight-v1'], { ok: false, error: 'The first check timed out.' });
    const failed = await request(createApp()).post('/api/hosts/devbox/check');
    expect(failed.status).toBe(200);
    expect(failed.body.status.readiness).toMatchObject({
      claude: { found: false, auth: 'unknown' }, problems: [], checkError: 'The first check timed out.',
    });
    pooled.devbox = preflightConn(['preflight-v1'], {
      ok: true, claude: { found: true, version: FLOOR.minVersion, auth: 'ok', installMethod: 'native' },
      compiler: { found: true }, dtach: { found: true },
    });
    const recovered = await request(createApp()).post('/api/hosts/devbox/check');
    expect(recovered.status).toBe(200);
    expect(recovered.body.status.readiness).toMatchObject({ claude: { auth: 'ok' }, problems: [] });
    expect(recovered.body.status.readiness.checkError).toBeUndefined();
  });
});

describe('GET /api/hosts/:host/status', () => {
  it('requires the companion and never starts an SSH connection', async () => {
    const res = await request(createApp()).get('/api/hosts/devbox/status');
    expect(res.status).toBe(409);
    expect(getDaemonConnection).not.toHaveBeenCalled();
    expect(bridgeRequest).not.toHaveBeenCalled();
  });

  it('rejects invalid host aliases', async () => {
    cloudMode = true;
    expect((await request(createApp()).get('/api/hosts/%20/status')).status).toBe(400);
    expect((await request(createApp()).get('/api/hosts/host%40name/status')).status).toBe(400);
    expect(bridgeRequest).not.toHaveBeenCalled();
  });

  it.each(['__local__', 'host.name'])('accepts registered host alias %s', async (host) => {
    cloudMode = true;
    bridgeConnected.add(host);
    bridgeRequest.mockImplementation(async (_host, _cmd, params) => ({ ok: true, pong: true, nonce: params.nonce }));
    const res = await request(createApp()).get(`/api/hosts/${host}/status`);
    expect(res.status).toBe(200);
    expect(res.body.host).toBe(host);
  });

  it('reports an offline bridge without sending a request', async () => {
    cloudMode = true;
    const res = await request(createApp()).get('/api/hosts/devbox/status');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ host: 'devbox', connected: false, code: 'bridge_offline' });
    expect(bridgeRequest).not.toHaveBeenCalled();
  });

  it('requires a live nonce echo and bounds the request to five seconds', async () => {
    cloudMode = true;
    bridgeConnected.add('devbox');
    bridgeRequest.mockImplementation(async (_host, _cmd, params) => ({ ok: true, pong: true, nonce: params.nonce }));
    const res = await request(createApp()).get('/api/hosts/devbox/status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ host: 'devbox', connected: true, transport: 'outbound_bridge' });
    expect(bridgeRequest).toHaveBeenCalledWith('devbox', 'ping', { nonce: expect.stringMatching(/^[a-f0-9]{32}$/) }, 5_000);
    expect(getDaemonConnection).not.toHaveBeenCalled();
  });

  it.each([{ ok: true, pong: true, nonce: 'wrong' }, { ok: false }, {}])('rejects an unconfirmed response', async (reply) => {
    cloudMode = true;
    bridgeConnected.add('devbox');
    bridgeRequest.mockResolvedValue(reply);
    const res = await request(createApp()).get('/api/hosts/devbox/status');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('bridge_unconfirmed');
  });

  it('returns degraded when the registered host stops answering', async () => {
    cloudMode = true;
    bridgeConnected.add('devbox');
    bridgeRequest.mockRejectedValue(new Error('request timed out'));
    const res = await request(createApp()).get('/api/hosts/devbox/status');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('bridge_unavailable');
  });
});

describe('cloud replica', () => {
  beforeEach(() => { cloudMode = true; });

  it('reads reachability from the host bridge, not from a daemon it does not have', async () => {
    bridgeConnected.add('devbox');
    const res = await request(createApp()).get('/api/hosts/status');
    expect(res.status).toBe(200);
    const hosts = byHost(res.body.hosts);
    expect(hosts.devbox).toMatchObject({ connected: true, phase: 'connected' });
    expect(hosts.marina).toMatchObject({ connected: false, phase: 'idle' });
    // A replica runs no warmup, so it must never claim a warmup state.
    expect(res.body.hosts.every((h: HostStatus) => h.warmup === undefined)).toBe(true);
  });

  it('answers no reminder time: its clock is not in the user\'s zone', async () => {
    expect((await request(createApp()).get('/api/hosts/sign-in-reminder-time?expires_at=1800000000000')).status).toBe(204);
  });

  it('refuses to connect a host — that is the primary\'s job', async () => {
    installWarmup();
    const res = await request(createApp()).post('/api/hosts/devbox/connect');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/primary/);
    expect(clearFailureCache).not.toHaveBeenCalled();
    expect(kick).not.toHaveBeenCalled();
  });
});

describe('GET /api/hosts/sign-in-reminder-time', () => {
  it('says when to ask by the rule of Walnut\'s own letter, and whether that is now', async () => {
    const get = (q: string) => request(createApp()).get(`/api/hosts/sign-in-reminder-time?${q}`);
    const expiresAt = Date.UTC(2027, 0, 12, 20, 0);
    const res = await get(`expires_at=${expiresAt}&signed_at=${expiresAt - 12 * 3_600_000}`);
    const at = signInReminderAt({ expiresAt, signedAt: expiresAt - 12 * 3_600_000 });
    expect(res.body).toEqual({ remind_at: at, remind_at_iso: new Date(at).toISOString(), due: Date.now() >= at });
    expect((await get('expires_at=1700000000000')).body.due).toBe(true);
    for (const bad of ['', 'expires_at=soon', 'expires_at=0', 'expires_at=1800000000', 'expires_at=99999999999999999', `expires_at=${expiresAt}&signed_at=x`]) {
      expect((await get(bad)).status, bad).toBe(400);
    }
  });
});
