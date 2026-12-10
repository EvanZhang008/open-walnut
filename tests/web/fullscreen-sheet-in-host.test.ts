/**
 * A full-screen sheet is never `position: fixed` while it can open a split beside a scroller.
 *
 * 2026-11-29, the Mac app showed "Using 2.5 GB of memory · Reload Page" again and again; no reload
 * gave the memory back. Measured in the system WebKit with the user's layout: each split opened
 * beside the chat of a FIXED full-screen session sheet (Changed, Drawing) left the chat's old scroll
 * layer and its tiles, about 62 MB, held by the app process until it quits (16, 30, 47, 63
 * surfaces after 1 to 4 cycles). Positioned `absolute` against the page row, the same cycles left
 * none (hooks/useSheetInHost.ts). The whole class is every component that promotes itself with
 * useFullscreen: each one is laid out in the row (useSheetInHost) or named below with why it is
 * still fixed, so a new full-screen sheet cannot join the fixed ones unseen.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const WEB = path.join(ROOT, 'web/src');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Still fixed, each for its reason. Only shrinks: a sheet moved into the row leaves this list. */
const STILL_FIXED: Record<string, string> = {
  'web/src/components/tasks/HomeBoardSheet.tsx': 'not measured: no split opens inside it',
  'web/src/components/org/OrgTaskRail.tsx': 'not measured yet',
  'web/src/components/sessions/WorkflowProgress.tsx': 'not measured: a card, no split beside a chat',
  'web/src/components/sessions/SessionTerminalPane.tsx': 'not measured yet',
  'web/src/components/sessions/SideQuestionDrawer.tsx': 'not measured yet',
  'web/src/components/dock/FocusDock.tsx': 'not measured: no split opens inside it',
  'web/src/components/layout/HomeCompanionPanel.tsx': 'not measured: the agenda side bar, no split opens inside it',
};

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

function ruleBody(css: string, selector: string): string {
  const idx = css.indexOf(selector);
  expect(idx, `missing CSS rule: ${selector}`).toBeGreaterThan(-1);
  return css.slice(idx, css.indexOf('}', idx) + 1);
}

describe('full-screen sheets and the fixed-layer leak', () => {
  it('every useFullscreen sheet is laid out in the page row, or named with why it is still fixed', () => {
    const users = walk(WEB)
      .filter((f) => !f.endsWith('hooks/useFullscreen.tsx'))
      .filter((f) => /\buseFullscreen\(/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f))
      .sort();
    const inRow = users.filter((f) => /\buseSheetInHost\(/.test(read(f)));
    expect(inRow).toContain('web/src/components/sessions/SessionPanel.tsx');
    const fixed = users.filter((f) => !inRow.includes(f));
    expect(fixed, 'a full-screen sheet that is still fixed: lay it out with useSheetInHost, or name it in STILL_FIXED with why').toEqual(Object.keys(STILL_FIXED).sort());
  });

  it('the session sheet renders its mark with its full-screen class, never a phone or a hidden page', () => {
    const src = read('web/src/components/sessions/SessionPanel.tsx');
    const shown = src.match(/const sheetInHost = ([^;]+);/);
    expect(shown, 'SessionPanel computes sheetInHost').not.toBeNull();
    expect(shown![1]).toContain('fullscreenInPage');
    // Not hidden on another page, and never inside a plugin's box: its clip and its own rule
    // (plugin-bounds.css) keep that sheet in the box, which the row's rule would outrank.
    const hook = read('web/src/hooks/useFullscreen.tsx');
    expect(hook).toMatch(/const fullscreenInPage = shownFullscreen && !away && !inPluginBox;/);
    expect(shown![1]).toMatch(/!sheetOnPhone/);
    expect(src).toMatch(/useSheetInHost\(panelRef, sheetInHost\)/);
    // In the render, beside the class: a mark the effect set later left one layout with the sheet
    // fixed, and that layout alone leaked (17, 39, 62, 85 surfaces after 1 to 4 cycles).
    expect(src).toMatch(/data-sheet-in-host=\{sheetInHost \? '' : undefined\}/);
    const sheetHook = read('web/src/hooks/useSheetInHost.ts');
    expect(sheetHook, 'the hook never sets the mark itself').not.toMatch(/setAttribute\(SHEET_IN_HOST_ATTR/);
  });

  it('in the row the sheet is absolute, with the same insets the fixed sheet has', () => {
    const css = read('web/src/styles/fullscreen-tab.css');
    const body = ruleBody(css, 'html .main-content-row .open-walnut-fullscreen[data-sheet-in-host] {');
    expect(body).toMatch(/position:\s*absolute\s*!important/);
    expect(body).toMatch(/top:\s*calc\(var\(--fullscreen-gutter\) - var\(--sheet-host-top, 0px\)\)/);
    expect(body).toMatch(/bottom:\s*calc\(var\(--fullscreen-gutter\) - var\(--sheet-host-bottom, 0px\)\)/);
    expect(body).toMatch(/left:\s*calc\(var\(--fullscreen-left, 0px\) \+ var\(--fullscreen-side\) - var\(--sheet-host-left, 0px\)\)/);
    expect(body).toMatch(/right:\s*calc\(var\(--fullscreen-side\) - var\(--sheet-host-right, 0px\)\)/);
    expect(body).not.toMatch(/\btransform:/);
    expect(ruleBody(css, '[data-sheet-static] {')).toMatch(/position:\s*static\s*!important/);
  });

  it('the hook writes its variables on the sheet alone, never on the document', () => {
    const src = read('web/src/hooks/useSheetInHost.ts');
    expect(src).not.toMatch(/documentElement\.(style|setAttribute)|document\.body\.style/);
    expect(src).toMatch(/sheet\.style\.setProperty/);
    // Its host is a positioned box that does not clip: the page row.
    expect(src).toContain("SHEET_HOST_SELECTOR = '.main-content-row'");
    const row = read('web/src/styles/home-navigation.css');
    const rowRule = ruleBody(row, '.main-content-row {');
    expect(rowRule).toMatch(/position:\s*relative/);
    expect(rowRule).not.toMatch(/overflow/);
  });
});
