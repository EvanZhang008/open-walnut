/**
 * In a form, a field's voice key stands inside the field.
 *
 * 2026-12-25, the UI audit, measured in the Tasks page's Add task form at 1280 px: the Project
 * field held its mic inside its right edge (`MicInput`), while the Title and the Description had a
 * bare `BoxMic` beside them in a hand-made flex row, so those two fields were 434 px wide against
 * 474 px for the other two and the form's right edge was ragged; every other form (routines,
 * agents, spaces, topics, Settings) already used `MicField` or `MicInput`.
 *
 * Read here: a component that lays out labelled fields (`form-group`) draws no bare `<BoxMic`; its
 * fields take `MicField` or `MicInput` (components/common/BoxMic.tsx). A box with a button row of
 * its own (a composer, a reply box, an "Add" line) keeps the mic among its buttons: outside a
 * `form-group` form those are not read; inside one they are listed below, by file and count, with
 * what the row holds.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { walk } from './css-scan';

const WEB = join(__dirname, '..', '..', 'web', 'src');
const rel = (p: string) => relative(WEB, p).split('\\').join('/');
const files = walk(WEB, ['.tsx']).map((f) => ({ file: rel(f), text: readFileSync(f, 'utf8') }));
const isForm = (text: string) => /className="form-group(?:"| )/.test(text);
const bareMics = (text: string) => (text.match(/<BoxMic\b/g) ?? []).length;

/** A field of a form whose box has a row of keys of its own, which holds its mic. */
const OWN_ROW: Record<string, { count: number; why: string }> = {
  'components/routines/RoutineForm.tsx': { count: 1, why: 'the Instructions box has a bar under it (the model picker), and the mic stands in that bar' },
};

describe("a form field's voice key stands inside the field", () => {
  it('the walk finds the forms and the fields with a mic (it is not blind)', () => {
    const forms = files.filter((f) => isForm(f.text)).map((f) => f.file);
    expect(forms).toEqual(expect.arrayContaining(['components/tasks/TaskForm.tsx', 'components/routines/RoutineForm.tsx']));
    expect(files.filter((f) => isForm(f.text) && /<Mic(?:Field|Input)\b/.test(f.text)).length).toBeGreaterThan(3);
  });

  it('no labelled form draws a bare BoxMic beside a field', () => {
    const beside = files.filter((f) => isForm(f.text) && bareMics(f.text) > (OWN_ROW[f.file]?.count ?? 0)).map((f) => `${f.file}: ${bareMics(f.text)}`);
    expect(beside, 'use MicField or MicInput: the mic goes inside the field, and the field keeps the form\'s width').toEqual([]);
  });

  it('the listed rows are still there (a list entry that fell is taken out)', () => {
    const stale = Object.entries(OWN_ROW).filter(([file, { count }]) => bareMics(files.find((f) => f.file === file)?.text ?? '') < count).map(([file]) => file);
    expect(stale).toEqual([]);
  });

  it('counts a bare mic and leaves the family parts alone', () => {
    expect(bareMics('<BoxMic boxRef={a} /> <MicField><input /></MicField> <MicInput value="" />')).toBe(1);
    expect(isForm('<div className="form-group">')).toBe(true);
    expect(isForm('<div className="form-group-wide">')).toBe(false);
  });
});
