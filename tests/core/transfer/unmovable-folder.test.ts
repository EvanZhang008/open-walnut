/**
 * What a move does with the folder a session ran in when that folder is not one task's: a home, a system
 * or temp folder, Walnut's data (core/transfer/held-folder.ts). A home holds the folder the packs are
 * written to, and asking its daemon for a pack was refused, so no task that ran in one could move. Every
 * kind of such a folder is looked at here through the real pack core, with the packs written under it.
 */
import { afterAll, describe, it, expect, vi } from 'vitest';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';
import { gitChildEnv } from '../../../src/lib/git-env.js';

vi.mock('../../../src/constants.js', () => createMockConstants('held-folder'));

import { WALNUT_HOME } from '../../../src/constants.js';
import { heldByPath, isWalnutDataFolder, lookAtFolder } from '../../../src/core/transfer/held-folder.js';
import { createTransferPack, type TransferPackDeps } from '../../../src/providers/transfer-pack-core.js';

type Client = Parameters<typeof lookAtFolder>[0];

/** A host whose daemon answers a look with `meta` (none: an older one, which refuses a home), and whose links are `links`. */
const answers = (meta: Record<string, unknown> | null, links: Record<string, string> = {}) => ({
  realpathOn: async (_h: string, p: string) => links[p] ?? p,
  packWorkspace: async () => { if (!meta) throw new Error('outDir must lie outside the workspace'); return { outDir: '', files: [], meta: { relCwd: '', createdAt: '', ...meta } }; },
}) as unknown as Client;
const OUT = '~/.open-walnut-transfers/xf-1/0/pack';

describe('a folder a move never copies whole', () => {
  it.each(['/', '/tmp', '/private/tmp', '/private/tmp/', '/var/tmp', '/private/var/tmp', '/private/var', '/var/folders/ab/cd/T', '/private/var/folders/ab/cd/T',
    '/home', '/Users', '/root', '/home/pier', '/Users/pier', '/home/pier/', '/local/home', '/local/home/pier'])('%s, and its daemon is not even asked', async (dir) => {
    expect(heldByPath(dir, 'cloud')).toBe('shared');
    expect(await lookAtFolder(answers(null), 'cloud', dir, OUT)).toMatchObject({ kind: 'held', root: dir, held: 'shared' });
  });
  it('a home that is a link is held under its real path, whichever name the rule knows', async () => {
    expect(await lookAtFolder(answers(null, { '/home/pier': '/local/home/pier' }), 'cloud', '/home/pier', OUT)).toMatchObject({ kind: 'held', root: '/local/home/pier' });
    expect(await lookAtFolder(answers(null, { '/work/me': '/home/pier' }), 'cloud', '/work/me', OUT)).toMatchObject({ kind: 'held', root: '/home/pier' });
  });
  it.each(['/etc', '/private/etc', '/opt', '/workspace', '/srv', '/var/www'])('%s is a system folder when plain, and a checkout when it is a repository', async (dir) => {
    expect(await lookAtFolder(answers({ kind: 'dir', root: dir }), 'cloud', dir, OUT)).toMatchObject({ kind: 'held', held: 'shared' });
    expect(await lookAtFolder(answers({ kind: 'git', root: dir }), 'cloud', dir, OUT)).toMatchObject({ kind: 'git', root: dir });
    // Inside such a repository the session shares that checkout: its folder is never taken as one of its own.
    expect(await lookAtFolder(answers({ kind: 'git', root: dir, relCwd: 'src' }), 'cloud', `${dir}/src`, OUT)).toMatchObject({ kind: 'git', root: dir });
  });
  it.each(['/tmp/marina', '/private/tmp/marina', '/var/folders/ab/cd/T/marina', '/private/work/marina', '/Users/pier/notes', '/srv/data/marina'])('%s is a task\'s own folder', async (dir) => {
    expect(await lookAtFolder(answers({ kind: 'dir', root: dir }), 'cloud', dir, OUT)).toEqual({ kind: 'plain', root: dir });
  });
  it('Walnut\'s data folder is this server\'s own one too, only on this machine', () => {
    expect(heldByPath('/Users/pier/.open-walnut', 'cloud')).toBe('data');
    expect(isWalnutDataFolder(WALNUT_HOME, '__local__')).toBe(true);
    expect(isWalnutDataFolder(WALNUT_HOME, 'cloud')).toBe(false);
  });
});

describe('a look at a folder the packs are written under', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-held-folder-')));
  afterAll(() => { if (tmp.includes('walnut-held-folder-')) fs.rmSync(tmp, { recursive: true, force: true }); });
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp, TMPDIR: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LANG: 'C' };
  let n = 0;
  /** A home with a notes folder, a repository, Walnut's data and the transfers folder in it. */
  const home = (git = false) => {
    const h = path.join(tmp, `h${++n}`);
    for (const d of ['notes', 'marina', '.open-walnut/notes', '.open-walnut/plugins/pier']) fs.mkdirSync(path.join(h, d), { recursive: true });
    for (const d of ['marina', '.open-walnut/plugins/pier', ...(git ? [''] : [])]) execFileSync('git', ['init', '-q', path.join(h, d)], { env: gitChildEnv(env) });
    return h;
  };
  const look = async (h: string, cwd: string) => {
    const core = createTransferPack({ fs, path, crypto, env, home: h, spawn: spawn as unknown as TransferPackDeps['spawn'] });
    const packs: string[][] = [];
    const client = { realpathOn: async (_host: string, p: string) => fs.realpathSync(p), packWorkspace: async (_host: string, o: Record<string, unknown>) => { const r = await core.pack(o); packs.push(r.files.map((f) => f.name)); return r; } } as unknown as Client;
    const got = await lookAtFolder(client, 'cloud', cwd, '~/.open-walnut-transfers/xf-1/0/pack');
    // Only what it is was written down: nothing in it was archived.
    expect(packs.flat().filter((f) => f !== 'meta.json')).toEqual([]);
    return { kind: got.kind, root: got.root, ...(got.kind === 'held' ? { held: got.held } : {}) };
  };

  it.each([false, true])('the home, a link to it and the folder above it are held (kept in git: %s)', async (git) => {
    const h = home(git);
    expect(await look(h, h)).toEqual({ kind: 'held', root: h, held: 'shared' });
    const link = `${h}-link`;
    fs.symlinkSync(h, link);
    expect(await look(h, link)).toEqual({ kind: 'held', root: h, held: 'shared' });
    expect(await look(h, tmp)).toEqual({ kind: 'held', root: tmp, held: 'shared' });
  });
  it('a repository and a plain folder inside the home are the task\'s as before', async () => {
    const h = home();
    expect(await look(h, path.join(h, 'marina'))).toEqual({ kind: 'git', root: path.join(h, 'marina') });
    expect(await look(h, path.join(h, 'notes'))).toEqual({ kind: 'plain', root: path.join(h, 'notes') });
  });
  it('Walnut\'s data is held, and a repository under it is a checkout like any other', async () => {
    const h = home();
    expect(await look(h, path.join(h, '.open-walnut'))).toEqual({ kind: 'held', root: path.join(h, '.open-walnut'), held: 'data' });
    expect(await look(h, path.join(h, '.open-walnut', 'notes'))).toEqual({ kind: 'held', root: path.join(h, '.open-walnut', 'notes'), held: 'data' });
    expect(await look(h, path.join(h, '.open-walnut', 'plugins', 'pier'))).toEqual({ kind: 'git', root: path.join(h, '.open-walnut', 'plugins', 'pier') });
  });
});
