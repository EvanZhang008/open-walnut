import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 1200, height: 820 }, deviceScaleFactor: 1 });
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);
const SHOTS = process.env.WALNUT_TASK_DIR ? `${process.env.WALNUT_TASK_DIR}/evidence` : '/tmp/experimental-settings';
const switchId = '#experimental-leader_status_follows_workers';
/** After a reload the fixture's dev server serves every module again: on a busy host that took over 15 s (2026-11-22). */
const AFTER_RELOAD = { timeout: 45_000 };
const patch = (enabled: boolean) => ({ experimental: { leader_status_follows_workers: enabled } });

test('an explicit experimental choice survives navigation and reload, then turns off again', async ({ page, request }) => {
  await request.put('/api/config', { data: patch(false) });
  try {
    await page.goto('/settings');
    await page.getByTestId('settings-nav-experimental').click();
    const toggle = page.locator(switchId);
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await (await request.get('/api/config')).json()).config.experimental.leader_status_follows_workers).toBe(true);
    await page.waitForTimeout(250);
    await page.screenshot({ scale: 'css', path: `${SHOTS}/experimental-on.png` });
    await page.getByTestId('settings-nav-general').click();
    await page.getByTestId('settings-nav-experimental').click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-checked', 'true', AFTER_RELOAD);
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect.poll(async () => (await (await request.get('/api/config')).json()).config.experimental.leader_status_follows_workers).toBe(false);
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(toggle).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({ scale: 'css', path: `${SHOTS}/experimental-phone.png` });
  } finally { await request.put('/api/config', { data: patch(false) }); }
});

test('a failed save restores the switch and a real retry succeeds', async ({ page, request }) => {
  await request.put('/api/config', { data: patch(false) });
  let reject = true;
  await page.route('**/api/config', async (route) => {
    if (reject && route.request().method() === 'PUT') return route.fulfill({ status: 500, json: { error: 'Could not save the configuration' } });
    return route.continue();
  });
  try {
    await page.goto('/settings');
    await page.getByTestId('settings-nav-experimental').click();
    const toggle = page.locator(switchId);
    await toggle.click();
    await expect(page.locator('#experimental')).toContainText("Couldn't save");
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    reject = false;
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await (await request.get('/api/config')).json()).config.experimental.leader_status_follows_workers).toBe(true);
  } finally { await page.unroute('**/api/config'); await request.put('/api/config', { data: patch(false) }); }
});

test('"Every experiment on" turns on every switch never set alone, keeps one turned off, and turns back off', async ({ page, request }) => {
  const everyId = '#experimental-every_experiment';
  const voiceId = '#experimental-voice_conversation';
  const flags = async () => (await (await request.get('/api/config')).json()).config.experimental ?? {};
  const reset = { experimental: { every_experiment: false, voice_conversation: null, leader_status_follows_workers: false, restore_drill: null, switchable_leader: null } };
  await request.put('/api/config', { data: reset });
  try {
    await page.goto('/settings');
    await page.getByTestId('settings-nav-experimental').click();
    const every = page.locator(everyId);
    const voice = page.locator(voiceId);
    const leader = page.locator(switchId);
    await expect(every).toHaveAttribute('aria-checked', 'false', AFTER_RELOAD);
    await expect(voice).toHaveAttribute('aria-checked', 'false');
    await every.click();
    await expect(every).toHaveAttribute('aria-checked', 'true');
    await expect(voice).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await flags()).every_experiment).toBe(true);
    // The experiment the user turned off stays off; the rest follow.
    await expect(leader).toHaveAttribute('aria-checked', 'false');
    // The two that copy or download all of the data keep their own switch, and say so.
    for (const id of ['restore_drill', 'switchable_leader']) {
      await expect(page.locator(`#experimental-${id}`)).toHaveAttribute('aria-checked', 'false');
      expect((await flags())[id]).toBeUndefined();
    }
    // The help names what it leaves out since 8da4150cbe ("ones that copy your data or move sessions").
    await expect(page.getByText('ones that copy your data or move sessions')).toBeVisible();
    await page.reload();
    await expect(every).toHaveAttribute('aria-checked', 'true', AFTER_RELOAD);
    await expect(voice).toHaveAttribute('aria-checked', 'true');
    // Voice was only implied: it is not frozen on disk.
    expect((await flags()).voice_conversation).toBeUndefined();
    await page.waitForTimeout(250);
    await page.screenshot({ scale: 'css', path: `${SHOTS}/experimental-every-on.png` });
    await every.click();
    await expect(every).toHaveAttribute('aria-checked', 'false');
    await expect(voice).toHaveAttribute('aria-checked', 'false');
    await expect.poll(async () => (await flags()).every_experiment).toBe(false);
  } finally { await request.put('/api/config', { data: reset }); }
});

test('"Each computer runs its own sessions" is on with nothing stored; a stored off stays off, "Every experiment on" included', async ({ page, request }) => {
  const hostId = '#experimental-host_runs_sessions';
  const everyId = '#experimental-every_experiment';
  const flags = async () => (await (await request.get('/api/config')).json()).config.experimental ?? {};
  const reset = { experimental: { every_experiment: false, host_runs_sessions: null } };
  await request.put('/api/config', { data: reset });
  try {
    await page.goto('/settings');
    await page.getByTestId('settings-nav-experimental').click();
    const host = page.locator(hostId);
    // On by its registry default, and nothing is written for it.
    await expect(host).toHaveAttribute('aria-checked', 'true', AFTER_RELOAD);
    expect((await flags()).host_runs_sessions).toBeUndefined();
    await host.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({ scale: 'css', path: `${SHOTS}/experimental-host-runs-sessions-default.png` });
    await host.click();
    await expect(host).toHaveAttribute('aria-checked', 'false');
    await expect.poll(async () => (await flags()).host_runs_sessions).toBe(false);
    await page.reload();
    await expect(host).toHaveAttribute('aria-checked', 'false', AFTER_RELOAD);
    // "Every experiment on" never turns it back on: it keeps its own switch.
    const every = page.locator(everyId);
    await every.click();
    await expect(every).toHaveAttribute('aria-checked', 'true');
    await expect(host).toHaveAttribute('aria-checked', 'false');
    await every.click();
    await expect(every).toHaveAttribute('aria-checked', 'false');
    await host.click();
    await expect(host).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await flags()).host_runs_sessions).toBe(true);
  } finally { await request.put('/api/config', { data: reset }); }
});

test('"Hidden parts shown in session chats" follows "Every experiment on", and its row picks everything or only Walnut\'s', async ({ page, request }) => {
  // 2026-12-05, the user, translated: a setting that picks everything or only Walnut's, everything
  // by default; on for him with every experiment on, off for everyone else.
  const partsId = '#experimental-chat_hidden_parts';
  const everyId = '#experimental-every_experiment';
  const engineRow = page.getByTestId('experimental-hidden-parts-engine');
  const engine = page.locator('#hidden-parts-engine');
  const unseenRow = page.getByTestId('experimental-hidden-parts-unseen');
  const unseen = page.locator('#hidden-parts-unseen');
  const config = async () => (await (await request.get('/api/config')).json()).config;
  // The row's own key goes too (a merge write: a key sent as null is removed), so a run that
  // failed halfway leaves the shared fixture as shipped.
  const reset = { experimental: { every_experiment: false, chat_hidden_parts: null } };
  const restore = async () => {
    await request.put('/api/config', { data: reset });
    await request.put('/api/config', { data: { ui: { hidden_parts_engine: null, hidden_parts_unseen: null } }, headers: { 'x-walnut-config-write': 'merge' } });
  };
  await restore();
  try {
    await page.goto('/settings');
    await page.getByTestId('settings-nav-experimental').click();
    const parts = page.locator(partsId);
    // Off as shipped: no row under it.
    await expect(parts).toHaveAttribute('aria-checked', 'false', AFTER_RELOAD);
    await expect(engineRow).toHaveCount(0);
    // "Every experiment on" brings it on, with nothing stored for it.
    await page.locator(everyId).click();
    await expect(parts).toHaveAttribute('aria-checked', 'true');
    expect((await config()).experimental.chat_hidden_parts).toBeUndefined();
    // Its row stands right under it, on: everything shows.
    await expect(engineRow).toBeVisible();
    await expect(engineRow).toHaveAttribute('data-indent', 'true');
    await expect(engineRow).toContainText("The engine's own lines too");
    await expect(engine).toHaveAttribute('aria-checked', 'true');
    const [partsBox, rowBox] = await Promise.all([parts.boundingBox(), engineRow.boundingBox()]);
    expect(rowBox!.y).toBeGreaterThan(partsBox!.y);
    expect(rowBox!.y - partsBox!.y).toBeLessThan(140);
    await engineRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({ scale: 'css', path: `${SHOTS}/experimental-hidden-parts-engine.png` });
    // Off: only what Walnut hides; the one key is written, and a reload keeps it.
    await engine.click();
    await expect(engine).toHaveAttribute('aria-checked', 'false');
    await expect.poll(async () => (await config()).ui?.hidden_parts_engine).toBe(false);
    // The switch under it (the lines the model does not see) is about the engine's lines: it leaves with them.
    await expect(unseenRow).toHaveCount(0);
    await page.reload();
    await expect(engine).toHaveAttribute('aria-checked', 'false', AFTER_RELOAD);
    await expect(unseenRow).toHaveCount(0);
    // Back on, by the keyboard.
    await engine.focus();
    await page.keyboard.press('Space');
    await expect(engine).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await config()).ui?.hidden_parts_engine).toBe(true);
    // 2026-12-21, the user: "a sub option to turn the modelnot see one hideen". On as shipped, right under the engine's
    // row, one key written when it is switched, kept by a reload.
    await expect(unseenRow).toBeVisible();
    await expect(unseenRow).toContainText('Lines the model does not see too');
    await expect(unseen).toHaveAttribute('aria-checked', 'true');
    expect((await config()).ui?.hidden_parts_unseen).toBeUndefined();
    const [engineBox, unseenBox] = [await engineRow.boundingBox(), await unseenRow.boundingBox()];
    expect(unseenBox!.y).toBeGreaterThan(engineBox!.y);
    expect(unseenBox!.y - engineBox!.y).toBeLessThan(140);
    // It depends on the engine's row, so it stands one more step in than that row does.
    await expect(unseenRow).toHaveAttribute('data-indent', '2');
    const labelX = async (id: string) => (await page.locator(`label[for="${id}"]`).first().boundingBox())!.x;
    expect(await labelX('hidden-parts-unseen') - await labelX('hidden-parts-engine')).toBe(22);
    // What leaves with it is one click away on the row itself, for a keyboard and a phone too.
    await unseenRow.getByTestId('settings-row-more').click();
    await expect(unseenRow.getByTestId('settings-row-more-body')).toContainText('a branch you rewound');
    await unseenRow.getByTestId('settings-row-more').click();
    await expect(unseenRow.getByTestId('settings-row-more-body')).toHaveCount(0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(0, 0);
    await page.screenshot({ scale: 'css', path: `${SHOTS}/experimental-hidden-parts-unseen.png` });
    await unseen.click();
    await expect(unseen).toHaveAttribute('aria-checked', 'false');
    await expect.poll(async () => (await config()).ui?.hidden_parts_unseen).toBe(false);
    await page.reload();
    await expect(unseen).toHaveAttribute('aria-checked', 'false', AFTER_RELOAD);
    await unseen.focus();
    await page.keyboard.press('Space');
    await expect(unseen).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await config()).ui?.hidden_parts_unseen).toBe(true);
    // The experiment off again: the row leaves with it.
    await parts.click();
    await expect(parts).toHaveAttribute('aria-checked', 'false');
    await expect(engineRow).toHaveCount(0);
    await expect(unseenRow).toHaveCount(0);
  } finally {
    await restore();
    expect((await config()).ui?.hidden_parts_engine).toBeUndefined();
    expect((await config()).ui?.hidden_parts_unseen).toBeUndefined();
  }
});
