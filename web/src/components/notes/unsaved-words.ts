/**
 * The one rule for words a person typed into a note and the server does not have yet:
 *
 *   They have exactly one owner, with the version they were typed on (its text and its hash, always
 *   the pair). Nothing takes a newer version in, clears "unsaved" or lets a text go unless those
 *   words were saved, are merged into what is shown, or the person pressed to drop them.
 *
 * The owner is the open editor, or, with no editor on the note, a save sent until the server answers
 * (departed-note-save.ts, `leaveText`), or the hold that shows the text with its banner
 * (useNoteGone.ts). An editor opened on the note again shows the text on its way, and its first key
 * takes the text back. Every other version of an open note comes in through one function per hook,
 * `takeIn` (useNoteContent.ts, useGlobalNotes.ts), whoever brought it: an event, a read, a 409,
 * another view's save. It merges here.
 */
import { threeWayMerge, type MergeResult } from '@open-walnut/three-way-merge';
import type { Editor } from '@tiptap/core';
import { isOnlyId, joinTyped, splitFrontmatter, withoutNoteId } from './frontmatter';

/** A hash no version has. A save of text whose version is unknown names it: refused, so merged or kept beside, never written over a note. */
export const UNREAD_HASH = 'unread';

/**
 * A text already sent whose answer is not known: `landed` is what the note holds if that save got
 * through, `text` the words of this editor that are in it. Found in the note, it is no one else's change.
 */
export interface SentText {
  text: string;
  landed: string;
  /** Each time it was sent: whether it got through can be asked later, by a page that never had the answer (noteSaveLanded). */
  saves?: SaveId[];
}

/** In place of a text sent that is not known any more (a copy leaves the longest ones out): no note is it. */
export const TEXT_NOT_KNOWN = '\u0000';

/** A save of a note: the op id it goes out under, and the path it goes to. */
export interface SaveId { op: string; at: string }

/** The same words, whether or not the server has stamped the note's id on them. */
export const sameText = (a: string, b: string | null | undefined): boolean => b != null && withoutNoteId(a) === withoutNoteId(b);

/** A note with something in it, beyond the frontmatter the server gives a new one. */
export const hasText = (content: string): boolean => !!splitFrontmatter(content).body.trim();

/** `ours`, typed on `base`, merged with `theirs`; not ok when the two change the same lines, or nothing says what `ours` was typed on. */
export function mergeOver(base: string | null, sent: readonly SentText[], ours: string, theirs: string): MergeResult {
  if (sameText(ours, theirs)) return { ok: true, merged: theirs };
  const from = sent.find((s) => sameText(s.landed, theirs))?.text ?? base;
  if (from == null) return { ok: false, conflicts: 1, regions: [], overBudget: false, oursText: ours, theirsText: theirs };
  // The first save of a note gives it its frontmatter: no change of anyone's.
  const first = splitFrontmatter(from).frontmatter ? '' : splitFrontmatter(theirs).frontmatter;
  const { frontmatter, body } = splitFrontmatter(ours);
  // Typed in the raw view, and in the note by now: the server gave it the id.
  if (first && frontmatter && sameText(frontmatter, first)) return threeWayMerge(first + from, first + body, theirs, { idFrom: 'theirs' });
  const given = frontmatter && !isOnlyId(first) ? '' : first;
  return threeWayMerge(given + from, joinTyped(given, ours, from), theirs, { idFrom: 'theirs' });
}

/**
 * The pause before the note is read again when saves met another writer `merges` times in a row and the
 * words merged every time. It stands before the read, and what was read is saved at once: a pause
 * between the two is a gap for the other writer to come first again. Never given up: two writers who
 * leave each other's lines alone are no conflict, however often they meet (2026-12-27: the fourth
 * meeting in a row showed the conflict banner, and the words stayed out of the note though they merged).
 */
export const pauseBeforeRead = async (merges: number): Promise<void> => {
  // Not a round number, so a writer on a steady beat does not meet it every time.
  const ms = merges < 3 ? 0 : Math.min(130 * 2 ** (merges - 3), 1_700);
  if (ms) await new Promise((r) => { setTimeout(r, ms); });
};

/** Editors whose panel shows the note as raw text. `flush` puts the raw text not flushed yet into the editor, `text` only says it (null: none waits). */
interface RawText { flush: () => void; text: () => string | null }
const rawText = new WeakMap<Editor, RawText>();

export function bindRawText(editor: Editor, raw: RawText): void { rawText.set(editor, raw); }

/** The raw view's text the editor does not have yet, read without putting it in: null when it has all of it. */
export const waitingRawText = (editor: Editor): string | null => rawText.get(editor)?.text() ?? null;

/** Every read of an editor's text goes through this first (markdownKeepingSource), so the raw view's last keys are in it. */
export function settleRawText(editor: Editor): void {
  if (!editor.isDestroyed) rawText.get(editor)?.flush();
}
