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
 *   - `readErrors: 'throw'` refuses a change of a file that is there and cannot be read
 *   - no mutation in src/ reads the file it changes (the guard at the end)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { updateJsonFile, readJsonFile, jsonFileText } from '../../src/utils/fs.js';
import { gated, holdWrites, setWriteGateEnabled } from '../../src/utils/write-gate.js';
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

describe('updateJsonFile: changes that wait together share one write', () => {
  type Cards = { cards: Record<string, string> };
  const file = () => path.join(tmpDir, 'cards.json');
  const writes = () => jsonIoTop(50).find((r) => r.file === file())?.writes ?? 0;

  it('fifty hosts that each change their own card cost a write or two, not fifty', async () => {
    await fsp.writeFile(file(), jsonFileText({ cards: {} }), 'utf-8');
    _resetJsonIoForTesting();
    const seen = await Promise.all(Array.from({ length: 50 }, (_, i) =>
      updateJsonFile<Cards>(file(), { cards: {} }, (s) => { s.cards[`host-${i}`] = 'offline'; })));
    expect(Object.keys((await readJsonFile<Cards>(file(), { cards: {} })).cards)).toHaveLength(50);
    expect(writes()).toBeLessThanOrEqual(2);
    // Each caller gets the file as its own change left it, in the order asked, and objects of its own.
    expect(seen.map((s) => Object.keys(s.cards).length)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(new Set(seen).size).toBe(50);
  });

  it('one that throws takes back only itself, even what it had changed in place', async () => {
    await fsp.writeFile(file(), jsonFileText({ cards: { a: 'on' } }), 'utf-8');
    const out = await Promise.allSettled([
      updateJsonFile<Cards>(file(), { cards: {} }, (s) => { s.cards.b = 'on'; }),
      updateJsonFile<Cards>(file(), { cards: {} }, (s) => { s.cards.a = 'half done'; throw new Error('refused'); }),
      updateJsonFile<Cards>(file(), { cards: {} }, (s) => { s.cards.c = 'on'; }),
    ]);
    expect(out.map((o) => o.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(await readJsonFile(file(), null)).toEqual({ cards: { a: 'on', b: 'on', c: 'on' } });
  });

  it('the first of a missing file that throws leaves the next its own fallback', async () => {
    const out = await Promise.allSettled([
      updateJsonFile<Cards>(file(), { cards: {} }, () => { throw new Error('refused'); }),
      updateJsonFile<Cards>(file(), { cards: { first: 'mine' } }, (s) => { s.cards.b = 'on'; }),
    ]);
    expect(out.map((o) => o.status)).toEqual(['rejected', 'fulfilled']);
    expect(await readJsonFile(file(), null)).toEqual({ cards: { first: 'mine', b: 'on' } });
  });

  it('a file that cannot be read refuses every one of them, and is left as it is', async () => {
    await fsp.writeFile(file(), '{ not json', 'utf-8');
    const out = await Promise.allSettled([1, 2].map(() => updateJsonFile<Cards>(file(), { cards: {} }, () => undefined)));
    expect(out.map((o) => o.status)).toEqual(['rejected', 'rejected']);
    expect(await fsp.readFile(file(), 'utf-8')).toBe('{ not json');
  });

  it('a change asked for from inside a change, or after the file was read, lands in a later write', async () => {
    await fsp.writeFile(file(), jsonFileText({ cards: {} }), 'utf-8');
    let later: Promise<unknown> | undefined;
    await updateJsonFile<Cards>(file(), { cards: {} }, (s) => {
      s.cards.a = 'on';
      later = updateJsonFile<Cards>(file(), { cards: {} }, (t) => { t.cards.b = t.cards.a!; });
    });
    await later;
    expect(await readJsonFile(file(), null)).toEqual({ cards: { a: 'on', b: 'on' } });
  });

  it('each change runs in its own caller\'s async context', async () => {
    const { AsyncLocalStorage } = await import('node:async_hooks');
    const who = new AsyncLocalStorage<string>();
    const seen: Array<string | undefined> = [];
    const ask = () => updateJsonFile<Cards>(file(), { cards: {} }, () => { seen.push(who.getStore()); });
    await Promise.all([who.run('first', ask), who.run('second', ask), ask()]);
    expect(seen).toEqual(['first', 'second', undefined]);
  });

  it('a change from inside another locked section does not wait for one held at the write gate', async () => {
    setWriteGateEnabled(true);
    try {
      let outside: Promise<unknown> | undefined;
      // Under way when the hold comes; its own change comes after one from outside, which waits for the hold's end.
      const section = gated(async () => {
        await vi.waitFor(() => expect(outside).toBeDefined());
        await updateJsonFile<Cards>(file(), { cards: {} }, (s) => { s.cards.inside = 'on'; });
      });
      const hold = holdWrites(async () => (await readJsonFile<Cards>(file(), { cards: {} })).cards, { drainMs: 5_000 });
      outside = updateJsonFile<Cards>(file(), { cards: {} }, (s) => { s.cards.outside = 'on'; });
      expect(await hold).toMatchObject({ drained: true, result: { inside: 'on' } });
      await Promise.all([section, outside]);
      expect(await readJsonFile(file(), null)).toEqual({ cards: { inside: 'on', outside: 'on' } });
    } finally { setWriteGateEnabled(false); }
  });
});

describe('a mutation works on what it is given', () => {
  it('a file that is there and cannot be read refuses the change that asks for it', async () => {
    const dir = path.join(tmpDir, 'not-a-file.json');
    await fsp.mkdir(dir);
    let ran = false;
    await expect(updateJsonFile(dir, { n: 0 }, () => { ran = true; }, { readErrors: 'throw' })).rejects.toThrow();
    expect(ran).toBe(false);
  });

  /** The text of each `updateJsonFile(...)` call in a source, its brackets matched. */
  const callsIn = (src: string): string[] => [...src.matchAll(/(?<!function )\bupdateJsonFile\b(?:<[^;{]*?>)?\(/g)].map((m) => {
    let depth = 0;
    for (let i = m.index! + m[0].length - 1; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) return src.slice(m.index!, i + 1);
    }
    return src.slice(m.index!);
  });
  const READS = /\b(?:readJson\w*|readFile(?:Sync)?)\s*(?:<[^;{(]*>)?\(/;

  // Changes that wait together share one write, so the file does not hold the ones before this one yet:
  // twenty router areas changed at once kept the last of them only.
  it('none in src/ reads a file of its own: the one it changes does not hold the changes before it yet', async () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const files = (await fsp.readdir(path.join(root, 'src'), { recursive: true })).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join('src', f));
    const calls: Array<{ file: string; call: string }> = [];
    for (const file of files) {
      const src = await fsp.readFile(path.join(root, file), 'utf-8');
      if (src.includes('updateJsonFile')) for (const call of callsIn(src)) calls.push({ file, call });
    }
    expect(calls.length, 'the scan sees the calls').toBeGreaterThan(40);
    expect(calls.filter((c) => READS.test(c.call)).map((c) => `${c.file}: ${c.call.slice(0, 120)}`), 'use the value the mutation is given').toEqual([]);
    expect(READS.test(callsIn("await updateJsonFile<A>(file, empty(), async () => fix(await readJsonFile<unknown>(file, empty())))")[0]!)).toBe(true);
  });
});
