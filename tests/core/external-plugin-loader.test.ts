/**
 * Unit tests for external plugin loading in integration-loader.ts.
 *
 * Tests:
 * - External plugin discovery from WALNUT_HOME/plugins/
 * - esbuild on-the-fly bundling for .ts plugins with parent imports
 * - Skips directories without manifest.json
 * - Built-in plugins take precedence over external with same ID
 * - registerSync() is required or plugin is rejected
 *
 * Uses a real temp filesystem via createMockConstants.
 * The EXTERNAL_DIR in integration-loader.ts is path.join(WALNUT_HOME, 'plugins').
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { createMockConstants } from '../helpers/mock-constants.js';

let tmpDir: string;

vi.mock('../../src/constants.js', () => createMockConstants('ext-loader-test'));

const esbuildControl = vi.hoisted(() => ({ delayMs: 0 }));
// The bundler of this runtime (esbuild on Node, Bun.build on bun), slowed on demand.
vi.mock('../../src/lib/transpile.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/transpile.js')>();
  return {
    ...actual,
    async bundleEsm(...args: Parameters<typeof actual.bundleEsm>) {
      if (esbuildControl.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, esbuildControl.delayMs));
      }
      return actual.bundleEsm(...args);
    },
  };
});

// Real version by default; one test flips `known` to exercise the "Walnut cannot
// read its own version" gate without turning every built-in unsupported.
const versionControl = vi.hoisted(() => ({ known: true }));
vi.mock('../../src/core/version.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/version.js')>();
  return {
    ...actual,
    getVersion: () => (versionControl.known ? actual.getVersion() : '0.0.0'),
    isVersionKnown: () => versionControl.known && actual.isVersionKnown(),
  };
});

vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: vi.fn(async () => ({
    version: 1,
    user: { name: 'test' },
    defaults: { priority: 'none' },
    provider: { type: 'bedrock' },
    plugins: {},
  })),
  updatePluginConfig: vi.fn(async (_id: string, patch: Record<string, unknown>) => patch),
  patchPluginConfig: vi.fn(async (_id: string, patch: Record<string, unknown>) => ({ config: patch, changed: true })),
}));

import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js';
import { IntegrationRegistry } from '../../src/core/integration-registry.js';
import { clearPluginQuarantine, disableLoadedPlugin, disposeLoadedPlugins, loadNewPlugins, loadPlugins, reloadLoadedPlugin, getPluginLifecycleRecords, getRunningPackageRoot, getUnconfiguredPlugins, getUnsupportedPlugins, pluginStarting, resolvePluginBundleDir, setPluginCodeTimeoutForTesting, setPluginPackageWritableForTesting, withPluginCodeDeadline, WARMING_RECHECK_MS } from '../../src/core/integration-loader.js';
import { getConfig, updatePluginConfig } from '../../src/core/config-manager.js';
import { REAL_SLEEP_CLOCKS, __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js';
import { bundleWarmUp } from '../../src/core/plugins/plugin-bundle-gate.js';
import { resetBundleWarmForTesting, warmBundlePackages } from '../../src/core/plugins/plugin-bundle-warm.js';
import { createPluginRouteDispatcher } from '../../src/web/plugin-route-dispatcher.js';
import { readPluginWebModule } from '../../src/core/plugins/plugin-web-module.js';
import { setErrorNotificationSink, type ErrorNotifyPayload } from '../../src/logging/subsystem.js';
import { sortedByName } from '../../src/lib/dir-order.js';

// ── Helpers ──

/** The 16-method noop sync object required by every plugin. */
const NOOP_SYNC_SOURCE = `{
  createTask: async () => null,
  deleteTask: async () => {},
  updateTitle: async () => {},
  updateDescription: async () => {},
  updateSummary: async () => {},
  updateNote: async () => {},
  updateConversationLog: async () => {},
  updatePriority: async () => {},
  updatePhase: async () => {},
  updateDueDate: async () => {},
  updateProject: async () => {},
  updateDependencies: async () => {},
  associateSubtask: async () => {},
  disassociateSubtask: async () => {},
  syncPoll: async () => {},
}`;

/** Write a manifest.json to a plugin directory. */
async function writeManifest(pluginDir: string, manifest: Record<string, unknown>): Promise<void> {
  await fsp.mkdir(pluginDir, { recursive: true });
  await fsp.writeFile(path.join(pluginDir, 'manifest.json'), JSON.stringify(manifest));
}

/** Write a plugin.ts file to a plugin directory. */
async function writePluginTs(pluginDir: string, source: string): Promise<void> {
  await fsp.writeFile(path.join(pluginDir, 'plugin.ts'), source);
}

async function writeCountingUnifiedPlugin(pluginDir: string, id: string): Promise<void> {
  await writeManifest(pluginDir, {
    id,
    name: id,
    apiVersion: 1,
    engines: { walnut: '>=0.0.0' },
    server: 'dist/server.mjs',
  });
  await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
  await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), `
export async function activate(walnut) {
  await walnut.storage.updateJson('activations.json', { count: 0 }, (current) => ({ count: current.count + 1 }));
}
`);
}

async function readActivationCount(id: string): Promise<number> {
  const file = path.join(tmpDir, 'plugin-data', id, 'activations.json');
  return JSON.parse(await fsp.readFile(file, 'utf8')).count;
}

// ── Setup / teardown ──

beforeEach(async () => {
  tmpDir = WALNUT_HOME;
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.mkdir(tmpDir, { recursive: true });
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true });

  // Ensure tasks.json exists (loadPlugins does not require it, but just in case)
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }));

  vi.mocked(updatePluginConfig).mockClear();
  vi.mocked(getConfig).mockResolvedValue({
    version: 1,
    user: { name: 'test' },
    defaults: { priority: 'none' },
    provider: { type: 'bedrock' },
    plugins: {},
  } as any);
});

/**
 * Every registry this file loads, so `afterEach` can take the plugins DOWN before their home
 * is removed. The builtins really activate here (mail opens its cache from a host timer), and
 * deleting a live plugin's data dir under it is an ENOTEMPTY race, not a test of anything.
 */
const loadedRegistries: IntegrationRegistry[] = [];
async function load(registry: IntegrationRegistry): Promise<void> {
  if (!loadedRegistries.includes(registry)) loadedRegistries.push(registry);
  await loadPlugins(registry);
}

afterEach(async () => {
  delete (globalThis as any).__walnutLiveSyncRegistration;
  esbuildControl.delayMs = 0;
  versionControl.known = true;
  setPluginCodeTimeoutForTesting(null);
  for (const one of loadedRegistries.splice(0)) await disposeLoadedPlugins(one);
  // No test's bundle packages are still in the line, or in a background, when the next one starts.
  resetBundleWarmForTesting();
  // A write a builtin's timer had already started can still land while rm walks the
  // tree (ENOTEMPTY on the last rmdir, seen in CI); rm's own retries absorb it.
  await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

// ── External plugin loading tests ──

describe('external plugin loading', () => {
  it('discovers and loads an external plugin from plugins/ dir', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'test-ext');
    await writeManifest(pluginDir, {
      id: 'test-ext',
      name: 'Test External',
      version: '1.0.0',
    });
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('test-ext')).toBe(true);
    const plugin = registry.get('test-ext');
    expect(plugin).toBeDefined();
    expect(plugin!.name).toBe('Test External');
    expect(plugin!.sync).toBeDefined();
    expect(typeof plugin!.sync.createTask).toBe('function');
  });

  it('rejects unsafe ids in legacy manifests before creating Plugin state', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'unsafe-id');
    await writeManifest(pluginDir, { id: '../escape', name: 'Unsafe' });
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('../escape')).toBe(false);
    await expect(fsp.access(path.join(tmpDir, 'escape'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('esbuild bundles .ts plugin with parent imports', async () => {
    // This plugin imports a type from ../../core/types.js — a parent-relative path
    // that would normally fail because the plugin lives in ~/.open-walnut/plugins/,
    // not in src/integrations/. The esbuild rebase-walnut-imports plugin handles this.
    const pluginDir = path.join(tmpDir, 'plugins', 'import-test');
    await writeManifest(pluginDir, {
      id: 'import-test',
      name: 'Import Test',
      version: '1.0.0',
    });
    await writePluginTs(pluginDir, `
import type { Task } from '../../core/types.js';

// Use the type to prove the import resolved (type-only imports are erased,
// but esbuild still needs to resolve the path during bundling).
type TaskId = Task['id'];

export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('import-test')).toBe(true);
    const plugin = registry.get('import-test');
    expect(plugin).toBeDefined();
    expect(plugin!.name).toBe('Import Test');
  });

  it('skips directory without manifest.json', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'no-manifest');
    await fsp.mkdir(pluginDir, { recursive: true });
    // Only write an index.ts — no manifest.json
    await fsp.writeFile(path.join(pluginDir, 'index.ts'), `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('no-manifest')).toBe(false);
  });

  it('built-in takes precedence over external plugin with same ID', async () => {
    // The built-in 'local' plugin is always loaded first by loadPlugins.
    // Create an external plugin with id 'local' — it should be skipped.
    const pluginDir = path.join(tmpDir, 'plugins', 'local');
    await writeManifest(pluginDir, {
      id: 'local',
      name: 'Local External Override',
      version: '9.9.9',
    });
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
  api.registerDisplay({
    badge: 'X',
    badgeColor: '#FF0000',
    externalLinkLabel: 'Override',
    getExternalUrl: () => null,
    isSynced: () => false,
  });
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);

    // 'local' should be registered (from built-in), not from our external override
    expect(registry.has('local')).toBe(true);
    const plugin = registry.get('local');
    expect(plugin).toBeDefined();
    // The built-in local plugin has name 'Local', not 'Local External Override'
    expect(plugin!.name).toBe('Local');
    // The built-in local does have a display with badge 'L', not 'X'
    expect(plugin!.display?.badge).toBe('L');
  });

  it('rejects plugin that does not call registerSync()', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'no-sync');
    await writeManifest(pluginDir, {
      id: 'no-sync',
      name: 'No Sync Plugin',
      version: '1.0.0',
    });
    // This plugin only calls registerDisplay but NOT registerSync
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerDisplay({
    badge: 'N',
    badgeColor: '#000000',
    externalLinkLabel: 'No Sync',
    getExternalUrl: () => null,
    isSynced: () => false,
  });
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('no-sync')).toBe(false);
  });

  it('records plugin with missing required config as unconfigured (with schema + uiHints)', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'needs-config');
    await writeManifest(pluginDir, {
      id: 'needs-config',
      name: 'Needs Config',
      configSchema: {
        type: 'object',
        properties: { room_id: { type: 'string' } },
        required: ['room_id'],
      },
      uiHints: {
        room_id: { label: 'Room ID', help: 'Find it at https://example.com/rooms' },
      },
    });
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);

    // Not loaded — required room_id absent from config
    expect(registry.has('needs-config')).toBe(false);

    // But surfaced for the Settings UI with exactly what's missing
    const unconfigured = getUnconfiguredPlugins();
    const entry = unconfigured.find(p => p.id === 'needs-config');
    expect(entry).toBeDefined();
    expect(entry!.missing).toEqual(['room_id']);
    expect(entry!.uiHints?.room_id?.help).toContain('https://example.com/rooms');
    expect((entry!.configSchema as any)?.required).toEqual(['room_id']);
  });

  it('clears unconfigured list once required config is provided', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'now-configured');
    await writeManifest(pluginDir, {
      id: 'now-configured',
      name: 'Now Configured',
      configSchema: {
        type: 'object',
        properties: { room_id: { type: 'string' } },
        required: ['room_id'],
      },
    });
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);

    // First load: missing config → unconfigured
    const registry1 = new IntegrationRegistry();
    await load(registry1);
    expect(getUnconfiguredPlugins().some(p => p.id === 'now-configured')).toBe(true);

    // Provide the required field and reload
    vi.mocked(getConfig).mockResolvedValue({
      version: 1,
      user: { name: 'test' },
      defaults: { priority: 'none' },
      provider: { type: 'bedrock' },
      plugins: { 'now-configured': { room_id: 'abc-123' } },
    } as any);

    const registry2 = new IntegrationRegistry();
    await load(registry2);
    expect(registry2.has('now-configured')).toBe(true);
    expect(getUnconfiguredPlugins().some(p => p.id === 'now-configured')).toBe(false);
    // Loaded plugin carries its manifest schema for the settings form
    expect((registry2.get('now-configured')!.configSchema as any)?.required).toEqual(['room_id']);
  });

  it('target-reloads a newly configured Plugin without duplicating diagnostics', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'target-configured');
    await writeManifest(pluginDir, {
      id: 'target-configured',
      name: 'Target Configured',
      configSchema: {
        type: 'object',
        properties: { room_id: { type: 'string' } },
        required: ['room_id'],
      },
    });
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);
    const registry = new IntegrationRegistry();
    await load(registry);

    await reloadLoadedPlugin(registry, 'target-configured');
    await reloadLoadedPlugin(registry, 'target-configured');
    expect(getUnconfiguredPlugins().filter((plugin) => plugin.id === 'target-configured')).toHaveLength(1);

    vi.mocked(getConfig).mockResolvedValue({
      version: 1,
      user: { name: 'test' },
      defaults: { priority: 'none' },
      provider: { type: 'bedrock' },
      plugins: { 'target-configured': { room_id: 'abc-123' } },
    } as any);
    await reloadLoadedPlugin(registry, 'target-configured');

    expect(registry.has('target-configured')).toBe(true);
    expect(getUnconfiguredPlugins().filter((plugin) => plugin.id === 'target-configured')).toHaveLength(0);
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'target-configured', state: 'active' }),
    ]));
  });

  it('keeps the current Plugin registered when reload manifest preflight fails', async () => {
    await writeCountingUnifiedPlugin(path.join(tmpDir, 'plugins', 'preflight'), 'preflight');
    const registry = new IntegrationRegistry();
    await load(registry);
    await fsp.writeFile(path.join(tmpDir, 'plugins', 'preflight', 'manifest.json'), '{bad json');

    await expect(reloadLoadedPlugin(registry, 'preflight')).rejects.toThrow('manifest cannot be read');

    expect(registry.has('preflight')).toBe(true);
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'preflight', state: 'active' }),
    ]));
    expect(await readActivationCount('preflight')).toBe(1);
  });

  it('preserves a running plugin when replacement code cannot be parsed', async () => {
    const dir = path.join(tmpDir, 'plugins', 'syntax-preflight');
    await writeCountingUnifiedPlugin(dir, 'syntax-preflight');
    const registry = new IntegrationRegistry();
    await load(registry);
    const original = registry.get('syntax-preflight');
    await fsp.writeFile(path.join(dir, 'dist/server.mjs'), 'export function activate( {');

    await expect(reloadLoadedPlugin(registry, 'syntax-preflight')).rejects.toThrow();

    expect(registry.get('syntax-preflight')).toBe(original);
    expect(await readActivationCount('syntax-preflight')).toBe(1);
  });

  it('restores the loaded generation after replacement activation fails', async () => {
    const dir = path.join(tmpDir, 'plugins', 'recover-loaded');
    await writeCountingUnifiedPlugin(dir, 'recover-loaded');
    const registry = new IntegrationRegistry();
    await load(registry);
    await fsp.writeFile(path.join(dir, 'dist/server.mjs'), 'export function activate() { throw new Error("candidate failed"); }');

    await expect(reloadLoadedPlugin(registry, 'recover-loaded')).rejects.toThrow('previous version restored');

    expect(registry.has('recover-loaded')).toBe(true);
    expect(getPluginLifecycleRecords(registry).find(p => p.id === 'recover-loaded')?.state).toBe('active');
    expect(await readActivationCount('recover-loaded')).toBe(2);
    await fsp.writeFile(path.join(dir, 'dist/server.mjs'), 'export function activate() {}');
    expect((await reloadLoadedPlugin(registry, 'recover-loaded')).state).toBe('active');
  });

  it('keeps web bytes paired with the running generation through rejected reloads', async () => {
    const dir = path.join(tmpDir, 'plugins', 'paired-web');
    await writeCountingUnifiedPlugin(dir, 'paired-web');
    const manifestFile = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf8'));
    await fsp.writeFile(manifestFile, JSON.stringify({ ...manifest, web: 'dist/web.mjs' }));
    const webFile = path.join(dir, 'dist/web.mjs');
    const original = 'export function activate() { return "generation-one" }';
    await fsp.writeFile(webFile, original);
    const registry = new IntegrationRegistry();
    await load(registry);
    const first = await readPluginWebModule(registry.get('paired-web')!);
    await fsp.writeFile(webFile, 'export function activate( {');

    await expect(reloadLoadedPlugin(registry, 'paired-web')).rejects.toThrow();
    expect(await readPluginWebModule(registry.get('paired-web')!)).toEqual(first);
    expect(await readActivationCount('paired-web')).toBe(1);

    await fsp.writeFile(webFile, 'export function activate() { return "generation-two" }');
    await reloadLoadedPlugin(registry, 'paired-web');
    expect((await readPluginWebModule(registry.get('paired-web')!)).hash).not.toBe(first.hash);
  });

  it('keeps server capabilities available when the initial web entry is missing', async () => {
    const dir = path.join(tmpDir, 'plugins', 'missing-web');
    await writeCountingUnifiedPlugin(dir, 'missing-web');
    const manifestFile = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf8'));
    await fsp.writeFile(manifestFile, JSON.stringify({ ...manifest, web: 'dist/missing.mjs' }));
    const registry = new IntegrationRegistry();
    await load(registry);
    expect(registry.has('missing-web')).toBe(true);
    expect(await readActivationCount('missing-web')).toBe(1);
    await expect(readPluginWebModule(registry.get('missing-web')!)).rejects.toThrow('ENOENT');
  });

  it('reenables the loaded native generation without importing replacement code', async () => {
    const dir = path.join(tmpDir, 'plugins', 'native-reenable');
    await writeCountingUnifiedPlugin(dir, 'native-reenable');
    await fsp.writeFile(path.join(dir, 'addon.node'), 'not a real addon');
    const registry = new IntegrationRegistry();
    await load(registry);
    await expect(reloadLoadedPlugin(registry, 'native-reenable')).rejects.toThrow(/native addon/);
    await disableLoadedPlugin(registry, 'native-reenable');
    await fsp.writeFile(path.join(dir, 'dist/server.mjs'), 'throw new Error("must not import new native code")');
    expect((await reloadLoadedPlugin(registry, 'native-reenable')).state).toBe('active');
    expect(await readActivationCount('native-reenable')).toBe(2);
  });

  it('hot reloads a plugin whose only addons belong to dev dependencies', async () => {
    const dir = path.join(tmpDir, 'plugins', 'dev-addon-reload');
    await writeCountingUnifiedPlugin(dir, 'dev-addon-reload');
    // A linked dev plugin with its test runner installed: rollup's binary and fsevents are dev-only.
    await fsp.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'dev-addon-reload', devDependencies: { vitest: '*' } }));
    for (const [name, file] of [['@rollup/rollup-darwin-arm64', 'rollup.darwin-arm64.node'], ['fsevents', 'fsevents.node']]) {
      await fsp.mkdir(path.join(dir, 'node_modules', name), { recursive: true });
      await fsp.writeFile(path.join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name }));
      await fsp.writeFile(path.join(dir, 'node_modules', name, file), 'not a real addon');
    }
    const registry = new IntegrationRegistry();
    await load(registry);
    expect(await readActivationCount('dev-addon-reload')).toBe(1);

    await fsp.writeFile(path.join(dir, 'dist/server.mjs'), `
export async function activate(walnut) {
  await walnut.storage.updateJson('activations.json', { count: 0 }, (current) => ({ count: current.count + 10 }));
}
`);
    expect((await reloadLoadedPlugin(registry, 'dev-addon-reload')).state).toBe('active');
    // The replacement code ran: the reload swapped generations instead of asking for a restart.
    expect(await readActivationCount('dev-addon-reload')).toBe(11);
  });

  it('reloads relative JavaScript imports instead of retaining Node module cache entries', async () => {
    const dir = path.join(tmpDir, 'plugins', 'relative-code');
    await writeCountingUnifiedPlugin(dir, 'relative-code');
    await fsp.writeFile(path.join(dir, 'dist/value.mjs'), 'export const value = "one"');
    await fsp.writeFile(path.join(dir, 'dist/server.mjs'), `
import { value } from './value.mjs';
export function activate(walnut) { walnut.http.route('GET', '/value', () => ({ json: { value } })); }
`);
    const registry = new IntegrationRegistry();
    await load(registry);
    const app = express().use('/api/plugins', createPluginRouteDispatcher(registry));
    expect((await request(app).get('/api/plugins/relative-code/value')).body).toEqual({ value: 'one' });
    await fsp.writeFile(path.join(dir, 'dist/value.mjs'), 'export const value = "two"');
    await reloadLoadedPlugin(registry, 'relative-code');
    expect((await request(app).get('/api/plugins/relative-code/value')).body).toEqual({ value: 'two' });
  });

  it('a plugin being reloaded answers 503 plugin_starting until its new routes are in, never 404 (2026-10-26)', async () => {
    // A reaction sent while the Slack plugin restarted got "Not found: POST /api/plugins/slack/reaction"
    // twice: between the old generation's teardown and the new one's routes there were none.
    const dir = path.join(tmpDir, 'plugins', 'slow-start');
    await writeCountingUnifiedPlugin(dir, 'slow-start');
    await fsp.writeFile(path.join(dir, 'dist/server.mjs'), `
export async function activate(walnut) {
  const gate = globalThis.__slowStartGate;
  if (gate) await gate;
  walnut.http.route('GET', '/value', () => ({ json: { up: true } }));
}
`);
    const registry = new IntegrationRegistry();
    const app = express().use('/api/plugins', createPluginRouteDispatcher(registry, { starting: (id) => pluginStarting(registry, id) }));
    // Before the boot load settles, a plugin not discovered yet may be one: it is starting.
    expect((await request(app).get('/api/plugins/slow-start/value')).status).toBe(503);
    await load(registry);
    expect((await request(app).get('/api/plugins/slow-start/value')).body).toEqual({ up: true });
    expect((await request(app).get('/api/plugins/no-such-plugin/value')).status).toBe(404);

    let open!: () => void;
    (globalThis as Record<string, unknown>).__slowStartGate = new Promise<void>((resolve) => { open = resolve; });
    try {
      const reload = reloadLoadedPlugin(registry, 'slow-start');
      let answer = await request(app).get('/api/plugins/slow-start/value');
      for (let tries = 0; answer.status === 200 && tries < 200; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        answer = await request(app).get('/api/plugins/slow-start/value');
      }
      expect(answer.status).toBe(503);
      expect(answer.body).toEqual({ error: 'plugin_starting', code: 'plugin_starting', message: 'slow-start is starting. Try again in a moment.' });
      expect(answer.headers['retry-after']).toBe('2');
      open();
      expect((await reload).state).toBe('active');
    } finally {
      delete (globalThis as Record<string, unknown>).__slowStartGate;
      open?.();
    }
    expect((await request(app).get('/api/plugins/slow-start/value')).body).toEqual({ up: true });
    expect(pluginStarting(registry, 'slow-start')).toBeUndefined();
  });

  it('a server shutting down answers 503 plugin_starting for a plugin it already stopped, never 404 (2026-10-26)', async () => {
    // A deploy disables the plugins one by one while HTTP still answers: the mail console read
    // "Not found: GET /api/plugins/mail/accounts" from a plugin that was already down.
    for (const id of ['stop-a', 'stop-b']) {
      const dir = path.join(tmpDir, 'plugins', id);
      await writeCountingUnifiedPlugin(dir, id);
      await fsp.writeFile(path.join(dir, 'dist/server.mjs'), `
export async function activate(walnut) {
  walnut.http.route('GET', '/value', () => ({ json: { up: true } }));
}
export async function deactivate() {
  const stopped = (globalThis.__stopped ??= []);
  stopped.push(${JSON.stringify(id)});
  if (stopped.length === 2) await globalThis.__stopGate;
}
`);
    }
    const registry = new IntegrationRegistry();
    const app = express().use('/api/plugins', createPluginRouteDispatcher(registry, { starting: (id) => pluginStarting(registry, id) }));
    await load(registry);
    expect((await request(app).get('/api/plugins/stop-a/value')).body).toEqual({ up: true });
    expect((await request(app).get('/api/plugins/stop-b/value')).body).toEqual({ up: true });

    const globals = globalThis as Record<string, unknown>;
    let open!: () => void;
    globals.__stopGate = new Promise<void>((resolve) => { open = resolve; });
    try {
      registry.beginClosing();
      const disposing = disposeLoadedPlugins(registry);
      const stopped = () => (globals.__stopped as string[] | undefined) ?? [];
      for (let tries = 0; stopped().length < 2 && tries < 500; tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      // One plugin is down for good, the other is still stopping: both are the next server's to answer.
      expect(stopped()).toHaveLength(2);
      const down = await request(app).get(`/api/plugins/${stopped()[0]}/value`);
      expect(down.status).toBe(503);
      expect(down.body.error).toBe('plugin_starting');
      expect(down.headers['retry-after']).toBe('2');
      open();
      await disposing;
    } finally {
      delete globals.__stopGate;
      delete globals.__stopped;
      open?.();
    }
  });

  it('a plugin whose activate keeps throwing stays `failed` with its error, and recovers on its own once fixed', async () => {
    // A CAUGHT activation failure cannot hurt the process, so it must not quarantine
    // across reloads: the row shows the real error, and fixing the plugin is enough.
    // (Two caught failures used to persist a quarantine that only a manual clear could
    // lift; a deploy-shape change left an external tracker plugin dark for two weeks.)
    const pluginDir = path.join(tmpDir, 'plugins', 'throws');
    await writeManifest(pluginDir, {
      id: 'throws',
      name: 'Throws',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    const serverFile = path.join(pluginDir, 'dist', 'server.mjs');
    await fsp.writeFile(serverFile, 'export function activate() { throw new Error("broken"); }\n');

    const registry = new IntegrationRegistry();
    await load(registry);
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'throws', state: 'failed', error: 'broken' }),
    ]));
    await reloadLoadedPlugin(registry, 'throws');
    await reloadLoadedPlugin(registry, 'throws');
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'throws', state: 'failed', error: 'broken' }),
    ]));

    await fsp.writeFile(serverFile, 'export function activate() {}\n');
    expect((await reloadLoadedPlugin(registry, 'throws')).state).toBe('active');
    expect(registry.has('throws')).toBe(true);
  });

  it('one activation failure reaches the error sink ONCE (one card), carrying the plugin\'s own message', async () => {
    // The registration catch used to log at error and rethrow into the activation
    // catch, which logged at error again: two cards per boot for one cause (2026-10-03,
    // a Slack plugin refused by an older Walnut). The outer line is the card; the
    // inner one is context at warn.
    const pluginDir = path.join(tmpDir, 'plugins', 'refuses');
    await writeManifest(pluginDir, {
      id: 'refuses',
      name: 'Refuses',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(
      path.join(pluginDir, 'dist', 'server.mjs'),
      'export function activate() { throw new Error("This plugin needs a newer Walnut."); }\n',
    );
    const sunk: ErrorNotifyPayload[] = [];
    setErrorNotificationSink((payload) => { sunk.push(payload); });
    try {
      await load(new IntegrationRegistry());
    } finally {
      setErrorNotificationSink(null);
    }

    const forPlugin = sunk.filter((p) => p.meta?.id === 'refuses' || p.meta?.pluginId === 'refuses');
    expect(forPlugin.map((p) => p.message)).toEqual(['Plugin activation failed']);
    expect(forPlugin[0].meta).toMatchObject({ pluginId: 'refuses', error: 'This plugin needs a newer Walnut.' });
  });

  it('recovers a quarantined Plugin through clearQuarantine then reload', async () => {
    // Quarantine comes from the boot sentinel: the process died mid-activation twice
    // under THIS build. Reload ALONE must not be enough (the verdict is persisted and
    // re-discovery reads it back); the store's "Clear quarantine" button clears it first,
    // and the follow-up reload lands on `disabled` → activate.
    const pluginDir = path.join(tmpDir, 'plugins', 'quarantined');
    await writeManifest(pluginDir, {
      id: 'quarantined',
      name: 'Quarantined',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), 'export function activate() {}\n');
    const stateFile = path.join(WALNUT_HOME, 'cache', 'plugin-boot-state.json');
    await fsp.mkdir(path.dirname(stateFile), { recursive: true });
    await fsp.writeFile(stateFile, JSON.stringify({
      version: 2,
      activating: {},
      crashes: { quarantined: { count: 2, lastAt: '2026-09-11T00:00:00.000Z', buildId: getRunningPackageRoot() } },
      lastFailure: { quarantined: { at: '2026-09-11T00:00:00.000Z', kind: 'interrupted', error: 'The server exited while this plugin was activating', buildId: getRunningPackageRoot() } },
    }));

    const registry = new IntegrationRegistry();
    await load(registry);
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'quarantined',
        state: 'quarantined',
        error: 'The server exited while this plugin was activating',
      }),
    ]));
    expect(registry.has('quarantined')).toBe(false);

    await reloadLoadedPlugin(registry, 'quarantined');
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'quarantined', state: 'quarantined' }),
    ]));

    expect((await clearPluginQuarantine(registry, 'quarantined'))?.state).toBe('disabled');
    expect((await reloadLoadedPlugin(registry, 'quarantined')).state).toBe('active');
    expect(registry.has('quarantined')).toBe(true);
  });

  it('a crash verdict written by another build does not quarantine this one', async () => {
    // The state file is shared by every process using this data dir. A dev server (or a
    // test booted against the real home) crashing mid-activation is not evidence
    // against the production build's copy of the plugin.
    const pluginDir = path.join(tmpDir, 'plugins', 'other-build');
    await writeManifest(pluginDir, {
      id: 'other-build',
      name: 'Other Build',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), 'export function activate() {}\n');
    const stateFile = path.join(WALNUT_HOME, 'cache', 'plugin-boot-state.json');
    await fsp.mkdir(path.dirname(stateFile), { recursive: true });
    await fsp.writeFile(stateFile, JSON.stringify({
      version: 2,
      // `ghost` is a plugin only the other build knows about (still activating there).
      activating: { ghost: { startedAt: '2026-09-11T08:11:03.000Z', buildId: '/somewhere/else/walnut' } },
      crashes: { 'other-build': { count: 5, lastAt: '2026-09-11T08:11:59.000Z', buildId: '/somewhere/else/walnut' } },
      lastFailure: {},
    }));

    const registry = new IntegrationRegistry();
    await load(registry);
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'other-build', state: 'active', failureCount: 0 }),
    ]));
    // The other build's in-flight entry is left for that build to recover, and its
    // crash count is not rewritten by this build's successful activation.
    const onDisk = JSON.parse(await fsp.readFile(stateFile, 'utf8'));
    expect(onDisk.activating.ghost).toEqual({ startedAt: '2026-09-11T08:11:03.000Z', buildId: '/somewhere/else/walnut' });
    expect(onDisk.crashes['other-build']).toEqual({ count: 5, lastAt: '2026-09-11T08:11:59.000Z', buildId: '/somewhere/else/walnut' });
  });

  it('a .ts plugin whose parent import cannot be resolved fails with the bundler\'s reason, not "no valid entry point"', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'bad-import');
    await writeManifest(pluginDir, { id: 'bad-import', name: 'Bad Import', version: '1.0.0' });
    // The symbol is USED: esbuild follows TypeScript and drops an unused import
    // before it ever tries to resolve it.
    await writePluginTs(pluginDir, `
import { nothing } from '../../core/this-module-does-not-exist.js';

export default function register(api) {
  nothing();
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('bad-import')).toBe(false);
    const record = getPluginLifecycleRecords(registry).find((r) => r.id === 'bad-import');
    expect(record?.state).toBe('failed');
    expect(record?.error).toContain('could not be bundled');
    expect(record?.error).toContain('this-module-does-not-exist');
  });

  it('reflects mid-life disposal of a singleton contribution', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'live-singleton');
    await writeManifest(pluginDir, {
      id: 'live-singleton',
      name: 'Live Singleton',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), `
export function activate(walnut) {
  globalThis.__walnutLiveSyncRegistration = walnut.registry.sync(${NOOP_SYNC_SOURCE});
}
`);
    const registry = new IntegrationRegistry();
    await load(registry);
    const plugin = registry.get('live-singleton')!;
    expect(plugin.hasSync).toBe(true);

    await (globalThis as any).__walnutLiveSyncRegistration.dispose();

    expect(plugin.hasSync).toBe(false);
    expect(plugin.sync).toBeDefined();
    delete (globalThis as any).__walnutLiveSyncRegistration;
  });

  it('loads apiVersion 1 through activate(walnut) without legacy capability gates', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'unified-plugin');
    await writeManifest(pluginDir, {
      id: 'unified-plugin',
      name: 'Unified Plugin',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), `
export async function activate(walnut) {
  walnut.registry.tool({
    name: 'inspect',
    description: 'Inspect unified Plugin state',
    async execute() { return { pluginId: walnut.pluginId }; }
  });
  walnut.http.route('GET', '/status', async () => ({ json: { active: true } }));
  await walnut.storage.writeJson('loaded.json', { active: true });
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);

    const plugin = registry.get('unified-plugin');
    expect(plugin).toMatchObject({ apiVersion: 1, serverEntry: 'dist/server.mjs', hasSync: false });
    expect(plugin?.tools?.map((tool) => tool.name)).toEqual(['unified_plugin_inspect']);
    expect(plugin?.httpRoutes).toHaveLength(1);
    expect(JSON.parse(await fsp.readFile(path.join(tmpDir, 'plugin-data', 'unified-plugin', 'loaded.json'), 'utf8'))).toEqual({ active: true });
  });

  it('a clean load of a plugin with no sync loop retires its error cards; a sync plugin\'s wait for the tick', async () => {
    // A plugin with no sync() has no later success point, so a clean load must retire its
    // error cards. Otherwise a "needs a newer Walnut" card stays after a newer Walnut loads it.
    const { upsertNotification, listNotifications } = await import('../../src/core/notifications/store.js');
    const card = (pluginId: string) => upsertNotification({
      kind: 'operation-error', severity: 'error', title: `${pluginId} failed to load`,
      dedupKey: `logerr:plugin/${pluginId}:x`, recoveryKey: `plugin:${pluginId}`,
    });
    await card('unified-plugin');
    await card('sync-plugin');

    await writeCountingUnifiedPlugin(path.join(tmpDir, 'plugins', 'unified-plugin'), 'unified-plugin');
    const syncDir = path.join(tmpDir, 'plugins', 'sync-plugin');
    await writeManifest(syncDir, {
      id: 'sync-plugin', name: 'Sync Plugin', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(syncDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(syncDir, 'dist', 'server.mjs'), `
export async function activate(walnut) {
  walnut.registry.sync(${NOOP_SYNC_SOURCE});
}
`);
    const registry = new IntegrationRegistry();
    await load(registry);
    expect(registry.get('unified-plugin')?.hasSync).toBe(false);
    expect(registry.get('sync-plugin')?.hasSync).toBe(true);
    // The recovery is fire-and-forget off the load path.
    await vi.waitFor(async () => {
      const { feed } = await listNotifications();
      expect(feed.find(n => n.dedupKey === 'logerr:plugin/unified-plugin:x')?.resolved).toBe('recovered');
    });
    const { feed } = await listNotifications();
    expect(feed.find(n => n.dedupKey === 'logerr:plugin/sync-plugin:x')?.resolved).toBeUndefined();
  });

  it('fails a unified Plugin whose module evaluation exceeds the code deadline', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'module-timeout');
    await writeManifest(pluginDir, {
      id: 'module-timeout',
      name: 'Module Timeout',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'plugin.ts',
    });
    await writePluginTs(pluginDir, `
await new Promise(() => {});
export function activate() {}
`);
    setPluginCodeTimeoutForTesting(10);
    const registry = new IntegrationRegistry();

    await load(registry);

    expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({
      id: 'module-timeout',
      state: 'failed',
      error: 'Plugin "module-timeout" module evaluation timed out after 10ms',
    }));
    const cacheDir = path.join(import.meta.dirname, '..', '..', '.plugin-cache');
    const cached = await fsp.readdir(cacheDir).catch(() => [] as string[]);
    expect(cached.filter((file) => file.startsWith('module-timeout-'))).toEqual([]);
  });

  describe('where external TypeScript bundles are written', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..');
    const dataDirBundles = () => path.join(WALNUT_HOME, 'cache', 'plugin-bundles');
    /** The files of a plugin's bundles in `dir`, each `<the bundle's folder>/<file>`. */
    const bundleFilesOf = async (dir: string, plugin: string): Promise<string[]> =>
      (await fsp.readdir(dir, { recursive: true })).filter((name) => name.startsWith(`${plugin}-p`) && name.endsWith('.mjs'));

    /** A plugin whose bundle only loads if the package's node_modules resolves from it. */
    async function writeBareImportPlugin(): Promise<void> {
      const pluginDir = path.join(tmpDir, 'plugins', 'bare-import');
      await writeManifest(pluginDir, {
        id: 'bare-import',
        name: 'Bare Import',
        apiVersion: 1,
        engines: { walnut: '>=0.0.0' },
        server: 'plugin.ts',
      });
      await writePluginTs(pluginDir, `
import yaml from 'js-yaml';
export function activate(walnut: any) {
  walnut.registry.tool({
    name: 'parse',
    description: 'Parse YAML with a dependency of the running package',
    async execute() { return yaml.load('a: 1'); },
  });
}
`);
    }

    afterEach(() => setPluginPackageWritableForTesting(null));

    it('a writable package keeps the bundles in <package>/.plugin-cache', async () => {
      await writeBareImportPlugin();
      const registry = new IntegrationRegistry();

      await load(registry);

      expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({ id: 'bare-import', state: 'active' }));
      expect(registry.get('bare-import')?.tools?.map((tool) => tool.name)).toEqual(['bare_import_parse']);
      expect(await resolvePluginBundleDir(getRunningPackageRoot())).toBe(path.join(repoRoot, '.plugin-cache'));
      expect(await fsp.readdir(dataDirBundles()).catch(() => null)).toBeNull();
    });

    it('a read-only package writes them under the data dir, and plugin deps still resolve', async () => {
      // The cloud companion's code tree is root-owned and read-only to the server.
      setPluginPackageWritableForTesting(false);
      await writeBareImportPlugin();
      const legacyCache = path.join(repoRoot, '.plugin-cache');
      const legacyBefore = (await fsp.readdir(legacyCache).catch(() => [] as string[])).length;
      const registry = new IntegrationRegistry();

      await load(registry);

      expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({ id: 'bare-import', state: 'active' }));
      expect(registry.get('bare-import')?.tools?.map((tool) => tool.name)).toEqual(['bare_import_parse']);
      const dirs = await fsp.readdir(dataDirBundles());
      expect(dirs).toHaveLength(1);
      expect(await resolvePluginBundleDir(getRunningPackageRoot())).toBe(path.join(dataDirBundles(), dirs[0]!));
      const link = path.join(dataDirBundles(), dirs[0]!, 'node_modules');
      expect(await fsp.readlink(link)).toBe(path.join(getRunningPackageRoot(), 'node_modules'));
      // The bundle itself was removed after loading; nothing new inside the package.
      expect(await fsp.readdir(path.join(dataDirBundles(), dirs[0]!))).toEqual(['node_modules']);
      expect((await fsp.readdir(legacyCache).catch(() => [] as string[])).length).toBe(legacyBefore);
    });

    // 2026-11-29: a plugin importing Walnut's core was ONE file (most of src/, pulled in
    // through the core's own dynamic imports), whose evaluation held the server's loop in one
    // turn at every start. Split, code behind a dynamic import is its own chunk, parsed only
    // when that import runs, so the chunks stay while the plugin does.
    it('code behind a dynamic import is a chunk of its own, kept on disk while the plugin runs', async () => {
      setPluginPackageWritableForTesting(false);
      const pluginDir = path.join(tmpDir, 'plugins', 'later-chunk');
      await writeManifest(pluginDir, {
        id: 'later-chunk', name: 'Later Chunk', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'plugin.ts',
      });
      await writePluginTs(pluginDir, `
import yaml from 'js-yaml';
export function activate(walnut: any) {
  walnut.registry.tool({
    name: 'later',
    description: 'Runs code the load did not parse',
    async execute() { const { later } = await import('./later.js'); return later(yaml.load('n: 2')); },
  });
}
`);
      await fsp.writeFile(path.join(pluginDir, 'later.ts'), `export function later(doc: any) { return 'only-in-the-later-chunk:' + doc.n; }\n`);
      const registry = new IntegrationRegistry();

      await load(registry);

      expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({ id: 'later-chunk', state: 'active' }));
      const dir = await resolvePluginBundleDir(getRunningPackageRoot());
      const files = await bundleFilesOf(dir, 'later-chunk');
      const entry = files.find((name) => /\/later-chunk-b[0-9a-f]{12}\.mjs$/.test(name));
      expect(entry).toBeDefined();
      const chunks = files.filter((name) => name !== entry);
      expect(chunks.length).toBeGreaterThan(0);
      expect(await fsp.readFile(path.join(dir, entry!), 'utf8')).not.toContain('only-in-the-later-chunk');
      const bodies = await Promise.all(chunks.map((name) => fsp.readFile(path.join(dir, name), 'utf8')));
      expect(bodies.some((body) => body.includes('only-in-the-later-chunk'))).toBe(true);
      // The chunk is imported after the load, from the files it left.
      const tool = registry.get('later-chunk')?.tools?.[0];
      expect(await tool!.execute({})).toContain('only-in-the-later-chunk:2');

      // The next start of the same source: a bundle in a folder of its own, its files the first one's
      // (plugins/plugin-bundle-store.ts), so nothing is written.
      const again = new IntegrationRegistry();
      await load(again);
      const both = await bundleFilesOf(dir, 'later-chunk');
      expect(both).toHaveLength(files.length * 2);
      const inodes = await Promise.all(both.map(async (name) => (await fsp.stat(path.join(dir, name))).ino));
      expect(new Set(inodes).size).toBe(files.length);
      expect(await again.get('later-chunk')!.tools![0]!.execute({})).toContain('only-in-the-later-chunk:2');
    });

    // 2026-12-17: the load evaluated every package ANY file of the bundle imports, so a plugin
    // that imports Walnut's core held the loop at every start for the packages behind dynamic
    // imports its start never runs (a web framework, model SDKs).
    // The guard of that class: the entry waits only for the packages its own static graph
    // reaches, whatever file of the bundle imports the others. Those follow once the entry is
    // in: before their chunk when it is imported first, else in the background.
    describe('when the packages of a bundle are evaluated', () => {
      const seen: string[] = [];
      afterEach(() => {
        resetBundleWarmForTesting();
        delete (globalThis as any).__warmAtLoad;
      });

      /** A plugin whose entry imports one package and whose two tools import a chunk each: the packages are new each run (a module is evaluated once a process). */
      async function writeWarmPlugin(): Promise<void> {
        setPluginPackageWritableForTesting(false);
        const tag = randomUUID().slice(0, 8);
        seen.length = 0;
        (globalThis as any).__warmAtLoad = seen;
        // Found from the bundle's directory by walking up to the test home's node_modules.
        for (const base of ['at-load', 'behind-own', 'behind-shared', 'behind-never']) {
          const pkg = path.join(tmpDir, 'node_modules', `${base}-${tag}`);
          await fsp.mkdir(pkg, { recursive: true });
          await fsp.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: `${base}-${tag}`, main: 'index.js' }));
          await fsp.writeFile(path.join(pkg, 'index.js'), `globalThis.__warmAtLoad.push(${JSON.stringify(base)});\nmodule.exports = ${JSON.stringify(base)};\n`);
        }
        const pluginDir = path.join(tmpDir, 'plugins', 'warm-at-load');
        await writeManifest(pluginDir, {
          id: 'warm-at-load', name: 'Warm At Load', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'plugin.ts',
        });
        await writePluginTs(pluginDir, `
import atLoad from 'at-load-${tag}';
(globalThis as any).__warmAtLoad.push('plugin.ts');
export function activate(walnut: any) {
  walnut.registry.tool({
    name: 'later',
    description: 'Runs a chunk the load did not import',
    async execute() { const { later } = await import('./later.js'); return later(atLoad); },
  });
  walnut.registry.tool({
    name: 'never',
    description: 'Never called',
    async execute() { return (await import('./never.js')).never; },
  });
}
`);
        await fsp.writeFile(path.join(pluginDir, 'later.ts'), `
import own from 'behind-own-${tag}';
import { shared } from './shared.js';
(globalThis as any).__warmAtLoad.push('later.ts');
export function later(first: string) { return [first, own, shared].join('+'); }
`);
        await fsp.writeFile(path.join(pluginDir, 'never.ts'), `
import never2 from 'behind-never-${tag}';
import { shared } from './shared.js';
export const never = never2 + shared;
`);
        await fsp.writeFile(path.join(pluginDir, 'shared.ts'), `
import dep from 'behind-shared-${tag}';
(globalThis as any).__warmAtLoad.push('shared.ts');
export const shared = dep;
`);
      }

      it('evaluates at load only the packages the entry reaches; one behind a dynamic import waits for it, then comes before its chunk', async () => {
        // The background never leaves its first pause here: what an import alone evaluates.
        resetBundleWarmForTesting({ pause: () => new Promise(() => {}) });
        await writeWarmPlugin();
        const registry = new IntegrationRegistry();

        await load(registry);

        expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({ id: 'warm-at-load', state: 'active' }));
        expect(seen).toEqual(['at-load', 'plugin.ts']);
        const tool = registry.get('warm-at-load')?.tools?.find((t) => t.name.endsWith('later'));
        expect(await tool!.execute({})).toContain('at-load+behind-own+behind-shared');
        // The packages of the chunk and of the file it imports, then their code; the other chunk's never.
        expect(seen.slice(2, 4).sort()).toEqual(['behind-own', 'behind-shared']);
        expect(seen.slice(4).sort()).toEqual(['later.ts', 'shared.ts']);
        // Each of the bundle's dynamic imports asks the bundle's gate first, and the gate is one of its files.
        const dir = await resolvePluginBundleDir(getRunningPackageRoot());
        const files = await bundleFilesOf(dir, 'warm-at-load');
        const gate = files.find((name) => name.endsWith('-warm.mjs'));
        expect(gate).toBeDefined();
        const entry = files.find((name) => /\/warm-at-load-b[0-9a-f]{12}\.mjs$/.test(name));
        expect(await fsp.readFile(path.join(dir, entry!), 'utf8')).toContain(`import("./${path.basename(gate!)}").then((g) => g.before(`);
      });

      // Left to the first use, a chunk's packages hold the loop while someone waits on that use.
      it('evaluates the packages behind the chunks in the background once the entry is in, each once, and a chunk then finds them', async () => {
        resetBundleWarmForTesting({ pause: () => new Promise((resolve) => setImmediate(resolve)) });
        await writeWarmPlugin();
        const registry = new IntegrationRegistry();

        await load(registry);

        // No tool was called: the background evaluated what the chunks import, after the entry.
        await vi.waitFor(() => { expect(seen).toHaveLength(5); });
        expect(seen.slice(0, 2)).toEqual(['at-load', 'plugin.ts']);
        expect(seen.slice(2).sort()).toEqual(['behind-never', 'behind-own', 'behind-shared']);
        const tool = registry.get('warm-at-load')?.tools?.find((t) => t.name.endsWith('later'));
        expect(await tool!.execute({})).toContain('at-load+behind-own+behind-shared');
        // The chunk's code only: none of its packages a second time.
        expect(seen.slice(5).sort()).toEqual(['later.ts', 'shared.ts']);
      });

      // The gate is one small file, written after the chunks. Not being able to write it is no
      // reason to refuse the plugin: it loads as a bundle with no warm-up does.
      it('loads a plugin whose bundle gate could not be written: each package is then evaluated with the file that imports it', async () => {
        await writeWarmPlugin();
        const writeFile = fsp.writeFile.bind(fsp) as (...args: unknown[]) => Promise<void>;
        const write = vi.spyOn(fsp, 'writeFile').mockImplementation(((file: unknown, ...rest: unknown[]) => (String(file).endsWith('-warm.mjs')
          ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
          : writeFile(file, ...rest))) as typeof fsp.writeFile);
        const registry = new IntegrationRegistry();
        try {
          await load(registry);
        } finally {
          write.mockRestore();
        }

        expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({ id: 'warm-at-load', state: 'active' }));
        expect(seen).toEqual(['at-load', 'plugin.ts']);
        const dir = await resolvePluginBundleDir(getRunningPackageRoot());
        expect((await bundleFilesOf(dir, 'warm-at-load')).filter((name) => name.endsWith('-warm.mjs'))).toEqual([]);
        // A chunk asks a gate that is not there, and loads all the same.
        const tool = registry.get('warm-at-load')?.tools?.find((t) => t.name.endsWith('later'));
        expect(await tool!.execute({})).toContain('at-load+behind-own+behind-shared');
        expect(seen.slice(2).sort()).toEqual(['behind-own', 'behind-shared', 'later.ts', 'shared.ts']);
      });
    });

    it('refuses a plugin whose server code imports a file as an asset, and leaves none of its files', async () => {
      setPluginPackageWritableForTesting(false);
      const pluginDir = path.join(tmpDir, 'plugins', 'asset-import');
      await writeManifest(pluginDir, {
        id: 'asset-import', name: 'Asset Import', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'plugin.ts',
      });
      await fsp.writeFile(path.join(pluginDir, 'data.bin'), 'BIN');
      await writePluginTs(pluginDir, `
import data from './data.bin' with { type: 'file' };
export function activate() { return data; }
`);
      const registry = new IntegrationRegistry();

      await load(registry);

      const record = getPluginLifecycleRecords(registry).find((r) => r.id === 'asset-import');
      expect(record?.state).not.toBe('active');
      expect(JSON.stringify(record)).toMatch(/as an asset/);
      const dir = await resolvePluginBundleDir(getRunningPackageRoot());
      expect((await fsp.readdir(dir)).filter((name) => name.startsWith('asset-import-'))).toEqual([]);
    });

    // Root passes every access check, so a 0555 dir only reads as read-only to others.
    it.skipIf(process.getuid?.() === 0)('decides by a real access check on the package root', async () => {
      const writableRoot = path.join(tmpDir, 'pkg-writable');
      const readOnlyRoot = path.join(tmpDir, 'pkg-readonly');
      await fsp.mkdir(writableRoot, { recursive: true });
      await fsp.mkdir(readOnlyRoot, { recursive: true });
      await fsp.chmod(readOnlyRoot, 0o555);
      try {
        expect(await resolvePluginBundleDir(writableRoot)).toBe(path.join(writableRoot, '.plugin-cache'));
        expect((await fsp.stat(path.join(writableRoot, '.plugin-cache'))).isDirectory()).toBe(true);

        const dir = await resolvePluginBundleDir(readOnlyRoot);
        expect(dir.startsWith(dataDirBundles() + path.sep)).toBe(true);
        expect(await fsp.readlink(path.join(dir, 'node_modules'))).toBe(path.join(readOnlyRoot, 'node_modules'));
        expect(await fsp.readdir(readOnlyRoot)).toEqual([]);
      } finally {
        await fsp.chmod(readOnlyRoot, 0o755);
      }
    });
  });

  it('fails a unified Plugin whose activate function exceeds the code deadline', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'activation-timeout');
    await writeManifest(pluginDir, {
      id: 'activation-timeout',
      name: 'Activation Timeout',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), `
export function activate() { return new Promise(() => {}); }
`);
    setPluginCodeTimeoutForTesting(1_000);
    const registry = new IntegrationRegistry();

    await load(registry);

    expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({
      id: 'activation-timeout',
      state: 'failed',
      error: 'Plugin "activation-timeout" activation timed out after 1000ms',
    }));
  });

  it('does not count external TypeScript bundling against the Plugin code deadline', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'slow-bundle');
    await writeManifest(pluginDir, {
      id: 'slow-bundle',
      name: 'Slow Bundle',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'plugin.ts',
    });
    await writePluginTs(pluginDir, 'export function activate() {}\n');
    setPluginCodeTimeoutForTesting(500);
    esbuildControl.delayMs = 600;
    const registry = new IntegrationRegistry();

    await load(registry);

    expect(registry.has('slow-bundle')).toBe(true);
    expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({
      id: 'slow-bundle',
      state: 'active',
    }));
  });

  // The packages behind a chunk are evaluated when the chunk is first imported, which can be
  // inside activate(): their evaluation and the loop's turns between them are no more the
  // plugin's code than the entry's own warm-up, which runs before the deadline starts.
  /** A package that takes 700 ms to evaluate (it waits at its top level): a new name each test, as a module is evaluated once a process. */
  async function writeSlowPackage(): Promise<string> {
    const name = `slow-to-evaluate-${randomUUID().slice(0, 8)}`;
    const pkg = path.join(tmpDir, 'node_modules', name);
    await fsp.mkdir(pkg, { recursive: true });
    await fsp.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js' }));
    await fsp.writeFile(path.join(pkg, 'index.js'), 'await new Promise((resolve) => setTimeout(resolve, 700));\nexport default "evaluated";\n');
    return name;
  }

  it('does not count the evaluation of a chunk\'s packages against the Plugin code deadline', async () => {
    setPluginPackageWritableForTesting(false);
    const name = await writeSlowPackage();
    const pluginDir = path.join(tmpDir, 'plugins', 'slow-chunk-package');
    await writeManifest(pluginDir, {
      id: 'slow-chunk-package', name: 'Slow Chunk Package', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'plugin.ts',
    });
    await writePluginTs(pluginDir, `
export async function activate(walnut: any) {
  const { value } = await import('./later.js');
  walnut.registry.tool({ name: 'value', description: 'What the chunk holds', async execute() { return value; } });
}
`);
    await fsp.writeFile(path.join(pluginDir, 'later.ts'), `import value from '${name}';\nexport { value };\n`);
    setPluginCodeTimeoutForTesting(500);
    const registry = new IntegrationRegistry();
    try {
      await load(registry);

      expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({ id: 'slow-chunk-package', state: 'active' }));
      expect(await registry.get('slow-chunk-package')?.tools?.[0]?.execute({})).toContain('evaluated');
    } finally {
      setPluginPackageWritableForTesting(null);
    }
  });

  // The deadline is later by what the plugin's bundle waited on its packages, and by no more:
  // code that hangs once they are evaluated is timed out all the same.
  it('times out a Plugin whose activation hangs after the packages of a chunk it imports were evaluated', async () => {
    setPluginPackageWritableForTesting(false);
    const name = await writeSlowPackage();
    const pluginDir = path.join(tmpDir, 'plugins', 'hung-after-chunk');
    await writeManifest(pluginDir, {
      id: 'hung-after-chunk', name: 'Hung After Chunk', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'plugin.ts',
    });
    await writePluginTs(pluginDir, `
export async function activate() {
  await import('./later.js');
  await new Promise(() => {});
}
`);
    await fsp.writeFile(path.join(pluginDir, 'later.ts'), `import value from '${name}';\nexport { value };\n`);
    setPluginCodeTimeoutForTesting(500);
    const registry = new IntegrationRegistry();
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    try {
      // The load ends: under a deadline that kept waiting for the packages it never would.
      const ended = await Promise.race([
        load(registry).then(() => true),
        new Promise<boolean>((resolve) => { giveUp = setTimeout(() => resolve(false), 20_000); }),
      ]);

      expect(ended).toBe(true);
      expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({
        id: 'hung-after-chunk',
        state: 'failed',
        error: 'Plugin "hung-after-chunk" activation timed out after 500ms',
      }));
    } finally {
      clearTimeout(giveUp);
      setPluginPackageWritableForTesting(null);
    }
  });

  // The deadline is asked again when it comes due, and a wait on packages may have begun a
  // moment before: on the clock, with a package that stays in evaluation until it is released.
  describe('the Plugin code deadline while the code waits on the packages of a chunk', () => {
    let clockMs = 0;
    let failure: Error | undefined;
    let failedAtMs = -1;
    const loopTurns = async (count = 10): Promise<void> => { for (let n = 0; n < count; n++) await new Promise<void>((resolve) => setImmediate(resolve)); };
    /** One millisecond at a time, on the timers and on the clock of the sleep ledger and of the warm-up. */
    const tick = async (ms: number): Promise<void> => {
      for (let n = 0; n < ms && !failure; n++) { clockMs++; vi.advanceTimersByTime(1); await loopTurns(1); }
    };

    beforeEach(() => {
      clockMs = 0;
      failure = undefined;
      failedAtMs = -1;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      __resetSleepLedgerForTest({ now: () => 1_700_000_000_000 + clockMs, monoNow: () => clockMs });
      setPluginCodeTimeoutForTesting(500);
    });

    afterEach(() => {
      vi.useRealTimers();
      __resetSleepLedgerForTest(null);
    });

    /** A bundle of `plugin` whose chunk imports one package, and code of the plugin that never ends under the deadline. */
    async function codeThatImportsAHeldChunk(plugin: string) {
      const stem = `held-p1-${randomUUID()}`;
      const dir = path.join(tmpDir, 'held-bundle');
      await fsp.mkdir(dir, { recursive: true });
      const file = (key: string) => path.join(dir, key ? `${stem}-${key}.mjs` : `${stem}.mjs`);
      const warmUp = bundleWarmUp(file(''));
      warmUp.transform(`export const later = () => import("./${stem}-chunk001.mjs");\n`, file(''));
      warmUp.transform('import x from "pkg-held";\nexport { x };\n', file('chunk001'));
      const gate = (await warmUp.finish())!;
      const module = await import(gate) as { packages: Array<() => Promise<unknown>>; before(key: string): Promise<void> | undefined };
      let release: (() => void) | undefined;
      module.packages[0] = () => new Promise<void>((resolve) => { release = resolve; });
      await warmBundlePackages(gate, { plugin, now: () => clockMs });
      void withPluginCodeDeadline(new Promise(() => {}), plugin, 'activation').catch((err: Error) => { failure = err; failedAtMs = clockMs; });
      return {
        /** The code imports the chunk: its import asks the gate, which evaluates the package first. */
        importChunk: () => { void module.before('chunk001'); },
        /** The package's evaluation ends. */
        release: async () => { await loopTurns(); release!(); await loopTurns(); },
      };
    }

    it('looks again no sooner than a floor, not once for every millisecond the wait has lasted, and is late by less than the floor', async () => {
      const code = await codeThatImportsAHeldChunk('waits-on-packages');
      await tick(499);
      const armed = vi.spyOn(globalThis, 'setTimeout');
      try {
        // A millisecond before the deadline the code imports a chunk, whose package takes 251 ms.
        code.importChunk();
        await tick(251);

        expect(failure).toBeUndefined();
        // The deadline's own timers (the warm-up's are its 30 s budgets): due at 500, 600 and 700.
        const again = armed.mock.calls.filter(([, ms]) => typeof ms === 'number' && ms <= WARMING_RECHECK_MS);
        expect(again.length).toBeGreaterThanOrEqual(1);
        expect(again.length).toBeLessThanOrEqual(4);

        // The code had 499 ms; once the package is evaluated it has its last one, then the floor at most.
        await code.release();
        expect(failure).toBeUndefined();
        await tick(2 * WARMING_RECHECK_MS);
        expect(failure?.message).toBe('Plugin "waits-on-packages" activation timed out after 500ms');
        expect(failedAtMs).toBeGreaterThanOrEqual(751);
        expect(failedAtMs).toBeLessThan(751 + WARMING_RECHECK_MS);
      } finally {
        armed.mockRestore();
      }
    });

    // The floor carries the code through a wait that is under way; what the wait took still
    // counts once it is over (a deadline that only looked at "under way" would come at 700).
    it('is later by all the time the code waited on its packages, also once that wait is over', async () => {
      const code = await codeThatImportsAHeldChunk('waited-early');
      // The code runs 100 ms, imports a chunk whose package takes 590 ms, then runs on.
      await tick(100);
      code.importChunk();
      await tick(590);
      await code.release();
      // It had 100 ms of its 500: the other 400 run from 690.
      await tick(399);
      expect(failure).toBeUndefined();
      await tick(2 * WARMING_RECHECK_MS);
      expect(failure?.message).toBe('Plugin "waited-early" activation timed out after 500ms');
      expect(failedAtMs).toBeGreaterThanOrEqual(1_090);
      expect(failedAtMs).toBeLessThan(1_090 + WARMING_RECHECK_MS);
    });

    it('does not time the code out when its wait on a chunk\'s packages began in the millisecond the deadline came due', async () => {
      const code = await codeThatImportsAHeldChunk('waits-at-the-deadline');
      await tick(499);
      // The 500th millisecond: the code imports a chunk, and the deadline comes due.
      clockMs++;
      code.importChunk();
      vi.advanceTimersByTime(1);
      await loopTurns();

      expect(failure).toBeUndefined();
      await tick(60);
      expect(failure).toBeUndefined();
      // The package took 60 ms, in which the code could not run: it is timed out once those passed again.
      await code.release();
      await tick(2 * WARMING_RECHECK_MS);
      expect(failure?.message).toBe('Plugin "waits-at-the-deadline" activation timed out after 500ms');
      expect(failedAtMs).toBeGreaterThanOrEqual(560);
      expect(failedAtMs).toBeLessThan(560 + WARMING_RECHECK_MS);
    });
  });

  // The deadline waits again when it comes due (for a chunk's packages), so it is a timeout
  // that re-arms: such a one counts the time the machine was awake (lib/awake-deadline.ts).
  // A sleep while a plugin's code runs took none of the plugin's time.
  it('does not count the time the machine slept against the Plugin code deadline', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'slept-through');
    await writeManifest(pluginDir, {
      id: 'slept-through', name: 'Slept Through', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    // An activation slower than the deadline (500 ms below); the machine sleeps one turn into
    // it, once the deadline is armed.
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), `
export function activate() {
  return new Promise((resolve) => setImmediate(() => {
    globalThis.__walnutTestMachineSleeps();
    setTimeout(resolve, 800);
  }));
}
`);
    // A sleep moves the wall clock and not the monotonic one (process.hrtime under Bun).
    let sleptMs = 0;
    __resetSleepLedgerForTest({ now: () => REAL_SLEEP_CLOCKS.now() + sleptMs, monoNow: REAL_SLEEP_CLOCKS.monoNow });
    (globalThis as any).__walnutTestMachineSleeps = () => { sleptMs += 10 * 60_000; };
    setPluginCodeTimeoutForTesting(500);
    const registry = new IntegrationRegistry();
    try {
      await load(registry);

      expect(sleptMs).toBe(10 * 60_000);
      expect(getPluginLifecycleRecords(registry)).toContainEqual(expect.objectContaining({ id: 'slept-through', state: 'active' }));
    } finally {
      __resetSleepLedgerForTest(null);
      delete (globalThis as any).__walnutTestMachineSleeps;
    }
  });

  it('preserves this for object-style activate and deactivate methods', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'object-plugin');
    await writeManifest(pluginDir, {
      id: 'object-plugin',
      name: 'Object Plugin',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), `
export default {
  walnut: null,
  async activate(walnut) {
    this.walnut = walnut;
    await this.walnut.storage.writeJson('state.json', { active: true });
  },
  async deactivate() {
    await this.walnut.storage.writeJson('state.json', { active: false });
  }
};
`);
    const registry = new IntegrationRegistry();
    await load(registry);
    const stateFile = path.join(tmpDir, 'plugin-data', 'object-plugin', 'state.json');
    expect(JSON.parse(await fsp.readFile(stateFile, 'utf8'))).toEqual({ active: true });

    await disableLoadedPlugin(registry, 'object-plugin');

    expect(JSON.parse(await fsp.readFile(stateFile, 'utf8'))).toEqual({ active: false });
  });

  it('keeps contributions registered after activation live', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'late-plugin');
    await writeManifest(pluginDir, {
      id: 'late-plugin',
      name: 'Late Plugin',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), `
export async function activate(walnut) {
  walnut.http.route('POST', '/register-late', async () => {
    walnut.http.route('GET', '/late', async () => ({ json: { late: true } }));
    walnut.registry.tool({ name: 'late', description: 'Late tool', async execute() { return 'late'; } });
    walnut.registry.agentContext('Late contribution is active.');
    return { json: { registered: true } };
  });
}
`);
    const registry = new IntegrationRegistry();
    await load(registry);
    const plugin = registry.get('late-plugin')!;
    const app = express();
    app.use('/api/plugins', createPluginRouteDispatcher(registry));

    await request(app).get('/api/plugins/late-plugin/late').expect(404);
    await request(app).post('/api/plugins/late-plugin/register-late').expect(200, { registered: true });

    expect(plugin.tools?.map((tool) => tool.name)).toEqual(['late_plugin_late']);
    expect(plugin.agentContext).toBe('Late contribution is active.');
    expect(plugin.httpRoutes).toHaveLength(2);
    await request(app).get('/api/plugins/late-plugin/late').expect(200, { late: true });
  });

  it('additive discovery activates only newly installed Plugins', async () => {
    await writeCountingUnifiedPlugin(path.join(tmpDir, 'plugins', 'existing-plugin'), 'existing-plugin');
    const registry = new IntegrationRegistry();
    await load(registry);
    expect(await readActivationCount('existing-plugin')).toBe(1);

    await writeCountingUnifiedPlugin(path.join(tmpDir, 'plugins', 'new-plugin'), 'new-plugin');
    await loadNewPlugins(registry);

    expect(await readActivationCount('existing-plugin')).toBe(1);
    expect(await readActivationCount('new-plugin')).toBe(1);
    expect(registry.getAll().filter((plugin) => plugin.id === 'existing-plugin')).toHaveLength(1);
    expect(registry.getAll().filter((plugin) => plugin.id === 'new-plugin')).toHaveLength(1);
  });

  it('replaces a loaded plugin on global reload without duplicate contributions', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'reloadable');
    await writeManifest(pluginDir, { id: 'reloadable', name: 'Before' });
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);
    const registry = new IntegrationRegistry();
    await load(registry);
    expect(registry.get('reloadable')?.name).toBe('Before');

    await writeManifest(pluginDir, { id: 'reloadable', name: 'After' });
    await load(registry);

    expect(registry.get('reloadable')?.name).toBe('After');
    expect(registry.getAll().filter((plugin) => plugin.id === 'reloadable')).toHaveLength(1);
    expect(registry.getTombstone('reloadable')).toBeUndefined();
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'reloadable', state: 'active' }),
    ]));
  });

  it('reloads only the requested plugin', async () => {
    await writeCountingUnifiedPlugin(path.join(tmpDir, 'plugins', 'plugin-a'), 'plugin-a');
    await writeCountingUnifiedPlugin(path.join(tmpDir, 'plugins', 'plugin-b'), 'plugin-b');
    const registry = new IntegrationRegistry();
    await load(registry);

    await reloadLoadedPlugin(registry, 'plugin-a');

    expect(await readActivationCount('plugin-a')).toBe(2);
    expect(await readActivationCount('plugin-b')).toBe(1);
    expect(registry.getAll().filter((plugin) => plugin.id === 'plugin-a')).toHaveLength(1);
    expect(vi.mocked(updatePluginConfig)).toHaveBeenCalledWith('plugin-a', { enabled: true });
  });

  it('persists disable before a later global reload', async () => {
    await writeCountingUnifiedPlugin(path.join(tmpDir, 'plugins', 'persistent-disable'), 'persistent-disable');
    const registry = new IntegrationRegistry();
    await load(registry);

    await disableLoadedPlugin(registry, 'persistent-disable');
    expect(vi.mocked(updatePluginConfig)).toHaveBeenCalledWith('persistent-disable', { enabled: false });

    vi.mocked(getConfig).mockResolvedValue({
      version: 1,
      user: { name: 'test' },
      defaults: { priority: 'none' },
      provider: { type: 'bedrock' },
      plugins: { 'persistent-disable': { enabled: false } },
    } as any);
    await load(registry);

    expect(registry.has('persistent-disable')).toBe(false);
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'persistent-disable', state: 'disabled' }),
    ]));
    expect(await readActivationCount('persistent-disable')).toBe(1);
  });

  it('serializes concurrent global reloads', async () => {
    await writeCountingUnifiedPlugin(path.join(tmpDir, 'plugins', 'serialized'), 'serialized');
    const registry = new IntegrationRegistry();

    await Promise.all([load(registry), load(registry)]);

    expect(registry.getAll().filter((plugin) => plugin.id === 'serialized')).toHaveLength(1);
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'serialized', state: 'active' }),
    ]));
    expect(await readActivationCount('serialized')).toBe(2);
  });

  it('follows a local development symlink and canonicalizes its target', async () => {
    const target = path.join(tmpDir, 'linked-source');
    await writeManifest(target, { id: 'linked-plugin', name: 'Linked Plugin' });
    await writePluginTs(target, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);
    const externalDir = path.join(tmpDir, 'plugins');
    await fsp.mkdir(externalDir, { recursive: true });
    await fsp.symlink(target, path.join(externalDir, 'linked-plugin'), 'dir');

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.get('linked-plugin')?.pluginDir).toBe(await fsp.realpath(target));
  });
});

describe('manifest v2 capabilities', () => {
  it('loads a plugin with explicit capabilities.sync', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'cap-sync');
    await writeManifest(pluginDir, {
      id: 'cap-sync',
      name: 'Cap Sync',
      capabilities: { sync: {} },
    });
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);
    expect(registry.has('cap-sync')).toBe(true);
  });

  // `tools` and `ui` became SUPPORTED capabilities (see plugin-capabilities.test.ts),
  // so this forward-compat check now uses the two still-reserved names.
  it('skips a plugin declaring only unsupported capabilities, without importing it', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'future-only');
    await writeManifest(pluginDir, {
      id: 'future-only',
      name: 'Future Only',
      capabilities: { hooks: { entry: 'hooks.ts' }, routines: { entry: 'routines.ts' } },
    });
    // Deliberately broken entry — must NOT be imported/bundled
    await writePluginTs(pluginDir, 'this is not valid typescript {{{');

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('future-only')).toBe(false);
    const entry = getUnsupportedPlugins().find(p => p.id === 'future-only');
    expect(entry).toBeDefined();
    expect(entry!.capabilities.sort()).toEqual(['hooks', 'routines']);
  });

  it('rejects unsupported apiVersion before importing plugin code', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'future-api');
    await writeManifest(pluginDir, {
      id: 'future-api',
      name: 'Future API',
      apiVersion: 99,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), 'throw new Error("must not import")');

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('future-api')).toBe(false);
    expect(getUnsupportedPlugins()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'future-api', apiVersion: 99, reason: expect.stringContaining('Unsupported') }),
    ]));
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'future-api', state: 'unsupported' }),
    ]));
  });

  it('enforces engines.walnut before importing unified plugin code', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'newer-walnut');
    await writeManifest(pluginDir, {
      id: 'newer-walnut',
      name: 'Newer Walnut',
      apiVersion: 1,
      engines: { walnut: '>=999.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), 'throw new Error("must not import")');

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('newer-walnut')).toBe(false);
    expect(getUnsupportedPlugins()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'newer-walnut', reason: expect.stringContaining('Requires Walnut') }),
    ]));
  });

  it('blames itself for an external plugin, and still loads built-ins, when Walnut cannot determine its own version', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'unknown-host');
    await writeManifest(pluginDir, {
      id: 'unknown-host',
      name: 'Unknown Host',
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), 'throw new Error("must not import")');
    versionControl.known = false;

    const registry = new IntegrationRegistry();
    await load(registry);

    expect(registry.has('unknown-host')).toBe(false);
    const entry = getUnsupportedPlugins().find((plugin) => plugin.id === 'unknown-host');
    expect(entry?.reason).toContain('Walnut bug');
    expect(entry?.reason).toContain('>=0.0.0');
    // '>=0.0.0' is satisfied by a literal '0.0.0', so the refusal proves the gate
    // fired on "version unknown", and the module was never evaluated (it throws).
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'unknown-host', state: 'unsupported' }),
    ]));
    // Scoped to the plugin under test: a built-in whose `core:*` service this harness
    // never published (the calendar's EventKit source) fails by design here, and that
    // is not what this test grades.
    expect(getPluginLifecycleRecords(registry)
      .some((record) => record.id === 'unknown-host' && record.state === 'failed')).toBe(false);
    // A built-in ships inside the host, so an unknown version is not a mismatch it
    // can have. Refusing built-ins here would drop `local` and leave no task source.
    expect(registry.has('local')).toBe(true);
    expect(getUnsupportedPlugins().some((plugin) => plugin.id === 'local')).toBe(false);
    expect(getPluginLifecycleRecords(registry)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'local', state: 'active' }),
    ]));
  });

  it('loads a sync plugin that also declares unknown capabilities (warn + ignore)', async () => {
    const pluginDir = path.join(tmpDir, 'plugins', 'mixed-caps');
    await writeManifest(pluginDir, {
      id: 'mixed-caps',
      name: 'Mixed Caps',
      capabilities: { sync: {}, hooks: { entry: 'hooks.ts' } },
    });
    await writePluginTs(pluginDir, `
export default function register(api) {
  api.registerSync(${NOOP_SYNC_SOURCE});
}
`);

    const registry = new IntegrationRegistry();
    await load(registry);
    expect(registry.has('mixed-caps')).toBe(true);
    expect(getUnsupportedPlugins().some(p => p.id === 'mixed-caps')).toBe(false);
  });
});

describe('plugin load order', () => {
  /** A minimal apiVersion 1 external plugin whose activate does nothing. */
  async function writeInertUnifiedPlugin(pluginDir: string, id: string): Promise<void> {
    await writeManifest(pluginDir, {
      id,
      name: id,
      apiVersion: 1,
      engines: { walnut: '>=0.0.0' },
      server: 'dist/server.mjs',
    });
    await fsp.mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(pluginDir, 'dist', 'server.mjs'), 'export function activate() {}\n');
  }

  it('loads local first, then built-ins, then externals, all in discovery order', async () => {
    // Ids chosen to sort alphabetically BEFORE every built-in id, so any sort by
    // name (or by dependency with a name tie-break) would hoist them to the front.
    for (const id of ['aaa-order-ext', 'aab-order-ext', 'aac-order-ext']) {
      await writeInertUnifiedPlugin(path.join(tmpDir, 'plugins', id), id);
    }

    const registry = new IntegrationRegistry();
    await load(registry);

    // Discovery is by directory name, the order Node's readdir lists (the loader
    // sorts, since bun lists in the file system's order), so the expectation is
    // derived from the same reads, sorted. A plugin still loads after the plugins
    // it depends on (mail-imap after mail). Ids come from each manifest, never
    // from the directory name.
    const builtinDir = path.join(import.meta.dirname, '..', '..', 'src', 'integrations');
    const builtins: { id: string; deps: string[] }[] = [];
    for (const entry of sortedByName(await fsp.readdir(builtinDir, { withFileTypes: true }))) {
      if (!entry.isDirectory()) continue;
      const manifest = await fsp.readFile(path.join(builtinDir, entry.name, 'manifest.json'), 'utf8').then(
        (text) => JSON.parse(text) as { id?: string; dependencies?: Record<string, string> },
        () => null,
      );
      if (manifest?.id) builtins.push({ id: manifest.id, deps: Object.keys(manifest.dependencies ?? {}) });
    }
    const builtinIds: string[] = [];
    const place = (id: string): void => {
      const plugin = builtins.find((b) => b.id === id);
      if (!plugin || builtinIds.includes(id)) return;
      for (const dep of plugin.deps) place(dep);
      builtinIds.push(id);
    };
    for (const plugin of builtins) place(plugin.id);
    const externalIds = sortedByName(await fsp.readdir(path.join(tmpDir, 'plugins'), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    const expected = ['local', ...builtinIds.filter((id) => id !== 'local'), ...externalIds];

    expect(getPluginLifecycleRecords(registry).map((record) => record.id)).toEqual(expected);
    // Guards the guard: once the pinned order equals the alphabetical one, this
    // test can no longer tell a preserved discovery order from a sorted one.
    expect(expected).not.toEqual([...expected].sort());
  });
});
