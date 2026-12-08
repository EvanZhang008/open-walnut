/**
 * A model pick shows in the composer pill at once, before the server answers
 * (2026-12-08, the user: "I set it to fable and it take like 30s to actually
 * switch ... make sure it is set immediately").
 *
 * The cause: the pill named the live usage stream's model ahead of the
 * session's own, so after a reply had reported "Opus" a pick of Fable stayed
 * hidden until the CLI next reported usage. Here a reply's usage frame names
 * Opus, the switch request is held until the test releases it, and the pill must
 * name Fable while it is held; a repeat of the old usage frame (a turn in flight) must
 * not undo the pick, and a failed switch goes back to Opus.
 *
 * History and the WS are mocked (mock-session-harness.ts).
 */
import { test, expect, type Page } from '@playwright/test';
import { MOCK_SESSION_ID as SID, mockSession, open, waitForWs, injectEvent } from './mock-session-harness';

const CATALOG = {
  source: 'cli', live: true, fetchedAt: new Date(0).toISOString(),
  models: [
    { value: 'default', resolvedModel: 'global.anthropic.claude-opus-5-5', displayName: 'Default' },
    { value: 'global.anthropic.claude-opus-5-5', resolvedModel: 'global.anthropic.claude-opus-5-5', displayName: 'Opus', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
    { value: 'global.anthropic.claude-fable-5-2', resolvedModel: 'global.anthropic.claude-fable-5-2', displayName: 'Fable', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
  ],
};

const HISTORY = [
  { role: 'user', text: 'MS_ASK how much does the standby cost?', timestamp: '2026-12-08T01:00:00.000Z' },
  { role: 'assistant', text: 'MS_DONE About a third of the bill.', msgId: 'ms-a1', timestamp: '2026-12-08T01:00:30.000Z', model: 'claude-opus-5-5' },
];

async function setup(page: Page, answer: 'ok' | 'fail' | 'kept') {
  await mockSession(page, HISTORY, 'idle', { blocks: [], isStreaming: false }, { model: 'claude-opus-5-5', engine: 'claude-code' });
  await page.route(`**/api/sessions/${SID}/models**`, (route) => route.fulfill({ json: CATALOG }));
  const posts: string[] = [];
  // The server's answer is held until the test releases it (a remote host's slow read-back):
  // whatever the pill shows before then, it showed without waiting for the answer.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route(`**/api/sessions/${SID}/model`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const model = (route.request().postDataJSON() as { model: string }).model;
    posts.push(model);
    await held;
    if (answer === 'fail') return route.fulfill({ status: 409, json: { error: 'model switch failed' } });
    // The CLI kept its model: the read-back names it (session-controls.ts rejectedByCli).
    if (answer === 'kept') return route.fulfill({ json: { model, cliModel: model, appliedLive: false, effectiveModel: 'global.anthropic.claude-opus-5-5' } });
    return route.fulfill({ json: { model, cliModel: model, appliedLive: true, effectiveModel: model } });
  });
  const history = await open(page);
  await expect(history.getByText('MS_DONE')).toBeVisible({ timeout: 15000 });
  await waitForWs(page);
  const pill = page.locator(`.session-panel[data-session-id="${SID}"] .composer-model-pill`).first();
  // A reply's usage frame, as the CLI sends after each API call.
  await injectEvent(page, 'session:usage-update', { sessionId: SID, model: 'claude-opus-5-5', contextPercent: 45, inputTokens: 450000, contextWindow: 1000000 });
  await expect(pill).toContainText('Opus');
  return { pill, posts, release };
}

async function pickFable(page: Page, pill: import('@playwright/test').Locator) {
  await pill.click();
  const picker = page.locator('body > .model-picker.model-picker-popout');
  await expect(picker).toBeVisible({ timeout: 5000 });
  // The catalog's row ("Fable 5.2"), not the fallback list's "Fable" the picker draws until the
  // catalog answers: a click on a row being replaced is lost.
  const fable = picker.locator('.model-picker-col-models .model-picker-row')
    .filter({ has: page.locator('.model-picker-row-name', { hasText: /^Fable 5\.2$/ }) });
  await expect(fable).toHaveCount(1, { timeout: 5000 });
  // The popout opens upward from the pill and grows as its live reads answer: wait until the row
  // stops moving, else the click lands where the row was.
  let last = '';
  await expect(async () => {
    const box = JSON.stringify(await fable.boundingBox());
    const same = box === last;
    last = box;
    expect(same).toBe(true);
  }).toPass({ timeout: 5000, intervals: [300] });
  await fable.click();
  await expect(picker).toBeHidden({ timeout: 3000 });
}

test('a pick shows in the pill at once, before the server answers', async ({ page }) => {
  const { pill, posts, release } = await setup(page, 'ok');
  const answered = page.waitForResponse((r) => r.url().endsWith(`/api/sessions/${SID}/model`) && r.request().method() === 'POST', { timeout: 15000 });
  await pickFable(page, pill);
  await expect(pill).toContainText('Fable');
  expect(posts).toEqual(['global.anthropic.claude-fable-5-2']);
  // The old model repeated by a turn already in flight does not undo the pick.
  await injectEvent(page, 'session:usage-update', { sessionId: SID, model: 'claude-opus-5-5', contextPercent: 46, inputTokens: 460000, contextWindow: 1000000 });
  await page.waitForTimeout(300);
  await expect(pill).toContainText('Fable');
  await expect(pill).not.toContainText('Opus');
  release();
  // The server's answer and the CLI's next usage frame agree: it stays.
  await answered;
  await expect(pill).toContainText('Fable');
  await injectEvent(page, 'session:usage-update', { sessionId: SID, model: 'claude-fable-5-2', contextPercent: 46, inputTokens: 460000, contextWindow: 1000000 });
  await expect(pill).toContainText('Fable');
});

test('a failed switch goes back to the old model and says so', async ({ page }) => {
  const { pill, release } = await setup(page, 'fail');
  await pickFable(page, pill);
  await expect(pill).toContainText('Fable');
  release();
  await expect(pill).toContainText('Opus', { timeout: 8000 });
  await expect(page.getByText('Model switch failed').first()).toBeVisible({ timeout: 5000 });
});

test('a pick Claude Code does not take goes back and says so', async ({ page }) => {
  const { pill, release } = await setup(page, 'kept');
  await pickFable(page, pill);
  await expect(pill).toContainText('Fable');
  release();
  await expect(pill).toContainText('Opus', { timeout: 8000 });
  await expect(page.getByText(/Claude Code kept Opus/).first()).toBeVisible({ timeout: 5000 });
});
