/**
 * Playwright browser test: a picture of a session on another machine whose request failed is
 * asked for again when the server says it may load now, and shows where it stands.
 *
 * A history read never waits for a session's host, and a row keeps the words its writer wrote
 * for as long as a page holds it. The picture is drawn from those words by a request of its own
 * (/api/local-image on the session's host, a bare name by the session too), which may wait for
 * the host. When the host was away that request failed, a browser never repeats a failed <img>
 * by itself, and the picture stayed missing until the conversation was opened again. The server
 * now says when it is worth asking again (`pictures:may-load`, naming the machine), and the page
 * probes each picture of that machine that did not load (web/src/utils/missed-pictures.ts): 200
 * points the <img> at it, 404 ends the asking, 503 (the host has not said) keeps it for the next
 * event. No row is read again for it and none changes.
 *
 * Against a real browser and the real page; the session, its history and the image route are
 * mocked so the answers and their order are exact.
 */
import { test, expect, type Page } from '@playwright/test';
import { captureWs, injectEvent } from './ws-capture-helpers';

test.describe.configure({ timeout: 90_000 });

const CWD = '/home/dev/work';
const HOST = 'remote-dev';
/** The strip's guess for the bare name, and a whole path the host has no file for. */
const CHART = `${CWD}/chart.png`;
const GONE = '/home/dev/shots/gone.png';
const SENT_GONE = '/home/dev/shots/sent-gone.png';
// What the image route answers once the host is back: a small chart, so the picture is plain to see.
const CHART_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">
  <rect width="240" height="120" fill="#f4f1ea"/>
  <rect x="30" y="70" width="36" height="40" fill="#8a6f4d"/>
  <rect x="84" y="45" width="36" height="65" fill="#8a6f4d"/>
  <rect x="138" y="25" width="36" height="85" fill="#8a6f4d"/>
  <rect x="192" y="55" width="36" height="55" fill="#8a6f4d"/>
</svg>`;

const ROWS = [
  { role: 'user', text: 'Draw the chart', timestamp: '2026-01-01T00:00:00.000Z', msgId: 'u1' },
  // Settled rows, as the server always answers them: the agent's words.
  { role: 'assistant', text: 'Saved the chart as chart.png', timestamp: '2026-01-01T00:00:01.000Z', msgId: 'a1' },
  { role: 'user', text: 'And the old one?', timestamp: '2026-01-01T00:00:02.000Z', msgId: 'u2' },
  { role: 'assistant', text: `The old one was at ${GONE} before the cleanup`, timestamp: '2026-01-01T00:00:03.000Z', msgId: 'a2' },
  // A picture the person attached (the header a send writes: src/lib/attachment-headers.ts), whose file is gone.
  { role: 'user', text: `The user attached an image. Read this file for visual context:\n${SENT_GONE}\n\nThis is what I saw`, timestamp: '2026-01-01T00:00:04.000Z', msgId: 'u3' },
];

/** The session, its history and the image route, mocked; what the page asked of them. */
async function mockSession(page: Page, sid: string, hostIsBack: () => boolean) {
  const seen = {
    /** Every request of the image route, in order. */
    asks: [] as Array<{ path: string; host: string | null; session: string | null; again: string | null }>,
    fullReads: 0,
    deltas: 0,
    pageErrors: [] as string[],
    asksFor: (p: string) => seen.asks.filter((a) => a.path === p),
  };
  page.on('pageerror', (error) => seen.pageErrors.push(String(error)));
  await captureWs(page);
  await page.route(`**/api/sessions/${sid}`, async (route, request) => {
    if (request.url().includes('/history')) return route.fallback();
    await route.fulfill({ json: { session: {
      claudeSessionId: sid, title: 'A picture asked for again', process_status: 'stopped', mode: 'bypass',
      startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:03.000Z', host: HOST, cwd: CWD, messageCount: ROWS.length,
    } } });
  });
  await page.route(`**/api/sessions/${sid}/history**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('since') !== null) {
      seen.deltas++;
      await route.fulfill({ json: { messages: [], cursor: ROWS.length, total: ROWS.length, delta: true } });
      return;
    }
    if (url.searchParams.get('source') !== 'streams') seen.fullReads++;
    await route.fulfill({ json: { messages: ROWS, cursor: ROWS.length, total: ROWS.length } }).catch(() => {});
  });
  await page.route('**/api/local-image**', async (route) => {
    const q = new URL(route.request().url()).searchParams;
    const asked = q.get('path') ?? '';
    seen.asks.push({ path: asked, host: q.get('host'), session: q.get('session'), again: q.get('r') });
    // The host has no file at GONE; the chart it has, once its link is back.
    if (asked === CHART && hostIsBack()) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: CHART_SVG });
    if (asked === CHART) return route.fulfill({ status: 503, json: { error: 'The host did not answer' } });
    await route.fulfill({ status: 404, json: { error: 'File not found' } });
  });
  return seen;
}

async function openSession(page: Page, baseURL: string | undefined, sid: string) {
  await page.setContent(`<a href="${baseURL}/sessions?id=${sid}">Open the conversation</a>`);
  await page.getByRole('link', { name: 'Open the conversation' }).click();
  await page.waitForLoadState('load');
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`);
  return {
    panel,
    chart: panel.locator('img.inline-image[src*="chart.png"]'),
    chartShown: panel.locator('img.inline-image[src*="chart.png"]:visible'),
    reply: panel.getByText('Saved the chart as', { exact: false }),
    asked: panel.getByText('Draw the chart', { exact: true }),
  };
}

test('a picture whose request failed while its host was away is asked for again when the server says so, and shows where it stands', async ({ page, baseURL }) => {
  const sid = 'pw-picture-asked-again';
  let hostIsBack = false;
  const seen = await mockSession(page, sid, () => hostIsBack);
  try {
    const { panel, chart, chartShown, reply, asked } = await openSession(page, baseURL, sid);

    // The rows show at once, as the agent wrote them. Each picture was asked for on the
    // session's host, the bare name by the session too; neither came.
    await expect(panel.getByText('Saved the chart as chart.png')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => seen.asksFor(CHART).length).toBeGreaterThan(0);
    await expect.poll(() => seen.asksFor(GONE).length).toBeGreaterThan(0);
    expect(seen.asksFor(CHART)[0]).toMatchObject({ host: HOST, session: sid, again: null });
    expect(seen.asksFor(GONE)[0]).toMatchObject({ host: HOST, again: null });
    await expect(chartShown).toHaveCount(0);
    // The picture named by its path in the words did not come: one quiet line stands in its place
    // with the path under it, never the browser's broken picture mark beside the file name.
    const goneBlock = panel.locator('.inline-image-block[data-picture-failed]');
    await expect(goneBlock).toHaveCount(1);
    await expect(goneBlock.locator('img.inline-image')).toBeHidden();
    expect(await goneBlock.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('"Picture not available"');
    await expect(goneBlock.locator('.inline-image-path')).toBeVisible();
    // His own attached picture that did not come says the same in its tile.
    const sentItem = panel.locator('.message-attachment-image-item[data-picture-failed]');
    await expect(sentItem).toHaveCount(1);
    await expect(sentItem.locator('img')).toBeHidden();
    expect(await sentItem.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('"Picture not available"');
    await expect.poll(() => seen.fullReads).toBeGreaterThan(0);
    await expect(panel.locator('.chat-input-textarea')).toBeEnabled();
    const fullBefore = seen.fullReads;

    // Pictures of ANOTHER machine may load: nothing of this session is asked for.
    const before = seen.asks.length;
    await injectEvent(page, 'pictures:may-load', { sessionId: 'some-other-session', host: 'other-host' });
    // A negative check, so time has to pass (the probes go out at once when they go).
    await page.waitForTimeout(600);
    expect(seen.asks.length).toBe(before);

    // The host is back, and the server says this machine's pictures may load now.
    hostIsBack = true;
    await injectEvent(page, 'pictures:may-load', { sessionId: sid, host: HOST });

    // The chart was asked for again, under a new address of the same picture on the same host,
    // and shows under the reply it belongs to.
    await expect(chartShown.first()).toBeVisible({ timeout: 30_000 });
    expect(await chart.first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const repeated = seen.asksFor(CHART).filter((a) => a.again !== null);
    expect(repeated.length).toBeGreaterThan(0);
    expect(repeated[0]).toMatchObject({ host: HOST, session: sid });
    await expect(reply).toHaveCount(1);
    await expect(asked).toHaveCount(1);
    const [replyBox, pictureBox] = [await reply.boundingBox(), await chart.first().boundingBox()];
    expect(replyBox!.y).toBeLessThan(pictureBox!.y);
    // The picture with no file on the host was asked about once more, and that is the end of
    // it: no picture of the panel is left waiting to be asked for.
    await expect.poll(() => seen.asksFor(GONE).filter((a) => a.again !== null).length).toBeGreaterThan(0);
    await expect(panel.locator('img[data-picture-missed]')).toHaveCount(0);
    // It still has no file: its line stays, and no picture of the panel draws broken.
    await expect(goneBlock).toHaveCount(1);
    await expect(goneBlock.locator('img.inline-image')).toBeHidden();
    // No row was read again for any of it: the rows did not change.
    expect(seen.fullReads).toBe(fullBefore);
    expect(seen.pageErrors).toEqual([]);

    // The next event leaves both alone: one loaded, the other has no file to wait for.
    const settled = seen.asks.length;
    await injectEvent(page, 'pictures:may-load', { sessionId: sid, host: HOST });
    await page.waitForTimeout(600);
    expect(seen.asks.length).toBe(settled);
    await expect(chartShown.first()).toBeVisible();
    await expect(reply).toHaveCount(1);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});
