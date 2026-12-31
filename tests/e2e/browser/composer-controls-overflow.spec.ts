import { test, expect } from '@playwright/test';
import {
  CTRL_SESSION, CTRL_FILLER, NARROW_WIDTH, COLUMN_NAME_ONLY, COLUMN_MODEL_IN_MENU,
  mockControlsSession, openControlsSession, clampColumn,
  overflowBtn, controlOf, barOf, rowState, expectSingleRow, shootComposer, recordRowShapes,
  addButton, addMenu, addRow, directControl, expectNoteAndBtwOnce,
  type SettingsWrites,
} from './composer-controls-overflow-helpers';

test('wide composer keeps only full model and mode inline; add menu holds reply style, Note and btw are direct buttons', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  const panel = await openControlsSession(page, { narrow: false });
  expect((await rowState(panel)).visible).toEqual(['mode', 'model']);
  await expect(overflowBtn(panel)).toHaveCount(0);
  // The full row: not condensed, so the model pill has no short form.
  await expect(barOf(panel)).not.toHaveClass(/is-condensed/);
  await expect(controlOf(panel, 'mode').locator('.mode-toggle-pill-label')).toHaveText('Bypass');
  await expect(controlOf(panel, 'model').locator('.composer-model-pill-short')).toHaveCount(0);
  await expect(controlOf(panel, 'model').locator('button')).toContainText('Fable');
  await expectSingleRow(panel);

  await expect(directControl(panel, 'btw')).toBeVisible();
  await expect(directControl(panel, 'note')).toHaveText('Notes');
  await addButton(panel).click();
  await expect(addRow(panel, 'output')).toContainText('Rich');
  await expect(addRow(panel, 'btw')).toHaveCount(0);
  await expect(addRow(panel, 'note')).toHaveCount(0);
  await expect(controlOf(panel, 'output').locator('button')).toBeHidden();
  await expect(controlOf(panel, 'btw').locator('button')).toBeHidden();
  await expect(controlOf(panel, 'note').locator('button')).toBeHidden();
  const box = await addMenu(panel).boundingBox();
  expect(box).toBeTruthy();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await expect.poll(() => addMenu(panel).evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await shootComposer(panel, 'wide-add-menu', 420);
});

test('a row with room for the full controls keeps the full model name, however little room that is', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  const panel = await openControlsSession(page, { narrow: false });
  await expect(barOf(panel)).not.toHaveClass(/is-condensed/);
  for (const id of ['btw', 'note'] as const) await expect(directControl(panel, id)).toBeVisible();
  // The row's slack is its spacer plus what Note and btw give back: they fold into "+" before the
  // model key gives anything up (3c690c324c, the tight-column test below), so the edge where the
  // key condenses is the room past the full controls once they have folded. Measured on the
  // spacer alone, the -12 case only caught a two-frame condensed blink before the fold
  // (2026-11-23). Widening the send group by the slack less `leftPx` leaves the row exactly
  // that much room past the full controls, on the real fit path.
  const slack = await barOf(panel).evaluate((bar) => {
    const row = bar.parentElement!;
    const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
    const direct = [...row.querySelectorAll<HTMLElement>(':scope > [data-add-control]')]
      .reduce((px, el) => px + el.getBoundingClientRect().width + gap, 0);
    return row.querySelector('.chat-input-controls-spacer')!.getBoundingClientRect().width + direct;
  });
  const send = await panel.locator('.chat-send-group').first().evaluate((el) => el.getBoundingClientRect().width);
  const leaveRoom = async (leftPx: number) => page.evaluate((px) => {
    let style = document.getElementById('pw-send-widen') as HTMLStyleElement | null;
    if (!style) { style = document.createElement('style'); style.id = 'pw-send-widen'; document.head.appendChild(style); }
    style.textContent = `.chat-send-group { min-width: ${px}px !important; }`;
  }, Math.floor(send + slack - leftPx));
  const model = controlOf(panel, 'model').locator('button');
  await leaveRoom(4);
  await expect(barOf(panel)).toHaveAttribute('data-direct-folded', 'true');
  await expect(barOf(panel)).not.toHaveClass(/is-condensed/);
  await expect(model).toContainText('Fable 5.1');
  await expect(model).toContainText('High');
  // A few px short of the full row: then, and only then, the short form.
  await leaveRoom(-12);
  await expect(barOf(panel)).toHaveClass(/is-condensed/);
  await expect(model).toHaveText(/^Fable\s*45%$/);
  await expect(barOf(panel)).toHaveAttribute('data-direct-folded', 'true');
  await leaveRoom(4);
  await expect(barOf(panel)).not.toHaveClass(/is-condensed/);
  await expect(model).toContainText('Fable 5.1');
  await expectSingleRow(panel);
});

test('narrow composer condenses the row: Bypass and the short model name with its percentage', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  await mockControlsSession(page, CTRL_FILLER);
  const panel = await openControlsSession(page, { narrow: true });
  await expect(controlOf(panel, 'model').locator('.session-detail-context-pct')).toContainText('45%');
  await expect.poll(() => rowState(panel).then((state) => state.visible)).toEqual(['mode', 'model']);
  await expect(controlOf(panel, 'mode').locator('.mode-toggle-pill-label')).toHaveText('Bypass');
  await expect(barOf(panel)).toHaveClass(/is-condensed/);
  // The family word, the percentage, nothing else: not the version, not the
  // 1M suffix, not the effort badge, and never the percentage alone.
  const model = controlOf(panel, 'model').locator('button');
  await expect(model.locator('.composer-model-pill-short')).toHaveText('Fable');
  await expect(model).toHaveText(/^Fable\s*45%$/);
  // The model key is the family's small quiet key, the size of Bypass beside it.
  expect(await model.evaluate((el) => getComputedStyle(el).fontSize)).toBe(await controlOf(panel, 'mode').locator('button').first().evaluate((el) => getComputedStyle(el).fontSize));
  await expect(model).toHaveAttribute('title', /fable-5-1/);
  await expect(overflowBtn(panel)).toHaveCount(0);
  await expectSingleRow(panel);
  await shootComposer(panel, 'narrow');
  // Note and btw gave their room up (or never needed to), and are still one tap away.
  await expectNoteAndBtwOnce(panel);
});

test('a narrow session opens with the model on its row in every frame, never moved into the menu and back', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  await mockControlsSession(page, CTRL_FILLER);
  const shapes = await recordRowShapes(page);
  const panel = await openControlsSession(page, { narrow: true });
  // Settled: Note and btw folded, the short name with its percentage.
  await expect(controlOf(panel, 'model').locator('button')).toHaveText(/^Fable\s*45%$/);
  await expect(barOf(panel)).toHaveAttribute('data-direct-folded', 'true');
  await expect(directControl(panel, 'btw')).toBeHidden();
  const drawn = await shapes();
  const first = drawn.findIndex((s) => s.includes('model'));
  expect(first, `the model was drawn: ${drawn.join(' > ')}`).toBeGreaterThanOrEqual(0);
  expect(drawn.slice(first).filter((s) => !s.includes('model')), `the row's shapes as drawn: ${drawn.join(' > ')}`).toEqual([]);
});

test('a tighter column keeps the model name and drops the percentage, which comes back with the room', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  await mockControlsSession(page, CTRL_FILLER);
  const panel = await openControlsSession(page, { narrow: true });
  const model = controlOf(panel, 'model').locator('button');
  const pct = model.locator('.session-detail-context-pct');
  await expect(pct).toContainText('45%');
  // Room for "Bypass" and "Fable", not for the percentage too.
  await clampColumn(page, COLUMN_NAME_ONLY);
  await expect(pct).toHaveCount(0);
  await expect(model.locator('.composer-model-pill-short')).toHaveText('Fable');
  await expect(model).toHaveText(/^Fable$/);
  // It shows one word, but its name still says the whole model (a screen reader hears which one).
  await expect(model).toHaveAccessibleName(/^Fable \S/);
  expect((await rowState(panel)).visible).toEqual(['mode', 'model']);
  await expect(overflowBtn(panel)).toHaveCount(0);
  await expectSingleRow(panel);
  await shootComposer(panel, 'tight');
  // Both pills are still the real controls.
  await expect(controlOf(panel, 'mode').locator('.mode-toggle-pill-label')).toHaveText('Bypass');
  await model.click();
  await expect(page.locator('.model-picker').first()).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Escape');
  // Back and forth three times: the percentage follows the room, the name never leaves.
  for (let i = 0; i < 3; i++) {
    await clampColumn(page, null);
    await expect(pct).toContainText('45%');
    await expect(model.locator('.composer-model-pill-short')).toHaveText('Fable');
    await expectSingleRow(panel);
    await clampColumn(page, COLUMN_NAME_ONLY);
    await expect(pct).toHaveCount(0);
    await expect(model.locator('.composer-model-pill-short')).toHaveText('Fable');
    await expectSingleRow(panel);
  }
  // Tighter still: the model leaves for the "..." menu, whose row repeats the short name.
  await clampColumn(page, COLUMN_MODEL_IN_MENU);
  await expect(overflowBtn(panel)).toBeVisible();
  expect((await rowState(panel)).visible).toEqual(['mode']);
  await overflowBtn(panel).click();
  await expect(page.getByTestId('composer-overflow-item-model')).toContainText('Fable');
  await page.keyboard.press('Escape');
  // Wide again: the full pill, with version, percentage and effort.
  await clampColumn(page, null);
  await page.setViewportSize({ width: 2200, height: 800 });
  await expect(model.locator('.composer-model-pill-short')).toHaveCount(0);
  // The wide pill: name, percentage, effort, and the menu caret.
  await expect(model).toHaveText(/^Fable 5\.1 45% · High$/);
  await expect(model.locator('.btn-caret svg')).toHaveCount(1);
  await expect(barOf(panel)).not.toHaveClass(/is-condensed/);
});

test('reply style in add menu updates the session twice and keeps the menu label in sync', async ({ page }) => {
  const writes: SettingsWrites = { body: [] };
  await mockControlsSession(page, CTRL_SESSION, writes);
  await mockControlsSession(page, CTRL_FILLER);
  const panel = await openControlsSession(page, { narrow: true });
  const text = panel.locator('.session-panel-input .chat-input-textarea');
  await text.fill('Do not send this draft');
  await addButton(panel).click();
  // The row is its name and the current style, whole: no words about what a press does,
  // so the label reads as the current state and not as an action.
  await expect(addRow(panel, 'output')).toHaveText('Reply style: Rich');
  await shootComposer(panel, 'reply-style-row-rich', 420);
  await addRow(panel, 'output').click();
  await expect.poll(() => writes.body.some((body) => body.output_mode === 'markdown')).toBe(true);
  await expect(text).toHaveValue('Do not send this draft');
  await addButton(panel).click();
  await expect(addRow(panel, 'output')).toHaveText('Reply style: Markdown');
  await addRow(panel, 'output').click();
  await expect.poll(() => writes.body.some((body) => body.output_mode === 'rich')).toBe(true);
  await addButton(panel).click();
  await expect(addRow(panel, 'output')).toHaveText('Reply style: Rich');
  await shootComposer(panel, 'reply-style-restored', 420);
});

test('side thread and note open from their direct buttons without opening the add menu', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  // A column with room for them beside the model pill and its percentage.
  const panel = await openControlsSession(page, { narrow: false });
  await directControl(panel, 'btw').click();
  await expect(addMenu(panel)).toHaveCount(0);
  await expect(panel.locator('.session-panel-input .side-question-popover--threads')).toBeVisible();
  await expect(panel.locator('.session-panel-input .side-question-composer textarea')).toBeVisible();
  await shootComposer(panel, 'side-thread', 420);
  await page.keyboard.press('Escape');
  await expect(panel.locator('.session-panel-input .side-question-popover--threads')).toHaveCount(0);

  await directControl(panel, 'note').click();
  await expect(panel.locator('.session-panel-input .session-notes-editor')).toBeVisible();
  await expect(addMenu(panel)).toHaveCount(0);
  await expect(controlOf(panel, 'note')).toHaveAttribute('data-hidden', 'true');
});

test('a tight column folds Note and btw into the add menu before the model pill gives anything up, and they come back with the room', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  const panel = await openControlsSession(page, { narrow: false });
  await expect(directControl(panel, 'btw')).toBeVisible();
  // 260px: the row keeps Bypass and the model name only with the buttons' room.
  await clampColumn(page, COLUMN_NAME_ONLY);
  await expect(barOf(panel)).toHaveAttribute('data-direct-folded', 'true');
  expect((await rowState(panel)).visible).toEqual(['mode', 'model']);
  await expect(controlOf(panel, 'model').locator('.composer-model-pill-short')).toHaveText('Fable');
  await expect(overflowBtn(panel)).toHaveCount(0);
  await expectSingleRow(panel);
  for (const id of ['btw', 'note'] as const) await expect(directControl(panel, id)).toBeHidden();
  await shootComposer(panel, 'folded');

  await addButton(panel).click();
  await expect(addRow(panel, 'btw')).toContainText('btw');
  await addRow(panel, 'btw').click();
  await expect(addMenu(panel)).toHaveCount(0);
  await expect(panel.locator('.session-panel-input .side-question-popover--threads')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel.locator('.session-panel-input .side-question-popover--threads')).toHaveCount(0);
  await addButton(panel).click();
  await expect(addRow(panel, 'note')).toHaveText('Notes');
  await addRow(panel, 'note').click();
  await expect(panel.locator('.session-panel-input .session-notes-editor')).toBeVisible();
  await page.keyboard.press('Escape');

  await clampColumn(page, null);
  for (const id of ['btw', 'note'] as const) await expect(directControl(panel, id)).toBeVisible();
  await expect(barOf(panel)).not.toHaveAttribute('data-direct-folded', 'true');
  await addButton(panel).click();
  for (const id of ['btw', 'note']) await expect(addRow(panel, id)).toHaveCount(0);
});

test('model picker stays anchored and repeated resize restores full model without moving reply style inline', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  await mockControlsSession(page, CTRL_FILLER);
  const panel = await openControlsSession(page, { narrow: true });
  await controlOf(panel, 'model').locator('button').click();
  await expect(page.locator('.model-picker').first()).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 2200, height: 800 });
  await expect.poll(() => controlOf(panel, 'model').locator('button').innerText()).toContain('Fable');
  expect((await rowState(panel)).visible).toEqual(['mode', 'model']);
  await expect(overflowBtn(panel)).toHaveCount(0);
  await page.setViewportSize({ width: NARROW_WIDTH, height: 800 });
  await expect(controlOf(panel, 'model').locator('.composer-model-pill-short')).toHaveText('Fable');
  await expect(controlOf(panel, 'model').locator('.session-detail-context-pct')).toContainText('45%');
  expect((await rowState(panel)).visible).toEqual(['mode', 'model']);
  await expectSingleRow(panel);
  await expectNoteAndBtwOnce(panel);
  await addButton(panel).click();
  await expect(addRow(panel, 'output')).toBeVisible();
});

test('unknown context percentage is never invented and model remains selectable', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION, undefined, 0);
  await mockControlsSession(page, CTRL_FILLER);
  const panel = await openControlsSession(page, { narrow: true });
  await expect(controlOf(panel, 'model').locator('.session-detail-context-pct')).toHaveCount(0);
  const model = controlOf(panel, 'model').locator('button');
  await expect(model).toHaveAttribute('title', /fable-5-1/);
  await model.click();
  await expect(page.locator('.model-picker').first()).toBeVisible({ timeout: 10_000 });
  await expectSingleRow(panel);
});

test('failed reply-style update restores the previous value and stays usable', async ({ page }) => {
  const writes: SettingsWrites = { body: [] };
  await mockControlsSession(page, CTRL_SESSION, writes);
  const rejectUpdate = async (route: import('@playwright/test').Route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    writes.body.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ status: 503, json: { error: 'Temporary failure' } });
  };
  await page.route(`**/api/sessions/${CTRL_SESSION}`, rejectUpdate);
  const panel = await openControlsSession(page, { narrow: false });
  await addButton(panel).click();
  await addRow(panel, 'output').click();
  await expect.poll(() => writes.body.length).toBeGreaterThan(0);
  await addButton(panel).click();
  await expect(addRow(panel, 'output')).toContainText('Rich');
  await addButton(panel).click();
  await page.unroute(`**/api/sessions/${CTRL_SESSION}`, rejectUpdate);
  await addButton(panel).click();
  await addRow(panel, 'output').click();
  await expect.poll(() => writes.body.some((body) => body.output_mode === 'markdown')).toBe(true);
  await addButton(panel).click();
  await expect(addRow(panel, 'output')).toContainText('Markdown');
});

test('two rapid style changes send sequential writes and retain the last choice', async ({ page }) => {
  const writes: SettingsWrites = { body: [] };
  await mockControlsSession(page, CTRL_SESSION, writes);
  let releaseFirst: (() => void) | undefined;
  const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let firstArrivedSignal: (() => void) | undefined;
  const firstArrived = new Promise<void>((resolve) => { firstArrivedSignal = resolve; });
  await page.route(`**/api/sessions/${CTRL_SESSION}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    writes.body.push(route.request().postDataJSON() as Record<string, unknown>);
    if (writes.body.length === 1) { firstArrivedSignal?.(); await firstBlocked; }
    await route.fulfill({ json: { session: {
      claudeSessionId: CTRL_SESSION, mode: 'bypass', process_status: 'idle',
      output_mode: route.request().postDataJSON().output_mode,
    } } });
  });
  const panel = await openControlsSession(page, { narrow: false });
  const add = addButton(panel);
  await add.click();
  await addRow(panel, 'output').click();
  await firstArrived;
  try {
    await add.click();
    await expect(addRow(panel, 'output')).toContainText('Markdown');
    await addRow(panel, 'output').click();
    await expect(addRow(panel, 'output')).toHaveCount(0);
    expect(writes.body).toHaveLength(1);
  } finally {
    releaseFirst?.();
  }
  await expect.poll(() => writes.body.length).toBe(2);
  await expect.poll(() => writes.body.at(-1)?.output_mode).toBe('rich');
  await add.click();
  await expect(addRow(panel, 'output')).toContainText('Rich');
});

test('a later failed style change restores the last confirmed value', async ({ page }) => {
  const writes: SettingsWrites = { body: [] };
  await mockControlsSession(page, CTRL_SESSION, writes);
  let releaseFirst: (() => void) | undefined;
  const held = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let firstArrivedSignal: (() => void) | undefined;
  const firstArrived = new Promise<void>((resolve) => { firstArrivedSignal = resolve; });
  await page.route(`**/api/sessions/${CTRL_SESSION}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    writes.body.push(route.request().postDataJSON() as Record<string, unknown>);
    if (writes.body.length === 1) {
      firstArrivedSignal?.();
      await held;
      await route.fulfill({ json: { session: {
        claudeSessionId: CTRL_SESSION, process_status: 'idle', mode: 'bypass', output_mode: 'markdown',
      } } });
      return;
    }
    await route.fulfill({ status: 503, json: { error: 'Temporary failure' } });
  });
  const panel = await openControlsSession(page, { narrow: false });
  await addButton(panel).click();
  await addRow(panel, 'output').click();
  await firstArrived;
  try {
    await addButton(panel).click();
    await addRow(panel, 'output').click();
    expect(writes.body).toHaveLength(1);
  } finally {
    releaseFirst?.();
  }
  await expect.poll(() => writes.body.length).toBe(2);
  await addButton(panel).click();
  await expect(addRow(panel, 'output')).toContainText('Markdown');
});

test('short viewport scrolls the add menu to every action without clipping, and Note still opens', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  const panel = await openControlsSession(page, { narrow: false });
  await page.setViewportSize({ width: 1200, height: 420 });
  await addButton(panel).click();
  const menu = addMenu(panel);
  const box = await menu.boundingBox();
  expect(box).toBeTruthy();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(420);
  await addRow(panel, 'output').scrollIntoViewIfNeeded();
  await expect(addRow(panel, 'output')).toBeVisible();
  await addRow(panel, 'output').click();
  await expect(addMenu(panel)).toHaveCount(0);
  await directControl(panel, 'note').click();
  await expect(panel.locator('.session-panel-input .session-notes-editor')).toBeVisible();
});

test('menu Escape, outside click and reload leave add actions and draft usable', async ({ page }) => {
  await mockControlsSession(page, CTRL_SESSION);
  const panel = await openControlsSession(page, { narrow: false });
  await addButton(panel).click();
  await page.keyboard.press('Escape');
  await expect(addMenu(panel)).toHaveCount(0);
  await addButton(panel).click();
  await panel.locator('.session-history').click({ position: { x: 5, y: 5 } });
  await expect(addMenu(panel)).toHaveCount(0);
  const textarea = panel.locator('.session-panel-input .chat-input-textarea');
  await textarea.fill('A pending draft survives reload');
  await expect.poll(() => page.evaluate(() => Object.values(localStorage).includes('A pending draft survives reload'))).toBe(true);
  await page.reload();
  const reloaded = page.locator(`.main-page-session-column .session-panel[data-session-id="${CTRL_SESSION}"]`);
  await expect(reloaded.locator('.session-panel-input .chat-input-textarea')).toHaveValue('A pending draft survives reload');
  await addButton(reloaded).click();
  await expect(addRow(reloaded, 'output')).toContainText('Rich');
});

// Home is not measured again on a return when nothing changed while it was away (the row's
// observer stays on, a change while away is owed): a column narrowed, or a window widened, while
// another page shows still gives the row the shape of its room when Home comes back (2026-12-11).
test('a row whose room changed while another page showed fits that room when Home shows again', async ({ page }) => {
  test.setTimeout(120_000);
  await mockControlsSession(page, CTRL_SESSION);
  await mockControlsSession(page, CTRL_FILLER);
  const panel = await openControlsSession(page, { narrow: true });
  const model = controlOf(panel, 'model').locator('button');
  const pct = model.locator('.session-detail-context-pct');
  await expect(pct).toContainText('45%');
  // The column width that leaves the row room for the name only, found on Home.
  await clampColumn(page, COLUMN_NAME_ONLY);
  await expect(pct).toHaveCount(0);
  const tight = await page.evaluate(() => Number(/width: (\d+)px/.exec(document.getElementById('pw-column-clamp')?.textContent ?? '')?.[1]));
  expect(tight).toBeGreaterThan(0);
  await clampColumn(page, null);
  await expect(pct).toContainText('45%');
  const settings = page.getByTestId('sidebar-core-app-settings');
  const home = page.locator('.sidebar-home-group a[href="/"]');
  for (let i = 0; i < 2; i++) {
    await settings.click();
    await expect(page.locator('.main-page-wrapper-hidden')).toHaveCount(1);
    await clampColumn(page, tight, { exact: true });
    await home.click();
    await expect(pct).toHaveCount(0);
    await expect(model.locator('.composer-model-pill-short')).toHaveText('Fable');
    await expectSingleRow(panel);
    await settings.click();
    await expect(page.locator('.main-page-wrapper-hidden')).toHaveCount(1);
    await clampColumn(page, null, { exact: true });
    await home.click();
    await expect(pct).toContainText('45%');
    await expectSingleRow(panel);
  }
  // The window widened while away: the full pill when Home is back.
  await settings.click();
  await expect(page.locator('.main-page-wrapper-hidden')).toHaveCount(1);
  await page.setViewportSize({ width: 2200, height: 800 });
  await home.click();
  await expect(model.locator('.composer-model-pill-short')).toHaveCount(0);
  await expect(model).toHaveText(/^Fable 5\.1 45% · High$/);
  await expect(barOf(panel)).not.toHaveClass(/is-condensed/);
});
