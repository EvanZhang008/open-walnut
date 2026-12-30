/**
 * External plugin tests — verifies register() works correctly when loaded
 * as an external plugin from ~/.open-walnut/plugins/sample-sync/.
 *
 * Uses esbuild to bundle the plugin on-the-fly (same approach as the
 * production integration-loader), then dynamically imports the bundle.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createTestPluginApi, createMockTask } from '../core/plugin-test-utils.js';
import type { IntegrationSync } from '../../src/core/integration-types.js';

// ── Plugin location ──

const PLUGIN_DIR = path.join(os.homedir(), '.open-walnut', 'plugins', 'sample-sync');
const PLUGIN_ENTRY = path.join(PLUGIN_DIR, 'plugin.ts');

// The built-in integrations dir inside the walnut repo (used for rebasing imports)
const SRC_DIR = path.resolve(__dirname, '..', '..', 'src');
const BUILTIN_DIR = path.join(SRC_DIR, 'integrations');

// ── Bundle state ──

let bundledFile: string | null = null;
let register: (api: any) => void;

/**
 * This suite exercises a plugin that lives OUTSIDE the repo
 * (~/.open-walnut/plugins/sample-sync/) — external plugins are never committed. On
 * any machine that hasn't installed it, the plugin simply isn't there, so the
 * suite skips instead of failing: an absent optional plugin is not a regression,
 * and a hard throw here would fail every one of these tests in CI and on any
 * machine without the plugin.
 */
const PLUGIN_INSTALLED = fs.existsSync(PLUGIN_ENTRY);

// ── Setup: bundle the external plugin like the production loader does ──

beforeAll(async () => {
  if (!PLUGIN_INSTALLED) return;

  const { build } = await import('esbuild');
  const pluginName = 'sample-sync';
  const outfile = path.join(os.tmpdir(), `open-walnut-test-plugin-${pluginName}-${Date.now()}.mjs`);

  await build({
    entryPoints: [PLUGIN_ENTRY],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    external: ['bun:sqlite'],
    logLevel: 'silent',
    plugins: [{
      name: 'rebase-walnut-imports',
      setup(b) {
        // Rebase parent-directory imports (../../core/, ../../utils/, etc.)
        // to the walnut src/ tree so they resolve correctly at bundle time.
        b.onResolve({ filter: /^\.\.\// }, (args) => {
          const subPath = path.relative(PLUGIN_DIR, args.importer);
          const assumedImporter = path.join(BUILTIN_DIR, pluginName, subPath);
          const resolved = path.resolve(path.dirname(assumedImporter), args.path);
          for (const candidate of [
            resolved.replace(/\.js$/, '.ts'),
            resolved,
            path.join(resolved.replace(/\.js$/, ''), 'index.ts'),
          ]) {
            try { if (fs.statSync(candidate).isFile()) return { path: candidate }; } catch { /* next */ }
          }
          return undefined;
        });
      },
    }],
  });

  bundledFile = outfile;

  // Dynamically import the bundled module and extract the default export
  const mod = await import(pathToFileURL(outfile).href);
  register = mod.default;

  if (typeof register !== 'function') {
    throw new Error(
      `Expected default export to be a function, got ${typeof register}. ` +
      'The bundled plugin may have a different export shape.',
    );
  }
});

afterAll(async () => {
  // Clean up the temporary bundled file
  if (bundledFile) {
    await fsp.unlink(bundledFile).catch(() => {});
  }
});

// ── Helpers ──

function extPluginApi(configOverrides?: Record<string, unknown>) {
  return createTestPluginApi(
    { id: 'sample-sync', name: 'SampleSync' },
    { room_id: 'R-123456', project: 'Work', ...configOverrides },
  );
}

function extPluginTask(overrides?: Partial<ReturnType<typeof createMockTask>>) {
  return createMockTask({ project: 'Work', source: 'sample-sync', ...overrides });
}

// ── Tests ──

describe.skipIf(!PLUGIN_INSTALLED)('External plugin registration', () => {
  it('registers sync with all required methods', () => {
    const { api, collected } = extPluginApi();
    register(api);

    expect(collected.sync).not.toBeNull();
    const methods: (keyof IntegrationSync)[] = [
      'createTask', 'deleteTask', 'updateTitle', 'updateDescription',
      'updateSummary', 'updateNote', 'updateConversationLog', 'updatePriority',
      'updatePhase', 'updateDueDate', 'updateProject',
      'updateDependencies', 'associateSubtask', 'disassociateSubtask', 'syncPoll',
    ];
    for (const m of methods) {
      expect(typeof collected.sync![m], `sync.${m} should be a function`).toBe('function');
    }
  });

  it('registers source claim at priority 10', () => {
    const { api, collected } = extPluginApi({ project: 'Work' });
    register(api);

    expect(collected.claim).not.toBeNull();
    expect(collected.claim!.priority).toBe(10);
  });

  it('source claim returns true for the configured project (case-insensitive)', () => {
    const { api, collected } = extPluginApi({ project: 'Work' });
    register(api);

    // Exact match
    expect(collected.claim!.fn('Work')).toBe(true);
    // Case-insensitive
    expect(collected.claim!.fn('work')).toBe(true);
    expect(collected.claim!.fn('WORK')).toBe(true);
    // Non-matching projects
    expect(collected.claim!.fn('Personal')).toBe(false);
    // Inbox ('') is structurally local-only and can never be claimed.
    expect(collected.claim!.fn('')).toBe(false);
  });

  it('source claim returns false for every project when the project config is empty', () => {
    const { api, collected } = extPluginApi({ project: '' });
    register(api);

    expect(collected.claim!.fn('Work')).toBe(false);
    expect(collected.claim!.fn('Personal')).toBe(false);
    expect(collected.claim!.fn('')).toBe(false);
  });

  it('registers display metadata with badge "T" and green color', () => {
    const { api, collected } = extPluginApi();
    register(api);

    expect(collected.display).not.toBeNull();
    expect(collected.display!.badge).toBe('T');
    expect(collected.display!.badgeColor).toBe('#00A86B');
    expect(collected.display!.externalLinkLabel).toBe('SampleSync');
  });

  it('display isSynced checks ext.sample-sync.id', () => {
    const { api, collected } = extPluginApi();
    register(api);

    // Quoted: `sample-sync` contains a hyphen, so a bare key is a syntax error.
    // Unquoted, esbuild fails to transform this file — which broke whole-suite
    // collection (`vitest related`, coverage runs) for every other test too.
    const syncedTask = extPluginTask({ ext: { 'sample-sync': { id: 'EXT-123' } } });
    expect(collected.display!.isSynced(syncedTask)).toBe(true);

    const unsyncedTask = extPluginTask();
    expect(collected.display!.isSynced(unsyncedTask)).toBe(false);

    const emptyExtTask = extPluginTask({ ext: {} });
    expect(collected.display!.isSynced(emptyExtTask)).toBe(false);
  });

  it('display getExternalUrl returns task external_url', () => {
    const { api, collected } = extPluginApi();
    register(api);

    const taskWithUrl = extPluginTask({ external_url: 'https://sample-sync.example.com/EXT-123' } as any);
    expect(collected.display!.getExternalUrl(taskWithUrl)).toBe('https://sample-sync.example.com/EXT-123');

    const taskWithoutUrl = extPluginTask();
    expect(collected.display!.getExternalUrl(taskWithoutUrl)).toBeNull();
  });

  it('display syncTooltip shows error when sync_error is present', () => {
    const { api, collected } = extPluginApi();
    register(api);

    const errorTask = extPluginTask({ sync_error: 'GraphQL timeout' });
    expect(collected.display!.syncTooltip!(errorTask)).toContain('GraphQL timeout');

    const okTask = extPluginTask();
    expect(collected.display!.syncTooltip!(okTask)).toBe('Synced to SampleSync');
  });

  it('registers agent context mentioning SampleSync', () => {
    const { api, collected } = extPluginApi();
    register(api);

    expect(collected.agentContext).not.toBeNull();
    expect(collected.agentContext).toContain('SampleSync');
    expect(collected.agentContext).toContain('sample-sync');
  });

  it('registers at least one migration function', () => {
    const { api, collected } = extPluginApi();
    register(api);

    expect(collected.migrations.length).toBeGreaterThanOrEqual(1);
  });
});

describe.skipIf(!PLUGIN_INSTALLED)('External plugin migration', () => {
  it('migrates sample-sync_id to ext.sample-sync.id', () => {
    const { api, collected } = extPluginApi();
    register(api);

    const task = extPluginTask() as any;
    task['sample-sync_id'] = 'EXT-456';
    task['sample-sync_short_id'] = 'S456';
    task['sample-sync_comment_id'] = 'comment-789';
    task['sample-sync_tags'] = ['bug', 'p1'];

    const migrated = collected.migrations[0]([task]);

    expect(migrated[0].ext?.['sample-sync']).toEqual({
      id: 'EXT-456',
      short_id: 'S456',
      comment_id: 'comment-789',
      tags: ['bug', 'p1'],
    });
    // Old fields should be removed
    expect(task['sample-sync_id']).toBeUndefined();
    expect(task['sample-sync_short_id']).toBeUndefined();
    expect(task['sample-sync_comment_id']).toBeUndefined();
    expect(task['sample-sync_tags']).toBeUndefined();
  });

  it('skips tasks already migrated (ext.sample-sync exists)', () => {
    const { api, collected } = extPluginApi();
    register(api);

    const task = extPluginTask({
      ext: { 'sample-sync': { id: 'existing-id', short_id: 'E1' } },
    }) as any;
    // Even if old field exists, migration should skip because ext.sample-sync is set
    task['sample-sync_id'] = 'old-id';

    const migrated = collected.migrations[0]([task]);
    // ext.sample-sync should remain unchanged
    expect(migrated[0].ext?.['sample-sync']).toEqual({ id: 'existing-id', short_id: 'E1' });
  });

  it('handles tasks without sample-sync_id (no-op)', () => {
    const { api, collected } = extPluginApi();
    register(api);

    const task = createMockTask({ source: 'local' });
    const migrated = collected.migrations[0]([task]);
    expect(migrated[0].ext).toBeUndefined();
  });

  it('migration is idempotent', () => {
    const { api, collected } = extPluginApi();
    register(api);

    const task = extPluginTask() as any;
    task['sample-sync_id'] = 'EXT-100';
    task['sample-sync_short_id'] = 'S100';

    const first = collected.migrations[0]([task]);
    const second = collected.migrations[0](first);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});
