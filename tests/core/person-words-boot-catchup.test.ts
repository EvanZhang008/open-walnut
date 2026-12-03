/**
 * A boot requeues only the tasks whose file of the user's words changed since the last boot's
 * catch-up (src/core/search/wiring.ts catchUpPersonWords). Building a task's search document runs
 * its spelling pass; every boot (about 50 a day) rebuilt all 155 of them, a fifth of the server's
 * work in its first minute (2026-12-03 burst profiles). A file written while the server runs is
 * requeued by its own write (user-asks.ts prepareUserAskCapture).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

const role = vi.hoisted(() => ({ companion: false }));
vi.mock('../../src/constants.js', () => createMockConstants('walnut-person-words-catchup'));
vi.mock('../../src/core/server-role.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/server-role.js')>()),
  isCompanion: () => role.companion,
}));

import { WALNUT_HOME } from '../../src/constants.js';
import { PERSON_WORDS_SEEN_META_KEY, createPersonWordsCatchUp } from '../../src/core/search/wiring.js';
import type { SearchIndex } from '../../src/lib/hybrid-search/index.js';

const dir = () => path.join(WALNUT_HOME, 'user-asks');
const ids = ['task-aa-1111', 'task-bb-2222', 'task-cc-3333'];

/** The index's host meta, all the catch-up reads or writes of it. */
function fakeIndex(): SearchIndex & { meta: Map<string, string> } {
  const meta = new Map<string, string>();
  return {
    meta,
    readHostMeta: (k: string) => meta.get(k) ?? null,
    writeHostMeta: (k: string, v: string | null) => { if (v === null) meta.delete(k); else meta.set(k, v); },
  } as unknown as SearchIndex & { meta: Map<string, string> };
}

function setMtime(id: string, ms: number): void {
  const at = new Date(ms);
  fs.utimesSync(path.join(dir(), `${id}.json`), at, at);
}

/** One boot's catch-up; `syncAll` stands for the queue syncing every task it was handed. */
async function boot(index: SearchIndex, syncAll = true): Promise<string[]> {
  const catchUp = createPersonWordsCatchUp(index);
  const requeued: string[] = [];
  await catchUp.begin((id) => requeued.push(id));
  if (syncAll) catchUp.synced(requeued);
  return requeued;
}

beforeEach(async () => {
  role.companion = false;
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(dir(), { recursive: true });
  for (const id of ids) await fsp.writeFile(path.join(dir(), `${id}.json`), JSON.stringify({ taskId: id, asks: [] }));
});

describe('the boot catch-up of his words', () => {
  it('takes every file the first time and records when it began once they synced', async () => {
    const index = fakeIndex();
    const before = Date.now();
    expect((await boot(index)).sort()).toEqual([...ids].sort());
    const seen = Number(index.meta.get(PERSON_WORDS_SEEN_META_KEY));
    expect(seen).toBeLessThanOrEqual(before);
    expect(seen).toBeGreaterThan(before - 120_000);
  });

  it('a later boot takes only the files written since, and the one after none', async () => {
    const index = fakeIndex();
    const old = Date.now() - 3_600_000;
    for (const id of ids) setMtime(id, old);
    index.meta.set(PERSON_WORDS_SEEN_META_KEY, String(old + 60_000));
    setMtime('task-bb-2222', Date.now());
    expect(await boot(index)).toEqual(['task-bb-2222']);
    for (const id of ids) setMtime(id, old);
    expect(await boot(index)).toEqual([]);
  });

  it('records nothing until every task it requeued has synced, so a boot cut short is taken again', async () => {
    const index = fakeIndex();
    const catchUp = createPersonWordsCatchUp(index);
    const requeued: string[] = [];
    await catchUp.begin((id) => requeued.push(id));
    catchUp.synced(requeued.slice(0, 2));
    expect(index.meta.has(PERSON_WORDS_SEEN_META_KEY)).toBe(false);
    // The restart: the next boot takes them all again.
    expect(await boot(index)).toHaveLength(3);
    expect(index.meta.has(PERSON_WORDS_SEEN_META_KEY)).toBe(true);
  });

  it('a record it cannot read, cannot parse, or from a clock that ran ahead takes every file', async () => {
    const bad = fakeIndex();
    bad.meta.set(PERSON_WORDS_SEEN_META_KEY, 'not a time');
    expect(await boot(bad)).toHaveLength(3);
    const ahead = fakeIndex();
    ahead.meta.set(PERSON_WORDS_SEEN_META_KEY, String(Date.now() + 86_400_000));
    expect(await boot(ahead)).toHaveLength(3);
    const throwing = fakeIndex();
    throwing.readHostMeta = () => { throw new Error('SQLITE_BUSY'); };
    expect(await boot(throwing)).toHaveLength(3);
  });

  it('a companion takes nothing and records nothing', async () => {
    role.companion = true;
    const index = fakeIndex();
    expect(await boot(index)).toEqual([]);
    expect(index.meta.has(PERSON_WORDS_SEEN_META_KEY)).toBe(false);
  });
});
