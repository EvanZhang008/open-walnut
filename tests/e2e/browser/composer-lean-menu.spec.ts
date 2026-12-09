import { test, expect, type Page, type Locator } from '@playwright/test';
import fs from 'node:fs/promises';
import { barOf, controlOf, expectNoteAndBtwOnce, mockControlsSession, CTRL_SESSION } from './composer-controls-overflow-helpers';
import { openDraft } from './draft-helpers';

// The + menu's mention row: its "@" key cap became a drawn icon (aria-hidden), so its name is its
// words alone (afbbde2449, "Every menu row is one drawn icon and one line of words").
const MENTION_ROW = /^Mention a /;

test.use({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1 });

async function enterHome(page: Page, sid = CTRL_SESSION) {
  await page.addInitScript((id) => {
    sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify([{ id, locked: false }]));
  }, sid);
  // Enter through a real link, then use the SPA's own controls for every action.
  await page.setContent(` <a href="http://localhost:${process.env.PW_TEST_PORT ?? 3457}/">Open Walnut</a>`);
  await page.getByRole('link', { name: 'Open Walnut' }).click();
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`);
  await expect(panel.locator('.session-panel-input .chat-input-textarea')).toBeVisible({ timeout: 20_000 });
  return panel;
}

/** Controls on the row drawn narrower than their own content (their row squeezed them). */
async function squeezedControls(panel: Locator): Promise<string[]> {
  return barOf(panel).evaluate((bar) => [...bar.querySelectorAll<HTMLElement>(':scope > [data-control-id]')]
    .filter((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0)
    .filter((el) => {
      const drawn = el.getBoundingClientRect().width;
      const before = el.style.cssText;
      el.style.flexShrink = '0';
      el.style.minWidth = 'max-content';
      const whole = el.getBoundingClientRect().width;
      el.style.cssText = before;
      return whole > drawn + 1;
    })
    .map((el) => el.dataset.controlId ?? ''));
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

test('one Reference row, Snooze and Add a trigger one click away, More flyout and direct Note/btw keep the main draft through repeated use', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await mockControlsSession(page, CTRL_SESSION);
  const panel = await enterHome(page);
  const composer = panel.locator('.session-panel-input').last();
  const input = composer.locator('.chat-input-textarea').first();
  const add = composer.locator('.chat-plus-btn').first();
  const mainMenu = composer.locator('.chat-plus-group > .chat-plus-menu').first();
  const more = page.getByRole('menu', { name: 'More composer actions' });
  await input.fill('Keep this unsent draft: review the long release checklist');
  for (let i = 0; i < 3; i++) {
    await add.click();
    await expect(mainMenu.getByRole('menuitem', { name: MENTION_ROW })).toHaveCount(1);
    await expect(mainMenu.locator('[data-add-control="note"], [data-add-control="btw"]')).toHaveCount(0);
    await expect(mainMenu.locator('[data-action-id="compact-context"]')).toHaveCount(0);
    // The session has a task, so its two wait rows sit on the "+" menu itself, in this order.
    await expect.poll(() => mainMenu.locator('[data-action-id]').evaluateAll(
      (rows) => rows.map((row) => row.getAttribute('data-action-id')),
    )).toEqual(['wait-until', 'trigger']);
    await mainMenu.getByRole('menuitem', { name: 'More actions', exact: true }).click();
    await expect(more).toBeVisible();
    await expect(more.getByRole('menuitem', { name: /Compact context/ })).toBeVisible();
    await expect(more.locator('[data-action-id="wait-until"], [data-action-id="trigger"]')).toHaveCount(0);
    await fits(page, more);
    await expect(mainMenu).toBeVisible();
    // A disabled item is still readable and does not dismiss either layer.
    const recall = more.getByRole('menuitem', { name: /Recall:/ });
    // Playwright waits for aria-disabled rows to become enabled; test their no-op directly.
    await recall.dispatchEvent('click');
    await expect(more).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more).toHaveCount(0);
    await expect(mainMenu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(mainMenu).toHaveCount(0);
    await expect(input).toHaveValue('Keep this unsent draft: review the long release checklist');
  }
  await composer.locator('.composer-direct-control[data-add-control="btw"]').click();
  await expect(composer.locator('.side-question-popover--threads')).toBeVisible();
  await composer.locator('.side-question-composer textarea').fill('A separate unsent aside');
  const btw = composer.locator('.composer-direct-control[data-add-control="btw"]');
  await expect(btw).toHaveAttribute('aria-expanded', 'true');
  await btw.click();
  await expect(composer.locator('.side-question-popover--threads')).toHaveCount(0);
  await expect(btw).toHaveAttribute('aria-expanded', 'false');
  await btw.click();
  await expect(composer.locator('.side-question-composer textarea')).toHaveValue('A separate unsent aside');
  await page.keyboard.press('Escape');
  await composer.locator('.composer-direct-control[data-add-control="note"]').click();
  await expect(composer.locator('.session-notes-editor')).toBeVisible();
  const note = composer.locator('.composer-direct-control[data-add-control="note"]');
  await expect(note).toHaveAttribute('aria-expanded', 'true');
  await note.click();
  await expect(composer.locator('.session-notes-editor')).toHaveCount(0);
  await note.click();
  await expect(composer.locator('.session-notes-editor')).toBeVisible();
  await expect(input).toHaveValue('Keep this unsent draft: review the long release checklist');
  await fs.mkdir('/tmp/composer-lean-menu', { recursive: true });
  await composer.screenshot({ path: '/tmp/composer-lean-menu/direct-controls.png' });
  expect(errors).toEqual([]);
});

test('Reference picks files and folders from the unified picker without dropping prose', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  await page.route('**/api/files/list?**', (route) => route.fulfill({ json: {
    path: '/tmp', entries: [{ name: 'release-guide.md', type: 'file', size: 23000 }, { name: 'reports', type: 'dir' }],
  } }));
  const panel = await enterHome(page);
  const composer = panel.locator('.session-panel-input').last();
  const input = composer.locator('.chat-input-textarea').first();
  // The fixture's seeded tasks share the very same All picker with files and folders.
  await input.fill('Review ');
  await composer.locator('.chat-plus-btn').first().click();
  await composer.getByRole('menuitem', { name: MENTION_ROW }).click();
  const taskRow = composer.locator('.mention-palette .mention-row-task').first();
  await expect(taskRow).toBeVisible();
  await taskRow.click();
  await expect(input).toHaveValue(/^Review @\[.+\] $/);
  for (const kind of ['file', 'folder']) {
    await input.fill('Review ');
    await composer.locator('.chat-plus-btn').first().click();
    await composer.getByRole('menuitem', { name: MENTION_ROW }).click();
    const palette = composer.locator('.mention-palette');
    await expect(palette).toBeVisible();
    if (kind === 'file') await palette.locator('.mention-row', { hasText: 'release-guide.md' }).click();
    else {
      const folder = palette.locator('.mention-row[title="/tmp/reports"]');
      await folder.hover();
      await folder.locator('.mention-pick-btn').click();
    }
    await expect(input).toHaveValue(kind === 'file' ? 'Review @/tmp/release-guide.md ' : 'Review @/tmp/reports ');
  }
});

test('short draft menu and phone composer retain reachable direct controls and scrollable More', async ({ page }) => {
  // A row that never settles (its short form read 4 px apart with and without its detail, under a
  // phone key's 44 px floor) logs that it kept changing its shape.
  const loops: string[] = [];
  page.on('console', (m) => { if (/kept changing its shape|Maximum update depth/.test(m.text())) loops.push(m.text().slice(0, 300)); });
  await mockControlsSession(page, CTRL_SESSION);
  const panel = await enterHome(page);
  await page.setViewportSize({ width: 390, height: 600 });
  const composer = panel.locator('.session-panel-input').last();
  // A 390 px phone row cannot hold btw and Notes (44 px finger targets) beside Bypass and the
  // model: they fold into the + menu, once each, and the model keeps its name. Each switch from
  // the desktop layout measures the row afresh; a control measured while its row squeezed it read
  // as fitting and the squeeze stayed (2026-11-24), so three switches, and no control squeezed.
  for (let i = 0; i < 3; i++) {
    if (i > 0) {
      await page.setViewportSize({ width: 1200, height: 760 });
      await expect(barOf(panel)).not.toHaveAttribute('data-direct-folded', 'true');
      await page.setViewportSize({ width: 390, height: 600 });
    }
    await expect(barOf(panel)).toHaveAttribute('data-direct-folded', 'true');
    await expect.poll(() => squeezedControls(panel), { message: `switch ${i + 1}: a control on the row is narrower than its own content` }).toEqual([]);
  }
  expect(await expectNoteAndBtwOnce(panel)).toBe('menu');
  await expect(controlOf(panel, 'model').locator('button')).toContainText('Fable');
  expect(loops, 'the row settles on one shape').toEqual([]);
  await composer.locator('.chat-plus-btn').first().click();
  await composer.getByRole('menuitem', { name: 'More actions', exact: true }).click();
  await fits(page, page.getByRole('menu', { name: 'More composer actions' }));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1100, height: 420 });
  const draft = await openDraft(page);
  await draft.locator('.chat-plus-btn').click();
  const menu = draft.locator('.chat-plus-group > .chat-plus-menu');
  await expect(menu.getByRole('menuitem', { name: MENTION_ROW })).toBeVisible();
  await fits(page, menu);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});
