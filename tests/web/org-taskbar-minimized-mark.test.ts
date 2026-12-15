/**
 * The minimized mark on the Org page (2026-12-15, the user: "a minized item can pop back to
 * minimized even if it was squeezed by anotehr task"; the Org half of
 * tests/web/session-taskbar-minimized-mark.test.ts). A chip opened from the bar on the Org page
 * goes back to the chips once the page no longer shows it (another node selected, another task
 * in its free panel); only the user's close there takes the mark away.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  ORG_MARKS_MAX, orgAfterShownChange, orgDropMarksOnHome, orgForgetMark, orgTakeFromBar, parseOrgMarks,
} from '../../web/src/pages/orgTaskbarMarks';
import type { TaskbarLists } from '../../web/src/pages/sessionTaskbar';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const empty: TaskbarLists = { chips: [], recent: [], open: [] };
const noHome = new Set<string>();
const step = (lists: TaskbarLists, marks: readonly string[], shown: string[], home = noHome) => orgAfterShownChange(lists, marks, new Set(shown), home);

describe('the Org page keeps a minimized session minimized', () => {
  it("the user's case on Org: a chip opened beside a node, then another task opened in its place: a chip again", () => {
    let { lists, marks } = orgTakeFromBar({ ...empty, chips: ['t1'] }, [], 't1');
    expect(lists.chips).toEqual([]);
    ({ lists, marks } = step(lists, marks, ['node', 't1']));
    expect(lists.chips).toEqual([]);
    ({ lists, marks } = step(lists, marks, ['node', 't2']));
    expect(lists.chips).toEqual(['t1']);
    expect(lists.recent).not.toContain('t1');
  });

  it('a node left and come back to with its kept panel: off the bar again, never a panel and a chip at once', () => {
    let { lists, marks } = orgTakeFromBar({ ...empty, chips: ['x'] }, [], 'x');
    ({ lists, marks } = step(lists, marks, ['nodeA', 'x']));
    ({ lists, marks } = step(lists, marks, ['nodeB']));
    expect(lists.chips).toEqual(['x']);
    ({ lists, marks } = step(lists, marks, ['nodeA', 'x']));
    expect(lists.chips).toEqual([]);
    expect(marks).toEqual(['x']);
  });

  it('a node chat opened from its chip, then another node selected: a chip again', () => {
    let { lists, marks } = orgTakeFromBar({ ...empty, chips: ['lead'] }, [], 'lead');
    ({ lists, marks } = step(lists, marks, ['lead']));
    ({ lists, marks } = step(lists, marks, ['other-lead']));
    expect(lists.chips).toEqual(['lead']);
  });

  it('× on its panel or its chip, or a Minimize, takes the mark away', () => {
    let { lists, marks } = orgTakeFromBar({ ...empty, chips: ['t1'] }, [], 't1');
    ({ lists, marks } = step(lists, marks, ['t1']));
    marks = orgForgetMark(marks, 't1');
    ({ lists, marks } = step(lists, marks, []));
    expect(lists.chips).toEqual([]);
    expect(marks).toEqual([]);
  });

  it('a session Home took onto its strip loses its Org mark and makes no chip', () => {
    const { lists, marks } = orgTakeFromBar({ ...empty, chips: ['x'] }, [], 'x');
    const out = step(lists, marks, [], new Set(['x']));
    expect(out.lists.chips).toEqual([]);
    expect(out.marks).toEqual([]);
  });

  it('a Recent session opened on the Org page gets no mark', () => {
    const { lists, marks } = orgTakeFromBar({ ...empty, recent: ['r'] }, [], 'r');
    expect(lists.recent).toEqual([]);
    expect(marks).toEqual([]);
    expect(step(lists, marks, []).lists.chips).toEqual([]);
  });

  it('nothing to do returns the same lists and marks (no write)', () => {
    const lists = { ...empty, chips: ['a'] };
    const marks = ['x'];
    const out = step(lists, marks, ['x']);
    expect(out.lists).toBe(lists);
    expect(out.marks).toBe(marks);
  });

  it('a mark pushed out by the cap puts its session back on the chips unless the page shows it', () => {
    const marks = Array.from({ length: ORG_MARKS_MAX }, (_, i) => `m${i}`);
    const hidden = orgTakeFromBar({ ...empty, chips: ['new'] }, marks, 'new');
    expect(hidden.marks).toHaveLength(ORG_MARKS_MAX);
    expect(hidden.lists.chips).toEqual(['m0']);
    const shown = orgTakeFromBar({ ...empty, chips: ['new'] }, marks, 'new', new Set(['m0']));
    expect(shown.lists.chips).toEqual([]);
  });

  it('Home taking a session drops its Org mark at once', () => {
    const marks = ['a', 'b'];
    expect(orgDropMarksOnHome(marks, new Set(['b', 'z']))).toEqual(['a']);
    expect(orgDropMarksOnHome(marks, new Set(['z']))).toBe(marks);
  });

  it('saved marks read back unique and bounded', () => {
    expect(parseOrgMarks(JSON.stringify(['a', 'a', 3, '', 'b']))).toEqual(['a', 'b']);
    expect(parseOrgMarks(JSON.stringify(Array.from({ length: ORG_MARKS_MAX + 5 }, (_, i) => `s${i}`)))).toHaveLength(ORG_MARKS_MAX);
    expect(parseOrgMarks('not json')).toEqual([]);
    expect(parseOrgMarks(null)).toEqual([]);
  });
});
describe('the store: Org marks through the bar, the page and a close', () => {
  it('take, show, hide: a chip; shown again: off the bar; × on the chip or the panel: gone; a reload keeps the mark', async () => {
    const mem = new Map<string, string>();
    const g = globalThis as { localStorage?: unknown };
    const had = g.localStorage;
    g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
    try {
      const { LAYOUT_FIELDS, encodeField, decodeField } = await import('../../web/src/utils/layout-record');
      const store = await import('../../web/src/pages/sessionTaskbarStore');
      const chips = () => decodeField(mem.get(LAYOUT_FIELDS.homeMinimized) ?? null);
      mem.set(LAYOUT_FIELDS.homeMinimized, encodeField(['x', 'y']));
      store.resetTaskbarStoreForTests();
      store.takeFromTaskbar('x');
      expect(chips()).toEqual(['y']);
      expect(JSON.parse(mem.get('walnut.org.minimized-marks') ?? '[]')).toEqual(['x']);
      store.applyOrgShown(new Set(['x']));
      store.applyOrgShown(new Set(['other']));
      expect(chips()).toEqual(['y', 'x']);
      // Shown again (the node come back to): off the bar again, still marked.
      store.applyOrgShown(new Set(['x']));
      expect(chips()).toEqual(['y']);
      store.closeChip('nothing');
      store.applyOrgShown(new Set(['other']));
      expect(chips()).toEqual(['y', 'x']);
      // × on its chip lets it go for good.
      store.closeChip('x');
      store.applyOrgShown(new Set(['x']));
      store.applyOrgShown(new Set());
      expect(chips()).toEqual(['y']);

      store.takeFromTaskbar('y');
      store.applyOrgShown(new Set(['y']));
      store.forgetOrgMinimized('y');
      store.applyOrgShown(new Set());
      expect(chips()).toEqual([]);
      mem.set(LAYOUT_FIELDS.homeMinimized, encodeField(['x']));
      store.resetTaskbarStoreForTests();

      // A reload while it shows: the mark is read back and still sends it home when hidden.
      store.takeFromTaskbar('x');
      store.applyOrgShown(new Set(['x']));
      store.resetTaskbarStoreForTests();
      store.applyOrgShown(new Set());
      expect(chips()).toEqual(['x']);
      store.resetTaskbarStoreForTests();
    } finally {
      g.localStorage = had;
    }
  });
});

describe('every way the Org page shows or closes a bar session is wired to the marks (guard)', () => {
  const org = read('web/src/pages/OrgPage.tsx');
  const bar = read('web/src/components/sessions/AppTaskbar.tsx');

  it('the bar opens a session on another page than Home only through takeFromTaskbar, which marks a chip', () => {
    // Every open of the bar is the Org page's (takeFromTaskbar) or Home's strip (its own marks).
    const restore = bar.slice(bar.indexOf('const restore = '), bar.indexOf('return (\n    <SessionTaskbar'));
    expect([...restore.matchAll(/openSessionOnHome\(/g)].length).toBe(1);
    expect([...restore.matchAll(/requestOpenOnPage\(|navigate\(/g)].length).toBe(2);
    expect([...restore.matchAll(/takeFromTaskbar\(sessionId\)/g)].length).toBe(2);
    expect(read('web/src/pages/sessionTaskbarStore.ts')).toMatch(/export function takeFromTaskbar\(sessionId: string\): void \{\n\s+setOrg\(\(l, marks\) => orgTakeFromBar\(/);
  });

  it('every surface of the page that shows a session is counted in what it reports', () => {
    // A new surface fails here: count it in shownSessions (or say why it shows no bar session), then list it.
    expect([...org.matchAll(/<OrgSidePanel\b/g)].length, 'OrgSidePanel: the strip, and the phone\'s one panel').toBe(2);
    expect([...org.matchAll(/<OrgNodeDetail\b/g)].length, "OrgNodeDetail: the node's chat").toBe(1);
    expect([...org.matchAll(/<TopicChat\b/g)].length, 'TopicChat: a topic, which no bar chip opens').toBe(1);
    const at = org.indexOf('const shownSessions = useMemo(');
    const memo = org.slice(at, org.indexOf('}, [', at));
    expect(memo).toMatch(/for \(const s of strip\)/);
    expect(memo).toMatch(/!routerSetup && selected\.contactId/);
    expect(memo).toMatch(/slotSessionIds\(s\.id, tasks\)/);
    expect(memo).toMatch(/taskSessionIds\(/);
    expect(org).toMatch(/function taskSessionIds[\s\S]*?t\.session_ids/);
    expect(org).toMatch(/if \(shownSessions !== null\) applyOrgShown\(/);
  });

  it("every close of the page's panels is listed, and the user's own forgets the mark", () => {
    expect([...org.matchAll(/\bsetPins\(/g)].length, 'setPins: adopting legacy pins, closePanel, the lock toggle').toBe(3);
    // Leaving the page reports nothing shown, so a marked session is a chip on the next page.
    expect(org).toMatch(/useEffect\(\(\) => \(\) => applyOrgShown\(new Set\(\)\), \[\]\);/);
    // A session Home takes onto its strip loses its Org mark at once.
    expect(read('web/src/pages/sessionTaskbarStore.ts')).toMatch(/orgDropMarksOnHome\(marks, onHome\)/);
    // A close the user did not make (a node switch letting its panel go) needs nothing: the
    // marked session is a chip again. A new close fails here until it is listed.
    expect([...org.matchAll(/next\.delete\('open'\)/g)].length, "delete('open'): a node switch, closeSide, closeAfterBack").toBe(3);
    const calls = [...org.matchAll(/closeSide\(\)/g)].length;
    expect(calls, 'closeSide(): closePanel and the phone\'s gone panel').toBe(2);
    const panels = [...org.matchAll(/<OrgSidePanel[\s\S]*?\/>/g)].map(m => m[0]);
    expect(panels.filter(p => /onClose=\{closePanel\}/.test(p))).toHaveLength(1);
    expect(panels.filter(p => /onClose=\{closeSide\}/.test(p))).toHaveLength(1);
    // The phone's one panel closes by closeSide: a phone has no taskbar (AppTaskbar returns null).
    expect(bar).toMatch(/if \(phone\) return null;/);
    const close = org.slice(org.indexOf('const closePanel = '), org.indexOf('const closePanel = ') + 700);
    expect(close).toMatch(/forgetOrgMinimized\(s\)/);
    // × on a chip and a Minimize let the mark go too.
    const store = read('web/src/pages/sessionTaskbarStore.ts');
    expect(store.slice(store.indexOf('export function closeChip'), store.indexOf('export function closeRecent'))).toMatch(/orgForgetMark\(marks, sessionId\)/);
    expect(store).toMatch(/onMinimizeToTaskbar\(\(sessionId\) => setOrg\(\(l, marks\) => \(\{ lists: minimizeOffStrip\(l, sessionId\), marks: orgForgetMark\(marks, sessionId\) \}\)\)\)/);
  });
});
