/**
 * A Recent session moved onto the chips, by its key or a drag (2026-12-17, the user: "have a
 * button for the renct to move to minimized bar, and can also drag them"), and the blue look of a
 * panel whose session keeps its minimized state (2026-12-17: "the minimized if marked, like save
 * the minized state shoudl be high lighted, liek idk manybe wiht some blue").
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { recentToChips, type TaskbarLists } from '../../web/src/pages/sessionTaskbar';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const lists = (l: Partial<TaskbarLists>): TaskbarLists => ({ chips: [], recent: [], open: [], ...l });

describe('a Recent session kept on the chips', () => {
  it('leaves Recent and joins the chips at the end, or where it was dropped', () => {
    const l = lists({ chips: ['a', 'b'], recent: ['r1', 'r2'] });
    expect(recentToChips(l, 'r2')).toEqual(lists({ chips: ['a', 'b', 'r2'], recent: ['r1'] }));
    expect(recentToChips(l, 'r1', 0)).toEqual(lists({ chips: ['r1', 'a', 'b'], recent: ['r2'] }));
    expect(recentToChips(l, 'r1', 1)).toEqual(lists({ chips: ['a', 'r1', 'b'], recent: ['r2'] }));
    // An index past either end clamps.
    expect(recentToChips(l, 'r1', 99).chips).toEqual(['a', 'b', 'r1']);
    expect(recentToChips(l, 'r1', -3).chips).toEqual(['r1', 'a', 'b']);
  });

  it('anything not in Recent is left as it is (a stale drop, a double click)', () => {
    const l = lists({ chips: ['a'], recent: ['r'] });
    expect(recentToChips(l, 'a')).toBe(l);
    expect(recentToChips(l, 'nope')).toBe(l);
    const once = recentToChips(l, 'r');
    expect(recentToChips(once, 'r')).toBe(once);
  });
});

async function withStore(run: (store: typeof import('../../web/src/pages/sessionTaskbarStore'), mem: Map<string, string>) => void) {
  const mem = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  const had = g.localStorage;
  g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
  try {
    const store = await import('../../web/src/pages/sessionTaskbarStore');
    store.resetTaskbarStoreForTests();
    run(store, mem);
    store.resetTaskbarStoreForTests();
  } finally {
    g.localStorage = had;
  }
}

describe('the store', () => {
  it('a Recent session kept on the chips is saved there, and a reload reads it as a chip', async () => {
    await withStore((store, mem) => {
      const x = { id: 'x', locked: false };
      // x left the strip with a ×: Recent.
      store.applyStripChange([x], [], new Set());
      expect(mem.get('open-walnut-layout:home-recent')).toContain('"x"');
      store.keepRecentMinimized('x');
      expect(JSON.parse(mem.get('open-walnut-layout:home-minimized')!).value).toEqual(['x']);
      expect(mem.get('open-walnut-layout:home-recent') ?? '').not.toContain('"x"');
      store.resetTaskbarStoreForTests();
      // Opened back from its chip it keeps the minimized state, like any minimized session.
      store.applyStripChange([], [x], new Set());
      expect(store.isKeptMinimized('x')).toBe(true);
    });
  });

  it('kept-minimized is Home\'s mark or the Org page\'s, and a change of either tells the listeners', async () => {
    await withStore((store, mem) => {
      const x = { id: 'x', locked: false };
      store.applyStripChange([x], [], new Set(['x']));
      expect(store.isKeptMinimized('x')).toBe(false); // a chip: no panel shows it
      store.applyStripChange([], [x], new Set());
      expect(store.isKeptMinimized('x')).toBe(true);
      store.forgetMinimized('x');
      expect(store.isKeptMinimized('x')).toBe(false);

      // The Org page: a chip opened there keeps an Org mark.
      mem.set('open-walnut-layout:home-minimized', JSON.stringify({ v: 1, value: ['o'] }));
      store.resetTaskbarStoreForTests();
      store.applyOrgShown(new Set(['o']));
      let told = 0;
      const seen: boolean[] = [];
      // useKeptMinimized reads through the same listeners: a mark-only change must reach them.
      const off = store.subscribeTaskbarForTests(() => { told++; seen.push(store.isKeptMinimized('o')); });
      store.takeFromTaskbar('o');
      expect(store.isKeptMinimized('o')).toBe(true);
      store.forgetOrgMinimized('o');
      expect(store.isKeptMinimized('o')).toBe(false);
      expect(told).toBeGreaterThanOrEqual(2);
      expect(seen).toContain(true);
      expect(seen[seen.length - 1]).toBe(false);
      off();
    });
  });
});

describe('every Recent surface and every panel Minimize is wired (guard)', () => {
  const bar = read('web/src/components/sessions/SessionTaskbar.tsx');

  it('each Recent row (a pill, a row of "N more") has the keep key and drags', () => {
    // A new Recent surface fails here until it carries both.
    const rows = [...bar.matchAll(/className=\{?[`"]session-taskbar-(recent-pill|more-row)\b/g)].map((m) => m[1]);
    expect(rows.sort()).toEqual(['more-row', 'recent-pill']);
    expect([...bar.matchAll(/<KeepKey\b/g)]).toHaveLength(rows.length);
    expect([...bar.matchAll(/draggable onDragStart=\{onDragStart\} onDragEnd=\{onDragEnd\}/g)]).toHaveLength(rows.length);
    // A Recent drop on a chip lands at that chip's place; on the bar, after the last chip.
    expect(bar).toMatch(/else if \(d\) onKeepRecent\(d\.id, landing \?\? index\)/);
    expect(bar).toMatch(/onKeepRecent\(d\.id, at\);/);
    // A drop over the portalled "N more" menu (its React events bubble to the bar) is no drop.
    expect(bar).toMatch(/if \(!nav\.contains\(target\) \|\| target\.closest\?\.\('\.session-taskbar-recent'\)\) return null;/);
    expect(read('web/src/components/sessions/AppTaskbar.tsx')).toMatch(/onKeepRecent=\{keepRecentMinimized\}/);
  });

  it('a panel shows the kept-minimized look wherever its Minimize is: the header key and the menu row', () => {
    expect(read('web/src/components/sessions/SessionPanel.tsx')).toMatch(/<MinimizeKey sessionId=\{sessionId\}/);
    expect(read('web/src/components/sessions/SessionMenuOpen.tsx')).toMatch(/testId="session-menu-minimize"\s*\n\s*trailing=\{<KeptMinimizedTag sessionId=\{views\.sessionId\} \/>\}/);
    const key = read('web/src/components/sessions/MinimizeKey.tsx');
    expect(key).toMatch(/useKeptMinimized\(sessionId\)/);
    // The blue is the theme's own accent, kept by the chat palette (no colour literal in a chat rule).
    expect(read('web/src/styles/minimize-key.css')).toMatch(/var\(--chat-hue-accent-text\)/);
  });
});
