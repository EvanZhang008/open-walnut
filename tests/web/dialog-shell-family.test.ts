/**
 * A form that opens over the page is the family's dialog, not a shell of its own.
 *
 * 2026-12-25, the UI audit, measured at 1280 px beside the shortcuts dialog: the routine form and
 * the Tasks page's task form were the last two on the old shell (`modal-overlay` > `modal card`):
 * 12 px corners against 16, a 4 px blur against 2, layer 200 against the dialog layer, a card's
 * hairline shadow, sides of 16 and 20 px against 22; the task form's title was 19.5 px bold against
 * 15 px semibold, it had no close key, and Escape did not close it.
 *
 * Read here: the old shell's two classes are gone from the style sheets and from the markup, and
 * the two forms wear the family's classes (overlay-family.css: `wn-scrim`, `wn-dialog`,
 * `wn-dialog-head`, `app-modal-title`, `wn-dialog-close`) and take Escape and the scroll lock from
 * `useModalOverlay`. A NEW dialog on the old shell fails the first two tests.
 *
 * A failed save is said inside the dialog (`wn-form-error`): the notice corner is on a layer under
 * a dialog's scrim, so a notice alone would be dimmed, and a press on it would close the form.
 *
 * What this does not see: a class named in an expression (`className={'modal card'}`, a
 * conditional, a word inside `${...}`), and a new shell under a new name (the overlay family's
 * ratchet counts those: tests/web/overlay-family-ratchet.test.ts). The first test still fails on
 * any style rule that would draw the old shell.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { walk, scanCss, type Decl } from './css-scan';

const ROOT = join(__dirname, '..', '..');
const WEB = join(ROOT, 'web', 'src');
const rel = (p: string) => relative(WEB, p).split('\\').join('/');

/** The old shell's classes: a full-window layer and a panel, each drawn by its own rule. */
const OLD_SHELL = ['modal-overlay', 'modal'];
const namesOldShell = (text: string) => OLD_SHELL.filter((c) => new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(text));

/** The class words of every `className` whose value is a string or a template in one file. */
function classNames(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/className=(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/g)) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
}

describe('a dialog is the family\'s, not the old modal shell', () => {
  it('no style sheet draws the old shell', () => {
    const decls: Decl[] = walk(WEB, ['.css']).flatMap((f) => scanCss(rel(f), readFileSync(f, 'utf8')));
    const hits = new Set<string>();
    for (const d of decls) for (const sel of d.selectors) {
      const classes = [...sel.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]!);
      for (const c of classes) if (OLD_SHELL.includes(c)) hits.add(`${d.file}:${d.line} ${sel.trim()}`);
    }
    expect([...hits], 'a rule for the old shell: use wn-scrim and wn-dialog (overlay-family.css)').toEqual([]);
  });

  it('no component wears the old shell', () => {
    const hits: string[] = [];
    for (const f of walk(WEB, ['.tsx'])) {
      for (const value of classNames(readFileSync(f, 'utf8'))) {
        const found = namesOldShell(value.replace(/\$\{[^}]*\}/g, ' '));
        if (found.length) hits.push(`${rel(f)}: className "${value}" (${found.join(', ')})`);
      }
    }
    expect(hits, 'a dialog on the old shell: use app-modal-overlay wn-scrim > app-modal wn-dialog').toEqual([]);
  });

  it('the scan reads a class word, not a part of one', () => {
    expect(namesOldShell('app-modal-overlay wn-scrim')).toEqual([]);
    expect(namesOldShell('app-modal routine-modal wn-dialog')).toEqual([]);
    expect(namesOldShell('modal card')).toEqual(['modal']);
    expect(namesOldShell('modal-overlay')).toEqual(['modal-overlay']);
    expect(classNames('<div className={`a ${b ? "c" : ""}`}><i className="d e" />')).toEqual(['a ${b ? "c" : ""}', 'd e']);
  });

  it.each([
    ['components/routines/RoutineForm.tsx', 'routine-modal', 'routine-modal-header'],
    ['components/tasks/TaskForm.tsx', 'task-form-modal', 'task-form-head'],
  ])('%s is a family dialog', (file, panel, head) => {
    const src = readFileSync(join(WEB, file), 'utf8');
    const names = classNames(src);
    const wearing = (own: string) => names.find((n) => new RegExp(`(?<![\\w-])${own}(?![\\w-])`).test(n)) ?? '';
    expect(names.some((n) => /(?<![\w-])app-modal-overlay(?![\w-])/.test(n) && /(?<![\w-])wn-scrim(?![\w-])/.test(n)), 'its layer').toBe(true);
    expect(wearing(panel), 'its panel').toMatch(/(?<![\w-])app-modal(?![\w-]).*(?<![\w-])wn-dialog(?![\w-])/);
    expect(wearing(head), 'its head').toMatch(/(?<![\w-])wn-dialog-head(?![\w-])/);
    expect(names.some((n) => n.trim() === 'app-modal-title'), 'its title').toBe(true);
    expect(names.some((n) => /^btn btn-icon wn-dialog-close$/.test(n.trim())), 'its close key').toBe(true);
    expect(src, 'its panel says it is a dialog').toMatch(/role="dialog" aria-modal="true"/);
    expect(src, 'Escape and the scroll lock are the family\'s').toMatch(/useModalOverlay\(/);
    expect(src, 'no Escape listener of its own').not.toMatch(/addEventListener\('keydown'/);
    expect(names.some((n) => /(?<![\w-])wn-form-error(?![\w-])/.test(n)), 'a failed save is said inside the dialog').toBe(true);
  });
});
