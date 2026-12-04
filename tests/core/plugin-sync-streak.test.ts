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
  readKeptStreaks, writeKeptStreaks, flushKeptStreaks, _setStreakFileForTesting,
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

const withCode = (code: string): Error => Object.assign(new Error(`request failed: ${code}`), { code });

describe('a network-shaped failure is unreachable, tagged or not', () => {
  // Guard: every code the list names is recognised, directly and as a cause.
  for (const code of NETWORK_FAILURE_CODES) {
    it(code, () => {
      expect(syncFailureKindOf(withCode(code))).toBe('unreachable');
      expect(syncFailureKindOf(new Error('fetch failed', { cause: withCode(code) }))).toBe('unreachable');
    });
  }

  it('a timed-out fetch, but not a plugin aborting for reasons of its own', () => {
    expect(isNetworkShapedFailure(Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }))).toBe(true);
    expect(isNetworkShapedFailure(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))).toBe(false);
  });

  it('a network failure a plugin rewrapped without its code or cause', () => {
    for (const text of ['request failed: socket hang up', 'Socket is closed', 'getaddrinfo ENOTFOUND api.example', 'connect ECONNREFUSED 10.0.0.1:443']) {
      expect(isNetworkShapedFailure(new Error(text)), text).toBe(true);
    }
    // An error with a code of its own is judged by that code, not its words.
    expect(isNetworkShapedFailure(Object.assign(new Error('certificate error after socket hang up'), { code: 'CERT_HAS_EXPIRED' }))).toBe(false);
    expect(isNetworkShapedFailure(new Error('fetch failed'))).toBe(false);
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
  const awake = (from: number, to: number) => to - from;

  it('is written when the streak starts, again only every ten minutes of it, and removed by a success', async () => {
    const t0 = Date.parse('2026-12-02T01:00:00Z');
    recordSyncFailure('acme', unreachable(), new Date(t0), awake);
    await flushKeptStreaks();
    expect(await readKeptStreaks()).toEqual({ acme: { since: '2026-12-02T01:00:00.000Z', lastAt: '2026-12-02T01:00:00.000Z' } });
    recordSyncFailure('acme', unreachable(), new Date(t0 + 60_000), awake);
    await flushKeptStreaks();
    expect((await readKeptStreaks()).acme!.lastAt).toBe('2026-12-02T01:00:00.000Z'); // not every tick
    recordSyncFailure('acme', unreachable(), new Date(t0 + 10 * 60_000), awake);
    await flushKeptStreaks();
    expect((await readKeptStreaks()).acme!.lastAt).toBe('2026-12-02T01:10:00.000Z');
    recordSyncSuccess('acme', new Date(t0 + 11 * 60_000));
    await flushKeptStreaks();
    expect(await readKeptStreaks()).toEqual({});
  });

  it('a new run takes the kept streak back, keeps the earlier start, and drops removed plugins', async () => {
    const now = Date.now();
    const since = new Date(now - 60 * 60_000).toISOString();
    const lastAt = new Date(now - 5 * 60_000).toISOString();
    await writeKeptStreaks({ acme: { since, lastAt }, gone: { since, lastAt } });
    _resetSyncHealthForTesting({ restart: true });
    recordSyncFailure('acme', unreachable(), new Date(now)); // a tick before the restore finished: no write yet
    await restoreSyncStreaks(['acme']);
    expect(getSyncHealth('acme')!.unreachableSince).toBe(since);
    expect(getSyncHealth('gone')).toBeUndefined();
    expect(Object.keys(await readKeptStreaks())).toEqual(['acme']);
  });

  it('a plugin that already synced fine in this run keeps its clean record', async () => {
    const at = new Date().toISOString();
    await writeKeptStreaks({ acme: { since: at, lastAt: at } });
    _resetSyncHealthForTesting({ restart: true });
    recordSyncSuccess('acme');
    await restoreSyncStreaks(['acme']);
    expect(getSyncHealth('acme')!.unreachableSince).toBeUndefined();
    expect(await readKeptStreaks()).toEqual({});
  });

  it('a streak kept from long ago is over at its next failure (the gap rule), never an instant card', async () => {
    await writeKeptStreaks({ acme: { since: '2026-11-27T17:00:00.000Z', lastAt: '2026-11-27T17:00:00.000Z' } });
    _resetSyncHealthForTesting({ restart: true });
    await restoreSyncStreaks(['acme']);
    const now = Date.parse('2026-11-30T09:00:00Z');
    const h = recordSyncFailure('acme', unreachable(), new Date(now), awake);
    expect(h.unreachableSince).toBe('2026-11-30T09:00:00.000Z');
  });

  it('an unreadable or odd file is no streak, never a crash', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{not json');
    expect(await readKeptStreaks()).toEqual({});
    await fs.writeFile(file, JSON.stringify({ a: 42, b: { since: 'x', lastAt: 'y' }, c: { since: '2026-12-02T01:00:00Z', lastAt: '2026-12-02T01:05:00Z' } }));
    expect(await readKeptStreaks()).toEqual({ c: { since: '2026-12-02T01:00:00Z', lastAt: '2026-12-02T01:05:00Z' } });
  });
});
