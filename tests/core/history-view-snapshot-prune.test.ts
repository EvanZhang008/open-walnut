/**
 * The first-paint view store keeps what the user opens (src/core/history-view-snapshot.ts).
 *
 * 2026-11-16: the store held 600 views ranked by write time while the background refresher kept
 * 645 recent sessions current, so a burst of its writes pushed out a session opened a few hours
 * earlier, and that open waited 11 s for its host. Pinned here: an open touches its view, the
 * prune ranks by last use and bounds bytes as well as files, and the default room covers the
 * sessions of a week with a margin.
 *
 * 2026-12-10: the refresher's window on a remote host (30 days) held more sessions than the byte
 * budget views, so every start pruned 115 views and fetched the same 115 back. Pinned here: a
 * store just pruned has no room, and a prune followed by the refresher's pass, on the real store,
 * changes nothing the second time round.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME, HISTORY_CACHE_DIR } from '../../src/constants.js';
import {
  _resetHistoryViewsForTesting, flushHistoryViews, readHistoryView, saveHistoryView, beginHistoryViewRead,
  historyViewsRoom, pruneHistoryViews, readHistoryViewMeta, VIEW_MAX_BYTES, VIEW_MAX_FILES, VIEW_MAX_TOTAL_BYTES,
} from '../../src/core/history-view-snapshot.js';
import { HistoryReadyRefresher } from '../../src/core/history-ready-refresh.js';
import { HISTORY_READY_CAPABILITY } from '../../src/core/history-ready-view.js';
import type { SessionRecord } from '../../src/core/types.js';
import type { SessionHistoryMessage } from '../../src/core/session-history.js';

const viewsDir = path.join(HISTORY_CACHE_DIR as string, 'views');
const row = (text: string): SessionHistoryMessage => ({ role: 'assistant', text, timestamp: '', msgId: text }) as SessionHistoryMessage;
const file = (sid: string) => path.join(viewsDir, `${sid}.json`);
const ageBy = (sid: string, hours: number) => { const t = new Date(Date.now() - hours * 3600_000); fs.utimesSync(file(sid), t, t); };

async function keep(sid: string, text = `row of ${sid}`): Promise<void> {
  saveHistoryView(sid, { messages: [row(text)], total: 1 }, beginHistoryViewRead(sid));
  await flushHistoryViews();
}

beforeEach(async () => { await fsp.mkdir(WALNUT_HOME as string, { recursive: true }); _resetHistoryViewsForTesting(); });
afterEach(async () => { _resetHistoryViewsForTesting(); await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true }); });

describe('the view store keeps what the user opens', () => {
  it('a view opened after newer background writes outlives them at a prune', async () => {
    await keep('opened');
    ageBy('opened', 6);
    for (const sid of ['bg-1', 'bg-2', 'bg-3']) { await keep(sid); ageBy(sid, 1); }
    _resetHistoryViewsForTesting(); // a restart: memory is empty, the open reads the disk copy
    const aged = fs.statSync(file('opened')).mtimeMs;
    expect((await readHistoryView('opened'))?.messages).toHaveLength(1);
    // Touched: its last use moved off the six-hour-old stamp.
    await vi.waitFor(() => expect(fs.statSync(file('opened')).mtimeMs).toBeGreaterThan(aged));
    await pruneHistoryViews({ maxFiles: 2 });
    expect(fs.existsSync(file('opened'))).toBe(true);
    expect(fs.readdirSync(viewsDir).filter((n) => n.endsWith('.json')).length).toBe(2);
  });

  it('an open from memory touches the disk copy too, at most once per window', async () => {
    await keep('hot');
    ageBy('hot', 6);
    const aged = fs.statSync(file('hot')).mtimeMs;
    expect(await readHistoryView('hot')).not.toBeNull();
    await vi.waitFor(() => expect(fs.statSync(file('hot')).mtimeMs).toBeGreaterThan(aged));
    ageBy('hot', 6);
    await readHistoryView('hot');
    await new Promise((r) => setTimeout(r, 50));
    expect(Date.now() - fs.statSync(file('hot')).mtimeMs).toBeGreaterThan(5 * 3600_000);
  });

  it('the byte budget drops the least recently used views first', async () => {
    for (const [i, sid] of ['old', 'mid', 'new'].entries()) { await keep(sid, 'x'.repeat(10_000)); ageBy(sid, 3 - i); }
    const one = fs.statSync(file('new')).size;
    await pruneHistoryViews({ maxTotalBytes: one * 2 + 10 });
    expect(['old', 'mid', 'new'].map((sid) => fs.existsSync(file(sid)))).toEqual([false, true, true]);
    expect(fs.existsSync(path.join(viewsDir, 'old.meta'))).toBe(false);
  });

  it('a store pruned to its limits has no room: a writer of views nobody asked for adds none (2026-12-10)', async () => {
    for (const [i, sid] of ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'].entries()) { await keep(sid, 'x'.repeat(10_000)); ageBy(sid, 6 - i); }
    const one = fs.statSync(file('v1')).size;
    // The loop this guards: a prune drops views, a refresher that sees room writes them back, the next prune drops them again.
    for (const limits of [{ maxTotalBytes: one * 4 + 10 }, { maxFiles: 4 }]) {
      await pruneHistoryViews(limits);
      expect((await historyViewsRoom(limits)).views).toBe(0);
    }
    // Under its limits by more than the margin kept free, it has room, and says how old its least recently used view is.
    const room = await historyViewsRoom({ maxTotalBytes: 4 * VIEW_MAX_BYTES, maxFiles: 400 });
    expect(room.views).toBeGreaterThan(20);
    expect(Date.now() - room.oldestUsedMs!).toBeGreaterThan(2.9 * 3600_000);
    // One view's largest size under the budget is no room: a prune leaves less than that free.
    expect((await historyViewsRoom({ maxTotalBytes: 4 * one + VIEW_MAX_BYTES, maxFiles: 400 })).views).toBe(0);
  });

  it('a prune and then the refresher\'s pass, on the real store: what the prune dropped is not fetched back, round after round', async () => {
    const sids = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'];
    const keyOf = (sid: string) => `key-${sid}`;
    const fetchView = async (sid: string): Promise<void> => {
      saveHistoryView(sid, { messages: [row('x'.repeat(10_000))], total: 1, readyKey: keyOf(sid), origin: 'ready' }, beginHistoryViewRead(sid));
      await flushHistoryViews();
    };
    // Every session was last active two days ago, and its view last used hours ago, s1 the longest.
    const records = sids.map((sid) => ({ claudeSessionId: sid, host: 'remote-dev', cwd: '/w', lastActiveAt: new Date(Date.now() - 48 * 3600_000).toISOString() }) as SessionRecord);
    for (const [i, sid] of sids.entries()) { await fetchView(sid); ageBy(sid, sids.length - i); }
    const limits = { maxFiles: 5 };
    const fetched: string[] = [];
    const refresher = new HistoryReadyRefresher({
      startupDelayMs: 0, paceMs: 1,
      getRecord: async (sid) => records.find((r) => r.claudeSessionId === sid) ?? null,
      listRecentOnHost: async () => records,
      readMeta: readHistoryViewMeta,
      viewsRoom: () => historyViewsRoom(limits),
      fetch: async (record) => { fetched.push(record.claudeSessionId); await fetchView(record.claudeSessionId); },
      connectionFor: () => ({
        hasCapability: (c) => c === HISTORY_READY_CAPABILITY,
        send: async (_cmd, params) => ({ ok: true, keys: Object.fromEntries((params.items as Array<{ sid: string }>).map((i) => [i.sid, keyOf(i.sid)])) }),
      }),
      isAcpJournal: () => false,
      subscribeTurns: () => () => {},
      subscribeHosts: () => () => {},
      shedding: () => false,
      waitForOpens: async () => {},
    });
    refresher.start();
    try {
      const kept = () => fs.readdirSync(viewsDir).filter((n) => n.endsWith('.json')).sort();
      for (const round of [1, 2, 3]) {
        await pruneHistoryViews(limits);
        _resetHistoryViewsForTesting(); // a restart: what the store holds is what its files say
        const before = kept();
        expect(before, `round ${round}`).toEqual(['s4.json', 's5.json', 's6.json', 's7.json', 's8.json']);
        expect(await refresher.reconnectPass('remote-dev'), `round ${round}`).toBe(0);
        await vi.waitFor(() => expect(refresher._queueLength()).toBe(0));
        expect(kept(), `round ${round}`).toEqual(before);
      }
      expect(fetched).toEqual([]);
    } finally {
      refresher.stop();
    }
  });

  it('a view past the age limit holds no room, and a store with no folder is empty', async () => {
    expect(await historyViewsRoom({ maxFiles: 16 })).toEqual({ views: 15, oldestUsedMs: null });
    await keep('aged');
    ageBy('aged', 48);
    expect(await historyViewsRoom({ maxFiles: 16, maxAgeMs: 24 * 3600_000 })).toEqual({ views: 15, oldestUsedMs: null });
  });

  it('the default room covers a week of sessions, with margin (a longer window is fetched by room)', () => {
    // 645 sessions of the last week on the maintainer's Mac (2026-11-16), views averaging 426 KB.
    expect(VIEW_MAX_FILES).toBeGreaterThanOrEqual(4 * 645);
    expect(VIEW_MAX_TOTAL_BYTES).toBeGreaterThanOrEqual(2 * 645 * 426 * 1024);
  });
});
