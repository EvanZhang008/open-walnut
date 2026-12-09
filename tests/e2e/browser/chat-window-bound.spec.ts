/**
 * The chat's render window has an end: a reader off the live end keeps at most a cap of rows.
 *
 * Measured 2026-12-08 on the whale fixture (940 turns): every "Load earlier turns" press added rows
 * for good. 48 presses drew 1,880 rows (about 53,000 elements); Chromium went 240 to 427 MB, Linux
 * WebKit 553 to 1,218 MB, the Mac app's WebKit 824 to 2,789 MB, a peak WebKit keeps after the rows
 * go. Reopening a session whose kept place was at the top drew the whole history again.
 *
 * Pinned here through the real panel, with real wheels and clicks: many presses never draw more
 * than the cap and never move the row the reader is on; scrolling back down draws the dropped rows
 * again, every turn once and in order, down to the newest; a reopen at a kept place at the top
 * draws at most the cap; a closed panel gives its elements back.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxSettled, pinWindowBound, WHALE_SESSION, WHALE_TASK, WHALE_TURNS } from './whale-history-fixture';

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
// One fixture record, shared with whale-history.spec.ts; paging a 17 MB transcript is real work.
test.describe.configure({ mode: 'serial', timeout: 600_000 });
// The experiment this spec is about.
test.beforeEach(async ({ page }) => { await pinWindowBound(page, true); });

/** SessionChatHistory's WINDOW_MAX_ROWS (the whale's turn window is far smaller). */
const CAP = 500;
const PRESSES = 20;
/** A proof video (PW_VIDEO=1) holds each step long enough to see it. */
const STEP_PAUSE = process.env.PW_VIDEO ? 350 : 0;

/** The chat's own scroll log (`[scroll:...]` lines), shown when a step fails. PW_SCROLL_DEBUG=1 logs every write. */
const scrollLines: string[] = [];
async function watchScroll(page: Page): Promise<void> {
  scrollLines.length = 0;
  page.on('console', (m) => { if (m.text().startsWith('[scroll')) scrollLines.push(m.text().slice(0, 240)); });
  if (process.env.PW_SCROLL_DEBUG) {
    await page.addInitScript(() => { try { localStorage.setItem('open_walnut_scroll_debug_on', '1'); } catch { /* about:blank */ } });
  }
}
const scrollTrail = () => scrollLines.slice(-40).join('\n');

const panelOf = (page: Page) => page.locator(`.main-page-session-column [data-session-id="${WHALE_SESSION}"]`);

async function openHome(page: Page, baseURL: string): Promise<void> {
  await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`);
  await page.getByRole('link', { name: 'Open Walnut' }).click();
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  await expect(page.locator('.todo-search-input')).toBeVisible({ timeout: 60_000 });
}

async function openTask(page: Page, query: string, taskId: string): Promise<void> {
  const task = page.locator(`.todo-panel-item[data-task-id="${taskId}"]`);
  // The task list can draw its search box again while it loads (seen in WebKit): type again until
  // the task is listed.
  await expect(async () => {
    await page.locator('.todo-search-input').fill(query);
    await expect(task).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await task.locator('.todo-item-title').click();
}

async function openWhale(page: Page): Promise<Locator> {
  await openTask(page, WHALE_SESSION, WHALE_TASK);
  const panel = panelOf(page);
  await expect(panel.locator('.session-history')).toBeVisible({ timeout: 60_000 });
  await expect(panel.locator('.session-history')).toContainText('whale reply', { timeout: 60_000 });
  // The open has landed before the reader's first wheel (boxSettled says why).
  await boxSettled(panel.locator('.session-history'));
  return panel;
}

/** The rows drawn: their message indices (first to last) and the box's element count. */
function drawn(panel: Locator): Promise<{ first: number; last: number; span: number; elements: number }> {
  return panel.locator('.session-history').evaluate((el) => {
    const idx = [...el.querySelectorAll<HTMLElement>('[data-msg-index]')].map((r) => Number(r.dataset.msgIndex)).filter(Number.isFinite);
    const first = idx.length ? Math.min(...idx) : 0;
    const last = idx.length ? Math.max(...idx) : -1;
    return { first, last, span: last - first + 1, elements: el.getElementsByTagName('*').length };
  });
}

/** The first message row fully below the box's top edge: its id and its distance from that edge. */
function readerRow(panel: Locator): Promise<{ id: string; top: number } | null> {
  return panel.locator('.session-history').evaluate((el) => {
    const box = el.getBoundingClientRect();
    for (const r of el.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const top = r.getBoundingClientRect().top - box.top;
      if (top >= 0 && top < box.height) return { id: r.dataset.messageId!, top };
    }
    return null;
  });
}

function rowTop(panel: Locator, id: string): Promise<number | null> {
  return panel.locator('.session-history').evaluate((el, msgId) => {
    const r = el.querySelector(`[data-message-id="${CSS.escape(msgId)}"]`);
    return r ? r.getBoundingClientRect().top - el.getBoundingClientRect().top : null;
  }, id);
}

/** Every `whale ask N` the box draws, in order. */
function asks(panel: Locator): Promise<number[]> {
  return panel.locator('.session-history').evaluate((el) =>
    [...(el as HTMLElement).innerText.matchAll(/whale ask (\d+)/g)].map((m) => Number(m[1])));
}

/**
 * Real wheels to the top. A timeline that follows its tail snaps any scroll that is not the
 * reader's own input back to the bottom, so the box must first move under a real wheel (WebKit
 * drops some synthetic wheels: they are sent again until one moves it); after that a direct write
 * holds, for the wheels WebKit drops later.
 */
async function scrollToTop(panel: Locator): Promise<void> {
  const page = panel.page();
  const history = panel.locator('.session-history');
  const box = (await history.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  let released = false;
  for (let i = 0; i < 80; i++) {
    const top = await history.evaluate((el) => el.scrollTop);
    if (top <= 1) return;
    await page.mouse.wheel(0, -4000);
    const moved = await expect.poll(() => history.evaluate((el) => el.scrollTop), { timeout: 1_500 }).toBeLessThan(top)
      .then(() => true, () => false);
    if (moved) released = true;
    else if (released) await history.evaluate((el) => { el.scrollTop = Math.max(0, el.scrollTop - 4000); });
  }
  throw new Error(`no wheel moved the box to its top\n${scrollTrail()}`);
}

async function btnOnScreen(panel: Locator, btn: Locator): Promise<boolean> {
  const b = await btn.boundingBox();
  const h = await panel.locator('.session-history').boundingBox();
  return !!b && !!h && b.y >= h.y && b.y + b.height <= h.y + h.height;
}

/** Checks the button is on screen, takes the reader's row and starts its per-frame offset trail. */
async function readyToPress(panel: Locator, btn: Locator) {
  if (!(await btnOnScreen(panel, btn))) {
    const at = await panel.locator('.session-history').evaluate((el) => ({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight }));
    expect(false, `the button is on screen, so the click scrolls nothing (box ${JSON.stringify(at)}, drawn ${JSON.stringify(await drawn(panel))})\n${scrollTrail()}`).toBe(true);
  }
  const row = await readerRow(panel);
  expect(row, 'a row under the button').not.toBeNull();
  const before = { firstAsk: (await asks(panel))[0] ?? Infinity };
  if (STEP_PAUSE) await panel.page().waitForTimeout(STEP_PAUSE);
  // The row's offset every frame from the click on, shown when it moved.
  await panel.locator('.session-history').evaluate((el, id) => {
    const w = window as unknown as { __rowTops?: string[] };
    const tops: string[] = [];
    w.__rowTops = tops;
    const t0 = performance.now();
    const tick = () => {
      const r = el.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
      tops.push(`${Math.round(performance.now() - t0)}ms:${r ? Math.round(r.getBoundingClientRect().top - el.getBoundingClientRect().top) : 'gone'}@${Math.round(el.scrollTop)}`);
      if (tops.length < 240 && w.__rowTops === tops) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, row!.id);
  return { row, before };
}

/** Scroll up, press "Load earlier turns", and check the row the reader was on did not move. */
async function pressEarlier(panel: Locator): Promise<boolean> {
  const btn = panel.locator('.session-show-earlier-btn', { hasText: /earlier/ }).first();
  // At the top with the button on screen: rows still opening above (the first open's steps) keep
  // the reader's row, so the box can move off the top again; a click would then scroll first.
  for (let i = 0; i < 10; i++) {
    await scrollToTop(panel);
    if ((await btn.count()) === 0) return false;
    if (await btnOnScreen(panel, btn)) break;
  }
  const { row, before } = await readyToPress(panel, btn);
  await btn.click({ timeout: 60_000 }).catch(async (e: Error) => {
    // What the box did meanwhile: a box that keeps moving shows here, sampled over a few frames.
    const states: string[] = [];
    for (let i = 0; i < 8; i++) {
      states.push(JSON.stringify({ ...(await drawn(panel)), top: await panel.locator('.session-history').evaluate((el) => el.scrollTop) }));
      await panel.page().waitForTimeout(150);
    }
    throw new Error(`${e.message}\n${states.join('\n')}\n${scrollTrail()}`);
  });
  // A page in flight disables the button; the press has landed once older rows are drawn.
  await expect(panel.locator('.session-show-earlier-btn:disabled')).toHaveCount(0, { timeout: 90_000 });
  // By content: an older page prepends rows, so indices move.
  await expect.poll(async () => (await asks(panel))[0] ?? Infinity, { message: 'older rows are drawn', timeout: 90_000 }).toBeLessThan(before.firstAsk);
  // The reader's row is where it was: rows opened above it and dropped below it moved nothing.
  const top = await rowTop(panel, row!.id);
  if (top === null || Math.abs(top - row!.top) > 3) {
    const frames = await panel.page().evaluate(() => (window as unknown as { __rowTops?: string[] }).__rowTops ?? []);
    const why = `(was ${Math.round(row!.top)}, drawn before from ask ${before.firstAsk}, now ${JSON.stringify(await drawn(panel))})\n${frames.join(' ')}\n${scrollTrail()}`;
    expect(top, `the row under the reader (${row!.id}) is still drawn ${why}`).not.toBeNull();
    expect(Math.abs(top! - row!.top), `the row under the reader (${row!.id}) did not move ${why}`).toBeLessThanOrEqual(3);
  }
  return true;
}

test('many presses of Load earlier turns keep a bounded window, the reader in place, and scrolling down draws every turn again', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await watchScroll(page);
  await openHome(page, baseURL!);
  const panel = await openWhale(page);
  await expect(panel.locator('.session-history')).toContainText(`whale reply ${WHALE_TURNS - 1}`, { timeout: 60_000 });

  let peak = 0;
  for (let i = 0; i < PRESSES; i++) {
    expect(await pressEarlier(panel), `press ${i + 1} found the button`).toBe(true);
    const d = await drawn(panel);
    peak = Math.max(peak, d.span);
    expect(d.span, `press ${i + 1}: at most the cap is drawn`).toBeLessThanOrEqual(CAP);
  }
  // The presses went past the cap: rows below were dropped, not kept.
  expect(peak).toBeGreaterThan(CAP - 60);
  const top = await drawn(panel);
  expect(top.last, 'the newest rows are not drawn while the reader is far up').toBeLessThan(top.first + CAP);
  const firstAsk = (await asks(panel))[0]!;
  expect(firstAsk, 'the presses went far up the history').toBeLessThan(WHALE_TURNS - 300);

  // Back down with the wheel: the dropped rows come back, each turn once and in order, and the
  // reader never jumps back up.
  const history = panel.locator('.session-history');
  const box = (await history.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const seen: number[] = [];
  let lastTopAsk = -1;
  let maxSpan = 0;
  const steps: string[] = [];
  for (let i = 0; i < 2000; i++) {
    for (const n of await asks(panel)) if (seen.length === 0 || n > seen[seen.length - 1]!) seen.push(n);
    // The turn the reader sees at the top: what is drawn at points down the box's middle (a row's
    // box can report a top on screen while it is not laid out there, in WebKit).
    const reading = await history.evaluate((el) => {
      const b = el.getBoundingClientRect();
      for (let y = b.top + 8; y < b.bottom; y += 12) {
        for (const x of [0.1, 0.3, 0.5, 0.7, 0.9]) {
          const hit = document.elementFromPoint(b.left + b.width * x, y)?.closest('.session-msg-content') as HTMLElement | null;
          const m = hit && el.contains(hit) ? /whale (?:ask|reply) (\d+)/.exec(hit.innerText) : null;
          if (m) return Number(m[1]);
        }
      }
      return -1;
    });
    const d = await drawn(panel);
    steps.push(`reading ${reading} drawn ${d.first}..${d.last} top ${await history.evaluate((el) => Math.round(el.scrollTop))}`);
    if (reading >= 0) {
      expect(reading, `scrolling down never jumps back up\n${steps.slice(-12).join('\n')}\n${scrollTrail()}`).toBeGreaterThanOrEqual(lastTopAsk - 1);
      lastTopAsk = Math.max(lastTopAsk, reading);
    }
    maxSpan = Math.max(maxSpan, d.span);
    if (await panel.getByText(`whale reply ${WHALE_TURNS - 1}`, { exact: true }).isVisible()
      && await panel.locator(`.session-history`).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 4)) break;
    await page.mouse.wheel(0, 1200);
    if (STEP_PAUSE) await page.waitForTimeout(STEP_PAUSE / 4);
  }
  await expect(panel.getByText(`whale reply ${WHALE_TURNS - 1}`, { exact: true })).toBeInViewport();
  // Every turn from the top of the window down to the newest, once and in order: no hole where
  // rows were dropped and drawn again.
  expect(seen[0]).toBe(firstAsk);
  expect(seen[seen.length - 1]).toBe(WHALE_TURNS - 1);
  for (let i = 1; i < seen.length; i++) expect(seen[i], 'no hole and no repeat').toBe(seen[i - 1]! + 1);
  // While the box scrolled the cut above may wait, never past half the cap again; once still, the cap.
  expect(maxSpan).toBeLessThanOrEqual(CAP * 1.5);
  await expect.poll(async () => (await drawn(panel)).span, { timeout: 15_000 }).toBeLessThanOrEqual(CAP);
  expect(errors).toEqual([]);
});

test('a reopen at a kept place at the top draws at most the cap, and a closed panel gives its rows back', async ({ page, baseURL }) => {
  await watchScroll(page);
  await openHome(page, baseURL!);
  const baseline = await page.evaluate(() => document.getElementsByTagName('*').length);
  const panel = await openWhale(page);
  await expect(panel.locator('.session-history')).toContainText(`whale reply ${WHALE_TURNS - 1}`, { timeout: 60_000 });
  for (let i = 0; i < 16; i++) expect(await pressEarlier(panel)).toBe(true);
  // The reader's own wheel at the top keeps this place.
  await scrollToTop(panel);
  const kept = await readerRow(panel);
  expect(kept).not.toBeNull();
  const loaded = await drawn(panel);
  expect(loaded.span).toBeLessThanOrEqual(CAP);

  await panel.locator('.session-panel-close').first().click();
  await expect(panel).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => document.getElementsByTagName('*').length), { message: 'the closed panel gave its elements back' })
    .toBeLessThan(baseline + 1500);

  // Another task first, so the title click opens the whale's panel instead of editing its title.
  await openTask(page, 'pw-task-001', 'pw-task-001');
  const again = await openWhale(page);
  await expect(again.locator(`[data-message-id="${kept!.id}"]`), 'the kept row is drawn again').toBeInViewport({ timeout: 60_000 });
  const reopened = await drawn(again);
  expect(reopened.span, 'the reopen draws the window around the kept row, not every row below it').toBeLessThanOrEqual(CAP);
  expect(reopened.first).toBeLessThanOrEqual(loaded.first + 40);

  await again.locator('.session-panel-close').first().click();
  await expect(again).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => panelOf(page).count()).toBe(0);
  await expect.poll(() => page.evaluate(() => document.getElementsByTagName('*').length), { message: 'and again after the reopen' })
    .toBeLessThan(baseline + 3000);
});

test('End and Ctrl+Down reach the newest message in one press while rows below are not drawn', async ({ page, baseURL }) => {
  await watchScroll(page);
  await openHome(page, baseURL!);
  const panel = await openWhale(page);
  const history = panel.locator('.session-history');
  const newest = panel.getByText(`whale reply ${WHALE_TURNS - 1}`, { exact: true });
  for (const key of ['End', 'Control+ArrowDown']) {
    for (let i = 0; i < 15; i++) expect(await pressEarlier(panel)).toBe(true);
    // Far up, the newest rows are not drawn.
    await expect(newest).toHaveCount(0);
    // The reader's own click in the chat (its left edge, beside the rows) makes the keys the chat's.
    const box = (await history.boundingBox())!;
    await page.mouse.click(box.x + 4, box.y + box.height / 2);
    await page.keyboard.press(key);
    await expect(newest, `${key} reaches the newest message`).toBeInViewport({ timeout: 15_000 });
    await expect.poll(() => history.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight), { message: `${key} leaves the box at its end` }).toBeLessThan(4);
    expect((await drawn(panel)).span).toBeLessThanOrEqual(CAP);
  }
});
