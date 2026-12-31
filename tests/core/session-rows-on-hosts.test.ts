/**
 * Work done once per host reads that host's rows, not the whole store
 * (src/core/session-tracker.ts sessionRowsOnHosts, src/core/host-slice.ts).
 *
 * A push round serves every connected host. Each host's copy walked all of the store's rows
 * (about 7.5k) to keep its own few: with a hundred hosts joining, up to 13% of the event loop.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-rows-on-hosts'));

import fs from 'node:fs/promises';
import { WALNUT_HOME } from '../../src/constants.js';
import { addTask } from '../../src/core/task-manager.js';
import { normalizeHostKey } from '../../src/core/host-key.js';
import { buildHostSlice, _forgetHostSliceBuildsForTesting } from '../../src/core/host-slice.js';
import {
  createSessionRecord, deleteSessionRecords, sessionRowsForReplica, sessionRowsOnHosts, updateSessionRecord, _rowsByHostMadeForTesting,
} from '../../src/core/session-tracker.js';

const HOSTS = ['__local__', 'devbox', 'farbox'];
const sids = new Map<string, string[]>();

async function make(host: string): Promise<string> {
  const { task } = await addTask({ title: `Row of ${host}`, category: 'Inbox', source: 'local' } as Parameters<typeof addTask>[0]);
  const sid = randomUUID();
  await createSessionRecord(sid, task.id, 'Inbox', '/tmp', { initialProcessStatus: 'stopped', ...(host === '__local__' ? {} : { host }) });
  sids.set(host, [...(sids.get(host) ?? []), sid]);
  return sid;
}
const idsOn = async (...keys: string[]): Promise<string[]> => (await sessionRowsOnHosts(keys)).map((s) => s.claudeSessionId).sort();
const scanned = async (...keys: string[]): Promise<string[]> =>
  (await sessionRowsForReplica()).filter((s) => keys.includes(normalizeHostKey(s.host))).map((s) => s.claudeSessionId).sort();

describe('sessionRowsOnHosts', () => {
  beforeAll(async () => {
    await fs.mkdir(WALNUT_HOME, { recursive: true });
    for (const host of HOSTS) { await make(host); await make(host); }
  });

  it('gives each host the rows a walk of the whole store finds, one host or several, a name twice once', async () => {
    for (const host of HOSTS) {
      expect(await idsOn(host)).toEqual([...sids.get(host)!].sort());
      expect(await idsOn(host)).toEqual(await scanned(host));
    }
    expect(await idsOn('devbox', 'farbox', 'devbox')).toEqual(await scanned('devbox', 'farbox'));
    expect(await idsOn('nobox')).toEqual([]);
  });

  it('follows a new session and a changed row', async () => {
    await idsOn('devbox');
    const sid = await make('devbox');
    expect(await idsOn('devbox')).toContain(sid);
    await updateSessionRecord(sid, { title: 'Renamed' });
    expect((await sessionRowsOnHosts(['devbox'])).find((s) => s.claudeSessionId === sid)?.title).toBe('Renamed');
    expect(await sessionRowsOnHosts(['devbox'])).toEqual((await sessionRowsForReplica()).filter((s) => s.host === 'devbox'));
  });

  it('lets go of a deleted session', async () => {
    const sid = await make('devbox');
    expect(await idsOn('devbox')).toContain(sid);
    await deleteSessionRecords(new Set([sid]), 'test');
    sids.set('devbox', sids.get('devbox')!.filter((s) => s !== sid));
    expect(await idsOn('devbox')).toEqual([...sids.get('devbox')!].sort());
  });

  it('sorts the rows by host once for every host of a round', async () => {
    await make('farbox');
    _forgetHostSliceBuildsForTesting();
    const before = _rowsByHostMadeForTesting();
    for (const host of HOSTS) {
      const slice = await buildHostSlice(host);
      expect(slice.sessions.map((s) => s.sid).sort()).toEqual([...sids.get(host)!].sort());
    }
    expect(_rowsByHostMadeForTesting() - before).toBe(1);
  });
});

describe('sessionRowsForReplica', () => {
  it('hands every caller one list until a write, and that list stays as it was', async () => {
    const sid = await make('farbox');
    const list = await sessionRowsForReplica();
    expect(await sessionRowsForReplica()).toBe(list);
    const before = [...list];
    await updateSessionRecord(sid, { title: 'Moved on' });
    const next = await sessionRowsForReplica();
    expect(next).not.toBe(list);
    expect(next.find((s) => s.claudeSessionId === sid)?.title).toBe('Moved on');
    const added = await make('farbox');
    expect((await sessionRowsForReplica()).some((s) => s.claudeSessionId === added)).toBe(true);
    await deleteSessionRecords(new Set([added]), 'test');
    expect((await sessionRowsForReplica()).some((s) => s.claudeSessionId === added)).toBe(false);
    // What the first caller holds never moved under it.
    expect(list).toHaveLength(before.length);
    expect(list.every((row, i) => row === before[i])).toBe(true);
  });
});
