/**
 * Experiment stable_chat_scrollers: a Home column that the next session takes keeps the chat's
 * scroll box (web/src/utils/kept-element.ts, pages/sessionColumns.ts recycleClosedColumn).
 *
 * Why it matters: in the macOS app, WebKit keeps the scrolling layer of a scroll box the reader
 * scrolled, with its picture memory, after the page removes the box; every session switch used to
 * build the box again and leave one behind. With the experiment on, the box is the same element
 * across switches (marked here with a JS property that only survives on the same node), and what
 * the reader relies on still works on it: each session opens at its end, a session he scrolled up
 * in comes back where he was, Load earlier turns keeps the passage he reads in place, and new
 * output follows the end. With it off the box is built again on every switch (the control).
 *
 * One column (`ui.session_panels` 1 on this page only), real clicks on the task list, histories
 * served to this page only, the UI prefs sync stubbed: the shared fixture is never written.
 */
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { holdPanelCountLock } from './panel-count-lock';
import { isolateUiPrefs } from './todo-panel-helpers';

const SESSIONS = [
  { tag: 'Ash', sessionId: 'pw-vscode-session', taskId: 'pw-task-vscode' },
  { tag: 'Birch', sessionId: 'pw-history-turns-session', taskId: 'pw-task-history-turns' },
  { tag: 'Cedar', sessionId: 'pw-chat-content-session', taskId: 'pw-task-chat-content' },
] as const;
type Fixture = typeof SESSIONS[number];
const TOTAL = 120;

test.use({ deviceScaleFactor: 1 });
// The page reads one column (its own config answer, never written): other specs that change the
// fixture's count wait for this one.
holdPanelCountLock('test');

function rows(tag: string) {
  return Array.from({ length: TOTAL }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    msgId: `${tag}-${i}`,
    text: i % 2 === 0
      ? `${tag} question ${i}: how does the grove look today?`
      : `## ${tag} answer ${i}\n\nThe ${tag.toLowerCase()} rows hold several paragraphs so the box scrolls.\n\n${'Leaves turn in the wind. '.repeat(12)}\n\n${tag} line ${i}.`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
  }));
}

async function prepare(page: Page, baseURL: string, on: boolean): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && m.text().includes('kept-element')) errors.push(m.text()); });
  // The columns and the taskbar this page sets stay in this page (no prefs sync to the fixture).
  await isolateUiPrefs(page);
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(String(url), location.href).pathname === '/ws') (window as Window & { keptTestSocket?: WebSocket }).keptTestSocket = this;
      }
    };
  });
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { config: { experimental?: Record<string, boolean>; ui?: Record<string, unknown> } };
    body.config.experimental = { ...(body.config.experimental ?? {}), stable_chat_scrollers: on };
    body.config.ui = { ...(body.config.ui ?? {}), session_panels: '1' };
    await route.fulfill({ response: res, json: body });
  });
  for (const s of SESSIONS) {
    const messages = rows(s.tag);
    await page.route(`**/api/sessions/${s.sessionId}/history**`, (route) =>
      route.fulfill({ json: { messages, cursor: messages.length, total: messages.length, delta: false } }));
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`);
  await page.getByRole('link', { name: 'Open Walnut' }).click();
  await page.waitForLoadState('load');
  return errors;
}

/** Opens a session's task from the task list, the way a person does; returns its column's panel. */
async function open(page: Page, s: Fixture): Promise<Locator> {
  await page.locator('.todo-search-input').fill(s.sessionId);
  const row = page.locator(`.todo-panel-item[data-task-id="${s.taskId}"]`);
  await expect(row).toBeVisible();
  await row.locator('.todo-item-title').click({ timeout: 10_000 });
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${s.sessionId}"]`);
  await expect(panel).toBeVisible();
  await expect(panel.locator('.session-history').getByText(`${s.tag} line ${TOTAL - 1}.`, { exact: true })).toBeAttached();
  await expect(page.locator('.main-page-session-column')).toHaveCount(1);
  return panel;
}

const box = (page: Page) => page.locator('.main-page-session-column .session-history');
const mark = (page: Page, value: string) => box(page).evaluate((el, v) => { (el as HTMLElement & { __kept?: string }).__kept = v; }, value);
const markOf = (page: Page) => box(page).evaluate((el) => (el as HTMLElement & { __kept?: string }).__kept ?? null);
/**
 * Counts, from now on, every DOM removal that takes the box (or anything around it) out of the
 * page, and every style or class change that leaves it undrawn (`display: none` tears its layers
 * down as a removal does).
 */
const watchRemovals = (page: Page) => box(page).evaluate((el) => {
  const w = window as Window & { keptRemovals?: number };
  w.keptRemovals = 0;
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'childList') {
        for (const n of Array.from(r.removedNodes)) if (n === el || n.contains(el)) w.keptRemovals! += 1;
      } else if (r.target instanceof Element && r.target.contains(el) && el.isConnected && el.getClientRects().length === 0) {
        w.keptRemovals! += 1;
      }
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
});
const removals = (page: Page) => page.evaluate(() => (window as Window & { keptRemovals?: number }).keptRemovals ?? -1);
const fromEnd = (page: Page) => box(page).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

async function atEnd(page: Page) {
  await expect.poll(() => fromEnd(page), { timeout: 10_000 }).toBeLessThanOrEqual(2);
}

/** The first row the reader sees at the top of the box, and how far below the top it starts. */
const topRow = (page: Page) => box(page).evaluate((el) => {
  const top = el.getBoundingClientRect().top;
  const row = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]')).find((r) => r.getBoundingClientRect().bottom > top + 1);
  return row ? { id: row.dataset.messageId ?? '', y: Math.round(row.getBoundingClientRect().top - top) } : null;
});

/** Real wheel input on the box (the input the WebKit leak needs), up by `dy` pixels. */
async function wheelUp(page: Page, dy: number) {
  const b = (await box(page).boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.wheel(0, -dy);
  await expect.poll(() => fromEnd(page)).toBeGreaterThan(dy / 2);
  // The wheel's scroll comes to rest (WebKit runs it over several frames) before the place is read.
  let last = -1;
  await expect.poll(async () => {
    const now = await box(page).evaluate((el) => new Promise<number>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(el.scrollTop)))));
    const still = now === last;
    last = now;
    return still;
  }).toBe(true);
}

async function liveLine(page: Page, s: Fixture, n: number) {
  await page.waitForFunction(() => (window as Window & { keptTestSocket?: WebSocket }).keptTestSocket?.readyState === WebSocket.OPEN);
  await page.evaluate(({ sessionId, text, n }) => {
    const socket = (window as Window & { keptTestSocket?: WebSocket }).keptTestSocket!;
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
      type: 'event', name: 'session:text-delta', seq: Date.now(),
      data: { sessionId, msgId: `live-${n}`, delta: `${text}\n\n${'Output continues. '.repeat(30)}` },
    }) }));
  }, { sessionId: s.sessionId, text: `Live line ${n} of ${s.tag}`, n });
  await expect(box(page).getByText(`Live line ${n} of ${s.tag}`, { exact: true })).toBeVisible();
}

test('a column the next session takes keeps its scroll box, and reading on it works as before', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(150_000);
  const errors = await prepare(page, baseURL!, true);
  const [ash, birch, cedar] = SESSIONS;

  await open(page, ash);
  await atEnd(page);
  await mark(page, 'kept');
  await watchRemovals(page);
  const column = page.locator('.main-page-session-column');
  await column.evaluate((el) => { (el as HTMLElement & { __kept?: string }).__kept = 'column'; });
  await wheelUp(page, 1200);
  const ashPlace = await topRow(page);
  expect(ashPlace).not.toBeNull();

  // Switch several times: every session lands at its end, in the same box, with only its own rows.
  for (const s of [birch, cedar, birch]) {
    await open(page, s);
    expect(await markOf(page)).toBe('kept');
    expect(await column.evaluate((el) => (el as HTMLElement & { __kept?: string }).__kept)).toBe('column');
    await atEnd(page);
    for (const other of SESSIONS.filter((o) => o.tag !== s.tag)) {
      await expect(box(page).getByText(`${other.tag} line ${TOTAL - 1}.`, { exact: true })).toHaveCount(0);
    }
  }

  // Load earlier turns on the kept box keeps the passage being read in place.
  const b = (await box(page).boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.wheel(0, -1_000_000);
  await box(page).evaluate((el) => { el.scrollTop = 0; });
  const earlier = box(page).getByRole('button', { name: 'Load earlier turns', exact: true });
  await expect(earlier).toBeVisible();
  const before = await box(page).locator('[data-message-id]').count();
  const anchorId = (await topRow(page))!.id;
  const anchor = box(page).locator(`[data-message-id="${anchorId}"]`);
  const anchorY = (await anchor.boundingBox())!.y;
  await earlier.click();
  await expect.poll(() => box(page).locator('[data-message-id]').count(), { timeout: 15_000 }).toBeGreaterThan(before);
  await expect.poll(async () => Math.abs((await anchor.boundingBox())!.y - anchorY)).toBeLessThanOrEqual(30);
  expect(await markOf(page)).toBe('kept');

  // The live tail: at the end, new output follows the end.
  await column.getByRole('button', { name: 'Scroll to bottom', exact: true }).click();
  await atEnd(page);
  await liveLine(page, birch, 1);
  await atEnd(page);

  // Back to the session he scrolled up in: the same box, at the row he left it on.
  await open(page, ash);
  expect(await markOf(page)).toBe('kept');
  await expect.poll(async () => {
    const now = await topRow(page);
    if (!now) return 'no row';
    return now.id === ashPlace!.id && Math.abs(now.y - ashPlace!.y) <= 8 ? 'at his place' : `${now.id} at ${now.y} (was ${ashPlace!.id} at ${ashPlace!.y})`;
  }).toBe('at his place');
  await liveLine(page, ash, 2);
  // Not once taken out of the page (moved counts too: a move tears its scrolling layer down).
  expect(await removals(page)).toBe(0);

  await column.screenshot({ path: testInfo.outputPath('kept-column.png'), scale: 'css' });
  expect(errors).toEqual([]);
});

test('with the experiment off the switch builds the scroll box again (control)', async ({ browser, baseURL }: { browser: Browser; baseURL?: string }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ deviceScaleFactor: 1, baseURL });
  const page = await context.newPage();
  try {
    const errors = await prepare(page, baseURL!, false);
    const [ash, birch] = SESSIONS;
    await open(page, ash);
    await mark(page, 'first');
    await watchRemovals(page);
    await wheelUp(page, 1200);
    const ashPlace = await topRow(page);
    await open(page, birch);
    expect(await markOf(page)).toBeNull();
    await atEnd(page);
    await open(page, ash);
    expect(await markOf(page)).toBeNull();
    await expect.poll(async () => (await topRow(page))?.id).toBe(ashPlace!.id);
    // The control sees the removals the experiment stops.
    expect(await removals(page)).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
