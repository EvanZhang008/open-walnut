/**
 * Keep the file's own bytes wherever the user did not edit.
 *
 * The WYSIWYG editor (tiptap-markdown) does not round-trip Markdown byte for byte:
 * serializing an untouched document rewrites `|---|` as `| --- |`, escapes `#` and
 * `~`, pads table rows, drops blank lines and the final newline. With saving always
 * live, every keystroke would write that whole rewrite to disk (2026-11-07 review:
 * one typed sentence changed 24 other lines of a 153-line note).
 *
 * The fix is a three-way merge with the editor's own normalization as the base:
 *   base   = serialize(parse(original))  what the editor makes of the file untouched
 *   ours   = serialize(current doc)      the same, plus the user's edits
 *   theirs = original                    the bytes on disk
 * Lines only normalization changed come from `theirs` (the original bytes); lines
 * the user changed come from `ours`. Where both touch the same lines (the user typed
 * into a table row the serializer also rewrote), the user's version wins.
 *
 * A line diff may pair up the wrong one of two blank lines, and the result then has a
 * paragraph twice or a deleted one back, so the caller checks that it means the same
 * document as `current` (components/notes/editor-keep-source.ts, which builds the note
 * block by block when it does not).
 */
import { diffWordsWithSpace, type diffArrays } from 'diff';
import { createThreeWayMerge, INLINE_BUDGET, INLINE_MAX_LINE, MAX_EDIT_LENGTH } from '@open-walnut/three-way-merge';
import { diffLineArrays } from './line-diff';
import { withLineEnds } from './markdown-copy-source';

const { threeWayMerge } = createThreeWayMerge(
  { diffArrays: diffLineArrays as unknown as typeof diffArrays, diffWordsWithSpace },
  { maxEditLength: MAX_EDIT_LENGTH, inlineMaxLine: INLINE_MAX_LINE, inlineBudget: INLINE_BUDGET },
);

export function keepUntouchedSource(original: string, normalized: string, current: string): string {
  if (current === normalized) return original;
  if (original === normalized) return current;
  const result = threeWayMerge(normalized, current, original);
  const merged = result.ok ? result.merged : result.oursText;
  // The merge ends every line one way: a file with CRLF has its own line ends back.
  return original.includes('\r') ? withLineEnds(original, merged.replace(/\r\n/g, () => '\n')) : merged;
}
