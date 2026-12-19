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
 * each one either carries `data-walnut-saved={...}` bound to "what I show is what I saved" (a
 * literal such as `{true}` would hide typed words for good) or is listed below with why counting
 * it is right. A new one fails here until someone decides.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { listUnsavedWork } from '../../web/src/utils/unsaved-work';
import { files } from './helpers/source-reading';
import { boundExpression, openingTags, topLevelProps } from './jsx-scan';

const WEB_SRC = path.resolve(__dirname, '../../web/src');

/** Autosave boxes still counted while they show words, each with why that is right. */
const STILL_COUNTED: Record<string, string> = {
  'components/settings/sections/RemoteHostSshRow.tsx': 'drawn only while its host row is open for editing or not saved yet; its words wait for that row\'s Save',
  'components/board/kanban/KanbanCardEditor.tsx': 'drawn only while a card is being edited; leaving the editor is what saves it',
  'apps/mail/compose/ComposerPanel.tsx': 'a mail body being written; its draft is the mail store\'s, which this scan does not read',
};

/** Each `<textarea data-no-draft="autosave">` in a source, and whether it marks its saved words. */
function autosaveBoxes(src: string): Array<{ tag: string; marked: boolean }> {
  return openingTags(src, 'textarea', true).flatMap((tag) => {
    const props = topLevelProps(tag);
    return props.get('data-no-draft') === '"autosave"' ? [{ tag, marked: boundExpression(props.get('data-walnut-saved')) }] : [];
  });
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
    for (const file of files(WEB_SRC).filter((f) => f.endsWith('.tsx'))) {
      const rel = path.relative(WEB_SRC, file);
      for (const box of autosaveBoxes(readFileSync(file, 'utf8'))) {
        if (box.marked) continue;
        if (STILL_COUNTED[rel]) listed.add(rel);
        else unmarked.push(rel);
      }
    }
    expect(unmarked, 'mark the box with data-walnut-saved={<what it shows is what it saved>} (utils/unsaved-work.ts SAVED_BOX), or list it in STILL_COUNTED with why').toEqual([]);
    // A listed file that no longer has such a box leaves the list.
    expect([...listed].sort()).toEqual(Object.keys(STILL_COUNTED).sort());
  });

  it('the scan reads a tag with a comment in it, and a mark that binds no state does not count', () => {
    // A comment between the props, with an apostrophe and a `>`, ends neither the tag nor the scan.
    const boxes = autosaveBoxes(`<textarea data-no-draft="autosave"
        // The task's own title > words nobody typed
        /* it's saved */ data-walnut-saved={draft === title ? '' : undefined}
        value={draft}
      />
      <p>It's after the box</p>
      <textarea data-no-draft="autosave" value={body} />`);
    expect(boxes.map((b) => b.marked)).toEqual([true, false]);
    expect(boxes[0]!.tag).toMatch(/value=\{draft\}\s*\/>$/);
    // The real phone title box, whose comment has an apostrophe: its tag ends at its own `/>`.
    const phone = autosaveBoxes(readFileSync(path.join(WEB_SRC, 'components/tasks/PhoneTaskDetailHead.tsx'), 'utf8'));
    expect(phone.map((b) => b.marked)).toEqual([true]);
    expect(phone[0]!.tag).not.toContain('</MicField>');
    for (const constant of ['""', '{true}', '{false}', "{''}", '{"yes"}', '{1}', '{undefined}', '']) {
      const tag = `<textarea data-no-draft="autosave" data-walnut-saved${constant ? `=${constant}` : ''} />`;
      expect(autosaveBoxes(tag).map((b) => b.marked), tag).toEqual([false]);
    }
  });
});
