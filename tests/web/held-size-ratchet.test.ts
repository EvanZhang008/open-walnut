/**
 * A size copied from one box onto another (a frame held at its box's size while the box keeps
 * changing) is written only by attachSettledSize (web/src/components/drawing/settled-size.ts),
 * which clips the held box inside its holder for as long as it holds it.
 *
 * Such a copy lags its source by at least a frame on every change. Unclipped, a held box wider or
 * taller than its holder spills into the page's scroll box, the page draws its scrollbars, and what
 * sits beside them moves: 2026-12-09, the drawing editor's frame, held at a wider window's size,
 * gave the Apps page 6 px scrollbars and moved the drawing's whole top bar 6 px left (the
 * walkthrough layout spec, about half its CI runs). tests/web/settled-size.test.ts proves the clip.
 *
 * This reads web/src for `<a>.style.width|height = \`${<b>.clientWidth...}` and the same through
 * style.setProperty, where <b> is another element than <a>; a box sized from its own content (a
 * textarea grown to its scrollHeight) is not a copy. It does not follow values passed through a
 * variable first.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '../..');
const WEB = join(ROOT, 'web/src');
const HOLDER = 'web/src/components/drawing/settled-size.ts';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const SIZE = String.raw`(?:clientWidth|clientHeight|offsetWidth|offsetHeight|getBoundingClientRect\(\)\.(?:width|height))`;
const ASSIGN = new RegExp(String.raw`([\w$.]+?)(?:\.current)?\.style\.(?:width|height)\s*=\s*\`\$\{\s*([\w$.]+?)(?:\.current)?\.${SIZE}`, 'g');
const SET = new RegExp(String.raw`([\w$.]+?)(?:\.current)?\.style\.setProperty\(\s*['"](?:width|height)['"]\s*,\s*\`\$\{\s*([\w$.]+?)(?:\.current)?\.${SIZE}`, 'g');

/** Every copy of one box's size onto another, as `file:line`. */
function heldSizeCopies(source: string, file: string): string[] {
  const out: string[] = [];
  for (const re of [ASSIGN, SET]) {
    for (const m of source.matchAll(re)) {
      if (m[1] === m[2]) continue;
      out.push(`${file}:${source.slice(0, m.index).split('\n').length}`);
    }
  }
  return out;
}

describe('a size copied from one box onto another', () => {
  it('finds a copy, and leaves a box sized from itself alone', () => {
    expect(heldSizeCopies('frame.style.width = `${host.clientWidth}px`;', 'x.ts')).toEqual(['x.ts:1']);
    expect(heldSizeCopies('a.current.style.height = `${b.current.getBoundingClientRect().height}px`', 'x.ts')).toEqual(['x.ts:1']);
    expect(heldSizeCopies("inner.style.setProperty('width', `${outer.offsetWidth}px`)", 'x.ts')).toEqual(['x.ts:1']);
    expect(heldSizeCopies('el.style.height = `${el.scrollHeight}px`', 'x.ts')).toEqual([]);
    expect(heldSizeCopies('el.style.height = `${el.clientHeight}px`', 'x.ts')).toEqual([]);
  });

  it('is written only by attachSettledSize, which clips the held box', () => {
    const copies = files(WEB).flatMap((path) => heldSizeCopies(readFileSync(path, 'utf8'), relative(ROOT, path)));
    const elsewhere = copies.filter((at) => !at.startsWith(`${HOLDER}:`));
    expect(elsewhere, 'hold a box at another box\'s size through attachSettledSize (settled-size.ts), which clips it').toEqual([]);
    // The holder itself still copies, so this guard still reads real code.
    expect(copies.some((at) => at.startsWith(`${HOLDER}:`))).toBe(true);
  });
});
