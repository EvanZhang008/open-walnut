/**
 * Bring back the words a page that is gone left unsaved (unsaved-copies.ts): each text goes into its
 * note as it would have from the page itself (departed-note-save.ts): merged with the note as it is
 * now, or beside it when the same lines changed. What cannot be saved is held for when the note is
 * opened. A field's text goes to the field, open or not (useNoteGone.ts giveFieldText).
 *
 * One rule for every text of a copy: it gets its new owner in this page first (which writes a copy of
 * its own before anything else), and only then the old copy goes.
 */
import { createNote } from '@/api/notes-v2';
import { dropHeld, giveFieldText, hadFromStart, heldDraft, isFieldKey, keepAllBeside, keepBeside, setHeld } from '@/hooks/useNoteGone';
import { log } from '@/utils/log';
import { saveLeftText } from './departed-note-save';
import { copiesLeft, dropLeftCopy, type UnsavedCopy } from './unsaved-copies';
import { UNREAD_HASH } from './unsaved-words';

/** A text that is in a note of its own now, and why: the same lines changed, the note was deleted, or that is all it was ever going to be. */
export interface KeptBeside { path: string; beside: string; why: 'changed' | 'deleted' | 'apart' }
/** `where` settles once the text is in its note, beside it (named) or held. */
type Handed = { where: Promise<KeptBeside | null> };

/** Hand one text to its new owner in this page. */
async function hand(path: string, text: Pick<UnsavedCopy, 'md' | 'base' | 'hash'>): Promise<Handed> {
  const { md, base, hash } = text;
  const done: Handed = { where: Promise.resolve(null) };
  if (hadFromStart(path, md)) {
    // A reload: this page held the text from its start, and what came of it since is newer than the copy.
    const held = heldDraft(path);
    if (held) setHeld(path, held);
    return done;
  }
  if (base === null && hash === null) return { where: keepAllBeside(path, [md]).then(([beside]) => (beside ? { path, beside, why: 'apart' } : null)) };
  if (isFieldKey(path)) return { where: giveFieldText(path, { md, base, hash, stillThere: true }).then((beside) => (beside ? { path, beside, why: 'apart' } : null)) };
  // Its first save never landed: the note is made now, unless someone made it meanwhile. A file with no text
  // is the one its page made; one with text is another note, and the words go beside it (departed-note-save.ts).
  const neverWritten = hash === null || (base === '' && hash === UNREAD_HASH);
  if (neverWritten && await createNote(path, md).then(() => true, () => false)) return done;
  const left = saveLeftText(path, { text: md, base, hash: hash ?? UNREAD_HASH }, []);
  return {
    where: left.done.then(async ({ beside }) => {
      if (beside) return { path, beside, why: neverWritten ? 'apart' : 'changed' };
      const now = heldDraft(path);
      if (now?.md !== md || now.stillThere) return null;
      // Deleted meanwhile: no list shows the note, so nobody would open it to find the text.
      const to = await keepBeside(path, md).catch(() => null);
      if (to) dropHeld(path);
      return to ? { path, beside: to, why: 'deleted' } : null;
    }),
  };
}

let ran = false;
/** Once per page. `tell`: a text went in a note of its own, where the person would not look for it by themselves. */
export async function recoverUnsavedNotes(tell: (r: KeptBeside) => void): Promise<void> {
  if (ran) return;
  ran = true;
  for (const copy of await copiesLeft()) {
    const { path } = copy;
    try {
      const handed: Handed[] = [];
      for (const md of copy.older ?? []) handed.push(await hand(path, { md, base: null, hash: null }));
      handed.push(await hand(path, copy));
      await dropLeftCopy(copy);
      for (const { where } of handed) {
        const r = await where;
        log.info('notes', 'unsaved words of a page that is gone brought back', { path, beside: r?.beside ?? null, held: heldDraft(path) !== undefined });
        if (r) tell(r);
      }
    } catch (err) {
      log.warn('notes', 'unsaved words of a page that is gone could not be brought back, their copy stays', { path, error: String(err) });
    }
  }
}
/** Test seam: the next call runs again. */
export function resetRecoverForTests(): void { ran = false; }
