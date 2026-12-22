/**
 * Tests for the browser-logger retained history ring (crash/bug report source).
 *
 * Contract under test:
 *   - getRecentEntries() retains entries across the ring cap (oldest dropped at 300).
 *   - Consecutive-duplicate dedup is visible via count.
 *   - Returned entries are clones — mutating them can't corrupt the live ring.
 *
 * Runs in node env: window is stubbed with the minimal surface initBrowserLogger
 * touches (addEventListener). location/navigator absences are handled by the
 * logger's own try/catch guards.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Minimal window stub BEFORE importing the module under test.
(globalThis as Record<string, unknown>).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};

// browser-logger imports wsClient (whose transitive `@/utils/log` alias isn't
// resolvable under the node vitest config) — stub the WS surface it touches.
vi.mock('../../web/src/api/ws', () => ({
  wsClient: { state: 'disconnected', sendRpc: () => Promise.resolve() },
}));

import {
  initBrowserLogger,
  destroyBrowserLogger,
  getRecentEntries,
  beaconFlush,
} from '../../web/src/utils/browser-logger';
import { beforeLogBeacon } from '../../web/src/utils/log-beacon-hooks';

describe('browser-logger history ring', () => {
  beforeEach(() => {
    initBrowserLogger();
  });

  afterEach(() => {
    destroyBrowserLogger();
  });

  it('retains recent entries and drops the oldest beyond the 300 cap', () => {
    for (let i = 0; i < 320; i++) {
      console.info(`history-entry-${i}`);
    }
    const entries = getRecentEntries();
    expect(entries.length).toBeLessThanOrEqual(300);
    const messages = entries.map((e) => e.message);
    expect(messages).toContain('history-entry-319'); // newest kept
    expect(messages).not.toContain('history-entry-0'); // oldest dropped
  });

  it('dedups consecutive identical messages with a visible count', () => {
    console.warn('dup-message');
    console.warn('dup-message');
    console.warn('dup-message');
    const entries = getRecentEntries();
    const dup = entries.find((e) => e.message === 'dup-message');
    expect(dup).toBeDefined();
    expect(dup!.count).toBe(3);
  });

  it('never folds a budget line into the one before: each slow key keeps its own causes', () => {
    console.info('[budget] key over budget', { ms: 61, key: 'char' });
    console.info('[budget] key over budget', { ms: 140, key: 'backspace' });
    const lines = getRecentEntries().filter((e) => e.message === '[budget] key over budget');
    expect(lines.map((e) => [e.args, e.count])).toEqual([['{"ms":61,"key":"char"}', undefined], ['{"ms":140,"key":"backspace"}', undefined]]);
  });

  it('a line written before the last beacon (a slow key still waiting for its frame report) goes in that beacon', async () => {
    const sent: Blob[] = [];
    vi.stubGlobal('navigator', { sendBeacon: (_url: string, body: Blob) => { sent.push(body); return true; } });
    const remove = beforeLogBeacon(() => console.info('[budget] key over budget', { ms: 90, key: 'char' }));
    try {
      beaconFlush();
      const bodies = await Promise.all(sent.map((b) => b.text()));
      expect(bodies.join('\n')).toContain('{\\"ms\\":90,\\"key\\":\\"char\\"}');
    } finally {
      // Taken away again, so no later beacon in this file writes it.
      remove();
      vi.unstubAllGlobals();
    }
  });

  it('returns clones — mutating a returned entry does not corrupt the ring', () => {
    console.error('immutable-check');
    const first = getRecentEntries().find((e) => e.message === 'immutable-check')!;
    first.message = 'TAMPERED';
    const second = getRecentEntries().find((e) => e.message === 'immutable-check');
    expect(second).toBeDefined();
  });
});
