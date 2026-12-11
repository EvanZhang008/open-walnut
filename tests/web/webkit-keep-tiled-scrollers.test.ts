/**
 * Every scroller whose content goes past 2048 px and back by a person's action keeps its content
 * layer tiled in Mac WebKit (utils/webkit-layer-tiling.ts).
 *
 * WebKit on a Mac draws a composited layer as one surface up to 2048 CSS px a side and as tiles past
 * that; each crossing swaps the platform layer and the app keeps the old one with its surfaces until
 * it quits. Measured in the Mac WebKit (graphics-leak round 6, 2026-12-02): 40 toggles of Keep Mac
 * awake on an Advanced pane whose content went 1735 -> 2083 px left 164 layers and 96 orphan
 * surfaces (756 MB) on a blank page, against 17 and 0 with the pane kept tiled, and no pixel moved.
 *
 * A scroller carries the mark from its own render (`{...keepTiledProps()}`) and a hidden line wider
 * than 2048 px under the mark in its CSS; it scrolls only up and down, so nobody reaches the line.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { KEEP_TILED_ATTR } from '../../web/src/utils/webkit-layer-tiling';

const WEB_SRC = path.resolve(__dirname, '../../web/src');

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx|ts|css)$/.test(e.name)) out.push(p);
  }
  return out;
}

const FILES = walk(WEB_SRC);
const CSS = FILES.filter((f) => f.endsWith('.css')).map((f) => ({ f, text: fs.readFileSync(f, 'utf8') }));

/** The bodies of every rule whose selector list is exactly `sel`, '' when there is none. A selector
 *  may have a rule in more than one stylesheet (the history's box in globals.css, the review
 *  column's numbers on it in thread-review.css), and the files are read in the directory's order. */
function rule(sel: string): string {
  const bodies: string[] = [];
  for (const { text } of CSS) {
    for (let at = text.indexOf(`\n${sel} {`); at >= 0; at = text.indexOf(`\n${sel} {`, at + 1)) {
      bodies.push(text.slice(at, text.indexOf('}', at)));
    }
  }
  return bodies.join('\n');
}

/** The scrollers that must stay tiled: their render file, their class in it, their CSS selectors. */
const KEPT_TILED = [
  {
    name: 'session history',
    file: 'components/sessions/SessionChatHistory.tsx',
    className: 'session-history',
    box: '.session-history',
    line: `.session-history[${KEEP_TILED_ATTR}]::after`,
  },
  {
    name: 'Settings pane',
    file: 'pages/SettingsPage.tsx',
    className: 'settings-pane settings-content',
    box: '.settings-container .settings-pane.settings-content',
    line: `.settings-container .settings-pane.settings-content[${KEEP_TILED_ATTR}]::before`,
  },
];

/** The opening tag of the element with this exact className: from its `<div` to the line that
 *  closes the tag (a line holding only `>`). */
function openingTag(text: string, className: string): string {
  const at = text.indexOf(`className="${className}"`);
  if (at < 0) return '';
  const close = /\n\s*>\n/.exec(text.slice(at));
  return close ? text.slice(text.lastIndexOf('<', at), at + close.index) : '';
}

describe('scrollers that cross 2048 px stay tiled in Mac WebKit', () => {
  for (const s of KEPT_TILED) {
    describe(s.name, () => {
      it('spreads keepTiledProps() on the scroller itself, with no onScroll of its own', () => {
        const text = fs.readFileSync(path.join(WEB_SRC, s.file), 'utf8');
        const tag = openingTag(text, s.className);
        expect(tag, `no element with className="${s.className}" in ${s.file}`).not.toBe('');
        expect(tag).toContain('{...keepTiledProps()}');
        // keepTiledProps' onScroll puts back a sideways scroll; an own onScroll would replace it.
        expect(tag).not.toMatch(/\bonScroll=/);
      });

      it('has a hidden line wider than 2048 px under the mark, and scrolls only up and down', () => {
        const line = rule(s.line);
        expect(line, `no rule ${s.line}`).not.toBe('');
        expect(Number(/\bwidth:\s*(\d+)px/.exec(line)?.[1])).toBeGreaterThan(2048);
        expect(line).toMatch(/\bheight:\s*1px/);
        expect(line).toMatch(/visibility:\s*hidden/);
        expect(line).toMatch(/pointer-events:\s*none/);
        expect(rule(s.box)).toMatch(/overflow-x:\s*hidden/);
      });
    });
  }

  it('the Settings pane line is out of the flow, held by the pane itself', () => {
    const line = rule(KEPT_TILED[1].line);
    expect(line).toMatch(/position:\s*absolute/);
    expect(line).toMatch(/\btop:\s*0/);
    expect(line).toMatch(/\bleft:\s*0/);
    // The pane is the line's containing block, so the line widens the pane's own content and
    // nothing around it.
    expect(rule(KEPT_TILED[1].box)).toMatch(/position:\s*relative/);
  });

  it('every scroller that takes the mark is in the list above, so none has a mark without its line', () => {
    const users = FILES.filter((f) => /\.tsx$/.test(f))
      .filter((f) => fs.readFileSync(f, 'utf8').includes('{...keepTiledProps()}'))
      .map((f) => path.relative(WEB_SRC, f))
      .sort();
    expect(users).toEqual(KEPT_TILED.map((s) => s.file).sort());
  });
});
