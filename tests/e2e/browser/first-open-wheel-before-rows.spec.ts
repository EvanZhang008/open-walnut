/**
 * A wheel up while a session is still opening, before its box can scroll, holds: the reader left
 * the bottom, and neither the open's follow nor the rows landing take it back.
 *
 * Seen 2026-12-08 in WebKit and Chromium on clouddev (a few runs in ten): one wheel up while the
 * box still had nothing to scroll (scrollHeight 690 of 690) turned following off, and then the
 * render window's next growth step put the box at its end anyway. The step keeps the reader's
 * place by the row under the box's top or by the distance from the bottom, and on a box with no
 * scroll range both say "the end" (the rows drawn first are the newest), so "Load earlier turns"
 * at the top was out of reach. A reader off the end on such a box is at the top of what is drawn
 * (reader-row.ts `stepFromTopOfAll`). The history is held back until after the wheel, so the
 * wheel always lands on a box that cannot scroll.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { pinWindowBound, WHALE_SESSION, WHALE_TASK, WHALE_TURNS } from './whale-history-fixture';
import { taskRowFromSearch } from './home-search-open';
import { endWrites, recordEndWrites } from './scroll-end-writes';
import { wheelSeenByPage } from './wheel-seen';

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
test.describe.configure({ timeout: 180_000 });

/** Opens the whale task through the task list, with its history held until `release` runs. */
async function openHeld(page: Page, baseURL: string): Promise<{ history: Locator; release: () => void }> {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  await page.route(`**/api/sessions/${WHALE_SESSION}/history**`, async (route) => {
    await gate;
    await route.continue();
  });
  await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`);
  await page.getByRole('link', { name: 'Open Walnut' }).click();
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  await expect(page.locator('.todo-search-input')).toBeVisible({ timeout: 60_000 });
  const task = await taskRowFromSearch(page, WHALE_SESSION, WHALE_TASK, { readyMs: 60_000 });
  await task.locator('.todo-item-title').click();
  const history = page.locator(`.main-page-session-column [data-session-id="${WHALE_SESSION}"] .session-history`);
  await expect(history).toBeVisible({ timeout: 60_000 });
  return { history, release };
}

/** The highest scrollTop the box reaches over `frames` frames: a box that is pulled back shows it. */
function topOver(history: Locator, frames: number): Promise<{ max: number; min: number }> {
  return history.evaluate((el, n) => new Promise<{ max: number; min: number }>((resolve) => {
    let max = el.scrollTop;
    let min = el.scrollTop;
    let left = n;
    const tick = () => {
      max = Math.max(max, el.scrollTop);
      min = Math.min(min, el.scrollTop);
      if (--left <= 0) resolve({ max, min });
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), frames);
}

/** One open with a wheel up before its rows: off the end once they land, and the top holds. */
async function wheelBeforeRows(page: Page, baseURL: string, bound: boolean): Promise<Locator> {
  await pinWindowBound(page, bound);
  // Its message names what put the box at its end, should it fail again.
  await recordEndWrites(page);
  const { history, release } = await openHeld(page, baseURL);
  // Nothing to scroll yet: the history is held back.
  const before = await history.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight, rows: el.querySelectorAll('[data-msg-index]').length }));
  expect(before.rows, 'no row is drawn yet').toBe(0);
  expect(before.sh).toBeLessThanOrEqual(before.ch);

  // The reader's own wheel up, over the box, heard by the page before the rows are let go.
  // page.mouse.wheel returns before the page's passive wheel listeners run (Chromium hands the
  // event over with the next frame): on main CI's runners the held history's rows landed first,
  // the chat still followed and put the box at its end, and the wheel turned following off only
  // after it (runs 50451906740, 50499762649; tests/web/wheel-before-release-guard.test.ts).
  const box = (await history.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await wheelSeenByPage(page, 0, -400);

  release();
  await expect(history).toContainText(`whale reply ${WHALE_TURNS - 1}`, { timeout: 60_000 });
  await expect.poll(() => history.evaluate((el) => el.scrollHeight > el.clientHeight * 2), { timeout: 30_000 }).toBe(true);

  // Off the bottom, and kept off while the open settles (its pin, its debounced follow, the
  // second read, the window's growth steps): never at the end over two seconds of frames.
  const settle = await topOver(history, 120);
  const end = await history.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(settle.max, `the box is never taken to its end (${end}); ${settle.max >= end - 200 ? await endWrites(page) : ''}`).toBeLessThan(end - 200);

  // A write to the top holds: nothing follows the end for a reader who left it.
  await history.evaluate((el) => { el.scrollTop = 0; });
  const held = await topOver(history, 60);
  expect(held.max, 'the top holds').toBeLessThanOrEqual(1);
  return history;
}

// The window experiment on (the user's own app) and off (as shipped): the growth step is in both.
for (const bound of [false, true]) test(`a wheel up before the box can scroll keeps the reader off the bottom once the rows land (window bound ${bound ? 'on' : 'off'})`, async ({ page, browser, baseURL }) => {
  // The step took the box to its end in about one open in six, by when the rows came: three
  // first opens per run, each in a fresh context (a page of the same context draws the rows it
  // kept from the last open before any request).
  for (let open = 0; open < 2; open++) {
    const fresh = await browser.newContext({ baseURL, storageState: test.info().project.use.storageState, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    try {
      await wheelBeforeRows(await fresh.newPage(), baseURL!, bound);
    } finally {
      await fresh.close();
    }
  }
  const history = await wheelBeforeRows(page, baseURL!, bound);

  // And "Load earlier turns" at the top answers the first press.
  const earlier = history.locator('.session-show-earlier-btn', { hasText: /earlier turns/ }).first();
  await expect(earlier).toBeVisible({ timeout: 30_000 });
  const firstAsk = () => history.evaluate((el) => Number(/whale ask (\d+)/.exec(el.textContent ?? '')?.[1] ?? NaN));
  const firstBefore = await firstAsk();
  // A reader at the top wheels on up to the button, as the Load earlier ratchet asks.
  await history.hover();
  await page.mouse.wheel(0, -2000);
  await earlier.click();
  await expect.poll(firstAsk, { timeout: 30_000 }).toBeLessThan(firstBefore);
});

test('with no wheel, the same open lands at the newest row', async ({ page, baseURL }) => {
  // The control: the open follows to the end when the reader did nothing.
  const { history, release } = await openHeld(page, baseURL!);
  release();
  await expect(history).toContainText(`whale reply ${WHALE_TURNS - 1}`, { timeout: 60_000 });
  await expect.poll(() => history.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight), { timeout: 30_000 })
    .toBeLessThanOrEqual(4);
});
