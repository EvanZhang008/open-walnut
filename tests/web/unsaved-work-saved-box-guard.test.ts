/**
 * Guard: a box that saves itself is never "Unsent text" while it shows what it saved.
 *
 * 2026-12-19 (installed-app-update.spec.ts, red in 5 of 9 main CI runs): the restart dialog
 * listed "Unsent text" beside the Scratchpad's save, two rows with two "Go there" buttons. The
 * second row was the phone task detail's title box (PhoneTaskDetailHead.tsx): it holds the
 * task's title from the moment the detail opens, and the page-wide scan (utils/unsaved-work.ts)
 * counts every non-empty `<textarea>` nobody's draft store claims. So every restart with a task
 * open on a phone named words nobody typed. A box that saves itself now says when what it shows
 * is what it saved (`data-walnut-saved`), and the scan skips it while it says so.
 *
 * The class: a `<textarea data-no-draft="autosave">`, a box that writes its words somewhere
 * itself instead of the draft store. The scan cannot tell its saved words from typed ones, so
 * each one either carries `data-walnut-saved={...}` (bound to "what I show is what I saved") or is
 * listed below with why counting it is right. A new one fails here until someone decides.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { listUnsavedWork } from '../../web/src/utils/unsaved-work';

const WEB_SRC = path.resolve(__dirname, '../../web/src');

/** Autosave boxes still counted while they show words, each with why that is right. */
const STILL_COUNTED: Record<string, string> = {
  'components/settings/sections/RemoteHostSshRow.tsx': 'drawn only while its host row is open for editing or not saved yet; its words wait for that row\'s Save',
  'components/board/kanban/KanbanCardEditor.tsx': 'drawn only while a card is being edited; leaving the editor is what saves it',
  'apps/mail/compose/ComposerPanel.tsx': 'a mail body being written; its draft is the mail store\'s, which this scan does not read',
};

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...tsxFiles(full));
    else if (name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

/** Every `<textarea ...>` opening tag in a file (up to its `>` outside braces). */
function textareaTags(src: string): string[] {
  const out: string[] = [];
  const start = /<textarea\b/g;
  let m: RegExpExecArray | null;
  while ((m = start.exec(src))) {
    let i = m.index + '<textarea'.length;
    for (let depth = 0, quote = ''; i < src.length; i++) {
      const c = src[i];
      // A quoted attribute value outside braces may hold a `>` (placeholder="a > b").
      if (quote) { if (c === quote) quote = ''; continue; }
      if (depth === 0 && (c === '"' || c === "'")) { quote = c; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    out.push(src.slice(m.index, i + 1));
  }
  return out;
}

function list(html: string, activeSelector?: string) {
  const { window, document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
  Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {} } });
  const doc = document as unknown as Document;
  return listUnsavedWork(doc, activeSelector ? doc.querySelector(activeSelector) : null);
}

describe('a box that saves itself is not unsent text while it shows what it saved', () => {
  it('a title box showing the saved title holds nothing; the same box with typed words does', () => {
    const head = (saved: boolean, text: string) => `<div class="task-detail-modal"><div class="phone-detail-head">
      <textarea data-no-draft="autosave"${saved ? ' data-walnut-saved=""' : ''} aria-label="Title">${text}</textarea></div></div>
      <div class="scratchpad-host"><div class="global-notes-section"><span class="global-notes-saving">Saving...</span></div></div>`;
    // The restart dialog lists one row per thing a restart loses: here only the Scratchpad.
    expect(list(head(true, 'Finished marmalade task')).map((i) => i.what)).toEqual(['A note that is still saving']);
    expect(list(head(true, 'Finished marmalade task'), 'textarea')).toHaveLength(1);
    expect(list(head(false, 'Finished marmalade task, renamed')).map((i) => i.what)).toEqual(['Unsent text', 'A note that is still saving']);
  });

  it('every autosave text box in web/src says when its words are saved, or is listed with why it counts', () => {
    const unmarked: string[] = [];
    const listed = new Set<string>();
    for (const file of tsxFiles(WEB_SRC)) {
      const rel = path.relative(WEB_SRC, file);
      for (const tag of textareaTags(readFileSync(file, 'utf8'))) {
        // The mark is bound to state (an expression): a constant one would hide typed words for good.
        if (!/data-no-draft="autosave"/.test(tag) || /\bdata-walnut-saved=\{/.test(tag)) continue;
        if (STILL_COUNTED[rel]) listed.add(rel);
        else unmarked.push(rel);
      }
    }
    expect(unmarked, 'mark the box with data-walnut-saved while it shows what it saved (utils/unsaved-work.ts SAVED_BOX), or list it in STILL_COUNTED with why').toEqual([]);
    // A listed file that no longer has such a box leaves the list.
    expect([...listed].sort()).toEqual(Object.keys(STILL_COUNTED).sort());
  });
});
