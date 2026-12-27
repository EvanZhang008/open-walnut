/**
 * A three-way merge shown in the open editor at once, without rebuilding it: the caret, the
 * selection and the undo history stay, and the next save carries the other writer's change.
 * A locked note merges with mergeIntoEditor (useLockedNoteEditor.ts); a plain one shows what its
 * takeIn made (hooks/useNoteContent.ts, useGlobalNotes.ts).
 */
import type { Editor } from '@tiptap/core';
import type { MergeResult } from '@open-walnut/three-way-merge';
import { splitFrontmatter } from './frontmatter';
import { placeIn } from './caret-place';
import { fromOutside } from './extensions/outside-write';
import { loadsAs } from './editor-keep-source';
import { mergeOver } from './unsaved-words';
import { normalizeForEditor } from './notes-content-preprocess';
import { entityRefsToMarkdownLinks } from '@/utils/markdown';

/** Put `body` (Markdown, no frontmatter) in `editor` with the selection beside the same words; nothing when it already shows that document. */
export function showInEditor(editor: Editor, body: string): void {
  // Saves keep the note's own bytes, so compare documents, not spellings.
  const shown = editor.storage.markdown.getMarkdown();
  if (body === shown || loadsAs(editor, body, shown)) return;
  replaceDocument(editor, body);
}

/** Put `body` in place of the document, with the selection beside the same words. It is no edit: nothing is saved for it. */
export function replaceDocument(editor: Editor, body: string): void {
  fromOutside(editor.view, () => {
    const { selection: { from, to }, doc: before } = editor.state;
    // Normalized on the way in (an orphan checkbox), or `- [ ]` alone would not parse as one.
    editor.commands.setContent(normalizeForEditor(entityRefsToMarkdownLinks(body)), { emitUpdate: false });
    const place = placeIn(before, editor.state.doc);
    editor.commands.setTextSelection({ from: place(from), to: place(to) });
  });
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
