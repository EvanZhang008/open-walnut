/**
 * A large text file mostly the same as before is written as its changed blocks (src/utils/changed-blocks.ts):
 *  - what is on disk is always exactly the text asked for, whatever changed;
 *  - it is still an atomic write: a new file under the name, the old one untouched under any other name;
 *  - its mode and its time are those of a whole write;
 *  - where no clone can be made, or it fails half way, the file is written whole and nothing is left over.
 * The clone is a plain copy here where the system has none, so every system runs the same steps.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _setBlockCloneForTesting } from '../../src/utils/changed-blocks.js';
import { jsonFileText, updateJsonFile, writeTextFile } from '../../src/utils/fs.js';
import { diskWritesSince, _resetDiskWritesForTesting } from '../../src/core/observability/disk-writes.js';

/** A copy that keeps the file's times, as a clone does. */
async function copyAsClone(from: string, to: string): Promise<void> {
  await fsp.copyFile(from, to);
  const st = await fsp.stat(from);
  await fsp.utimes(to, st.atime, st.mtime);
}

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'changed-blocks-'));
  file = path.join(dir, 'store.json');
  if (process.platform !== 'darwin') _setBlockCloneForTesting(copyAsClone);
  _resetDiskWritesForTesting();
});
afterEach(async () => {
  _setBlockCloneForTesting();
  await fsp.rm(dir, { recursive: true, force: true });
});

const rowsText = (rows: string[]): string => jsonFileText({ rows });
const rows = (n: number): string[] => Array.from({ length: n }, (_, i) => `row ${i} ${'x'.repeat(400)}`);
const written = (): number => diskWritesSince().find((r) => r.kind.includes('store.json'))?.bytes ?? 0;

describe('a large file\'s next text', () => {
  it('is exactly the text asked for, for changes of every shape', async () => {
    let seed = 7;
    const pick = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    let text = 'a'.repeat(200_000);
    await writeTextFile(file, text);
    for (let i = 0; i < 150; i++) {
      const at = pick(text.length + 1);
      const cut = pick(3) === 0 ? pick(90_000) : pick(40);
      const put = ['', '\u4f60\u597d', 'z'.repeat(pick(70_000)), 'q'][pick(4)]!;
      text = text.slice(0, at) + put + text.slice(at + cut);
      if (text.length < 70_000) text += 'b'.repeat(100_000);
      await writeTextFile(file, text);
      expect(await fsp.readFile(file, 'utf-8') === text, `change ${i}`).toBe(true);
    }
    expect(await fsp.readdir(dir)).toEqual(['store.json']);
  });

  it('writes the blocks that changed, not the file', async () => {
    const list = rows(1_000);
    await writeTextFile(file, rowsText(list));
    _resetDiskWritesForTesting();
    for (let i = 0; i < 10; i++) { list[990] += '+'; await writeTextFile(file, rowsText(list)); }
    expect(written()).toBeGreaterThan(0);
    expect(written()).toBeLessThan(10 * 40_000);
  });

  it('is a new file under the name: another name of the old one keeps the old text', async () => {
    const list = rows(400);
    await writeTextFile(file, rowsText(list));
    const old = path.join(dir, 'old.json');
    await fsp.link(file, old);
    list[3] = 'changed';
    await writeTextFile(file, rowsText(list));
    expect(await fsp.readFile(old, 'utf-8')).toBe(rowsText(rows(400)));
    expect((await fsp.stat(file)).ino).not.toBe((await fsp.stat(old)).ino);
  });

  it('has the mode asked for and the time of the write, with no block changed too', async () => {
    const text = rowsText(rows(400));
    await writeTextFile(file, text, { mode: 0o644 });
    await fsp.utimes(file, new Date(1_000_000), new Date(1_000_000));
    const before = Date.now() - 2_000;
    await writeTextFile(file, text, { mode: 0o600, durable: true });
    const st = await fsp.stat(file);
    expect(st.mode & 0o777).toBe(0o600);
    expect(st.mtimeMs).toBeGreaterThan(before);
    // No mode asked: what a new file gets, never the old file's.
    await writeTextFile(file, `${text} `);
    const fresh = path.join(dir, 'fresh');
    await fsp.writeFile(fresh, '');
    expect((await fsp.stat(file)).mode & 0o777).toBe((await fsp.stat(fresh)).mode & 0o777);
  });

  it('is written whole when the clone fails, and when it fails half way', async () => {
    const list = rows(400);
    await writeTextFile(file, rowsText(list));
    for (const clone of [
      async () => { throw Object.assign(new Error('no clones here'), { code: 'ENOTSUP' }); },
      // One that says it made a file and did not.
      async () => {},
    ]) {
      _setBlockCloneForTesting(clone);
      list.push(`one more ${list.length}`);
      await updateJsonFile(file, { rows: [] as string[] }, () => ({ rows: list }));
      expect(await fsp.readFile(file, 'utf-8')).toBe(rowsText(list));
      expect((await fsp.readdir(dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    }
  });

  it('is written whole when the temp file fails or goes after some blocks are in it', async () => {
    const list = rows(400);
    await writeTextFile(file, rowsText(list));
    const { open } = fsp;
    for (const end of ['throws', 'goes'] as const) {
      const spy = vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof open>) => {
        const handle = await open(...args);
        if (args[1] !== 'r+') return handle;
        spy.mockRestore();
        // The blocks are written by then; the length and the times come after them.
        handle.utimes = async () => {
          await fsp.rm(String(args[0]));
          if (end === 'throws') throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
        };
        return handle;
      });
      list[5] = `half way: ${end}`;
      await writeTextFile(file, rowsText(list));
      expect(await fsp.readFile(file, 'utf-8')).toBe(rowsText(list));
      expect(await fsp.readdir(dir)).toEqual(['store.json']);
    }
  });

  // A sweep of left-over temp files goes by their time: a clone's own is the old file's.
  it('never leaves its temp file looking as old as the file it was cloned from', async () => {
    const text = rowsText(rows(400));
    await writeTextFile(file, text);
    await fsp.utimes(file, new Date(1_000_000), new Date(1_000_000));
    const { open } = fsp;
    let age = Infinity;
    const spy = vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof open>) => {
      if (args[1] === 'r+') age = Date.now() - (await fsp.stat(String(args[0]))).mtimeMs;
      return open(...args);
    });
    await writeTextFile(file, `${text} `);
    spy.mockRestore();
    expect(age).toBeLessThan(60_000);
  });
});
