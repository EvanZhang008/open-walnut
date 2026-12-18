/**
 * computePlacement — the fixed-dropdown placement math.
 *
 * Regression origin: the task kebab menu guessed its own height with a
 * hardcoded constant (`extraSection ? 560 : 350`). On a short window the guess
 * was far below the real height, so the "flip upward" branch still ran off the
 * bottom of the screen AND — because a position:fixed menu lives in no scroll
 * container — the overflowing items were unreachable: no scrollbar, no way to
 * click them.
 *
 * The invariants below are exactly what broke, so they are asserted directly:
 *   I1. maxHeight never exceeds the viewport (minus margins).
 *   I2. top + min(height, maxHeight) never passes the bottom margin.
 *   I3. top is never above the top margin.
 *   I4. a menu that doesn't fit gets a maxHeight SMALLER than its natural
 *       height — i.e. it is told to scroll instead of overflow.
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { act, createElement, useRef, useState } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { computePlacement, flyoutBesideHost, useMenuPlacement, type MenuPlacement, type PlacementInput } from '../../web/src/hooks/useMenuPlacement';
import { PHONE_LAYOUT_QUERY } from '../../web/src/hooks/usePhoneLayout';
import { installPanelDom, setBox, setMedia } from './helpers/panel-dom';

const GAP = 2;
const MARGIN = 8;
const MIN_HEIGHT = 180;

function place(over: Partial<PlacementInput> = {}) {
  const input: PlacementInput = {
    anchor: { top: 100, bottom: 120, right: 900 },
    naturalHeight: 300,
    menuWidth: 260,
    viewportWidth: 1440,
    viewportHeight: 900,
    gap: GAP,
    margin: MARGIN,
    minHeight: MIN_HEIGHT,
    ...over,
  };
  return { input, out: computePlacement(input) };
}

/**
 * Assert the "always on screen" invariants.
 *
 * Deliberately asserts against `out.maxHeight` — the only value the hook actually
 * writes to the DOM — rather than re-deriving the height with the implementation's
 * own `min(naturalHeight, maxHeight)` expression. Recomputing it would make the
 * assertion agree with the impl even when the impl is wrong (self-confirming), and
 * would miss the border the real box carries.
 */
function expectOnScreen(input: PlacementInput, out: { top: number; maxHeight: number }) {
  // I1: never taller than the window itself. (Not `viewportHeight - margin*2`:
  // the margins are deliberately given up before the menu is, for a window that
  // is shorter than the margins — see the zero-height describe below.)
  expect(out.maxHeight).toBeLessThanOrEqual(input.viewportHeight);
  // I2: the box the browser will render — top + the cap it was given, plus the
  // 1px border on each side that box-sizing: border-box carries — stays inside
  // the window. Epsilon because real geometry is fractional: the pre-fix E2E
  // failure read "bottom edge past viewport (746.5 > 700)".
  const BORDER_Y = 2;
  expect(out.top + out.maxHeight).toBeLessThanOrEqual(input.viewportHeight + BORDER_Y + 0.001);
  // I3: never above the top edge.
  expect(out.top).toBeGreaterThanOrEqual(0);
}

describe('computePlacement: normal case', () => {
  it('opens downward just below the anchor when it fits', () => {
    const { input, out } = place();
    expect(out.top).toBe(120 + GAP);
    expectOnScreen(input, out);
  });

  it('right-aligns to the anchor', () => {
    const { out } = place();
    expect(out.right).toBe(1440 - 900);
  });
});

describe("computePlacement: align 'start' (plugin provenance flyout, N15)", () => {
  it("puts the menu's left edge on the anchor's LEFT edge, not its right", () => {
    const { out } = place({ anchor: { top: 100, bottom: 120, left: 876, right: 900 }, align: 'start' });
    const menuLeft = 1440 - out.right - 260;
    expect(menuLeft).toBe(876);
  });

  it('falls back to right-aligned when the menu would run off the right edge', () => {
    const { out } = place({ anchor: { top: 100, bottom: 120, left: 1300, right: 1324 }, align: 'start' });
    expect(out.right).toBeGreaterThanOrEqual(MARGIN);
    expect(1440 - out.right - 260).toBeGreaterThanOrEqual(MARGIN);
  });

  it('uses the anchor right edge when no left edge is known (cursor anchors)', () => {
    const { out } = place({ anchor: { top: 100, bottom: 100, right: 500 }, align: 'start' });
    expect(1440 - out.right - 260).toBe(500);
  });
});

describe("computePlacement: edgeOverflow 'clamp' (session engine settings popover)", () => {
  // The measured case: two home columns at 1280 wide, the rightmost column's
  // "+" at x 997 (column spans 982..1280), a 480px popover, margin 12.
  const anchor = { top: 700, bottom: 728, left: 997, right: 1025 };
  const wide = { anchor, menuWidth: 480, viewportWidth: 1280, viewportHeight: 800, margin: 12, align: 'start' as const };

  it("default 'flip' falls back to right-aligned at the anchor (over the neighbouring column)", () => {
    const { out } = place(wide);
    const left = 1280 - out.right - 480;
    expect(left).toBeLessThan(982); // reaches into the column to the left
    expect(1280 - out.right).toBe(1025); // right edge at the anchor's right
  });

  it("'clamp' keeps the start side and stops at the viewport margin: the box stays over its own column", () => {
    const { out } = place({ ...wide, edgeOverflow: 'clamp' });
    expect(out.right).toBe(12);
    const left = 1280 - out.right - 480;
    expect(left).toBe(788);
    expect(left).toBeLessThanOrEqual(anchor.left); // still covers the "+" it belongs to
    expect(left + 480).toBeLessThanOrEqual(1280 - 12);
  });

  it("'clamp' changes nothing when the start-aligned box fits", () => {
    const fits = { ...wide, anchor: { top: 700, bottom: 728, left: 300, right: 328 } };
    expect(place({ ...fits, edgeOverflow: 'clamp' }).out.right).toBe(place(fits).out.right);
    expect(1280 - place({ ...fits, edgeOverflow: 'clamp' }).out.right - 480).toBe(300);
  });

  it("a single column that fills x >= 490 in a 900px window: the box ends at the right margin, not over the sidebar", () => {
    const narrow = { anchor: { top: 600, bottom: 628, left: 505, right: 533 }, menuWidth: 480, viewportWidth: 900, viewportHeight: 700, margin: 12, align: 'start' as const };
    const flipped = 900 - place(narrow).out.right - 480;
    expect(flipped).toBeLessThan(490); // the old behaviour: over the sidebar
    const clamped = 900 - place({ ...narrow, edgeOverflow: 'clamp' }).out.right - 480;
    expect(clamped).toBe(900 - 12 - 480);
  });
});

describe('computePlacement: the reported bug — tall menu, short window', () => {
  // The reported geometry: an 800px-tall viewport, the kebab in the session
  // header (bottom ≈ 90), and a two-section menu (task actions + inline date
  // picker + Session section) ≈ 770px tall. The old code estimated 560, saw
  // "710px below, that fits", opened downward at y=92 and let the last ~60px
  // hang off the bottom — unreachable, because a fixed menu has no scrollbar.
  const TALL = 770;
  const REPORTED = { naturalHeight: TALL, viewportHeight: 800, anchor: { top: 70, bottom: 90, right: 900 } };

  it('caps maxHeight below the natural height so the menu scrolls', () => {
    const { input, out } = place(REPORTED);
    expect(out.maxHeight).toBeLessThan(TALL);   // I4 — told to scroll
    expectOnScreen(input, out);
  });

  it('stays on screen even when the window is shorter than the menu', () => {
    const { input, out } = place({ naturalHeight: TALL, viewportHeight: 400, anchor: { top: 60, bottom: 80, right: 900 } });
    expect(out.maxHeight).toBeLessThan(TALL);
    expectOnScreen(input, out);
  });

  it('leaves a menu that genuinely fits uncapped', () => {
    // Sanity guard on the other side: don't start scrolling menus that were fine.
    // The cap is the room below (880 - 80 - gap - margin), above the menu's own 700px.
    const { out } = place({ naturalHeight: 700, viewportHeight: 880, anchor: { top: 60, bottom: 80, right: 900 } });
    expect(out.maxHeight).toBe(880 - 80 - GAP - MARGIN);
    expect(out.maxHeight).toBeGreaterThanOrEqual(700);
  });

  it('never returns a maxHeight larger than the viewport, even below minHeight room', () => {
    // Window shorter than minHeight (180). The naive ordering — clamp up to
    // minHeight and stop — hands back 180 in a 120px window and clips again, so
    // the viewport cap must be applied LAST and win.
    const { input, out } = place({ naturalHeight: TALL, viewportHeight: 120, anchor: { top: 40, bottom: 60, right: 900 } });
    expect(out.maxHeight).toBeLessThanOrEqual(120 - MARGIN * 2);
    expectOnScreen(input, out);
  });
});

describe('computePlacement: never returns a zero-height menu', () => {
  // The viewport cap is the last clamp, so `viewportHeight <= margin * 2` used to
  // yield maxHeight 0 — a menu showing literally nothing, strictly worse than the
  // clipping this all fixes. Reachable via a very short window (phone landscape
  // with a keyboard up) or any caller passing a large margin.
  it('a window no taller than the margins still yields a usable height', () => {
    for (const viewportHeight of [1, 10, 16, 17, 40]) {
      const { out } = place({ viewportHeight, naturalHeight: 300, anchor: { top: 5, bottom: 8, right: 900 } });
      expect(out.maxHeight, `viewportHeight=${viewportHeight}`).toBeGreaterThan(0);
    }
  });

  it('an absurd margin does not collapse the menu', () => {
    const { out } = place({ margin: 500, viewportHeight: 700, naturalHeight: 300 });
    expect(out.maxHeight).toBeGreaterThan(0);
  });
});

describe('computePlacement: flipping', () => {
  it('flips upward when there is more room above', () => {
    // Anchor near the bottom: 40px below, ~780px above.
    const { input, out } = place({ naturalHeight: 400, anchor: { top: 800, bottom: 820, right: 900 } });
    expect(out.top).toBeLessThan(800);          // opened upward
    expect(out.top + 400).toBeLessThanOrEqual(800);
    expectOnScreen(input, out);
  });

  it('does NOT flip when the menu already fits below', () => {
    const { out } = place({ naturalHeight: 200, anchor: { top: 100, bottom: 120, right: 900 } });
    expect(out.top).toBe(122);
  });

  it('flipped-but-still-too-tall stays fully on screen (the old 560-guess failure)', () => {
    // Anchored low in a short window, menu taller than BOTH sides. The old code
    // computed `rect.top - 560` and let the rest hang off the bottom.
    const { input, out } = place({ naturalHeight: 700, viewportHeight: 500, anchor: { top: 420, bottom: 440, right: 900 } });
    expectOnScreen(input, out);
  });
});

describe('computePlacement: the side is latched, not re-decided per scroll frame', () => {
  // place() re-runs on every rAF scroll frame. Re-deciding the side there made a
  // tall menu teleport: measured 354px of jump for 5px of trigger movement as the
  // trigger crossed the viewport midpoint. forceSide freezes the first decision.
  const TALL = 770;
  const VH = 700;

  it('without a forced side, a 5px scroll across the midpoint flips the menu', () => {
    const a = place({ naturalHeight: TALL, viewportHeight: VH, anchor: { top: 340, bottom: 360, right: 900 } }).out;
    const b = place({ naturalHeight: TALL, viewportHeight: VH, anchor: { top: 345, bottom: 365, right: 900 } }).out;
    expect(a.side).toBe('down');
    expect(b.side).toBe('up');
    expect(Math.abs(b.top - a.top)).toBeGreaterThan(300);   // the jump this guards against
  });

  it('with the side latched, the same scroll only moves the menu by the scroll amount', () => {
    const base = { naturalHeight: TALL, viewportHeight: VH, forceSide: 'down' as const };
    const a = place({ ...base, anchor: { top: 340, bottom: 360, right: 900 } }).out;
    const b = place({ ...base, anchor: { top: 345, bottom: 365, right: 900 } }).out;
    expect(b.side).toBe('down');
    expect(Math.abs(b.top - a.top)).toBeLessThanOrEqual(5);
  });

  it('a latched side still keeps the menu on screen', () => {
    // Latched 'down' while the trigger sits near the bottom: the clamp has to
    // rescue it, since the flip no longer can.
    const { input, out } = place({
      naturalHeight: 500, viewportHeight: VH, forceSide: 'down',
      anchor: { top: 640, bottom: 660, right: 900 },
    });
    expect(out.side).toBe('down');
    expectOnScreen(input, out);
  });
});

describe('computePlacement: horizontal clamping', () => {
  it('keeps the left edge on screen for a narrow viewport', () => {
    const { out } = place({ viewportWidth: 320, menuWidth: 260, anchor: { top: 100, bottom: 120, right: 300 } });
    // right must be small enough that left = vw - right - width >= margin
    expect(320 - out.right - 260).toBeGreaterThanOrEqual(MARGIN);
  });

  it('never lets the menu hang off the right edge', () => {
    const { out } = place({ anchor: { top: 100, bottom: 120, right: 1500 } });
    expect(out.right).toBeGreaterThanOrEqual(MARGIN);
  });
});

describe('computePlacement: pre-measurement pass', () => {
  it('yields a usable box before the menu has mounted (height 0)', () => {
    const { input, out } = place({ naturalHeight: 0, menuWidth: 0 });
    expect(out.maxHeight).toBeGreaterThan(0);
    expectOnScreen(input, out);
  });
});

describe('computePlacement: cursor anchor (right-click a task row)', () => {
  it('treats a zero-height anchor as the cursor point', () => {
    const { input, out } = place({ anchor: { top: 300, bottom: 300, right: 640 }, naturalHeight: 300 });
    expect(out.top).toBe(302);
    expect(out.right).toBe(1440 - 640);
    expectOnScreen(input, out);
  });

  it('a cursor near the bottom edge still gets a fully visible menu', () => {
    const { input, out } = place({ anchor: { top: 860, bottom: 860, right: 640 }, naturalHeight: 500 });
    expectOnScreen(input, out);
  });
});

describe('computePlacement: the cap is the room, not the height measured at open', () => {
  // Measured 2026-11-23 in WebKit at 1512x920: a task row's right-click menu mounted at 421px
  // (+2 border), its "More fields" group arrived 20 ms later and made it 453px. A cap equal to the
  // first measure hid "Delete" behind a scrollbar with 585px of room below, until a re-measure that
  // waited on two animation frames (300 to 500 ms there, never on one load).
  const ROW_MENU = {
    anchor: { top: 325, bottom: 325, right: 122 }, menuWidth: 326, viewportWidth: 1512, viewportHeight: 920,
    align: 'left' as const,
  };

  it('a menu measured before a late row arrives still has room for that row', () => {
    const { out } = place({ ...ROW_MENU, naturalHeight: 423 });
    expect(out.maxHeight).toBe(920 - 325 - GAP - MARGIN);
    expect(out.maxHeight).toBeGreaterThanOrEqual(453);
  });

  it('the late row changes nothing: same box before and after it arrives', () => {
    const before = place({ ...ROW_MENU, naturalHeight: 423 }).out;
    const after = place({ ...ROW_MENU, naturalHeight: 453, forceSide: before.side }).out;
    expect(after).toEqual(before);
  });

  it('opening upward, the cap is the room under its top, so growing never runs off the bottom', () => {
    const { input, out } = place({ anchor: { top: 700, bottom: 700, right: 640 }, naturalHeight: 400, viewportHeight: 900 });
    expect(out.side).toBe('up');
    expect(out.top).toBe(700 - GAP - 400);
    expect(out.maxHeight).toBe(900 - out.top - MARGIN);
    expect(out.maxHeight).toBeGreaterThan(400);
    expectOnScreen(input, out);
  });
});

describe('computePlacement: idempotence (ResizeObserver re-measure must not ratchet)', () => {
  // The hook applies maxHeight to the very element a ResizeObserver watches, so
  // place() runs again on every cap change. Convergence rests on scrollHeight
  // being cap-independent — verified in a real Chromium: an element with 801px of
  // content reports scrollHeight 801 whether max-height is unset, 300px or 150px.
  it('re-running with the same natural height returns the same box', () => {
    const args = { naturalHeight: 700, viewportHeight: 880, anchor: { top: 60, bottom: 80, right: 900 } };
    const first = place(args).out;
    const second = place(args).out;
    expect(second).toEqual(first);
  });

  it('does not ratchet even if a caller mistakenly feeds the capped height back', () => {
    // Guards the failure mode directly: if the impl ever read a CLAMPED height
    // (offsetHeight/clientHeight) instead of scrollHeight, each pass would shrink
    // the menu further. Feeding maxHeight back in must reach a fixed point.
    const base = { viewportHeight: 800, anchor: { top: 70, bottom: 90, right: 900 } };
    let h = 770;
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) {
      h = place({ ...base, naturalHeight: h }).out.maxHeight;
      seen.push(h);
    }
    // Converged after the first pass, and never collapsed toward zero.
    expect(new Set(seen).size).toBe(1);
    expect(h).toBeGreaterThan(MIN_HEIGHT);
  });
});

describe('computePlacement: a box inside a timeline (the passage Comment box, 2026-11-04)', () => {
  // The box opens in a gap under its passage and must stay inside the timeline:
  // the timeline's box is the viewport (top inset = its top, height = its bottom).
  const timeline = { topInset: 60, viewportHeight: 780 };

  it('sits right under its block when the gap is in view', () => {
    const { out } = place({ anchor: { top: 400, bottom: 420, right: 300 }, naturalHeight: 90, forceSide: 'down', minHeight: 28, ...timeline });
    expect(out.top).toBe(420 + GAP);
  });

  it('never runs past the timeline bottom onto the composer, even forced down, and is never squeezed', () => {
    // minHeight at least the box's height: it slides up to stay whole instead of shrinking to a sliver.
    const { out } = place({ anchor: { top: 740, bottom: 760, right: 300 }, naturalHeight: 90, forceSide: 'down', minHeight: 160, ...timeline });
    expect(out.maxHeight).toBeGreaterThanOrEqual(90);
    expect(out.top + 90).toBeLessThanOrEqual(timeline.viewportHeight - MARGIN);
  });

  it('never rises above the timeline top', () => {
    const { out } = place({ anchor: { top: 20, bottom: 30, right: 300 }, naturalHeight: 90, forceSide: 'up', minHeight: 28, ...timeline });
    expect(out.top).toBeGreaterThanOrEqual(timeline.topInset + MARGIN);
  });
});

describe('computePlacement: horizontal boxes (the selection bar over its timeline)', () => {
  // A timeline whose text column is x 500..900 inside a padding box 300..920: a
  // panel in the padding (Tree Mode's Questions list) and the scrollbar past 920.
  const boxes = [{ left: 500, right: 900 }, { left: 300, right: 920 }];
  const leftOf = (out: { right: number }, width = 260) => 1440 - out.right - width;

  it('a centred bar near the column edge is held inside the column, not over the panel', () => {
    const { out } = place({ anchor: { top: 100, bottom: 120, left: 510, right: 520 }, align: 'center', boxes });
    expect(leftOf(out)).toBe(500 + MARGIN);
  });

  it('a start-aligned menu at the column right edge stops at the column, not over the scrollbar', () => {
    const { out } = place({ anchor: { top: 100, bottom: 120, left: 860, right: 880 }, align: 'start', edgeOverflow: 'clamp', boxes });
    expect(leftOf(out) + 260).toBe(900 - MARGIN);
  });

  it('too wide for the column: the padding box; too wide for both: the viewport', () => {
    const wide = place({ anchor: { top: 100, bottom: 120, left: 510, right: 520 }, align: 'center', menuWidth: 500, boxes });
    expect(leftOf(wide.out, 500)).toBe(300 + MARGIN);
    const wider = place({ anchor: { top: 100, bottom: 120, left: 510, right: 520 }, align: 'center', menuWidth: 700, boxes });
    expect(leftOf(wider.out, 700)).toBe(515 - 350);
  });

  it('no boxes: the viewport, as before', () => {
    const { out } = place({ anchor: { top: 100, bottom: 120, left: 510, right: 520 }, align: 'center' });
    expect(leftOf(out)).toBe(515 - 130);
  });
});

// A pill in the session menu's first row (SessionMenuOpen headerPills, data-flyouts-beside) opens its
// list beside the menu, never over the menu's rows (2026-11-23 review of the Org node's narrow header).
describe('flyoutBesideHost', () => {
  const host = { left: 500, right: 860 };
  const trigger = { top: 60 };
  it('left of the host when it fits there: right edge at the host, top at the trigger', () => {
    const at = flyoutBesideHost(host, trigger, 300, 1280, 2, 8)!;
    expect(at.align).toBe('right');
    const out = computePlacement({ anchor: at.anchor, naturalHeight: 200, menuWidth: 300, viewportWidth: 1280, viewportHeight: 900, gap: 2, margin: 8, minHeight: 120, align: at.align });
    expect(1280 - out.right).toBe(498);
    expect(out.top).toBe(60);
  });
  it('right of the host when the left has no room', () => {
    const at = flyoutBesideHost({ left: 100, right: 460 }, trigger, 300, 1280, 2, 8)!;
    expect(at.align).toBe('left');
    const out = computePlacement({ anchor: at.anchor, naturalHeight: 200, menuWidth: 300, viewportWidth: 1280, viewportHeight: 900, gap: 2, margin: 8, minHeight: 120, align: at.align });
    expect(1280 - out.right - 300).toBe(462);
  });
  it('neither side has the whole width: the roomier one, its width capped to that room, beside the host', () => {
    const at = flyoutBesideHost({ left: 390, right: 748 }, trigger, 460, 800, 2, 8)!;
    expect(at.align).toBe('right');
    expect(at.maxWidth).toBe(380);
    // Measured again at the capped width, it picks the same side and cap: the passes agree.
    expect(flyoutBesideHost({ left: 390, right: 748 }, trigger, 380, 800, 2, 8)).toEqual(at);
    const out = computePlacement({ anchor: at.anchor, naturalHeight: 200, menuWidth: 380, viewportWidth: 800, viewportHeight: 900, gap: 2, margin: 8, minHeight: 120, align: at.align, edgeOverflow: 'clamp' });
    expect(800 - out.right).toBe(388);
  });
  it('too little room on both sides: its own width, slid into the window', () => {
    const at = flyoutBesideHost({ left: 200, right: 600 }, trigger, 460, 800, 2, 8)!;
    expect(at.maxWidth).toBeUndefined();
  });
  it('not measured yet: no override', () => {
    expect(flyoutBesideHost(host, trigger, 0, 1280, 2, 8)).toBeNull();
  });
});

describe('heightCap: a long list stops at its cap and still hangs against its anchor', () => {
  it('a 5000px list opened near the window bottom is capped, and sits against the anchor, not the window edge', () => {
    const { out } = place({ anchor: { top: 800, bottom: 820, right: 900 }, naturalHeight: 5000, heightCap: 292 });
    expect(out.side).toBe('up');
    expect(out.maxHeight).toBeLessThanOrEqual(292);
    // Its bottom edge is the anchor's top less the gap: top + the capped height.
    expect(out.top + 292).toBe(800 - GAP);
  });
  it('without the cap the same list fills the window (the reason for the option)', () => {
    const { out } = place({ anchor: { top: 800, bottom: 820, right: 900 }, naturalHeight: 5000 });
    expect(out.top).toBe(MARGIN);
  });
  it('a list shorter than the cap keeps its own height', () => {
    const { out } = place({ naturalHeight: 150, heightCap: 292 });
    expect(out.maxHeight).toBeLessThanOrEqual(292);
    expect(out.top).toBe(120 + GAP);
  });
});

/**
 * The hook's own state, mounted with real React over linkedom (no layout: the menu's box is given).
 *
 * The placement effect runs for a menu that is closed too: as its owner mounts, and when the window
 * turns as narrow as a phone or wide again (the bounds it places in change). It used to set "no
 * placement" each time, which a closed menu already held. React keeps such a set in the hook's
 * queue with its lane, and the owner's next draw in another lane passes over it and then runs the
 * owner's body once more for it alone: every closed menu cost its owner a second run on the first
 * draw after it mounted and after each such turn of the window (2026-12-18: the task menu's owner
 * in every chat header, on the first task update after the window turned narrow). So a closed
 * menu that holds no placement is not set to none again; the ref that says so is written with
 * every set of the placement, which the last test here holds in the source.
 */
describe('useMenuPlacement: what it sets, and when', () => {
  interface Owner {
    /** How often the owner's body ran. */
    runs: number;
    placement: MenuPlacement | null;
    /** Opens the menu at a point of the window (a right-click), or closes it. */
    menu: (at: { x: number; y: number } | null) => void;
    /** A draw of the owner for a reason of its own. */
    draw: () => void;
  }
  const MENU = { width: 260, height: 300 };
  let unmount: (() => void) | undefined;

  function MenuOwner({ owner }: { owner: Owner }) {
    owner.runs += 1;
    const [at, setAt] = useState<{ x: number; y: number } | null>(null);
    const [, setN] = useState(0);
    const trigger = useRef<HTMLButtonElement | null>(null);
    const menu = useRef<HTMLDivElement | null>(null);
    owner.menu = setAt;
    owner.draw = () => setN((n) => n + 1);
    owner.placement = useMenuPlacement(at !== null, trigger, menu, { anchorPoint: at });
    return createElement('div', null,
      createElement('button', { ref: trigger }),
      at !== null ? createElement('div', { ref: (el: HTMLDivElement | null) => { menu.current = el; if (el) setBox(el, MENU.width, MENU.height); } }) : null);
  }

  async function mountOwner(): Promise<Owner> {
    const owner: Owner = { runs: 0, placement: null, menu: () => {}, draw: () => {} };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    unmount = () => root.unmount();
    await act(async () => { root.render(createElement(MenuOwner, { owner })); });
    return owner;
  }
  /** One draw the owner asks for: how often its body ran for it. */
  async function runsOfOneDraw(owner: Owner): Promise<number> {
    const before = owner.runs;
    await act(async () => { owner.draw(); });
    return owner.runs - before;
  }

  beforeAll(() => { installPanelDom(); });
  afterEach(async () => {
    await act(async () => { unmount?.(); });
    unmount = undefined;
    setMedia(PHONE_LAYOUT_QUERY, false);
    document.body.innerHTML = '';
  });

  it('a menu that never opened sets nothing: its owner runs once a draw, after it mounts and after the window turns narrow and wide', async () => {
    const owner = await mountOwner();
    expect(owner.runs, 'runs of the owner as it mounts').toBe(1);
    expect(await runsOfOneDraw(owner), 'the first draw after it mounted').toBe(1);
    for (const narrow of [true, false, true]) {
      setMedia(PHONE_LAYOUT_QUERY, narrow);
      const turn = narrow ? 'as narrow as a phone' : 'wide again';
      expect(await runsOfOneDraw(owner), `the draw in which the window is ${turn}`).toBe(1);
      expect(await runsOfOneDraw(owner), `the draw after the window turned ${turn}`).toBe(1);
    }
    expect(owner.placement).toBeNull();
  });

  it('opened it is placed against its point, closed it holds no placement, and a new point is placed anew: no side kept from the last', async () => {
    const owner = await mountOwner();
    const low = { x: 900, y: 880 };
    const high = { x: 900, y: 120 };
    const want = (at: { x: number; y: number }) => {
      const out = computePlacement({
        anchor: { top: at.y, bottom: at.y, right: at.x }, naturalHeight: MENU.height, menuWidth: MENU.width,
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, gap: GAP, margin: MARGIN, minHeight: MIN_HEIGHT,
      });
      return { top: out.top, right: out.right, maxHeight: out.maxHeight, side: out.side };
    };
    expect([want(low).side, want(high).side], 'the two points open to different sides').toEqual(['up', 'down']);
    const rounds: string[] = [];
    for (let round = 0; round < 4; round++) {
      const seen: Array<MenuPlacement | null> = [];
      for (const at of [low, null, high, null]) {
        await act(async () => { owner.menu(at); });
        seen.push(owner.placement);
      }
      expect(seen, `round ${round}: placed low, closed, placed high, closed`).toEqual([want(low), null, want(high), null]);
      rounds.push(JSON.stringify(seen));
    }
    expect(new Set(rounds).size, 'every round gives the same').toBe(1);
    // A point changed while the menu stays open (a second right-click): placed anew too.
    await act(async () => { owner.menu(low); });
    await act(async () => { owner.menu(high); });
    expect(owner.placement).toEqual(want(high));
    await act(async () => { owner.menu(null); });
    expect(owner.placement).toBeNull();
    // Closed again, it costs its owner no second run on the next draw.
    expect(await runsOfOneDraw(owner), 'the first draw after it closed').toBe(1);
  });

  it('every set of the placement is written beside the ref that says one is held', () => {
    const lines = fs.readFileSync(path.resolve('web/src/hooks/useMenuPlacement.ts'), 'utf-8').split('\n');
    const sets = lines.map((line, i) => ({ line, i })).filter(({ line }) => /\bsetPlacement\(/.test(line));
    expect(sets.length, 'the places that set the placement: to none as the menu closes, and where it is measured').toBe(2);
    for (const { line, i } of sets) {
      // On the same line, or the one before it.
      const beside = `${lines[i - 1] ?? ''}\n${line}`;
      expect(beside, `line ${i + 1}: a set of the placement with no write of placedRef beside it: a closed menu would be set to none again, or never`).toMatch(/placedRef\.current = (true|false);/);
    }
    // Set to none only where the ref said a placement was held.
    expect(lines.join('\n')).toMatch(/if \(placedRef\.current\) \{ placedRef\.current = false; setPlacement\(null\); \}/);
  });
});
