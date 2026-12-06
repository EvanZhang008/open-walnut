/**
 * The workflow card's left-to-right strip keeps its stages in ONE row.
 *
 * 2026-12-06: five stages drew as four and one. The strip's cards and connectors were fixed sizes
 * that needed 1196px, written when the full-screen sheet was 1216px wide; the sheet has been a tenth
 * narrower on each side since 2026-10-31 (never under 960px, web/src/styles/fullscreen-tab.css), and
 * a card in the chat can be wider than the old 620px switch. Now a card and a connector shrink to a
 * least size first, the strip never wraps, and the card picks the strip only where one row fits
 * (the column elsewhere, in the chat and in the sheet).
 *
 * The sizes live twice, as numbers the layout switch reads (workflow-stages.ts STRIP) and as
 * --wf-strip-* the stylesheet lays the strip out with: this pins the two equal, and pins that five
 * stages fit the narrowest full-screen sheet. The browser side is
 * tests/e2e/browser/workflow-overview.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { STRIP, stripMinWidth } from '@/components/sessions/workflow-stages';

const WEB = path.resolve(__dirname, '../../../web/src');
const globals = fs.readFileSync(path.join(WEB, 'styles/globals.css'), 'utf8');
const sheet = fs.readFileSync(path.join(WEB, 'styles/fullscreen-tab.css'), 'utf8');

describe('the workflow strip keeps one row', () => {
  it('the stylesheet lays the strip out with the sizes the layout switch counts with', () => {
    const rule = globals.match(/\.wf-overview \{[^}]*\}/)?.[0] ?? '';
    const css = (name: string) => Number(rule.match(new RegExp(`--wf-strip-${name}: (\\d+);`))?.[1]);
    expect({ card: css('card'), cardMin: css('card-min'), link: css('link'), linkMin: css('link-min'), pad: css('pad') }).toEqual({ ...STRIP });
    // The strip uses them: its padding, and each stage's least and full width.
    const strip = globals.match(/\.wf-stage-graph--strip \{[^}]*\}/)?.[0] ?? '';
    expect(strip).toContain('padding: 12px calc(var(--wf-strip-pad) * 1px)');
    expect(globals).toMatch(/\.wf-stage-graph--strip \.wf-stage \{[^}]*calc\(\(var\(--wf-strip-card-min\) \+ var\(--wf-strip-link-min\)\) \* 1px\)[^}]*max-width: calc\(\(var\(--wf-strip-card\) \+ var\(--wf-strip-link\)\) \* 1px\)/);
    // The strip is one row: it has no second one to wrap to.
    expect(strip).not.toMatch(/flex-wrap/);
    // No fixed size is written on a card or a connector of the strip again.
    expect(globals.match(/\.wf-stage-stack \{[^}]*\}/)?.[0]).not.toMatch(/(?:^|[;\s])width:/);
    expect(globals.match(/\.wf-stage-link--h \{[^}]*\}/)?.[0]).not.toMatch(/(?:^|[;\s])width:/);
  });

  it('counts a card per stage, a connector between two, and the padding on both sides', () => {
    expect(stripMinWidth(1)).toBe(2 * STRIP.pad + STRIP.cardMin);
    expect(stripMinWidth(5)).toBe(2 * STRIP.pad + 5 * STRIP.cardMin + 4 * STRIP.linkMin);
    expect(stripMinWidth(0)).toBe(2 * STRIP.pad);
    expect(STRIP.cardMin).toBeLessThanOrEqual(STRIP.card);
    expect(STRIP.linkMin).toBeLessThanOrEqual(STRIP.link);
  });

  it('five stages fit one row in the narrowest full-screen sheet', () => {
    // The sheet never drops under this width on a window that has it (fullscreen-tab.css; a
    // smaller window gives what it has, and the stages stack there); the overview inside it is the
    // sheet without the card's 1px border on each side.
    const floors = [...sheet.matchAll(/\(var\(--fullscreen-area\) - (\d+)px\) \/ 2/g)].map((m) => Number(m[1]));
    expect(floors.length).toBeGreaterThan(0);
    for (const floor of floors) expect(stripMinWidth(5), `a ${floor}px sheet`).toBeLessThanOrEqual(floor - 2);
    // The measure sees the 2026-12-06 strip: fixed 164px cards and 84px connectors did not fit.
    expect(2 * STRIP.pad + 5 * STRIP.card + 4 * STRIP.link).toBeGreaterThan(Math.min(...floors) - 2);
  });
});
