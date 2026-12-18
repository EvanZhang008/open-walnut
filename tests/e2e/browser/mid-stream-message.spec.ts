/**
 * Playwright browser test: Mid-stream user message persistence across turn boundaries.
 *
 * Reproduces the bug where a user sends a message while a session is streaming,
 * the message appears correctly in the timeline, but DISAPPEARS after the turn
 * completes (session:batch-completed fires).
 *
 * Root cause: After batch-completed, the useLayoutEffect fires onBatchCompleted
 * (promoting messages to 'committed') then immediately onClearCommitted (removing
 * committed messages). Since FIFO-injected user messages don't appear in JSONL
 * history, the message is gone from both optimistic state and persisted history.
 *
 * Test approach:
 *   - Patch WebSocket to capture the instance + auto-respond to RPCs
 *   - Mock session history API to control when messages.length grows
 *   - Inject streaming events to simulate a running session
 *   - Use real UI to send a message mid-stream (via chat input)
 *   - Inject turn-completion events (result, batch-completed)
 *   - Assert the user message is still visible after turn boundary
 */
import { test, expect, type Page } from '@playwright/test';
import { beforeAnySend, sentRowTime } from './sent-row-time';
import { sessionComposer } from './session-composer';

const SESSION_ID = 'pw-normal-session';

/**
 * The chat's rows as the browser draws them (the stylesheet as it applies): a row of the chat with no
 * box of its own is a live row's wrapper, told by its class (reader-anchor.ts LIVE_ROW_CLASS, which
 * watches such a row's children, never it), and no row in a wrapper is without a box of its own.
 * tests/web/live-row-wrapper.test.ts holds the class, the chat and the stylesheet's rule to one name.
 */
async function expectWrappersByClass(page: Page): Promise<void> {
  const rows = await page.locator('.session-history').first().evaluate((box) => {
    const name = (el: Element) => [el.tagName.toLowerCase(), ...[...el.classList].slice(0, 2)].join('.');
    const off: string[] = [];
    let wrappers = 0;
    for (const row of box.children) {
      const noBox = getComputedStyle(row).display === 'contents';
      const wrapper = row.classList.contains('session-live-row');
      if (wrapper) wrappers++;
      if (noBox !== wrapper) off.push(`${name(row)}: ${noBox ? 'no box of its own, and not a live row' : 'a live row with a box of its own'}`);
      if (wrapper) for (const child of row.children) if (getComputedStyle(child).display === 'contents') off.push(`${name(child)}, in a live row: no box of its own`);
    }
    return { off, wrappers };
  });
  expect(rows.wrappers, 'a live row is drawn').toBeGreaterThan(0);
  expect(rows.off).toEqual([]);
}

// ── Helpers ──

/** Inject a fake WS event by dispatching a MessageEvent on the captured WebSocket. */
async function injectEvent(page: Page, name: string, data: unknown) {
  await page.evaluate(
    ({ name, data }) => {
      const ws = (window as any).__capturedWs as WebSocket | undefined;
      if (!ws) throw new Error('No captured WebSocket — did addInitScript run?');
      const frame = JSON.stringify({ type: 'event', name, data, seq: Date.now() });
      ws.dispatchEvent(new MessageEvent('message', { data: frame }));
    },
    { name, data },
  );
}

/** Wait for WebSocket to be captured and connected */
async function waitForWs(page: Page) {
  await page.waitForFunction(() => {
    const ws = (window as any).__capturedWs as WebSocket | undefined;
    return ws && ws.readyState === WebSocket.OPEN;
  }, null, { timeout: 30_000 });
}

type HistoryRow = { role: 'user' | 'assistant'; text: string; timestamp: string; tools?: unknown[] };
/** A row of the running turn: it has no time until the CLI writes it (`land`). */
type TurnRow = Omit<HistoryRow, 'timestamp'>;

/**
 * Mock a running session and serve its history the way the real server does:
 * only the rows the CLI has written so far. `?since=N` returns the written rows
 * after N, a full read returns every written row. The turn's rows start
 * unwritten; the returned `land(n)` writes the next n of them, so the test
 * lands each row at the point the CLI would (a queued message when it is
 * delivered, the answer when the turn ends).
 *
 * The panel also reads history DURING a turn: the turn-start refetch
 * (turn-prompt-refetch.ts, 9fd09fd81) fires at the first model output when no
 * prompt is on screen. A mock that served the whole turn to any `since` read
 * handed that refetch rows that did not exist yet, the very message the test
 * was about to type included, so the bubble was absorbed the moment it was sent.
 */
async function mockRunningSession(page: Page, base: HistoryRow[], turnRows: TurnRow[]): Promise<(n?: number) => void> {
  const fullHistory: Array<HistoryRow | TurnRow> = [...base, ...turnRows];
  let written = base.length;
  // The glob MUST end in `**` so it matches `history?tail=…` and `history?since=2`.
  await page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url());
    const since = url.searchParams.get('since');
    const rows = fullHistory.slice(0, written);
    if (since !== null) {
      await route.fulfill({ json: { messages: rows.slice(Number(since)), cursor: rows.length, delta: true } });
    } else {
      await route.fulfill({ json: { messages: rows, cursor: rows.length, delta: false } });
    }
  });

  // Also mock the session detail API so the page renders the session
  await page.route(`**/api/sessions/${SESSION_ID}`, async (route, request) => {
    // Only intercept the session detail endpoint, not /history
    if (request.url().includes('/history')) return route.fallback();
    await route.fulfill({
      json: {
        session: {
          claudeSessionId: SESSION_ID,
          taskId: 'pw-task-001',
          project: 'Walnut',
          process_status: 'running',

          mode: 'bypass',
          startedAt: '2026-01-01T00:00:00.000Z',
          lastActiveAt: new Date().toISOString(),
          messageCount: base.length,
          title: 'Test session',
        },
      },
    });
  });

  // A row is dated when it is written: the CLI writes a sent message's row after
  // the message reached it, so the row is never older than the send.
  return (n = 1) => {
    const upTo = Math.min(fullHistory.length, written + n);
    for (let i = written; i < upTo; i++) fullHistory[i] = { ...fullHistory[i], timestamp: sentRowTime(i - written) };
    written = upTo;
  };
}

// ── Setup: Patch WebSocket before each test ──

test.beforeEach(async ({ page }) => {
  // Patch WebSocket BEFORE the page loads:
  // 1. Capture the WS instance
  // 2. Intercept outgoing RPCs and auto-respond to session:send + session:stream-subscribe
  await page.addInitScript(() => {
    const OrigWebSocket = window.WebSocket;
    window.WebSocket = class PatchedWebSocket extends OrigWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);

        const socketUrl = new URL(String(url), window.location.href);
        if (socketUrl.pathname === '/ws' && !(window as any).__capturedWs) {
          (window as any).__capturedWs = this;

          // Intercept outgoing messages to auto-respond to specific RPCs.
          // IMPORTANT: Do NOT forward session:send and session:stream-subscribe to the
          // real server — the test session doesn't exist on the server and the error
          // response would race with our auto-respond, removing optimistic messages.
          const origSend = this.send.bind(this);
          let mockMsgCounter = 0;
          this.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
            let intercepted = false;
            try {
              const parsed = JSON.parse(data as string);
              if (parsed.type === 'req') {
                if (parsed.method === 'session:send') {
                  intercepted = true;
                  // Auto-respond with a messageId (don't forward to real server)
                  setTimeout(() => {
                    const response = JSON.stringify({
                      type: 'res',
                      id: parsed.id,
                      ok: true,
                      payload: { messageId: 'mock-msg-' + (++mockMsgCounter) },
                    });
                    this.dispatchEvent(new MessageEvent('message', { data: response }));
                  }, 10);
                }

                if (parsed.method === 'session:stream-subscribe') {
                  intercepted = true;
                  // Auto-respond with empty snapshot (don't forward to real server)
                  setTimeout(() => {
                    const response = JSON.stringify({
                      type: 'res',
                      id: parsed.id,
                      ok: true,
                      payload: { blocks: [], isStreaming: false },
                    });
                    this.dispatchEvent(new MessageEvent('message', { data: response }));
                  }, 10);
                }
              }
            } catch { /* non-JSON, ignore */ }

            // Forward everything else to the real server
            if (!intercepted) origSend(data);
          };
        }
      }
    } as any;

    // Preserve static properties
    for (const key of Object.getOwnPropertyNames(OrigWebSocket)) {
      if (key !== 'prototype' && key !== 'length' && key !== 'name') {
        try {
          (window.WebSocket as any)[key] = (OrigWebSocket as any)[key];
        } catch { /* read-only */ }
      }
    }
  });
});

// ── Tests ──

test.describe('Mid-stream user message persistence', () => {
  test('user message sent during streaming survives turn boundary (batch-completed)', async ({ page }) => {
    // ── Mock session history API (delta contract) ──
    // Base = 2 initial messages (cursor 2). After batch-completed, the version-bump
    // refetch sends `?since=2` and we return the DELTA. The delta includes the
    // user's FIFO-injected message because the server-side parser ALWAYS lands it
    // in the JSONL (Pattern A enqueue→dequeue, or Pattern B synthesized from a
    // lone enqueue) — see SessionChatHistory.tsx header. Survival is therefore via
    // persisted history; the count-based handleBatchCompleted removes the now-
    // redundant optimistic copy. Each turn row is written only when the CLI
    // would write it (`land`, see mockRunningSession).
    const midStreamText = 'Hey, also check the test files please';
    const baseMessages: HistoryRow[] = [
      { role: 'user', text: 'Start working on the task', timestamp: beforeAnySend('2026-01-01T00:00:00.000Z') },
      { role: 'assistant', text: 'Sure, let me work on that.', timestamp: '2026-01-01T00:00:01.000Z' },
    ];
    const turnDelta: TurnRow[] = [
      { role: 'user', text: midStreamText },
      { role: 'assistant', text: 'I have completed the task.' },
    ];

    // The mock MUST honor `since` like the real server: `?since=N` returns rows
    // AFTER N (so a second turn-boundary refetch at since=4 gets []). The old
    // "any since → full turnDelta" shortcut broke when the turn boundary gained
    // a second refetch (isStreaming false-edge reliability net): the double
    // merge tripped the length!==cursor rebuild, whose FULL refetch served only
    // the base — a mock-contract vanish, not a product one.
    // A full read serves every written row for the same reason.
    const land = await mockRunningSession(page, baseMessages, turnDelta);

    // Navigate to sessions page with our session selected
    await page.goto(`/sessions?id=${SESSION_ID}`);
    await page.waitForLoadState('networkidle');
    await waitForWs(page);

    // Wait for session history to load
    await page.waitForSelector('.session-msg', { timeout: 5000 });

    // Verify initial state: the 2 persisted messages rendered. (Assert on content,
    // not a raw .session-msg count — the parent also renders a `session-initial-prompt`
    // banner that shares the .session-msg class, so the count includes it.)
    const initialHistory = page.locator('.session-history');
    await expect(initialHistory).toContainText('Start working on the task');
    await expect(initialHistory).toContainText('Sure, let me work on that.');

    // ── Step 1: Inject streaming blocks (simulate Claude working) ──
    await injectEvent(page, 'session:text-delta', {
      sessionId: SESSION_ID,
      delta: 'Let me analyze ',
      taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100); // Allow rAF to flush

    await injectEvent(page, 'session:text-delta', {
      sessionId: SESSION_ID,
      delta: 'the code structure...',
      taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100);

    // Inject a tool call (makes it more realistic — multiple blocks)
    await injectEvent(page, 'session:tool-use', {
      sessionId: SESSION_ID,
      toolName: 'Bash',
      toolUseId: 'tool_001',
      input: { command: 'ls -la' },
      taskId: 'pw-task-001',
    });
    await page.waitForTimeout(50);

    await injectEvent(page, 'session:tool-result', {
      sessionId: SESSION_ID,
      toolUseId: 'tool_001',
      result: 'file1.ts\nfile2.ts',
      taskId: 'pw-task-001',
    });
    await page.waitForTimeout(50);

    // More streaming text after tool result
    await injectEvent(page, 'session:text-delta', {
      sessionId: SESSION_ID,
      delta: 'Found the relevant files.',
      taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100);

    // Verify streaming blocks are visible
    // Live rows (a run, a tool card) and a reply still arriving (a row of its own).
    const liveRows = page.locator('.session-history :is(.session-live-row, [data-stream-reply])');
    await expect(liveRows.first()).toBeVisible({ timeout: 3000 });

    // ── Step 2: User sends a message mid-stream ──
    const chatInput = sessionComposer(page);
    await chatInput.fill(midStreamText);
    const sendBtn = page.locator('.session-panel-input .chat-send-btn-icon');
    await sendBtn.click();

    // Wait for the optimistic message to appear
    await page.waitForTimeout(300);
    // Sent means gone from the composer: the click took focus off the box, and a
    // draft save still in its debounce used to put the sent words back.
    await expect(chatInput).toHaveValue('');

    // The RPC auto-responds with messageId → status transitions to 'received'
    // Now inject session:messages-delivered to transition to 'delivered'
    await injectEvent(page, 'session:messages-delivered', {
      sessionId: SESSION_ID,
      count: 1,
    });
    land(1); // the CLI writes a queued message to its transcript when it reads it
    await page.waitForTimeout(200);

    // ── Step 3: Verify the user message is visible mid-stream ──
    // The user message should be in the streaming panel timeline
    const userMsgText = midStreamText;
    const userMsgLocator = page.locator('.session-history').getByText(userMsgText);
    await expect(userMsgLocator).toBeVisible({ timeout: 2000 });
    await expectWrappersByClass(page);

    // Take screenshots for debugging
    await page.screenshot({ path: 'test-results/mid-stream-before.png' });

    // ── Step 4: Turn completes — inject result and batch-completed ──
    // This is where the bug manifests: the user message should survive but disappears

    // session:result → isStreaming = false
    land(1); // the turn's answer
    await injectEvent(page, 'session:result', {
      sessionId: SESSION_ID,
      result: 'I have completed the task.',
      isError: false,
      taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100);

    // session:batch-completed → triggers turn boundary logic
    await injectEvent(page, 'session:batch-completed', {
      sessionId: SESSION_ID,
      count: 1,
    });

    // Wait for history re-fetch + useLayoutEffect + timeout fallback (up to 1.5s)
    await page.waitForTimeout(2000);

    await page.screenshot({ path: 'test-results/mid-stream-after.png' });

    // ── Step 5: THE CRITICAL ASSERTION ──
    // The user's mid-stream message MUST still be visible after the turn completes,
    // and must appear EXACTLY ONCE. The turn's delta re-fetch (?since=2) lands the
    // FIFO message in persisted history (the real parser always does); the count-
    // based handleBatchCompleted removes the now-redundant optimistic copy. So the
    // message survives via history, with no duplicate streaming copy.

    // Check the full session history area (includes both persisted and optimistic)
    const sessionHistory = page.locator('.session-history');
    const fullText = await sessionHistory.textContent();

    // The user's mid-stream message must still be somewhere in the session history
    expect(fullText).toContain(userMsgText);

    // More specific: find the exact user message element
    const userMsgAfter = sessionHistory.getByText(userMsgText);
    await expect(userMsgAfter.first()).toBeVisible();

    // No duplication — appears once (persisted), not twice (persisted + optimistic).
    expect((fullText?.match(/Hey, also check the test files please/g) || []).length,
      'mid-stream message must appear exactly once after the turn').toBe(1);

    // Also verify the persisted messages are still there
    expect(fullText).toContain('Start working on the task');
    expect(fullText).toContain('I have completed the task.');
    await expect(chatInput).toHaveValue('');
  });

  test('multiple mid-stream messages all survive turn boundary', async ({ page }) => {
    // Same setup but with 2 messages sent during streaming (delta contract).
    const baseMessages: HistoryRow[] = [
      { role: 'user', text: 'Begin', timestamp: '2026-01-01T00:00:00.000Z' },
      { role: 'assistant', text: 'Starting.', timestamp: '2026-01-01T00:00:01.000Z' },
    ];
    // Both mid-stream messages land in the JSONL (parser Pattern A/B) → they're in
    // the delta re-fetch; survival is via persisted history, no duplicate copies.
    const turnDelta: TurnRow[] = [
      { role: 'user', text: 'First mid-stream message' },
      { role: 'user', text: 'Second mid-stream message' },
      { role: 'assistant', text: 'Done with everything.' },
    ];

    // Honor `since` like the real server (rows after N; second refetch at the
    // turn boundary gets []) — see the contract comment in the first test.
    const land = await mockRunningSession(page, baseMessages, turnDelta);

    await page.goto(`/sessions?id=${SESSION_ID}`);
    await page.waitForLoadState('networkidle');
    await waitForWs(page);
    await page.waitForSelector('.session-msg', { timeout: 5000 });

    // Start streaming
    await injectEvent(page, 'session:text-delta', {
      sessionId: SESSION_ID, delta: 'Working on step 1...', taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100);

    // Send first message mid-stream
    const chatInput = sessionComposer(page);
    await chatInput.fill('First mid-stream message');
    await page.locator('.session-panel-input .chat-send-btn-icon').click();
    await page.waitForTimeout(200);

    // More streaming
    await injectEvent(page, 'session:text-delta', {
      sessionId: SESSION_ID, delta: ' Now step 2...', taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100);

    // Send second message mid-stream
    await chatInput.fill('Second mid-stream message');
    await page.locator('.session-panel-input .chat-send-btn-icon').click();
    await page.waitForTimeout(200);

    // Deliver both
    await injectEvent(page, 'session:messages-delivered', {
      sessionId: SESSION_ID, count: 2,
    });
    land(2);
    await page.waitForTimeout(100);

    // Verify both messages visible during streaming (a person's message in
    // the live turn is a row of its own, beside the turn's panels)
    const panel = page.locator('.session-history');
    await expect(panel.getByText('First mid-stream message')).toBeVisible();
    await expect(panel.getByText('Second mid-stream message')).toBeVisible();

    // Turn completes
    land(1);
    await injectEvent(page, 'session:result', {
      sessionId: SESSION_ID, result: 'Done.', isError: false, taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100);

    await injectEvent(page, 'session:batch-completed', {
      sessionId: SESSION_ID, count: 2,
    });
    await page.waitForTimeout(2000);

    // BOTH messages must survive — and each exactly once (persisted, not duplicated).
    const history = page.locator('.session-history');
    const fullText = await history.textContent();
    expect(fullText).toContain('First mid-stream message');
    expect(fullText).toContain('Second mid-stream message');
    expect((fullText?.match(/First mid-stream message/g) || []).length, 'first msg appears once').toBe(1);
    expect((fullText?.match(/Second mid-stream message/g) || []).length, 'second msg appears once').toBe(1);
  });

  test('mid-stream message appears BEFORE assistant final response (position, not just survival)', async ({ page }) => {
    // This test reproduces the "messages move to bottom" bug:
    // User sends a message mid-stream → it appears correctly during streaming →
    // after the turn ends, the message jumps to BELOW the assistant's final response.
    //
    // The fix has two parts:
    // 1. Data layer: parseSessionMessages includes queue-operation entries as user messages
    //    at their correct chronological position in the JSONL
    // 2. UI layer: committed messages stay in the timeline (not a separate section)
    //
    // This test verifies the DATA LAYER fix: after history re-fetch, the persisted
    // messages include the user's mid-stream message at the correct position (before
    // the assistant's final response), and the DOM renders them in that order.

    // Initial history: just the opening exchange (cursor 2).
    const baseMessages: HistoryRow[] = [
      { role: 'user', text: 'Read 3 files with 5s sleep', timestamp: '2026-01-01T00:00:00.000Z' },
      { role: 'assistant', text: 'Starting file reads.', timestamp: '2026-01-01T00:00:01.000Z',
        tools: [{ name: 'Read', input: { file: 'f1.ts' } }] },
    ];

    // The turn's DELTA (messages after cursor 2) includes the user's mid-stream
    // message at the CORRECT position (between assistant segments) — this simulates
    // what parseSessionMessages produces from queue-operation entries.
    const turnDelta: TurnRow[] = [
      // Assistant segment 2 (more work)
      { role: 'assistant', text: 'File 2 read.',
        tools: [{ name: 'Read', input: { file: 'f2.ts' } }] },
      // User's FIFO-injected mid-stream message — CORRECTLY positioned via queue-operation parsing
      { role: 'user', text: 'check test files too' },
      // Assistant's final response (AFTER the user's mid-stream message)
      { role: 'assistant', text: 'Stopping. Got your messages.' },
    ];

    // Honor `since` like the real server (rows after N) — see the first test.
    const land = await mockRunningSession(page, baseMessages, turnDelta);

    await page.goto(`/sessions?id=${SESSION_ID}`);
    await page.waitForLoadState('networkidle');
    await waitForWs(page);
    await page.waitForSelector('.session-msg', { timeout: 5000 });

    // ── Step 1: Simulate streaming ──
    await injectEvent(page, 'session:text-delta', {
      sessionId: SESSION_ID, delta: 'Reading file 2...', taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100);

    await injectEvent(page, 'session:tool-use', {
      sessionId: SESSION_ID, toolName: 'Read', toolUseId: 'tool_002',
      input: { file: 'f2.ts' }, taskId: 'pw-task-001',
    });
    await page.waitForTimeout(50);

    await injectEvent(page, 'session:tool-result', {
      sessionId: SESSION_ID, toolUseId: 'tool_002',
      result: 'contents of f2.ts', taskId: 'pw-task-001',
    });
    land(1); // assistant segment 2
    await page.waitForTimeout(50);

    // ── Step 2: User sends mid-stream message ──
    const chatInput = sessionComposer(page);
    await chatInput.fill('check test files too');
    await page.locator('.session-panel-input .chat-send-btn-icon').click();
    await page.waitForTimeout(200);

    await injectEvent(page, 'session:messages-delivered', {
      sessionId: SESSION_ID, count: 1,
    });
    land(1);
    await page.waitForTimeout(100);

    // More streaming after the user's message
    await injectEvent(page, 'session:text-delta', {
      sessionId: SESSION_ID, delta: 'Stopping. Got your messages.', taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100);

    // ── Step 3: Turn completes ──
    land(1);
    await injectEvent(page, 'session:result', {
      sessionId: SESSION_ID, result: 'Stopping.', isError: false, taskId: 'pw-task-001',
    });
    await page.waitForTimeout(100);

    await injectEvent(page, 'session:batch-completed', {
      sessionId: SESSION_ID, count: 1,
    });

    // Wait for history re-fetch + layout effects
    await page.waitForTimeout(2000);

    await page.screenshot({ path: 'test-results/mid-stream-position-after.png' });

    // ── Step 4: THE CRITICAL POSITION ASSERTION ──
    // Get all visible message texts in DOM order.
    // The user's "check test files too" MUST appear BEFORE "Stopping. Got your messages."
    const sessionHistory = page.locator('.session-history');
    const fullText = await sessionHistory.textContent() ?? '';

    // Both messages must exist
    expect(fullText).toContain('check test files too');
    expect(fullText).toContain('Stopping. Got your messages.');

    // Position check: user's mid-stream message must come BEFORE assistant's final response
    const userMsgIndex = fullText.indexOf('check test files too');
    const assistantFinalIndex = fullText.indexOf('Stopping. Got your messages.');
    expect(userMsgIndex).toBeGreaterThan(-1);
    expect(assistantFinalIndex).toBeGreaterThan(-1);
    expect(userMsgIndex).toBeLessThan(assistantFinalIndex);
  });
});
