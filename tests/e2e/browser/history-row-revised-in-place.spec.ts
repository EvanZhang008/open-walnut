/**
 * Playwright browser test: a row whose picture came from the session's host after the row was
 * read gets the picture in place.
 *
 * A history read never waits for a session's host (it waited up to a second for relative image
 * names once). The server answers a row at once with the words the agent wrote and serves it
 * unsettled while the picture's file is on its way; when the file comes it sends
 * `history:revised`. The column then asks for a delta that names its unsettled rows, and
 * the row it gets back replaces the one it shows, where it stands.
 *
 * Against a real browser and the real hook; the session, its history and the image route are
 * mocked so the answers' shapes and their order are exact.
 */
import { test, expect, type Page } from '@playwright/test';
import { captureWs, injectEvent } from './ws-capture-helpers';

test.describe.configure({ timeout: 90_000 });

const CWD = '/home/dev/work';
const SLOT = '/tmp/open-walnut/images/remote/pw-row-revised/0123456789abcdef-chart.png';
// What the image route answers for the local copy: a small chart, so the picture is plain to see.
const CHART = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">
  <rect width="240" height="120" fill="#f4f1ea"/>
  <rect x="30" y="70" width="36" height="40" fill="#8a6f4d"/>
  <rect x="84" y="45" width="36" height="65" fill="#8a6f4d"/>
  <rect x="138" y="25" width="36" height="85" fill="#8a6f4d"/>
  <rect x="192" y="55" width="36" height="55" fill="#8a6f4d"/>
</svg>`;

const question = { role: 'user', text: 'Draw the chart', timestamp: '2026-01-01T00:00:00.000Z', msgId: 'u1' };
// As the server answers it while the file is still on its way: the agent's words, unsettled.
const asWritten = { role: 'assistant', text: 'Saved the chart as chart.png', timestamp: '2026-01-01T00:00:01.000Z', msgId: 'a1', unsettled: true, imagesPending: true };
const withPicture = { role: 'assistant', text: `Saved the chart as ${SLOT}`, timestamp: '2026-01-01T00:00:01.000Z', msgId: 'a1' };
const rows = [question, asWritten];

/** The session, its history and the image route, mocked; what the page asked of them. */
async function mockSession(page: Page, sid: string, opts: { holdFullRead?: boolean } = {}) {
  const seen = {
    /** What each delta asked to have revised, in the order the deltas were asked. */
    deltas: [] as string[][],
    fullReads: 0,
    /** Image paths asked for other than the local copy: the browser's own guesses. */
    guessAsks: [] as string[],
    pageErrors: [] as string[],
    /** With holdFullRead: answers the full reads held so far. */
    releaseFullReads: async () => { for (const release of held.splice(0)) await release(); },
  };
  const held: Array<() => Promise<void>> = [];
  page.on('pageerror', (error) => seen.pageErrors.push(String(error)));
  await captureWs(page);
  await page.route(`**/api/sessions/${sid}`, async (route, request) => {
    if (request.url().includes('/history')) return route.fallback();
    await route.fulfill({ json: { session: {
      claudeSessionId: sid, title: 'Row revised in place', process_status: 'stopped', mode: 'bypass',
      startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:01.000Z', host: 'remote-dev', cwd: CWD, messageCount: 2,
    } } });
  });
  await page.route(`**/api/sessions/${sid}/history**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('since') !== null) {
      const revise = (url.searchParams.get('revise') ?? '').split(',').filter(Boolean);
      seen.deltas.push(revise);
      await route.fulfill({ json: { messages: [], ...(revise.includes('a1') ? { revisedMessages: [withPicture] } : {}), cursor: rows.length, total: rows.length, delta: true } });
      return;
    }
    const answer = () => route.fulfill({ json: { messages: rows, cursor: rows.length, total: rows.length } }).catch(() => {});
    if (url.searchParams.get('source') === 'streams') return answer();
    seen.fullReads++;
    if (!opts.holdFullRead) return answer();
    await new Promise<void>((resolve) => held.push(async () => { await answer(); resolve(); }));
  });
  await page.route('**/api/local-image**', async (route) => {
    const asked = new URL(route.request().url()).searchParams.get('path') ?? '';
    if (asked === SLOT) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: CHART });
    // The browser's own guess (the name under the session's cwd): this host has no such file.
    seen.guessAsks.push(asked);
    await route.fulfill({ status: 404, json: { error: 'not found' } });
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
    picture: panel.locator('img[src*="0123456789abcdef-chart.png"]'),
    reply: panel.getByText('Saved the chart as', { exact: false }),
    asked: panel.getByText('Draw the chart', { exact: true }),
  };
}

test('a picture that came from the host after the row was read replaces the name in that row, in place', async ({ page, baseURL }) => {
  const sid = 'pw-row-revised';
  const seen = await mockSession(page, sid);
  try {
    const { panel, picture, reply, asked } = await openSession(page, baseURL, sid);

    // The row is shown at once, as the agent wrote it, with no picture: the browser's own guess
    // (the name under the session's folder) was asked for, and this host has no such file.
    await expect(panel.getByText('Saved the chart as chart.png')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => seen.guessAsks).toContain(`${CWD}/chart.png`);
    await expect(picture).toHaveCount(0);
    // The open's full read is in: what follows is the event's own read, not the open's.
    await expect.poll(() => seen.fullReads).toBeGreaterThan(0);
    await expect(panel.locator('.chat-input-textarea')).toBeEnabled();
    const fullBefore = seen.fullReads;

    // The file came: the server says the session's rows read differently now.
    await injectEvent(page, 'history:revised', { sessionId: sid });

    // The column asked about the row it held unsettled, and shows its picture where the name was.
    await expect.poll(() => seen.deltas.flat()).toContain('a1');
    await expect(picture.first()).toBeVisible({ timeout: 30_000 });
    expect(await picture.first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    // In place: one reply, still under its question, none added, and no read of the whole history.
    await expect(reply).toHaveCount(1);
    await expect(asked).toHaveCount(1);
    const [questionBox, replyBox] = [await asked.boundingBox(), await reply.boundingBox()];
    expect(questionBox!.y).toBeLessThan(replyBox!.y);
    expect(seen.fullReads).toBe(fullBefore);
    expect(seen.pageErrors).toEqual([]);

    // The row is settled now: no delta after the next event asks about it again.
    const settledAt = seen.deltas.length;
    await injectEvent(page, 'history:revised', { sessionId: sid });
    await expect.poll(() => seen.deltas.length).toBeGreaterThan(settledAt);
    expect(seen.deltas.slice(settledAt).flat()).not.toContain('a1');
    await expect(picture.first()).toBeVisible();
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('the event that comes while the open\'s first read is still on its way does not start the open over', async ({ page, baseURL }) => {
  // The open's own read starts the fetches, so their event usually comes within the second,
  // while a slow first read is still being answered. A refresh then aborted that read and began
  // the open again; it is owed instead, and asked once the read is in.
  const sid = 'pw-row-revised-opening';
  const seen = await mockSession(page, sid, { holdFullRead: true });
  try {
    const { panel, picture, reply } = await openSession(page, baseURL, sid);
    await expect(panel.getByText('Saved the chart as chart.png')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => seen.fullReads).toBe(1);

    await injectEvent(page, 'history:revised', { sessionId: sid });
    // A negative check, so time has to pass: four times the 150 ms the chat gathers its refresh
    // signals over. The held read stands; no second read of the whole history was started.
    await page.waitForTimeout(600);
    expect(seen.fullReads).toBe(1);

    await seen.releaseFullReads();
    // Now the owed read goes out, names the row, and the picture is there; the open was read once.
    await expect.poll(() => seen.deltas.flat()).toContain('a1');
    await expect(picture.first()).toBeVisible({ timeout: 30_000 });
    await expect(reply).toHaveCount(1);
    expect(seen.fullReads).toBe(1);
    expect(seen.pageErrors).toEqual([]);
  } finally {
    await seen.releaseFullReads();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});
