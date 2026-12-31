/**
 * readJsonFileKept: a looking reader's JSON is parsed once per version of the file and shared,
 * frozen (2026-11-21: session-requests.json was parsed about 1,000 times in 10 minutes on the
 * live server while it changed a dozen times).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJsonFileKept, _resetJsonKeptForTesting, RACY_MS } from '../../src/utils/json-kept.js';
import { writeJsonFile } from '../../src/utils/fs.js';
import { _resetJsonIoForTesting, jsonIoTop } from '../../src/core/observability/json-io.js';

let dir: string;
let file: string;
const reads = () => jsonIoTop(50).find((r) => r.file === file)?.reads ?? 0;
/** Waits until `target` was last changed more than RACY_MS ago: a file changed this moment is read, never kept (json-kept.ts RACY_MS). */
const pastRacyWindow = (target: string) => vi.waitFor(async () => {
  const s = await fs.stat(target);
  expect(Date.now() - Math.max(s.mtimeMs, s.ctimeMs)).toBeGreaterThanOrEqual(RACY_MS);
});

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'json-kept-'));
  file = path.join(dir, 'store.json');
  _resetJsonKeptForTesting();
  _resetJsonIoForTesting();
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('readJsonFileKept', () => {
  it('parses the file once while it is unchanged, and every reader gets the same value', async () => {
    await writeJsonFile(file, { rows: [{ id: 'a' }] });
    await pastRacyWindow(file);
    const first = await readJsonFileKept(file, { rows: [] as { id: string }[] });
    for (let i = 0; i < 10; i += 1) expect(await readJsonFileKept(file, { rows: [] as { id: string }[] })).toBe(first);
    expect(reads()).toBe(1);
  });

  it('a file changed a moment ago is read every time (an in-place rewrite in the same clock tick keeps its stamp)', async () => {
    await writeJsonFile(file, { rows: [{ id: 'a' }] });
    await readJsonFileKept(file, { rows: [] });
    await readJsonFileKept(file, { rows: [] });
    expect(reads()).toBe(2);
  });

  it('a file that exists and cannot be read is never kept, and a caller that asked for errors gets one', async () => {
    await writeJsonFile(file, { rows: [{ id: 'a' }] });
    await pastRacyWindow(file);
    await fs.chmod(file, 0o000);
    try {
      expect(await readJsonFileKept(file, { rows: [] as { id: string }[] })).toEqual({ rows: [] });
      await expect(readJsonFileKept(file, { rows: [] }, { readErrors: 'throw' })).rejects.toThrow();
    } finally {
      await fs.chmod(file, 0o600);
    }
    expect((await readJsonFileKept(file, { rows: [] as { id: string }[] })).rows[0]!.id).toBe('a');
  });

  it('reads the new text after any write: an atomic write, an in-place rewrite of the same size', async () => {
    await writeJsonFile(file, { rows: [{ id: 'a' }] });
    expect((await readJsonFileKept(file, { rows: [] as { id: string }[] })).rows[0]!.id).toBe('a');
    await writeJsonFile(file, { rows: [{ id: 'b' }] });
    expect((await readJsonFileKept(file, { rows: [] as { id: string }[] })).rows[0]!.id).toBe('b');
    // Same size, same inode: the mtime and ctime still move.
    await pastRacyWindow(file);
    expect((await readJsonFileKept(file, { rows: [] as { id: string }[] })).rows[0]!.id).toBe('b');
    await fs.writeFile(file, (await fs.readFile(file, 'utf-8')).replace('"b"', '"c"'));
    expect((await readJsonFileKept(file, { rows: [] as { id: string }[] })).rows[0]!.id).toBe('c');
  });

  it('a missing file is the fallback, and a file that appears later is read', async () => {
    expect(await readJsonFileKept(file, { rows: [] })).toEqual({ rows: [] });
    await writeJsonFile(file, { rows: [{ id: 'new' }] });
    expect(await readJsonFileKept(file, { rows: [] })).toEqual({ rows: [{ id: 'new' }] });
  });

  it('the shared value is frozen all the way down: a caller that changes it throws, others never see it', async () => {
    await writeJsonFile(file, { rows: [{ id: 'a', tags: ['x'] }] });
    await pastRacyWindow(file);
    const v = await readJsonFileKept(file, { rows: [] as { id: string; tags: string[] }[] }) as { rows: { id: string; tags: string[] }[] };
    expect(() => { v.rows[0]!.id = 'changed'; }).toThrow(TypeError);
    expect(() => { v.rows[0]!.tags.push('y'); }).toThrow(TypeError);
    expect(() => { v.rows.push({ id: 'b', tags: [] }); }).toThrow(TypeError);
    expect((await readJsonFileKept(file, { rows: [] as { id: string }[] })).rows[0]!.id).toBe('a');
  });

  it('keepMs: a burst of reads shares one parse, and the value is let go that long after the last read', async () => {
    await writeJsonFile(file, { rows: [{ id: 'a' }] });
    await pastRacyWindow(file);
    // The let-go clock is a timer: drive it, so a loaded machine cannot move the result.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const first = await readJsonFileKept(file, { rows: [] }, { keepMs: 2000 });
      vi.advanceTimersByTime(1500);
      // A read inside the window is a hit and starts the window again.
      expect(await readJsonFileKept(file, { rows: [] }, { keepMs: 2000 })).toBe(first);
      vi.advanceTimersByTime(1500);
      expect(await readJsonFileKept(file, { rows: [] }, { keepMs: 2000 })).toBe(first);
      expect(reads()).toBe(1);
      vi.advanceTimersByTime(2001);
      const again = await readJsonFileKept(file, { rows: [] }, { keepMs: 2000 });
      expect(again).not.toBe(first);
      expect(again).toEqual(first);
      expect(reads()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a corrupt file throws and is never kept', async () => {
    await fs.writeFile(file, '{"rows": [');
    await expect(readJsonFileKept(file, { rows: [] })).rejects.toThrow(/Failed to parse/);
    await writeJsonFile(file, { rows: [] });
    expect(await readJsonFileKept(file, { rows: [{ id: 'fallback' }] })).toEqual({ rows: [] });
  });
});

describe('the hot files a looking reader parses go through readJsonFileKept', () => {
  // A file the live server parsed hundreds of times in 10 minutes (the memory ledger's jsonTop
  // line names them). A new reader of one that calls readJsonFile parses it on every call again.
  const HOT = [
    // The requests are read through their two-file store, whose reads are the kept ones.
    { src: 'src/core/session-requests.ts', file: 'REQUESTS_FILE', kept: /requestRows\.read\(/ },
    { src: 'src/utils/json-settled-rows.ts', file: 'spec\\.\\w+', kept: /readJsonFileKept</ },
    { src: 'src/core/human-inbox/store.ts', file: 'INDEX_FILE', kept: /readJsonFileKept</ },
  ];
  it.each(HOT)('$src reads $file only through the kept reader (writes keep their own copy)', async ({ src, file, kept }) => {
    const text = await fs.readFile(path.resolve(__dirname, '../..', src), 'utf-8');
    expect(text).not.toMatch(new RegExp(`readJsonFile<[^>]*>\\(\\s*${file}\\b`));
    expect(text).toMatch(kept);
  });
});

describe('router areas: a looking reader parses the file once per version', () => {
  it('reads areas.json once for many readRouterAreas calls, and again after a write', async () => {
    const { readRouterAreas, routerAreasPath } = await import('../../src/core/router/areas.js');
    const home = dir;
    const areas = routerAreasPath(home);
    await fs.mkdir(path.dirname(areas), { recursive: true });
    await writeJsonFile(areas, { version: 1, areas: [], routers: [], items: [] });
    await pastRacyWindow(areas);
    for (let i = 0; i < 5; i += 1) expect((await readRouterAreas(home)).areas).toEqual([]);
    expect(jsonIoTop(50).find((r) => r.file === areas)?.reads).toBe(1);
  });
});

describe('deepFreeze', () => {
  it('freezes all but raw bytes, which cannot be frozen', async () => {
    const { deepFreeze } = await import('../../src/utils/json-kept.js')
    const doc = deepFreeze({ rows: [{ id: 'a' }], key: new Uint8Array([1, 2]) })
    expect(Object.isFrozen(doc.rows[0])).toBe(true)
    expect([...doc.key]).toEqual([1, 2])
  })
})
