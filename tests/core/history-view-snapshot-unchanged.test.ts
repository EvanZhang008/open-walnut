/**
 * A save of the rows a view file already holds writes no view (src/core/history-view-snapshot.ts).
 *
 * 2026-12-09: the live server wrote 89 GiB to disk in a day. These first-paint views were 118 MiB
 * of every 10 minutes in 181 writes: a 1 to 2 MB file written again for each answer of the history
 * route, an empty delta too, because `savedAt` and `contentAt` differ on every save. Pinned here:
 * the same rows move only the small `.meta`, the guards that read it (older content never replaces
 * newer, the refresher's ready key) still hold, and a view read from disk carries its `.meta`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME, HISTORY_CACHE_DIR } from '../../src/constants.js';
import {
  _resetHistoryViewsForTesting, flushHistoryViews, readHistoryView, readHistoryViewMeta, saveHistoryView,
  deleteHistoryView, pruneHistoryViews,
} from '../../src/core/history-view-snapshot.js';
import type { SessionHistoryMessage } from '../../src/core/session-history.js';

const viewsDir = path.join(HISTORY_CACHE_DIR as string, 'views');
const row = (text: string): SessionHistoryMessage => ({ role: 'assistant', text, timestamp: '', msgId: text }) as SessionHistoryMessage;
const file = (sid: string) => path.join(viewsDir, `${sid}.json`);
/** A rewrite is a rename: a new inode. */
const inode = (sid: string) => fs.statSync(file(sid)).ino;
const onDisk = (sid: string) => JSON.parse(fs.readFileSync(file(sid), 'utf-8')) as Record<string, unknown>;
const meta = (sid: string) => JSON.parse(fs.readFileSync(path.join(viewsDir, `${sid}.meta`), 'utf-8')) as { savedAt: string; contentAt?: number; readyKey?: string };

async function save(sid: string, texts: string[], at: number, ready?: string): Promise<boolean> {
  const took = saveHistoryView(sid, {
    messages: texts.map(row), total: texts.length, ...(ready ? { readyKey: ready, origin: 'ready' as const } : {}),
  }, { generation: 0, at });
  await flushHistoryViews();
  return took;
}

beforeEach(async () => { await fsp.mkdir(WALNUT_HOME as string, { recursive: true }); _resetHistoryViewsForTesting(); });
afterEach(async () => { _resetHistoryViewsForTesting(); await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true }); });

/** Until the clock reads past `ms`: a stamp taken after it is a later one. */
const clockPast = (ms: number) => vi.waitFor(() => { if (Date.now() <= ms) throw new Error('the same millisecond') }, { interval: 1 });

describe('a view whose rows the file already holds', () => {
  it('is not written again: only its .meta moves', async () => {
    await save('s1', ['a', 'b'], 1_000);
    const first = inode('s1');
    const firstSavedAt = meta('s1').savedAt;
    await clockPast(Date.parse(firstSavedAt));
    expect(await save('s1', ['a', 'b'], 2_000)).toBe(true);
    expect(await save('s1', ['a', 'b'], 3_000)).toBe(true);
    expect(inode('s1')).toBe(first);
    expect(onDisk('s1').contentAt).toBe(1_000);
    expect(meta('s1').contentAt).toBe(3_000);
    expect(meta('s1').savedAt > firstSavedAt).toBe(true);
  });

  it('after a restart the first save of the rows the file holds writes no view: the file is read instead', async () => {
    await save('s1', ['a', 'b'], 1_000);
    const first = inode('s1');
    // A new process: nothing remembered of what was written.
    _resetHistoryViewsForTesting();
    expect(await save('s1', ['a', 'b'], 2_000)).toBe(true);
    expect(inode('s1')).toBe(first);
    expect(meta('s1').contentAt).toBe(2_000);
    expect((await readHistoryView('s1'))?.contentAt).toBe(2_000);
    // Other rows after a restart are written.
    _resetHistoryViewsForTesting();
    expect(await save('s1', ['a', 'b', 'c'], 3_000)).toBe(true);
    expect(inode('s1')).not.toBe(first);
    expect((onDisk('s1').messages as unknown[]).length).toBe(3);
  });

  it('after a restart a file whose text only begins like the new view is never taken for it', async () => {
    await save('s1', ['a', 'b'], 1_000);
    const first = inode('s1');
    _resetHistoryViewsForTesting();
    // The same rows with another total: the `.meta` says it (history-view-tail.ts).
    saveHistoryView('s1', { messages: ['a', 'b'].map(row), total: 9 }, { generation: 0, at: 2_000 });
    await flushHistoryViews();
    expect(inode('s1')).toBe(first);
    _resetHistoryViewsForTesting();
    expect((await readHistoryView('s1'))?.total).toBe(9);
    // The same rows as a window of the conversation: the file's text differs past the messages.
    saveHistoryView('s1', { messages: ['a', 'b'].map(row), total: 9, windowed: true }, { generation: 0, at: 3_000 });
    await flushHistoryViews();
    expect(inode('s1')).not.toBe(first);
    expect(onDisk('s1')).toMatchObject({ total: 9, windowed: true });
  });

  it('new rows are written', async () => {
    await save('s1', ['a', 'b'], 1_000);
    const first = inode('s1');
    await save('s1', ['a', 'b', 'c'], 2_000);
    expect(inode('s1')).not.toBe(first);
    expect((onDisk('s1').messages as unknown[]).length).toBe(3);
    expect(onDisk('s1').contentAt).toBe(2_000);
    expect(onDisk('s1').savedAt).toBe(meta('s1').savedAt);
  });

  it('the file parses to the view an older reader expects, its fields whole', async () => {
    await save('s1', ['a'], 1_000, 'key-1');
    const view = onDisk('s1');
    expect(view).toMatchObject({ total: 1, readyKey: 'key-1', origin: 'ready', contentAt: 1_000 });
    expect(typeof view.schema).toBe('number');
    expect(typeof view.savedAt).toBe('string');
    expect(view.messages).toEqual([row('a')]);
  });

  it('a late answer with older content is still dropped after saves that moved only the .meta, across a restart', async () => {
    await save('s1', ['a', 'b'], 1_000);
    await save('s1', ['a', 'b'], 5_000);
    _resetHistoryViewsForTesting(); // a restart: only the files are left
    // A read that began at 3 s, before the rows were last confirmed at 5 s.
    await save('s1', ['a'], 3_000);
    expect((onDisk('s1').messages as unknown[]).length).toBe(2);
    expect(meta('s1').contentAt).toBe(5_000);
  });

  it('a view read from disk carries what its .meta says now', async () => {
    await save('s1', ['a', 'b'], 1_000, 'key-1');
    // The history route serves the same rows: its view has no ready key.
    await save('s1', ['a', 'b'], 2_000);
    expect(onDisk('s1').readyKey).toBe('key-1');
    _resetHistoryViewsForTesting();
    const view = await readHistoryView('s1');
    expect(view?.contentAt).toBe(2_000);
    expect(view?.readyKey).toBeUndefined();
    expect(view?.origin).toBeUndefined();
    expect(view?.savedAt).toBe(meta('s1').savedAt);
    expect((await readHistoryViewMeta('s1'))?.readyKey).toBeUndefined();
    // And the other way: the daemon's view of the same rows gives the key back.
    await save('s1', ['a', 'b'], 3_000, 'key-2');
    _resetHistoryViewsForTesting();
    expect(await readHistoryView('s1')).toMatchObject({ readyKey: 'key-2', origin: 'ready', contentAt: 3_000 });
  });

  it('a view with no .meta, or an older one, is read as the file says', async () => {
    await save('s1', ['a'], 1_000, 'key-1');
    fs.rmSync(path.join(viewsDir, 's1.meta'));
    _resetHistoryViewsForTesting();
    expect(await readHistoryView('s1')).toMatchObject({ readyKey: 'key-1', contentAt: 1_000 });
    fs.writeFileSync(path.join(viewsDir, 's1.meta'), JSON.stringify({ savedAt: '2000-01-01T00:00:00.000Z', contentAt: 1 }));
    _resetHistoryViewsForTesting();
    expect(await readHistoryView('s1')).toMatchObject({ readyKey: 'key-1', contentAt: 1_000 });
  });

  it('a view that is gone is written again: after a rewind, a prune, or a file someone removed', async () => {
    await save('s1', ['a'], 1_000);
    await deleteHistoryView('s1');
    expect(saveHistoryView('s1', { messages: [row('a')], total: 1 }, { generation: 1, at: 2_000 })).toBe(true);
    await flushHistoryViews();
    expect(fs.existsSync(file('s1'))).toBe(true);

    await save('s2', ['a'], 1_000);
    await pruneHistoryViews({ maxFiles: 0 });
    expect(fs.existsSync(file('s2'))).toBe(false);
    await save('s2', ['a'], 2_000);
    expect(fs.existsSync(file('s2'))).toBe(true);
  });

  it('a file another writer replaced is written again', async () => {
    await save('s1', ['a'], 1_000);
    const theirs = `${file('s1')}.other`;
    fs.writeFileSync(theirs, fs.readFileSync(file('s1'), 'utf-8').replace('"a"', '"z"'));
    fs.renameSync(theirs, file('s1'));
    await save('s1', ['a'], 2_000);
    expect(onDisk('s1').messages).toEqual([row('a')]);
  });

  it('a save of the same rows counts as a use: the view is the last to go at a prune', async () => {
    await save('old', ['a'], 1_000);
    const past = new Date(Date.now() - 6 * 3600_000);
    fs.utimesSync(file('old'), past, past);
    await save('newer', ['b'], 1_000);
    const hour = new Date(Date.now() - 3600_000);
    fs.utimesSync(file('newer'), hour, hour);
    await save('old', ['a'], 2_000);
    await pruneHistoryViews({ maxFiles: 1 });
    expect(fs.existsSync(file('old'))).toBe(true);
    expect(fs.existsSync(file('newer'))).toBe(false);
  });
});
