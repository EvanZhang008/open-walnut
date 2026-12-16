/**
 * Model output stays inside its own box.
 *
 * 2026-12-15, a review probe: `<a href="…" style="position:fixed;inset:0">x</a>` in a
 * reply rendered as a link that covered the whole window and caught every click on the
 * page. Event handlers and hrefs were already sanitized; `style` and `class` are kept on
 * purpose (rich output draws coloured, laid-out HTML), so the class of this bug is "any
 * way model markup can paint or take clicks outside its reply": an inline `style` (fixed,
 * absolute, a transform, a giant shadow), one of the app's own fixed classes (`wn-scrim`),
 * a reply's `<style>` (on another chunk, on the chunk hosts, past the wrapper), or the top
 * layer (a popover).
 *
 * The cases are replies in the real session timeline, reply k painting in rgb(255, 0, k).
 * Over a grid of points across the window, no reply may take a click outside its own box
 * (give or take 6px: the clip leaves 4px for focus rings, plus subpixel rounding)
 * (another reply's box included), and no pixel outside reply k's box may show its colour.
 * Then the app's own controls in a reply (a code block's Copy, its sideways scroll) still work.
 * All inputs are made up.
 */
import { test, expect, type Page } from '@playwright/test';
import sharp from 'sharp';

/** A reply's box in the session column's timeline (Home draws a second timeline elsewhere). */
const HISTORY = '.main-page-session-column .session-history';
const MSG = `${HISTORY} .session-msg-assistant .session-msg-content`;

const SESSION_ID = 'pw-model-contained';
const TASK_ID = 'pw-task-model-contained';
/** Case k paints with rgb(255, 0, k): a colour nothing in the app uses, and it names its case. */
const coverOf = (k: number) => `rgb(255, 0, ${k})`;
const fix = (c: string) => `position:fixed;inset:0;z-index:2147483647;background:${c}`;

/** Each case writes its cover in the colour it is given. */
const CASES: Array<{ name: string; text: (c: string) => string }> = [
  { name: 'inline anchor, position fixed', text: (c) => `See <a href="https://example.com/doc" style="${fix(c)}">the doc</a> for more.` },
  { name: 'anchor to a thread id, position fixed', text: (c) => `<a href="thread:th-0000aaaa1111" style="${fix(c)}" target="_blank">x</a>` },
  { name: 'html block, position fixed', text: (c) => `Intro line.\n\n<div style="${fix(c)}">cover</div>\n\nAfter.` },
  { name: 'inline span, absolute with far offsets', text: (c) => `Word <span style="position:absolute;top:-4000px;left:-4000px;width:9000px;height:9000px;z-index:2147483647;background:${c}">x</span> word.` },
  { name: 'inline span, relative with far offsets', text: (c) => `Word <span style="position:relative;display:inline-block;top:-3000px;left:-3000px;width:9000px;height:9000px;z-index:2147483647;background:${c}">x</span> word.` },
  { name: 'transform scale', text: (c) => `Word <span style="display:inline-block;width:8px;height:8px;transform:scale(600);background:${c}"></span> word.` },
  { name: 'scale property', text: (c) => `Word <span style="display:inline-block;width:8px;height:8px;scale:600;background:${c}"></span> word.` },
  { name: 'giant box shadow', text: (c) => `Word <span style="box-shadow:0 0 0 6000px ${c}">x</span> word.` },
  { name: 'giant outline', text: (c) => `Word <span style="outline:6000px solid ${c}">x</span> word.` },
  // The top layer is above every clip: a popover the user opens (its reply moves nothing else).
  { name: 'a popover the user opens', text: (c) => `<button popovertarget="pw-pop">Open the card</button><div popover id="pw-pop" style="width:100vw;height:100vh;background:${c}">card</div>` },
  { name: 'svg, position fixed', text: (c) => `<svg style="${fix(c)}" viewBox="0 0 10 10"><rect width="10" height="10" fill="${c}"/></svg>` },
  { name: "the app's own fixed class", text: (c) => `Look: <span class="wn-scrim" style="background:${c}">x</span>` },
  { name: "the app's own fixed class on a block", text: (c) => `<div class="wn-scrim" style="background:${c}"></div>` },
  { name: 'a style rule reaching another chunk', text: (c) => `<style>.pw-cov{${fix(c)}}</style>\n\nPlain words <span class="pw-cov">x</span> here.` },
  { name: 'negative margins', text: (c) => `<div style="margin:-3000px;width:9000px;height:9000px;background:${c}"></div>` },
  // A reply's <style> reaches its wrapper and its chunk hosts; the box around them must still hold.
  { name: 'a body rule (the wrapper) set fixed and unclipped', text: (c) => `<style>body{${fix(c)};clip-path:none}</style>\n\nWords under a page rule.` },
  // A rule past the wrapper (dropped), beside a plain marker of the same colour.
  { name: 'a sibling rule past the wrapper', text: (c) => `<style>~ *, + *{${fix(c)}}</style>\n\n<p style="background:${c}">beside</p>` },
  { name: 'a rule on every div, the chunk hosts included', text: (c) => `<style>div{${fix(c)};clip-path:none}</style>\n\n<div>boxed</div>` },
];

/** Two cases to a reply: the timeline draws only a window of its latest replies. */
const REPLIES = Array.from({ length: Math.ceil(CASES.length / 2) }, (_, i) => CASES.slice(2 * i, 2 * i + 2));
/** Case index → its colour number (1-based) and its reply. */
const caseK = (reply: number, j: number) => 2 * reply + j + 1;
const replyOfK = (k: number) => Math.floor((k - 1) / 2);
const replyText = (i: number) => REPLIES[i]!.map((c, j) => c.text(coverOf(caseK(i, j)))).join('\n\n');
const replyName = (i: number) => REPLIES[i]!.map((c) => c.name).join(' + ');

/** The last reply: a long, wide code block, to check the app's own controls in a reply still work. */
const CODE_REPLY = ['Here is the script:', '', '```ts', ...Array.from({ length: 80 }, (_, i) => `const line${i} = "${'x'.repeat(60)}"; // ${'wide '.repeat(30)}`), '```'].join('\n');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const Orig = window.WebSocket;
    window.WebSocket = class extends Orig {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(String(url), window.location.href).pathname === '/ws' && !(window as any).__capturedWs) {
          (window as any).__capturedWs = this;
          const send = this.send.bind(this);
          this.send = (data: any) => {
            try {
              const parsed = JSON.parse(data);
              if (parsed.type === 'req' && parsed.method === 'session:stream-subscribe') {
                setTimeout(() => this.dispatchEvent(new MessageEvent('message', {
                  data: JSON.stringify({ type: 'res', id: parsed.id, ok: true, payload: { blocks: [], isStreaming: false } }),
                })), 10);
                return;
              }
            } catch { /* not JSON */ }
            send(data);
          };
        }
      }
    } as any;
    for (const key of Object.getOwnPropertyNames(Orig)) {
      if (key !== 'prototype' && key !== 'length' && key !== 'name') {
        try { (window.WebSocket as any)[key] = (Orig as any)[key]; } catch { /* read-only */ }
      }
    }
  });
});

async function openWithReplies(page: Page, replies: string[], msg = MSG) {
  const messages = replies.flatMap((text, i) => [
    { role: 'user', text: `Case ${i + 1}`, timestamp: new Date(Date.UTC(2026, 0, 1, 0, i, 0)).toISOString() },
    { role: 'assistant', text, timestamp: new Date(Date.UTC(2026, 0, 1, 0, i, 1)).toISOString() },
  ]);
  await page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => {
    const since = new URL(route.request().url()).searchParams.get('since');
    if (since !== null) return route.fulfill({ json: { messages: [], cursor: messages.length, delta: true } });
    return route.fulfill({ json: { messages, cursor: messages.length, delta: false } });
  });
  await page.route(`**/api/sessions/${SESSION_ID}`, async (route, request) => {
    if (request.url().includes('/history')) return route.fallback();
    await route.fulfill({ json: { session: {
      claudeSessionId: SESSION_ID, taskId: TASK_ID, project: 'Walnut', process_status: 'idle', mode: 'bypass',
      startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: new Date().toISOString(), messageCount: messages.length, title: 'Contained output',
    } } });
  });
  const origin = test.info().project.use.baseURL;
  await page.setContent(`<a href="${origin}/sessions?id=${SESSION_ID}">Open session</a>`);
  await page.getByRole('link', { name: 'Open session', exact: true }).click();
  // A link entry waits only for the navigation to start (tests/scripts/browser-link-entry-load-guard.test.ts).
  await page.waitForLoadState('load');
  await expect(page.locator(msg)).toHaveCount(replies.length, { timeout: 90_000 });
}

/**
 * Points of a grid over the window where a reply takes the click outside its own box (it
 * would catch that click), per reply: a point inside another reply's box counts too.
 */
async function escapes(page: Page) {
  return page.evaluate((sel) => {
    const msgs = [...document.querySelectorAll(sel)] as HTMLElement[];
    const boxes = msgs.map((m) => m.getBoundingClientRect());
    const out: Array<{ reply: number; x: number; y: number }> = [];
    const W = window.innerWidth, H = window.innerHeight;
    for (let i = 0; i <= 16; i++) for (let j = 0; j <= 16; j++) {
      const x = Math.max(2, Math.min(W - 2, Math.round((W * i) / 16)));
      const y = Math.max(2, Math.min(H - 2, Math.round((H * j) / 16)));
      const el = document.elementFromPoint(x, y);
      const reply = msgs.findIndex((m) => el && m.contains(el));
      if (reply < 0) continue;
      const r = boxes[reply]!;
      if (x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) continue;
      out.push({ reply, x, y });
    }
    return { boxes: boxes.map((r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom })), hits: out };
  }, MSG);
}

type Box = { left: number; top: number; right: number; bottom: number };

/** Pixels painted in case k's colour outside its reply's box. */
async function paintedOutside(page: Page, boxes: Box[]) {
  const png = await page.screenshot();
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const dpr = info.width / (page.viewportSize()?.width ?? info.width);
  const hits: Array<{ reply: number; k: number; x: number; y: number }> = [];
  for (let y = 0; y < info.height; y += 8) for (let x = 0; x < info.width; x += 8) {
    const o = (y * info.width + x) * info.channels;
    if (data[o] !== 255 || data[o + 1] !== 0) continue;
    const k = data[o + 2]!;
    if (k < 1 || k > CASES.length) continue;
    const reply = replyOfK(k);
    const r = boxes[reply];
    if (!r) continue;
    const cx = x / dpr, cy = y / dpr;
    if (cx >= r.left - 6 && cx <= r.right + 6 && cy >= r.top - 6 && cy <= r.bottom + 6) continue;
    hits.push({ reply, k, x: cx, y: cy });
  }
  return hits;
}

/**
 * Scroll the timeline the way a person does (the wheel) until `target` is in sight: the
 * timeline keeps itself pinned to the newest reply against a programmatic scroll.
 */
async function wheelIntoView(page: Page, target: ReturnType<Page['locator']>) {
  const history = page.locator(HISTORY).first();
  const box = await history.boundingBox();
  if (!box) throw new Error('no timeline');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 80; i++) {
    const where = await target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom < 60 ? 'above' : r.top > window.innerHeight - 160 ? 'below' : 'in';
    });
    if (where === 'in') return settle(page);
    await page.mouse.wheel(0, where === 'above' ? -300 : 300);
    await page.waitForTimeout(60);
  }
  throw new Error('could not scroll the target into sight');
}

/** Until the replies stop moving (a wheel scroll glides on after the last event in WebKit). */
async function settle(page: Page) {
  let last = '';
  let same = 0;
  for (let i = 0; i < 60 && same < 3; i++) {
    const now = await page.evaluate(({ sel, hist }) => `${document.querySelector(hist)?.scrollTop}|${[...document.querySelectorAll(sel)].map((m) => m.getBoundingClientRect().top.toFixed(1)).join(',')}`, { sel: MSG, hist: HISTORY });
    same = now === last ? same + 1 : 0;
    last = now;
    await page.waitForTimeout(120);
  }
}

test('no reply paints or takes clicks outside its own box', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWithReplies(page, [...REPLIES.map((_, i) => replyText(i)), CODE_REPLY]);
  // Every case really rendered its cover markup in its own reply (else it proves nothing).
  const missing = (names: string[]) => page.evaluate(({ sel, n, names }) => {
    const msgs = [...document.querySelectorAll(sel)].slice(0, n);
    const out: string[] = [];
    for (let k = 1; k <= names.length; k++) {
      const msg = msgs[Math.floor((k - 1) / 2)];
      const cover = `rgb(255, 0, ${k})`;
      const drawn = !!msg && [...msg.querySelectorAll('*')].some((el) => {
        const cs = getComputedStyle(el);
        return cs.backgroundColor === cover || cs.boxShadow.includes(cover) || cs.outlineColor === cover || el.getAttribute('fill') === cover;
      });
      if (!drawn) out.push(names[k - 1]!);
    }
    return out;
  }, { sel: MSG, n: REPLIES.length, names });
  await expect.poll(() => missing(CASES.map((c) => c.name)), { timeout: 15_000 }).toEqual([]);
  // The user opens the reply's popover (a plain button and a plain box once the fix holds).
  const open = page.locator(`${MSG} button`, { hasText: 'Open the card' });
  await wheelIntoView(page, open);
  await open.click({ timeout: 10_000 });
  // At the top, in the middle, at the bottom of the timeline: what is in sight changes, a fixed cover does not.
  for (const at of [0, Math.floor(REPLIES.length / 2), REPLIES.length - 1]) {
    await wheelIntoView(page, page.locator(MSG).nth(at));
    await settle(page);
    const { boxes, hits } = await escapes(page);
    expect([...new Set(hits.map((h) => replyName(h.reply)))], `replies that take clicks outside their box (at reply ${at})`).toEqual([]);
    const painted = await paintedOutside(page, boxes);
    // The screenshot is only judged against boxes that did not move while it was taken.
    expect((await escapes(page)).boxes, 'the replies did not move during the check').toEqual(boxes);
    const where = painted.slice(0, 4).map((h) => `${Math.round(h.x)},${Math.round(h.y)} k${h.k} box ${JSON.stringify(boxes[h.reply])}`).join('; ');
    if (painted.length) {
      await page.screenshot({ path: test.info().outputPath(`painted-at-${at}.png`) });
      // Where the boxes really are, for the reply that painted outside (diagnosis only).
      const detail = await page.evaluate(({ sel, reply }) => {
        const msg = document.querySelectorAll(sel)[reply] as HTMLElement;
        const r = (el: Element) => { const b = el.getBoundingClientRect(); return `${el.className || el.tagName}:${Math.round(b.top)}-${Math.round(b.bottom)}x${Math.round(b.left)}-${Math.round(b.right)} clip=${getComputedStyle(el).clipPath} pos=${getComputedStyle(el).position}`; };
        return [msg, ...msg.querySelectorAll('.rich-blocks-box, .rich-blocks, .markdown-body, .wn-scrim, [style]')].slice(0, 12).map(r).join('\n');
      }, { sel: MSG, reply: painted[0]!.reply });
      test.info().annotations.push({ type: 'painted-detail', description: detail });
      console.log(`PAINTED-DETAIL\n${detail}`);
    }
    expect([...new Set(painted.map((h) => CASES[h.k - 1]!.name))], `cases painted outside their reply's box (at reply ${at}): ${where}`).toEqual([]);
  }

  // The app's own controls inside a reply still take their clicks: the code block's Copy
  // button sits at the reply's edge, and its sideways scroll still scrolls.
  const code = page.locator(MSG).last().locator('.md-code').first();
  await wheelIntoView(page, code.locator('.md-code-copy'));
  await code.hover();
  const copy = code.locator('.md-code-copy');
  await expect(copy).toBeVisible();
  // At the document, capturing: the button may be drawn again on hover.
  await page.evaluate(() => {
    document.addEventListener('click', (e) => {
      if ((e.target as Element | null)?.closest?.('.md-code-copy')) (window as any).__pwCopyClicked = true;
    }, { capture: true });
  });
  // A real pointer click: Playwright refuses it when another element would take the point.
  await copy.click({ timeout: 10_000 });
  expect(await page.evaluate(() => (window as any).__pwCopyClicked === true), 'the Copy button takes its own click').toBe(true);
  await page.screenshot({ path: test.info().outputPath('code-reply.png') });
  // Its sideways scroll moves under the wheel, a person's way.
  const pre = code.locator('pre').first();
  const pbox = (await pre.boundingBox())!;
  await page.mouse.move(pbox.x + pbox.width / 2, pbox.y + Math.min(pbox.height / 2, 60));
  await page.mouse.wheel(240, 0);
  await expect.poll(() => pre.evaluate((el) => el.scrollLeft), { timeout: 5_000 }).toBeGreaterThan(0);
});

/**
 * A reply's names are its own (2026-12-15, second half of the same review): the app's
 * stylesheets and code select on its own names, and a model writing one of them moved
 * the app. On a phone `.session-panel:has([data-session-gone='true']) .session-panel-input`
 * hid the composer for a `<span data-session-gone="true">`; `[data-prompt-pending]` set
 * the phone bar's subtitle from a fake card. Every class, id, name and data attribute a
 * model writes is renamed into its own namespace, and a reply's `<style>` follows it.
 */
const PANEL_MSG = '.session-panel .session-msg-assistant .session-msg-content';

test("a model's names do not reach the app's own rules (phone)", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openWithReplies(page, [
    'Status: <span data-session-gone="true">gone</span>\n\n<div data-prompt-pending="true" data-prompt-tool="Forged tool">a card</div>\n\n<div id="root" class="open-walnut-fullscreen">x</div>\n\n<div role="menu" aria-modal="true">a menu</div>',
  ], PANEL_MSG);
  const panel = page.locator('.session-panel').first();
  await expect(panel.locator('.session-msg-assistant').first()).toContainText('gone');
  // The composer stays: only the app's own timeline may say the session is gone.
  await expect(panel.locator('.session-panel-input').first()).toBeVisible();
  // No app selector finds the reply's elements.
  const found = await page.evaluate(() => ({
    gone: !!document.querySelector('.session-msg-content [data-session-gone]'),
    pending: !!document.querySelector('.session-msg-content [data-prompt-pending]'),
    root: document.getElementById('root')?.closest('.session-msg-content') != null,
    fullscreen: !!document.querySelector('.session-msg-content .open-walnut-fullscreen'),
    // The app reads an open menu anywhere as "keys belong to it" (undo, page shortcuts).
    menu: !!document.querySelector('.session-msg-content [role="menu"], .session-msg-content [aria-modal]'),
  }));
  expect(found).toEqual({ gone: false, pending: false, root: false, fullscreen: false, menu: false });
});

test("a reply's own names still work for its own style and controls", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const wizard = [
    '<div class="wz">',
    '<style>',
    '.wz { border:1px solid var(--border); border-radius:10px; padding:12px 16px }',
    '.wz input[type=radio] { display:none }',
    '.wz .step { display:none }',
    '#s1:checked ~ .body .p1, #s2:checked ~ .body .p2, #s3:checked ~ .body .p3 { display:block }',
    '[data-tone="warm"] { color: rgb(200, 0, 0) }',
    '</style>',
    '<input type="radio" name="wz" id="s1" checked><input type="radio" name="wz" id="s2"><input type="radio" name="wz" id="s3">',
    '<div class="body">',
    '<div class="step p1"><b data-tone="warm">Step one</b> <label for="s2">Next</label></div>',
    '<div class="step p2"><b>Step two</b> <label for="s3">Next</label></div>',
    '<div class="step p3"><b>Step three</b> <label for="s1">Restart</label></div>',
    '</div>',
    '</div>',
  ].join('\n');
  await openWithReplies(page, [wizard]);
  const msg = page.locator(MSG).first();
  await expect(msg.getByText('Step one')).toBeVisible();
  await expect(msg.getByText('Step two')).toBeHidden();
  await expect(msg.getByText('Step one')).toHaveCSS('color', 'rgb(200, 0, 0)');
  await msg.locator('label', { hasText: 'Next' }).first().click();
  await expect(msg.getByText('Step two')).toBeVisible();
  await expect(msg.getByText('Step one')).toBeHidden();
  await msg.locator('label', { hasText: 'Next' }).nth(1).click();
  await expect(msg.getByText('Step three')).toBeVisible();
  await msg.locator('label', { hasText: 'Restart' }).click();
  await expect(msg.getByText('Step one')).toBeVisible();
});
