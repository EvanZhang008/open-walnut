/**
 * The composer's permission-mode pill is a menu (2026-11-12, the user: "remove the tab thing
 * not needed ... make it drop down menu can select"): no shortcut hint on the pill, a click
 * lists every mode with the current one checked, a pick switches to it. Walked on the three
 * composers that draw it: a running session, the side chat drawer and the new-task draft.
 */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { mockControlsSession, CTRL_SESSION, directControl, type SettingsWrites } from './composer-controls-overflow-helpers';
import { openDraft } from './draft-helpers';
import { modeMenu, pickMode } from './permission-mode-helpers';

test.use({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1 });

const SHOTS = process.env.MODE_MENU_SHOTS ?? '/tmp/permission-mode-menu';
const LABELS = ['Plan', 'Default', "Don't Ask", 'Accept', 'Auto', 'Bypass'];
// What each mode does, in a few muted words at the right of its name (src/core/types.ts SESSION_MODES).
const HINTS = ['reads, changes nothing', 'asks before risky steps', 'never asks, denies the rest',
  'edits files freely', 'a checker allows safe steps', 'allows every action without asking'];

async function enterHome(page: Page): Promise<Locator> {
  await page.addInitScript((id) => {
    sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify([{ id, locked: false }]));
  }, CTRL_SESSION);
  // Enter through a real link, then use the SPA's own controls for every action.
  await page.setContent(` <a href="http://localhost:${process.env.PW_TEST_PORT ?? 3457}/">Open Walnut</a>`);
  await page.getByRole('link', { name: 'Open Walnut' }).click();
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  // The page has loaded, as a person waits for it to: on the dev server the load is held
  // until the console's modules are in (boot-shell.ts, holdLoadForApp). A click waits only
  // for the navigation to start, so without this the composer's 20 s below also paid for
  // the cold module load, which outgrew it (about 2,800 modules on 2026-12-08, 2,400 when
  // this spec was last green; 20 to 23 s on a busy dev host, every run).
  await page.waitForLoadState('load');
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${CTRL_SESSION}"]`);
  await expect(panel.locator('.session-panel-input .chat-input-textarea')).toBeVisible({ timeout: 20_000 });
  // The record and its history are in: the controls row has settled.
  await expect(panel.locator('.session-history')).toContainText('Answer 5.', { timeout: 20_000 });
  await expect(panel.locator('.session-panel-input [data-control-id="mode"] .mode-toggle-pill')).toBeVisible();
  return panel;
}

/** The menu settles inside the viewport (placement re-runs once its rows have laid out). */
async function fits(page: Page, menu: Locator) {
  await expect(async () => {
    const box = await menu.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box).toBeTruthy();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  }).toPass({ timeout: 3000 });
}

test('a running session: no shortcut hint, the pill opens a menu of every mode and a pick switches', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const writes: SettingsWrites = { body: [] };
  await mockControlsSession(page, CTRL_SESSION, writes);
  const panel = await enterHome(page);
  const composer = panel.locator('.session-panel-input').last();
  const input = composer.locator('.chat-input-textarea').first();
  const pill = composer.locator('[data-control-id="mode"] .mode-toggle-pill');
  const menu = modeMenu(pill);
  await input.fill('Keep this unsent draft while the mode changes');

  // The pill is the mode's name alone, then the menu caret.
  await expect(pill.locator('.mode-toggle-pill-label')).toHaveText('Bypass');
  await expect(page.locator('.mode-toggle-pill-shortcut')).toHaveCount(0);
  await expect(pill).toHaveAttribute('aria-expanded', 'false');

  // Open, read, close, three times over: every mode, the current one checked.
  for (let i = 0; i < 3; i++) {
    await pill.click();
    await expect(menu).toBeVisible();
    await expect(pill).toHaveAttribute('aria-expanded', 'true');
    await expect(menu.getByRole('option')).toHaveCount(LABELS.length);
    await expect(menu.locator('.permission-mode-name')).toHaveText(LABELS);
    await expect(menu.locator('.permission-mode-hint')).toHaveText(HINTS);
    await expect(menu.locator('[role="option"][aria-selected="true"]')).toHaveCount(1);
    await expect(menu.locator('[role="option"][data-mode="bypass"]')).toHaveAttribute('aria-selected', 'true');
    await fits(page, menu);
    // The current mode is a Picked row: its name in --accent-text at weight 500, no checkmark,
    // no fill, never orange (Bypass's warning is its hint's, so the warning never reads as the pick).
    expect(await menu.innerText()).not.toMatch(/[✓✔]/);
    const current = menu.locator('[role="option"][aria-selected="true"]');
    await expect(current).toHaveClass(/wn-pick-row/);
    await expect(menu.locator('svg')).toHaveCount(0);
    const other = menu.locator('[role="option"][data-mode="default"]');
    const accentText = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--accent-text)';
      document.body.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    });
    const nameStyle = (row: Locator) => row.locator('.permission-mode-name').evaluate((el) => {
      const s = getComputedStyle(el);
      return { color: s.color, weight: s.fontWeight };
    });
    expect(await nameStyle(current), 'the pick is the name in --accent-text').toEqual({ color: accentText, weight: '500' });
    expect((await nameStyle(other)).color).not.toBe(accentText);
    const fill = (row: Locator) => row.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await fill(current), 'the pick is never a fill').toBe(await fill(other));
    const hintColor = (row: Locator) => row.locator('.permission-mode-hint').evaluate((el) => getComputedStyle(el).color);
    expect(await hintColor(current), 'Bypass warns in its hint').not.toBe(await hintColor(other));
    // Small warning text uses the darker warning twin: --warning itself reads about 2.2:1 on white.
    expect(await hintColor(current), 'the warning hint is readable small text').toBe('rgb(158, 83, 0)');
    // No column kept for a mark: every name starts at the row's padding.
    const nameX = async (row: Locator) => (await row.locator('.permission-mode-name').boundingBox())!.x - (await row.boundingBox())!.x;
    expect(Math.abs((await nameX(other)) - (await nameX(current))), 'names line up').toBeLessThanOrEqual(0.5);
    expect(await nameX(current), 'no mark column before the name').toBeLessThanOrEqual(10);
    // Compact, like the model menu beside it: one line per mode, no wider than its name and hint need.
    const menuBox = (await menu.boundingBox())!;
    expect(menuBox.width, 'the menu fits its content').toBeLessThan(320);
    expect(menuBox.height, 'six one-line rows and a heading').toBeLessThan(240);
    for (const row of await menu.getByRole('option').all()) {
      expect((await row.boundingBox())!.height, 'a mode is one line').toBeLessThanOrEqual(32);
      await expect(row).toHaveAttribute('title', /\S/);
      await expect(row.locator('.permission-mode-hint'), 'each mode says what it does').toHaveText(/\S/);
    }
    if (i === 0) {
      await fs_mkdir();
      await page.screenshot({ path: `${SHOTS}/1-session-menu.png` });
      // Escape closes the menu alone.
      await page.keyboard.press('Escape');
    } else if (i === 1) {
      // A press elsewhere closes it too.
      await panel.locator('.session-history').click({ position: { x: 20, y: 20 } });
    } else {
      // The pill is its own toggle.
      await pill.click();
    }
    await expect(menu).toHaveCount(0);
    await expect(input).toHaveValue('Keep this unsent draft while the mode changes');
  }
  expect(writes.body.filter((b) => 'mode' in b)).toEqual([]);

  // The current mode again: nothing is written.
  await pickMode(pill, 'bypass');
  expect(writes.body.filter((b) => 'mode' in b)).toEqual([]);

  // A pick switches: Plan in amber, then Auto.
  await pickMode(pill, 'plan');
  await expect(pill.locator('.mode-toggle-pill-label')).toHaveText('Plan');
  await expect(pill).toHaveClass(/plan-active/);
  await expect.poll(() => writes.body.filter((b) => 'mode' in b).map((b) => b.mode)).toEqual(['plan']);
  await pill.click();
  await expect(menu.locator('[role="option"][data-mode="plan"]')).toHaveAttribute('aria-selected', 'true');
  await menu.locator('[role="option"][data-mode="auto"]').click();
  await expect(menu).toHaveCount(0);
  await expect(pill.locator('.mode-toggle-pill-label')).toHaveText('Auto');
  await expect(pill).not.toHaveClass(/plan-active/);
  await expect.poll(() => writes.body.filter((b) => 'mode' in b).map((b) => b.mode)).toEqual(['plan', 'auto']);

  // From the keyboard: Enter opens it on the current mode, arrows move, Enter picks.
  await pill.focus();
  await page.keyboard.press('Enter');
  await expect(menu.locator('[role="option"][data-mode="auto"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('[role="option"][data-mode="bypass"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(pill.locator('.mode-toggle-pill-label')).toHaveText('Bypass');

  // Shift+Tab in the box still steps the enabled cycle (Bypass → Plan).
  await input.click();
  await input.press('Shift+Tab');
  await expect(pill.locator('.mode-toggle-pill-label')).toHaveText('Plan');
  await expect(input).toHaveValue('Keep this unsent draft while the mode changes');
  expect(errors).toEqual([]);
});

test('a phone-width column: the menu stays on screen', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  const panel = await enterHome(page);
  await page.setViewportSize({ width: 390, height: 600 });
  const pill = panel.locator('.session-panel-input [data-control-id="mode"] .mode-toggle-pill');
  await expect(pill).toBeVisible();
  await pill.click();
  const menu = modeMenu(pill);
  await expect(menu.getByRole('option')).toHaveCount(LABELS.length);
  await fits(page, menu);
  await page.screenshot({ path: `${SHOTS}/2-phone-menu.png` });
  await menu.locator('[role="option"][data-mode="plan"]').click();
  await expect(pill.locator('.mode-toggle-pill-label')).toHaveText('Plan');
});

test('the side chat composer and the new-task draft pick their mode from the same menu', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  const panel = await enterHome(page);

  // Side chats: the mode the next side chat starts in.
  await directControl(panel, 'btw').click();
  const drawer = panel.locator('.side-question-popover--threads');
  await expect(drawer).toBeVisible();
  const threadPill = drawer.locator('.side-question-composer .mode-toggle-pill').first();
  await expect(threadPill.locator('.mode-toggle-pill-shortcut')).toHaveCount(0);
  await drawer.locator('.side-question-composer textarea').fill('An unsent aside');
  await threadPill.click();
  const menu = modeMenu(threadPill);
  await expect(menu.getByRole('option')).toHaveCount(LABELS.length);
  await fits(page, menu);
  await page.screenshot({ path: `${SHOTS}/3-side-chat-menu.png` });
  await menu.locator('[role="option"][data-mode="plan"]').click();
  // The pick is the drawer's own: it stays open, with its draft.
  await expect(drawer).toBeVisible();
  await expect(threadPill.locator('.mode-toggle-pill-label')).toHaveText('Plan');
  await expect(drawer.locator('.side-question-composer textarea')).toHaveValue('An unsent aside');
  await threadPill.click();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(drawer).toBeVisible();
  // With the menu gone, Escape is the drawer's own.
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);

  // The draft: the mode the task starts in.
  const draft = await openDraft(page);
  const draftPill = draft.locator('.draft-actions-bar .draft-mode-pill');
  await expect(draftPill).toHaveAttribute('data-mode', 'bypass');
  await expect(draftPill.locator('.mode-toggle-pill-shortcut')).toHaveCount(0);
  await draftPill.click();
  await expect(modeMenu(draftPill).getByRole('option')).toHaveCount(LABELS.length);
  await fits(page, modeMenu(draftPill));
  await page.screenshot({ path: `${SHOTS}/4-draft-menu.png` });
  await modeMenu(draftPill).locator('[role="option"][data-mode="accept"]').click();
  await expect(draftPill).toHaveAttribute('data-mode', 'accept');
  await expect(draftPill.locator('.mode-toggle-pill-label')).toHaveText('Accept');
});

async function fs_mkdir(): Promise<void> {
  const fs = await import('node:fs/promises');
  await fs.mkdir(SHOTS, { recursive: true });
}
