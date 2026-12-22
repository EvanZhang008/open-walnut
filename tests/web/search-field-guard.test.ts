/**
 * A bare <input> is not a search (standard.md, "Inputs": "Never build a search bar of your own").
 * SearchField draws a search with the mic; ExactSearchField draws the same box, magnifier and
 * clear key for a search that matches exact characters and is never dictated.
 *
 * 2026-12-22, the UI audit: Passwords drew a bar of its own (32 px, its own fill and corner, the
 * browser's blue clear cross) under a head that Org, Notes and Memory follow with the 34 px field,
 * and the workflow overview's agent search was a bare box with no magnifier.
 *
 * Read from source: every <input> that says it is a search (`type="search"`, the draft system's
 * `data-no-draft="search"`, or a placeholder or label that starts with Search, Find or Filter).
 * A file may hold only as many as it is named for below, each with what the box is instead; a
 * name with fewer boxes left fails too. SearchField.tsx's own boxes are not read: they take their
 * type from the caller.
 *
 * A <MicInput> that says it is a search is read the same way (2026-12-22: the Home board, the
 * calendar rail, the Ask Walnut drawer and a plugin's task view each drew a box with the mic and
 * no magnifier or clear key, the drawer in a frame of its own). The ones left are named below by
 * their kind: a palette's top row, a form's finder, a menu's filter.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { walk } from './css-scan';
import { WEB_SRC } from './compose-voice-scan';

/** Bare boxes that find something and are not the search field: how many a file holds, and what they are. */
const NOT_THE_FIELD: Record<string, [number, string]> = {
  'apps/mail/MailAccountFolders.tsx': [1, 'stands in for the folder rows it filters: as tall as a row, its words in the folder text column (mail.css)'],
  'components/common/FileSearchBar.tsx': [1, 'the find bar over a file: its count, its case key and its previous and next keys stand in the bar'],
  'components/common/PdfFind.tsx': [1, 'the find bar over a PDF, beside its count and its previous and next keys'],
  'components/sessions/DiffComparePicker.tsx': [1, "a picker's filter: a combobox over the list under it"],
  'components/sessions/DraftSourcePackages.tsx': [1, 'no search: a box that adds a package, under the draft reason of a search'],
  'components/sessions/ModelPicker.tsx': [1, "a picker's filter, held at the top of the column it filters"],
  'components/sessions/SessionWebView.tsx': [1, 'no search: the address box of the web view, under the draft reason of a search'],
  'components/settings/sections/ReposSection.tsx': [1, 'an unused component: the pane left Settings'],
};

const PALETTE = "a palette's top row: the words stand bare over the list, with the row's own magnifier";
const FINDER = "a form's finder: a field of the form that finds what the form names";
const MENU = "a menu's filter: it narrows the rows of the menu it stands in";
/** <MicInput> boxes that find something and are not drawn by SearchField: how many a file holds, and their kind. */
const MIC_NOT_THE_FIELD: Record<string, [number, string]> = {
  'components/inbox/ItemTaskSelector.tsx': [1, FINDER],
  'components/notes/slash-commands/TaskSearchPanel.tsx': [1, PALETTE],
  'components/org/OrgRouterSettings.tsx': [1, FINDER],
  'components/org/OrgRouterSetup.tsx': [1, FINDER],
  'components/org/RouterFolderPicker.tsx': [1, FINDER],
  'components/quickbar/QuickBarPicker.tsx': [1, PALETTE],
  'components/routines/RoutineTaskField.tsx': [1, FINDER],
  'components/sessions/SessionSearchPanel.tsx': [1, PALETTE],
  'components/settings/sections/TriageRoutingRules.tsx': [1, FINDER],
  'components/tasks/AdoptWorkerFlyout.tsx': [1, MENU],
  'components/tasks/CursorFlyout.tsx': [1, MENU],
  'components/tasks/ReleaseWorkerFlyout.tsx': [1, MENU],
  'components/tasks/TaskDetailEdits.tsx': [1, FINDER],
  'components/tasks/TaskKebabMenu.tsx': [1, MENU],
  'components/tasks/TasksPageTable.tsx': [1, MENU],
  'components/tasks/ViewDropdown.tsx': [1, PALETTE],
  'components/topics/MemberPicker.tsx': [1, FINDER],
  'focus-spaces/SpaceForm.tsx': [2, FINDER],
};

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

/** Every string an attribute can hold: its literal, or each string inside its expression (both
 *  arms of a conditional, the head of a template). */
function attrStrings(el: Opening, name: string): string[] {
  const a = el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
  const init = a?.initializer;
  if (!init) return [];
  if (ts.isStringLiteral(init)) return [init.text];
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.push(n.text);
    else if (ts.isTemplateExpression(n)) { out.push(n.head.text); n.forEachChild(visit); }
    else n.forEachChild(visit);
  };
  if (ts.isJsxExpression(init) && init.expression) visit(init.expression);
  return out;
}

const SAYS_SEARCH = /^\s*(Search|Find|Filter)\b/;

/** The elements of one tag (<input> by default) in a file that say they are a search, as `line: what says so`. */
export function searchInputsOf(file: string, source: string, tag = 'input'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && n.tagName.getText() === tag) {
      const said = attrStrings(n, 'type').includes('search') ? 'type="search"'
        : attrStrings(n, 'data-no-draft').includes('search') ? 'data-no-draft="search"'
          : (['placeholder', 'aria-label'] as const).flatMap((name) => attrStrings(n, name)).find((v) => SAYS_SEARCH.test(v));
      if (said) out.push(`${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${said}`);
    }
    n.forEachChild(visit);
  };
  visit(sf);
  return out;
}

const FIELD_HOME = 'components/common/SearchField.tsx';
const found = new Map<string, string[]>();
const foundMic = new Map<string, string[]>();
for (const full of walk(WEB_SRC, ['.tsx'])) {
  const rel = path.relative(WEB_SRC, full);
  if (/\.test\./.test(rel) || rel === FIELD_HOME) continue;
  const source = fs.readFileSync(full, 'utf8');
  const inputs = searchInputsOf(rel, source);
  if (inputs.length) found.set(rel, inputs);
  const mics = searchInputsOf(rel, source, 'MicInput');
  if (mics.length) foundMic.set(rel, mics);
}

describe('a bare <input> is not a search', () => {
  it('the scan reads a search by its type, its draft reason, its placeholder or its label', () => {
    expect(searchInputsOf('a.tsx', 'const a = <input type="search" value={q} onChange={(e) => set(e.target.value)} />')).toEqual(['1: type="search"']);
    expect(searchInputsOf('a.tsx', 'const a = <input data-no-draft="search" placeholder={placeholder} />')).toEqual(['1: data-no-draft="search"']);
    expect(searchInputsOf('a.tsx', 'const a = <input type="text" placeholder="Filter branches" />')).toEqual(['1: Filter branches']);
    expect(searchInputsOf('a.tsx', 'const a = <input aria-label={`Find ${what}`} />')).toEqual(['1: Find ']);
    expect(searchInputsOf('a.tsx', "const a = <input type={'search'} />")).toEqual(['1: type="search"']);
    expect(searchInputsOf('a.tsx', "const a = <input placeholder={store ? 'Name' : 'Search the store'} />")).toEqual(['1: Search the store']);
    expect(searchInputsOf('a.tsx', 'const a = <><input placeholder="Name" /><SearchField placeholder="Search notes" /></>')).toEqual([]);
    expect(searchInputsOf('a.tsx', 'const a = <><MicInput placeholder="Filter…" value={q} setText={setQ} /><MicInput placeholder="Name" /></>', 'MicInput')).toEqual(['1: Filter…']);
  });

  it('no file draws a search box of its own, and a named file no more than it is named for', () => {
    const own = [...found.entries()]
      .filter(([file, inputs]) => inputs.length > (NOT_THE_FIELD[file]?.[0] ?? 0))
      .map(([file, inputs]) => `${file}:${inputs.join(', ')}`);
    expect(own, 'draw it with SearchField, or with ExactSearchField where the words are exact characters (SearchField.tsx)').toEqual([]);
  });

  it.each(Object.entries(NOT_THE_FIELD))('%s still holds the boxes it is named for', (file, [count]) => {
    expect((found.get(file) ?? []).length, `${file}: lower its count in NOT_THE_FIELD, or take its name out`).toBe(count);
  });

  it('no file draws a search with the mic outside SearchField, and a named file no more than it is named for', () => {
    const own = [...foundMic.entries()]
      .filter(([file, inputs]) => inputs.length > (MIC_NOT_THE_FIELD[file]?.[0] ?? 0))
      .map(([file, inputs]) => `${file}:${inputs.join(', ')}`);
    expect(own, 'draw it with SearchField (SearchField.tsx): the box, the magnifier, the clear key and the mic').toEqual([]);
  });

  it.each(Object.entries(MIC_NOT_THE_FIELD))('%s still holds the mic boxes it is named for', (file, [count]) => {
    expect((foundMic.get(file) ?? []).length, `${file}: lower its count in MIC_NOT_THE_FIELD, or take its name out`).toBe(count);
  });
});
