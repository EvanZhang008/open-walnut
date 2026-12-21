/**
 * A full-screen session's side edges drag it wider or narrower, and the chat's margin inside
 * stays the same (the user, 2026-11-23, by voice: in full screen "I want this page at its side
 * to be draggable ... default OK that width, but I can drag it a bit wider. But this margin
 * stays the same"). components/sessions/SheetWidthEdges.tsx.
 *
 * Scenarios: the default width is the sheet's own; a drag on the right edge widens both sides
 * (the sheet stays centred) and the chat's gutter is unchanged; a drag on the left edge
 * narrows it, never under the minimum; the width is kept after leaving and entering full
 * screen; a double-click puts back the default; past the window it stops short of the edge.
 */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { MOCK_SESSION_ID as SID, mockSession, open } from './mock-session-harness';
import { pressHeaderTool } from './header-tool-helpers';
import { isolateUiPrefsContext } from './status-section-helpers';

// The page area these windows are measured in starts at the collapsed rail: a sidebar another spec
// left open in the shared fixture's prefs took 240px of it (2026-12-19, CI), so this file reads
// prefs of its own (tests/web/browser-spec-isolation-guard.test.ts, rule 8).
test.beforeEach(async ({ context }) => { await isolateUiPrefsContext(context); });

const SHOTS = process.env.SHEET_WIDTH_SHOTS ?? '/tmp/sheet-width';
const at = (n: number) => new Date(Date.UTC(2026, 10, 23, 1, 0, n)).toISOString();
const HISTORY = [
  { role: 'user', text: 'SW_ASK how wide can this get?', timestamp: at(0) },
  { role: 'assistant', text: `SW_REPLY ${'Every line of this reply runs the width of the chat so its margin is easy to measure. '.repeat(6)}`, msgId: 'sw-a1', timestamp: at(30) },
];

/**
 * The review column drawn open or not, as the chat says it: on its history, and on the sheet around
 * it (hooks/useSheetMark.ts `data-review-open`, the mark the sheet's rule reads). The chat writes
 * both from one state (hooks/useReviewSidebar.ts); a column opened for real is
 * session-thread-review-sidebar.spec.ts.
 */
async function reviewColumn(panel: Locator, open: boolean): Promise<void> {
  await panel.evaluate((p, on) => {
    const history = p.querySelector('.session-history')!;
    if (on) { history.setAttribute('data-review-sidebar', 'open'); p.setAttribute('data-review-open', ''); }
    else { history.removeAttribute('data-review-sidebar'); p.removeAttribute('data-review-open'); }
  }, open);
}

async function geometry(panel: Locator) {
  return panel.evaluate((p) => {
    const box = p.getBoundingClientRect();
    const hist = p.querySelector('.session-history') as HTMLElement;
    const body = hist.querySelector('.session-msg-assistant .markdown-body') as HTMLElement;
    const b = body.getBoundingClientRect();
    return { left: box.left, right: box.right, width: box.width, gutterLeft: b.left - box.left, gutterRight: box.right - b.right, view: window.innerWidth };
  });
}

/**
 * The full-screen sheet holds still and its edges caught up with it: no transition runs on it, its
 * box is the same two frames apart, and the right edge (placed from the sheet's measured box, a
 * frame and a render after the box changed) sits on the sheet's right side and names its width.
 * What a step changed (a drag, a key, the review column, a view beside the chat) is read after
 * this, never after a fixed wait: on a loaded runner the measure lands later than any fixed wait.
 */
async function settled(page: Page) {
  const sheet = page.locator('.session-panel.open-walnut-fullscreen');
  await expect.poll(() => sheet.evaluate((p) => new Promise<string>((resolve) => {
    const box = () => { const b = p.getBoundingClientRect(); return `${b.left},${b.top},${b.width},${b.height}`; };
    const first = box();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (p.getAnimations().length > 0 || box() !== first) { resolve('moving'); return; }
      const edge = document.querySelector<HTMLElement>('[data-testid="sheet-width-edge-right"]');
      if (!edge || edge.hidden) { resolve('no edge'); return; }
      const b = p.getBoundingClientRect();
      const grow = parseFloat(getComputedStyle(p).getPropertyValue('--fullscreen-review-grow')) || 0;
      const named = Math.min(Number(edge.getAttribute('aria-valuemax')), Math.round(b.width - grow));
      const edgeLeft = edge.getBoundingClientRect().left;
      const now = Number(edge.getAttribute('aria-valuenow'));
      const placed = Math.abs(edgeLeft - b.right) <= 1 && now === named;
      resolve(placed ? 'still' : `edges behind the sheet: edge at ${edgeLeft} naming ${now}, sheet ends at ${b.right} and is ${named} wide`);
    }));
  })), { message: 'the sheet holds still and its edges caught up' }).toBe('still');
}

async function dragEdge(page: Page, edge: Locator, dx: number) {
  const b = (await edge.boundingBox())!;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
  await settled(page);
}

test('a full-screen session drags wider and narrower from its side edges, keeping its margin', async ({ page }) => {
  await mockSession(page, HISTORY, 'idle');
  const hist = await open(page);
  await page.setViewportSize({ width: 1512, height: 920 });
  await expect(hist).toContainText('SW_REPLY', { timeout: 60_000 });
  const panel = page.locator(`.session-panel[data-session-id="${SID}"]`);
  await panel.getByRole('button', { name: 'Expand session to full screen' }).click();
  await expect(panel).toHaveClass(/open-walnut-fullscreen/);
  await settled(page);

  const base = await geometry(panel);
  const right = page.getByTestId('sheet-width-edge-right');
  const left = page.getByTestId('sheet-width-edge-left');
  await expect(right).toBeVisible();
  expect(await right.evaluate((e) => getComputedStyle(e).cursor)).toBe('ew-resize');

  // Wider from the right edge: both sides move, the sheet stays centred, the gutter holds.
  await dragEdge(page, right, 25);
  const wide = await geometry(panel);
  expect(wide.width - base.width, 'the sheet widened by both sides').toBeGreaterThan(40);
  expect(Math.abs((wide.left - base.left) + (wide.right - base.right)), 'both sides moved alike: the sheet stays centred').toBeLessThanOrEqual(2);
  expect(Math.abs(wide.gutterLeft - base.gutterLeft), "the chat's left margin stays the same").toBeLessThanOrEqual(1);
  expect(Math.abs(wide.gutterRight - base.gutterRight), "the chat's right margin stays the same").toBeLessThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}/wide.png` }).catch(() => {});

  // Past the window: it stops short of the edge.
  await dragEdge(page, right, 400);
  const max = await geometry(panel);
  expect(max.left, 'room is left at the window edge').toBeGreaterThanOrEqual(11);
  expect(max.view - max.right).toBeGreaterThanOrEqual(11);

  // Narrower from the left edge, never under the minimum.
  await dragEdge(page, left, 700);
  const narrow = await geometry(panel);
  expect(narrow.width, 'the sheet keeps its minimum width').toBeGreaterThanOrEqual(639);
  expect(narrow.width).toBeLessThan(base.width);
  expect(Math.abs(narrow.gutterLeft - base.gutterLeft), "the chat's margin stays the same when narrow").toBeLessThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}/narrow.png` }).catch(() => {});

  // Kept: out of full screen and back, the same width.
  await panel.getByRole('button', { name: 'Collapse session' }).click();
  await expect(panel).not.toHaveClass(/open-walnut-fullscreen/);
  await panel.getByRole('button', { name: 'Expand session to full screen' }).click();
  await expect(panel).toHaveClass(/open-walnut-fullscreen/);
  await settled(page);
  expect(Math.abs((await geometry(panel)).width - narrow.width), 'the width is kept for the next full screen').toBeLessThanOrEqual(1);

  // A double-click puts back the default.
  await left.dblclick();
  await settled(page);
  expect(Math.abs((await geometry(panel)).width - base.width), 'a double-click puts back the default width').toBeLessThanOrEqual(1);
});

test('the edges stay off the scrollbar, Escape cancels a drag only, a still press keeps nothing, keys step it, the review column adds on top', async ({ page }) => {
  await mockSession(page, HISTORY, 'idle');
  const hist = await open(page);
  await page.setViewportSize({ width: 1512, height: 920 });
  await expect(hist).toContainText('SW_REPLY', { timeout: 60_000 });
  await page.evaluate(() => localStorage.removeItem('walnut:session-sheet-width'));
  const panel = page.locator(`.session-panel[data-session-id="${SID}"]`);
  await panel.getByRole('button', { name: 'Expand session to full screen' }).click();
  await expect(panel).toHaveClass(/open-walnut-fullscreen/);
  await settled(page);
  const base = await geometry(panel);
  const right = page.getByTestId('sheet-width-edge-right');
  const left = page.getByTestId('sheet-width-edge-left');
  const kept = () => page.evaluate(() => localStorage.getItem('walnut:session-sheet-width'));

  // Both edges sit outside the sheet, so the chat's scrollbar inside its right edge stays the history's.
  const r = (await right.boundingBox())!, l = (await left.boundingBox())!;
  expect(r.x, 'the right edge starts at the sheet\'s right side').toBeGreaterThanOrEqual(base.right - 1);
  expect(l.x + l.width, 'the left edge ends at the sheet\'s left side').toBeLessThanOrEqual(base.left + 1);
  const atScrollbar = await panel.evaluate((p) => {
    const h = p.querySelector('.session-history') as HTMLElement;
    const b = h.getBoundingClientRect();
    return document.elementFromPoint(b.right - 3, b.top + b.height / 2)?.closest('.session-history') === h;
  });
  expect(atScrollbar, 'a point on the scrollbar hits the history, not an edge').toBe(true);

  // Escape mid-drag: the width before the drag, still full screen, nothing kept.
  const rb = (await right.boundingBox())!;
  await page.mouse.move(rb.x + 4, rb.y + 300);
  await page.mouse.down();
  await page.mouse.move(rb.x + 80, rb.y + 300, { steps: 4 });
  // Moves land on the next frame (the drag hook coalesces them).
  await expect.poll(async () => (await geometry(panel)).width).toBeGreaterThan(base.width + 40);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await settled(page);
  await expect(panel, 'Escape ends the drag, not full screen').toHaveClass(/open-walnut-fullscreen/);
  expect(Math.abs((await geometry(panel)).width - base.width), 'Escape puts back the width before the drag').toBeLessThanOrEqual(1);
  expect(await kept()).toBeNull();

  // A press that never moves keeps nothing.
  await page.mouse.move(rb.x + 4, rb.y + 300);
  await page.mouse.down();
  await page.mouse.up();
  expect(await kept(), 'a still press keeps no width').toBeNull();

  // Keys on a focused edge: the outward arrow widens, the inward one narrows, Home is the default.
  await right.focus();
  await page.keyboard.press('ArrowRight');
  const stepped = await geometry(panel);
  expect(stepped.width - base.width).toBeGreaterThan(40);
  expect(Math.abs(stepped.gutterRight - base.gutterRight), 'the margin holds when a key steps it').toBeLessThanOrEqual(1);
  await expect(right).toHaveAttribute('aria-valuenow', String(Math.round(stepped.width)));
  await left.focus();
  await page.keyboard.press('ArrowRight');
  expect(Math.abs((await geometry(panel)).width - base.width), 'the left edge\'s inward arrow narrows it back').toBeLessThanOrEqual(2);
  await page.keyboard.press('Home');
  expect(await kept(), 'Home forgets the width').toBeNull();

  // With the review column open the sheet grows outward by it; a drag inward still narrows it.
  await dragEdge(page, left, -60);
  const dragged = await geometry(panel);
  await reviewColumn(panel, true);
  await settled(page);
  const withReview = await geometry(panel);
  expect(withReview.width, 'the review column adds its room on top of the dragged width').toBeGreaterThan(dragged.width + 100);
  // The edges sit in the page body, placed from the sheet's measured box: wait for that measure.
  await expect.poll(async () => Math.round((await right.boundingBox())!.x - (await panel.boundingBox())!.x - (await panel.boundingBox())!.width), { message: 'the right edge follows the grown sheet' }).toBe(0);
  await dragEdge(page, right, -20);
  const inward = await geometry(panel);
  expect(inward.width, 'a drag inward narrows the sheet with the review column open').toBeLessThan(withReview.width);
  expect(withReview.width - inward.width).toBeLessThanOrEqual(60);
});

test('a drag made while the review column is open keeps the chat margin of the default width once it closes', async ({ page }) => {
  await mockSession(page, HISTORY, 'idle');
  const hist = await open(page);
  // 1200: the default margin here is under 40px (4% of the sheet), so a margin taken from the
  // sheet the review column widened would show.
  await page.setViewportSize({ width: 1200, height: 860 });
  await expect(hist).toContainText('SW_REPLY', { timeout: 60_000 });
  await page.evaluate(() => localStorage.removeItem('walnut:session-sheet-width'));
  const panel = page.locator(`.session-panel[data-session-id="${SID}"]`);
  await panel.getByRole('button', { name: 'Expand session to full screen' }).click();
  await expect(panel).toHaveClass(/open-walnut-fullscreen/);
  await settled(page);
  const base = await geometry(panel);
  await reviewColumn(panel, true);
  await settled(page);
  // At this window the review column already takes the sheet to the window's gutter: a drag in.
  await dragEdge(page, page.getByTestId('sheet-width-edge-right'), -60);
  await reviewColumn(panel, false);
  await settled(page);
  const after = await geometry(panel);
  expect(after.width, 'the drag narrowed the sheet').toBeLessThan(base.width - 40);
  expect(Math.abs(after.gutterLeft - base.gutterLeft), "the chat's left margin is the default one").toBeLessThanOrEqual(0.5);
  expect(Math.abs(after.gutterRight - base.gutterRight), "the chat's right margin is the default one, not the review column's room").toBeLessThanOrEqual(0.5);
  const edge = page.getByTestId('sheet-width-edge-right');
  await expect(edge).toHaveAttribute('aria-valuenow', String(Math.round(after.width)));
  expect(Number(await edge.getAttribute('aria-valuemax')), 'the range tops out short of the window').toBeLessThanOrEqual(1200 - 56 - 24);
});

test('a window too small for the review column and the minimum keeps nothing a drag cannot show', async ({ page }) => {
  await mockSession(page, HISTORY, 'idle');
  const hist = await open(page);
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(hist).toContainText('SW_REPLY', { timeout: 60_000 });
  await page.evaluate(() => localStorage.removeItem('walnut:session-sheet-width'));
  const panel = page.locator(`.session-panel[data-session-id="${SID}"]`);
  await panel.getByRole('button', { name: 'Expand session to full screen' }).click();
  await expect(panel).toHaveClass(/open-walnut-fullscreen/);
  await reviewColumn(panel, true);
  await settled(page);
  const edge = page.getByTestId('sheet-width-edge-right');
  const [now, min, max] = await Promise.all(['aria-valuenow', 'aria-valuemin', 'aria-valuemax'].map(async (a) => Number(await edge.getAttribute(a))));
  expect(min, 'the range is one the window can show').toBeLessThanOrEqual(max);
  expect(now).toBeGreaterThanOrEqual(min);
  expect(now).toBeLessThanOrEqual(max);
  // Outward there is no room: the sheet stays as it is and nothing is kept.
  await dragEdge(page, edge, 200);
  expect(await page.evaluate(() => localStorage.getItem('walnut:session-sheet-width')), 'a drag the sheet could not show keeps nothing').toBeNull();
  await dragEdge(page, edge, -30);
  const kept = await page.evaluate(() => localStorage.getItem('walnut:session-sheet-width'));
  if (kept !== null) expect(Number(kept), 'a kept width is one the sheet showed').toBeLessThanOrEqual(max);
});

test('with a view open beside the chat (Files, Changed, Drawing...) the full-screen sheet still drags wider and narrower', async ({ page }) => {
  // 2026-11-29, the user, on a full screen with Drawing open beside the chat: "I said there shoudl
  // be adjsut drag for the full scnen but why not?". His window: 2560 wide.
  await mockSession(page, HISTORY, 'idle');
  const hist = await open(page);
  await page.setViewportSize({ width: 2560, height: 1400 });
  await expect(hist).toContainText('SW_REPLY', { timeout: 60_000 });
  await page.evaluate(() => localStorage.removeItem('walnut:session-sheet-width'));
  const panel = page.locator(`.session-panel[data-session-id="${SID}"]`);
  await panel.getByRole('button', { name: 'Expand session to full screen' }).click();
  await expect(panel).toHaveClass(/open-walnut-fullscreen/);
  await pressHeaderTool(page, panel, 'files');
  await expect(panel.locator('.session-panel-split')).toHaveClass(/is-changed-open/, { timeout: 15_000 });
  await settled(page);
  const right = page.getByTestId('sheet-width-edge-right');
  const left = page.getByTestId('sheet-width-edge-left');
  await expect(right, 'the edges are there with a view open').toBeVisible();
  await expect(left).toBeVisible();
  const box = async () => panel.evaluate((p) => { const r = p.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; });
  const base = await box();
  await dragEdge(page, right, 120);
  const wide = await box();
  expect(wide.width - base.width, 'dragging the right edge out widens the sheet').toBeGreaterThan(200);
  expect(Math.abs((wide.left - base.left) + (wide.right - base.right)), 'it stays centred').toBeLessThanOrEqual(2);
  await dragEdge(page, left, 300);
  const narrow = await box();
  expect(narrow.width, 'dragging the left edge in narrows it').toBeLessThan(base.width);
  // Closing the view keeps the width the user set.
  await pressHeaderTool(page, panel, 'files');
  await expect(panel.locator('.session-panel-split')).not.toHaveClass(/is-changed-open/);
  await settled(page);
  expect(Math.abs((await box()).width - narrow.width), 'the width holds when the view closes').toBeLessThanOrEqual(1);
  await left.dblclick();
  await settled(page);
  expect(Math.abs((await box()).width - base.width), 'a double-click puts back the default').toBeLessThanOrEqual(1);
});

test('nothing inside a full-screen sheet is fixed: the Mac app\'s WebKit would square its rounded corners', async ({ page }) => {
  // 2026-11-30, the user: "why the corner is square". In a real WKWebView a fixed-position element
  // inside the sheet (the width edges, then) made WebKit drop the sheet's rounded clip; Linux
  // WebKit and Chromium round the corners anyway, so the guard is the cause: no fixed descendant.
  // A sheet opened over it (the Files view's own full screen) hides the sheet under it instead.
  await mockSession(page, HISTORY, 'idle');
  const hist = await open(page);
  await page.setViewportSize({ width: 1512, height: 920 });
  await expect(hist).toContainText('SW_REPLY', { timeout: 60_000 });
  const panel = page.locator(`.session-panel[data-session-id="${SID}"]`);
  await panel.getByRole('button', { name: 'Expand session to full screen' }).click();
  await expect(panel).toHaveClass(/open-walnut-fullscreen/);
  const fixedInside = () => panel.evaluate((p) => [...p.querySelectorAll('*')]
    .filter((e) => getComputedStyle(e).position === 'fixed' && !e.closest('.fv-fullscreen'))
    .map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}`));
  await expect(page.getByTestId('sheet-width-edge-right')).toBeVisible();
  expect(await fixedInside(), 'chat alone: no fixed element inside the sheet').toEqual([]);
  await pressHeaderTool(page, panel, 'files');
  await expect(panel.locator('.session-panel-split')).toHaveClass(/is-changed-open/, { timeout: 15_000 });
  await expect.poll(fixedInside, { message: 'a view beside the chat: no fixed element inside the sheet' }).toEqual([]);
  // The edges, in the page body, sit just outside the sheet's sides, wherever the sheet goes.
  const right = page.getByTestId('sheet-width-edge-right');
  const left = page.getByTestId('sheet-width-edge-left');
  const offBy = async () => {
    const box = (await panel.boundingBox())!;
    const r = (await right.boundingBox())!;
    const l = (await left.boundingBox())!;
    return Math.max(Math.abs(r.x - (box.x + box.width)), Math.abs(l.x + l.width - box.x), Math.abs(r.y - box.y), Math.abs(r.height - box.height));
  };
  await expect.poll(offBy, { message: 'the edges sit on the sheet\'s sides' }).toBeLessThanOrEqual(1);
  // A dragged width, then the sidebar slides the sheet over without resizing it (--fullscreen-left
  // on the sheet, what opening the sidebar writes): the edges follow.
  await dragEdge(page, right, -80);
  const before = (await panel.boundingBox())!;
  // 200px past where the page area starts now, whatever that is (an open sidebar starts it at
  // 240px: a fixed 240px moved nothing there); put back as it was after.
  const areaLeft = await panel.evaluate((p) => (p as HTMLElement).style.getPropertyValue('--fullscreen-left'));
  await panel.evaluate((p, was) => (p as HTMLElement).style.setProperty('--fullscreen-left', `${(parseFloat(was) || 0) + 200}px`), areaLeft);
  await expect.poll(async () => Math.round((await panel.boundingBox())!.x - before.x), { message: 'the sheet slid over' }).toBeGreaterThan(50);
  expect(Math.round((await panel.boundingBox())!.width), 'it kept its width').toBe(Math.round(before.width));
  await expect.poll(offBy, { message: 'the edges follow a sheet the sidebar moved' }).toBeLessThanOrEqual(1);
  await panel.evaluate((p, was) => { if (was) (p as HTMLElement).style.setProperty('--fullscreen-left', was); else (p as HTMLElement).style.removeProperty('--fullscreen-left'); }, areaLeft);
  // A sheet opened over this one (a file's own full screen hides the session sheet under it, which
  // the file view says on that sheet: hooks/useSheetMark.ts `data-under-sheet`): its edges go too,
  // and come back with it.
  await panel.evaluate((p) => { const v = document.createElement('div'); v.className = 'file-content-view fv-fullscreen'; v.id = 'pw-over'; p.appendChild(v); p.setAttribute('data-under-sheet', ''); });
  await expect(right).toBeHidden();
  await expect(left).toBeHidden();
  await panel.evaluate((p) => { document.getElementById('pw-over')?.remove(); p.removeAttribute('data-under-sheet'); });
  await expect(right).toBeVisible();
  await expect.poll(offBy).toBeLessThanOrEqual(1);
  // Leaving full screen takes the edges away.
  await page.keyboard.press('Escape');
  await expect(panel).not.toHaveClass(/open-walnut-fullscreen/);
  await expect(page.getByTestId('sheet-width-edge-right')).toHaveCount(0);
});
