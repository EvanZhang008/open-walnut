/**
 * "Latest update" in the session composer's "+" -> More flyout: the two recap paragraphs
 * the turn-complete self-report writes (Overall = the whole session, Latest =
 * the last turn), opened on demand in a popover.
 *
 * They live in the "+" menu, not in a card above the composer, because the
 * space there is scarce.
 * Both engines run the matrix (the Mac
 * app is a WKWebView).
 *
 * Scenario matrix:
 *  1. a session with a recap draws NOTHING above the composer; the "+" menu's
 *     More flyout leads its caller rows with "Latest update"; it opens a
 *     popover with both labelled rows in the user's language (CJK); Escape, the close button and an outside click
 *     each close it, and it opens again every time;
 *  2. a `session:recap-updated` event updates the popover while it is open; an
 *     event for ANOTHER session changes nothing;
 *  3. a record from before the overview existed shows the Latest row alone;
 *  4. a session with no recap has no "Latest update" row;
 *  5. 300-char rows wrap in full, inside the viewport, in a narrow column too;
 *  6. an event that beats the record fetch is kept.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import { captureWs, injectEvent } from './ws-capture-helpers';
import { moreMenu, moreRow } from './engine-settings-popover-helpers';

export { captureWs, injectEvent };

export const TIP_SESSION = 'pw-latest-update-session';
export const OTHER_SESSION = 'pw-latest-update-other';
export const SHOT_DIR = process.env.RECAP_SHOT_DIR ?? '/tmp/latest-update';

/** Invented CJK recap text (overall: tidying a garden; latest: beds watered,
 *  checked; next: tomatoes planted), so both rows are tested in a Chinese display language. */
export const OVERVIEW_ZH = '\u6574\u7406\u82b1\u56ed seed list\uff0c\u7ed9\u82d7\u5e8a\u6d47\u6c34\uff1b\u68da\u5b50\u5df2\u5237\u6f06\u3002';
export const RECAP_ZH = '\u5df2\u6d47\u6c34 3 \u6b21\uff0cAlice \u4e0e Bob \u6838\u5bf9\u5b8c\u6bd5\u3002';
export const RECAP_NEXT = '\u65b0\u7684\u4e00\u8f6e\uff1a\u79cd\u4e86\u4e24\u6392\u756a\u8304\u3002';

export interface TipRecord {
  recap?: string;
  recapAt?: string;
  overview?: string;
  overviewAt?: string;
}

export const BOTH: TipRecord = {
  overview: OVERVIEW_ZH, overviewAt: '2026-01-01T09:00:00.000Z',
  recap: RECAP_ZH, recapAt: '2026-01-01T09:00:00.000Z',
};

function rows(prefix: string, n: number) {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    msgId: `${prefix}-m${i}`,
    text: i % 2 === 0 ? `Question ${i}` : `Answer ${i}.`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
  }));
}

export function sessionRecord(id: string, tip: TipRecord, messageCount = 6) {
  return {
    claudeSessionId: id, taskId: `${id}-task`, project: 'Walnut',
    process_status: 'idle', mode: 'bypass', startedAt: '2026-01-01T00:00:00.000Z',
    lastActiveAt: new Date().toISOString(), messageCount,
    title: 'Latest update', cwd: '/tmp',
    ...tip,
  };
}

/** Mock one idle session whose record carries the given recap fields, read
 *  through a holder so a test can change what the NEXT fetch returns. */
export async function mockTipSession(page: Page, id: string, tip: { current: TipRecord }, delayMs = 0): Promise<{ served: () => number }> {
  const messages = rows(id, 6);
  let served = 0;
  await page.route(`**/api/sessions/${id}/history**`, (route) => route.fulfill({
    json: { messages, total: messages.length, cursor: messages.length, delta: false },
  }));
  await page.route(`**/api/sessions/${id}`, async (route, request) => {
    if (request.url().includes('/history')) return route.fallback();
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    served++;
    return route.fulfill({ json: { session: sessionRecord(id, tip.current, messages.length) } });
  });
  return { served: () => served };
}

/** Restore the given sessions as home columns and wait for the first one's panel. */
export async function openColumns(page: Page, ids: string[], width = 1100, wait = true): Promise<Locator> {
  await page.addInitScript((sids) => {
    sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify(sids.map((id) => ({ id, locked: false }))));
  }, ids);
  await page.setViewportSize({ width, height: 760 });
  // A real link click into the app, never page.goto (repo rule).
  const base = test.info().project.use.baseURL ?? `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`;
  await page.setContent(`<a href="${base}/">Open Walnut</a>`);
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click();
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids[0]}"]`);
  // The first spec of a run meets a cold dev server that is still compiling the app.
  await expect(panel).toBeVisible({ timeout: 90_000 });
  if (wait) await expect(panel.locator('.session-history')).toContainText('Answer 5.', { timeout: 20_000 });
  return panel;
}

export const popoverOf = (page: Page) => page.getByTestId('latest-update-popover');

/** Nothing of the recap is drawn in the panel itself: neither its rows nor its
 *  text (the popover is portalled to the body, outside the panel). */
export async function expectNoStrip(panel: Locator, texts: string[] = [OVERVIEW_ZH, RECAP_ZH]): Promise<void> {
  await expect(panel.getByTestId('session-recap-overview')).toHaveCount(0);
  await expect(panel.getByTestId('session-recap-latest')).toHaveCount(0);
  for (const t of texts) await expect(panel).not.toContainText(t);
}

/** "+" -> More of this column's composer; returns the flyout (portalled under <body>). */
async function openMore(panel: Locator): Promise<Locator> {
  await panel.locator('.chat-plus-btn').first().click();
  const menu = panel.locator('.chat-plus-menu[role=menu]').first();
  await expect(menu).toBeVisible();
  await moreRow(menu).click();
  const more = moreMenu(panel.page());
  await expect(more).toBeVisible();
  return more;
}

/** The rows of the "+" menu's More flyout, where every caller-defined row lives. */
export async function moreMenuLabels(panel: Locator): Promise<string[]> {
  const more = await openMore(panel);
  return (await more.locator('button.chat-plus-menu-item').allInnerTexts()).map((t) => t.trim());
}

/** Open "Latest update" from "+" -> More; returns the popover. */
export async function openLatestUpdate(panel: Locator): Promise<Locator> {
  const page = panel.page();
  const more = await openMore(panel);
  const row = more.locator('button.chat-plus-menu-item[data-action-id="latest-update"]');
  await expect(row).toBeVisible();
  await expect(row).toHaveText(/Latest update/);
  await row.click();
  const pop = popoverOf(page);
  await expect(pop).toBeVisible();
  // The "+" menu and its More flyout both close.
  await expect(page.locator('.chat-plus-menu[role=menu]')).toHaveCount(0);
  return pop;
}

export async function expectRows(pop: Locator, overview: string | null, recap: string): Promise<void> {
  if (overview) {
    const o = pop.getByTestId('session-recap-overview');
    await expect(o.locator('.latest-update-label')).toHaveText('Overall');
    await expect(o.locator('.latest-update-text')).toHaveText(overview);
  } else {
    await expect(pop.getByTestId('session-recap-overview')).toHaveCount(0);
  }
  const l = pop.getByTestId('session-recap-latest');
  await expect(l.locator('.latest-update-label')).toHaveText('Latest');
  await expect(l.locator('.latest-update-text')).toHaveText(recap);
}

/** The popover sits wholly inside the viewport. */
export async function expectInViewport(pop: Locator): Promise<void> {
  const box = (await pop.boundingBox())!;
  const vp = pop.page().viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 0.5);
}

export async function shoot(page: Page, name: string, clip?: Locator): Promise<void> {
  await fs.mkdir(SHOT_DIR, { recursive: true });
  const engine = page.context().browser()?.browserType().name() ?? 'browser';
  const box = clip ? await clip.boundingBox() : null;
  await page.screenshot({
    path: `${SHOT_DIR}/${engine}-${name}.png`,
    ...(box ? { clip: { x: Math.max(0, box.x - 20), y: Math.max(0, box.y - 20), width: Math.min(box.width + 40, 1280), height: box.height + 120 } } : {}),
  });
}
