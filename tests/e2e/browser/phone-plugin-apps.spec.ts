/**
 * Plugin Apps on the phone: the page the iPhone app opens from Settings, Apps
 * (ios-native/Walnut/Views/Apps/PluginAppsView.swift), at an iPhone's size with touch, signed in
 * the way that page signs in (the phone's device token put in localStorage before any script,
 * marked as never renewed: PluginAppsPage.signInScript).
 *
 * Runs on its own server with the real Drawing plugin (plugin-mic-server.ts,
 * PW_PLUGIN_FIXTURE=drawing). Covers: the launcher lists the plugin's App and no core App, a tap
 * opens the App alone in the same page, one drawing on it saves a file in Notes on the server,
 * Back returns to the list and a second open works again, the page never trades the phone's
 * token for a browser sign-in, and no request leaves this Walnut.
 *
 * 2026-12-06, the user: "the plugin, it can be used on the phone too".
 */
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import { useDrawingFixture } from './plugin-fixture';

const SHOTS = process.env.PHONE_APPS_SHOTS ?? '/tmp/phone-plugin-apps';
const fixture = useDrawingFixture();
test.describe.configure({ mode: 'default', timeout: 240_000 });
test.use({
  viewport: { width: 390, height: 780 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
});

interface Doc { path: string; scene: { elements: Array<{ type: string; isDeleted?: boolean }> } }

async function shot(page: Page, name: string) {
  await fs.mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, scale: 'css' });
}

/** What the phone's web view does before the page's own script runs (PluginAppsPage.signInScript). */
function phoneSignIn(token: string, origin: string) {
  return `(function(){ if (window.location.origin !== ${JSON.stringify(origin)}) return; try { window.localStorage.setItem('walnut.deviceToken', ${JSON.stringify(token)}); window.localStorage.setItem('walnut.deviceTokenUntil', 'never'); } catch (e) {} })();`;
}

test('a plugin App opens and works from the phone launcher', async ({ browser, request }) => {
  const made = await request.post('/api/devices', { data: { name: 'test-iphone' } });
  expect(made.status(), await made.text()).toBe(201);
  const { token } = await made.json() as { token: string };

  const context = await browser.newContext({
    viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
    baseURL: fixture.base(),
  });
  await context.addInitScript({ content: phoneSignIn(token, fixture.base()) });
  const page = await context.newPage();
  const errors: string[] = [];
  const outside: string[] = [];
  const refreshes: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http') && !['localhost', '127.0.0.1'].includes(u.hostname)) outside.push(r.url());
    if (u.pathname === '/api/auth/browser/refresh') refreshes.push(r.url());
  });
  await page.route(/esm\.sh|unpkg\.com|jsdelivr\.net/, (route) => route.abort());

  // The phone loads the launcher's address, as the web view does: there is no page before it, so
  // no click can lead here. (These requests come from loopback, which the server trusts without a
  // token; the real-server iOS UI test proves the phone's token on a network address.)
  await page.evaluate((url) => { location.href = url; }, `${fixture.base()}/popout?view=phone-apps`);
  const row = page.getByTestId('phone-apps-row-walnut-drawing:main');
  await expect(row).toBeVisible({ timeout: 90_000 });
  await expect(row).toContainText('Drawing');
  // Plugin Apps only: the phone draws its own Notes, Tasks and Settings.
  await expect(page.locator('[data-testid^="phone-apps-row-core"]')).toHaveCount(0);
  await expect(page).toHaveTitle('Apps · Walnut');
  await shot(page, '1-launcher');

  // A tap opens the App alone in the same page.
  await row.tap();
  const appBox = page.getByTestId('popout-app');
  await expect(appBox).toHaveAttribute('data-app-key', 'walnut-drawing:main', { timeout: 60_000 });
  await shot(page, '2a-drawing-first-open');
  // No drawing yet: start one, as a person does on the phone.
  await page.getByRole('region', { name: 'Drawing' }).getByRole('button', { name: 'New drawing' }).tap();
  const canvas = page.locator('canvas.excalidraw__canvas.interactive');
  await expect(canvas).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveTitle('Drawing · Walnut');
  // The App starts at the top of the page: no room is kept for the console's phone menu button.
  expect(await page.locator('.plugin-native-app').evaluate((el) => getComputedStyle(el).paddingTop)).toBe('0px');
  // The drawings list is shut on a phone: the canvas has the whole width.
  await expect(page.locator('.drawing-workspace-files')).toHaveCount(0);
  const workspace = page.locator('.drawing-workspace');
  await expect(workspace).toBeVisible();
  // It fits the phone: nothing scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, '2-drawing-open');

  // One rectangle, from the toolbar (a phone has no keyboard), saves a file in Notes.
  await page.locator('label:has([data-testid="toolbar-rectangle"])').first().tap();
  const box = (await canvas.boundingBox())!;
  const x0 = box.x + box.width * 0.3;
  const y0 = box.y + box.height * 0.45;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.move(x0 + 120, y0 + 90, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator('.drawing-workspace-status')).toHaveText('Saved', { timeout: 30_000 });
  const filePath = await workspace.getAttribute('data-drawing-path');
  expect(filePath).toMatch(/\.excalidraw$/);
  const read = await request.get(`/api/drawings/file?path=${encodeURIComponent(filePath!)}`);
  expect(read.ok(), await read.text()).toBe(true);
  const doc = await read.json() as Doc;
  expect(doc.scene.elements.filter((e) => !e.isDeleted).map((e) => e.type)).toEqual(['rectangle']);
  await shot(page, '3-drawing-saved');

  // The drawings list opens as a drawer over the canvas, and picking a drawing shuts it.
  await page.getByRole('button', { name: 'Show drawings list' }).tap();
  const drawer = page.locator('.drawing-workspace-files');
  await expect(drawer.locator('.drawing-workspace-file')).toHaveCount(1, { timeout: 30_000 });
  expect((await drawer.boundingBox())!.width).toBeLessThan(390 * 0.9);
  expect((await canvas.boundingBox())!.width).toBeGreaterThan(380);
  await shot(page, '3b-drawer');
  await drawer.locator('.drawing-workspace-file').first().tap();
  await expect(drawer).toHaveCount(0);
  // A tap beside the open drawer shuts it too.
  await page.getByRole('button', { name: 'Show drawings list' }).tap();
  await expect(drawer).toBeVisible();
  await page.mouse.click(370, 400);
  await expect(drawer).toHaveCount(0);

  // Back (the phone's Back is the page's own history) returns to the list; the App opens again.
  await page.goBack();
  await expect(page.getByTestId('phone-apps-row-walnut-drawing:main')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('phone-apps-row-walnut-drawing:main').tap();
  await expect(page.locator('canvas.excalidraw__canvas.interactive')).toBeVisible({ timeout: 60_000 });

  // The phone's pairing stays the phone's: the page never asked to renew it as a browser's.
  expect(refreshes).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('walnut.deviceToken'))).toBe(token);
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
  await context.close();
});

test('the launcher says so when no plugin added an App', async ({ browser, request }) => {
  const made = await request.post('/api/devices', { data: { name: 'test-iphone-2' } });
  const { token } = await made.json() as { token: string };
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, baseURL: fixture.base() });
  await context.addInitScript({ content: phoneSignIn(token, fixture.base()) });
  const page = await context.newPage();
  // The Drawing plugin's web module, refused: the registry then has no plugin App to list.
  await page.route((url) => url.pathname.startsWith('/api/plugin-runtime') && url.pathname.endsWith('/web-module'), (route) => route.abort());
  await page.route((url) => url.pathname === '/api/plugin-runtime', async (route) => {
    const res = await route.fetch();
    const body = await res.json() as { modules?: unknown[] };
    await route.fulfill({ response: res, json: { ...body, modules: [] } });
  });
  await page.evaluate((url) => { location.href = url; }, `${fixture.base()}/popout?view=phone-apps`);
  await expect(page.getByTestId('phone-apps-empty')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('phone-apps-empty')).toContainText('No plugin apps yet');
  await shot(page, '4-empty');
  await context.close();
});
