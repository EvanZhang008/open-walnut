/**
 * A session panel over mocked history and a captured WebSocket: specs push
 * stream and queue events into the page one by one, so a live turn really runs
 * (the composer-stop-and-indicator.spec.ts harness, shared).
 */
import type { Page } from '@playwright/test';

export const MOCK_SESSION_ID = 'pw-mock-session';

export async function injectEvent(page: Page, name: string, data: unknown) {
  await page.evaluate(
    ({ name, data }) => {
      const ws = (window as any).__capturedWs as WebSocket | undefined;
      if (!ws) throw new Error('No captured WebSocket');
      ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name, data, seq: Date.now() }) }));
    },
    { name, data },
  );
}

/** The captured socket is open. The page opens it only once the app has booted, which a loaded CI
 *  runner takes about 12 s to do: hence a cold boot's wait (tests/web/socket-open-wait-guard.test.ts). */
export async function waitForWs(page: Page) {
  await page.waitForFunction(() => {
    const ws = (window as any).__capturedWs as WebSocket | undefined;
    return ws && ws.readyState === WebSocket.OPEN;
  }, null, { timeout: 30_000 });
}

export async function streamTools(page: Page, calls: (readonly [string, string, string?])[]) {
  for (const [id, command, result = 'ok'] of calls) {
    await injectEvent(page, 'session:tool-use', { sessionId: MOCK_SESSION_ID, toolName: 'Bash', toolUseId: id, input: { command } });
    await injectEvent(page, 'session:tool-result', { sessionId: MOCK_SESSION_ID, toolUseId: id, result });
  }
}

/**
 * Claude Code took the queued line(s) `rowIds` here: the `user_line` marker the
 * server emits on the CLI's `command_lifecycle` started (claude-code-session.ts).
 * A queued message sits where its line was taken, or after all live output while
 * it waits (web/src/stream/chat-order.ts), so a spec that queues a line mid-turn
 * and checks where it sits reports the take, as a real CLI does.
 */
export async function takeLine(page: Page, ...rowIds: string[]) {
  await injectEvent(page, 'session:user-line', { sessionId: MOCK_SESSION_ID, uuid: `line-${rowIds[0]}`, rowIds });
}

/** `stream`: what the stream subscribe answers (a panel opened, or reloaded, mid-turn).
 *  `record`: more fields of the session record (its question anchors, say).
 *  `rpcs`: socket requests answered here by method (e.g. `session:get-queue`), the rest go to the server. */
export async function mockSession(page: Page, messages: unknown[], status: 'running' | 'idle', stream: { blocks: unknown[]; isStreaming: boolean } = { blocks: [], isStreaming: false }, record: Record<string, unknown> = {}, rpcs: Record<string, unknown> = {}) {
  await page.addInitScript(({ stream, rpcs }) => {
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
                  // The panel holds the stream now: events sent after this reach it (waitForStream).
                  (window as any).__mockStreamSubscribed = ((window as any).__mockStreamSubscribed ?? 0) + 1;
                  this.dispatchEvent(new MessageEvent('message', {
                    // What the server holds now (setMockStream), else the snapshot it opened with.
                    data: JSON.stringify({ type: 'res', id: parsed.id, ok: true, payload: (window as any).__mockStreamNow ?? stream }),
                  }));
                }, 10);
                return;
              }
              // What a spec set later (setMockRpc) answers before what it opened with.
              const live = (window as any).__mockRpcs as Record<string, unknown> | undefined;
              const answers = live && Object.prototype.hasOwnProperty.call(live, parsed.method) ? live : rpcs;
              const refusal = ((window as any).__mockRefusals as Record<string, { error: string; afterMs: number }> | undefined)?.[parsed.method];
              if (parsed.type === 'req' && refusal) {
                setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'res', id: parsed.id, ok: false, error: refusal.error }) })), refusal.afterMs);
                return;
              }
              if (parsed.type === 'req' && Object.prototype.hasOwnProperty.call(answers, parsed.method)) {
                setTimeout(() => this.dispatchEvent(new MessageEvent('message', {
                  data: JSON.stringify({ type: 'res', id: parsed.id, ok: true, payload: answers[parsed.method] }),
                })), 10);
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
  }, { stream, rpcs });
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const since = new URL(route.request().url()).searchParams.get('since');
    if (since !== null) return route.fulfill({ json: { messages: messages.slice(Number(since)), cursor: messages.length, delta: true } });
    return route.fulfill({ json: { messages, cursor: messages.length, delta: false } });
  });
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}`, async (route, request) => {
    if (request.url().includes('/history')) return route.fallback();
    await route.fulfill({
      json: {
        session: {
          claudeSessionId: MOCK_SESSION_ID, taskId: 'pw-task-mock-session', project: 'Walnut', process_status: status,
          mode: 'bypass', startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: new Date().toISOString(),
          messageCount: messages.length, title: 'Mock session', ...record,
        },
      },
    });
  });
}

/** Waits until the panel subscribed to the session's stream, so a live event sent next reaches it. */
export async function waitForStream(page: Page) {
  await page.waitForFunction(() => ((window as any).__mockStreamSubscribed ?? 0) > 0, undefined, { timeout: 15000 });
}

/** What the stream subscribe answers from now on (the turn ended: an empty buffer). */
export async function setMockStream(page: Page, stream: { blocks: unknown[]; isStreaming: boolean }) {
  await page.evaluate((s) => { (window as any).__mockStreamNow = s; }, stream);
}

/** What the socket request `method` answers from now on (a queue that holds a row since, say). */
export async function setMockRpc(page: Page, method: string, payload: unknown) {
  await page.evaluate(({ method, payload }) => { (window as any).__mockRpcs = { ...(window as any).__mockRpcs, [method]: payload }; }, { method, payload });
}

/** The socket request `method` is refused from now on, `afterMs` after it is sent. */
export async function refuseMockRpc(page: Page, method: string, error: string, afterMs = 10) {
  await page.evaluate(({ method, error, afterMs }) => { (window as any).__mockRefusals = { ...(window as any).__mockRefusals, [method]: { error, afterMs } }; }, { method, error, afterMs });
}

export async function open(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/sessions?id=${MOCK_SESSION_ID}`);
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`);
  return panel.locator('.session-history');
}

