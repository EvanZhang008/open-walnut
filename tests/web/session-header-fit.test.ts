/**
 * The session header's fit rules (web/src/components/sessions/session-header-fit.ts).
 *
 * In a narrow column the tool row must not wrap one chip per line, and the title
 * row's pills must not run over the phase circle. The tool row keeps one line;
 * what leaves, and in what order, is decided here. The properties that matter:
 * the same width always gives the same answer (no flicker on resize), the view
 * chips leave in priority order and never come back as the row narrows, the
 * window buttons fill whatever room the chips leave (no button-sized hole beside
 * the "..." menu), and Lock, Expand and Close never leave. The title row has no
 * fit: its labels are one folded control (session-header-labels-guard.test.ts).
 */
import fs from 'node:fs';

import { describe, it, expect, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, useRef } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { SLOT_ID_PREFIX, TOOL_ITEMS, toolItemSpec, useToolRowFit } from '../../web/src/components/sessions/useSessionHeaderFit';
import {
  fitToolRow, toolRowWidth,
  ASSUMED_TOOL_WIDTH, ASSUMED_WINDOW_WIDTH,
  type ToolRowItem,
} from '../../web/src/components/sessions/session-header-fit';

const OPTS = { chipGap: 6, windowGap: 3, groupGap: 6, moreWidth: 22 };

/** The real row, widths as Chromium lays them out at 10px / 22px buttons. */
const ROW: ToolRowItem[] = [
  { id: 'fork', kind: 'chip', priority: 2, width: 42 },
  { id: 'changed', kind: 'chip', priority: 3, width: 58 },
  { id: 'files', kind: 'chip', priority: 4, width: 44 },
  { id: 'board', kind: 'chip', priority: 5, width: 46 },
  { id: 'terminal', kind: 'chip', priority: 6, width: 58 },
  { id: 'time', kind: 'info', priority: 7, width: 22 },
  { id: 'minimize', kind: 'window', priority: 9, width: 22 },
  { id: 'popout', kind: 'window', priority: 10, width: 22 },
  { id: 'lock', kind: 'fixed', priority: 0, width: 22 },
  { id: 'expand', kind: 'fixed', priority: 0, width: 22 },
  { id: 'close', kind: 'fixed', priority: 0, width: 22 },
];
// Chips 248 + time 22 + 5 gaps 30 = 300; buttons 110 + 4 gaps 12 = 122; group gap 6.
const ROW_WIDTH = 428;

describe('tool row observer delivery', () => {
  // useObserved: nothing renders inside observer delivery (a flushSync there also commits every
  // other update waiting, Home's column count after a divider drag included: WebKit's
  // 'ResizeObserver loop' error, 2026-11-07 and 2026-11-10). When the row itself resized, a changed
  // decision is painted onto its items inside the delivery, before paint, and React gets it as an
  // ordinary update; when one of its items resized, the fit waits a frame (2026-12-01).
  it('commits nothing inside delivery; a changed fit is painted on the items at once and rendered after', async () => {
    const { window } = parseHTML('<!doctype html><html><body></body></html>');
    const frames = new Map<number, FrameRequestCallback>();
    const callbacks: Array<() => void> = [];
    let nextFrame = 0;
    let delivery = false;
    let width = 500;
    let renders = 0;
    let rendersDuringDelivery = 0;
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', window.document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++nextFrame, cb); return nextFrame; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    // The row is observed first; `itemResized` delivers an entry for one of its items instead.
    let itemResized = false;
    const roCallbacks: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      targets: Element[] = [];
      constructor(cb: (entries: Array<{ target: Element }>) => void) {
        const run = () => cb([{ target: itemResized ? this.targets[1] : this.targets[0] }]);
        callbacks.push(run);
        roCallbacks.push(run);
      }
      observe(t: Element) { this.targets.push(t); }
      disconnect() {}
    });
    vi.stubGlobal('MutationObserver', class {
      constructor(cb: () => void) { callbacks.push(cb); }
      observe() {}
      disconnect() {}
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    function Row() {
      renders++;
      if (delivery) rendersDuringDelivery++;
      const ref = useRef<HTMLDivElement | null>(null);
      const fit = useToolRowFit(ref);
      return createElement('div', {
        ref: (el: HTMLDivElement | null) => {
          ref.current = el;
          if (!el) return;
          el.getBoundingClientRect = () => ({ width } as DOMRect);
          for (const item of el.querySelectorAll<HTMLElement>('[data-header-id]')) {
            item.getBoundingClientRect = () => ({ width: item.dataset.headerId === 'fork' ? 42 : 58 } as DOMRect);
          }
        },
        'data-fit': fit.inMore.join(','),
      }, ...['fork', 'changed', 'files', 'terminal'].map(id => createElement('span', { key: id, 'data-header-id': id }, id)));
    }
    let hiddenInDelivery: string[] = [];
    const deliver = async () => {
      await act(async () => {
        delivery = true;
        for (const cb of [...callbacks, ...callbacks]) cb();
        hiddenInDelivery = [...host.querySelectorAll<HTMLElement>('[data-header-id][data-hidden="true"]')].map((e) => e.dataset.headerId!);
        delivery = false;
      });
    };
    try {
      await act(async () => { root.render(createElement(Row)); });
      const initialRenders = renders;
      // Same room: the observers fire, nothing renders.
      await deliver();
      expect(renders).toBe(initialRenders);
      expect(rendersDuringDelivery).toBe(0);
      // Less room: the items leave inside the delivery (no frame paints the old fit), and the
      // render (the "..." menu's list) comes after it, never inside it, and never a frame later.
      width = 100;
      await deliver();
      expect(hiddenInDelivery).toContain('changed');
      expect(rendersDuringDelivery).toBe(0);
      expect(host.firstElementChild?.getAttribute('data-fit')).toContain('changed');
      expect(renders).toBeGreaterThan(initialRenders);
      expect(frames.size).toBe(0);
      // Converged: the same room again renders nothing more.
      const settled = renders;
      await deliver();
      expect(renders).toBe(settled);
      // An item that resized is as deep as the items a fit hides: that fit waits for the next
      // frame, or WebKit leaves it undelivered (2026-12-01).
      itemResized = true;
      width = 500;
      await act(async () => {
        for (const cb of roCallbacks) cb();
        hiddenInDelivery = [...host.querySelectorAll<HTMLElement>('[data-header-id][data-hidden="true"]')].map((e) => e.dataset.headerId!);
      });
      expect(hiddenInDelivery).toContain('changed');
      expect(frames.size).toBe(1);
      await act(async () => { for (const [id, f] of [...frames]) { frames.delete(id); f(0); } });
      expect(host.querySelectorAll('[data-header-id][data-hidden="true"]').length).toBe(0);
      itemResized = false;
    } finally {
      await act(async () => { root.unmount(); });
      expect(frames.size).toBe(0);
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});

describe('fitToolRow', () => {
  it('owns synchronous fit state in the tool row, not in the full session panel', () => {
    const panel = fs.readFileSync(new URL('../../web/src/components/sessions/SessionPanel.tsx', import.meta.url), 'utf8');
    const row = fs.readFileSync(new URL('../../web/src/components/sessions/SessionHeaderMore.tsx', import.meta.url), 'utf8');
    expect(panel).not.toContain('useToolRowFit(');
    expect(panel).toContain('<SessionHeaderToolRow rowRef={toolRowRef} sessionId={sessionId} place={fitPlace}>');
    expect(panel).toContain('const fitPlace = inset ? `${viewPlace}:inset` : viewPlace;');
    expect(panel).toContain('controls={planComposerControls}');
    expect(panel).not.toContain('controls={composerControls()}');
    expect(row).toContain('const fit = useToolRowFit(rowRef, sessionId, place)');
    expect(row).toContain('className="session-meta-row-2"');
  });

  it('shows everything when the row fits', () => {
    const full = fitToolRow(ROW, ROW_WIDTH, OPTS);
    expect(full.visible).toEqual(ROW.map((i) => i.id));
    expect(full.inMore).toEqual([]);
    expect(full.dropped).toEqual([]);
  });

  it('treats no room as no room, not as unknown (the hooks skip rows with no width)', () => {
    // No room is the narrowest row: only what never leaves, and everything else in "...".
    expect(fitToolRow(ROW, 0, OPTS).visible).toEqual(['lock', 'expand', 'close']);
    expect(fitToolRow(ROW, -50, OPTS).visible).toEqual(['lock', 'expand', 'close']);
  });

  it('never hides Lock, Expand or Close, whatever the width', () => {
    for (const w of [427, 380, 300, 200, 152, 60, 1]) {
      const r = fitToolRow(ROW, w, OPTS);
      for (const id of ['lock', 'expand', 'close']) expect(r.visible, `${id} at ${w}px`).toContain(id);
      expect(r.inMore, `${w}px`).not.toContain('lock');
    }
  });

  it('drops the time first, and the time goes nowhere', () => {
    // 427: 1px short of everything. Chips 248 + 5 gaps 30 + time... the time (22 + a gap) is the one
    // thing that does not fit: chips without it 248 + 4 gaps 24 = 272, five buttons 110 + 4 gaps 12 = 122,
    // group gap 6 → 400. No "..." button is needed, so none is paid for.
    const r = fitToolRow(ROW, ROW_WIDTH - 1, OPTS);
    expect(r.dropped).toEqual(['time']);
    expect(r.inMore).toEqual([]);
    expect(r.visible).toEqual(['fork', 'changed', 'files', 'board', 'terminal', 'minimize', 'popout', 'lock', 'expand', 'close']);
    expect(fitToolRow(ROW, 400, OPTS).inMore).toEqual([]);
  });

  it('sends the two movable window buttons to the "..." menu before any chip leaves', () => {
    // 399: the "..." button (22 + a gap) comes with the first hidden button, and then there is
    // room for neither: chips 248 + "..." 22 + 5 gaps 30 = 300; Lock, Expand, Close 66 + 2 gaps 6 = 72;
    // group gap 6 → 378. One more button (97 + 300 + 6 = 403) does not fit.
    const r = fitToolRow(ROW, 399, OPTS);
    expect(r.inMore).toEqual(['minimize', 'popout']);
    expect(r.visible).toEqual(['fork', 'changed', 'files', 'board', 'terminal', 'lock', 'expand', 'close']);
    expect(r.dropped).toEqual(['time']);
    expect(fitToolRow(ROW, 378, OPTS).inMore).toEqual(['minimize', 'popout']);
  });

  it('moves chips into the "..." menu lowest priority first, listed before the window buttons', () => {
    // 377: Terminal goes (chips with it need 378). The room it frees takes both window buttons back:
    // Fork..Board 190 + "..." 22 + 4 gaps 24 = 236; five buttons 122; group gap 6 → 364.
    const r = fitToolRow(ROW, 377, OPTS);
    expect(r.inMore).toEqual(['terminal']);
    expect(r.visible).toEqual(['fork', 'changed', 'files', 'board', 'minimize', 'popout', 'lock', 'expand', 'close']);
    // 363 lets go of Open in new tab first (Minimize alone: 236 + 97 + 6 = 339), then of Minimize below that.
    expect(fitToolRow(ROW, 363, OPTS).inMore).toEqual(['terminal', 'popout']);
    expect(fitToolRow(ROW, 339, OPTS).inMore).toEqual(['terminal', 'popout']);
    expect(fitToolRow(ROW, 338, OPTS).inMore).toEqual(['terminal', 'minimize', 'popout']);
    // 313: Board goes; Files stays down to 262 (144 + 22 + 3 gaps 18 + 72 + 6).
    const r2 = fitToolRow(ROW, 285, OPTS);
    expect(r2.visible).toEqual(['fork', 'changed', 'files', 'lock', 'expand', 'close']);
    expect(r2.inMore).toEqual(['board', 'terminal', 'minimize', 'popout']);
    expect(fitToolRow(ROW, 262, OPTS).visible).toContain('files');
    // 152 (a 180px column): Fork + "..." + Lock, Expand, Close = 42 + 28 + 72 + 6 = 148; Changed (58 + 6) would need 212.
    const r3 = fitToolRow(ROW, 152, OPTS);
    expect(r3.visible).toEqual(['fork', 'lock', 'expand', 'close']);
    expect(r3.inMore).toEqual(['changed', 'files', 'board', 'terminal', 'minimize', 'popout']);
  });

  it('stops the chips at the first that does not fit: the order is the contract', () => {
    // 150: Fork + "..." + Lock, Expand, Close = 42 + 28 + 72 + 6 = 148; Changed (58 + 6) does not fit.
    // The two window buttons do not fit either (one more button is 148 + 25 = 173).
    const r = fitToolRow(ROW, 150, OPTS);
    expect(r.visible).toEqual(['fork', 'lock', 'expand', 'close']);
    expect(r.inMore).toEqual(['changed', 'files', 'board', 'terminal', 'minimize', 'popout']);
    expect(r.dropped).toEqual(['time']);
    // 200: Fork + "..." 70 + five buttons 122 + group gap 6 = 198: the buttons fill, the chips still stop at
    // Changed (Files, 44 wide, would need 198 + 64 + 50 and could not fit by skipping either).
    const r2 = fitToolRow(ROW, 200, OPTS);
    expect(r2.visible).toEqual(['fork', 'minimize', 'popout', 'lock', 'expand', 'close']);
    expect(r2.inMore).toEqual(['changed', 'files', 'board', 'terminal']);
  });

  it('never leaves room for a window button that is in the menu', () => {
    // The 2026-10-04 report: a gap beside the "..." menu big enough for the buttons it held. Whatever
    // the width, the room left after the visible items is smaller than one more button and its gap.
    let checked = 0;
    for (let w = 150; w <= ROW_WIDTH; w++) {
      const r = fitToolRow(ROW, w, OPTS);
      if (!r.inMore.some((id) => id === 'minimize' || id === 'popout')) continue;
      const spare = w - toolRowWidth(ROW.filter((i) => r.visible.includes(i.id)), true, OPTS);
      expect(spare, `${w}px: ${spare}px spare while a window button sits in the menu`).toBeLessThan(22 + OPTS.windowGap);
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('fills the room a wide hidden chip leaves with the window buttons (the 2026-10-04 report)', () => {
    // A 90px chip after Terminal (the report's was the heavy pill, since removed). With all five chips on
    // the row it is the first item that does not fit; the old strict prefix stopped there and left Minimize,
    // Open in new tab and Lock in the menu beside 60px of empty row.
    const wide: ToolRowItem = { id: 'wide', kind: 'chip', priority: 8, width: 90 };
    const row = ROW.filter((i) => i.id !== 'time');
    const withWide = [...row.slice(0, 5), wide, ...row.slice(5)];
    // Five chips 248 + "..." 22 + 5 gaps 30 = 300; Lock, Expand, Close 72; group gap 6 → 378, plus Minimize 25 → 403.
    const r = fitToolRow(withWide, 403, OPTS);
    expect(r.inMore).toEqual(['wide', 'popout']);
    expect(r.visible).toEqual(['fork', 'changed', 'files', 'board', 'terminal', 'minimize', 'lock', 'expand', 'close']);
    expect(fitToolRow(withWide, 428, OPTS).visible).toContain('popout');
    // The chips stay in order: the wide chip never jumps the queue, and Terminal is not evicted for it.
    for (let w = 150; w <= 540; w++) {
      const v = fitToolRow(withWide, w, OPTS).visible;
      if (v.includes('wide')) expect(v, `${w}px`).toContain('terminal');
    }
  });

  it('never brings the time back as the row narrows', () => {
    const withWide = [...ROW.slice(0, 6), { id: 'wide', kind: 'chip', priority: 8, width: 90 } as ToolRowItem, ...ROW.slice(6)];
    let seenGone = false;
    for (let w = 700; w >= 100; w--) {
      const has = fitToolRow(withWide, w, OPTS).visible.includes('time');
      if (!has) seenGone = true;
      else expect(seenGone, `the time came back at ${w}px`).toBe(false);
    }
  });

  it('keeps Lock out of the window group: it is a fixed item, like Expand and Close', () => {
    expect(TOOL_ITEMS.lock!.kind).toBe('fixed');
    expect(TOOL_ITEMS.expand!.kind).toBe('fixed');
    expect(TOOL_ITEMS.close!.kind).toBe('fixed');
    // No header button folds before the chips any more: Minimize stays like Lock (2026-12-16).
    expect(Object.entries(TOOL_ITEMS).filter(([, v]) => v.kind === 'window').map(([k]) => k).sort()).toEqual([]);
    // Open in new tab is the kebab's Window row only (2026-11-19): no header button to fold.
    expect(TOOL_ITEMS.popout).toBeUndefined();
  });

  it('puts the top chip into the menu before the "..." button would leave the row', () => {
    // Fixed 72 + "..." 22 + gap 6 = 100; Fork beside them needs 148.
    const r = fitToolRow(ROW, 120, OPTS);
    expect(r.visible).toEqual(['lock', 'expand', 'close']);
    expect(r.inMore[0]).toBe('fork');
    expect(toolRowWidth(ROW.filter((i) => r.visible.includes(i.id)), true, OPTS)).toBeLessThanOrEqual(120);
  });

  it('moves the fixed buttons that may yield into the menu, Locate first, so "..." stays on the row (180 px)', () => {
    const row: ToolRowItem[] = [
      { id: 'fork', kind: 'chip', priority: 2, width: 46 },
      { id: 'changed', kind: 'chip', priority: 3, width: 71 },
      { id: 'watch', kind: 'fixed', priority: 0, width: 28, lastResort: 2 },
      { id: 'locate', kind: 'fixed', priority: 0, width: 28, lastResort: 1 },
      { id: 'minimize', kind: 'window', priority: 8, width: 28 },
      { id: 'lock', kind: 'fixed', priority: 0, width: 28 },
      { id: 'expand', kind: 'fixed', priority: 0, width: 28 },
      { id: 'close', kind: 'fixed', priority: 0, width: 28 },
    ];
    const opts = { ...OPTS, moreWidth: 28 };
    // Five fixed buttons (152) leave no room for "..." in 151 px: Locate goes; still too wide, Watch goes.
    const narrow = fitToolRow(row, 151, opts);
    expect(narrow.visible).toEqual(['lock', 'expand', 'close']);
    expect(narrow.inMore).toEqual(['fork', 'changed', 'watch', 'locate', 'minimize']);
    expect(toolRowWidth(row.filter((i) => narrow.visible.includes(i.id)), true, opts)).toBeLessThanOrEqual(151);
    // With room for "..." beside all five, none of them yields.
    const roomy = fitToolRow(row, 200, opts);
    for (const id of ['watch', 'locate', 'lock', 'expand', 'close']) expect(roomy.visible).toContain(id);
    // Every width that holds Lock, Expand, Close and "..." (124 px): whatever is in the menu, its
    // button fits on the row with what stays.
    for (let w = 124; w <= 400; w += 7) {
      const r = fitToolRow(row, w, opts);
      if (r.inMore.length > 0) expect(toolRowWidth(row.filter((i) => r.visible.includes(i.id)), true, opts), `${w}px`).toBeLessThanOrEqual(w);
    }
  });

  it('a late Plan never pushes a host chip into the menu, at any width', () => {
    // Plan is known only once the session record has loaded, so it joins a row already on screen
    // (2026-10-11: with the top priority it took Files' place under a click aimed at Files). It sits
    // after Terminal and leaves before every host chip, so the chips shown without it stay shown.
    expect(TOOL_ITEMS.plan!.priority).toBeGreaterThan(TOOL_ITEMS.terminal!.priority);
    const plan: ToolRowItem = { id: 'plan', kind: 'chip', priority: TOOL_ITEMS.plan!.priority, width: 40 };
    const withPlan = [...ROW.slice(0, 5), plan, ...ROW.slice(5)];
    const chipsOf = (ids: string[]) => ids.filter((id) => ROW.some((i) => i.id === id && i.kind === 'chip'));
    for (let width = 30; width <= ROW_WIDTH + 60; width += 1) {
      const before = chipsOf(fitToolRow(ROW, width, OPTS).visible);
      const after = fitToolRow(withPlan, width, OPTS);
      expect(chipsOf(after.visible), `${width}px`).toEqual(before);
      // Shown only where every host chip is shown too.
      if (after.visible.includes('plan')) expect(before, `${width}px`).toEqual(chipsOf(ROW.map((i) => i.id)));
    }
    // Where the row has no room for it, Plan waits in the menu, first in line after the host chips.
    const narrow = fitToolRow(withPlan, 285, OPTS);
    expect(narrow.inMore).toEqual(['board', 'terminal', 'plan', 'minimize', 'popout']);
  });

  it('assumes a 28px button, not a chip, for a window button that has never been on screen', () => {
    // A panel drawn narrow from its first frame never shows Minimize, Open in new tab, Lock, Expand or
    // Close to be measured. 2026-10-04 they were priced like chips (44 each), so a 70px gap sat beside
    // a "..." menu that held three of them. Fork..Board 190 + 3 gaps 18 = 208; 5 buttons 140 + 4 gaps
    // 12 = 152; group gap 6 → 366 (446 at 44px each).
    const unmeasured = ROW
      .filter((i) => i.id !== 'terminal' && i.id !== 'time')
      .map((i) => (i.kind === 'window' || i.kind === 'fixed' ? { ...i, width: undefined } : i));
    expect(ASSUMED_WINDOW_WIDTH).toBe(28);
    expect(fitToolRow(unmeasured, 366, OPTS).inMore).toEqual([]);
    expect(fitToolRow(unmeasured, 365, OPTS).visible).toContain('lock');
  });

  it('assumes a short chip for a width it has not measured', () => {
    const unmeasured = ROW.map((i) => (i.id === 'board' ? { ...i, width: undefined } : i));
    // Board priced at ASSUMED_TOOL_WIDTH (44) instead of 46: the full row is 2px narrower.
    expect(fitToolRow(unmeasured, ROW_WIDTH - 2, OPTS).inMore).toEqual([]);
    expect(ASSUMED_TOOL_WIDTH).toBe(44);
  });

  it('answers the same for the same width, however often it is asked', () => {
    for (const w of [430, 400, 350, 300, 250, 212, 180, 150, 100]) {
      const a = fitToolRow(ROW, w, OPTS);
      const b = fitToolRow(ROW, w, OPTS);
      expect(b).toEqual(a);
      // Every id is accounted for exactly once.
      const all = [...a.visible, ...a.inMore, ...a.dropped].sort();
      expect(all).toEqual(ROW.map((i) => i.id).sort());
    }
  });

  it('never gains a chip as the row narrows; a window button returns only where a chip left', () => {
    const chipIds = ROW.filter((i) => i.kind === 'chip' || i.kind === 'info').map((i) => i.id);
    const shownChips = (visible: string[]) => visible.filter((id) => chipIds.includes(id));
    let previous = fitToolRow(ROW, 500, OPTS).visible;
    for (let w = 499; w >= 60; w--) {
      const now = fitToolRow(ROW, w, OPTS).visible;
      for (const id of shownChips(now)) expect(previous.includes(id), `${id} came back at ${w}px`).toBe(true);
      for (const id of ['minimize', 'popout']) {
        if (now.includes(id) && !previous.includes(id)) {
          expect(shownChips(now).length, `${id} came back at ${w}px with no chip gone`).toBeLessThan(shownChips(previous).length);
        }
      }
      previous = now;
    }
  });
});

describe('a session fact the user pinned to the tool row', () => {
  it('is a chip named by its title that leaves before every chip of the host\'s own', () => {
    const el = { dataset: { headerName: 'Time' } } as unknown as HTMLElement;
    expect(toolItemSpec(`${SLOT_ID_PREFIX}walnut-time:session-time`, el)).toEqual({ kind: 'chip', priority: 6.5, name: 'Time' });
    expect(toolItemSpec(`${SLOT_ID_PREFIX}x:y`)).toMatchObject({ name: 'Plugin' });
    expect(toolItemSpec('terminal')).toBe(TOOL_ITEMS.terminal);
    // An id the row does not know is not an item at all, so a stray attribute measures nothing.
    expect(toolItemSpec('mystery')).toBeUndefined();

    const slot = { id: `${SLOT_ID_PREFIX}walnut-time:session-time`, kind: 'chip' as const, priority: 6.5, width: 70 };
    const row = [...ROW, slot];
    // Everything fits at the full width plus the slot's 70 and a gap.
    expect(fitToolRow(row, ROW_WIDTH + 76, OPTS).inMore).toEqual([]);
    // The first chip to go is the slot, ahead of Terminal; Terminal follows only after it.
    const order: string[] = [];
    for (let w = ROW_WIDTH + 76; w >= 100; w--) {
      for (const id of fitToolRow(row, w, OPTS).inMore) if (!order.includes(id) && id !== 'minimize' && id !== 'popout') order.push(id);
    }
    expect(order.slice(0, 2)).toEqual([slot.id, 'terminal']);
  });
});

describe('Watch and Locate are window buttons of the header, not session kebab items', () => {
  it('fixed header items that need the task, drawn by SessionPanel, and gone from the session kebab', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = (f: string) => fs.readFileSync(path.join(__dirname, '../../web/src/components', f), 'utf8');
    // Fixed like Lock, Expand and Close: they stay at every column width.
    expect(TOOL_ITEMS.watch).toMatchObject({ kind: 'fixed' });
    expect(TOOL_ITEMS.locate).toMatchObject({ kind: 'fixed' });
    // That both need the task (TASK_SLOT_IDS) is pinned in session-header-record-gate.test.ts.
    const panel = src('sessions/SessionPanel.tsx');
    expect(panel).toMatch(/className="btn btn-icon btn-ghost task-action-btn session-panel-locate"[^\n]*data-header-id="locate"/);
    expect(panel).toContain('data-testid="session-locate-btn"');
    expect(panel).toMatch(/<WatchButton [^\n]*className="task-action-btn session-panel-watch" headerId="watch" testId="session-watch-btn"/);
    // The kebab lost its Locate row, and the label row's Watch pill is gone. Its one Locate row is
    // a host header's (an Org node, 2026-11-23: the header's keys moved into its kebab, headerKeys),
    // and only SessionPanel's host header asks for it.
    const menu = src('sessions/SessionMenuOpen.tsx');
    expect(menu.match(/session-menu-locate/g)?.length).toBe(1);
    expect(menu).toMatch(/keys\.locate && \(\s*<Row key="locate"/);
    expect(panel).toMatch(/headerKeys=\{hostHeader \?/);
    const watch = src('tasks/WatchToggle.tsx');
    expect(watch).not.toMatch(/export function WatchPill\b/);
    expect(watch).not.toContain('session-watch-pill');
    // The phone draws no header: its task menu keeps the Watch row.
    expect(src('tasks/TaskMenuRows.tsx')).toContain('<WatchMenuItem task={task}');
  });
});
describe('guard: no ResizeObserver callback renders React synchronously', () => {
  // A flushSync reached from an observer callback commits every update waiting then, whatever
  // component it belongs to, and a box above the observed one changing inside the callback is
  // WebKit's 'ResizeObserver loop completed with undelivered notifications'. Every file that
  // creates a ResizeObserver and calls flushSync is listed with why its flushSync is never on an
  // observer's path.
  const ALLOWED: Record<string, string> = {
    'components/common/FileThreadLayer.tsx': 'flushSync runs from its MutationObserver and effect only; its ResizeObserver goes through requestAnimationFrame (later)',
    'components/common/PageFind.tsx': 'flushSync runs in onRequest alone, when a surface asks for the bar (a Notes search hit, from its timer); its ResizeObserver only places the bar, a frame later (frameLater)',
    'components/org/useLightBar.ts': 'flushSync runs in land alone, from his press on a key of the bar, a row of its menu or a card\'s key; its ResizeObserver asks for one look a frame later (frameLater), which reads and never lands',
    'components/org/ThreadPlaces.tsx': 'flushSync runs in his press on "N more" only; its ResizeObserver reads the pane and asks for an ordinary update',
    'components/org/thread-light-opening.tsx': 'flushSync runs in his press on Show less only; its ResizeObserver stops, puts whole blocks out of sight by hand and asks for an ordinary update',
  };
  it('every file with both is listed with why', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join, relative } = await import('node:path');
    const root = join(__dirname, '../../web/src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name)) files.push(p);
      }
    };
    walk(root);
    const both = files
      .filter((f) => { const src = readFileSync(f, 'utf8'); return /new ResizeObserver\(/.test(src) && /\bflushSync\(/.test(src); })
      .map((f) => relative(root, f));
    expect(both.filter((f) => !ALLOWED[f]), 'a ResizeObserver path may reach flushSync: render as an ordinary update, or list it with why').toEqual([]);
    expect(Object.keys(ALLOWED).filter((f) => !both.includes(f)), 'a listed file no longer has both: drop it').toEqual([]);
  });
});

// Class guard (2026-11-21): the Threads chip was drawn on the tool row with no TOOL_ITEMS line,
// so the fit never priced it and a narrow column cut "Threads" under the window buttons. Every
// item the source puts on the row by a literal id must be one the fit knows.
describe('every tool row item is priced by the fit', () => {
  it('each literal data-header-id in web/src has a TOOL_ITEMS entry', async () => {
    const { readFileSync, readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(__dirname, '../../web/src');
    const ids = new Map<string, string>();
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.tsx')) for (const m of readFileSync(p, 'utf8').matchAll(/data-header-id=\{?"([a-z-]+)"/g)) ids.set(m[1], p);
      }
    };
    walk(root);
    expect(ids.size).toBeGreaterThan(5);
    const unknown = [...ids].filter(([id]) => !TOOL_ITEMS[id]).map(([id, f]) => `${id} (${f})`);
    expect(unknown, 'add each to TOOL_ITEMS in useSessionHeaderFit.ts with its kind and priority').toEqual([]);
  });
});

describe('Minimize stays on every panel header at every width a person uses', () => {
  // 2026-12-16: a 1312 px window with three panels on Home folded Minimize into "..." on two of the
  // three panels while their Fork and Changed chips stayed, so the key was missing from those headers.
  const spec = (id: string, width: number): ToolRowItem => ({ id, ...TOOL_ITEMS[id]!, width });
  const row: ToolRowItem[] = [
    spec('fork', 46), spec('changed', 71), spec('files', 44), spec('threads', 64), spec('terminal', 70),
    spec('watch', 28), spec('locate', 28), spec('minimize', 28), spec('lock', 28), spec('expand', 28), spec('close', 28),
  ];
  const opts = { ...OPTS, moreWidth: 28 };

  it('a chip goes into "..." before Minimize does, at every width', () => {
    for (let w = 120; w <= 700; w++) {
      const r = fitToolRow(row, w, opts);
      const chipShown = r.visible.some((id) => TOOL_ITEMS[id]?.kind === 'chip');
      if (chipShown) expect(r.visible, `${w}px`).toContain('minimize');
      // It yields only after Locate and Watch, in a column too narrow for the fixed keys and "...".
      if (!r.visible.includes('minimize')) {
        expect(r.visible, `${w}px`).not.toContain('locate');
        expect(r.visible, `${w}px`).not.toContain('watch');
      }
    }
    // A 330 px row (a narrow column, as with three panels side by side): Minimize shown.
    expect(fitToolRow(row, 330, opts).visible).toContain('minimize');
  });

  it('every button of the header window controls is a fixed item (a new one cannot fold before the chips)', () => {
    const src = fs.readFileSync('web/src/components/sessions/SessionPanel.tsx', 'utf8');
    const at = src.indexOf('<div className="session-panel-window-controls">');
    expect(at).toBeGreaterThan(0);
    const block = src.slice(at, src.indexOf('</div>', src.indexOf('session-panel-close', at)));
    const ids = [...block.matchAll(/data-header-id="([a-z-]+)"/g)].map((m) => m[1]!);
    // Minimize is drawn by its own key (MinimizeKey.tsx, which wears the kept-minimized look).
    expect(block).toMatch(/<MinimizeKey\b/);
    ids.push(...[...fs.readFileSync('web/src/components/sessions/MinimizeKey.tsx', 'utf8').matchAll(/data-header-id="([a-z-]+)"/g)].map((m) => m[1]!));
    expect(ids).toContain('minimize');
    for (const id of ids) expect(TOOL_ITEMS[id]?.kind, id).toBe('fixed');
    // Watch and Locate are drawn by helpers (watchButton, locateButton): fixed too.
    expect(TOOL_ITEMS.watch!.kind).toBe('fixed');
    expect(TOOL_ITEMS.locate!.kind).toBe('fixed');
  });
});
