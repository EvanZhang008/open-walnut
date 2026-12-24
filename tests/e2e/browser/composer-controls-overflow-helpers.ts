// Shared fixture and measurements for the composer controls in Chromium and WebKit.
import { expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import { isolateUiPrefs } from './todo-panel-helpers';

export const CTRL_SESSION = 'pw-composer-controls';
export const CTRL_FILLER = 'pw-composer-controls-filler';
export const SHOT_DIR = process.env.CTRL_SHOT_DIR ?? '/tmp/composer-plus';

function rows(prefix: string, n: number, inputTokens = 90_000) {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    msgId: `${prefix}-m${i}`,
    text: i % 2 === 0 ? `Question ${i}` : `Answer ${i}.`,
    ...(i === n - 1 && inputTokens > 0 ? { model: 'claude-fable-5-1', usage: { input_tokens: inputTokens } } : {}),
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
  }));
}

/** Requests the page made that change session settings, for scenario 4. */
export interface SettingsWrites { body: Record<string, unknown>[] }

/** One idle session whose composer shows every control. */
export async function mockControlsSession(page: Page, id: string, writes?: SettingsWrites, inputTokens = 90_000): Promise<void> {
  const messages = rows(id, 6, inputTokens);
  await page.route(`**/api/sessions/${id}/history**`, (route) => route.fulfill({
    json: { messages, total: messages.length, cursor: messages.length, delta: false },
  }));
  await page.route(`**/api/sessions/${id}`, async (route, request) => {
    if (request.url().includes('/history')) return route.fallback();
    if (request.method() === 'PATCH' || request.method() === 'PUT') {
      writes?.body.push(JSON.parse(request.postData() ?? '{}'));
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({
      json: {
        session: {
          claudeSessionId: id, taskId: `${id}-task`, project: 'Walnut',
          process_status: 'idle', mode: 'bypass', engine: 'claude',
          model: 'claude-fable-5-1', effort: 'high', effectiveEffort: 'high',
          output_mode: 'rich', startedAt: '2026-01-01T00:00:00.000Z',
          lastActiveAt: new Date().toISOString(), messageCount: messages.length,
          title: 'Composer controls', cwd: '/tmp',
          // The window the CLI reported, so the percentage is the real one and wears no estimate's ~.
          modelMaxWindow: 200_000, modelMaxWindowSource: 'cli-model-usage',
        },
      },
    });
  });
}

/** A third column, for a row too tight to hold the model pill's percentage. */
export const CTRL_FILLER_2 = 'pw-composer-controls-filler-2';

/** Viewport at which two columns condense the controls row (1100 no longer
 *  does: the home page gives the columns more room than it did on 2026-09-26). */
export const NARROW_WIDTH = 900;

/** Open `id` as the only column (wide) or beside filler columns (narrow); the
 *  narrow layout takes an explicit viewport width and column list. */
export async function openControlsSession(
  page: Page,
  opts: { narrow: boolean; width?: number; columns?: string[] },
): Promise<Locator> {
  const ids = opts.columns ?? (opts.narrow ? [CTRL_SESSION, CTRL_FILLER] : [CTRL_SESSION]);
  // The widths below assume the Home chat spot closed, as the fixture seeds it. The fixture's
  // prefs are shared: another spec's last write (a pagehide flush past its own route) opened the
  // spot here and took the columns' room (2026-11-16, CI). This page keeps its own prefs.
  await isolateUiPrefs(page);
  await page.addInitScript((list) => {
    sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify(list.map((id: string) => ({ id, locked: false }))));
  }, ids);
  await page.setViewportSize({ width: opts.width ?? (opts.narrow ? NARROW_WIDTH : 1280), height: 800 });
  await page.setContent(`<a href="${(await page.request.get('/')).url()}">Open Walnut</a>`);
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click();
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${CTRL_SESSION}"]`);
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(panel.locator('.session-history')).toContainText('Answer 5.', { timeout: 20_000 });
  await expect(barOf(panel)).toBeVisible();
  return panel;
}

/**
 * Column widths that put the controls row in each of its three shapes. The row
 * gets the column's width minus 140px (the mic/send cluster and padding), the
 * condensed pills measure Bypass with its menu caret 71 + gap 4 + "Fable" about 41
 * = 116 (2026-11-23), and " 45%" adds about 27: 260px leaves 120px (name only),
 * 220px leaves 80px (the model moves into the "..." menu). The home page's own column count
 * is a server setting the fixture does not change, so the tight shapes are
 * reached by clamping the column instead of opening a third one.
 */
export const COLUMN_NAME_ONLY = 260;
export const COLUMN_MODEL_IN_MENU = 220;

/**
 * Clamp every session column to `px`, or lift the clamp with null. The two named shapes
 * (COLUMN_NAME_ONLY, COLUMN_MODEL_IN_MENU) are measured on the controls session's composer;
 * `exact` clamps to `px` itself, for a spec whose column is another session's (that session's
 * panel need not be on screen).
 */
export async function clampColumn(page: Page, px: number | null, opts: { exact?: boolean } = {}): Promise<void> {
  const setWidth = (width: number | null) => page.evaluate((width) => {
    const id = 'pw-column-clamp';
    let style = document.getElementById(id) as HTMLStyleElement | null;
    if (!style) { style = document.createElement('style'); style.id = id; document.head.appendChild(style); }
    style.textContent = width == null ? '' : `.main-page-session-column {
      width: ${width}px !important; max-width: ${width}px !important; min-width: 0 !important; flex: 0 0 ${width}px !important;
    }`;
  }, width);
  if (opts.exact || (px !== COLUMN_NAME_ONLY && px !== COLUMN_MODEL_IN_MENU)) { await setWidth(px); return; }
  // A named shape is the controls row's room (120 or 80 px), not a column width. The column
  // around the composer is not a fixed amount: in a wide panel the chat's centred reading column
  // (--chat-column) leaves a gutter that a narrower column takes first (2026-11-22: one guess from
  // a wide panel left the row its full room). So clamp, measure the row, and correct until it fits.
  const room = px === COLUMN_NAME_ONLY ? 120 : 80;
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${CTRL_SESSION}"]`);
  const measure = () => panel.evaluate(async (panel) => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const column = panel.closest('.main-page-session-column')!;
    const bar = panel.querySelector('.composer-controls-bar')!;
    const spacer = bar.parentElement?.querySelector('.chat-input-controls-spacer');
    return { column: column.getBoundingClientRect().width, row: bar.getBoundingClientRect().width + (spacer?.getBoundingClientRect().width ?? 0) };
  });
  let m = await measure();
  let width = Math.round(m.column - m.row + room);
  for (let i = 0; i < 6; i++) {
    await setWidth(width);
    m = await measure();
    const off = Math.round(m.row - room);
    if (Math.abs(off) <= 1) return;
    width -= off;
  }
  throw new Error(`clampColumn: the controls row kept ${Math.round(m.row)} px, wanted ${room}`);
}

/**
 * Record, from before the page loads, every shape the controls session's row is drawn in, one entry
 * per change: `mode model` for the pills on the row. Read it with the function this returns.
 */
export async function recordRowShapes(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript((id) => {
    const shapes: string[] = [];
    (window as unknown as { __rowShapes: string[] }).__rowShapes = shapes;
    const tick = () => {
      const bar = [...document.querySelectorAll(`.main-page-session-column .session-panel[data-session-id="${id}"] .composer-controls-bar`)].pop();
      const drawn = bar && [...bar.querySelectorAll<HTMLElement>(':scope > [data-control-id]')].filter((el) => el.dataset.hidden !== 'true' && el.getBoundingClientRect().width > 0);
      const shape = drawn?.length ? drawn.map((el) => el.dataset.controlId).join(' ') : '';
      if (shape && shape !== shapes[shapes.length - 1]) shapes.push(shape);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, CTRL_SESSION);
  return () => page.evaluate(() => (window as unknown as { __rowShapes: string[] }).__rowShapes);
}

export const barOf = (panel: Locator) => panel.locator('.composer-controls-bar').last();
export const overflowBtn = (panel: Locator) => panel.getByTestId('composer-overflow-btn');
export const controlOf = (panel: Locator, id: string) => barOf(panel).locator(`[data-control-id="${id}"]`);

/** The composer's "+" button, its menu, and a session control row in that menu
 *  (only Reply style, `output`, is one now). */
export const addButton = (panel: Locator) => panel.locator('.session-panel-input .chat-plus-btn');
export const addMenu = (panel: Locator) => panel.locator('.session-panel-input .chat-plus-menu');
export const addRow = (panel: Locator, id: string) => addMenu(panel).locator(`[data-add-control="${id}"]`);
/** Note and btw: buttons of their own on the composer's controls row, never "+" rows. */
export const directControl = (panel: Locator, id: 'note' | 'btw') =>
  panel.locator(`.session-panel-input .chat-input-controls > [data-add-control="${id}"]`);

/** Note and btw sit in exactly one place: on the controls row as direct buttons,
 *  or, while a tight row folds them to keep its own controls whole, as rows of
 *  the "+" menu. Returns where they are; leaves the menu closed. */
export async function expectNoteAndBtwOnce(panel: Locator): Promise<'row' | 'menu'> {
  const folded = (await barOf(panel).getAttribute('data-direct-folded')) === 'true';
  for (const id of ['btw', 'note'] as const) {
    if (folded) await expect(directControl(panel, id)).toBeHidden();
    else await expect(directControl(panel, id)).toBeVisible();
  }
  await addButton(panel).click();
  await expect(addMenu(panel)).toBeVisible();
  for (const id of ['btw', 'note']) await expect(addRow(panel, id)).toHaveCount(folded ? 1 : 0);
  await panel.page().keyboard.press('Escape');
  await expect(addMenu(panel)).toHaveCount(0);
  return folded ? 'menu' : 'row';
}

/** Ids currently ON the row, and the row's height in pill-rows. */
export async function rowState(panel: Locator): Promise<{ visible: string[]; hidden: string[]; lines: number; height: number }> {
  return barOf(panel).evaluate((bar) => {
    const items = [...bar.querySelectorAll<HTMLElement>('[data-control-id]')];
    const visible = items.filter((el) => el.dataset.hidden !== 'true');
    // A line is the row's centre line: its items are centred, and a 28 px key beside a 23 px
    // pill starts lower but sits on the same line. Centres within 4 px are one line.
    const centres = visible.map((el) => { const b = el.getBoundingClientRect(); return (b.top + b.bottom) / 2; }).sort((a, b) => a - b);
    const lines = centres.filter((c, i) => i === 0 || c - centres[i - 1] > 4).length;
    return {
      visible: visible.map((el) => el.dataset.controlId!),
      hidden: items.filter((el) => el.dataset.hidden === 'true').map((el) => el.dataset.controlId!),
      lines,
      height: Math.round(bar.getBoundingClientRect().height),
    };
  });
}

/** The row holds one line of pills and never spills past the mic/send cluster. */
export async function expectSingleRow(panel: Locator): Promise<void> {
  const state = await rowState(panel);
  expect(state.lines, `the controls wrapped onto ${state.lines} lines`).toBeLessThanOrEqual(1);
  // No mic where the engine cannot record (Linux WebKit has no MediaRecorder):
  // boundingBox() would wait for it until the test timed out, so the row is
  // measured against the send group instead.
  const mic = panel.locator('.chat-input-controls .mic-btn-wrapper').first();
  const actions = await mic.count() ? mic : panel.locator('.chat-input-controls .chat-send-group').first();
  const [bar, cluster] = await Promise.all([barOf(panel).boundingBox(), actions.boundingBox()]);
  expect(bar).toBeTruthy();
  expect(cluster).toBeTruthy();
  expect(bar!.x + bar!.width, 'the controls row runs under the mic/send buttons').toBeLessThanOrEqual(cluster!.x + 1);
}

/** Every hidden control has a row that NAMES it and repeats whatever its live
 *  pill says (dropped when the pill just repeats the name; a pill that is its name
 *  plus a count, "Side chat 2", keeps only the count). Reading the
 *  value off the pill is the point: a second copy would drift. */
export async function expectMenuNamesHidden(panel: Locator, hidden: string[], names: Record<string, string>): Promise<void> {
  const page = panel.page();
  for (const id of hidden) {
    const row = page.getByTestId(`composer-overflow-item-${id}`);
    await expect(row.locator('.composer-overflow-item-name')).toHaveText(names[id]!);
    const pillText = await controlOf(panel, id).evaluate((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());
    const sameAsName = pillText.toLowerCase().replace(/[^a-z0-9]+/g, '') === names[id]!.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (sameAsName) {
      await expect(row.locator('.composer-overflow-item-value')).toHaveCount(0);
    } else {
      const rest = pillText.startsWith(names[id]!) ? pillText.slice(names[id]!.length).trim() : pillText;
      await expect(row.locator('.composer-overflow-item-value')).toHaveText(rest);
    }
  }
}

/**
 * The frame before the row has been measured shows every control, so the CSS
 * fallback has to CONTAIN that row rather than let it spill. Forces all controls
 * visible and reads the geometry in the same synchronous block (React resets it
 * on the next measure), then reports whether the row stacked or ran under the
 * mic/send cluster — the shape of the bug this whole change replaces.
 */
export async function forceAllVisibleGeometry(panel: Locator): Promise<{ lines: number; overhang: number }> {
  const mic = panel.locator('.chat-input-controls .mic-btn-wrapper').first();
  const actions = await mic.count() ? mic : panel.locator('.chat-input-controls .chat-send-group').first();
  const actionsBox = await actions.boundingBox();
  return barOf(panel).evaluate((bar, mic) => {
    const items = [...bar.querySelectorAll<HTMLElement>('[data-control-id]')];
    for (const el of items) el.dataset.hidden = 'false';
    const box = bar.getBoundingClientRect();
    const tops = new Set(items.map((el) => Math.round(el.getBoundingClientRect().top)));
    return { lines: tops.size, overhang: mic ? Math.round(box.right - mic.x) : -1 };
  }, actionsBox);
}

/** The names SessionPanel gives its five controls. */
export const CTRL_NAMES: Record<string, string> = {
  mode: 'Permission mode', model: 'Model', output: 'Reply style', btw: 'btw', note: 'Notes',
};

/** Crop the composer block. `lift` reaches further up the panel, for a shot that
 *  has to include the menu (it opens upward, over the transcript). */
export async function shootComposer(panel: Locator, name: string, lift = 90): Promise<void> {
  await fs.mkdir(SHOT_DIR, { recursive: true });
  const box = await panel.boundingBox();
  const bar = await barOf(panel).boundingBox();
  if (!box || !bar) return;
  const engine = panel.page().context().browser()?.browserType().name() ?? 'browser';
  const top = Math.max(box.y, bar.y - lift);
  await panel.page().screenshot({
    path: `${SHOT_DIR}/${engine}-${name}.png`,
    clip: { x: box.x, y: top, width: box.width, height: Math.min(box.y + box.height - top, lift + 130) },
  });
}
