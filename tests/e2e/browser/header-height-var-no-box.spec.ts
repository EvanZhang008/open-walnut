/**
 * Playwright browser test: a session panel that mounts with NO BOX must not
 * publish a zero header height, and the composer needs no height at all.
 *
 * The transcript is padded at the top by `--sp-header-h`, which the panel
 * measures from its header overlay and writes as an inline custom property.
 * A panel can mount inside something not shown yet, and `offsetHeight` is 0 for
 * such an element. Writing that 0 would make the transcript pad by ~8px instead
 * of ~84px, so the header covers the first rows with no scroll position that can
 * bring them out.
 *
 * The honest value while there is no box is NO value: the stylesheet's fallback
 * is a real header's height, and the panel re-measures when the box comes back.
 *
 * The narrow layout was such a place until 2026-12: it hid every column but one.
 * It parks them now (nothing of them mounts, phone-shown-column.ts), which the
 * second test holds, so the first one hides the column by a style of its own.
 *
 * History: this guard was first written for `--sp-composer-h` (2026-09-17, a
 * boxless panel published 0px and the composer covered the newest rows). The
 * composer is in flow now (see composer-in-flow-helpers.ts), so that variable no
 * longer exists and the failure it guarded against is impossible by layout;
 * the third block below pins exactly that after the reveal.
 */
import { test, expect, type Page } from '@playwright/test';

const VISIBLE = 'pw-heightvar-visible-session';
const HIDDEN = 'pw-heightvar-hidden-session';

function messages(prefix: string, n: number) {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `${prefix} row ${i}\n\n${'padding text that makes the row tall enough to scroll '.repeat(3)}`,
    msgId: `${prefix}-m${i}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
  }));
}

async function mock(page: Page, id: string, title: string) {
  const rows = messages(id, 40);
  await page.route(`**/api/sessions/${id}/history**`, (route) => route.fulfill({
    json: {
      messages: rows,
      total: rows.length,
      ...(route.request().url().includes('source=streams') ? {} : { cursor: rows.length }),
      delta: false,
    },
  }));
  await page.route(`**/api/sessions/${id}`, (route, request) => {
    if (request.url().includes('/history')) return route.fallback();
    return route.fulfill({
      json: {
        session: {
          claudeSessionId: id, taskId: `${id}-task`, project: 'Walnut',
          process_status: 'idle', mode: 'bypass', startedAt: '2026-01-01T00:00:00.000Z',
          lastActiveAt: new Date().toISOString(), messageCount: rows.length, title,
        },
      },
    });
  });
}

/** What the panel published, and how the transcript and composer actually lay out. */
async function readPanel(page: Page, id: string) {
  return page.evaluate((sid) => {
    const panel = document.querySelector<HTMLElement>(`.session-panel[data-session-id="${sid}"]`);
    if (!panel) return null;
    const col = panel.closest<HTMLElement>('.main-page-session-column');
    const hist = panel.querySelector<HTMLElement>('.session-history');
    const header = panel.querySelector<HTMLElement>('.session-panel-header');
    const input = panel.querySelector<HTMLElement>('.session-panel-input');
    // The header var feeds the transcript's padding-top when the transcript is
    // the body's first child, else the margin-top of that first child (the
    // supervision bar / cron card render ahead of it). Read whichever rule
    // applies; computed lengths resolve even while the column is display:none.
    const body = panel.querySelector<HTMLElement>('.session-panel-body');
    const first = body?.firstElementChild as HTMLElement | null;
    const receiver = first && first !== hist ? first : hist;
    const pushDown = receiver
      ? parseFloat(getComputedStyle(receiver)[receiver === hist ? 'paddingTop' : 'marginTop'])
      : null;
    return {
      columnDisplay: col ? getComputedStyle(col).display : null,
      headerVar: panel.style.getPropertyValue('--sp-header-h'),
      actualHeaderH: header ? Math.round(header.offsetHeight) : null,
      actualComposerH: input ? Math.round(input.offsetHeight) : null,
      pushDown,
      scrollerBottom: hist ? hist.getBoundingClientRect().bottom : null,
      composerTop: input ? input.getBoundingClientRect().top : null,
      composerPosition: input ? getComputedStyle(input).position : null,
    };
  }, id);
}

const panelOf = (page: Page, id: string) => page.locator(`.session-panel[data-session-id="${id}"]`);

/** Both chats on Home's strip, `first` at its left: the one a narrow screen shows. */
async function seedStrip(page: Page, first: string, second: string) {
  await page.addInitScript(([a, b]) => {
    sessionStorage.setItem('open-walnut-home-session-columns',
      JSON.stringify([{ id: a, locked: false }, { id: b, locked: false }]));
  }, [first, second]);
}

/** The panel published its header's own height, and the transcript is pushed down by it. */
async function expectMeasured(page: Page, id: string) {
  await expect.poll(async () => {
    const p = await readPanel(page, id);
    return p !== null && p.actualHeaderH! > 30 && Math.abs(parseFloat(p.headerVar) - p.actualHeaderH!) < 0.5
      && p.pushDown! >= p.actualHeaderH!;
  }, { message: 'the published height is the measured one, and the transcript is pushed down by it' }).toBe(true);
}

test.describe('Header height variable, a panel with no box', () => {
  test('a panel that mounts with no box publishes no height, re-measures when shown, and never measures the composer', async ({ page }) => {
    await mock(page, VISIBLE, 'Visible column');
    await mock(page, HIDDEN, 'Hidden column');
    await seedStrip(page, HIDDEN, VISIBLE);
    // The column has no box from the page's first moment on.
    await page.addInitScript((id) => {
      const hide = () => {
        const style = document.createElement('style');
        style.id = 'column-has-no-box';
        style.textContent = `.main-page-session-column[data-column-id="${id}"] { display: none !important; }`;
        document.documentElement.append(style);
      };
      if (document.documentElement) hide();
      else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); hide(); } }).observe(document, { childList: true });
    }, HIDDEN);

    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto('/');
    // Its rows are in: the panel drew itself whole, its first measurement included.
    await expect(panelOf(page, HIDDEN).locator('[data-msg-index]').first()).toBeAttached({ timeout: 20000 });
    await expectMeasured(page, VISIBLE);

    const hidden = await readPanel(page, HIDDEN);
    expect(hidden, 'the hidden panel must still be mounted').not.toBeNull();
    expect(hidden!.columnDisplay, 'the column has no box').toBe('none');
    expect(hidden!.actualHeaderH, 'an element with no box measures zero').toBe(0);
    // The bug: that zero reaching the stylesheet.
    expect(hidden!.headerVar, 'a boxless panel must publish nothing, not 0px').not.toBe('0px');
    // …and the fallback is a real header's height, not a bare 8px.
    expect(hidden!.pushDown!, 'the transcript keeps room for a header').toBeGreaterThan(40);

    // Shown: the real measurement takes over.
    await page.evaluate(() => document.getElementById('column-has-no-box')!.remove());
    await expect(panelOf(page, HIDDEN)).toBeVisible();
    await expectMeasured(page, HIDDEN);

    // The composer: nothing to measure, nothing to get wrong. A real composer
    // with a real box, and the scroller ends exactly where it starts.
    const shown = await readPanel(page, HIDDEN);
    expect(shown!.actualComposerH!).toBeGreaterThan(40);
    expect(shown!.composerPosition, 'the composer is a flow sibling').not.toBe('absolute');
    expect(Math.abs(shown!.scrollerBottom! - shown!.composerTop!), 'scroller ends at the composer').toBeLessThanOrEqual(1);
  });

  test('a column the narrow layout does not show mounts no panel, and measures its header once a wide one shows it', async ({ page }) => {
    await mock(page, VISIBLE, 'Visible column');
    await mock(page, HIDDEN, 'Hidden column');
    await seedStrip(page, VISIBLE, HIDDEN);

    await page.setViewportSize({ width: 420, height: 900 });
    await page.goto('/');
    await expect(panelOf(page, VISIBLE)).toBeVisible({ timeout: 20000 });
    await expect(page.locator(`.main-page-session-column[data-column-id="${HIDDEN}"][data-phone-parked]`)).toHaveCount(1);
    await expect(panelOf(page, HIDDEN)).toHaveCount(0);

    await page.setViewportSize({ width: 1400, height: 900 });
    await expect(panelOf(page, HIDDEN)).toBeVisible();
    await expectMeasured(page, HIDDEN);
  });
});
