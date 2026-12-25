/**
 * A form's paired fields stand one under the other on a phone. Side by side at 393 px (measured
 * 2026-12-25) the agent form's ID and Name were 155 px each with both placeholders cut, the command
 * form's Description placeholder was cut, and the routine check's Host select, a third of the card,
 * read "This M".
 *
 * Every rule that lays form fields in a row (a class ending in `form-row`, laid out with flex or
 * grid) has a phone rule that stacks it, or is listed below with why it is not a row of fields.
 * A NEW `*-form-row` without one fails here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { walk, scanCss, type Decl } from './css-scan';

const ROOT = join(__dirname, '..', '..');
const WEB = join(ROOT, 'web', 'src');
const rel = (p: string) => relative(ROOT, p).split('\\').join('/');
const decls: Decl[] = walk(WEB, ['.css']).flatMap((f) => scanCss(rel(f), readFileSync(f, 'utf8')));

/** A `*-form-row` that is not a row of fields, or that no phone reaches, with why. */
const NOT_FIELDS: Record<string, string> = {
  'cal-form-row': "one pressable line of the calendar's event form (an icon and its words), not paired fields",
  'repo-form-row': 'the repository form: its Settings pane is hidden (core-settings-registry.tsx); stack it when the pane comes back',
};

const lastClass = (sel: string) => (sel.split(/[\s>+~]+/).pop() ?? '').match(/^\.([\w-]+)$/)?.[1];
const isFormRow = (name: string | undefined): name is string => !!name && /(^|-)form-row$/.test(name);
const isPhone = (d: Decl) => d.atRules.some((a) => /max-width:\s*\d+px/.test(a));

describe("a form's paired fields stack on a phone", () => {
  const rows = new Set<string>();
  for (const d of decls) {
    if (d.atRules.length) continue;
    if (d.prop !== 'display' || !/^(inline-)?(flex|grid)$/.test(d.value)) continue;
    for (const sel of d.selectors) { const n = lastClass(sel); if (isFormRow(n)) rows.add(n); }
  }

  it('the walk finds the known rows (it is not blind)', () => {
    expect([...rows].sort()).toEqual(expect.arrayContaining(['form-row', 'pw-form-row']));
  });

  it.each([...rows].sort())('.%s stacks on a phone or is listed with why', (name) => {
    if (name in NOT_FIELDS) return;
    const stacked = decls.some((d) => isPhone(d)
      && d.selectors.some((sel) => lastClass(sel) === name)
      && ((d.prop === 'flex-direction' && d.value === 'column') || (d.prop === 'grid-template-columns' && /^(1fr|minmax\(0,\s*1fr\))$/.test(d.value))));
    expect(stacked, `.${name} keeps its fields side by side on a phone: give it a phone rule (flex-direction: column, or one grid column), or list it in NOT_FIELDS with why`).toBe(true);
  });

  it('every listed exception still exists', () => {
    expect(Object.keys(NOT_FIELDS).filter((n) => !rows.has(n))).toEqual([]);
  });

  it('a stacked group does not stretch: it keeps its own height', () => {
    const group = decls.filter((d) => isPhone(d) && d.selectors.some((s) => /\.form-row \.form-group$/.test(s)));
    expect(group.find((d) => d.prop === 'flex')?.value).toBe('none');
  });
});
