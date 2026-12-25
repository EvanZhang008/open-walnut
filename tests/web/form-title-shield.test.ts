/**
 * A form's field title is a bare `<label>` in a `.form-group`: 11 px, bold, muted, ALL CAPS
 * (globals.css `.form-group label`). That rule matches every label under the group, so a control
 * that is drawn on a `<label>` (a checkbox row, a segment with its radio inside) read as a field
 * title too: until 2026-12-25 the routine form's "Once / Hourly / Daily" segments stood in 11 px
 * bold caps, unlike every other segmented control in the app.
 *
 * A control drawn on a label keeps its own words wherever it sits: its root class carries a
 * doubled-class shield in choice-controls.css. This guard walks the control components, so a NEW
 * control drawn on a label is either shielded or listed below with why the rule cannot reach it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { walk, scanCss, type Decl } from './css-scan';

const ROOT = join(__dirname, '..', '..');
const WEB = join(ROOT, 'web', 'src');
const rel = (p: string) => relative(ROOT, p).split('\\').join('/');

/** Where the app's controls are drawn. */
const CONTROL_DIRS = ['components/controls', 'components/settings/inputs'];

/** Root class of a control drawn on a `<label>` → 'shield', or why the field-title rule cannot reach it. */
const LABEL_DRAWN: Record<string, string> = {
  'wn-check-row': 'shield',
  'wn-seg-item': 'shield',
  'settings-row': "a row of a Settings group: Settings field titles are sentences (`.settings-layout .form-group label`), and a row is never inside a form group",
  'toggle-switch-label': "the words beside a Settings switch, joined to it by htmlFor: drawn in Settings rows, never inside a form group",
};

const decls: Decl[] = walk(WEB, ['.css']).flatMap((f) => scanCss(rel(f), readFileSync(f, 'utf8')));

function labelDrawnRoots(): Array<{ file: string; root: string }> {
  const out: Array<{ file: string; root: string }> = [];
  for (const dir of CONTROL_DIRS) {
    for (const f of walk(join(WEB, dir), ['.tsx'])) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/<label\b[^>]*?className=\{?[`"]([\w-]+)/g)) out.push({ file: rel(f), root: m[1] });
    }
  }
  return out;
}

describe("a form's field-title rule reaches no control drawn on a label", () => {
  const found = labelDrawnRoots();

  it('the walk finds the known controls (it is not blind)', () => {
    const roots = new Set(found.map((f) => f.root));
    expect([...roots].sort()).toEqual(expect.arrayContaining(['wn-check-row', 'wn-seg-item']));
  });

  it('every control drawn on a label is shielded or listed with why', () => {
    const unknown = found.filter((f) => !(f.root in LABEL_DRAWN)).map((f) => `${f.file}: <label className="${f.root} …">`);
    expect(unknown, 'a control drawn on a <label> reads as a field title inside .form-group: give its root class the doubled-class shield in choice-controls.css and list it here').toEqual([]);
  });

  it.each(Object.entries(LABEL_DRAWN).filter(([, how]) => how === 'shield').map(([root]) => root))('%s keeps its own words in a form', (root) => {
    const shield = decls.filter((d) => d.selectors.includes(`.${root}.${root}`) && d.atRules.length === 0);
    const value = (prop: string) => shield.find((d) => d.prop === prop)?.value;
    expect({
      'text-transform': value('text-transform'),
      'letter-spacing': value('letter-spacing'),
      'font-size': value('font-size') !== undefined,
      'font-weight': value('font-weight') !== undefined,
      color: value('color') !== undefined,
    }).toEqual({ 'text-transform': 'none', 'letter-spacing': 'normal', 'font-size': true, 'font-weight': true, color: true });
  });

  it('the field-title rule is still the one the shields answer', () => {
    const title = decls.filter((d) => d.selectors.includes('.form-group label') && d.atRules.length === 0);
    expect(title.find((d) => d.prop === 'text-transform')?.value).toBe('uppercase');
  });
});
