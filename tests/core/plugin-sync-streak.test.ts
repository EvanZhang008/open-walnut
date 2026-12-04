/**
 * A failure nobody can fix (the network never answered) is `unreachable` whether or not
 * the plugin tagged it, and an outage's start survives a restart.
 *
 * 2026-12-02: socket hang-ups and ENOTFOUND for six minutes became a Walnut Health error
 * after five ticks; the in-tree To-Do plugin's Graph transport errors carry only `code`.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  NETWORK_FAILURE_CODES, isNetworkShapedFailure, syncFailureKindOf,
  readStreakStarts, writeStreakStarts, flushStreakStarts, _setStreakFileForTesting,
} from '../../src/core/plugin-sync-streak.js';
import {
  recordSyncFailure, recordSyncSuccess, restoreSyncStreaks, getSyncHealth, _resetSyncHealthForTesting,
} from '../../src/core/plugin-sync-health.js';

let file: string;
beforeEach(async () => {
  _resetSyncHealthForTesting();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-sync-streak-'));
  file = path.join(dir, 'sync', 'plugin-sync-streaks.json');
  _setStreakFileForTesting(file);
});

const withCode = (code: string) => Object.assign(new Error(`request failed: ${code}`), { code });

describe('a network-shaped failure is unreachable, tagged or not', () => {
  // Guard: every code the list names is recognised, directly and as a cause.
  for (const code of NETWORK_FAILURE_CODES) {
    it(code, () => {
      expect(syncFailureKindOf(withCode(code))).toBe('unreachable');
      expect(syncFailureKindOf(new Error('fetch failed', { cause: withCode(code) }))).toBe('unreachable');
    });
  }

  it('a timed-out or aborted fetch', () => {
    expect(isNetworkShapedFailure(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))).toBe(true);
    expect(isNetworkShapedFailure(Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }))).toBe(true);
  });

  it("the To-Do plugin's Graph transport error (only a code, after its own retries)", () => {
    const graph = Object.assign(new Error('Graph API GET /me/todo/lists failed: read ECONNRESET'), { code: 'ECONNRESET' });
    expect(syncFailureKindOf(graph)).toBe('unreachable');
  });

  it("the plugin's own tag wins, and an answer is never unreachable", () => {
    expect(syncFailureKindOf(Object.assign(withCode('ECONNRESET'), { authKind: 'sign-in-required' }))).toBe('sign-in-required');
    expect(syncFailureKindOf(new Error('Graph API GET returned 500: boom'))).toBeUndefined();
    expect(syncFailureKindOf(Object.assign(new Error('nope'), { code: 'ERR_INVALID_ARG_TYPE' }))).toBeUndefined();
    expect(syncFailureKindOf(null)).toBeUndefined();
  });
});

describe("an outage's start survives a restart", () => {
  const unreachable = () => withCode('ENOTFOUND');

  it('is written when the streak starts and removed by a success', async () => {
    recordSyncFailure('acme', unreachable(), new Date('2026-12-02T01:00:00Z'));
    recordSyncFailure('acme', unreachable(), new Date('2026-12-02T01:01:00Z'));
    await flushStreakStarts();
    expect(await readStreakStarts()).toEqual({ acme: '2026-12-02T01:00:00.000Z' });
    recordSyncSuccess('acme', new Date('2026-12-02T02:00:00Z'));
    await flushStreakStarts();
    expect(await readStreakStarts()).toEqual({});
  });

  it('a new run takes the kept start back, and keeps the earlier of two', async () => {
    await writeStreakStarts({ acme: '2026-12-02T01:00:00.000Z', other: '2026-12-01T00:00:00.000Z' });
    _resetSyncHealthForTesting(); // the restart
    recordSyncFailure('acme', unreachable(), new Date('2026-12-02T03:00:00Z')); // a tick before the restore finished
    await restoreSyncStreaks();
    expect(getSyncHealth('acme')!.unreachableSince).toBe('2026-12-02T01:00:00.000Z');
    expect(getSyncHealth('other')!.unreachableSince).toBe('2026-12-01T00:00:00.000Z');
  });

  it('a plugin that already synced fine in this run keeps its clean record', async () => {
    await writeStreakStarts({ acme: '2026-12-02T01:00:00.000Z' });
    _resetSyncHealthForTesting();
    recordSyncSuccess('acme', new Date('2026-12-02T03:00:00Z'));
    await restoreSyncStreaks();
    expect(getSyncHealth('acme')!.unreachableSince).toBeUndefined();
    await flushStreakStarts();
    expect(await readStreakStarts()).toEqual({});
  });

  it('an unreadable or odd file is no start, never a crash', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{not json');
    expect(await readStreakStarts()).toEqual({});
    await fs.writeFile(file, JSON.stringify({ acme: 42, b: 'not a date', c: '2026-12-02T01:00:00Z' }));
    expect(await readStreakStarts()).toEqual({ c: '2026-12-02T01:00:00Z' });
  });
});
