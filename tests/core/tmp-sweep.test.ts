/**
 * Orphan atomic-write temp-file sweeper (src/core/tmp-sweep.ts).
 *
 * The bug it prevents: writeJsonFile() writes `.open-walnut-<hex>.tmp` beside its
 * target and renames it, so a killed process leaves the .tmp behind in a DATA
 * dir. The 30s auto-save then stages it, and a concurrent write removing it
 * mid-`git add` kills the commit with `fatal: unable to stat`, wedging the whole
 * auto-commit loop.
 *
 * The two properties that matter: stale orphans go, and anything that might be an
 * IN-FLIGHT write (young .tmp) or real user data stays.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-tmp-sweep'));

import { sweepOrphanAtomicTmpFiles, sweepWriteTemps } from '../../src/core/tmp-sweep.js';
import { WALNUT_HOME, SYNC_DIR, TASKS_DIR, MEMORY_DIR } from '../../src/constants.js';

const TWO_HOURS_AGO = new Date(Date.now() - 2 * 60 * 60 * 1000);

/** Write a file and (optionally) backdate its mtime past the 1h age gate. */
async function makeFile(dir: string, name: string, stale: boolean): Promise<string> {
  await fsp.mkdir(dir, { recursive: true });
  const full = path.join(dir, name);
  await fsp.writeFile(full, 'x');
  if (stale) await fsp.utimes(full, TWO_HOURS_AGO, TWO_HOURS_AGO);
  return full;
}

const exists = (p: string) => fsp.access(p).then(() => true, () => false);

describe('sweepOrphanAtomicTmpFiles', () => {
  beforeEach(async () => {
    await fsp.mkdir(WALNUT_HOME, { recursive: true });
  });
  afterEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  });

  it('deletes stale orphans across every swept directory', async () => {
    const orphans = await Promise.all([
      makeFile(WALNUT_HOME, '.open-walnut-a1b2c3d4e5f60718.tmp', true),
      makeFile(SYNC_DIR, '.open-walnut-deadbeef.tmp', true),
      makeFile(TASKS_DIR, '.open-walnut-0123456789abcdef.tmp', true),
      makeFile(path.join(TASKS_DIR, 'outbox'), '.open-walnut-ff00.tmp', true),
      makeFile(MEMORY_DIR, '.open-walnut-abc123.tmp', true),
      makeFile(path.join(WALNUT_HOME, 'sessions'), '.open-walnut-cafe01.tmp', true),
      makeFile(path.join(WALNUT_HOME, 'sessions', 'transcripts'), '.open-walnut-beef02.tmp', true),
    ]);

    const removed = await sweepOrphanAtomicTmpFiles();

    expect(removed.sort()).toEqual([...orphans].sort());
    for (const o of orphans) expect(await exists(o)).toBe(false);
  });

  it('keeps a young .tmp: it may be an in-flight write by another process', async () => {
    const fresh = await makeFile(SYNC_DIR, '.open-walnut-99887766.tmp', false);
    const removed = await sweepOrphanAtomicTmpFiles();
    expect(removed).toEqual([]);
    expect(await exists(fresh)).toBe(true);
  });

  it('only matches the exact atomic-write shape, never real data files', async () => {
    const keep = await Promise.all([
      makeFile(WALNUT_HOME, 'tasks.json', true),
      makeFile(WALNUT_HOME, 'config.yaml', true),
      // Similar-but-different names: no hex body, wrong prefix, wrong extension.
      makeFile(WALNUT_HOME, '.open-walnut-.tmp', true),
      makeFile(WALNUT_HOME, '.open-walnut-zzzz.tmp', true),
      makeFile(WALNUT_HOME, 'open-walnut-abc123.tmp', true),
      makeFile(WALNUT_HOME, '.open-walnut-abc123.tmp.bak', true),
    ]);

    const removed = await sweepOrphanAtomicTmpFiles();

    expect(removed).toEqual([]);
    for (const k of keep) expect(await exists(k)).toBe(true);
  });

  it('does not recurse: notes/ and plugin node_modules must never be scanned', async () => {
    // A .tmp nested below a swept dir stays: the sweep is non-recursive by design
    // (WALNUT_HOME can hold a large notes tree; a deep scan on every boot
    // would cost one stat per file).
    const nested = await makeFile(
      path.join(WALNUT_HOME, 'notes', 'garden'),
      '.open-walnut-1a2b3c.tmp',
      true,
    );
    const removed = await sweepOrphanAtomicTmpFiles();
    expect(removed).toEqual([]);
    expect(await exists(nested)).toBe(true);
  });

  it('never throws when the directories do not exist (fresh install)', async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
    await expect(sweepOrphanAtomicTmpFiles()).resolves.toEqual([]);
  });
});

describe('sweepWriteTemps', () => {
  const TEMP = '.open-walnut-a1b2c3d4e5f60718.tmp';
  beforeEach(async () => { await fsp.mkdir(WALNUT_HOME, { recursive: true }); });
  afterEach(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); });

  it('finds an old temp in any folder of the home, and keeps a young one', async () => {
    const old = await Promise.all(['cache', 'local', 'boards/b-1', 'org/node/deep', 'notes/garden', '.']
      .map((d) => makeFile(path.join(WALNUT_HOME, d), TEMP, true)));
    const young = await makeFile(path.join(WALNUT_HOME, 'org'), TEMP, false);
    expect(await sweepWriteTemps(WALNUT_HOME, { againMs: 0 })).toEqual({ files: old.length, bytes: old.length });
    for (const o of old) expect(await exists(o)).toBe(false);
    expect(await exists(young)).toBe(true);
  });

  it('leaves a temp whose save ends while it waits to look again, and everything once told to stop', async () => {
    const dir = path.join(WALNUT_HOME, 'org');
    const temp = await makeFile(dir, TEMP, true), other = await makeFile(dir, '.open-walnut-3333333333333333.tmp', true);
    const sweeping = sweepWriteTemps(WALNUT_HOME, { againMs: 300 });
    await vi.waitFor(async () => { await fsp.rename(temp, path.join(dir, 'saved.json')); });
    await fsp.appendFile(other, 'more');
    expect(await sweeping).toEqual({ files: 0, bytes: 0 });
    expect(await exists(path.join(dir, 'saved.json'))).toBe(true);
    expect(await exists(other)).toBe(true);
    const left = await makeFile(dir, TEMP, true);
    expect(await sweepWriteTemps(WALNUT_HOME, { againMs: 0, stop: () => true })).toEqual({ files: 0, bytes: 0 });
    expect(await exists(left)).toBe(true);
  });

  it('only the exact name: 16 hex digits, and a regular file', async () => {
    const dir = path.join(WALNUT_HOME, 'org');
    const keep = await Promise.all(['.open-walnut-abc123.tmp', '.open-walnut-A1B2C3D4E5F60718.tmp', '.open-walnut-a1b2c3d4e5f6071800.tmp', `${TEMP}.bak`, `x${TEMP}`]
      .map((n) => makeFile(dir, n, true)));
    await fsp.mkdir(path.join(dir, '.open-walnut-1111111111111111.tmp'));
    expect(await sweepWriteTemps(WALNUT_HOME, { againMs: 0 })).toEqual({ files: 0, bytes: 0 });
    for (const k of keep) expect(await exists(k)).toBe(true);
  });

  it('never through a link, into a repository store or into installed packages', async () => {
    const outside = `${WALNUT_HOME}-outside`;
    try {
      const kept = await Promise.all([
        makeFile(outside, TEMP, true),
        makeFile(path.join(WALNUT_HOME, 'plugin-stores', 'a', '.git'), TEMP, true),
        makeFile(path.join(WALNUT_HOME, 'plugin-stores', 'a', 'node_modules', 'b'), TEMP, true),
      ]);
      await fsp.symlink(outside, path.join(WALNUT_HOME, 'linked'));
      await fsp.symlink(kept[0]!, path.join(WALNUT_HOME, '.open-walnut-2222222222222222.tmp'));
      expect(await sweepWriteTemps(WALNUT_HOME, { againMs: 0 })).toEqual({ files: 0, bytes: 0 });
      for (const k of kept) expect(await exists(k)).toBe(true);
    } finally { await fsp.rm(outside, { recursive: true, force: true }); }
  });

  it('a missing home is nothing to do', async () => {
    await expect(sweepWriteTemps(path.join(WALNUT_HOME, 'none'))).resolves.toEqual({ files: 0, bytes: 0 });
  });

  it('every writer in src/ that makes such a temp gives it the name the walk looks for', async () => {
    const src = path.resolve(import.meta.dirname, '../../src');
    const wrong: string[] = [];
    let writers = 0;
    for (const e of await fsp.readdir(src, { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith('.ts')) continue;
      const file = path.join(e.parentPath, e.name);
      for (const m of (await fsp.readFile(file, 'utf8')).matchAll(/`\.open-walnut-\$\{(.*)\}\.tmp`/g)) {
        writers++;
        if (!/^(?:crypto\.)?randomBytes\(8\)\.toString\('hex'\)$|\.digest\('hex'\)\.slice\(0, 16\)$/.test(m[1]!)) wrong.push(`${path.relative(src, file)}: ${m[0]}`);
      }
    }
    expect(writers).toBeGreaterThan(5);
    expect(wrong).toEqual([]);
  });
});
