/**
 * The code-block scrollbar overlap, in WEBKIT — the engine it was reported from.
 *
 * The Mac app is a WKWebView, and this bug only EXISTS where a scrollbar takes
 * layout room: WebKit lays a late horizontal track out inside the `<pre>` alone,
 * so the block grew 6px while its ancestors kept their old height and it painted
 * over the next paragraph. Chromium under Playwright hides scrollbars entirely,
 * which is why the pin has to be its own file rather than a `PW_WEBKIT=1` flag
 * someone remembers to pass. Scenario matrix: code-block-hscroll-helpers.ts.
 */
import { devices, test, expect } from '@playwright/test';
import { expectNoOverlapWhenNarrowed, expectReservedTrackContract } from './code-block-hscroll-helpers';
import { chatLayerMemoryReport } from './chat-layer-memory';
import { heldSurfacesReport } from './held-surfaces';

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent });

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit');
});

for (const rich of [false, true]) {
  test(`${rich ? 'rich' : 'plain'} path: narrowing a column does not move the next paragraph under a code block`, async ({ page }) => {
    await expectNoOverlapWhenNarrowed(page, rich);
  });
}

test('every surface that re-declares code-block geometry keeps the reserved-track contract', async ({ page }) => {
  await expectReservedTrackContract(page);
});

// What a long chat of code blocks and tables costs in layers (chat-layer-memory.ts): a report the
// macOS trial prints, since only macOS WebKit composites a chat as the Mac app does.
chatLayerMemoryReport();

// Whether a plain WKWebView window keeps the graphics of dropped layers (held-surfaces.ts): macOS only.
heldSurfacesReport();
