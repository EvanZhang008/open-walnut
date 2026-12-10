/**
 * A file asked to hold the text it already holds is not written again (src/utils/fs.ts).
 *
 * 2026-12-09: the live server wrote 89 GiB to disk in a day with its files no larger at the end.
 * Much of it was the same text written to the same file again: a store saved after a change that
 * changed nothing (about twenty branches of the session request ledger, each 1.1 MB), an export
 * whose rows had not moved. This is the guard of that class at the two shared write points.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _forgetWrittenTextsForTesting, updateJsonFile, writeJsonFile, writeTextFile } from '../../src/utils/fs.js';
import { _resetDiskWritesForTesting, diskWritesSince, diskWritesSkipped } from '../../src/core/observability/disk-writes.js';

let dir: string;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'write-skip-'));
  _forgetWrittenTextsForTesting();
  _resetDiskWritesForTesting();
});
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }); });

/** A rename gives the file a new inode: the same inode is a file nobody wrote. */
const inode = async (file: string) => (await fsp.stat(file)).ino;
const written = () => diskWritesSince().reduce((n, r) => n + r.writes, 0);

/** Until the clock reads past `ms`: a stamp taken after it is a later one. */
const clockPast = (ms: number) => vi.waitFor(() => { if (Date.now() <= ms) throw new Error('the same millisecond') }, { interval: 1 })

describe('writeTextFile: the same text again', () => {
  it('is not written, and counts as left out', async () => {
    const file = path.join(dir, 'export.json');
    await writeJsonFile(file, { rows: [1, 2, 3] });
    const first = await inode(file);
    await writeJsonFile(file, { rows: [1, 2, 3] });
    await writeJsonFile(file, { rows: [1, 2, 3] });
    expect(await inode(file)).toBe(first);
    expect(written()).toBe(1);
    expect(diskWritesSkipped().writes).toBe(2);
    expect(JSON.parse(await fsp.readFile(file, 'utf-8'))).toEqual({ rows: [1, 2, 3] });
  });

  it('the write left out still moves the file\'s mtime, as a write would', async () => {
    // A sweep of old files and a cache keyed on a file's stat read its age as "when it was last written".
    const file = path.join(dir, 'kept.json');
    await writeJsonFile(file, { rows: [1] });
    const old = new Date(Date.now() - 3_600_000);
    await fsp.utimes(file, old, old);
    // The file changed since (its mtime): this one is written, and remembered again.
    await writeJsonFile(file, { rows: [1] });
    await fsp.utimes(file, old, old).then(() => writeJsonFile(file, { rows: [1] }));
    const first = await fsp.stat(file);
    await clockPast(first.mtimeMs + 1);
    await writeJsonFile(file, { rows: [1] });
    const second = await fsp.stat(file);
    expect(second.ino).toBe(first.ino);
    expect(second.mtimeMs).toBeGreaterThan(first.mtimeMs);
    // And the one after it is left out too: the stamp kept is the touched file's.
    const before = diskWritesSkipped().writes;
    await writeJsonFile(file, { rows: [1] });
    expect((await fsp.stat(file)).ino).toBe(first.ino);
    expect(diskWritesSkipped().writes).toBe(before + 1);
  });

  it('another text is written', async () => {
    const file = path.join(dir, 'export.json');
    await writeJsonFile(file, { rows: [1] });
    const first = await inode(file);
    await writeJsonFile(file, { rows: [2] });
    expect(await inode(file)).not.toBe(first);
    expect(JSON.parse(await fsp.readFile(file, 'utf-8'))).toEqual({ rows: [2] });
    expect(written()).toBe(2);
  });

  it('a file another writer changed since is written again, in place or replaced', async () => {
    const file = path.join(dir, 'store.json');
    await writeTextFile(file, 'mine\n');
    // Edited in place: same inode, another size.
    await fsp.writeFile(file, 'theirs, longer\n');
    await writeTextFile(file, 'mine\n');
    expect(await fsp.readFile(file, 'utf-8')).toBe('mine\n');
    // Replaced by a rename with a text of the same size.
    const other = path.join(dir, 'other.tmp');
    await fsp.writeFile(other, 'your\n');
    await fsp.rename(other, file);
    await writeTextFile(file, 'mine\n');
    expect(await fsp.readFile(file, 'utf-8')).toBe('mine\n');
    expect(diskWritesSkipped().writes).toBe(0);
  });

  it('a file removed since is made again', async () => {
    const file = path.join(dir, 'gone.json');
    await writeTextFile(file, 'text\n');
    await fsp.rm(file);
    await writeTextFile(file, 'text\n');
    expect(await fsp.readFile(file, 'utf-8')).toBe('text\n');
  });

  it('a durable write is always made', async () => {
    const file = path.join(dir, 'fence.json');
    await writeTextFile(file, 'kept\n', { durable: true });
    const first = await inode(file);
    await writeTextFile(file, 'kept\n', { durable: true });
    expect(await inode(file)).not.toBe(first);
    expect(diskWritesSkipped().writes).toBe(0);
  });

  it('a write that failed is not remembered: the next one of the same text is made', async () => {
    const file = path.join(dir, 'sub', 'store.json');
    await writeTextFile(file, 'text\n');
    // The directory is gone and a file stands where it was: the write fails.
    await fsp.rm(path.join(dir, 'sub'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'sub'), 'not a directory');
    await expect(writeTextFile(file, 'other\n')).rejects.toThrow();
    await fsp.rm(path.join(dir, 'sub'));
    await writeTextFile(file, 'other\n');
    expect(await fsp.readFile(file, 'utf-8')).toBe('other\n');
  });
});

describe('writeTextFile: what the unchanged check must never do', () => {
  it('the writes of one file land in the order they were asked: a text the file held before another is written again', async () => {
    // Else the earlier call's text lands after the later call was left out, and the file ends as
    // the text the last call replaced.
    const file = path.join(dir, 'raced.json');
    await writeTextFile(file, 'first\n');
    const other = writeTextFile(file, 'second\n');
    const back = writeTextFile(file, 'first\n');
    expect(await other).toBe(true);
    expect(await back).toBe(true);
    expect(await fsp.readFile(file, 'utf-8')).toBe('first\n');
    expect(await writeTextFile(file, 'first\n')).toBe(false);
  });

  it('writes asked at once end with the last one\'s text, and an earlier one\'s text is then written', async () => {
    const file = path.join(dir, 'raced2.json');
    const texts = ['one\n', 'two\n', 'three\n', 'four\n', 'five\n'];
    await Promise.all(texts.map((t) => writeTextFile(file, t)));
    expect(await fsp.readFile(file, 'utf-8')).toBe('five\n');
    expect(await writeTextFile(file, 'two\n')).toBe(true);
    expect(await fsp.readFile(file, 'utf-8')).toBe('two\n');
  });

  it('a write that failed does not hold up the next write of its file', async () => {
    const file = path.join(dir, 'held', 'x.json');
    await fsp.mkdir(path.join(dir, 'held'));
    await fsp.mkdir(file);
    const failed = writeTextFile(file, 'a\n');
    await expect(failed).rejects.toThrow();
    await fsp.rmdir(file);
    expect(await writeTextFile(file, 'a\n')).toBe(true);
  });

  it('a file with a second name (a hard-linked copy of a home) is always written, and the other name keeps its file', async () => {
    const file = path.join(dir, 'linked.json');
    const copy = path.join(dir, 'linked-copy.json');
    await writeTextFile(file, 'same\n');
    await fsp.link(file, copy);
    const before = await fsp.stat(copy);
    expect(await writeTextFile(file, 'same\n')).toBe(true);
    expect(await inode(file)).not.toBe(before.ino);
    const after = await fsp.stat(copy);
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it('the write left out still gives the file the mode it asked for', async () => {
    const file = path.join(dir, 'secret.json');
    await fsp.writeFile(file, JSON.stringify({ k: 1 }, null, 2) + '\n', { mode: 0o644 });
    await fsp.chmod(file, 0o644);
    await updateJsonFile<{ k: number }>(file, { k: 0 }, () => undefined, { mode: 0o600 });
    expect((await fsp.stat(file)).mode & 0o777).toBe(0o600);
    await fsp.chmod(file, 0o644);
    await writeJsonFile(file, { k: 2 }, { mode: 0o600 });
    await fsp.chmod(file, 0o644);
    await writeJsonFile(file, { k: 2 }, { mode: 0o600 });
    expect((await fsp.stat(file)).mode & 0o777).toBe(0o600);
  });

  it('a content key names the content in place of the text: another text under the same key is left out, unless asked always', async () => {
    const file = path.join(dir, 'export.json');
    expect(await writeTextFile(file, '{"exportedAt":1,"rows":[1]}\n', { contentKey: 'rows-a' })).toBe(true);
    expect(await writeTextFile(file, '{"exportedAt":2,"rows":[1]}\n', { contentKey: 'rows-a' })).toBe(false);
    expect(await fsp.readFile(file, 'utf-8')).toBe('{"exportedAt":1,"rows":[1]}\n');
    expect(await writeTextFile(file, '{"exportedAt":3,"rows":[1]}\n', { contentKey: 'rows-a', always: true })).toBe(true);
    expect(await fsp.readFile(file, 'utf-8')).toBe('{"exportedAt":3,"rows":[1]}\n');
    expect(await writeTextFile(file, '{"exportedAt":4,"rows":[2]}\n', { contentKey: 'rows-b' })).toBe(true);
  });
});

describe('updateJsonFile beside the plain-write skip (its own cases: update-json-file.test.ts)', () => {
  it('an update that changes nothing counts as left out, and the file keeps its inode and its mtime', async () => {
    const file = path.join(dir, 'ledger.json');
    // Written by another process, in the helper's own format.
    await fsp.writeFile(file, JSON.stringify({ rows: ['a'] }, null, 2) + '\n');
    const old = new Date(Date.now() - 3_600_000);
    await fsp.utimes(file, old, old);
    const first = await fsp.stat(file);
    await updateJsonFile<{ rows: string[] }>(file, { rows: [] }, () => undefined);
    await updateJsonFile<{ rows: string[] }>(file, { rows: [] }, (cur) => ({ rows: [...cur.rows] }));
    const second = await fsp.stat(file);
    expect(second.ino).toBe(first.ino);
    expect(second.mtimeMs).toBe(first.mtimeMs);
    expect(written()).toBe(0);
    expect(diskWritesSkipped().writes).toBe(2);
  });

  it('a change is written whatever this process remembers: a file edited in place, same size and mtime, is put right', async () => {
    const file = path.join(dir, 'edited.json');
    await writeJsonFile(file, { k: 1 });
    const st = await fsp.stat(file);
    // Another writer's edit the stamp cannot see: the same inode, length and mtime.
    const handle = await fsp.open(file, 'r+');
    try { await handle.write(JSON.stringify({ k: 2 }, null, 2) + '\n', 0); } finally { await handle.close(); }
    await fsp.utimes(file, st.atime, st.mtime);
    expect((await fsp.stat(file)).ino).toBe(st.ino);
    await updateJsonFile<{ k: number }>(file, { k: 0 }, () => ({ k: 1 }));
    expect(JSON.parse(await fsp.readFile(file, 'utf-8'))).toEqual({ k: 1 });
    expect((await fsp.stat(file)).ino).not.toBe(st.ino);
  });

  it('a plain write after an update that changed nothing is still left out: the file is the one this process wrote', async () => {
    const file = path.join(dir, 'mine.json');
    await writeJsonFile(file, { k: 1 });
    await updateJsonFile<{ k: number }>(file, { k: 0 }, () => undefined);
    const first = await inode(file);
    await writeJsonFile(file, { k: 1 });
    expect(await inode(file)).toBe(first);
  });
});
