/**
 * A session's Drawing tab at the user's window size (2560x1378): the drawings list folds from its
 * own header, the editor's style panel sits at the bottom left and folds under its Style key (the
 * choice kept), a text box continues lists on Enter (an item put in between counts the ones below
 * on), a text box's side edge wraps the text at the same size, a list item under its own words,
 * while its corner scales it. The real editor and the real Drawing plugin
 * (PW_PLUGIN_FIXTURE=drawing), real pointer and keyboard input.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { seedColumns } from './draft-helpers';
import { panelFor, openPlusMenu } from './engine-settings-popover-helpers';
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

/** The drawing as saved. Read again while it is renamed from its first text (the path moves). */
async function savedDoc(page: Page, pane: Locator): Promise<TextEl[]> {
  await expect(pane.locator('.drawing-workspace-status')).toHaveText('Saved', { timeout: 30_000 });
  let elements: TextEl[] | null = null;
  await expect.poll(async () => {
    const p = await ws(pane).getAttribute('data-drawing-path');
    const res = await page.request.get(`/api/drawings/file?path=${encodeURIComponent(p!)}`);
    if (!res.ok()) return false;
    elements = ((await res.json()) as { scene: { elements: TextEl[] } }).scene.elements.filter((e) => !e.isDeleted);
    return true;
  }, { timeout: 15_000 }).toBe(true);
  return elements!;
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
  const res = await page.request.post('/api/sessions/quick-start', {
    data: { cwd: path.join(fixture.home(), 'projects'), message: 'Design a cron scheduler', project: 'Drawing Panels', engine: 'claude' },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const { sessionId: sid } = await res.json() as { sessionId: string };
  await seedColumns(page, [sid]);
  await page.evaluate((url) => { location.href = url; }, `${fixture.base()}/`);
  const panel = panelFor(page, sid);
  await expect(panel.locator('.task-kebab-btn')).toBeVisible({ timeout: 60_000 });
  await panel.locator('.task-kebab-btn').click();
  const open = await openKebabGroup(page.locator('.task-kebab-menu:visible'), 'session-kebab-open');
  await open.getByTestId('session-menu-apps').click();
  const pane = page.getByTestId('session-app-pane');
  // Nothing drawn in this project yet: a new drawing opens.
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

  // The Style key never took the keyboard: the editor's tool keys still work.
  await page.keyboard.press('t');
  await page.mouse.click(box.x + 600, box.y + 420);
  const editor = pane.locator('textarea.excalidraw-wysiwyg');
  await expect(editor).toBeVisible();
  // An item put in between (ArrowUp, End: the end of "1. one") counts the ones below on.
  for (const step of ['1. one', 'Enter', 'two', 'ArrowUp', 'End', 'Enter', 'mid', 'ArrowDown', 'End', 'Enter', 'Enter', '- abc abc', 'Enter', 'Tab', 'abc abc', 'Enter', 'the next line is here automatically', 'Enter', 'Enter', 'after']) {
    if (['Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'End'].includes(step)) await page.keyboard.press(step);
    else await page.keyboard.type(step, { delay: 15 });
  }
  const listed = '1. one\n2. mid\n3. two\n- abc abc\n    - abc abc\n    - the next line is here automatically\nafter';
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
  // The long item wraps under its own words, past its marker (web/excalidraw-list-wrap.ts, applied by web/excalidraw-edits.ts).
  const lines = text.text!.split('\n');
  const item = lines.findIndex((l) => l.startsWith('    - the next'));
  expect(item).toBeGreaterThan(-1);
  expect(lines[item + 1]).toMatch(/^ {5,}\S/);
  expect(lines[item + 1].trim()).not.toMatch(/^-/);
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

// 2026-11-29, the user: "default go to last used page for this proejct, if not found, go to last
// created one for this page, if no, open new", then "alos I mean the same location of the drawing".
test('a session opens its project\'s last used drawing, else its newest, where it was left', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const start = async (message: string) => {
    const res = await page.request.post('/api/sessions/quick-start', {
      data: { cwd: path.join(fixture.home(), 'projects'), message, project: 'Drawing Open Rule', engine: 'claude' },
    });
    expect(res.ok(), await res.text()).toBe(true);
    return await res.json() as { sessionId: string; taskId: string };
  };
  const one = await start('Plan the order flow');
  const two = await start('Plan the payment flow');
  const make = async (title: string) => {
    const res = await page.request.post('/api/drawings', { data: { title, taskId: one.taskId, firstText: title } });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json() as { path: string }).path;
  };
  const older = await make('Older map');
  await page.waitForTimeout(1100);
  const newer = await make('Newer map');
  await seedColumns(page, [two.sessionId]);
  await page.evaluate((url) => { location.href = url; }, `${fixture.base()}/`);
  const panel = panelFor(page, two.sessionId);
  await expect(panel.locator('.task-kebab-btn')).toBeVisible({ timeout: 60_000 });

  // Another task's session in the same project, nothing used yet: the newest made opens.
  await panel.locator('.task-kebab-btn').click();
  const open = await openKebabGroup(page.locator('.task-kebab-menu:visible'), 'session-kebab-open');
  await open.getByTestId('session-menu-apps').click();
  const pane = page.getByTestId('session-app-pane');
  await expect(ws(pane)).toHaveAttribute('data-drawing-path', newer, { timeout: 60_000 });
  await expect(canvasOf(pane)).toBeVisible({ timeout: 60_000 });

  // The older one used, and moved to another spot.
  const toggle = pane.locator('.drawing-workspace-files-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await pane.locator('.drawing-workspace-file').filter({ hasText: 'Older map' }).first().click();
  await expect(ws(pane)).toHaveAttribute('data-drawing-path', older, { timeout: 30_000 });
  await expect(canvasOf(pane)).toBeVisible({ timeout: 60_000 });
  const host = pane.locator('.drawing-canvas-host');
  const before = await host.getAttribute('data-scroll-x');
  const box = (await canvasOf(pane).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(240, 160);
  await expect(host).not.toHaveAttribute('data-scroll-x', before ?? '');
  await page.waitForTimeout(800);
  const left = { x: await host.getAttribute('data-scroll-x'), y: await host.getAttribute('data-scroll-y'), zoom: await host.getAttribute('data-zoom') };
  await panel.getByTestId('session-app-chip').click();
  await expect(page.getByTestId('session-app-pane')).toHaveCount(0);

  // The composer's Draw: the project's last used, at the spot it was left.
  const menu = await openPlusMenu(panel);
  await menu.getByRole('menuitem', { name: 'Draw', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Drawing', exact: true });
  await expect(ws(dialog)).toHaveAttribute('data-drawing-path', older, { timeout: 60_000 });
  const again = dialog.locator('.drawing-canvas-host');
  await expect(again).toHaveAttribute('data-scroll-x', left.x!, { timeout: 30_000 });
  await expect(again).toHaveAttribute('data-scroll-y', left.y!);
  await expect(again).toHaveAttribute('data-zoom', left.zoom!);
  await shot(page, '06-draw-opens-last-used');

  // A text box opens where it is clicked in the dialog (the editor measured the dialog's box before
  // it finished sliding in, so a typed text sat out of sight above).
  const dbox = (await canvasOf(dialog).boundingBox())!;
  const at = { x: dbox.x + dbox.width * 0.5, y: dbox.y + dbox.height * 0.6 };
  await page.mouse.move(at.x - 40, at.y - 40, { steps: 6 });
  await page.keyboard.press('t');
  await page.mouse.click(at.x, at.y);
  const typing = dialog.locator('textarea.excalidraw-wysiwyg');
  await page.keyboard.type('Here');
  const tb = (await typing.boundingBox())!;
  expect(Math.abs(tb.y - at.y)).toBeLessThan(40);
  expect(Math.abs(tb.x - at.x)).toBeLessThan(40);
  expect(errors).toEqual([]);
});
