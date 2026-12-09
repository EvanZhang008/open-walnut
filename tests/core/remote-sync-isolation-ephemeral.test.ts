/**
 * The plugin sync gate on an ephemeral server (src/core/integration-loader.ts): every plugin's
 * sync is off there, because its plugins/ dir is a copy of the person's real one, EXCEPT on a
 * home of its own (`--_own-accounts`, no data-copy marker), where the server made that dir itself.
 *
 * The miss this pins: a browser fixture server (plugin-connection-server.ts) runs with
 * `--_ephemeral-child --_own-accounts` and a sync plugin of its own; since every plugin was gated
 * on an ephemeral server, its sync never ran and the dead-credential card it exists to show never
 * came. A shipped plugin stays gated everywhere, own home or not.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-remote-sync-ephemeral', { IS_EPHEMERAL: true }));

const pluginConfigs: Record<string, Record<string, unknown>> = {};
vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: vi.fn(async () => ({
    version: 1,
    user: { name: 'test' },
    defaults: { priority: 'none' },
    provider: { type: 'bedrock' },
    plugins: pluginConfigs,
  })),
  seedConfigDefaults: vi.fn(async () => {}),
  updatePluginConfig: vi.fn(async () => {}),
  patchPluginConfig: vi.fn(async () => ({ config: {}, changed: false })),
}));

import { WALNUT_HOME } from '../../src/constants.js';
import { DATA_COPY_MARKER, OWN_ACCOUNTS_FLAG } from '../../src/core/remote-sync-isolation.js';
import { registry } from '../../src/core/integration-registry.js';
import { loadPlugins, disposeLoadedPlugins } from '../../src/core/integration-loader.js';

const NOOP_SYNC = `{
  createTask: async () => null, deleteTask: async () => {}, updateTitle: async () => {},
  updateDescription: async () => {}, updateSummary: async () => {}, updateNote: async () => {},
  updateConversationLog: async () => {}, updatePriority: async () => {}, updatePhase: async () => {},
  updateDueDate: async () => {}, updateProject: async () => {}, updateDependencies: async () => {},
  associateSubtask: async () => {}, disassociateSubtask: async () => {},
  pushTask: async () => ({ serverTimestamp: new Date().toISOString() }), syncPoll: async () => {},
}`;

async function writeSyncPlugin(id: string): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'plugins', id);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ id, name: `Fixture ${id}`, version: '1.0.0' }));
  await fsp.writeFile(path.join(dir, 'index.mjs'), `export default function register(api) {\n  api.registerSync(${NOOP_SYNC});\n}\n`);
}

const argv = process.argv;

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  for (const key of Object.keys(pluginConfigs)) delete pluginConfigs[key];
  registry.clear();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network refused in test'); }));
  await writeSyncPlugin('own-sync');
});

afterEach(async () => {
  process.argv = argv;
  await disposeLoadedPlugins(registry).catch(() => {});
  registry.clear();
  vi.unstubAllGlobals();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

describe('the plugin sync gate on an ephemeral server', () => {
  it('turns off a plugin of the home when the home is a copy of the person data (no own-accounts flag)', async () => {
    process.argv = [...argv, '--_ephemeral-child'];
    await loadPlugins(registry);
    expect(registry.get('own-sync')?.hasSync).toBe(false);
  });

  it('keeps a plugin of the home syncing on a home of its own, and a shipped one still off', async () => {
    process.argv = [...argv, '--_ephemeral-child', OWN_ACCOUNTS_FLAG];
    pluginConfigs['ms-todo'] = { client_id: 'a-real-looking-client-id' };
    await loadPlugins(registry);
    expect(registry.get('own-sync')?.hasSync).toBe(true);
    expect(registry.get('ms-todo')?.hasSync).toBe(false);
  });

  // 2026-12-09 deep test (tests/core/ephemeral-plugin-sync-isolation.test.ts): the gate read only argv,
  // so a server the boot took for ephemeral with no flag in argv let the copy's plugins sync.
  it('turns it off on an ephemeral server whose argv names no flag', async () => {
    await loadPlugins(registry);
    expect(registry.get('own-sync')?.hasSync).toBe(false);
  });

  it('turns it off on a data-copy home served with no flag at all', async () => {
    await fsp.writeFile(path.join(WALNUT_HOME, DATA_COPY_MARKER), '{}');
    await loadPlugins(registry);
    expect(registry.get('own-sync')?.hasSync).toBe(false);
  });

  it('turns it off again when that home carries the data-copy marker, flag or not', async () => {
    process.argv = [...argv, '--_ephemeral-child', OWN_ACCOUNTS_FLAG];
    await fsp.writeFile(path.join(WALNUT_HOME, DATA_COPY_MARKER), '{}');
    await loadPlugins(registry);
    expect(registry.get('own-sync')?.hasSync).toBe(false);
  });
});
