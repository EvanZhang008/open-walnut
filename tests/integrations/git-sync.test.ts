import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

// Mock constants to redirect to temp directory
vi.mock('../../src/constants.js', () => createMockConstants());

import {
  isGitAvailable,
  getSyncStatus,
  initSync,
  sync,
  setRemote,
  ensureRepo,
  ensureCriticalIgnores,
  ensureMachineLocalUntracked,
  credentialGuardArgs,
  credentialGuardArgsAsync,
  clearStaleLock,
  resetRefsLockSweepForTest,
  isLockContention,
  hardenGitConfigPerms,
  commitIfDirty,
  isSyncPaused,
  syncPauseReason,
  SYNC_PAUSE_MARKER,
} from '../../src/integrations/git-sync.js';
import { WALNUT_HOME } from '../../src/constants.js';
import { bus } from '../../src/core/event-bus.js';

let tmpDir: string;

async function withNoConfiguredGitIdentity(run: () => void | Promise<void>): Promise<void> {
  const globalConfig = path.join(tmpDir, 'empty-global-gitconfig');
  await fsp.writeFile(globalConfig, '', 'utf-8');
  const previousGlobal = process.env.GIT_CONFIG_GLOBAL;
  const previousNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';

  try {
    await run();
  } finally {
    if (previousGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previousGlobal;
    if (previousNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = previousNoSystem;
  }
}

beforeEach(async () => {
  tmpDir = WALNUT_HOME;
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true });
});

describe('isGitAvailable', () => {
  it('returns true when git is installed', () => {
    expect(isGitAvailable()).toBe(true);
  });
});

describe('getSyncStatus', () => {
  it('returns not initialized when no git repo', () => {
    const status = getSyncStatus();
    expect(status.initialized).toBe(false);
    expect(status.remoteConfigured).toBe(false);
    expect(status.lastSyncAt).toBeNull();
    expect(status.pendingChanges).toBe(0);
    expect(status.branch).toBe('main');
  });

  it('returns initialized after initSync', () => {
    initSync();
    const status = getSyncStatus();
    expect(status.initialized).toBe(true);
    expect(status.branch).toBe('main');
    expect(status.remoteConfigured).toBe(false);
  });
});

describe('initSync', () => {
  it('creates a git repo in WALNUT_HOME', () => {
    initSync();
    // Verify .git directory exists
    const result = execSync('git rev-parse --is-inside-work-tree', {
      cwd: tmpDir,
      encoding: 'utf-8',
      timeout: 30_000,
    }).trim();
    expect(result).toBe('true');
  });

  it('creates .gitignore', async () => {
    initSync();
    const gitignore = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    expect(gitignore).toContain('node_modules/');
    expect(gitignore).toContain('ms-todo-tokens.json');
  });

  it('creates initial commit', () => {
    initSync();
    const log = execSync('git log --oneline -1', {
      cwd: tmpDir,
      encoding: 'utf-8',
      timeout: 30_000,
    }).trim();
    expect(log).toContain('walnut init');
  });

  it('sets a repo-local fallback identity when no global identity exists', async () => {
    await withNoConfiguredGitIdentity(() => {
      initSync();
      expect(execSync('git config --local user.name', {
        cwd: tmpDir,
        encoding: 'utf-8',
      }).trim()).toBe('Open Walnut');
      expect(execSync('git config --local user.email', {
        cwd: tmpDir,
        encoding: 'utf-8',
      }).trim()).toBe('open-walnut@localhost');
    });
  });

  it('is idempotent - can be called twice', () => {
    initSync();
    initSync(); // Should not throw
    const status = getSyncStatus();
    expect(status.initialized).toBe(true);
  });
});

describe('sync', () => {
  it('commits pending changes', async () => {
    initSync();

    // Create a new file to trigger a commit
    await fsp.writeFile(path.join(tmpDir, 'test-file.txt'), 'test content');

    const result = await sync();
    // Should have committed the change (pushed=1 means commit was created)
    expect(result.pushed).toBe(1);
    expect(result.conflicts).toBe(0);
  });

  it('reports no changes when repo is clean', async () => {
    initSync();

    const result = await sync();
    // No new files, so no push
    expect(result.pushed).toBe(0);
    expect(result.pulled).toBe(0);
    expect(result.conflicts).toBe(0);
  });

  it('shows zero pending after sync', async () => {
    initSync();
    await fsp.writeFile(path.join(tmpDir, 'pending.txt'), 'data');

    await sync();

    const status = getSyncStatus();
    expect(status.pendingChanges).toBe(0);
  });
});

describe('operator pause marker (.git/walnut-sync-paused.json)', () => {
  const marker = () => path.join(tmpDir, '.git', SYNC_PAUSE_MARKER);

  it('holds every auto-commit and sync while the marker is in the future', async () => {
    initSync();
    await fsp.writeFile(marker(), JSON.stringify({ until: new Date(Date.now() + 60_000).toISOString(), reason: 'history rewrite' }));
    await fsp.writeFile(path.join(tmpDir, 'edit-during-pause.txt'), 'data');

    expect(syncPauseReason()).toBe('history rewrite');
    expect(isSyncPaused()).toBe(true);
    expect(await commitIfDirty()).toBe(false);
    expect(await sync()).toEqual({ pulled: 0, pushed: 0, conflicts: 0 });
    // The edit is still on disk and still uncommitted: nothing was lost, only deferred.
    expect(getSyncStatus().pendingChanges).toBe(1);
    expect(fs.existsSync(marker())).toBe(true);
  });

  it('ignores and removes an expired marker so backups resume on their own', async () => {
    initSync();
    await fsp.writeFile(marker(), JSON.stringify({ until: new Date(Date.now() - 1000).toISOString() }));
    await fsp.writeFile(path.join(tmpDir, 'after-expiry.txt'), 'data');

    expect(syncPauseReason()).toBeNull();
    expect(fs.existsSync(marker())).toBe(false);
    expect((await sync()).pushed).toBe(1);
  });

  it('treats a marker without a valid until as expired (a typo must not stop backups)', async () => {
    initSync();
    await fsp.writeFile(marker(), '{"reason":"forgot the expiry"}');
    expect(isSyncPaused()).toBe(false);
    expect(fs.existsSync(marker())).toBe(false);

    await fsp.writeFile(marker(), 'not json at all');
    expect(isSyncPaused()).toBe(false);
    expect(fs.existsSync(marker())).toBe(false);
  });
});

describe('auth.json is never synced (data-repo gitignore)', () => {
  it('fresh initSync excludes auth and private Plugin state', async () => {
    initSync();
    const gitignore = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    expect(gitignore.split('\n')).toEqual(expect.arrayContaining([
      'auth.json',
      'plugin-data/',
      'secrets/',
      '/vault/',
      '/router/',
    ]));
  });

  it('ensureCriticalIgnores appends auth.json to a pre-existing .gitignore (idempotent)', async () => {
    // Simulate an older installation whose .gitignore predates device auth.
    initSync();
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n*.log\n', 'utf-8');

    ensureCriticalIgnores();
    const once = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    expect(once.split('\n')).toContain('auth.json');

    ensureCriticalIgnores();
    const twice = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    expect(twice).toBe(once); // no duplicate append
  });

  it('keeps quiet.json (machine-local quiet-mode holds) out of sync, fresh and pre-existing', async () => {
    initSync();
    const fresh = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    expect(fresh.split('\n')).toContain('quiet.json');

    // An install whose .gitignore predates quiet mode gains the line on repair.
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n', 'utf-8');
    ensureCriticalIgnores();
    const repaired = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    expect(repaired.split('\n')).toContain('quiet.json');
  });

  it('keeps the self-move switch out of sync, fresh and pre-existing: a clone must not carry an older word', async () => {
    initSync();
    expect((await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).split('\n')).toContain('/self-move');
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n', 'utf-8');
    ensureCriticalIgnores();
    expect((await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).split('\n')).toContain('/self-move');
  });

  it('ensureRepo self-heals an existing repo missing the auth.json ignore', async () => {
    initSync();
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n', 'utf-8');

    const result = await ensureRepo();
    expect(result.available).toBe(true);
    const gitignore = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    expect(gitignore.split('\n')).toContain('auth.json');
  });

  it('ensureRepo repairs a missing Git identity in an existing repo', async () => {
    await withNoConfiguredGitIdentity(async () => {
      execSync('git init -q', { cwd: tmpDir });
      execSync('git checkout -q -B main', { cwd: tmpDir });

      expect(await ensureRepo()).toEqual({ available: true });
      expect(execSync('git config --local user.name', {
        cwd: tmpDir,
        encoding: 'utf-8',
      }).trim()).toBe('Open Walnut');
      expect(execSync('git config --local user.email', {
        cwd: tmpDir,
        encoding: 'utf-8',
      }).trim()).toBe('open-walnut@localhost');
    });
  });

  it('ensureCriticalIgnores also protects config.yaml (machine-local settings)', async () => {
    initSync();
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n', 'utf-8');

    ensureCriticalIgnores();
    const gitignore = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    expect(gitignore.split('\n')).toContain('config.yaml');
  });

  it('keeps routing approvals, ledgers and frozen content local without dropping similarly named notes', async () => {
    initSync();
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n');
    const privatePath = path.join(tmpDir, 'router', 'handoffs', 'fixture.json');
    const notePath = path.join(tmpDir, 'notes', 'router', 'idea.md');
    await fsp.mkdir(path.dirname(privatePath), { recursive: true });
    await fsp.mkdir(path.dirname(notePath), { recursive: true });
    await fsp.writeFile(privatePath, '{"body":"neutral fixture"}\n');
    await fsp.writeFile(notePath, 'Router design note\n');
    execSync('git add -f router/handoffs/fixture.json notes/router/idea.md && git commit -q -m "legacy routing fixture"', { cwd: tmpDir });
    ensureCriticalIgnores();
    expect(ensureMachineLocalUntracked()).toContain('router/handoffs/fixture.json');
    const tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked).not.toContain('router/handoffs/fixture.json');
    expect(tracked).toContain('notes/router/idea.md');
    await expect(fsp.readFile(privatePath, 'utf-8')).resolves.toContain('neutral fixture');
    expect(execSync('git check-ignore router/handoffs/another.json', { cwd: tmpDir, encoding: 'utf-8' }).trim()).toBe('router/handoffs/another.json');
  });

  it('keeps the asks kept across a restart (kept-asks/) out of sync, fresh and on an older install that committed one', async () => {
    initSync();
    expect((await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).split('\n')).toContain('/kept-asks/');
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n');
    const kept = path.join(tmpDir, 'kept-asks', 'browser-pending-fills.json');
    const note = path.join(tmpDir, 'notes', 'kept-asks', 'idea.md');
    await fsp.mkdir(path.dirname(kept), { recursive: true });
    await fsp.mkdir(path.dirname(note), { recursive: true });
    await fsp.writeFile(kept, '{"version":1,"entries":[]}\n');
    await fsp.writeFile(note, 'A note about kept asks\n');
    execSync('git add -f kept-asks/browser-pending-fills.json notes/kept-asks/idea.md && git commit -q -m "older build"', { cwd: tmpDir });
    ensureCriticalIgnores();
    expect(ensureMachineLocalUntracked()).toContain('kept-asks/browser-pending-fills.json');
    const tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked).not.toContain('kept-asks/browser-pending-fills.json');
    expect(tracked).toContain('notes/kept-asks/idea.md');
    expect(fs.existsSync(kept)).toBe(true);
    expect(execSync('git check-ignore kept-asks/vault-agent-asks.json', { cwd: tmpDir, encoding: 'utf-8' }).trim()).toBe('kept-asks/vault-agent-asks.json');
  });

  it('keeps Voice Accuracy\'s compared takes (stt-compare/) out of sync, fresh and on an older install that committed one', async () => {
    initSync();
    expect((await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).split('\n')).toContain('/stt-compare/');
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n');
    const take = path.join(tmpDir, 'stt-compare', 'takes', 'rec-2026-11-21T10-00-00-000Z.json');
    const note = path.join(tmpDir, 'notes', 'stt-compare', 'idea.md');
    await fsp.mkdir(path.dirname(take), { recursive: true });
    await fsp.mkdir(path.dirname(note), { recursive: true });
    await fsp.writeFile(take, '{"id":"rec-2026-11-21T10-00-00-000Z"}\n');
    await fsp.writeFile(note, 'A note about voice accuracy\n');
    execSync('git add -f stt-compare/takes/rec-2026-11-21T10-00-00-000Z.json notes/stt-compare/idea.md && git commit -q -m "older build"', { cwd: tmpDir });
    ensureCriticalIgnores();
    expect(ensureMachineLocalUntracked()).toContain('stt-compare/takes/rec-2026-11-21T10-00-00-000Z.json');
    const tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked).not.toContain('stt-compare/takes/rec-2026-11-21T10-00-00-000Z.json');
    expect(tracked).toContain('notes/stt-compare/idea.md');
    expect(fs.existsSync(take)).toBe(true);
  });

  it('repairs and untracks private Plugin paths on an older install', async () => {
    initSync();
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n', 'utf-8');
    const statePath = path.join(tmpDir, 'plugin-data', 'sample', 'state.json');
    const secretPath = path.join(tmpDir, 'secrets', 'plugins', 'sample.json');
    await fsp.mkdir(path.dirname(statePath), { recursive: true });
    await fsp.mkdir(path.dirname(secretPath), { recursive: true });
    await fsp.writeFile(statePath, '{"value":1}\n');
    await fsp.writeFile(secretPath, '{"fixture":"first"}\n');
    execSync('git add -f plugin-data/sample/state.json secrets/plugins/sample.json && git commit -q -m "legacy plugin state"', { cwd: tmpDir });
    await fsp.writeFile(secretPath, '{"fixture":"updated"}\n');

    ensureCriticalIgnores();
    const gitignore = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    expect(gitignore.split('\n')).toEqual(expect.arrayContaining(['plugin-data/', 'secrets/']));

    const untracked = ensureMachineLocalUntracked();
    expect(untracked).toEqual(expect.arrayContaining([
      'plugin-data/sample/state.json',
      'secrets/plugins/sample.json',
    ]));
    const tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked).not.toContain('plugin-data/sample/state.json');
    expect(tracked).not.toContain('secrets/plugins/sample.json');
    await expect(fsp.readFile(statePath, 'utf-8')).resolves.toContain('"value"');
    await expect(fsp.readFile(secretPath, 'utf-8')).resolves.toContain('"fixture"');
  });

  // 2026-09-10: the hybrid-search model cache (613MB ONNX) had been auto-saved
  // into the data repo since 08-26 and was the largest thing in a 3.4GB .git.
  it('ignores and untracks the root models/ cache but leaves a notes/**/models folder alone', async () => {
    initSync();
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n', 'utf-8');
    const cachePath = path.join(tmpDir, 'models', 'vendor', 'embed', 'model_quantized.onnx');
    const notePath = path.join(tmpDir, 'notes', 'ml', 'models', 'tradeoffs.md');
    await fsp.mkdir(path.dirname(cachePath), { recursive: true });
    await fsp.mkdir(path.dirname(notePath), { recursive: true });
    await fsp.writeFile(cachePath, 'onnx-bytes');
    await fsp.writeFile(notePath, '# models I compared\n');
    execSync('git add -A && git commit -q -m "legacy: model cache tracked"', { cwd: tmpDir });

    ensureCriticalIgnores();
    const lines = (await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).split('\n');
    expect(lines).toContain('/models/');
    expect(lines).not.toContain('models/');

    const untracked = ensureMachineLocalUntracked();
    expect(untracked).toEqual(['models/vendor/embed/model_quantized.onnx']);
    const tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked).not.toContain('models/vendor/embed/model_quantized.onnx');
    expect(tracked).toContain('notes/ml/models/tradeoffs.md');
    // The cache stays on disk (it is a download, but re-downloading 600MB is not free).
    await expect(fsp.readFile(cachePath, 'utf-8')).resolves.toBe('onnx-bytes');
    // A NEW note in that folder is still picked up by the auto-save's add -A.
    await fsp.writeFile(path.join(tmpDir, 'notes', 'ml', 'models', 'new.md'), 'new\n');
    execSync('git add -A', { cwd: tmpDir });
    expect(execSync('git diff --cached --name-only', { cwd: tmpDir, encoding: 'utf-8' }))
      .toContain('notes/ml/models/new.md');
  });

  // 2026-10-21 (stage 4d of the companion plan): three runtime stores were ignored
  // but still tracked from an older install, so every change of them was a commit
  // the companion pulled over its own copy.
  it('untracks a tracked triage-state.json, session-requests.json and root local/, keeping them on disk', async () => {
    initSync();
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n', 'utf-8');
    const files = {
      triage: path.join(tmpDir, 'triage-state.json'),
      requests: path.join(tmpDir, 'session-requests.json'),
      journal: path.join(tmpDir, 'local', 'spawn-journal.jsonl'),
      note: path.join(tmpDir, 'notes', 'local', 'seeds.md'),
    };
    for (const f of Object.values(files)) await fsp.mkdir(path.dirname(f), { recursive: true });
    await fsp.writeFile(files.triage, '{"pending":[]}\n');
    await fsp.writeFile(files.requests, '{"requests":[]}\n');
    await fsp.writeFile(files.journal, '{"sid":"s1"}\n');
    await fsp.writeFile(files.note, '# Garden seed list\n');
    execSync('git add -A && git commit -q -m "legacy: runtime stores tracked"', { cwd: tmpDir });

    ensureCriticalIgnores();
    const lines = (await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).split('\n');
    expect(lines).toEqual(expect.arrayContaining(['triage-state.json', 'session-requests.json', '/local/']));
    expect(lines.filter((l) => l === '/local/')).toHaveLength(1);
    expect(lines).not.toContain('local/');

    expect(ensureMachineLocalUntracked().sort()).toEqual(['local/spawn-journal.jsonl', 'session-requests.json', 'triage-state.json']);
    const tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked).not.toContain('triage-state.json');
    expect(tracked).not.toContain('session-requests.json');
    expect(tracked).not.toContain('local/spawn-journal.jsonl');
    // A notes folder named local is the user's own notes.
    expect(tracked).toContain('notes/local/seeds.md');
    await expect(fsp.readFile(files.journal, 'utf-8')).resolves.toBe('{"sid":"s1"}\n');
    await expect(fsp.readFile(files.requests, 'utf-8')).resolves.toBe('{"requests":[]}\n');
    await expect(fsp.readFile(files.triage, 'utf-8')).resolves.toBe('{"pending":[]}\n');
  });

  // ── 2026-07-25 incident: a remote deletion of a TRACKED-but-ignored
  // config.yaml wiped the local file, taking the `stt:` section with it —
  // voice input went grey with "No STT engine configured".
  // .gitignore alone does NOT protect an already-tracked path.
  it('ensureMachineLocalUntracked drops a tracked config.yaml from the index but keeps it on disk', async () => {
    initSync();
    const configPath = path.join(tmpDir, 'config.yaml');
    await fsp.writeFile(configPath, 'stt:\n  engine: whisper-server\n', 'utf-8');
    // Tracked BEFORE the ignore rule existed — the dangerous legacy state.
    execSync('git add -f config.yaml && git commit -q -m "legacy: config tracked"', { cwd: tmpDir });
    ensureCriticalIgnores();

    const untracked = ensureMachineLocalUntracked();

    expect(untracked).toContain('config.yaml');
    expect(execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n'))
      .not.toContain('config.yaml');
    // The user's live settings must survive untouched.
    expect(await fsp.readFile(configPath, 'utf-8')).toContain('engine: whisper-server');
  });

  it('ensureMachineLocalUntracked is a no-op when nothing ignored is tracked', () => {
    initSync();
    ensureCriticalIgnores();
    expect(ensureMachineLocalUntracked()).toEqual([]);
  });

  it('a pulled deletion of config.yaml cannot wipe the local file once untracked', async () => {
    // Reproduces the incident end to end: remote deletes config.yaml, we merge.
    const remoteDir = path.join(path.dirname(tmpDir), `remote-${path.basename(tmpDir)}`);
    await fsp.rm(remoteDir, { recursive: true, force: true });
    await fsp.mkdir(remoteDir, { recursive: true });
    execSync('git init -q -b main && git config user.email t@t && git config user.name t', { cwd: remoteDir });
    await fsp.writeFile(path.join(remoteDir, 'config.yaml'), 'stt:\n  engine: whisper-server\n', 'utf-8');
    await fsp.writeFile(path.join(remoteDir, 'notes.md'), 'shared\n', 'utf-8');
    execSync('git add -A && git commit -q -m init', { cwd: remoteDir });

    execSync(`git clone -q "${remoteDir}" "${tmpDir}-clone"`, { cwd: path.dirname(tmpDir) });
    await fsp.rm(tmpDir, { recursive: true, force: true });
    await fsp.rename(`${tmpDir}-clone`, tmpDir);
    execSync('git config user.email t@t && git config user.name t', { cwd: tmpDir });

    // Protect the machine-local file the way ensureRepo() now does on boot.
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'config.yaml\n', 'utf-8');
    ensureMachineLocalUntracked();
    execSync('git add -A && git commit -q -m "untrack machine-local config"', { cwd: tmpDir });

    // Remote (another box) deletes it and we pull that deletion.
    execSync('git rm -q --cached config.yaml && git commit -q -m "untrack on remote"', { cwd: remoteDir });
    execSync('git pull -q --no-rebase --no-edit origin main', { cwd: tmpDir });

    // The live settings must still be there.
    const onDisk = await fsp.readFile(path.join(tmpDir, 'config.yaml'), 'utf-8');
    expect(onDisk).toContain('engine: whisper-server');

    await fsp.rm(remoteDir, { recursive: true, force: true });
  });

  // ── 2026-07-26 recurrence: the boot-time guard (ensureRepo) is not enough.
  // A merge runs every 30s, so a critical file that re-enters the index at
  // RUNTIME — e.g. tracked by `add -A` before .gitignore covered it — is
  // exposed until the next restart. sync() must re-check before every pull.
  it('sync() untracks a machine-local file that re-entered the index at runtime, before pulling', async () => {
    initSync();
    const configPath = path.join(tmpDir, 'config.yaml');
    await fsp.writeFile(configPath, 'hosts:\n  marina:\n    hostname: box\n', 'utf-8');
    // The runtime-exposure state: tracked despite being ignored. `-f` mimics an
    // `add -A` that ran while the ignore rule was still missing.
    execSync('git add -f config.yaml && git commit -q -m "runtime: config re-tracked"', { cwd: tmpDir });
    expect(execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' })).toContain('config.yaml');

    await sync();

    expect(execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n'))
      .not.toContain('config.yaml');
    // The user's live settings must never be touched — index only.
    expect(await fsp.readFile(configPath, 'utf-8')).toContain('marina');
  });

  it('sync never commits a secret file\'s crash-orphaned write temp, fresh or pre-existing', async () => {
    // Each writer below writes a temp beside its target and renames it; a crash in
    // between orphans the temp with the secret inside. Names copied from the writers.
    const SECRET = '0123456789abcdef0123456789abcdef';
    const orphans = (n: string) => [
      `cloud-setup-job.json.tmp-4242-0a1b2c${n}`, // cloud-setup/job.ts persist(): pairing code
      `auth.json.tmp-4242${n}`, // device-store.ts saveAuth(): device token hashes
      `auth.json.bak.tmp-4242${n}`,
      `auth.json.unreadable-2026-10-25T00-00-00-000Z${n}`, // set aside by setAsideUnreadable()
      `config.yaml.tmp-4242-mh3k2${n}`, // config-manager.ts writeFileAtomic(): provider keys
      `config.yaml.bak.tmp-4242-mh3k2${n}`,
      `sync/.open-walnut-0a1b2c3d4e5f6a7${n}.tmp`, // writeJsonFile(): sync/ms-todo-tokens.json
      `cache/revoke-queue/op-${n}.json`, // devices/revoke-queue.ts: token hashes
    ];
    const writeAll = async (n: string) => {
      for (const rel of orphans(n)) {
        await fsp.mkdir(path.dirname(path.join(tmpDir, rel)), { recursive: true });
        await fsp.writeFile(path.join(tmpDir, rel), `{"secret":"${SECRET}"}`, 'utf-8');
      }
      await fsp.writeFile(path.join(tmpDir, 'normal.txt'), `data ${n}`, 'utf-8');
    };
    initSync();
    await writeAll('1');
    await sync();
    let tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked).toContain('normal.txt');
    expect(tracked.filter((f) => orphans('1').includes(f))).toEqual([]);

    // An install whose .gitignore predates these rules: the sync tick's repair adds them.
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n', 'utf-8');
    execSync('git commit -qam "older gitignore"', { cwd: tmpDir });
    await writeAll('2');
    await sync();
    tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked.filter((f) => orphans('1').includes(f) || orphans('2').includes(f))).toEqual([]);
    const repaired = (await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).split('\n');
    expect(repaired).toEqual(expect.arrayContaining([
      '/cloud-setup-job.json.*', '/auth.json.*', '/config.yaml.*', '.open-walnut-*.tmp', '/cache/',
    ]));
    expect(execSync('git log --all -p', { cwd: tmpDir, encoding: 'utf-8' })).not.toContain(SECRET);
  });

  // core/config-history.ts keeps dated copies of config.yaml (provider keys and
  // all) in config.yaml.history/. It needs no new rule: the root-anchored
  // `/config.yaml.*` that older installs already have (or get from the sync
  // tick's repair) covers the folder, while a note folder of that name still syncs.
  it('the dated copies of config.yaml never sync, under the template, an older .gitignore, or one the tick repairs', async () => {
    const SECRET = ['invented', 'marker', 'for', 'this', 'test'].join('-');
    const copy = (n: string) => `config.yaml.history/config-20261114T10111${n}.123Z-0123456789ab.yaml`;
    const note = 'notes/config.yaml.history/what-i-changed.md';
    const writeAll = async (n: string) => {
      for (const [rel, text] of [[copy(n), `private_note: ${SECRET}\n`], [note, `note ${n}\n`]] as const) {
        await fsp.mkdir(path.dirname(path.join(tmpDir, rel)), { recursive: true });
        await fsp.writeFile(path.join(tmpDir, rel), text, 'utf-8');
      }
    };
    const checkIgnored = (rel: string): boolean => {
      try { execSync(`git check-ignore -q ${rel}`, { cwd: tmpDir }); return true; } catch { return false; }
    };
    initSync();
    await writeAll('1');
    expect(checkIgnored(copy('1'))).toBe(true);
    expect(checkIgnored(note)).toBe(false);
    await sync();
    let tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked).toContain(note);
    expect(tracked.filter((f) => f.startsWith('config.yaml.history/'))).toEqual([]);

    // The config lines exactly as an older Walnut wrote them.
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'config.yaml\nconfig.yaml.bak\n/config.yaml.*\n', 'utf-8');
    expect(checkIgnored(copy('2'))).toBe(true);
    // An install older than `/config.yaml.*`: the sync tick adds it before it commits.
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\nconfig.yaml\nconfig.yaml.bak\n', 'utf-8');
    execSync('git commit -qam "older gitignore"', { cwd: tmpDir });
    await writeAll('3');
    await sync();
    tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked.filter((f) => f.startsWith('config.yaml.history/'))).toEqual([]);
    expect(execSync('git log --all -p', { cwd: tmpDir, encoding: 'utf-8' })).not.toContain(SECRET);
  });

  // Walnut's caches all live at <home>/cache/; a folder the user named cache
  // inside notes/ or memory/ is their content and must keep syncing.
  const userCacheNotes = ['notes/dev/cache/eviction-design.md', 'memory/projects/cache/notes.md'];
  const writeCacheFiles = async (tag: string) => {
    for (const rel of [...userCacheNotes, `cache/revoke-queue/op-${tag}.json`]) {
      await fsp.mkdir(path.dirname(path.join(tmpDir, rel)), { recursive: true });
      await fsp.writeFile(path.join(tmpDir, rel), `content ${tag}`, 'utf-8');
    }
  };
  const expectOnlyUserCacheTracked = (tag: string) => {
    const tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n');
    expect(tracked).toEqual(expect.arrayContaining(userCacheNotes));
    expect(tracked).not.toContain(`cache/revoke-queue/op-${tag}.json`);
  };

  it('a fresh install ignores the root cache/ but syncs a notes or memory folder named cache', async () => {
    initSync();
    const lines = (await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).split('\n');
    expect(lines).toContain('/cache/');
    expect(lines).not.toContain('cache/');
    await writeCacheFiles('fresh');
    await sync();
    expectOnlyUserCacheTracked('fresh');
  });

  it('an install with the old unanchored cache/ line gets it re-anchored, and nothing else it wrote changes', async () => {
    initSync();
    // The old template's unanchored `cache/` line, surrounded by custom lines that must stay unchanged.
    const before = 'images/\n# mine\nmy-cache/\ncache/\nbuild/cache/\n';
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), before, 'utf-8');
    execSync('git commit -qam "template-era gitignore"', { cwd: tmpDir });
    await writeCacheFiles('old');
    await sync();
    const after = await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8');
    const lines = after.split('\n');
    expect(lines).not.toContain('cache/');
    expect(lines).toContain('/cache/');
    // Only the exact old line moved; the user's own lines are as they were.
    expect(after.startsWith('images/\n# mine\nmy-cache/\n/cache/\nbuild/cache/\n')).toBe(true);
    expectOnlyUserCacheTracked('old');
    ensureCriticalIgnores();
    expect(await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).toBe(after);
  });

  it('an install older than the cache/ rule gains the anchored one and still syncs a notes folder named cache', async () => {
    initSync();
    await fsp.writeFile(path.join(tmpDir, '.gitignore'), 'images/\n', 'utf-8');
    execSync('git commit -qam "pre-cache gitignore"', { cwd: tmpDir });
    await writeCacheFiles('older');
    await sync();
    const lines = (await fsp.readFile(path.join(tmpDir, '.gitignore'), 'utf-8')).split('\n');
    expect(lines).toContain('/cache/');
    expect(lines).not.toContain('cache/');
    expectOnlyUserCacheTracked('older');
  });

  it('the root-only temp rules leave a same-named note elsewhere alone', async () => {
    initSync();
    await fsp.mkdir(path.join(tmpDir, 'notes'), { recursive: true });
    await fsp.writeFile(path.join(tmpDir, 'notes', 'config.yaml.example'), 'a: 1', 'utf-8');
    await sync();
    expect(execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' }).split('\n'))
      .toContain('notes/config.yaml.example');
  });

  it('sync never commits auth.json', async () => {
    initSync();
    await fsp.writeFile(path.join(tmpDir, 'auth.json'), '{"devices":[]}', 'utf-8');
    await fsp.writeFile(path.join(tmpDir, 'normal.txt'), 'data', 'utf-8');

    await sync();

    const tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' });
    expect(tracked).toContain('normal.txt');
    expect(tracked.split('\n')).not.toContain('auth.json');
  });
});

// ── Credential-helper guard (token-in-URL remotes must not touch helpers) ──

describe('credentialGuardArgs', () => {
  it('returns the helper-neutralizing flag when the remote URL embeds credentials', () => {
    initSync();
    setRemote('https://walnut:deadbeef00112233@cloud.example.com/git/data');
    expect(credentialGuardArgs(tmpDir)).toEqual(['-c', 'credential.helper=']);
  });

  it('returns nothing when the remote URL has no credentials (helper may be the only auth source)', () => {
    initSync();
    setRemote('https://cloud.example.com/git/data');
    expect(credentialGuardArgs(tmpDir)).toEqual([]);
  });

  it('returns nothing when there is no remote at all', () => {
    initSync();
    expect(credentialGuardArgs(tmpDir)).toEqual([]);
  });

  it('returns nothing outside a git repo', () => {
    expect(credentialGuardArgs(tmpDir)).toEqual([]);
  });

  // The async tick path called the execSync-based sync version on every network
  // op, blocking the event loop (all HTTP requests stalled) once per fetch/push.
  it('async variant agrees with the sync one on a credentialed remote', async () => {
    initSync();
    setRemote('https://walnut:deadbeef00112233@cloud.example.com/git/data');
    await expect(credentialGuardArgsAsync(tmpDir)).resolves.toEqual(['-c', 'credential.helper=']);
  });

  it('async variant returns nothing when the remote has no credentials', async () => {
    initSync();
    setRemote('https://cloud.example.com/git/data');
    await expect(credentialGuardArgsAsync(tmpDir)).resolves.toEqual([]);
  });
});

// Regression: a stale refs/remotes/origin/main.lock (crashed git, no owning
// process) sat for 2.5 days and failed all 246 sync ticks. Only index.lock was
// ever cleaned, and isLockContention() only matched index.lock — so the
// self-heal retry never fired and the UI stalled on every retry.
describe('stale git lock recovery', () => {
  const REF_LOCK = ['refs', 'remotes', 'origin', 'main.lock'];
  // Each case starts with the refs walk due (the routine sweep throttles it).
  beforeEach(() => resetRefsLockSweepForTest());

  const writeLock = async (parts: string[], ageMs: number): Promise<string> => {
    const full = path.join(tmpDir, '.git', ...parts);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, '');
    const when = new Date(Date.now() - ageMs);
    await fsp.utimes(full, when, when);
    return full;
  };

  it('clears a stale REF lock, not just index.lock', async () => {
    initSync();
    const refLock = await writeLock(REF_LOCK, 10 * 60_000);

    expect(await clearStaleLock()).toBe(true);
    await expect(fsp.stat(refLock)).rejects.toThrow();
  });

  it('clears a stale index.lock (existing behavior preserved)', async () => {
    initSync();
    const indexLock = await writeLock(['index.lock'], 10 * 60_000);

    expect(await clearStaleLock()).toBe(true);
    await expect(fsp.stat(indexLock)).rejects.toThrow();
  });

  it('leaves a FRESH lock alone — a live git op must not be sabotaged', async () => {
    initSync();
    const refLock = await writeLock(REF_LOCK, 2_000);
    const indexLock = await writeLock(['index.lock'], 2_000);

    expect(await clearStaleLock()).toBe(false);
    await expect(fsp.stat(refLock)).resolves.toBeDefined();
    await expect(fsp.stat(indexLock)).resolves.toBeDefined();
  });

  it('clears nested ref locks (tags, multi-segment branch names)', async () => {
    initSync();
    const nested = await writeLock(['refs', 'remotes', 'origin', 'feature', 'a', 'b.lock'], 10 * 60_000);

    expect(await clearStaleLock()).toBe(true);
    await expect(fsp.stat(nested)).rejects.toThrow();
  });

  it('clears stale top-level pseudo-ref locks (AUTO_MERGE.lock etc.)', async () => {
    // A merge killed mid-run (execGitGroup timeout) leaves AUTO_MERGE.lock;
    // every later merge then fails "cannot lock ref" — observed 2026-08 as a
    // two-day `pull -X theirs` fallback loop on every 30s tick.
    initSync();
    const autoMerge = await writeLock(['AUTO_MERGE.lock'], 10 * 60_000);
    const mergeHead = await writeLock(['MERGE_HEAD.lock'], 10 * 60_000);

    expect(await clearStaleLock()).toBe(true);
    await expect(fsp.stat(autoMerge)).rejects.toThrow();
    await expect(fsp.stat(mergeHead)).rejects.toThrow();
  });

  it('leaves a fresh AUTO_MERGE.lock alone (live merge in progress)', async () => {
    initSync();
    const autoMerge = await writeLock(['AUTO_MERGE.lock'], 2_000);

    expect(await clearStaleLock()).toBe(false);
    await expect(fsp.stat(autoMerge)).resolves.toBeDefined();
  });

  it('is a no-op when there are no locks', async () => {
    initSync();
    expect(await clearStaleLock()).toBe(false);
  });

  it('the routine sweep walks .git/refs at most every 10 minutes; a contention clear always walks', async () => {
    // The refs walk is one readdir per directory (one per turn ref on a real
    // repo), so the 30s tick does it rarely; index.lock is checked every time.
    initSync();
    expect(await clearStaleLock()).toBe(false); // this walk arms the throttle
    const deepLock = await writeLock(['refs', 'remotes', 'origin', 'feature', 'a.lock'], 10 * 60_000);
    const branchLock = await writeLock(REF_LOCK, 10 * 60_000);
    const indexLock = await writeLock(['index.lock'], 10 * 60_000);
    expect(await clearStaleLock()).toBe(true);
    // index.lock and the branch ref directories are checked on every tick...
    await expect(fsp.stat(indexLock)).rejects.toThrow();
    await expect(fsp.stat(branchLock)).rejects.toThrow();
    // ...the deeper walk waits for its interval, unless the caller hit contention.
    await expect(fsp.stat(deepLock)).resolves.toBeDefined();
    expect(await clearStaleLock(0)).toBe(true);
    await expect(fsp.stat(deepLock)).rejects.toThrow();
  });

  it('isLockContention matches ref-lock errors, not just index.lock', () => {
    const refErr = new Error(
      "error: cannot lock ref 'refs/remotes/origin/main': Unable to create " +
        "'/home/u/.open-walnut/.git/refs/remotes/origin/main.lock': File exists.",
    );
    const indexErr = new Error(
      "fatal: Unable to create '/home/u/.open-walnut/.git/index.lock': File exists.",
    );

    expect(isLockContention(refErr)).toBe(true);
    expect(isLockContention(indexErr)).toBe(true);
  });

  it('isLockContention does NOT match real network failures', () => {
    expect(isLockContention(new Error('fatal: unable to access ... Could not resolve host'))).toBe(false);
    expect(isLockContention(new Error('fatal: Authentication failed'))).toBe(false);
    expect(isLockContention(new Error('Command failed: git fetch origin main'))).toBe(false);
  });
});

describe('hardenGitConfigPerms', () => {
  it('setRemote with a credentialed URL tightens .git/config to 0600', async () => {
    initSync();
    setRemote('https://walnut:deadbeef00112233@cloud.example.com/git/data');
    const stat = await fsp.stat(path.join(tmpDir, '.git', 'config'));
    expect(stat.mode & 0o777).toBe(0o600);
  });

  it('setRemote with a plain URL leaves permissions alone', async () => {
    initSync();
    const before = (await fsp.stat(path.join(tmpDir, '.git', 'config'))).mode & 0o777;
    setRemote('https://cloud.example.com/git/data');
    const after = (await fsp.stat(path.join(tmpDir, '.git', 'config'))).mode & 0o777;
    expect(after).toBe(before);
  });

  it('never throws when .git/config is missing', () => {
    expect(() => hardenGitConfigPerms('https://u:t@h/x', tmpDir)).not.toThrow();
  });
});

// ── LWW conflict policy (two real clones of a shared bare origin) ──

describe('sync conflict policy (LWW with history)', () => {
  let bareDir: string;
  let cloneDir: string;
  let conflictEvents: Array<{ files: string[]; winner: 'local' | 'remote'; losingCommit: string }>;

  function run(cmd: string, cwd: string, env?: Record<string, string>): string {
    return execSync(cmd, {
      cwd,
      encoding: 'utf-8',
      timeout: 30_000,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: env ? { ...process.env, ...env } : undefined,
    }).trim();
  }

  /** Commit everything in `cwd`; optional ISO date controls the committer time (LWW input). */
  function commitAll(cwd: string, message: string, dateIso?: string): void {
    run('git add -A', cwd);
    const env = dateIso ? { GIT_COMMITTER_DATE: dateIso, GIT_AUTHOR_DATE: dateIso } : undefined;
    run(`git commit -m "${message}"`, cwd, env);
  }

  beforeEach(async () => {
    bareDir = `${tmpDir}-origin.git`;
    cloneDir = `${tmpDir}-clone`;
    await fsp.rm(bareDir, { recursive: true, force: true });
    await fsp.rm(cloneDir, { recursive: true, force: true });
    await fsp.mkdir(bareDir, { recursive: true });

    // Shared origin + local repo (WALNUT_HOME) + a second "cloud box" clone.
    run('git init --bare -b main', bareDir);
    initSync();
    run('git config user.email local@test.local', tmpDir);
    run('git config user.name local-box', tmpDir);
    setRemote(bareDir);
    await fsp.writeFile(
      path.join(tmpDir, 'data.txt'),
      'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n',
      'utf-8',
    );
    commitAll(tmpDir, 'base');
    run('git push origin main', tmpDir);
    run(`git clone "${bareDir}" "${cloneDir}"`, tmpDir);
    run('git config user.email cloud@test.local', cloneDir);
    run('git config user.name cloud-box', cloneDir);

    conflictEvents = [];
    bus.subscribe('web-ui', (event) => {
      if (event.name === 'sync:conflict-resolved') {
        conflictEvents.push(event.data as (typeof conflictEvents)[number]);
      }
    });
  });

  afterEach(async () => {
    bus.unsubscribe('web-ui');
    await fsp.rm(bareDir, { recursive: true, force: true });
    await fsp.rm(cloneDir, { recursive: true, force: true });
  });

  it('different lines of the same file merge silently — both changes kept, no conflict event', async () => {
    // Remote box edits line 1; local edits line 10 — non-overlapping hunks.
    const remoteContent = 'REMOTE-EDIT\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n';
    await fsp.writeFile(path.join(cloneDir, 'data.txt'), remoteContent, 'utf-8');
    commitAll(cloneDir, 'remote edit line 1');
    run('git push origin main', cloneDir);

    await fsp.writeFile(
      path.join(tmpDir, 'data.txt'),
      'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nLOCAL-EDIT\n',
      'utf-8',
    );

    const result = await sync();

    expect(result.conflicts).toBe(0);
    const merged = await fsp.readFile(path.join(tmpDir, 'data.txt'), 'utf-8');
    expect(merged).toContain('REMOTE-EDIT');
    expect(merged).toContain('LOCAL-EDIT');
    expect(conflictEvents).toHaveLength(0);
  });

  it('same-line conflict, REMOTE newer → remote wins; merge commit keeps losing version recoverable; event emitted', async () => {
    const past = new Date(Date.now() - 120_000).toISOString();

    // Local edit committed 2 min ago (pre-committed so sync() won't re-stamp it).
    await fsp.writeFile(path.join(tmpDir, 'data.txt'), 'LOCAL-VERSION\n', 'utf-8');
    commitAll(tmpDir, 'local edit', past);
    const localHeadBefore = run('git rev-parse HEAD', tmpDir);

    // Remote edit committed NOW (newer) on the same line.
    await fsp.writeFile(path.join(cloneDir, 'data.txt'), 'REMOTE-VERSION\n', 'utf-8');
    commitAll(cloneDir, 'remote edit');
    run('git push origin main', cloneDir);

    const result = await sync();

    // Newer side (remote) won the working tree.
    expect(result.conflicts).toBeGreaterThan(0);
    const content = await fsp.readFile(path.join(tmpDir, 'data.txt'), 'utf-8');
    expect(content).toBe('REMOTE-VERSION\n');

    // True merge commit: two parents, LWW message.
    const parents = run('git rev-list --parents -1 HEAD', tmpDir).split(/\s+/);
    expect(parents).toHaveLength(3); // self + 2 parents
    expect(run('git log -1 --format=%s', tmpDir)).toContain('LWW conflict resolution');

    // Losing version is recoverable from history via the losing commit.
    expect(conflictEvents).toHaveLength(1);
    expect(conflictEvents[0].winner).toBe('remote');
    expect(conflictEvents[0].files).toEqual(['data.txt']);
    expect(conflictEvents[0].losingCommit).toBe(localHeadBefore);
    const losing = run(`git show ${conflictEvents[0].losingCommit}:data.txt`, tmpDir);
    expect(losing).toBe('LOCAL-VERSION');
    // Documented recovery path reaches the losing commit (--full-history is
    // required: plain `git log -- <file>` simplifies away the losing parent).
    const history = run('git log --all --full-history --format=%H -- data.txt', tmpDir);
    expect(history).toContain(localHeadBefore);
  });

  it('same-line conflict, LOCAL newer → local wins (directional, not always-remote)', async () => {
    const past = new Date(Date.now() - 120_000).toISOString();

    // Remote edit committed 2 min ago.
    await fsp.writeFile(path.join(cloneDir, 'data.txt'), 'REMOTE-VERSION\n', 'utf-8');
    commitAll(cloneDir, 'remote edit', past);
    run('git push origin main', cloneDir);
    const remoteHead = run('git rev-parse HEAD', cloneDir);

    // Local edit left dirty — sync() commits it NOW (newer), proving the
    // commit-before-merge guarantee also covers uncommitted saves.
    await fsp.writeFile(path.join(tmpDir, 'data.txt'), 'LOCAL-VERSION\n', 'utf-8');

    const result = await sync();

    expect(result.conflicts).toBeGreaterThan(0);
    const content = await fsp.readFile(path.join(tmpDir, 'data.txt'), 'utf-8');
    expect(content).toBe('LOCAL-VERSION\n');

    expect(conflictEvents).toHaveLength(1);
    expect(conflictEvents[0].winner).toBe('local');
    expect(conflictEvents[0].losingCommit).toBe(remoteHead);
    const losing = run(`git show ${remoteHead}:data.txt`, tmpDir);
    expect(losing).toBe('REMOTE-VERSION');
  });

  it('clean fast-forward pull stays linear — no merge commit, no conflict event', async () => {
    await fsp.writeFile(path.join(cloneDir, 'newfile.txt'), 'from remote\n', 'utf-8');
    commitAll(cloneDir, 'remote adds file');
    run('git push origin main', cloneDir);

    const result = await sync();

    expect(result.pulled).toBe(1);
    expect(result.conflicts).toBe(0);
    const content = await fsp.readFile(path.join(tmpDir, 'newfile.txt'), 'utf-8');
    expect(content).toBe('from remote\n');
    // Single-parent head — no merge commit spam on the happy path.
    const parents = run('git rev-list --parents -1 HEAD', tmpDir).split(/\s+/);
    expect(parents).toHaveLength(2); // self + 1 parent
    expect(conflictEvents).toHaveLength(0);
  });

  it('JSON store conflict: the content clock (lastUpdated) beats the commit clock', async () => {
    // 2026-08-23 incident shape: a replica pre-creates an EMPTY chat store,
    // its 30s auto-save tick commits AFTER the primary's tick committed the
    // SAME store carrying the user's message. Commit-time LWW picked the empty
    // side and the message was erased on every box. The stores' own
    // lastUpdated stamps had the true order.
    const file = 'conv.json';
    const withMessage = JSON.stringify({
      version: 2,
      lastUpdated: '2026-08-23T13:50:34.564Z', // newer CONTENT
      entries: [{ role: 'user', content: 'the message that must survive' }],
    });
    const emptyStore = JSON.stringify({
      version: 2,
      lastUpdated: '2026-08-23T13:50:34.526Z', // older CONTENT
      entries: [],
    });

    // Local (this box) holds the message, committed 2 min ago.
    const past = new Date(Date.now() - 120_000).toISOString();
    await fsp.writeFile(path.join(tmpDir, file), withMessage, 'utf-8');
    commitAll(tmpDir, 'primary: user message persisted', past);

    // Remote holds the stale empty store, committed NOW (newer commit clock).
    await fsp.writeFile(path.join(cloneDir, file), emptyStore, 'utf-8');
    commitAll(cloneDir, 'replica: empty pre-created store');
    run('git push origin main', cloneDir);

    const result = await sync();

    expect(result.conflicts).toBeGreaterThan(0);
    const merged = JSON.parse(await fsp.readFile(path.join(tmpDir, file), 'utf-8'));
    expect(merged.entries).toHaveLength(1); // the message survived
    expect(conflictEvents).toHaveLength(1);
    expect(conflictEvents[0].winner).toBe('local');
  });

  it('non-JSON conflict still falls back to the commit clock (remote newer wins)', async () => {
    const past = new Date(Date.now() - 120_000).toISOString();
    await fsp.writeFile(path.join(tmpDir, 'data.txt'), 'LOCAL-VERSION\n', 'utf-8');
    commitAll(tmpDir, 'local edit', past);

    await fsp.writeFile(path.join(cloneDir, 'data.txt'), 'REMOTE-VERSION\n', 'utf-8');
    commitAll(cloneDir, 'remote edit');
    run('git push origin main', cloneDir);

    const result = await sync();

    expect(result.conflicts).toBeGreaterThan(0);
    expect(await fsp.readFile(path.join(tmpDir, 'data.txt'), 'utf-8')).toBe('REMOTE-VERSION\n');
    expect(conflictEvents[0].winner).toBe('remote');
  });
});
