/**
 * A session's Drawing tab at the user's window size (2560x1378): the drawings list folds from its
 * own header, the editor's style panel sits at the bottom left and folds under its Style key (the
 * choice kept), a text box continues lists on Enter, and a text box's side edge wraps the text at
 * the same size while its corner scales it. The real editor and the real Drawing plugin
 * (PW_PLUGIN_FIXTURE=drawing), real pointer and keyboard input.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { seedColumns } from './draft-helpers';
import { startSessionAt, panelFor } from './engine-settings-popover-helpers';
import { useDrawingFixture } from './plugin-fixture';
import { openKebabGroup } from './kebab-group-helpers';

const SHOTS = '/tmp/drawing-canvas-panels';
const fixture = useDrawingFixture();
test.describe.configure({ mode: 'default', timeout: 240_000 });
test.use({ viewport: { width: 2560, height: 1378 } });

interface TextEl { id: string; type: string; x: number; y: number; width: number; height: number; text?: string; originalText?: string; fontSize?: number; autoResize?: boolean; isDeleted?: boolean }

const ws = (where: Locator) => where.locator('.drawing-workspace');
const canvasOf = (where: Locator) => where.locator('canvas.excalidraw__canvas.interactive');
const panelOf = (where: Locator) => where.locator('.App-menu__left');
const keyOf = (where: Locator) => where.locator('.drawing-style-toggle');

async function shot(page: Page, name: string) {
  await fs.mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, scale: 'css' });
}

async function savedDoc(page: Page, pane: Locator): Promise<TextEl[]> {
  await expect(pane.locator('.drawing-workspace-status')).toHaveText('Saved', { timeout: 30_000 });
  const p = await ws(pane).getAttribute('data-drawing-path');
  const res = await page.request.get(`/api/drawings/file?path=${encodeURIComponent(p!)}`);
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { scene: { elements: TextEl[] } }).scene.elements.filter((e) => !e.isDeleted);
}

/** An element's box on screen, from the view the editor's box reports (ExcalidrawCanvas.tsx). */
async function onScreen(pane: Locator, el: TextEl) {
  const host = pane.locator('.drawing-canvas-host');
  const zoom = Number(await host.getAttribute('data-zoom'));
  const sx = Number(await host.getAttribute('data-scroll-x'));
  const sy = Number(await host.getAttribute('data-scroll-y'));
  const box = (await canvasOf(pane).boundingBox())!;
  return { x1: box.x + (el.x + sx) * zoom, y1: box.y + (el.y + sy) * zoom, x2: box.x + (el.x + el.width + sx) * zoom, y2: box.y + (el.y + el.height + sy) * zoom };
}

async function press(page: Page, [x1, y1]: [number, number], [x2, y2]: [number, number]) {
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.move(x2, y2, { steps: 12 });
  await page.mouse.up();
}

test('the Drawing tab: lists and style fold away, the style sits bottom left, text lists and wrapping', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const sid = await startSessionAt(page.request, path.join(fixture.home(), 'projects'), 'claude');
  await seedColumns(page, [sid]);
  await page.evaluate((url) => { location.href = url; }, `${fixture.base()}/`);
  const panel = panelFor(page, sid);
  await expect(panel.locator('.task-kebab-btn')).toBeVisible({ timeout: 60_000 });
  await panel.locator('.task-kebab-btn').click();
  const open = await openKebabGroup(page.locator('.task-kebab-menu:visible'), 'session-kebab-open');
  await open.getByTestId('session-menu-apps').click();
  const pane = page.getByTestId('session-app-pane');
  await pane.getByRole('button', { name: 'New drawing' }).last().click({ timeout: 60_000 });
  const canvas = canvasOf(pane);
  await expect(canvas).toBeVisible({ timeout: 60_000 });

  // The list folds from its own header; the bar's list button brings it back.
  const toggle = pane.locator('.drawing-workspace-files-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(pane.locator('.drawing-workspace-files')).toBeVisible();
  await pane.locator('.drawing-workspace-files-hide').click();
  await expect(pane.locator('.drawing-workspace-files')).toHaveCount(0);
  await toggle.click();
  await expect(pane.locator('.drawing-workspace-files')).toBeVisible();

  // Nothing picked: no style panel, no key.
  await canvas.click({ position: { x: 600, y: 300 } });
  await expect(panelOf(pane)).toHaveCount(0);
  await expect(keyOf(pane)).toHaveCount(0);

  // A tool picked: the panel at the bottom left, above its key, above the zoom bar.
  await page.keyboard.press('r');
  await expect(panelOf(pane)).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const p = (await panelOf(pane).boundingBox())!;
  const k = (await keyOf(pane).boundingBox())!;
  const zoomBar = (await pane.locator('.layer-ui__wrapper__footer-left').boundingBox())!;
  expect(p.x - box.x).toBeLessThan(40);
  expect(p.y).toBeGreaterThan(box.y + 60);
  expect(p.y + p.height).toBeLessThanOrEqual(k.y);
  expect(k.y + k.height).toBeLessThanOrEqual(zoomBar.y);
  expect(box.y + box.height - (p.y + p.height)).toBeLessThan(140);
  await expect(keyOf(pane)).toHaveText('Hide style');
  await shot(page, '01-style-bottom-left');

  // Folded: gone while drawing, kept for the next tool, back on Style.
  await keyOf(pane).click();
  await expect(panelOf(pane)).toBeHidden();
  await expect(keyOf(pane)).toHaveText('Style');
  await press(page, [box.x + 600, box.y + 200], [box.x + 800, box.y + 300]);
  await page.keyboard.press('o');
  await expect(panelOf(pane)).toBeHidden();
  await shot(page, '02-style-folded');
  await keyOf(pane).click();
  await expect(panelOf(pane)).toBeVisible();

  // Lists in a text box: Enter continues the list, Tab indents, Enter on an empty item ends it.
  await page.keyboard.press('t');
  await page.mouse.click(box.x + 600, box.y + 420);
  const editor = pane.locator('textarea.excalidraw-wysiwyg');
  await expect(editor).toBeVisible();
  for (const step of ['1. one', 'Enter', 'two', 'Enter', 'Enter', '- abc abc', 'Enter', 'Tab', 'abc abc', 'Enter', 'the next line', 'Enter', 'Enter', 'after']) {
    if (step === 'Enter' || step === 'Tab') await page.keyboard.press(step);
    else await page.keyboard.type(step, { delay: 15 });
  }
  const listed = '1. one\n2. two\n- abc abc\n    - abc abc\n    - the next line\nafter';
  await expect(editor).toHaveValue(listed);
  await shot(page, '03-text-lists');
  await page.keyboard.press('Escape');
  let text = (await savedDoc(page, pane)).find((e) => e.type === 'text')!;
  expect(text.originalText ?? text.text).toBe(listed);
  const size = text.fontSize!;

  // The side edge: narrower box, same font size, the text wraps.
  let at = await onScreen(pane, text);
  const midY = (at.y1 + at.y2) / 2;
  await press(page, [at.x2 + 3, midY], [at.x2 - (at.x2 - at.x1) * 0.45, midY]);
  text = (await savedDoc(page, pane)).find((e) => e.type === 'text')!;
  expect(text.fontSize).toBe(size);
  expect(text.autoResize).toBe(false);
  expect(text.text!.split('\n').length).toBeGreaterThan(listed.split('\n').length);
  expect(text.originalText).toBe(listed);
  await shot(page, '04-text-wrapped');

  // The corner: the text itself grows.
  at = await onScreen(pane, text);
  await press(page, [at.x2 + 6, at.y2 + 6], [at.x2 + 120, at.y2 + 120]);
  text = (await savedDoc(page, pane)).find((e) => e.type === 'text')!;
  expect(text.fontSize!).toBeGreaterThan(size);
  await shot(page, '05-text-scaled');

  // Folded again with the text still selected.
  await keyOf(pane).click();
  await expect(panelOf(pane)).toBeHidden();
  await expect(keyOf(pane)).toHaveText('Style');
  expect(errors).toEqual([]);
});
