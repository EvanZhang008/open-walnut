/**
 * A three-way merge shown in the open editor at once, without rebuilding it: the caret, the
 * selection and the undo history stay, and the next save carries the other writer's change.
 * A locked note merges with mergeIntoEditor (useLockedNoteEditor.ts); a plain one shows what its
 * takeIn made (hooks/useNoteContent.ts, useGlobalNotes.ts).
 */
import type { Editor } from '@tiptap/core';
import type { Node as Doc } from '@tiptap/pm/model';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { MergeResult } from '@open-walnut/three-way-merge';
import { splitFrontmatter } from './frontmatter';
import { placeIn } from './caret-place';
import { fromOutside } from './extensions/outside-write';
import { loadDocument, loadsAs, setSource } from './editor-keep-source';
import { outsideSteps } from './outside-steps';
import { mergeOver } from './unsaved-words';

/** Put `body` (Markdown, no frontmatter) in `editor` with the selection beside the same words; nothing when it already shows that document. */
export function showInEditor(editor: Editor, body: string): void {
  // Saves keep the note's own bytes, so compare documents, not spellings.
  const shown = editor.storage.markdown.getMarkdown();
  if (body === shown || loadsAs(editor, body, shown)) { setSource(editor, body); return; } // what is not seen of it may still be new: a comment
  replaceDocument(editor, body);
}

/**
 * Make the document say `body`, with the selection beside the same words. It is no edit: nothing is saved
 * for it, and Ctrl+Z takes back what the person typed, never this. Only what differs is written
 * (outside-steps.ts), so a space just typed stays; the whole document when no such changes were found.
 */
export function replaceDocument(editor: Editor, body: string): void {
  setSource(editor, body);
  fromOutside(editor.view, () => {
    const now = loadDocument(editor, body);
    editor.view.dispatch((outsideSteps(editor.state, now) ?? replacedWhole(editor.state, now))
      .setMeta('addToHistory', false).setMeta('preventUpdate', true));
  });
}

function replacedWhole({ tr, doc, selection: { anchor, head } }: EditorState, now: Doc): Transaction {
  tr.replaceWith(0, doc.content.size, now.content);
  const place = placeIn(doc, tr.doc);
  return tr.setSelection(TextSelection.between(tr.doc.resolve(place(anchor)), tr.doc.resolve(place(head))));
}

export type EditorMerge =
  | { ok: true; merged: string; frontmatter: string; body: string }
  | Extract<MergeResult, { ok: false }>;

/**
 * Merge `ours` (the editor's text now, frontmatter included) with `theirs`, both made from `base`,
 * and show the merge in `editor` when it is open. Not ok when the two change the same lines.
 */
export function mergeIntoEditor(editor: Editor | null, base: string, ours: string, theirs: string): EditorMerge {
  const merge = mergeOver(base, [], ours, theirs);
  if (!merge.ok) return merge;
  const { frontmatter, body } = splitFrontmatter(merge.merged);
  if (editor && !editor.isDestroyed) showInEditor(editor, body);
  return { ok: true, merged: merge.merged, frontmatter, body };
}
