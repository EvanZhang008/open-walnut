/**
 * The save of a note's text no editor holds any more: the note was left, or its page closed.
 *
 * It is sent until the server answers (api/keep-saving.ts), so a restart in that moment loses
 * nothing. When another save came first (409) it is merged three ways with the note as it is
 * now; when the two change the same lines the text is kept beside it, as "Name (restored).md".
 * Rejects when the server refuses the text for another reason (deleted, locked) or does not answer
 * within the limit: the caller holds it.
 */
import { threeWayMerge } from '@open-walnut/three-way-merge';
import { fetchNoteContent, saveNoteContent } from '@/api/notes-v2';
import { KEEP_SAVING_LIMIT_MS, keepSaving } from '@/api/keep-saving';
import { putCachedNote } from '@/stores/note-content-cache';
import { log } from '@/utils/log';
import { keepBeside } from '@/hooks/useNoteGone';
import { withoutNoteId } from './frontmatter';

/** The text left behind, and the bytes and hash it was made from. */
export interface DepartedEdit { text: string; base: string | null; hash: string | null }

/** Merges in a row before the text is kept beside the note instead. */
const MAX_MERGES = 3;
let seq = 0;

const same = (a: string, b: string | null) => b != null && withoutNoteId(a) === withoutNoteId(b);

/** `earlier`: a save of the same editor sent before this one; the text already contains it. */
export async function saveDepartedNote(path: string, edit: DepartedEdit, earlier: string | null = null): Promise<void> {
  // A key of its own: two visits of one note are two edits, and neither takes the other's place.
  const key = `departed-note:${++seq}`;
  // One limit over every step, so a restart in any of them is waited out and none goes on for ever.
  const giveUpAt = Date.now() + KEEP_SAVING_LIMIT_MS;
  const send = <T>(step: () => Promise<T>) => keepSaving(key, edit.text, 'Notes', step, giveUpAt);
  let cur = edit;
  for (let tries = 0; ; tries++) {
    const { text, base, hash } = cur;
    try {
      // No origin: the editor, open on the note again, takes these bytes as another view's save.
      const r = await send(() => saveNoteContent(path, text, hash ?? undefined));
      putCachedNote(path, { content: text, updatedAt: r.updatedAt, contentHash: r.contentHash });
      return;
    } catch (err) {
      if ((err as { status?: unknown } | null)?.status !== 409) throw err;
    }
    const theirs = await send(() => fetchNoteContent(path));
    // An earlier attempt landed and only its answer was lost.
    if (same(theirs.content, text)) return;
    let merged: string | null = same(theirs.content, earlier) ? text : null;
    if (merged == null && base != null && tries < MAX_MERGES) {
      const m = threeWayMerge(base, text, theirs.content, { idFrom: 'theirs' });
      if (m.ok) merged = m.merged;
    }
    if (merged == null) {
      const to = await keepBeside(path, text, send);
      if (!to) throw new Error('Every restored name of this note is taken.');
      log.warn('notes', 'text left behind met a newer version of its note, kept beside it', { path, to });
      return;
    }
    cur = { text: merged, base: theirs.content, hash: theirs.contentHash };
  }
}
