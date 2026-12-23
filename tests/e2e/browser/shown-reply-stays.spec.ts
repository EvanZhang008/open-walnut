/**
 * An answer the reader was shown stays where he read it while the session goes on.
 *
 * 2026-12-23, the user: "it quickly show the conversaiston show like 10s and then gone, it start show
 * some wip and show tool calls ... only show after anoyher 10s". The readback check (a Stop hook) held
 * the answer the turn had ended on, the server took it out of the chat, and nearly the same answer came
 * back after a read. Now the answer stays, and what the session writes next comes below it.
 *
 * Replayed as that turn's events came: the answer streams, the check's note sends the turn on
 * (`session:reply-held`), a command runs, the added lines stream, the turn ends and history takes over,
 * then a reload. A sampler in the page looks at every frame: once drawn, the answer is never missing.
 */
import { test, expect, type Page } from '@playwright/test';
import { framesDrawn } from './thread-close-motion-helpers';

const SESSION_ID = 'pw-shown-reply';
const SHOTS = '/tmp/shown-reply';
const at = (m: number) => `2026-01-01T03:${String(m).padStart(2, '0')}:00.000Z`;
const said = (id: string, text: string, m: number, extra: Record<string, unknown> = {}) => ({ role: 'assistant', text, msgId: id, timestamp: at(m), ...extra });
const calls = (id: string, m: number, names: string[], extra: Record<string, unknown> = {}) => said(id, '', m, {
  tools: names.map((name, k) => ({ name, toolUseId: `${id}-t${k}`, input: { command: 'make check' }, result: 'ok' })), ...extra,
});

const BASE = [
  { role: 'user', text: 'SHOWN_ASK is it version two?', timestamp: at(0) },
  said('m-first', 'SHOWN_FIRST the plan is ready.', 1),
  { role: 'user', text: 'SHOWN_NEXT and in production?', timestamp: at(5) },
];
const HELD = 'SHOWN_HELD yes, version two. It writes only its own table in production, and customers still read the old one.';
const ADDED = 'SHOWN_ADDED Checked: read the three reviews just now, none is merged.';
/** History once the turn is over, as the server marks it (`afterStop`: a Stop hook sent the turn on). */
const settled = () => [
  ...BASE,
  said('m-held', HELD, 6),
  calls('m-tools', 7, ['Bash'], { afterStop: true }),
  said('m-added', ADDED, 8),
];

async function injectEvent(page: Page, name: string, data: unknown) {
  await page.evaluate(({ name, data }) => {
    const ws = (window as any).__capturedWs as WebSocket | undefined;
    if (!ws) throw new Error('No captured WebSocket');
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name, data, seq: Date.now() }) }));
  }, { name, data });
}

let rows: Record<string, unknown>[] = BASE;

test.beforeEach(async ({ page }) => {
  rows = BASE;
  await page.addInitScript(() => {
    const OrigWebSocket = window.WebSocket;
    window.WebSocket = class PatchedWebSocket extends OrigWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const socketUrl = new URL(String(url), window.location.href);
        if (socketUrl.pathname === '/ws' && !(window as any).__capturedWs) {
          (window as any).__capturedWs = this;
          const origSend = this.send.bind(this);
          this.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
            try {
              const parsed = JSON.parse(data as string);
              if (parsed.type === 'req' && parsed.method === 'session:stream-subscribe') {
                setTimeout(() => {
                  this.dispatchEvent(new MessageEvent('message', {
                    data: JSON.stringify({ type: 'res', id: parsed.id, ok: true, payload: { blocks: [], isStreaming: false } }),
                  }));
                }, 10);
                return;
              }
            } catch { /* non-JSON */ }
            origSend(data);
          };
        }
      }
    } as any;
    for (const key of Object.getOwnPropertyNames(OrigWebSocket)) {
      if (key !== 'prototype' && key !== 'length' && key !== 'name') {
        try { (window.WebSocket as any)[key] = (OrigWebSocket as any)[key]; } catch { /* read-only */ }
      }
    }
  });
  await page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => {
    const since = new URL(route.request().url()).searchParams.get('since');
    if (since !== null && Number(since) <= rows.length) return route.fulfill({ json: { messages: rows.slice(Number(since)), cursor: rows.length, delta: true } });
    return route.fulfill({ json: { messages: rows, cursor: rows.length, delta: false } });
  });
  await page.route(`**/api/sessions/${SESSION_ID}`, async (route, request) => {
    if (request.url().includes('/history')) return route.fallback();
    await route.fulfill({
      json: {
        session: {
          claudeSessionId: SESSION_ID, taskId: 'pw-task-shown-reply', project: 'Walnut', process_status: 'idle',
          mode: 'bypass', startedAt: at(0), lastActiveAt: new Date().toISOString(),
          messageCount: rows.length, title: 'Shown reply session',
        },
      },
    });
  });
});

/** Watches every frame from the first one that draws `text`: how often it was looked for, and missing. */
async function watch(page: Page, text: string) {
  await page.evaluate(({ text, id }) => {
    const seen = { shown: 0, missing: 0 };
    (window as any).__shownReply = seen;
    const look = () => {
      const panel = document.querySelector(`.session-panel[data-session-id="${id}"] .session-history`);
      const drawn = [...(panel?.querySelectorAll('.markdown-body') ?? [])]
        .some((n) => (n.textContent ?? '').includes(text) && !n.closest('.process-fold-body') && (n as HTMLElement).getClientRects().length > 0);
      if (drawn) seen.shown++;
      else if (seen.shown) seen.missing++;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, { text, id: SESSION_ID });
}
const watched = (page: Page) => page.evaluate(() => (window as any).__shownReply as { shown: number; missing: number });

async function openSession(page: Page) {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`/sessions?id=${SESSION_ID}`);
  await page.waitForFunction(() => (window as any).__capturedWs?.readyState === WebSocket.OPEN, null, { timeout: 30_000 });
  const history = page.locator(`.session-panel[data-session-id="${SESSION_ID}"] .session-history`);
  await expect(history).toContainText('SHOWN_NEXT', { timeout: 15000 });
  return history;
}

for (const quick of [false, true]) {
  test(`an answer the check held stays drawn through the work after it${quick ? ', with a history read in the middle' : ''}`, async ({ page }) => {
    const history = await openSession(page);
    await watch(page, 'SHOWN_HELD');
    for (const delta of HELD.match(/.{1,12}/g)!) await injectEvent(page, 'session:text-delta', { sessionId: SESSION_ID, delta, msgId: 'm-held' });
    await expect(history.locator('.markdown-body', { hasText: 'old one.' })).toBeVisible();
    // The check's note: the turn goes on.
    await injectEvent(page, 'session:reply-held', { sessionId: SESSION_ID, msgId: 'm-held' });
    await injectEvent(page, 'session:tool-use', { sessionId: SESSION_ID, toolName: 'Bash', toolUseId: 'm-tools-t0', input: { command: 'make check' }, msgId: 'm-tools' });
    if (quick) {
      rows = settled().slice(0, 5);
      await injectEvent(page, 'session:batch-completed', { sessionId: SESSION_ID, count: 1 });
    }
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${quick}-working.png` }).catch(() => {});
    await injectEvent(page, 'session:tool-result', { sessionId: SESSION_ID, toolUseId: 'm-tools-t0', result: 'ok' });
    await injectEvent(page, 'session:text-delta', { sessionId: SESSION_ID, delta: ADDED, msgId: 'm-added' });
    await expect(history).toContainText('SHOWN_ADDED');
    rows = settled();
    await injectEvent(page, 'session:result', { sessionId: SESSION_ID, result: ADDED, isError: false });
    // History takes over from the live blocks once this read is in; the frames drawn after it are the ones at risk.
    const read = page.waitForResponse((r) => r.url().includes(`/api/sessions/${SESSION_ID}/history`));
    await injectEvent(page, 'session:batch-completed', { sessionId: SESSION_ID, count: 1 });
    await (await read).finished();
    await framesDrawn(page, 120);
    const seen = await watched(page);
    expect(seen.shown).toBeGreaterThan(20);
    expect(seen.missing, 'frames without the answer after it was drawn').toBe(0);
    // Below it, once each, in the order they were written.
    for (const t of ['SHOWN_HELD', 'SHOWN_ADDED']) await expect(history.locator('.markdown-body', { hasText: t })).toHaveCount(1);
    const text = (await history.textContent()) ?? '';
    expect(text.indexOf('SHOWN_HELD')).toBeLessThan(text.indexOf('SHOWN_ADDED'));
    await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${quick}-settled.png` }).catch(() => {});

    await page.reload();
    await expect(history.locator('.markdown-body', { hasText: 'SHOWN_HELD' })).toBeVisible({ timeout: 15000 });
    await expect(history.locator('.markdown-body', { hasText: 'SHOWN_ADDED' })).toBeVisible();
    expect(await history.locator('.process-fold-body', { hasText: 'SHOWN_HELD' }).count()).toBe(0);
  });
}
