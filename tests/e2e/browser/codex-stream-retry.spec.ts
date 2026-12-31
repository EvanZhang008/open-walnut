import fs from 'node:fs/promises';
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { seedColumns } from './draft-helpers';
import { isolateUiPrefs } from './todo-panel-helpers';

const SID = 'pw-codex-stream-retry';
const TITLE = 'Neutral retry conversation';
const OLD_ID = 'codex-interrupted-reply';
const NOTICE_ID = 'codex-retry-notice';
const FINAL_ID = 'codex-recovered-reply';
const NOTICE = 'Response interrupted. Codex is retrying.';
const LONG = 'The interrupted draft answer began checking the neutral workspace, listed the first two findings, and stopped before its final recommendation.';
// Short enough to read as a step's words: a half answer never folds into the steps either.
const SHORT = 'Checking the neutral workspace first.';
const FINAL = 'The recovered answer is complete and includes all three verified findings.';
const SHOTS = 'test-results/codex-stream-retry-shots';
const BASE = [{ role: 'user', text: 'Check the neutral workspace', msgId: 'neutral-prompt', timestamp: '2026-01-01T00:00:00.000Z' }];
const partialRow = (text: string, unsettled = false) => ({ role: 'assistant', text, msgId: OLD_ID, ...(unsettled ? { unsettled: true } : {}), timestamp: '2026-01-01T00:00:01.000Z' });
const NOTICE_ROW = { role: 'system', text: NOTICE, msgId: NOTICE_ID, systemVariant: 'error', timestamp: '2026-01-01T00:00:02.000Z' };
const FINAL_ROW = { role: 'assistant', text: FINAL, msgId: FINAL_ID, afterStop: true, wholeAgain: true, timestamp: '2026-01-01T00:00:03.000Z' };
const partialBlock = (text: string) => ({ type: 'text', content: text, msgId: OLD_ID, stays: true });
const NOTICE_BLOCK = { type: 'system', variant: 'error', message: NOTICE, uuid: NOTICE_ID };

const panel = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${SID}"]`);
const history = (page: Page) => panel(page).locator('.session-history');
const failedAnswer = (page: Page) => history(page).locator(`[data-message-id="${OLD_ID}"][data-msg-role="assistant"]`);
const finalAnswer = (page: Page) => history(page).locator(`[data-message-id="${FINAL_ID}"][data-msg-role="assistant"]`);
async function inject(page: Page, name: string, data: unknown) {
  await page.evaluate(({ name, data }) => {
    const ws = (window as any).__codexRetryWs as WebSocket | undefined;
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('The fixture WebSocket is not open');
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name, data, seq: ++(window as any).__codexRetrySeq }) }));
  }, { name, data });
}

async function captureWs(page: Page) {
  // Same transport as single-timeline-fault-injection.spec.ts. Only the app's /ws
  // socket is captured; Vite's HMR socket and unrelated real fixture RPCs remain real.
  await page.addInitScript(() => {
    (window as any).__codexRetrySeq = Date.now();
    (window as any).__codexRetrySubscriptions = 0;
    (window as any).__codexRetrySnapshotReplies = 0;
    (window as any).__codexRetrySnapshot = { blocks: [], isStreaming: false, completedLen: 0 };
    const Original = window.WebSocket;
    window.WebSocket = class extends Original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(String(url), location.href).pathname !== '/ws') return;
        (window as any).__codexRetryWs = this;
        const realSend = this.send.bind(this);
        this.send = (raw: string | ArrayBufferLike | Blob | ArrayBufferView) => {
          let frame: { type?: string; id?: string; method?: string; payload?: { sessionId?: string } };
          try { frame = JSON.parse(String(raw)); } catch { realSend(raw); return; }
          if (frame.type !== 'req' || frame.payload?.sessionId !== 'pw-codex-stream-retry') { realSend(raw); return; }
          let payload: unknown;
          if (frame.method === 'session:stream-subscribe') {
            (window as any).__codexRetrySubscriptions++;
            payload = (window as any).__codexRetrySnapshot;
          } else if (frame.method === 'session:get-queue') payload = { messages: [] };
          else { realSend(raw); return; }
          setTimeout(() => {
            this.dispatchEvent(new MessageEvent('message', {
              data: JSON.stringify({ type: 'res', id: frame.id, ok: true, payload }),
            }));
            if (frame.method === 'session:stream-subscribe') (window as any).__codexRetrySnapshotReplies++;
          }, 0);
        };
      }
    } as typeof WebSocket;
    for (const key of Object.getOwnPropertyNames(Original)) {
      if (!['prototype', 'length', 'name'].includes(key)) {
        try { (window.WebSocket as any)[key] = (Original as any)[key]; } catch { /* Read-only static property. */ }
      }
    }
  });
}

async function waitForSubscription(page: Page, after = 0) {
  await page.waitForFunction((count) => {
    const ws = (window as any).__codexRetryWs as WebSocket | undefined;
    return ws?.readyState === WebSocket.OPEN && (window as any).__codexRetrySnapshotReplies > count;
  }, after, { timeout: 30_000 });
}

async function reopenViaFinder(page: Page): Promise<Locator> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('ControlOrMeta+Shift+O');
  const finder = page.locator('.session-search-panel');
  await expect(finder).toBeVisible();
  const input = finder.locator('.session-search-input');
  await expect(input).toBeFocused();
  const answered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/sessions/recent' && url.searchParams.get('q') === TITLE;
  });
  await input.fill(TITLE);
  await answered;
  await finder.locator('.session-search-result').filter({ hasText: TITLE }).click();
  await expect(panel(page)).toBeVisible();
  return panel(page);
}

/** The half answer is where he read it, in the chat itself and no fold's body, with one notice. */
async function expectHalfStays(page: Page, partial: string) {
  await expect(failedAnswer(page)).toHaveCount(1);
  await expect(failedAnswer(page)).toContainText(partial);
  await expect(failedAnswer(page)).toBeVisible();
  expect(await failedAnswer(page).evaluate((n) => !!n.closest('.process-fold-body, .tool-run-body'))).toBe(false);
  await expect.poll(async () => ((await history(page).textContent()) ?? '').split(partial).length - 1).toBe(1);
}

/** The notice says why in its own words from the start, as it will once saved: never inside a fold that opens later. */
async function expectNoticeInTheOpen(page: Page) {
  const line = history(page).getByText(NOTICE, { exact: false });
  await expect(line).toHaveCount(1);
  await expect(line).toBeVisible();
  expect(await line.evaluate((n) => !!n.closest('.process-fold-body, .tool-run-body'))).toBe(false);
}

/** The retry's answer, once, below the half. */
async function expectFinalBelow(page: Page, partial: string) {
  await expect(finalAnswer(page)).toHaveCount(1);
  await expect(finalAnswer(page)).toContainText(FINAL);
  await expect.poll(async () => ((await history(page).textContent()) ?? '').split(FINAL).length - 1).toBe(1);
  await expect(finalAnswer(page)).not.toContainText(partial);
  const [half, final] = [await failedAnswer(page).boundingBox(), await finalAnswer(page).boundingBox()];
  expect(final!.y).toBeGreaterThanOrEqual(half!.y + half!.height - 1);
}

/** Every frame from the first that draws the half answer: how many drew it, and how many did not. */
async function watchHalf(page: Page, partial: string) {
  await page.evaluate(({ sid, text }) => {
    const seen = { shown: 0, missing: 0 };
    (window as any).__half = seen;
    const look = () => {
      const h = document.querySelector(`.main-page-session-column .session-panel[data-session-id="${sid}"] .session-history`);
      const drawn = [...(h?.querySelectorAll('.markdown-body') ?? [])].some((n) => (n.textContent ?? '').includes(text) && n.getClientRects().length > 0);
      if (drawn) seen.shown++; else if (seen.shown && h) seen.missing++;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, { sid: SID, text: partial });
}

/** The session's record and the routes beside its history, for a session idle once `finished()`. */
async function routeSession(page: Page, finished: () => boolean) {
  const record = () => ({
    claudeSessionId: SID, taskId: '', project: 'Demo', title: TITLE,
    engine: 'codex', provider: 'acp', acpModel: 'neutral-balanced', acpModelName: 'Neutral Balanced',
    process_status: finished() ? 'idle' : 'running', mode: 'bypass', output_mode: 'markdown',
    startedAt: BASE[0].timestamp, lastActiveAt: new Date().toISOString(), messageCount: finished() ? 3 : 1,
  });
  await page.route('**/api/sessions', (route) => route.fulfill({ json: { sessions: [record()] } }));
  await page.route('**/api/sessions/recent**', (route) => route.fulfill({ json: { sessions: [record()] } }));
  await page.route(`**/api/sessions/${SID}`, (route) => route.fulfill({ json: { session: record(), pendingPermissions: [], cron: null } }));
  await page.route(`**/api/sessions/${SID}/controls`, (route) => route.fulfill({ json: { controls: [], source: 'acp' } }));
  await page.route(`**/api/sessions/${SID}/model-catalog`, (route) => route.fulfill({ json: {
    models: [{ modelId: 'neutral-balanced', name: 'Neutral Balanced' }], currentModelId: 'neutral-balanced', source: 'acp',
  } }));
  await page.route(`**/api/sessions/${SID}/plan`, (route) => route.fulfill({ json: { content: null } }));
  await page.route(`**/api/sessions/${SID}/workflow`, (route) => route.fulfill({ json: null }));
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  await fs.mkdir(SHOTS, { recursive: true });
  await panel(page).screenshot({ path: `${SHOTS}/${info.project.name}-${name}.png` });
}

// A response cut off in the middle: the text already shown stays, the notice says why, the retry's answer goes
// below, because text that vanishes and returns nearly the same is confusing to read. Live only, already in
// the saved history, a half too short to read as an answer, and a retry that comes while its column is closed.
// Each also settles through history, a fresh page load, and a finder-driven stream resubscription.
test.use({ viewport: { width: 1280, height: 900 } });
for (const scenario of ['live', 'persisted-prefix', 'short', 'offscreen'] as const) {
  test(`a Codex answer cut off and retried stays, with the retry's answer below it (${scenario})`, async ({ page, baseURL }, info) => {
    test.setTimeout(60_000);
    const partial = scenario === 'short' ? SHORT : LONG;
    await isolateUiPrefs(page);
    await seedColumns(page, [SID]);
    await page.addInitScript(() => localStorage.setItem('open-walnut-home-chat-visible', 'false'));
    await captureWs(page);
    let phase: 'base' | 'partial' | 'retry' | 'finished' = 'base';
    let finishedReads = 0;
    await routeSession(page, () => phase === 'finished');
    await page.route(`**/api/sessions/${SID}/history**`, async (route) => {
      const url = new URL(route.request().url());
      const rows: Array<Record<string, unknown>> = phase === 'finished' ? [...BASE, partialRow(partial), NOTICE_ROW, FINAL_ROW]
        : phase === 'retry' ? [...BASE, partialRow(partial), NOTICE_ROW]
          : phase === 'partial' ? [...BASE, partialRow(partial, true)] : BASE;
      if (phase === 'finished') finishedReads++;
      const since = url.searchParams.get('since');
      if (since === null) return route.fulfill({ json: { messages: rows, cursor: rows.length, total: rows.length, delta: false } });
      const revised = (url.searchParams.get('revise') ?? '').split(',').includes(OLD_ID) && phase !== 'base' ? rows.filter((r) => r.msgId === OLD_ID) : [];
      const anchor = url.searchParams.get('anchorMsgId');
      const at = anchor ? rows.findIndex((row) => row.msgId === anchor) : -1;
      const offset = at >= 0 ? at + 1 + Number(url.searchParams.get('anchorTail') ?? 0) : Number(since);
      return route.fulfill({ json: { messages: rows.slice(offset), cursor: rows.length, delta: true, ...(revised.length ? { revisedMessages: revised } : {}) } });
    });

    if (!baseURL) throw new Error('The isolated Playwright fixture must provide baseURL');
    await page.evaluate((url) => { location.href = url; }, `${baseURL}/`);
    await expect(panel(page)).toBeVisible({ timeout: 30_000 });
    await waitForSubscription(page);
    await expect(history(page)).toContainText(BASE[0].text);

    await watchHalf(page, partial);
    await inject(page, 'session:text-delta', { sessionId: SID, delta: partial, msgId: OLD_ID });
    await expect(failedAnswer(page)).toContainText(partial);
    if (scenario === 'persisted-prefix') {
      phase = 'partial';
      await inject(page, 'session:batch-completed', { sessionId: SID, count: 1 });
      await expect(history(page).locator(`[data-message-id="${OLD_ID}"][data-msg-ts]:not([data-stream-reply])`)).toHaveCount(1);
    }
    const subscriptions = await page.evaluate(() => (window as any).__codexRetrySubscriptions as number);
    if (scenario === 'offscreen') {
      await panel(page).getByRole('button', { name: 'Close session panel', exact: true }).click();
      await expect(panel(page)).toHaveCount(0);
    }

    phase = 'retry';
    await inject(page, 'session:reply-held', { sessionId: SID, msgId: OLD_ID, wholeAgain: true });
    await inject(page, 'session:system-event', { sessionId: SID, variant: 'error', message: NOTICE, uuid: NOTICE_ID });
    if (scenario === 'offscreen') {
      // Resubscribe BEFORE the retry writes: the half must not seed the new answer's text.
      await page.evaluate((snapshot) => { (window as any).__codexRetrySnapshot = snapshot; }, { blocks: [partialBlock(partial), NOTICE_BLOCK], completedLen: 0, isStreaming: true });
      await reopenViaFinder(page);
      await waitForSubscription(page, subscriptions);
    }
    await expectHalfStays(page, partial);
    await expect(finalAnswer(page)).toHaveCount(0);
    await screenshot(page, info, `stream-${scenario}-interrupted`);
    await expectNoticeInTheOpen(page);

    for (const delta of FINAL.match(/.{1,16}/g)!) await inject(page, 'session:text-delta', { sessionId: SID, delta, msgId: FINAL_ID });
    await expectFinalBelow(page, partial);
    await expectHalfStays(page, partial);
    await inject(page, 'session:result', { sessionId: SID, result: FINAL, isError: false });
    phase = 'finished';
    await inject(page, 'session:batch-completed', { sessionId: SID, count: 1 });
    await expect.poll(() => finishedReads).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    await expectFinalBelow(page, partial);
    await expectHalfStays(page, partial);
    await expectNoticeInTheOpen(page);
    const seen = await page.evaluate(() => (window as any).__half as { shown: number; missing: number });
    expect(seen.shown).toBeGreaterThan(20);
    // A column just opened again draws its first frames empty.
    if (scenario !== 'offscreen') expect(seen.missing, 'frames without the half answer after it was drawn').toBe(0);
    await screenshot(page, info, `stream-${scenario}-history`);

    // A fresh page has the history alone.
    await page.reload();
    await expect(panel(page)).toBeVisible({ timeout: 30_000 });
    await waitForSubscription(page);
    await expectFinalBelow(page, partial);
    await expectHalfStays(page, partial);
    await screenshot(page, info, `stream-${scenario}-reload`);

    const afterReload = await page.evaluate(() => (window as any).__codexRetrySubscriptions as number);
    await panel(page).getByRole('button', { name: 'Close session panel', exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    await page.evaluate((snapshot) => { (window as any).__codexRetrySnapshot = snapshot; }, {
      blocks: [partialBlock(partial), NOTICE_BLOCK, { type: 'text', content: FINAL, msgId: FINAL_ID }], completedLen: 3, isStreaming: false,
    });
    await reopenViaFinder(page);
    await waitForSubscription(page, afterReload);
    await expectFinalBelow(page, partial);
    await expectHalfStays(page, partial);
  });
}
