/**
 * A menu opened at the cursor on a row closes on a scroll only once the row moved away from under
 * it (web/src/utils/cursor-menu-scroll.ts). The kebab menus closed on the first scroll anywhere on
 * the page, and the scroll that brought the row into view fires its event on the next frame, after
 * the menu opened: 2026-11-04, the Tasks page's project menu opened and closed 10 ms later whenever
 * the project sat below the fold of the rail (org-main-and-chart.spec.ts on a dense CI fixture).
 *
 * The scan finds every component under web/src that keeps a cursor anchor of its own
 * (`setCursorAnchor`) and listens to scrolls: each one must judge a scroll with scrollMovedRow. The
 * shared right-click menu (ContextMenu) and the picker its setting rows open (useCursorFlyout) judged
 * a scroll by "the scrolled pane holds the row" alone, and the row's own list scrolls without moving
 * it: a live update above the row makes the browser's scroll anchoring shift its scrollTop to keep
 * the row in place (2026-11-04, the folder menu's Sprint picker closed under the click on a shared
 * CI fixture while other specs added and removed projects). No scroll closer may decide by that
 * rule alone again.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { rowAnchorOf, scrollMovedRow } from '../../web/src/utils/cursor-menu-scroll';

const ROOT = path.resolve(import.meta.dirname, '../../web/src');
/** `if (… !scrolled.contains(anchor)) return; close();`: a scroll of the row's pane closes, moved or not.
 *  Either side may be a property path (`anchor.el`): ContextMenu's sticky-anchor branch had exactly
 *  that shape, and a `\w+`-only pattern let it through (1a91f2a69, found 2026-11-10). */
const PANE_ONLY = /!\s*[\w.?]+\.contains\([\w.?]+\)\)\s*return;?\s*close\w*\(\)/;

function fakeRow(rect: { top: number; left: number }) {
  return {
    isConnected: true,
    getBoundingClientRect: () => ({ top: rect.top, left: rect.left }),
  } as unknown as HTMLElement & { isConnected: boolean };
}
const pane = (holds: boolean) => ({ contains: () => holds }) as unknown as EventTarget;

describe('scrollMovedRow', () => {
  it('keeps the menu for the late event of the scroll that brought the row into view', () => {
    const rect = { top: 400, left: 64 };
    const anchor = rowAnchorOf(fakeRow(rect));
    expect(scrollMovedRow(anchor, pane(true))).toBe(false);
  });

  it('keeps the menu when the scrolled pane does not hold the row', () => {
    const rect = { top: 400, left: 64 };
    const row = fakeRow(rect);
    const anchor = rowAnchorOf(row);
    rect.top = 120;
    expect(scrollMovedRow(anchor, pane(false))).toBe(false);
  });

  it('closes once a scroll of its pane moved the row', () => {
    const rect = { top: 400, left: 64 };
    const anchor = rowAnchorOf(fakeRow(rect));
    rect.top = 380;
    expect(scrollMovedRow(anchor, pane(true))).toBe(true);
    rect.top = 400;
    rect.left = 20;
    expect(scrollMovedRow(anchor, pane(true))).toBe(true);
  });

  it('closes on any scroll with no row known, or a row that left the page', () => {
    expect(scrollMovedRow(null, pane(false))).toBe(true);
    const row = fakeRow({ top: 0, left: 0 });
    const anchor = rowAnchorOf(row);
    (row as { isConnected: boolean }).isConnected = false;
    expect(scrollMovedRow(anchor, pane(false))).toBe(true);
  });
});

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('every cursor-anchored menu judges a scroll by its row', () => {
  const menus = sources(ROOT)
    .map((file) => ({ rel: path.relative(ROOT, file), text: fs.readFileSync(file, 'utf8') }))
    .filter(({ text }) => /setCursorAnchor\(\{|rowAnchorOf\(/.test(text) && /addEventListener\('scroll'/.test(text));

  it('finds the menus', () => {
    expect(menus.map((m) => m.rel)).toEqual(expect.arrayContaining([
      'components/tasks/ProjectHeaderMenus.tsx', 'components/tasks/TaskKebabMenu.tsx', 'components/sessions/TaskQuickActions.tsx',
      'components/common/ContextMenu.tsx', 'components/tasks/CursorFlyout.tsx',
    ]));
  });

  it('the pane-only pattern catches the shapes it guards, property paths included', () => {
    // The sticky-anchor branch as 1a91f2a69 shipped it: must be caught.
    expect(PANE_ONLY.test('if (anchor?.el.isConnected && scrolled instanceof Node && !scrolled.contains(anchor.el)) return;\n        close();')).toBe(true);
    expect(PANE_ONLY.test('if (!pane.contains(row)) return; close();')).toBe(true);
    expect(PANE_ONLY.test('if (!e.target.contains(this.row)) return;\n closeMenu();')).toBe(true);
    // A pane check followed by a "did it move" check is the rule, not a breach.
    expect(PANE_ONLY.test('if (!scrolled.contains(anchor.el)) return;\n if (under && !scrollMovedRow(under, scrolled)) return;\n close();')).toBe(false);
  });

  it('no scroll closer decides by "the scrolled pane holds the row" alone', () => {
    const paneOnly = sources(ROOT)
      .map((file) => ({ rel: path.relative(ROOT, file), text: fs.readFileSync(file, 'utf8') }))
      .filter(({ text }) => /addEventListener\('scroll'/.test(text) && PANE_ONLY.test(text))
      .map(({ rel }) => rel);
    expect(paneOnly).toEqual([]);
  });

  it.each(menus.map((m) => [m.rel, m.text]))('%s closes on scroll only when the row moved', (_rel, text) => {
    expect(text).toMatch(/scrollMovedRow\(/);
    expect(text).toMatch(/rowAnchorOf\(/);
    expect(text).not.toMatch(/if \(cursorAnchor\) \{ close\w*\(\); return; \}/);
  });
});

/**
 * A menu a BUTTON opens (ContextMenu's `anchorRef`: a row's More, Add host, a pill's picker) follows
 * that button on every scroll (useMenuPlacement), and the backdrop closes it on the person's own
 * press or wheel, so no scroll it hears is the person's: 2026-11-14, Remote Hosts' Overview read
 * its hosts after Settings landed on a row, scroll anchoring kept the row only roughly in place
 * (61px off), and the row's open More menu closed under the hand (host-problems-draft.spec.ts).
 * The scroll closer must let such a menu be before any row rule judges the scroll.
 */
describe('a menu a button opens is never closed by a scroll', () => {
  const text = fs.readFileSync(path.join(ROOT, 'components/common/ContextMenu.tsx'), 'utf8');
  const onScroll = text.slice(text.indexOf('const onScroll = (e: Event) => {'));
  const body = onScroll.slice(0, onScroll.indexOf('\n    };'));

  it('reads the button the menu hangs from', () => {
    expect(text).toMatch(/const button = useRef\(anchorRef\);\s*button\.current = anchorRef;/);
  });

  it('returns for a button still on the page before any row rule', () => {
    const keep = body.indexOf('if (button.current?.current?.isConnected) return;');
    expect(keep).toBeGreaterThan(0);
    for (const rule of ['scrollMovedRow(', 'close()']) {
      const at = body.indexOf(rule);
      expect(at, rule).toBeGreaterThan(keep);
    }
  });

  it('the Remote Hosts button menus pass their button as anchorRef, so the rule reaches them', () => {
    // A button-opened ContextMenu placed at a point instead would fall back to the row rule.
    const files = sources(ROOT)
      .filter((f) => /<ContextMenu[\s\S]{0,400}?anchorRef=/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f));
    expect(files).toEqual(expect.arrayContaining([
      'components/settings/sections/HostRow.tsx', 'components/settings/sections/AddHostMenu.tsx',
    ]));
  });
});

/**
 * A picker a BUTTON opens (useCursorFlyout's openFrom: a card's Move under list, a board card's
 * Move or Snooze, Quick sort's filter chips) hangs against the button and follows it, and no scroll
 * the page makes closes it while the button is on the page; the person's wheel does. Opened at a
 * point read off the button's box instead, it stayed where the button had been: 2026-12-15, a
 * node's chat arrived after its Threads drew, every card took its Follow up box (78 px each), the
 * scroll keeper held the card under the pointer, its ⋯ button moved 81 px, and the Move under list
 * either hung 83 px off it or closed under the hand (thread-layers.spec.ts "Move under", main CI).
 */
describe('a picker a button opens follows the button', () => {
  const flyout = fs.readFileSync(path.join(ROOT, 'components/tasks/CursorFlyout.tsx'), 'utf8');
  const onScroll = flyout.slice(flyout.indexOf('const onScroll = (e: Event) => {'));
  const body = onScroll.slice(0, onScroll.indexOf('\n    };'));

  it('a scroll keeps a followed picker before any row rule', () => {
    const keep = body.indexOf('if (follows && origin?.isConnected) return;');
    expect(keep).toBeGreaterThan(0);
    for (const rule of ['scrollMovedRow(', 'close()']) expect(body.indexOf(rule), rule).toBeGreaterThan(keep);
  });

  it('a followed picker hangs against its button, not a point', () => {
    expect(flyout).toMatch(/anchor: state\?\.follows \? \{ anchorRef: trigger \} :/);
    expect(flyout).toMatch(/trigger\.current = state\?\.follows \? state\.origin/);
  });

  it('a followed picker is placed again when a box holding its button resizes', () => {
    // Content growing above the button moves it with no scroll: only its holders' sizes change.
    const placement = fs.readFileSync(path.join(ROOT, 'hooks/useMenuPlacement.ts'), 'utf8');
    expect(flyout).toMatch(/anchorPoint \? \{ anchorPoint, align: 'left' as const \} : \{ align: 'start' as const, followHolders: true \}/);
    const snooze = fs.readFileSync(path.join(ROOT, 'components/tasks/SnoozeChoices.tsx'), 'utf8');
    expect(snooze).toMatch(/\.\.\.flyoutAnchoring\(anchorPoint\)/);
    expect(flyout).toMatch(/useMenuPlacement\([^)]*\.\.\.flyoutAnchoring\(anchorPoint\)/s);
    expect(placement).toMatch(/if \(followHolders && !anchorPoint\) \{\s*for \(let up = triggerRef\.current\?\.parentElement; up && up !== document\.body; up = up\.parentElement\) ro\.observe\(up\);/);
  });

  /** Each point `{ x: <box>.left ... }` built in a picker's host, `<box>` an element's getBoundingClientRect(). */
  function pointsFromBoxes(text: string): string[] {
    // `[^;\n{}]`: a declaration of its own, never one that opens a body holding another (`const point = () => { const r = ...`).
    const boxes = [...text.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n{}]*\.getBoundingClientRect\(\)/g)].map((m) => m[1]!);
    const out: string[] = [];
    for (const box of new Set(boxes)) {
      const name = box.replace(/\$/g, '\\$');
      for (const m of text.matchAll(new RegExp(String.raw`\bx:\s*(?:${name}\s*\?\s*)?${name}\??\.(?:left|right)\b`, 'g'))) {
        out.push(text.slice(text.lastIndexOf('\n', m.index!) + 1, text.indexOf('\n', m.index!)).trim());
      }
    }
    return out;
  }

  it('the scan finds a picker opened at a point off a button\'s box', () => {
    expect(pointsFromBoxes([
      'const rect = button()?.getBoundingClientRect();',
      'if (rect) openPlaces.current(null, { x: rect.left, y: rect.top, bottom: rect.bottom + 4 }, button());',
      'const box = from.getBoundingClientRect();',
      'snooze.open(target, { x: box.left, y: box.bottom }, from);',
      'const point = () => { const r = btn.current?.getBoundingClientRect(); return { x: r ? r.left : 0, y: r ? r.bottom + 2 : 0 }; };',
      'const b = el.getBoundingClientRect();',
      'return point.x >= b.left;',
    ].join('\n'))).toEqual([
      'if (rect) openPlaces.current(null, { x: rect.left, y: rect.top, bottom: rect.bottom + 4 }, button());',
      'snooze.open(target, { x: box.left, y: box.bottom }, from);',
      'const point = () => { const r = btn.current?.getBoundingClientRect(); return { x: r ? r.left : 0, y: r ? r.bottom + 2 : 0 }; };',
    ]);
  });

  it('every host hangs a button\'s picker from the button', () => {
    // A host keeps the picker (useCursorFlyout) or draws one of its flyouts itself.
    const hosts = sources(ROOT)
      .map((file) => ({ rel: path.relative(ROOT, file), text: fs.readFileSync(file, 'utf8') }))
      .filter(({ rel, text }) => !['components/tasks/CursorFlyout.tsx', 'components/tasks/SnoozeChoices.tsx'].includes(rel)
        && /useCursorFlyout|<(?:OptionPickerFlyout|SnoozeFlyout|SnoozeDateFlyout)\b/.test(text));
    expect(hosts.map((h) => h.rel)).toEqual(expect.arrayContaining([
      'components/org/ThreadLayerMenu.tsx', 'components/tasks/QuickSortFilter.tsx', 'components/actions/ActionNeeded.tsx',
      'components/settings/sections/HostProfileDisclosure.tsx',
    ]));
    const found = hosts.flatMap(({ rel, text }) => pointsFromBoxes(text).map((line) => `${rel}: ${line}`));
    expect(found, 'open it with openFrom(payload, button) and spread the handle\'s anchor, or pass the button as anchorRef with no point').toEqual([]);
  });
});
