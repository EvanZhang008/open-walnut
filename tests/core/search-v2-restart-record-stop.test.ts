/**
 * A stop leaves the vector pass's restart record even when the server cuts the stop off
 * (src/core/search/wiring.ts saveVectorPassSnapshot, stop()).
 *
 * The server gives the search index's stop 2.5 s (src/web/server.ts shutdownStep 'search index')
 * and goes on without it. The record used to be written at the END of the stop, after the task and
 * session queues' last syncs, which can take longer; an overrun left no record, and the next start
 * walked the whole table (a full pass, with no floor) instead of the tail. Now the stop writes it
 * first, and every write after that (a queue's last sync) writes it again with its doc in it.
 *
 * End to end through the real index singleton and the real wiring: the semantic lane is opted in
 * and the embed worker the wiring finds is a stand-in file (never started: the backfill is
 * scripted), so the wiring treats this as a server with a model, the only kind that keeps a record.
 * The queues' stop is held open the way a slow last sync holds it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const held = vi.hoisted(() => ({ on: false, entered: 0, release: [] as Array<() => void> }));

vi.mock('../../src/core/search/incremental-queue.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/core/search/incremental-queue.js')>();
  return {
    ...mod,
    createIncrementalQueue: (options: Parameters<typeof mod.createIncrementalQueue>[0]) => {
      const queue = mod.createIncrementalQueue(options);
      return {
        ...queue,
        // A last sync still running: the stop waits for it.
        stop: async () => {
          if (held.on) {
            held.entered++;
            await new Promise<void>((resolve) => { held.release.push(resolve); });
          }
          await queue.stop();
        },
      };
    },
  };
});

import { EventBus } from '../../src/core/event-bus.js';
import { _resetMemoryPressureForTest } from '../../src/core/memory-pressure.js';
import {
  getSearchV2Index, resetSearchV2IndexForTests, startSearchV2Wiring, takeVectorPassSnapshot, upsertSearchV2File,
  type SearchV2Wiring,
} from '../../src/core/search/wiring.js';
import { log } from '../../src/logging/index.js';
import { pumpFakeTimers } from '../helpers/fake-timer-pump.js';

const FIXTURE = new URL('../lib/fixtures/busy-embed-worker.cjs', import.meta.url).pathname;
const saved = { semantic: process.env.WALNUT_SEARCH_V2_SEMANTIC, model: process.env.WALNUT_SEARCH_V2_EMBED_MODEL, argv1: process.argv[1] };
const RECORD_META = ['walnut', 'vec-pass', 'v1'].join('.'); // wiring.ts VEC_PASS_META_KEY

let dir = '';

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-record-stop-'));
  const worker = path.join(dir, 'lib', 'hybrid-search', 'embed-worker.js');
  fs.mkdirSync(path.dirname(worker), { recursive: true });
  fs.copyFileSync(FIXTURE, worker);
  process.argv[1] = path.join(dir, 'cli.js');
  process.env.WALNUT_SEARCH_V2_SEMANTIC = '1';
  process.env.WALNUT_SEARCH_V2_EMBED_MODEL = 'e5-small';
  resetSearchV2IndexForTests();
});

afterAll(() => {
  process.argv[1] = saved.argv1;
  if (saved.semantic === undefined) delete process.env.WALNUT_SEARCH_V2_SEMANTIC;
  else process.env.WALNUT_SEARCH_V2_SEMANTIC = saved.semantic;
  if (saved.model === undefined) delete process.env.WALNUT_SEARCH_V2_EMBED_MODEL;
  else process.env.WALNUT_SEARCH_V2_EMBED_MODEL = saved.model;
  resetSearchV2IndexForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

let wiring: SearchV2Wiring | null = null;
const infos: Array<[string, Record<string, unknown> | undefined]> = [];

beforeEach(() => {
  resetSearchV2IndexForTests();
  _resetMemoryPressureForTest();
  held.on = false;
  held.entered = 0;
  infos.length = 0;
  vi.spyOn(log.memory, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { infos.push([msg, data]); }) as never);
  vi.spyOn(log.memory, 'warn').mockImplementation(() => {});
  vi.spyOn(log.memory, 'debug').mockImplementation(() => {});
});

afterEach(async () => {
  held.on = false;
  for (const release of held.release.splice(0)) release();
  await wiring?.stop();
  wiring = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetSearchV2IndexForTests();
});

const realTurns = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

describe('a stop the server cuts off still hands the floor on', () => {
  it('the record is there while the last syncs run, and a write in them is in it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const index = getSearchV2Index();
    // Every call drains: the first pass (full, the index started empty) drains and earns a floor.
    vi.spyOn(index, 'backfillVectors').mockResolvedValue({ embedded: 0, drained: true, cursor: null, scanned: 1 });
    vi.spyOn(index, 'releasePassageWorker').mockResolvedValue(true);
    vi.spyOn(index, 'stopEmbedder').mockResolvedValue(undefined);
    wiring = startSearchV2Wiring(new EventBus());
    await pumpFakeTimers(() => infos.some(([m]) => m === 'search-v2 vector backfill drained'), 1_000_000);
    expect(infos.some(([m]) => m === 'search-v2 vector backfill drained')).toBe(true);
    vi.useRealTimers();

    held.on = true;
    const stopping = wiring.stop();
    wiring = null;
    for (let i = 0; i < 200 && held.entered === 0; i++) await realTurns(1);
    expect(held.entered).toBeGreaterThan(0);

    // The stop is waiting on the queues: the record is written already.
    const raw = index.readHostMeta(RECORD_META);
    expect(raw).not.toBeNull();
    const first = JSON.parse(raw!) as { floor: number | null; low: number | null };
    expect(typeof first.floor).toBe('number');

    // A last sync writes a doc whose timestamp is below the floor (a file with an old mtime): the
    // record is written again with it, so the next start still embeds it.
    const file = path.join(dir, 'restored-note.md');
    fs.writeFileSync(file, '# Restored\n\nA note restored with its old mtime.\n');
    const old = new Date(Date.now() - 2 * 86_400_000);
    fs.utimesSync(file, old, old);
    await upsertSearchV2File('memory', file);
    const doc = index.getDoc('memory', file);
    expect(doc).not.toBeNull();
    const second = JSON.parse(index.readHostMeta(RECORD_META)!) as { floor: number | null; low: number | null };
    expect(second.floor).toBe(first.floor);
    expect(second.low).toBe(doc!.updatedAt);

    for (const release of held.release.splice(0)) release();
    held.on = false;
    await stopping;

    // The next start takes it.
    const snap = takeVectorPassSnapshot(index);
    expect(snap).toMatchObject({ floor: first.floor, low: doc!.updatedAt });
  }, 60_000);
});
