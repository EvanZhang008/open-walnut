/**
 * The folder picker's host tabs (spec 4.1, checklist C20 / C34 / C73): enabled
 * hosts get a tab, removed or disabled hosts with history move under one trailing
 * 'Removed hosts' tab, and every remote tab has ONE title from the shared dot.
 * Pure function tests, no IO.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  ALL_TAB, LOCAL_TAB, REMOVED_TAB, REMOVED_TAB_LABEL, buildHostTabs, confirmedHistoryRow, goneHosts, historyForTab, hostOfTab,
  tabInfersHost, tabTitle,
} from '../../../web/src/components/sessions/path-selector/host-tabs';
import type { ConfiguredHost, WorkingDirEntry } from '../../../web/src/api/sessions';
import type { HostStatus } from '../../../web/src/api/hosts';

const configured: ConfiguredHost[] = [
  { alias: 'devbox', label: 'Dev box' },
  { alias: 'buildbox', label: 'Build box' },
];
const dir = (cwd: string, host: string | null): WorkingDirEntry =>
  ({ cwd, host, project: '', count: 1, lastUsed: '2026-09-20T00:00:00Z' }) as WorkingDirEntry;
const dirs = [dir('/Users/alice/walnut', null), dir('/home/alice/api', 'devbox'), dir('/home/alice/old', 'netbox')];

describe('buildHostTabs: hosts found in ~/.ssh/config and not added (2026-11-11)', () => {
  const found = [{ alias: 'labbox', label: 'labbox' }, { alias: 'devbox', label: 'Dev box' }];
  const withFound = [...dirs, dir('/home/alice/lab', 'labbox')];

  it('each found host gets a tab of its own after the added hosts, and never a second tab', () => {
    const m = buildHostTabs({ configured, dirs: withFound, found });
    expect(m.tabs.map((t) => t.key)).toEqual([ALL_TAB, LOCAL_TAB, 'devbox', 'buildbox', 'labbox', REMOVED_TAB]);
    expect(m.tabs.find((t) => t.key === 'labbox')).toMatchObject({ kind: 'found' });
    expect([...m.foundHosts]).toEqual(['labbox']);
  });

  it('is never listed live, and its history is not Removed hosts', () => {
    const m = buildHostTabs({ configured, dirs: withFound, found });
    expect(m.liveHosts.map((h) => h.alias)).not.toContain('labbox');
    expect(m.removedHosts.has('labbox')).toBe(false);
  });

  it('offers none of its folders to start in, on its own tab or under All, until Connect adds it', () => {
    const m = buildHostTabs({ configured, dirs: withFound, found });
    expect(historyForTab(withFound, 'labbox', m.removedHosts, m.foundHosts)).toEqual([]);
    expect(historyForTab(withFound, ALL_TAB, m.removedHosts, m.foundHosts).some((d) => d.host === 'labbox')).toBe(false);
  });

  it('its tab title says it was found and is not added yet', () => {
    const m = buildHostTabs({ configured, dirs: withFound, found });
    expect(tabTitle(m.tabs.find((t) => t.key === 'labbox')!, undefined)).toBe('labbox: Found in your SSH config, not added yet');
  });
});

describe('buildHostTabs', () => {
  it('All, This Mac, each enabled host, then Removed hosts only when a removed host has history', () => {
    const m = buildHostTabs({ configured, dirs });
    expect(m.tabs.map((t) => t.key)).toEqual([ALL_TAB, LOCAL_TAB, 'devbox', 'buildbox', REMOVED_TAB]);
    expect(m.tabs.at(-1)).toMatchObject({ label: REMOVED_TAB_LABEL, kind: 'removed' });
    expect([...m.removedHosts]).toEqual(['netbox']);
  });

  it('no Removed hosts tab when every history host is still configured', () => {
    const m = buildHostTabs({ configured, dirs: dirs.slice(0, 2) });
    expect(m.tabs.some((t) => t.key === REMOVED_TAB)).toBe(false);
  });

  it('a tombstoned host loses its tab at once and its history moves to Removed hosts', () => {
    const m = buildHostTabs({ configured, dirs, gone: new Set(['devbox']) });
    expect(m.tabs.map((t) => t.key)).not.toContain('devbox');
    expect(m.removedHosts.has('devbox')).toBe(true);
    expect(m.liveHosts.map((h) => h.alias)).toEqual(['buildbox']);
  });

  it('a label-less host is named by its alias; a raw auto-discovered one keeps its nudge flag', () => {
    const m = buildHostTabs({ configured: [{ alias: 'a.example.com', label: '', rawName: true }], dirs: [] });
    expect(m.tabs[2]).toMatchObject({ key: 'a.example.com', label: 'a.example.com', rawName: true });
  });
});

describe('historyForTab', () => {
  const { removedHosts } = buildHostTabs({ configured, dirs });
  it('All never shows a removed host row; Removed hosts shows only those', () => {
    expect(historyForTab(dirs, ALL_TAB, removedHosts).map((d) => d.cwd)).toEqual(['/Users/alice/walnut', '/home/alice/api']);
    expect(historyForTab(dirs, REMOVED_TAB, removedHosts).map((d) => d.cwd)).toEqual(['/home/alice/old']);
    expect(historyForTab(dirs, LOCAL_TAB, removedHosts).map((d) => d.cwd)).toEqual(['/Users/alice/walnut']);
    expect(historyForTab(dirs, 'devbox', removedHosts).map((d) => d.cwd)).toEqual(['/home/alice/api']);
  });
});

describe('tab helpers', () => {
  it('only a real host tab names a host; All and Removed hosts infer it from the row', () => {
    expect(hostOfTab('devbox')).toBe('devbox');
    for (const t of [ALL_TAB, LOCAL_TAB, REMOVED_TAB]) expect(hostOfTab(t)).toBeNull();
    expect(tabInfersHost(ALL_TAB)).toBe(true);
    expect(tabInfersHost(REMOVED_TAB)).toBe(true);
    expect(tabInfersHost('devbox')).toBe(false);
  });

  it('a host tab has the dot sentence as its only title; All and This Mac have none', () => {
    const m = buildHostTabs({ configured, dirs });
    const dot = { kind: 'warn' as const, title: 'Build box: Claude Code on Build box is 2.1.220.' };
    expect(tabTitle(m.tabs[3], dot)).toBe(dot.title);
    expect(tabTitle(m.tabs[0], dot)).toBeUndefined();
    expect(tabTitle(m.tabs[1], undefined)).toBeUndefined();
  });

  it('goneHosts: a host the store once reported and no longer does', () => {
    const now = [{ host: 'buildbox' } as HostStatus];
    expect([...goneHosts(new Set(['devbox', 'buildbox']), now)]).toEqual(['devbox']);
  });
});

describe('confirmedHistoryRow: the row the user took names the host (C73, 2026-12-15)', () => {
  // The same folder on two removed hosts; Cert box's row ranks first (it was used more).
  const rows = [dir('/home/alice/work/api', 'certbox'), dir('/home/alice/work/api', 'oldbox'), dir('/home/alice/work/web', 'oldbox')];

  it('a taken row keeps its own host, even when another host\'s row for the folder ranks above it', () => {
    expect(confirmedHistoryRow(rows, '/home/alice/work/api', { cwd: '/home/alice/work/api', host: 'oldbox' })?.host).toBe('oldbox');
    expect(confirmedHistoryRow(rows, '/home/alice/work/api', { cwd: '/home/alice/work/api', host: 'certbox' })?.host).toBe('certbox');
  });

  it('every host-inferring tab takes the row the user took, for every host that shares the folder', () => {
    const shared = [dir('/srv/app', 'devbox'), dir('/srv/app', null), dir('/srv/app', 'buildbox')];
    for (const tab of [ALL_TAB, REMOVED_TAB]) expect(tabInfersHost(tab)).toBe(true);
    for (const taken of shared) {
      expect(confirmedHistoryRow(shared, '/srv/app', { cwd: '/srv/app', host: taken.host ?? null })).toBe(taken);
    }
  });

  it('a typed folder, or a taken row for another folder, falls back to the first row in the tab\'s order', () => {
    expect(confirmedHistoryRow(rows, '/home/alice/work/api', null)?.host).toBe('certbox');
    expect(confirmedHistoryRow(rows, '/home/alice/work/api', { cwd: '/home/alice/work/web', host: 'oldbox' })?.host).toBe('certbox');
    expect(confirmedHistoryRow(rows, '/home/alice/nowhere', { cwd: '/home/alice/nowhere', host: 'oldbox' })).toBeUndefined();
  });

  it('the picker infers a host from history only through confirmedHistoryRow, and every row fill records the row', () => {
    // Tripwire for the class: a history match by folder alone picks whichever host ranks first, and
    // a fill from a row (click, Enter, Tab, a ghost accept) that skips fillFromRow loses its host.
    const src = readFileSync(new URL('../../../web/src/components/sessions/SessionPathSelector.tsx', import.meta.url), 'utf8');
    const cwdOnly = [...src.matchAll(/\.find\(\s*\(?\w+\)?\s*=>\s*\w+\.cwd\s*===\s*[\w.]+\s*\)/g)].map((m) => m[0]);
    expect(cwdOnly, 'a history match by folder alone picks whichever host ranks first').toEqual([]);
    expect(src).toMatch(/confirmedHistoryRow\(historyForTab\(/);
    const rowFillsSkippingHost = [...src.matchAll(/fillPath\(\s*(?:d|sel|row)\.cwd/g)].map((m) => m[0]);
    expect(rowFillsSkippingHost, 'a fill from a row goes through fillFromRow').toEqual([]);
    expect([...src.matchAll(/fillFromRow\(/g)].length).toBeGreaterThanOrEqual(4);
  });
});
