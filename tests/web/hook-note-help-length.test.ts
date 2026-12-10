/**
 * A hook's note is one short help line in Settings.
 *
 * The Hooks pane draws each hook's `note` as a row's help line (web/src/components/settings/sections/
 * HooksSection.tsx, the "Note" row), and a help line is at most HELP_MAX characters. The source ratchet
 * (ui-words-ratchet.test.ts) reads only `help="..."` literals, so a note is measured once drawn, by the
 * browser test tests/e2e/browser/settings-help-short.spec.ts, which no land runs. 2026-12-09: a reword of the
 * note of `session-only-cron-policy` (src/core/hooks/daemon-policies.ts) made it 121 characters and main
 * went red in the next browser run.
 *
 * The notes are read from the source of every file under src/core/hooks (daemon-policies.ts, registry.ts and
 * any added later), so a hook written tomorrow is measured too. The longer part belongs in `noteDetail`,
 * which the row shows on hover.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { hookDescription } from '../../web/src/components/settings/sections/hook-text.js';
import { HELP_MAX } from './ui-words-scan.js';

const DIR = path.resolve(__dirname, '../../src/core/hooks');

/** Every `note: '...'` of a file, with a `note: SOME_CONST` read from that file's own `const SOME_CONST = '...'`. */
function notesOf(file: string): Array<{ where: string; note: string }> {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const consts = new Map<string, string>();
  const textOf = (e: ts.Expression): string | undefined =>
    ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) ? e.text : ts.isIdentifier(e) ? consts.get(e.text) : undefined;
  const out: Array<{ where: string; note: string }> = [];
  const unread: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const text = textOf(node.initializer);
      if (text !== undefined) consts.set(node.name.text, text);
    }
    if (ts.isPropertyAssignment(node) && node.name.getText(sf) === 'note') {
      const where = `${path.basename(file)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
      const text = textOf(node.initializer);
      // `note: policy.note` passes another entry's note on: that one is measured where it is written.
      if (text !== undefined) out.push({ where, note: text });
      else if (!ts.isPropertyAccessExpression(node.initializer)) unread.push(where);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (unread.length) throw new Error(`a hook note this test cannot read (write it as a string, or a const of the same file): ${unread.join(', ')}`);
  return out;
}

describe('a hook note fits a Settings help line', () => {
  const files = fs.readdirSync(DIR).filter((n) => n.endsWith('.ts') && !n.endsWith('.d.ts')).map((n) => path.join(DIR, n));
  const notes = files.flatMap(notesOf);

  it('reads the notes from the source', () => {
    expect(files.map((f) => path.basename(f))).toEqual(expect.arrayContaining(['daemon-policies.ts', 'registry.ts']));
    expect(notes.length).toBeGreaterThanOrEqual(8);
    expect(notes.some((n) => n.note.startsWith('Pushed hot to connected hosts'))).toBe(true);
  });

  it(`none is over ${HELP_MAX} characters as the pane draws it`, () => {
    const long = notes.map((n) => ({ ...n, drawn: hookDescription(n.note) })).filter((n) => n.drawn.length > HELP_MAX)
      .map((n) => `${n.where}: ${n.drawn.length} chars: ${n.drawn}`);
    expect(long, 'shorten the note; the rest goes in noteDetail (shown on hover)').toEqual([]);
  });
});
