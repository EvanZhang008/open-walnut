/**
 * What a task:updated costs search.sqlite, through the real wiring (src/core/search/wiring.ts task
 * queue, build.ts taskDocForIndex, the index's writer and its stored typos), measured in WAL bytes
 * on a made-up home at real size: 3,000 tasks, 300 of them open with descriptions, summaries and
 * notes of an open task's length (medians 1,000, 500 and 7,000 chars), his words in 150 of their
 * chats (person words, about 3 KB each, a typo in about 200 words).
 *
 * Why (2026-12-19): about 39,500 task:updated a day on the maintainer's Mac, and search.sqlite its
 * largest writer. Most of them (user status, status reports, session touches, phases) are raw writes
 * of fields no search reads: their document is the same and writes nothing. One kind did write: a
 * task he wrote in, updated more than an hour after its spelling verdicts were judged, looked every
 * word of his up again and wrote all their rows back unchanged (74 rows, 124 KB of WAL a task).
 * A verdict that comes out the same is no longer written (stored-typos.ts STORED_FIX_RESAVE_MS).
 *
 * Measured here (keyword only, no vectors): a write that only moves updated_at (any updateTask; the
 * recency score and the hits' time read it) about 30 KB; a changed title, summary or note 140 to
 * 190 KB, nearly all of it the task's full-text row.
 *
 * The guards:
 *   - N updates that change nothing a search reads write no byte to the index, the spelling hour
 *     passed or not, and the index's counters call them `same`;
 *   - one update that moves only updated_at writes at most TOUCH_MAX_BYTES, counted `touched`;
 *   - one changed searchable field writes at most CHANGED_FIELD_MAX_BYTES, counted `changed`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-search-task-writes'));

import { bus, EventNames } from '../../src/core/event-bus.js';
import { WALNUT_HOME } from '../../src/constants.js';
import { addTasksBulk, listTasks, touchLastSessionUpdate, updateTask, updateTaskRaw } from '../../src/core/task-manager.js';
import { _resetSpellingRetriesForTesting } from '../../src/core/search/build.js';
import { _ageSpellingForTesting, _vocabReadsForTesting } from '../../src/lib/hybrid-search/stored-typos.js';
import { getSearchV2Index, resetSearchV2IndexForTests, searchV2IndexPath, searchWritesSince, startSearchV2Wiring, type SearchV2Wiring } from '../../src/core/search/wiring.js';
import type { Task } from '../../src/core/types.js';

/** A write that moves only the doc's updated_at (five index pages), on average. Measured ~30 KB. */
const TOUCH_MAX_BYTES = 40 * 1024;
/** A changed title, summary or note of an open task, on average. Measured 140 to 190 KB. */
const CHANGED_FIELD_MAX_BYTES = 240 * 1024;

function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 0x1_0000_0000; };
}
const next = generator(20261219);
const VOCAB = Array.from({ length: 12_000 }, (_, i) => {
  let w = '';
  for (let n = 3 + (i % 8); n > 0; n--) w += 'abcdefghijklmnopqrstuvwxyz'[Math.floor(next() * 26)];
  return w;
});
const word = () => {
  const w = VOCAB[Math.floor(next() ** 3 * VOCAB.length)]!;
  // About one word in 200 mistyped (two letters swapped).
  if (w.length > 5 && next() < 0.005) { const i = 1 + Math.floor(next() * (w.length - 3)); return w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2); }
  return w;
};
const text = (chars: number) => { let out = ''; while (out.length < chars) out += word() + (next() < 0.08 ? '.\n' : ' '); return out; };
const spread = (median: number) => Math.max(20, Math.round(median * Math.exp((next() - 0.5) * 2.4)));

const TASKS = 3_000;
const OPEN = 300;
const WITH_WORDS = 150;
const N = 20;
let wiring: SearchV2Wiring;
let wal = '';
/** The open tasks: the first WITH_WORDS hold his words. */
let open: string[] = [];

const taskCounts = () => getSearchV2Index().writeCounts().kinds.task ?? { changed: 0, touched: 0, same: 0, removed: 0 };
const taskTotal = () => { const c = taskCounts(); return c.changed + c.touched + c.same + c.removed; };
/** At least `n` task writes since `from`, then none for longer than the queue's debounce (2 s): every sync it set off is done. */
async function waitTaskWrites(n: number, from: number): Promise<void> {
  // Generous: each of his texts past its hour is looked up again on a worker, seconds a text on a loaded host.
  const deadline = performance.now() + 400_000;
  while (taskTotal() < from + n && performance.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  expect(taskTotal()).toBeGreaterThanOrEqual(from + n);
  for (let seen = -1; seen !== taskTotal() && performance.now() < deadline;) {
    seen = taskTotal();
    await new Promise((r) => setTimeout(r, 2_500));
  }
}

/** Bytes of the WAL's live frames (the header's salts): what was written since it last restarted. */
function walBytes(): number {
  if (!fs.existsSync(wal)) return 0;
  const buf = fs.readFileSync(wal);
  if (buf.length < 32) return 0;
  const pageSize = buf.readUInt32BE(8);
  const s1 = buf.readUInt32BE(16), s2 = buf.readUInt32BE(20);
  let frames = 0;
  for (let at = 32; at + 24 + pageSize <= buf.length; at += 24 + pageSize) {
    if (buf.readUInt32BE(at + 8) !== s1 || buf.readUInt32BE(at + 12) !== s2) break;
    frames++;
  }
  return frames * (pageSize + 24);
}

/** `act` on each of `ids`, its syncs waited for: the WAL bytes and the counters they moved. */
async function measure(ids: readonly string[], act: (id: string, k: number) => Promise<unknown>) {
  const index = getSearchV2Index();
  // A reader holding the WAL (a spelling lookup's worker) keeps it from emptying: a moment later it does.
  for (let i = 0; i < 50; i++) {
    index.db.pragma('wal_checkpoint(TRUNCATE)');
    if (walBytes() === 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  expect(walBytes()).toBe(0);
  const was = { ...taskCounts() };
  const rows = index.writeCounts().spellingRows;
  const from = taskTotal();
  for (const [k, id] of ids.entries()) await act(id, k);
  await waitTaskWrites(ids.length, from);
  const now = taskCounts();
  return {
    bytes: walBytes(),
    changed: now.changed - was.changed, touched: now.touched - was.touched, same: now.same - was.same,
    spellingRows: index.writeCounts().spellingRows - rows,
  };
}

/** Every task that holds his words synced again until a pass judges no new word: his texts are judged whole. */
async function settleSpelling(): Promise<void> {
  for (let pass = 0; pass < 8; pass++) {
    const rows = getSearchV2Index().writeCounts().spellingRows;
    const from = taskTotal();
    const tasks = (await listTasks()).filter((t) => open.slice(0, WITH_WORDS).includes(t.id));
    for (const task of tasks) bus.emit(EventNames.TASK_UPDATED, { task }, ['*'], { source: 'test' });
    await waitTaskWrites(tasks.length, from);
    if (getSearchV2Index().writeCounts().spellingRows === rows) break;
  }
  _resetSpellingRetriesForTesting();
}

const userStatus = (id: string, k: number) => updateTaskRaw(id, { user_status: { state: k % 2 ? 'working' : 'needs_you' } } as never, { emitEvent: true, source: 'user-status' });

beforeAll(async () => {
  process.env.WALNUT_SEARCH_V2_SEMANTIC = '0';
  const now = Date.now();
  const rows: Array<Omit<Task, 'id'>> = [];
  for (let i = 0; i < TASKS; i++) {
    const isOpen = i < OPEN;
    rows.push({
      title: text(52).trim(),
      project: `proj-${i % 30}`,
      status: isOpen ? 'in_progress' : 'done',
      phase: isOpen ? 'IN_PROGRESS' : 'COMPLETE',
      priority: 'none',
      source: 'local',
      session_ids: [],
      description: text(spread(isOpen ? 1_000 : 300)),
      summary: text(spread(isOpen ? 500 : 300)),
      note: text(spread(isOpen ? 7_000 : 1_000)),
      created_at: new Date(now - (TASKS - i) * 3_600_000).toISOString(),
      updated_at: new Date(now - (TASKS - i) * 60_000).toISOString(),
    } as unknown as Omit<Task, 'id'>);
  }
  for (let i = 0; i < rows.length; i += 500) await addTasksBulk(rows.slice(i, i + 500) as never);
  open = (await listTasks()).filter((t) => t.phase !== 'COMPLETE').map((t) => t.id).slice(0, OPEN);
  expect(open.length).toBe(OPEN);
  const asksDir = path.join(WALNUT_HOME, 'user-asks');
  fs.mkdirSync(asksDir, { recursive: true });
  for (const id of open.slice(0, WITH_WORDS)) {
    const asks = Array.from({ length: 8 }, (_, k) => ({ id: `a-${k}`, at: new Date(now - k * 60_000).toISOString(), text: text(spread(400)), state: 'closed', via: 'chat' }));
    fs.writeFileSync(path.join(asksDir, `${id}.json`), JSON.stringify({ version: 1, taskId: id, asks }));
  }
  wiring = startSearchV2Wiring(bus, { taskMinIntervalMs: 0, firstPassDelayMs: null });
  await wiring.firstPass();
  // The requeue after the build: every task with his words, its spelling now against the whole vocabulary.
  await waitTaskWrites(WITH_WORDS, 0);
  await settleSpelling();
  wal = `${searchV2IndexPath()}-wal`;
  getSearchV2Index().db.pragma('wal_autocheckpoint = 0');
  searchWritesSince();
}, 600_000);

afterAll(async () => {
  await wiring?.stop();
  delete process.env.WALNUT_SEARCH_V2_SEMANTIC;
  resetSearchV2IndexForTests();
});

describe('a task:updated, at real size', () => {
  it('that changes nothing a search reads writes no byte to the index, the spelling hour passed or not', async () => {
    const withWords = open.slice(0, N);
    const without = open.slice(WITH_WORDS, WITH_WORDS + N);
    let syncs = 0;
    const kinds: Array<[string, readonly string[], (id: string, k: number) => Promise<unknown>]> = [
      ['user status, his words', withWords, userStatus],
      ['user status', without, userStatus],
      ['status report', withWords, (id, k) => updateTaskRaw(id, { status_report: { state: 'working', text: `step ${k}`, at: new Date().toISOString() } } as never, { emitEvent: true, source: 'status-report' })],
      ['session touch', withWords, (id) => touchLastSessionUpdate(id)],
      ['phase', without, (id) => updateTaskRaw(id, { phase: 'NEED_ACTION' } as never, { emitEvent: true, source: 'internal' })],
    ];
    for (const [label, ids, act] of kinds) {
      const got = await measure(ids, act);
      console.log(`[writes] ${label}: ${JSON.stringify(got)}`);
      // (A raw write can set off another sync of its task, such as a phase's: more `same`, still nothing written.)
      expect({ label, ...got, same: got.same >= ids.length }).toEqual({ label, bytes: 0, changed: 0, touched: 0, same: true, spellingRows: 0 });
      syncs += got.same;
    }
    // Three hours on for the verdicts (not the clock: the queue's retry times read it): past their
    // hour every word of his is looked up again, and none is written back.
    _ageSpellingForTesting(getSearchV2Index().db, 3 * 3_600_000);
    const reads = _vocabReadsForTesting();
    // (The other status than the first step's: a raw write that changes nothing emits nothing.)
    const later = await measure(withWords, (id, k) => userStatus(id, k + 1));
    console.log(`[writes] past the hour: ${JSON.stringify(later)}, vocabulary reads ${_vocabReadsForTesting() - reads}`);
    // Looked up again for real: a failed read writes nothing too, and would prove nothing.
    expect(_vocabReadsForTesting()).toBeGreaterThan(reads);
    expect({ ...later, same: later.same >= N }).toEqual({ bytes: 0, changed: 0, touched: 0, same: true, spellingRows: 0 });
    syncs += later.same;
    // The memory sample names them by kind, changed/touched/same/removed (a sync that ran between two
    // steps is in it too), and no spelling row.
    const note = /^task=0\/0\/(\d+)\/0$/.exec(searchWritesSince());
    expect(Number(note?.[1])).toBeGreaterThanOrEqual(syncs);
  }, 900_000);

  it('that moves only updated_at writes at most the touch bound', async () => {
    const got = await measure(open.slice(WITH_WORDS + N, WITH_WORDS + 2 * N), (id, k) => updateTask(id, { priority: k % 2 ? 'high' : 'low' } as never));
    console.log(`[writes] updated_at only: ${JSON.stringify(got)}`);
    expect({ changed: got.changed, touched: got.touched, spellingRows: got.spellingRows }).toEqual({ changed: 0, touched: N, spellingRows: 0 });
    expect(got.bytes / N).toBeGreaterThan(0);
    expect(got.bytes / N).toBeLessThanOrEqual(TOUCH_MAX_BYTES);
  }, 300_000);

  it('with one changed field writes at most the changed-field bound', async () => {
    const ids = open.slice(WITH_WORDS + 2 * N, WITH_WORDS + 3 * N);
    for (const [label, patch] of [['summary', () => ({ summary: text(spread(500)) })], ['title', () => ({ title: text(52).trim() })]] as const) {
      const got = await measure(ids, (id) => updateTaskRaw(id, patch() as never, { emitEvent: true, source: 'api' }));
      console.log(`[writes] ${label}: ${JSON.stringify(got)}`);
      expect({ label, changed: got.changed }).toEqual({ label, changed: N });
      expect(got.bytes / N).toBeLessThanOrEqual(CHANGED_FIELD_MAX_BYTES);
    }
  }, 300_000);
});
