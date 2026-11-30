/**
 * Two ways a pane's top rows go wrong, each found from the source.
 *
 * 2026-11-29, the user, of the Notes page's top rows (a screenshot with two red boxes): "UI is so
 * bad". Measured: the open note's tab sat at the tab strip's top edge, 8 px above the "+" and the AI
 * key beside it, because the strip (42 px high on that page) stretched its children and the 26 px
 * tab does not stretch; and the Open in new window key floated over the note's header row
 * (`position: absolute`), drawn over the last letters of the time.
 *
 * 1. A tab strip (the shared TabList, `.wn-tabs`, centres its keys on its middle line) never sets its
 *    own `align-items` to anything but center: every CSS rule whose selector names a TabList's own
 *    class is read. The ways the standard draws on purpose are skipped (`wrap`, `tiles`, a vertical
 *    rail). A slot that must reach the strip's edges (the Notes strip's trailing slot, which draws
 *    the line) says so with its own `align-self`.
 * 2. No key is floated over a row by an inline `position: 'absolute'` style: a key on a header row
 *    sits in the row's flow (MarkdownEditorPanel's `headerEnd`), so nothing in the row is drawn
 *    under it. A stylesheet that floats a key keeps room for it in the row's padding
 *    (`.tp-cols-btn`, `.fv-fullscreen-btn`); that is the standard's rule, read by eye.
 *
 * The geometry itself is measured in tests/e2e/browser/notes-head-layout.spec.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { walk, scanCss } from './css-scan';
import { WEB_SRC, keyFiles } from './ui-standard-scan';

const rel = (f: string) => path.relative(WEB_SRC, f);

/** Every class a horizontal `<TabList className="...">` gives its strip, from the source. A vertical
 *  rail (`aria-orientation="vertical"`), `tiles` and `wrap` lay their tabs out on purpose. */
/** Bars that hold a TabList with keys beside it, drawn by hand around it: the same rule holds. */
const STRIP_BARS = ['notes-tab-strip'];

function tabListClasses(): Set<string> {
  const out = new Set<string>(['wn-tabs', ...STRIP_BARS]);
  for (const f of keyFiles()) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/<TabList\b([^>]*)>/g)) {
      const props = m[1];
      if (/aria-orientation=["']vertical|\b(tiles|wrap)\b(?!=\{false)/.test(props)) continue;
      const cls = /\bclassName=["{]`?([^"`}]+)/.exec(props);
      if (!cls) continue;
      for (const c of cls[1].split(/\s+/)) if (/^[a-z][\w-]*$/i.test(c)) out.add(c);
    }
  }
  return out;
}

const ON_PURPOSE = /wn-tabs-(wrap|tiles)|aria-orientation/;

describe('the keys of a tab strip sit on its middle line', () => {
  it('finds the strips (the scan reads something)', () => {
    const classes = tabListClasses();
    // The Notes page's tab list is one of them; a rename here would make the scan read nothing.
    expect(classes.has('notes-tab-list')).toBe(true);
    expect(classes.size).toBeGreaterThan(5);
  });

  it('no TabList strip sets align-items other than center', () => {
    const classes = tabListClasses();
    const bad: string[] = [];
    for (const f of walk(WEB_SRC, ['.css'])) {
      for (const d of scanCss(rel(f), fs.readFileSync(f, 'utf8'))) {
        if (d.prop !== 'align-items' || d.value.trim() === 'center') continue;
        for (const sel of d.selectors) {
          if (ON_PURPOSE.test(sel)) continue;
          // The strip itself: the selector's last compound names a TabList class (not a child of it).
          const last = sel.trim().split(/\s*[\s>+~]\s*/).pop() ?? '';
          const names = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
          if (names.some((n) => classes.has(n))) bad.push(`${d.file}:${d.line} ${sel.trim()} { align-items: ${d.value} }`);
        }
      }
    }
    expect(bad, 'a tab strip that does not centre its keys: the 26 px tab sits off the line of the keys beside it').toEqual([]);
  });
});

describe('no key floats over a row by an inline style', () => {
  it('no element in web/src is placed with an inline position: absolute plus top or right', () => {
    const bad: string[] = [];
    for (const f of keyFiles()) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/style=\{\{([^}]*)\}\}/g)) {
        const body = m[1];
        if (!/position:\s*['"]absolute['"]/.test(body)) continue;
        if (!/\b(top|right|left|bottom):/.test(body)) continue;
        if (/\binset:/.test(body)) continue; // a layer that fills its box, not a key
        const line = src.slice(0, m.index).split('\n').length;
        bad.push(`${rel(f)}:${line}`);
      }
    }
    expect(bad, 'a key floated over a row is drawn over what the row holds: put it in the row (MarkdownEditorPanel headerEnd)').toEqual([]);
  });
});
