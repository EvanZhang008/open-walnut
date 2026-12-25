/**
 * A form or dialog that could not save says why in ONE box: `.wn-form-error` (globals.css), red
 * words on the state's faint ground (`--error-subtle`, standard.md "State"), no edge of its own.
 * Before 2026-12-25 six forms each drew that box by hand: three with a raw red, one with a red
 * edge, one in a heavier weight, two with their own padding.
 *
 * This guard keeps the class whole:
 *  - the box is defined once and paints the token;
 *  - a place's own class beside it sets only its gap;
 *  - every component that names a place's class names the family's too;
 *  - a NEW rule that paints a padded red ground under a class ending in `-error` is a hand-made
 *    box: draw `.wn-form-error`, or list the rule below with what other kind of thing it is.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { walk, scanCss, type Decl } from './css-scan';

const ROOT = join(__dirname, '..', '..');
const WEB = join(ROOT, 'web', 'src');
const rel = (p: string) => relative(ROOT, p).split('\\').join('/');

const cssFiles = walk(WEB, ['.css']);
const decls: Decl[] = cssFiles.flatMap((f) => scanCss(rel(f), readFileSync(f, 'utf8')));
const tsxFiles = walk(WEB, ['.tsx']).map((f) => ({ file: rel(f), text: readFileSync(f, 'utf8') }));

/** A place's own class beside the family's: it may set its gap, nothing else. */
const PLACES = [
  'cron-form-error',
  'agent-form-error',
  'cmd-form-error',
  'repo-form-error',
  'rewind-dialog-error',
  'xfer-error',
];

/** Rules that paint a padded red ground and are another kind of thing, each with why. */
const OTHER_KINDS: Record<string, string> = {
  '.cron-job-error': "a routine row's kept failure of its last run, part of the row",
  '.routine-row-error.cron-job-error': "a routine row's kept failure of its last run, part of the row",
  '.fv-save-error': "a strip under the file viewer's header, edge to edge",
  '.fh-error': "a strip under the file history's header, edge to edge",
  '.session-terminal-inline-error': "a strip above the terminal, edge to edge",
  '.session-diff-error-strip': "a strip above the diff, edge to edge",
};

const RED_GROUND = /--error\b|--error-subtle|255,\s*59,\s*48/;
const endsInError = (sel: string) => /-error(?:-box|-strip)?$/.test(sel.replace(/:[\w-]+(\([^)]*\))?$/, ''));

/** selector → the properties its rules declare (one rule's selector list is split). */
function propsBySelector(): Map<string, Decl[]> {
  const out = new Map<string, Decl[]>();
  for (const d of decls) for (const sel of d.selectors) {
    const list = out.get(sel) ?? [];
    list.push(d);
    out.set(sel, list);
  }
  return out;
}
const bySelector = propsBySelector();

describe('a failed save says why in one box', () => {
  it('the box is defined once and paints the state token', () => {
    const own = bySelector.get('.wn-form-error') ?? [];
    const grounds = own.filter((d) => d.prop === 'background' || d.prop === 'background-color');
    expect(grounds.map((d) => `${d.file}: ${d.value}`)).toEqual(['web/src/styles/globals.css: var(--error-subtle)']);
    expect(own.filter((d) => d.prop.startsWith('border') && d.prop !== 'border-radius')).toEqual([]);
    expect(own.filter((d) => d.prop === 'font-weight')).toEqual([]);
  });

  it.each(PLACES)("%s sets only its gap beside the family's class", (place) => {
    const stray = decls
      .filter((d) => d.selectors.some((s) => new RegExp(`\\.${place}(?![\\w-])`).test(s)))
      .filter((d) => !/^margin(-|$)/.test(d.prop) && d.prop !== 'font-size')
      .map((d) => `${d.file}:${d.line} ${d.prop}`);
    expect(stray, `${place} draws its own box again: the box is .wn-form-error's`).toEqual([]);
  });

  it.each(PLACES)("%s is named only together with the family's class", (place) => {
    const bare: string[] = [];
    for (const { file, text } of tsxFiles) {
      for (const m of text.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
        const names = (m[1] ?? m[2] ?? '').split(/\s+/);
        if (names.includes(place) && !names.includes('wn-form-error')) bare.push(`${file}: ${m[0]}`);
      }
    }
    expect(bare).toEqual([]);
  });

  it('no other class ending in -error paints a padded red ground of its own', () => {
    const handMade: string[] = [];
    for (const [sel, list] of bySelector) {
      const subject = sel.split(/[\s>+~]+/).pop() ?? '';
      if (!endsInError(subject) || sel === '.wn-form-error') continue;
      const ground = list.find((d) => (d.prop === 'background' || d.prop === 'background-color') && RED_GROUND.test(d.value));
      const padded = list.some((d) => d.prop === 'padding' || d.prop.startsWith('padding-'));
      if (ground && padded && !(sel in OTHER_KINDS)) handMade.push(`${ground.file}:${ground.line} ${sel}`);
    }
    expect(handMade, 'a failed save or action draws .wn-form-error (globals.css); another kind of thing is listed in OTHER_KINDS with why').toEqual([]);
  });

  it('every listed other kind still exists', () => {
    expect(Object.keys(OTHER_KINDS).filter((sel) => !bySelector.has(sel))).toEqual([]);
  });
});
