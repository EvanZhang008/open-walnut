/**
 * Unit tests for updateJsonFile (src/utils/fs.ts) — the locked read-modify-write
 * primitive for JSON files that can have more than one writer.
 *
 * Contract under test:
 *   - basic RMW round-trip (returned value === persisted value)
 *   - two concurrent updates on the same file BOTH land (no lost update)
 *   - mutate-in-place (returning undefined) persists the mutated object
 *   - fallback is used when the file doesn't exist
 *   - a mutation that leaves the bytes the same writes nothing (2026-12-10: a reflection pass
 *     rewrote a 367 KB state file about every 7 s on the Mac, most writes the same bytes)
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { updateJsonFile, readJsonFile, jsonFileText } from '../../src/utils/fs.js';
import { jsonIoTop, _resetJsonIoForTesting } from '../../src/core/observability/json-io.js';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = path.join(os.tmpdir(), `update-json-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await fsp.mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true });
});

describe('updateJsonFile', () => {
  it('performs a basic read-modify-write round-trip', async () => {
    const file = path.join(tmpDir, 'store.json');
    await fsp.writeFile(file, JSON.stringify({ count: 1 }), 'utf-8');

    const result = await updateJsonFile<{ count: number }>(file, { count: 0 }, (current) => ({
      count: current.count + 1,
    }));

    expect(result).toEqual({ count: 2 });
    // Persisted value matches the returned value.
    const onDisk = await readJsonFile<{ count: number }>(file, { count: -1 });
    expect(onDisk).toEqual({ count: 2 });
  });

  it('two concurrent updates on the same file both land (no lost update)', async () => {
    const file = path.join(tmpDir, 'concurrent.json');
    type Store = Record<string, number>;

    // Each mutation touches a DIFFERENT key; with an unlocked read→write pair
    // one of them would clobber the other (stale-snapshot lost update).
    await Promise.all([
      updateJsonFile<Store>(file, {}, (s) => { s.a = 1; return s; }),
      updateJsonFile<Store>(file, {}, (s) => { s.b = 2; return s; }),
    ]);

    const onDisk = await readJsonFile<Store>(file, {});
    expect(onDisk).toEqual({ a: 1, b: 2 });
  });

  it('mutate-in-place (returning undefined) persists the mutated object', async () => {
    const file = path.join(tmpDir, 'in-place.json');
    await fsp.writeFile(file, JSON.stringify({ items: ['x'] }), 'utf-8');

    const result = await updateJsonFile<{ items: string[] }>(file, { items: [] }, (current) => {
      current.items.push('y');
      // no return — "mutated in place"
    });

    expect(result.items).toEqual(['x', 'y']);
    const onDisk = await readJsonFile<{ items: string[] }>(file, { items: [] });
    expect(onDisk.items).toEqual(['x', 'y']);
  });

  it('uses the fallback when the file does not exist (and creates it)', async () => {
    const file = path.join(tmpDir, 'missing.json');

    const result = await updateJsonFile<{ seen: boolean; n: number }>(
      file,
      { seen: false, n: 0 },
      (current) => {
        expect(current).toEqual({ seen: false, n: 0 }); // fresh fallback
        return { seen: true, n: 1 };
      },
    );

    expect(result).toEqual({ seen: true, n: 1 });
    const onDisk = await readJsonFile<{ seen: boolean; n: number }>(file, { seen: false, n: -1 });
    expect(onDisk).toEqual({ seen: true, n: 1 });
  });

  it('supports async mutate callbacks', async () => {
    const file = path.join(tmpDir, 'async.json');
    const result = await updateJsonFile<number[]>(file, [], async (current) => {
      await new Promise((r) => setTimeout(r, 5));
      current.push(42);
    });
    expect(result).toEqual([42]);
    expect(await readJsonFile<number[]>(file, [])).toEqual([42]);
  });

  it('releases the lock on mutate failure (next update succeeds)', async () => {
    const file = path.join(tmpDir, 'throw.json');
    await expect(
      updateJsonFile<{ v: number }>(file, { v: 0 }, () => { throw new Error('boom'); }),
    ).rejects.toThrow('boom');
    // A failed mutate must not persist anything...
    await expect(fsp.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    // ...and must not leave the lock held.
    const result = await updateJsonFile<{ v: number }>(file, { v: 0 }, (s) => ({ v: s.v + 1 }));
    expect(result).toEqual({ v: 1 });
  });

  it('writes nothing when the mutation leaves the bytes the same, and writes every real change', async () => {
    const file = path.join(tmpDir, 'same.json');
    await fsp.writeFile(file, jsonFileText({ seen: { a: 1 }, list: [1, 2] }), 'utf-8');
    const ino = (await fsp.stat(file)).ino;
    _resetJsonIoForTesting();
    // In place, by a returned copy, and by a change undone in the same call: all the same bytes.
    await updateJsonFile<{ seen: Record<string, number>; list: number[] }>(file, { seen: {}, list: [] }, (s) => { s.seen.a = 1; });
    await updateJsonFile<{ seen: Record<string, number>; list: number[] }>(file, { seen: {}, list: [] }, (s) => structuredClone(s));
    await updateJsonFile<{ seen: Record<string, number>; list: number[] }>(file, { seen: {}, list: [] }, (s) => { s.list.push(3); s.list.pop(); });
    // An atomic write renames a new file over the old one: the same inode means no write happened.
    expect((await fsp.stat(file)).ino).toBe(ino);
    // The memory ledger's JSON meter counts them, so a sample line shows what was saved.
    expect(jsonIoTop(50).find((r) => r.file === file)).toMatchObject({ reads: 3, writes: 0, skipped: 3 });
    await updateJsonFile<{ seen: Record<string, number>; list: number[] }>(file, { seen: {}, list: [] }, (s) => { s.seen.b = 2; });
    expect((await fsp.stat(file)).ino).not.toBe(ino);
    expect(await readJsonFile(file, null)).toEqual({ seen: { a: 1, b: 2 }, list: [1, 2] });
  });

  it('compares bytes, not values: a file in another layout is rewritten in its own', async () => {
    const file = path.join(tmpDir, 'compact.json');
    await fsp.writeFile(file, JSON.stringify({ v: 1 }), 'utf-8');
    await updateJsonFile<{ v: number }>(file, { v: 0 }, () => undefined);
    expect(await fsp.readFile(file, 'utf-8')).toBe(jsonFileText({ v: 1 }));
  });

  it('a missing or empty file is written even when the mutation changed nothing', async () => {
    const missing = path.join(tmpDir, 'missing.json');
    await updateJsonFile<{ v: number }>(missing, { v: 0 }, () => undefined);
    expect(await fsp.readFile(missing, 'utf-8')).toBe(jsonFileText({ v: 0 }));
    const empty = path.join(tmpDir, 'empty.json');
    await fsp.writeFile(empty, '', 'utf-8');
    await updateJsonFile<{ v: number }>(empty, { v: 0 }, () => undefined);
    expect(await fsp.readFile(empty, 'utf-8')).toBe(jsonFileText({ v: 0 }));
  });
});

describe('updateJsonFile: an unchanged write keeps what its options promise', () => {
  it('sets the mode on a file whose bytes were already right', async () => {
    const file = path.join(tmpDir, 'mode.json');
    await fsp.writeFile(file, jsonFileText({ v: 1 }), { encoding: 'utf-8', mode: 0o644 });
    await fsp.chmod(file, 0o644);
    await updateJsonFile<{ v: number }>(file, { v: 0 }, () => undefined, { mode: 0o600 });
    expect((await fsp.stat(file)).mode & 0o777).toBe(0o600);
  });

  it('a durable update of the same bytes still answers, without replacing the file', async () => {
    const file = path.join(tmpDir, 'durable.json');
    await fsp.writeFile(file, jsonFileText({ v: 1 }), 'utf-8');
    const ino = (await fsp.stat(file)).ino;
    await updateJsonFile<{ v: number }>(file, { v: 0 }, () => undefined, { durable: true });
    expect((await fsp.stat(file)).ino).toBe(ino);
  });

  it('says when it wrote nothing, and only then', async () => {
    const file = path.join(tmpDir, 'told.json');
    let told = 0;
    const onUnchanged = () => { told++; };
    await updateJsonFile<{ n: number }>(file, { n: 0 }, () => ({ n: 1 }), { onUnchanged });
    expect(told, 'a write').toBe(0);
    await updateJsonFile<{ n: number }>(file, { n: 0 }, (cur) => ({ ...cur }), { onUnchanged });
    expect(told, 'the same bytes').toBe(1);
    await expect(updateJsonFile(file, { n: 0 }, () => { throw new Error('refused'); }, { onUnchanged })).rejects.toThrow('refused');
    expect(told, 'a refused mutation').toBe(1);
  });
});
