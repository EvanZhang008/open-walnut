/**
 * This machine's own host row, folded into This Mac on Settings > Remote Hosts
 * (web/src/components/settings/sections/leader/own-host-fold.ts): which key folds, the lists it leaves out of,
 * the address it shows, and the store the hook reads. Host names are neutral stand-ins.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LeaderHostsFacts } from '../../web/src/api/leader-hosts';
import { foldFleetView, foldKeyOf, foldOwnRow, landingAlias, ownRowAddress, ownRowKeyOf } from '../../web/src/components/settings/sections/leader/own-host-fold';

const here = (host: string | null | undefined) => ({ machine: 'machine-a', name: 'desk', host, leads: true, permit: null });

describe('ownRowKeyOf', () => {
  it('names the row when the experiment is on and the main Walnut is here', () => {
    expect(ownRowKeyOf({ on: true, here: here('desk-pc') })).toBe('desk-pc');
  });
  it('is null with the experiment off, an older server, no own row, or the leader away', () => {
    expect(ownRowKeyOf(null)).toBeNull();
    expect(ownRowKeyOf({ on: false })).toBeNull();
    expect(ownRowKeyOf({ on: true, here: here(undefined) })).toBeNull();
    expect(ownRowKeyOf({ on: true, here: here(null) })).toBeNull();
    expect(ownRowKeyOf({ on: true })).toBeNull();
    expect(ownRowKeyOf({ on: true, here: here('desk-pc'), away: {} as never } as LeaderHostsFacts)).toBeNull();
  });
});

describe('foldOwnRow', () => {
  const lists = {
    saved: [{ alias: 'desk-pc' }, { alias: 'build-box' }],
    machines: [{ host: 'desk-pc' }, { host: 'lab-mac' }],
    shown: [{ host: '__local__' }, { host: 'desk-pc' }, { host: 'build-box' }],
  };
  it('leaves the own key out of the rows, the machines and the Overview, keeping the order of the rest', () => {
    expect(foldOwnRow('desk-pc', lists)).toEqual({
      saved: [{ alias: 'build-box' }],
      machines: [{ host: 'lab-mac' }],
      shown: [{ host: '__local__' }, { host: 'build-box' }],
    });
  });
  it('changes nothing without an own key, or when no list holds it', () => {
    expect(foldOwnRow(null, lists)).toEqual(lists);
    expect(foldOwnRow('other-box', lists)).toEqual(lists);
  });
});

describe('ownRowAddress', () => {
  it('says user@hostname:port, only the parts the row has', () => {
    expect(ownRowAddress({ hostname: 'desk.example.net', user: 'sam', port: 2222 })).toBe('sam@desk.example.net:2222');
    expect(ownRowAddress({ hostname: 'desk.example.net', user: '', port: undefined })).toBe('desk.example.net');
    expect(ownRowAddress({ hostname: ' desk.example.net ', user: 'sam' })).toBe('sam@desk.example.net');
    expect(ownRowAddress({ hostname: 'desk.example.net', port: 22 })).toBe('desk.example.net:22');
    expect(ownRowAddress({ hostname: '', user: 'sam', port: 22 })).toBe('');
    // An IPv6 address with a port is bracketed, so the port is not read as part of it.
    expect(ownRowAddress({ hostname: '2001:db8::1', user: 'sam', port: 2222 })).toBe('sam@[2001:db8::1]:2222');
    expect(ownRowAddress({ hostname: '2001:db8::1', user: '' })).toBe('2001:db8::1');
    expect(ownRowAddress({ hostname: '[2001:db8::1]', port: 2222 })).toBe('[2001:db8::1]:2222');
  });
});

describe('the facts store the hook reads', () => {
  afterEach(() => { vi.resetModules(); vi.doUnmock('../../web/src/api/client'); });
  it('tells a listener each time a new answer is stored, and stops after unsubscribe', async () => {
    const answers: LeaderHostsFacts[] = [{ on: true, here: here('desk-pc') }, { on: false }];
    vi.doMock('../../web/src/api/client', () => ({ apiGet: async () => answers.shift(), apiPost: async () => ({}) }));
    const api = await import('../../web/src/api/leader-hosts');
    const seen: Array<string | null> = [];
    const stop = api.subscribeLeaderHostsFacts(() => seen.push(ownRowKeyOf(api.lastLeaderHostsFacts())));
    await api.fetchLeaderHosts();
    await api.fetchLeaderHosts();
    stop();
    answers.push({ on: true, here: here('desk-pc') });
    await api.fetchLeaderHosts();
    expect(seen).toEqual(['desk-pc', null]);
  });

  it('an older answer that comes back late never draws over a newer one, so the fold does not flip back', async () => {
    const answers: LeaderHostsFacts[] = [{ on: true, at: 2_000, here: here('desk-pc') }, { on: false, at: 1_000 }, { on: false, at: 3_000 }];
    vi.doMock('../../web/src/api/client', () => ({ apiGet: async () => answers.shift(), apiPost: async () => ({}) }));
    const api = await import('../../web/src/api/leader-hosts');
    const seen: Array<string | null> = [];
    api.subscribeLeaderHostsFacts(() => seen.push(ownRowKeyOf(api.lastLeaderHostsFacts())));
    await api.fetchLeaderHosts();
    await api.fetchLeaderHosts();
    expect(ownRowKeyOf(api.lastLeaderHostsFacts())).toBe('desk-pc');
    await api.fetchLeaderHosts();
    expect(seen).toEqual(['desk-pc', null]);
  });
});

describe('foldKeyOf', () => {
  const saved = [{ alias: 'desk-pc' }, { alias: 'build-box' }];
  const machines = [{ host: 'lab-mac' }];
  it('folds only while This Mac\'s row is drawn (no fleet answer yet, or a failed one: the row stays)', () => {
    expect(foldKeyOf('desk-pc', { localShown: true, saved, machines })).toBe('desk-pc');
    expect(foldKeyOf('desk-pc', { localShown: false, saved, machines })).toBeNull();
    expect(foldKeyOf(null, { localShown: true, saved, machines })).toBeNull();
  });
  it('folds a joined machine too, and nothing that is not one of the page\'s rows', () => {
    expect(foldKeyOf('lab-mac', { localShown: true, saved, machines })).toBe('lab-mac');
    expect(foldKeyOf('gone-box', { localShown: true, saved, machines })).toBeNull();
  });
});

describe('foldFleetView', () => {
  const v = { hosts: [{ host: '__local__' }, { host: 'desk-pc' }, { host: 'build-box' }], shown: [{ host: '__local__' }, { host: 'build-box' }], pending: 1, other: 'kept' };
  it('leaves the folded card out of the cards and of "Reading N more hosts" while it is unread', () => {
    const f = foldFleetView(v, 'desk-pc');
    expect(f.hosts!.map((h) => h.host)).toEqual(['__local__', 'build-box']);
    expect(f.shown.map((h) => h.host)).toEqual(['__local__', 'build-box']);
    expect(f.pending).toBe(0);
    expect(f.other).toBe('kept');
  });
  it('a read card leaves the count as it is; no fold or no such card gives the same view back', () => {
    const read = { ...v, shown: [...v.shown, { host: 'desk-pc' }], pending: 0 };
    expect(foldFleetView(read, 'desk-pc').pending).toBe(0);
    expect(foldFleetView(v, null)).toBe(v);
    expect(foldFleetView(v, 'gone-box')).toBe(v);
  });
});

describe('landingAlias', () => {
  it('a request for the folded row (a notice\'s Open Settings) lands on the row it is folded into; others as they are', () => {
    const fold = { key: 'desk-pc', into: '__local__' };
    expect(landingAlias('desk-pc', fold)).toBe('__local__');
    expect(landingAlias('build-box', fold)).toBe('build-box');
    expect(landingAlias('desk-pc', null)).toBe('desk-pc');
    expect(landingAlias('desk-pc', undefined)).toBe('desk-pc');
  });
});
