/**
 * Playwright tests for RICH-BLOCK STREAMING — assistant text that carries raw
 * HTML is rendered natively, split into frozen chunks plus one growing tail
 * (web/src/utils/rich-blocks.ts + web/src/components/chat/RichBlocks.tsx).
 *
 * The regression this exists for: streaming used to re-set the WHOLE message's
 * innerHTML on every delta, so a CSS-only widget the user had just clicked reset
 * ~6 times a second and was unusable while the model kept talking. A completed
 * chunk must therefore keep its DOM NODES (not just its text) for the rest of the
 * stream — that is what test 1 measures, with a marker written onto the live node.
 *
 * Also pinned here, because each is a way model markup could damage the app:
 *   2. a reply's `<style>` may not restyle the console (every rule is rewritten
 *      under the message's own `[data-rblk]`).
 *   3. a ```html-app fence renders a placeholder while incomplete and a
 *      sandbox="allow-scripts" iframe island once closed — never innerHTML, and
 *      never allow-same-origin (which would undo the sandbox).
 *   4. the composer's output-mode pill PATCHes `output_mode` on the session.
 *   5. a `<style>` written FIRST (the order a model writes most naturally) both
 *      survives the sanitizer AND styles markup that lands in a LATER chunk of the
 *      same message. Two fixes meet here: `FORCE_BODY: true` in markdown.ts, which
 *      stops the HTML parser from putting a leading `<style>` into `<head>` where
 *      DOMPurify then dropped it, and a MESSAGE-level scope id, since the style and
 *      the markup it styles are separated by a blank line, i.e. a chunk boundary.
 *   6. angle brackets that are prose (a `<https://…>` autolink) do not count as an
 *      open element — the old depth counter never closed one, which silently
 *      disabled freezing for everything after it in the reply.
 *   7. a model's own formatting habits inside `<style>` — a blank line between
 *      sections, a comment line above `@keyframes` — do not silently delete the
 *      CSS. Only the real DOM can prove an animation lives, so this one reads
 *      computed styles and the CSSOM rather than the rendered string.
 *
 * Harness is the one from single-timeline-fault-injection.spec.ts: the app's own
 * /ws socket is captured in an init script and events are dispatched into it, so
 * the whole client pipeline (useSessionStream → 150ms coalesced flush →
 * StreamingTextBlock → RichMarkdown) runs for real against injected deltas.
 */
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const SESSION_ID = 'pw-rich-html';
const TASK_ID = 'pw-task-rich-html';
const MSG_ID = 'msg-rich-1';
const SHOT_DIR = '/tmp/rich-html-e2e';

// ── Helpers (same harness as single-timeline-fault-injection.spec.ts) ──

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

async function waitForWs(page: Page) {
  await page.waitForFunction(() => {
    const ws = (window as any).__capturedWs as WebSocket | undefined;
    return ws && ws.readyState === WebSocket.OPEN;
  }, null, { timeout: 30_000 });
}

/**
 * Session record mock. Stateful on purpose: the output-mode test PATCHes the
 * record, and a later GET that answered with the pre-PATCH value would look like
 * the optimistic update being reverted.
 */
function mockSessionDetail(page: Page, opts?: { onPatch?: (body: Record<string, unknown>) => void }) {
  const record: Record<string, unknown> = {
    claudeSessionId: SESSION_ID,
    taskId: TASK_ID,
    project: 'Walnut',
    process_status: 'running',
    mode: 'bypass',
    startedAt: '2026-01-01T00:00:00.000Z',
    lastActiveAt: new Date().toISOString(),
    messageCount: 2,
    title: 'Rich HTML streaming session',
  };
  return page.route(`**/api/sessions/${SESSION_ID}`, async (route, request) => {
    if (request.url().includes('/history')) return route.fallback();
    if (request.method() === 'PATCH') {
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      opts?.onPatch?.(body);
      Object.assign(record, body);
      return route.fulfill({ json: { session: { ...record } } });
    }
    await route.fulfill({ json: { session: { ...record } } });
  });
}

const base = [
  { role: 'user', text: 'Show me the rollout wizard', timestamp: '2026-01-01T00:00:00.000Z' },
  { role: 'assistant', text: 'Sure.', timestamp: '2026-01-01T00:00:01.000Z' },
];

/**
 * History NEVER grows in these tests. A persisted twin would absorb the
 * streaming block and legitimately rebuild its DOM (a fresh render of the
 * archived row) — which is not what "state survives STREAMING" means.
 */
function mockFrozenHistory(page: Page) {
  return page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => {
    const since = new URL(route.request().url()).searchParams.get('since');
    if (since !== null) return route.fulfill({ json: { messages: [], cursor: base.length, delta: true } });
    return route.fulfill({ json: { messages: base, cursor: base.length, delta: false } });
  });
}

async function openSession(page: Page) {
  // Enter through a real deep-link click, then let the SPA open the home column.
  const origin = test.info().project.use.baseURL;
  await page.setContent(`<a href="${origin}/sessions?id=${SESSION_ID}">Open session</a>`);
  await page.getByRole('link', { name: 'Open session', exact: true }).click();
  await page.waitForLoadState('networkidle');
  await waitForWs(page);
  await page.waitForSelector('.session-msg', { timeout: 15000 });
}

/** Stream `text` as ~`size`-char text-deltas, exactly like the provider does. */
async function streamDeltas(page: Page, text: string, size = 40) {
  for (let i = 0; i < text.length; i += size) {
    await injectEvent(page, 'session:text-delta', {
      sessionId: SESSION_ID, taskId: TASK_ID, msgId: MSG_ID, delta: text.slice(i, i + size),
    });
  }
}

/** `data-rblk` of the MESSAGE wrapper that owns `selector`, or null. */
function scopeIdOf(page: Page, selector: string) {
  return page.evaluate(
    (sel) => document.querySelector(sel)?.closest('[data-rblk]')?.getAttribute('data-rblk') ?? null,
    selector,
  );
}

test.beforeEach(async ({ page }) => {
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
            let intercepted = false;
            try {
              const parsed = JSON.parse(data as string);
              if (parsed.type === 'req' && parsed.method === 'session:stream-subscribe') {
                intercepted = true;
                setTimeout(() => {
                  this.dispatchEvent(new MessageEvent('message', {
                    data: JSON.stringify({ type: 'res', id: parsed.id, ok: true, payload: { blocks: [], isStreaming: false } }),
                  }));
                }, 10);
              }
            } catch { /* non-JSON */ }
            if (!intercepted) origSend(data);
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
});

// ── The widget under test ────────────────────────────────────────────────────

/**
 * A compact CSS-only radio stepper: three radios (hidden), labels as "next"
 * buttons, `:checked ~ sibling` rules revealing one step at a time. No blank
 * lines (one HTML block, so ONE chunk) and every line flush-left (4+ leading
 * spaces after a blank line would read as an indented code block).
 *
 * The `<style>` sits INSIDE `.wz` here only because that keeps the whole widget in
 * ONE chunk, which is what tests 1 and 6 are about. The style-first shape is
 * covered separately by test 5.
 */
const STEPPER = [
  '<div class="wz">',
  '<style>',
  '.wz-step { display: none; }',
  '.wz input[type="radio"] { display: none; }',
  '#wz-s1:checked ~ .wz-steps .wz-step-1 { display: block; }',
  '#wz-s2:checked ~ .wz-steps .wz-step-2 { display: block; }',
  '#wz-s3:checked ~ .wz-steps .wz-step-3 { display: block; }',
  '.wz-btn { display: inline-block; padding: 4px 10px; border: 1px solid #888; border-radius: 6px; cursor: pointer; }',
  '</style>',
  '<input type="radio" name="wz" id="wz-s1" checked>',
  '<input type="radio" name="wz" id="wz-s2">',
  '<input type="radio" name="wz" id="wz-s3">',
  '<div class="wz-steps">',
  '<div class="wz-step wz-step-1">STEP ONE pick a region <label class="wz-btn" for="wz-s2">Next capacity</label></div>',
  '<div class="wz-step wz-step-2">STEP TWO choose capacity <label class="wz-btn" for="wz-s3">Next review</label></div>',
  '<div class="wz-step wz-step-3">STEP THREE review and apply</div>',
  '</div>',
  '</div>',
].join('\n');

test.describe('Rich HTML streaming', () => {
  test('1. a frozen chunk keeps its DOM and its widget state while the tail keeps streaming', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);
    const history = page.locator('.session-history');

    // Stepper closes, then the blank line + the first prose line — which is what
    // turns the stepper into a STABLE (frozen) chunk — then a bit more prose.
    await streamDeltas(page, `${STEPPER}\n\nMore analysis is streaming right now`);
    await streamDeltas(page, ', and the wizard above must keep whatever the user clicked.');

    // Rendered as many blocks, not one: the stepper is its own chunk.
    await expect(page.locator('.session-history .rich-blocks').first()).toBeVisible();
    await expect(page.locator('.session-history .wnm-wz-step-1')).toBeVisible();
    await expect(page.locator('.session-history .wnm-wz-step-2')).toBeHidden();
    // Polled, not a bare count(): text deltas are coalesced on a 150ms timer, so
    // under machine load the second chunk lands after the first assertions pass.
    // (Measured 2026-09-01 at load 30: this line alone failed ~1 run in 3 while
    // every auto-retrying assertion around it passed.)
    await expect.poll(
      () => page.locator('.session-history .rich-blocks .rich-chunk').count(),
      { timeout: 15_000 },
    ).toBeGreaterThanOrEqual(2);
    const scopeId = await scopeIdOf(page, '.wnm-wz');
    expect(scopeId).toBeTruthy();

    // Mark the LIVE node. An innerHTML rewrite rebuilds it and drops the marker,
    // so this distinguishes "React skipped the write" from "it happened to
    // re-render the same checked state".
    await page.evaluate(() => {
      (document.querySelector('.wnm-wz') as HTMLElement).dataset.pwMarker = 'kept';
    });

    // The user drives the widget mid-stream: label click checks the hidden radio.
    await page.locator('.session-history label[for="wnm-wz-s2"]').click();
    await expect(page.locator('.session-history .wnm-wz-step-2')).toBeVisible();
    await expect(page.locator('.session-history .wnm-wz-step-1')).toBeHidden();

    mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: `${SHOT_DIR}/step2-during-stream.png` });

    // …and the model keeps talking: five more prose deltas.
    const later = [
      ' The capacity check compared three regions',
      ' and picked the cheapest one that still had',
      ' headroom for the next two quarters.',
      ' Nothing else needs to change before apply.',
      ' TAIL-SENTINEL-OK',
    ];
    for (const delta of later) {
      await injectEvent(page, 'session:text-delta', { sessionId: SESSION_ID, taskId: TASK_ID, msgId: MSG_ID, delta });
    }
    // Proof the stream really kept rendering (so the assertions below are not a
    // frozen-display false pass).
    await expect(history).toContainText('TAIL-SENTINEL-OK');

    // THE REGRESSION: state and node identity both survived.
    await expect(page.locator('.session-history .wnm-wz-step-2')).toBeVisible();
    await expect(page.locator('.session-history .wnm-wz-step-1')).toBeHidden();
    expect(await scopeIdOf(page, '.wnm-wz')).toBe(scopeId);
    expect(await page.evaluate(() => (document.querySelector('.wnm-wz') as HTMLElement | null)?.dataset.pwMarker))
      .toBe('kept');

    // Turn end must not disturb it either.
    await injectEvent(page, 'session:result', { sessionId: SESSION_ID, result: 'done', isError: false });
    await expect(page.locator('.session-history .wnm-wz-step-2')).toBeVisible();
    await expect(page.locator('.session-history .wnm-wz-step-1')).toBeHidden();
    await expect(page.locator('body')).not.toContainText('Something went wrong rendering the page.');
  });

  test('2. a reply\'s <style> cannot restyle the app — every rule is scoped to its message', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);

    // The hostile case: two page-author rules that would blank the console — one
    // global (`body`), one aimed at a REAL app class. (Placement is not the point
    // here; test 5 covers the style-first shape.)
    await streamDeltas(
      page,
      '<div>styled block</div>\n<style>body{display:none!important}\n.chat-input-textarea{display:none!important}</style>\n\nand some prose after it.',
    );
    // `toBeAttached`, not `toBeVisible`: a `body{display:none}` rule is remapped to
    // the scope element itself (that is what "the page" means for a confined block),
    // and the scope element is now the MESSAGE wrapper — so the reply hides ITSELF.
    // Which is exactly the intended blast radius: this one message, nothing else.
    await expect(page.locator('.session-history .rich-blocks').first()).toBeAttached();
    await expect(page.locator('.session-history style')).toHaveCount(1);

    // The app is alive: composer visible, body not hidden.
    await expect(page.locator('.chat-input-textarea').first()).toBeVisible();
    expect(await page.evaluate(() => getComputedStyle(document.body).display)).not.toBe('none');
    expect(await page.evaluate(() => document.body.getBoundingClientRect().height)).toBeGreaterThan(0);
    // The rest of the page still paints: a sibling message is untouched.
    await expect(page.locator('.session-history').getByText('Show me the rollout wizard')).toBeVisible();

    // …because every selector was rewritten under the message's own attribute.
    const styleTexts = await page.locator('.session-history style').evaluateAll(
      (nodes) => nodes.map((n) => n.textContent ?? ''),
    );
    expect(styleTexts.length).toBeGreaterThan(0);
    for (const css of styleTexts) {
      expect(css, 'a model <style> reached the DOM unscoped').toContain('[data-rblk=');
      // EVERY rule, not just the first: one unprefixed selector is app-wide.
      const selectors = css.split('}').map((rule) => rule.split('{')[0].trim()).filter(Boolean);
      expect(selectors.length).toBeGreaterThanOrEqual(2);
      for (const sel of selectors) {
        expect(sel, `selector escaped its message: ${sel}`).toMatch(/^\[data-rblk="[A-Za-z0-9_-]+"\]/);
      }
    }
  });

  test('3. an html-app fence is a script-free preview while incomplete, then a sandboxed island', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);

    const fenceBody = [
      '<div id="app">counting…</div>',
      '<script>document.getElementById("app").textContent = "island ready";</script>',
    ].join('\n');

    // Prose, blank line, then the fence — so the fence is a chunk of its own.
    await streamDeltas(page, `Here is a widget:\n\n\`\`\`html-app\n${fenceBody}`);

    // Unclosed: its markup is drawn in the preview, its script has not run, and
    // no island is mounted (rich-island-live.spec.ts covers the preview in depth).
    const preview = page.frameLocator('.session-history [data-testid="rich-app-live"] iframe');
    await expect(preview.locator('#app')).toHaveText('counting…');
    expect(await page.locator('.session-history iframe.rich-island').count()).toBe(0);

    // Closing fence + a following prose line.
    await streamDeltas(page, '\n```\n\nDone building the widget.');

    const island = page.locator('.session-history iframe.rich-island');
    await expect(island).toHaveCount(1);
    await expect(page.locator('.session-history [data-testid="rich-app-live"]')).toHaveCount(0, { timeout: 5000 });
    await expect(page.locator('.session-history .rich-app-building')).toHaveCount(0);

    // allow-scripts and NOTHING else: with allow-same-origin the frame could
    // reach the app's DOM/storage and remove its own sandbox.
    expect(await island.getAttribute('sandbox')).toBe('allow-scripts');
    const srcdoc = (await island.getAttribute('srcdoc')) ?? '';
    expect(srcdoc).toContain('<div id="app">counting…</div>');
    expect(srcdoc).toContain('island ready');

    // The frame carries its own CSP: the sandbox denies same-origin access, this
    // denies the NETWORK, so a model script cannot beacon out of the user's machine.
    expect(srcdoc).toMatch(/http-equiv="Content-Security-Policy"/i);
    expect(srcdoc).toContain("default-src 'none'");
    // …and the script still RUNS under it (a CSP that killed every island would
    // otherwise fail silently — the frame would just render its initial markup).
    await expect(page.frameLocator('iframe.rich-island').locator('#app')).toHaveText('island ready');
  });

  test('4. the output-mode pill shows the EFFECTIVE mode and PATCHes an explicit override', async ({ page }) => {
    const patches: Record<string, unknown>[] = [];
    await mockFrozenHistory(page);
    await mockSessionDetail(page, { onPatch: (body) => patches.push(body) });
    // Serve the real config minus `session.output_mode`, so "unset ⇒ rich" is what
    // is under test here. Test 9 writes that same key on the shared fixture server
    // and these two run in parallel, which would otherwise make this flake.
    // (`/api/config` answers an ENVELOPE — `{ config, processNice, … }` — so the
    // key lives at `config.session.output_mode`, not at the top level.)
    const envelope = await page.request.get('/api/config').then((r) => r.json());
    expect(envelope.config, '/api/config no longer returns a { config } envelope').toBeTruthy();
    await page.route('**/api/config', async (route, request) => {
      if (request.method() !== 'GET') return route.fallback();
      const body = { ...envelope, config: { ...envelope.config, session: { ...(envelope.config.session ?? {}) } } };
      delete body.config.session.output_mode;
      await route.fulfill({ json: body });
    });
    await openSession(page);

    const add = page.locator('.main-page-session-column .session-panel-input .chat-plus-btn').first();
    await add.click();
    const pill = page.locator('.main-page-session-column .session-panel-input [data-add-control="output"]').first();
    await expect(pill).toBeVisible();
    // This record has NO output_mode, so the pill shows the configured default —
    // and the shipped default is rich (config.session.output_mode unset ⇒
    // DEFAULT_SESSION_OUTPUT_MODE). It used to read 'MD' because the pill treated
    // "unset" as markdown, which hid the default from the user entirely.
    await expect(pill).toContainText('Rich');

    await pill.click();
    await expect.poll(() => patches.length, { timeout: 5000 }).toBeGreaterThan(0);

    await add.click();
    await expect(pill).toContainText('Markdown');
    await expect.poll(() => patches.length, { timeout: 5000 }).toBeGreaterThan(0);
    expect(patches.at(-1)).toMatchObject({ output_mode: 'markdown' });

    // …and back: the record's OWN value must now win over the config default, so
    // the label follows the explicit override rather than snapping back.
    await pill.click();

    await add.click();
    await expect(pill).toContainText('Rich');
    await expect.poll(() => patches.length, { timeout: 5000 }).toBeGreaterThan(1);
    expect(patches.at(-1)).toMatchObject({ output_mode: 'rich' });
  });

  /**
   * The shape a model writes most naturally — "here is the CSS, here is the
   * markup" — and the one that used to be broken twice over:
   *
   *  · the sanitizer DROPPED a leading `<style>`. DOMPurify parses via
   *    `DOMParser.parseFromString(html, 'text/html')`, whose "before head"
   *    insertion mode puts a leading `<style>` into `<head>`; DOMPurify then
   *    returns `body` only, so the element was gone, content included (`style` is
   *    in its DEFAULT_FORBID_CONTENTS). `FORCE_BODY: true` fixes it. Measured with
   *    dompurify 3.3.1 in a real DOM: `<style>…</style><div>x</div>` loses the
   *    style without the flag and keeps it with, while `<script>`, `<form>`,
   *    `action` and `formaction` are stripped either way.
   *  · the scope was per CHUNK. A blank line between the style and the markup IS a
   *    chunk boundary, so the rule was confined to a `data-rblk` the styled element
   *    was not under and could never match. The scope is now per MESSAGE.
   *
   * Hence the blank line below: it is the exact separation that broke this.
   */
  test('5. a leading <style> survives, is scoped, and styles a LATER chunk of the same message', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);

    await streamDeltas(
      page,
      '<style>\n.led { color: rgb(1, 2, 3); }\n</style>\n\n<div class="led">tinted</div>\n\ntrailing prose.',
    );

    // The style and the markup really are separate chunks (otherwise this would
    // pass for the wrong reason).
    await expect(page.locator('.session-history .wnm-led')).toBeVisible();
    expect(await page.locator('.session-history .rich-blocks .rich-chunk').count())
      .toBeGreaterThanOrEqual(2);
    const sameChunk = await page.evaluate(() => {
      const style = document.querySelector('.session-history .rich-blocks style');
      const led = document.querySelector('.session-history .wnm-led');
      return style?.closest('.rich-chunk') === led?.closest('.rich-chunk');
    });
    expect(sameChunk, 'style and markup landed in the SAME chunk — the cross-chunk case is not covered')
      .toBe(false);

    // It reached the DOM, it is scoped, and the rule APPLIES across the boundary.
    const css = await page.locator('.session-history style').first().textContent();
    expect(css ?? '').toContain('[data-rblk=');
    await expect(page.locator('.session-history .wnm-led')).toHaveCSS('color', 'rgb(1, 2, 3)');
  });

  test('6. an autolink in prose does not stop a later widget from freezing', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);

    // `<https://…>` used to read as an element that opened a depth level and never
    // closed, so EVERY later blank line saw depth > 0 and nothing after it froze —
    // the widget below reset on every delta for the rest of the reply.
    await streamDeltas(page, `See <https://example.com/x> for the plan.\n\n${STEPPER}\n\nAnalysis continues`);

    // Wait for the coalesced flush before counting anything.
    await expect(page.locator('.session-history .wnm-wz-step-1')).toBeVisible();
    const chunks = page.locator('.session-history .rich-blocks .rich-chunk');
    await expect.poll(() => chunks.count(), { timeout: 5000 }).toBeGreaterThanOrEqual(3); // prose · stepper · tail

    await page.evaluate(() => {
      (document.querySelector('.wnm-wz') as HTMLElement).dataset.pwMarker = 'kept';
    });
    await page.locator('.session-history label[for="wnm-wz-s2"]').click();
    await expect(page.locator('.session-history .wnm-wz-step-2')).toBeVisible();

    for (const delta of [' one', ' two', ' three', ' four', ' AUTOLINK-TAIL-OK']) {
      await injectEvent(page, 'session:text-delta', { sessionId: SESSION_ID, taskId: TASK_ID, msgId: MSG_ID, delta });
    }
    await expect(page.locator('.session-history')).toContainText('AUTOLINK-TAIL-OK');

    await expect(page.locator('.session-history .wnm-wz-step-2')).toBeVisible();
    await expect(page.locator('.session-history .wnm-wz-step-1')).toBeHidden();
    expect(await page.evaluate(() => (document.querySelector('.wnm-wz') as HTMLElement | null)?.dataset.pwMarker))
      .toBe('kept');
  });

  /**
   * The two ways a model's own formatting habits used to silently kill its CSS.
   * Both were invisible: the widget still rendered, just unstyled and frozen.
   *
   *  · a BLANK LINE inside `<style>` (models put one between sections). CommonMark
   *    ends a raw-HTML block at the first blank line, so marked stopped passing the
   *    text through and markdown-parsed the rest of the stylesheet into `<p>`/`<br>`
   *    INSIDE the element's rawtext — every rule after the gap was lost.
   *    collapseRawtextBlankLines strips those blank lines before rendering.
   *  · a COMMENT line above an at-rule, the way a model labels its animation
   *    section. The comment was folded into the rule prelude, which made the
   *    @keyframes a QUALIFIED rule with an invalid selector — the browser dropped
   *    it — and masked the leading `@`, so the keyframes-rename pass never ran
   *    either and every `animation:` reference pointed at a name nothing defined.
   *
   * Only the real DOM can prove the animation LIVES, hence the three assertions:
   * a post-gap layout rule actually computes (`display: flex`), the computed
   * `animation-name` is the SCOPED name, and a CSSKeyframesRule by that exact name
   * is in the stylesheet. The last one is the honest one: `animation-name` computes
   * to whatever identifier was declared whether or not any keyframes exist.
   */
  test('7. a blank line and a comment before @keyframes do not kill the CSS', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);

    const ANIM = [
      '<div class="anim-demo">',
      '<style>',
      '.anim-demo { border: 1px solid #ccc; padding: 4px; }',
      '.anim-demo .pipe { width: 40px; height: 12px; background-size: 40px 12px; }',
      '', // ← the raw-HTML-block terminator
      '/* 1. the flow loop */', // ← the at-rule masker
      '@keyframes ad-flow { from { background-position: 0 0; } to { background-position: 40px 0; } }',
      '.anim-demo .row { display: flex; gap: 6px; }',
      '.anim-demo .pipe { animation: ad-flow 1s linear infinite; }',
      '</style>',
      '<div class="row"><span class="pipe"></span><span class="tag">flowing</span></div>',
      '</div>',
    ].join('\n');

    await streamDeltas(page, `${ANIM}\n\nThat is the pipeline animation.`);

    await expect(page.locator('.session-history .wnm-anim-demo .wnm-row')).toBeVisible();
    const scopeId = await scopeIdOf(page, '.wnm-anim-demo');
    expect(scopeId).toBeTruthy();

    // (a) a rule that lives AFTER the blank line actually computes.
    await expect(page.locator('.session-history .wnm-anim-demo .wnm-row')).toHaveCSS('display', 'flex');

    // (b) the animation reference survived, renamed under this message's scope.
    const pipe = page.locator('.session-history .wnm-anim-demo .wnm-pipe');
    await expect.poll(
      () => pipe.evaluate((el) => getComputedStyle(el).animationName),
      { timeout: 5000 },
    ).toBe(`ad-flow-${scopeId}`);

    // (c) …and the @keyframes it points at really parsed. Without this the name
    // above could be a dangling identifier and the element would sit still.
    const keyframeNames = await page.evaluate(() => {
      const names: string[] = [];
      for (const el of document.querySelectorAll('.session-history .rich-blocks style')) {
        const sheet = (el as HTMLStyleElement).sheet;
        if (!sheet) continue;
        for (const rule of Array.from(sheet.cssRules)) {
          if (rule instanceof CSSKeyframesRule) names.push(rule.name);
        }
      }
      return names;
    });
    expect(keyframeNames, 'the @keyframes was dropped — the animation cannot run')
      .toContain(`ad-flow-${scopeId}`);

    // The comment rode through in place rather than becoming part of a selector.
    const css = await page.locator('.session-history .rich-blocks style').first().textContent();
    expect(css ?? '').toContain('/* 1. the flow loop */');
    expect(css ?? '').not.toMatch(/\[data-rblk="[^"]+"\]\s*\/\*/);

    mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: `${SHOT_DIR}/anim-demo-styled.png` });
  });

  /**
   * The rich path is for MODEL output. A person's own text goes through plain
   * markdown, and this is not a style preference — the reported bug was a live
   * "⚙︎ building interactive block…" placeholder sitting inside the user's own
   * bubble, because they had quoted an ```html-app fence back at the model. Two
   * ways that is wrong: the user's bubble mounts a widget they never asked for,
   * and anything they paste off a web page renders as DOM instead of as the text
   * they can see they pasted.
   *
   * The assistant half is the control. Without it a renderer that had simply
   * stopped mounting islands at all would pass.
   */
  test('8. a user message is never a rich block — the same markup in a reply is', async ({ page }) => {
    const QUOTED = [
      'why did this render? I pasted:',
      '',
      '```html-app',
      '<div id="q">quoted</div>',
      '<script>document.getElementById("q").textContent = "ran";</script>',
      '```',
      '',
      '<div class="pasted-card">and a raw div</div>',
    ].join('\n');

    await page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => {
      const since = new URL(route.request().url()).searchParams.get('since');
      const messages = [
        { role: 'user', text: QUOTED, timestamp: '2026-01-01T00:00:00.000Z' },
        { role: 'assistant', text: QUOTED, timestamp: '2026-01-01T00:00:01.000Z' },
      ];
      if (since !== null) return route.fulfill({ json: { messages: [], cursor: messages.length, delta: true } });
      return route.fulfill({ json: { messages, cursor: messages.length, delta: false } });
    });
    await mockSessionDetail(page);
    await openSession(page);

    const userMsg = page.locator('.session-msg-user').first();
    const assistantMsg = page.locator('.session-msg-assistant').first();
    await expect(userMsg).toContainText('why did this render?');

    // The reply mounts the island — so the renderer is working.
    await expect(assistantMsg.locator('iframe.rich-island')).toHaveCount(1);
    await expect(assistantMsg.locator('.rich-blocks')).toHaveCount(1);

    // The user's own bubble: no island, no placeholder, no rich wrapper at all.
    expect(await userMsg.locator('iframe.rich-island').count()).toBe(0);
    expect(await userMsg.locator('.rich-app-building').count()).toBe(0);
    expect(await userMsg.locator('.rich-blocks').count()).toBe(0);

    // The fence is READABLE instead — the text they can see they pasted.
    await expect(userMsg).toContainText('<div id="q">quoted</div>');

    // Deliberately NOT asserted: that a bare `<div>` in a user message stays
    // escaped. Plain markdown passes raw HTML through, which is how user messages
    // have always rendered here, and it is contained (no `allowStyle`, so no
    // `<style>`; DOMPurify still drops `<script>`). The gate is about the rich
    // MACHINERY — islands, placeholders, scoped CSS, freezing — not about
    // re-escaping markdown for one role.
  });

  /**
   * Rich is the shipped default, so the only way a user can get plain markdown
   * for every new session is this control. It writes `config.session.output_mode`,
   * which is also the value the pill falls back to (test 4), so a select that
   * looked right but saved nothing would silently pin everyone to rich.
   *
   * Real config, real save, real reload: the point is that it PERSISTS.
   */
  test('9. Settings carries the default output mode, and saving it sticks', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    const settingsLink = page.locator('.sidebar a[href^="/settings"]').first();
    await expect(settingsLink).toBeVisible({ timeout: 30_000 });
    await settingsLink.click();
    const nav = page.getByTestId('settings-nav-sessions');
    await expect(nav).toBeVisible({ timeout: 15_000 });
    await nav.click();

    // A segmented control: one radio per mode, the checked one is the saved value.
    const group = page.locator('#session-output-mode');
    const rich = page.getByTestId('session-output-rich');
    const markdown = page.getByTestId('session-output-markdown');
    await expect(group).toBeVisible({ timeout: 15_000 });
    await expect(rich).toHaveAttribute('aria-checked', 'true');

    await markdown.click();
    await expect.poll(
      async () => (await page.request.get('/api/config').then((r) => r.json()))?.config?.session?.output_mode,
      { timeout: 15_000 },
    ).toBe('markdown');

    // Leave and come back through the real UI: the section re-mounts and re-reads
    // the persisted config. A section that re-defaulted on mount would read
    // 'rich' here (and would then write the config back on every visit).
    await page.locator('.sidebar a[href="/"]').first().click();
    await expect(page.locator('#session-output-mode')).toHaveCount(0);
    await settingsLink.click();
    await nav.click();
    await expect(markdown).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });

    // Leave the fixture as shipped for any later test in this file.
    await rich.click();
    await expect.poll(
      async () => (await page.request.get('/api/config').then((r) => r.json()))?.config?.session?.output_mode,
      { timeout: 15_000 },
    ).toBe('rich');
  });

  /**
   * The reported artifact, reproduced through the real pipeline
   * (inc-1788209680147): a system card landed while the model was one character
   * into an attribute, and the interrupt flush cut the element in half. What the
   * user saw was an empty coloured pill, then `px">…` as visible prose, and the
   * sentence never came back.
   *
   * Two guards, and BOTH are needed. The card is silenced at the provider now, so
   * `commands_changed` should never reach the browser at all — but any card that
   * legitimately interrupts (a tool call, a permission prompt) lands at exactly the
   * same place, so the carry has to hold on its own. This drives the carry directly
   * by injecting the event the browser would have received.
   */
  test('10. a card landing mid-tag does not cut the element in half', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);
    const history = page.locator('.session-history');

    // Stream up to one character into the padding value — where the real one hit.
    await streamDeltas(page, 'Rewriting the plan now:\n\n<div class="carry-card" style="border-left:3px solid #dc2626;padding:8');

    // The card interrupts.
    await injectEvent(page, 'session:system-event', {
      sessionId: SESSION_ID, taskId: TASK_ID, variant: 'info', message: 'commands_changed',
    });
    await expect(history.locator('.session-system-line').first()).toBeVisible({ timeout: 10_000 });

    // …and the model resumes with the rest of the same tag.
    await streamDeltas(page, 'px">every step is now explicit</div>\n\nCARRY-TAIL-OK');
    await expect(history).toContainText('CARRY-TAIL-OK');

    // The element arrived WHOLE: one node, styled, with its text inside it.
    const card = history.locator('.wnm-carry-card');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('every step is now explicit');
    expect(await card.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe('3px');

    // And the two halves of the old artifact are both gone: no leaked attribute
    // text anywhere in the message, and no empty pill above the card.
    await expect(history).not.toContainText('px">');
    expect(await history.locator('.wnm-carry-card:empty').count()).toBe(0);
    await expect(history).toContainText('Rewriting the plan now:');

    mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: `${SHOT_DIR}/carry-across-card.png` });
    await expect(page.locator('body')).not.toContainText('Something went wrong rendering the page.');
  });

  /**
   * A blank line inside a long `<svg>`, which is how a model paragraphs a diagram
   * (reported 2026-09-01, inc-1788285690198). Only the real DOM can prove the fix:
   * the question is whether the second group of children became SVG SHAPES or
   * literal text, and the rendered string alone cannot tell you what the SVG
   * namespace accepted.
   *
   * Both halves of the reported symptom are asserted — every rect drew, and no
   * code block appeared — because the old behaviour produced exactly one of each.
   */
  test('11. a blank line inside an <svg> does not turn its second half into a code block', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);
    const history = page.locator('.session-history');

    const DIAGRAM = [
      'Here is the shape:',
      '',
      '<div style="background:var(--bg-secondary);color:var(--fg);padding:14px">',
      '<svg viewBox="0 0 620 200" style="width:100%;max-width:620px">',
      '  <g font-size="13">',
      '    <rect class="lhs" x="8" y="28" width="190" height="30" fill="#3b3f46"/><text x="20" y="48" fill="#e6e8ea">TODO</text>',
      '    <rect class="lhs" x="8" y="68" width="190" height="30" fill="#1e5c40"/><text x="20" y="88" fill="#d6f2e4">COMPLETE</text>',
      '',
      '    <rect class="rhs" x="430" y="28" width="150" height="30" fill="#3b3f46"/><text x="442" y="48" fill="#e6e8ea">todo</text>',
      '    <rect class="rhs" x="430" y="68" width="150" height="30" fill="#1e5c40"/><text x="442" y="88" fill="#d6f2e4">done</text>',
      '  </g>',
      '</svg>',
      '</div>',
      '',
      'DIAGRAM-TAIL-OK',
    ].join('\n');

    await streamDeltas(page, DIAGRAM);
    await expect(history).toContainText('DIAGRAM-TAIL-OK');

    // BOTH columns are real SVG geometry in the SVG namespace.
    await expect(history.locator('svg rect.wnm-lhs')).toHaveCount(2);
    await expect(history.locator('svg rect.wnm-rhs')).toHaveCount(2);
    expect(await history.locator('svg rect.wnm-rhs').first().evaluate(
      (el) => el.namespaceURI,
    )).toBe('http://www.w3.org/2000/svg');
    // A drawn rect has a box; a rect the parser rejected does not.
    const box = await history.locator('svg rect.wnm-rhs').first().boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(0);

    // The old symptom: the second half arriving as an indented code block.
    expect(await history.locator('.rich-blocks pre, .rich-blocks code').count()).toBe(0);
    await expect(history).not.toContainText('&lt;rect');
    await expect(history).not.toContainText('x="430"');

    mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: `${SHOT_DIR}/svg-blank-line.png` });
    await expect(page.locator('body')).not.toContainText('Something went wrong rendering the page.');
  });

  test('a rescued script stays sandboxed and a fenced script sample stays inert', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);
    const text = '<div class="mixed-island">\n```html\n<script>window.sampleRan=true</script>\n```\n\n    <script>document.body.dataset.widgetReady="yes";</script>\n</div>';
    await streamDeltas(page, text + '\n\nIsland complete.');
    const iframe = page.locator('.session-history iframe.rich-island');
    await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
    expect(await iframe.evaluate((el) => (el as HTMLIFrameElement).contentDocument)).toBeNull();
    const frame = await iframe.elementHandle().then((handle) => handle!.contentFrame());
    await expect.poll(() => frame!.evaluate(() => document.body.dataset.widgetReady)).toBe('yes');
    expect(await frame!.evaluate(() => (window as any).sampleRan)).toBeUndefined();
    await expect(frame!.locator('pre code')).toContainText('<script>window.sampleRan=true</script>');
  });

  test('indented cards stay HTML while streaming and after history reload', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1200, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await mockSessionDetail(page);
    let archived = false;
    const cards = Array.from({ length: 12 }, (_, i) => [
      '    <div class="layout-card" style="flex:1;min-width:190px;border:1px solid var(--border);border-radius:10px;padding:12px">',
      `      <b>Stage ${i + 1}</b><p>Layout card ${i + 1}: nested HTML remains visible.</p>`,
      '    </div>',
    ].join('\n')).join('\n\n    <!-- Next layout card -->\n');
    const widget = `<section class="layout-demo" style="background:var(--bg-secondary);color:var(--fg);padding:16px;border-radius:12px">\n  <h3>Inline layout</h3>\n  <div style="display:flex;flex-wrap:wrap;gap:12px">\n${cards}\n  </div>\n  <details class="layout-details"><summary>More context</summary><p>Interactive content stays open.</p></details>\n</section>`;
    const reply = `${widget}\n\nLAYOUT-TAIL-ONE\n\n\`\`\`html\n<div>Code sample, not a widget</div>\n\`\`\`\n\n<pre class="layout-pre">line one\n\n    line three</pre>\n\nLAYOUT-DONE`;
    await page.route(`**/api/sessions/${SESSION_ID}/history**`, (route) => {
      const messages = archived ? [...base, { role: 'assistant', text: reply, timestamp: new Date().toISOString() }] : base;
      return route.fulfill({ json: { messages, cursor: messages.length, delta: false } });
    });
    await openSession(page);
    const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${SESSION_ID}"]`);
    const history = panel.locator('.session-history');
    await streamDeltas(page, widget + '\n\nLAYOUT-TAIL-ONE');
    await expect(history.locator('.wnm-layout-card')).toHaveCount(12);
    await expect(history.locator('.wnm-layout-card').last()).toBeVisible();
    await expect(history.locator('.wnm-layout-demo pre')).toHaveCount(0);
    await expect(history.locator('.wnm-layout-demo .wnm-layout-card')).toHaveCount(12);
    // The paragraph after the widget is on screen: the widget's chunk is closed and frozen, so
    // the details element clicked below is the one that stays (a render still catching up with
    // the deltas can draw the open tail once more and replace it).
    await expect(history).toContainText('LAYOUT-TAIL-ONE');
    await history.locator('.wnm-layout-details summary').click();
    await expect(history.locator('.wnm-layout-details')).toHaveAttribute('open', '');
    await streamDeltas(page, reply.slice((widget + '\n\nLAYOUT-TAIL-ONE').length));
    await expect(history).toContainText('LAYOUT-DONE');
    await expect(history.locator('.wnm-layout-details')).toHaveAttribute('open', '');
    await expect(history.locator('pre code')).toHaveCount(1);
    await expect(history.locator('.wnm-layout-pre')).toHaveText('line one\n\n    line three');
    archived = true;
    await page.reload();
    // A reload boots the app and reads the history again: a load's time, not a render's.
    await expect(panel.locator('.wnm-layout-card')).toHaveCount(12, { timeout: 30_000 });
    await expect(panel.locator('.wnm-layout-demo pre')).toHaveCount(0);
    await expect(panel.locator('pre code')).toHaveCount(1);
    await expect(panel.locator('.wnm-layout-pre')).toHaveText('line one\n\n    line three');
    await panel.locator('.wnm-layout-demo').scrollIntoViewIfNeeded();
    mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: `${SHOT_DIR}/indented-layout-${testInfo.project.name}.png`, scale: 'css' });
    expect(errors).toEqual([]);
  });

  /**
   * `**加粗句。**下一句` reaches the SCREEN as bold (reported 2026-09-01: four
   * literal asterisks mid-paragraph). The rule and its scope are pinned in
   * tests/web/markdown/cjk-strong.test.ts against the real renderer; this one
   * exists because that tier asserts a STRING, and the claim the user made is
   * about what they see.
   */
  test('12. a bold Chinese clause followed immediately by more text renders bold', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);
    const history = page.locator('.session-history');

    await streamDeltas(page, '**结论先说,便签 15 秒被重写一次。**之前那句是我编的。\n\nBOLD-TAIL-OK');
    // 15s, not the 5s default: deltas coalesce on a 150ms timer and this box runs
    // several agent sessions, so a loaded run needs the headroom (see test 1).
    await expect(history).toContainText('BOLD-TAIL-OK', { timeout: 15_000 });

    const strong = history.locator('strong', { hasText: '便签 15 秒被重写一次' });
    await expect(strong).toHaveCount(1, { timeout: 15_000 });
    expect(await strong.evaluate((el) => getComputedStyle(el).fontWeight)).toMatch(/^(bold|[6-9]\d\d)$/);
    // The literal asterisks the user photographed are gone from the message.
    await expect(history).not.toContainText('**');
    await expect(history).toContainText('之前那句是我编的');
  });

  /**
   * A reply the model wrapped ENTIRELY in one bare `<div>` (reported 2026-09-03).
   * Left in, that single tag made the whole 7KB answer ONE html chunk: nothing
   * froze, every delta re-rendered all of it, the first heading was swallowed into
   * the raw-HTML block, and the result was a 4,092px `contain: layout style paint`
   * block whose code blocks appeared to paint over the headings between them.
   *
   * Asserted on the real screen because the wrapper's cost is structural: the
   * count of paint-contained chunks, and a heading that is an element rather than
   * literal `##` text.
   */
  test('13. a reply wrapped in one bare <div> renders as plain markdown, not one contained block', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);
    const history = page.locator('.session-history');

    await streamDeltas(page, [
      '<div>',
      '',
      '## Stage 5 · verification',
      '',
      '**5a. first request:**',
      '',
      '```',
      'status: OK',
      '```',
      '',
      'Both tables were empty before.',
      '',
      '</div>',
      '',
      'WRAP-TAIL-OK',
    ].join('\n'));
    await expect(history).toContainText('WRAP-TAIL-OK', { timeout: 15_000 });

    // The heading is an ELEMENT: swallowed into the raw-HTML block it rendered as
    // the literal characters `## Stage 5`.
    await expect(history.locator('h2', { hasText: 'Stage 5 · verification' })).toHaveCount(1, { timeout: 15_000 });
    await expect(history).not.toContainText('## Stage 5');
    // Neither tag reaches the screen, as text or as an element.
    await expect(history).not.toContainText('<div>');
    await expect(history).not.toContainText('</div>');
    // …and no paint-contained chunk was built for a reply that carries no markup.
    expect(await history.locator('.rich-html-chunk').count()).toBe(0);
    expect(await history.locator('pre', { hasText: 'status: OK' }).count()).toBe(1);
  });

  /**
   * MIXING, which is what rich mode actually asks for: markdown keeps doing
   * headings, tables, fences and lists, and raw HTML appears only for what
   * markdown cannot express (colour, an inline diagram). Both halves must render
   * as themselves in ONE reply, and the HTML halves must be the only chunks that
   * carry containment.
   *
   * Asserted end to end because the guidance is only worth stating if the
   * renderer honours it: a mixed reply is the common case, not an edge one.
   */
  test('14. markdown and HTML mix in one reply, each rendering as itself', async ({ page }) => {
    await mockFrozenHistory(page);
    await mockSessionDetail(page);
    await openSession(page);
    const history = page.locator('.session-history');

    await streamDeltas(page, [
      '## Rollout check',
      '',
      '| stage | p95 |',
      '|---|---|',
      '| before | 4.2s |',
      '| after | 0.3s |',
      '',
      '<div class="mix-panel" style="background:#fff5f5;color:#7f1d1d;padding:10px">3 checks failed</div>',
      '',
      'Run it again with:',
      '',
      '```bash',
      'npm run verify -- --strict',
      '```',
      '',
      '<svg width="120" height="30"><rect class="mix-bar" x="2" y="2" width="60" height="24" fill="#3b5bdb"></rect></svg>',
      '',
      '- next: fix A',
      '- then: re-run',
      '',
      'MIX-TAIL-OK',
    ].join('\n'));
    await expect(history).toContainText('MIX-TAIL-OK', { timeout: 15_000 });

    // The markdown half stays markdown: real elements, not literal syntax.
    await expect(history.locator('h2', { hasText: 'Rollout check' })).toHaveCount(1, { timeout: 15_000 });
    await expect(history.locator('table td', { hasText: '4.2s' })).toHaveCount(1);
    await expect(history.locator('pre code', { hasText: 'npm run verify' })).toHaveCount(1);
    await expect(history.locator('li', { hasText: 'next: fix A' })).toHaveCount(1);
    for (const literal of ['## Rollout', '| stage |', '```bash', '- next:']) {
      await expect(history).not.toContainText(literal);
    }

    // The HTML half is real DOM, with the colour the model asked for.
    const panel = history.locator('.wnm-mix-panel');
    await expect(panel).toHaveCount(1);
    expect(await panel.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(127, 29, 29)');
    const bar = history.locator('svg rect.wnm-mix-bar');
    await expect(bar).toHaveCount(1);
    expect(await bar.evaluate((el) => el.namespaceURI)).toBe('http://www.w3.org/2000/svg');
    expect((await bar.boundingBox())?.width ?? 0).toBeGreaterThan(0);

    // Containment lands on the HTML chunks ONLY: the markdown blocks must not be
    // dragged into a paint-contained block just because the reply mixes.
    const chunks = history.locator('.rich-blocks > .rich-chunk');
    expect(await chunks.count()).toBeGreaterThanOrEqual(6);
    expect(await history.locator('.rich-html-chunk').count()).toBe(2);
    expect(await history.locator('.rich-html-chunk h2, .rich-html-chunk table, .rich-html-chunk pre').count()).toBe(0);

    mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: `${SHOT_DIR}/mixed-markdown-html.png` });
  });
});
