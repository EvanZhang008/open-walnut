/**
 * A changed view appends its changed rows to `<id>.steps` beside the view file (src/core/history-view-snapshot.ts).
 *
 * 2026-12-22: a server start keeps the views of about a hundred sessions whose transcripts moved by a
 * few rows, more than the forty memory holds; each one memory let go was written whole, about 1.2 MB
 * for a few KB of new rows (80 to 136 MB in the ten minutes after five starts). Pinned here: that start
 * writes a small part of the views' size, the view read back is the one saved, an older Walnut still
 * reads the view file and is not told it is newer than it is, and what a crash cut short is left out.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME, HISTORY_CACHE_DIR } from '../../src/constants.js';
import {
  _resetHistoryViewsForTesting, deleteHistoryView, flushHistoryViews, pruneHistoryViews, readHistoryView, readHistoryViewMeta, saveHistoryView,
} from '../../src/core/history-view-snapshot.js';
import type { SessionHistoryMessage } from '../../src/core/session-history.js';
import { VM_PAGE_BYTES, _resetDiskWritesForTesting, diskWritesSince } from '../../src/core/observability/disk-writes.js';

const viewsDir = path.join(HISTORY_CACHE_DIR as string, 'views');
const at = (sid: string, ext: string) => path.join(viewsDir, `${sid}.${ext}`);
const row = (n: number, chars = 2_000): SessionHistoryMessage =>
  ({ role: n % 2 ? 'assistant' : 'user', text: `row ${n} `.padEnd(chars, 'x'), timestamp: '', msgId: `m${n}` }) as SessionHistoryMessage;
const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(from + i));
const bytesWritten = () => diskWritesSince().filter((r) => r.kind.startsWith('views/')).reduce((n, r) => n + r.bytes, 0);

let turn = 0;
const save = (sid: string, messages: SessionHistoryMessage[], readyKey?: string) =>
  saveHistoryView(sid, { messages, total: messages.length, windowed: true, ...(readyKey ? { readyKey, origin: 'ready' as const } : {}) }, { generation: 0, at: ++turn });
async function saved(sid: string, messages: SessionHistoryMessage[], readyKey?: string): Promise<void> {
  expect(save(sid, messages, readyKey)).toBe(true);
  await flushHistoryViews();
}
const restart = () => _resetHistoryViewsForTesting();
const baseRows = (sid: string) => (JSON.parse(fs.readFileSync(at(sid, 'json'), 'utf-8')) as { messages: SessionHistoryMessage[] }).messages;

beforeEach(async () => {
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true });
  restart();
  _resetDiskWritesForTesting();
  turn = 0;
});
afterEach(async () => {
  await flushHistoryViews();
  restart();
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true });
});

describe('a changed view appends what changed', () => {
  it('a start that keeps more views than memory holds writes their new rows, not the views', async () => {
    const SESSIONS = 100;
    for (let s = 0; s < SESSIONS; s++) save(`s${s}`, rows(0, 100));
    await flushHistoryViews();
    const whole = Array.from({ length: SESSIONS }, (_, s) => fs.statSync(at(`s${s}`, 'json')).size).reduce((a, b) => a + b, 0);
    restart();
    _resetDiskWritesForTesting();
    // Two rows leave at the top of the window, three come at its end.
    for (let s = 0; s < SESSIONS; s++) save(`s${s}`, rows(2, 103));
    await flushHistoryViews();
    expect(bytesWritten()).toBeGreaterThan(0);
    // One append each: the disk writes a memory page for it, 16 KB on Apple silicon and 4 KB elsewhere.
    expect(bytesWritten()).toBeLessThan(Math.max(whole * 0.06, SESSIONS * VM_PAGE_BYTES * 1.1));
    expect(bytesWritten()).toBeLessThan(whole * 0.1);
    restart();
    for (const s of [0, 50, 99]) expect((await readHistoryView(`s${s}`))?.messages).toEqual(rows(2, 103));
  });

  it('the view read back after many changed saves and a restart is the one saved, with its stamps', async () => {
    await saved('a', rows(0, 100), 'key 0');
    for (let n = 1; n <= 120; n++) {
      if (n % 25 === 0) restart();
      await saved('a', [...rows(n, 100 + n - 1), { ...row(100 + n - 1), text: `the last row at save ${n}` }], `key ${n}`);
    }
    restart();
    const view = await readHistoryView('a');
    expect(view?.messages).toHaveLength(100);
    expect(view?.messages.at(-1)?.text).toBe('the last row at save 120');
    expect(view?.messages[0]).toEqual(row(120));
    expect(view).toMatchObject({ readyKey: 'key 120', origin: 'ready', contentAt: turn, windowed: true, total: 100 });
    // The steps stay under the size of the view beside them.
    expect(fs.statSync(at('a', 'steps')).size).toBeLessThanOrEqual(fs.statSync(at('a', 'json')).size);
  });

  it('the same rows after a restart write no view and no step', async () => {
    await saved('a', rows(0, 100));
    await saved('a', rows(0, 102));
    restart();
    const [view, steps] = [fs.statSync(at('a', 'json')), fs.statSync(at('a', 'steps'))];
    await saved('a', rows(0, 102), 'key');
    expect([fs.statSync(at('a', 'json')).ino, fs.statSync(at('a', 'steps')).size]).toEqual([view.ino, steps.size]);
    restart();
    expect(await readHistoryView('a')).toMatchObject({ readyKey: 'key', contentAt: turn, messages: rows(0, 102) });
  });
});

describe('an older Walnut, and a crash', () => {
  it('an older Walnut reads the view file alone, and its meta gives no ready key for rows it cannot see', async () => {
    await saved('a', rows(0, 100), 'key 1');
    await saved('a', rows(0, 102), 'key 2');
    expect(baseRows('a')).toEqual(rows(0, 100));
    const st = fs.statSync(at('a', 'json'));
    const meta = JSON.parse(fs.readFileSync(at('a', 'meta'), 'utf-8')) as Record<string, unknown>;
    expect(meta.readyKey).toBeUndefined();
    expect(meta.view).not.toBe(`${st.ino}:${st.size}`);
    restart();
    expect((await readHistoryViewMeta('a'))?.readyKey).toBe('key 2');
  });

  it('a view an older Walnut wrote over it counts, with that one\'s meta, and the steps left beside it do not', async () => {
    await saved('a', rows(0, 100));
    await saved('a', rows(0, 102));
    restart();
    const { schema } = JSON.parse(fs.readFileSync(at('a', 'json'), 'utf-8')) as { schema: number };
    const older = JSON.stringify({ schema, messages: rows(0, 105), total: 105, windowed: true, contentAt: 50, savedAt: new Date().toISOString() });
    fs.writeFileSync(at('a', 'tmp'), older);
    fs.renameSync(at('a', 'tmp'), at('a', 'json'));
    const st = fs.statSync(at('a', 'json'));
    fs.writeFileSync(at('a', 'meta'), JSON.stringify({ savedAt: new Date(Date.now() + 1_000).toISOString(), readyKey: 'older', contentAt: 60, view: `${st.ino}:${st.size}` }));
    expect(await readHistoryView('a')).toMatchObject({ messages: rows(0, 105), readyKey: 'older', contentAt: 60 });
    turn = 100;
    await saved('a', rows(0, 107));
    restart();
    expect((await readHistoryView('a'))?.messages).toEqual(rows(0, 107));
  });

  it('a view of an older schema is written whole, with today\'s schema', async () => {
    await saved('a', rows(0, 100));
    const today = (JSON.parse(fs.readFileSync(at('a', 'json'), 'utf-8')) as { schema: number }).schema;
    fs.writeFileSync(at('a', 'json'), fs.readFileSync(at('a', 'json'), 'utf-8').replace(`"schema":${today}`, `"schema":${today - 1}`));
    restart();
    await saved('a', rows(0, 102));
    expect(JSON.parse(fs.readFileSync(at('a', 'json'), 'utf-8'))).toMatchObject({ schema: today, messages: rows(0, 102) });
    expect(fs.existsSync(at('a', 'steps'))).toBe(false);
  });

  it('in a copied home the steps do not count, and neither does their ready key', async () => {
    await saved('a', rows(0, 100), 'key 1');
    await saved('a', rows(0, 102), 'key 2');
    restart();
    expect((await readHistoryViewMeta('a'))?.readyKey).toBe('key 2');
    // The same bytes in a new file, as a copy makes them.
    fs.copyFileSync(at('a', 'json'), at('a', 'copy'));
    fs.renameSync(at('a', 'copy'), at('a', 'json'));
    const meta = await readHistoryViewMeta('a');
    expect(meta).not.toBeNull();
    expect(meta?.readyKey).toBeUndefined();
    expect((await readHistoryView('a'))?.messages).toEqual(rows(0, 100));
  });

  it('a read begun before a rewind does not keep the rows it cut', async () => {
    await saved('a', rows(0, 100));
    restart();
    const early = readHistoryView('a');
    await deleteHistoryView('a');
    expect(await early).toBeNull();
    expect(await readHistoryView('a')).toBeNull();
  });

  it('a step a crash cut short is left out: the rows before it are read, and the next save is whole', async () => {
    await saved('a', rows(0, 100));
    await saved('a', rows(0, 102));
    await saved('a', rows(0, 104));
    const steps = fs.readFileSync(at('a', 'steps'));
    fs.writeFileSync(at('a', 'steps'), steps.subarray(0, steps.length - 500));
    restart();
    expect((await readHistoryView('a'))?.messages).toEqual(rows(0, 102));
    await saved('a', rows(0, 106));
    expect(fs.existsSync(at('a', 'steps'))).toBe(false);
    restart();
    expect((await readHistoryView('a'))?.messages).toEqual(rows(0, 106));
  });

  it('a rewind and a prune take the steps with the view', async () => {
    for (const sid of ['a', 'b']) { await saved(sid, rows(0, 100)); await saved(sid, rows(0, 102)); }
    await deleteHistoryView('a');
    expect(fs.readdirSync(viewsDir).filter((f) => f.startsWith('a.'))).toEqual([]);
    fs.writeFileSync(at('gone', 'steps'), 'left behind');
    expect(await pruneHistoryViews({ maxFiles: 0 })).toBe(1);
    expect(fs.readdirSync(viewsDir)).toEqual([]);
  });
});
