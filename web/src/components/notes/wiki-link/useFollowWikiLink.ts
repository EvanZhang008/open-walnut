import { useCallback, useEffect, useRef } from 'react';
import type { NoteListItem, NotesList } from '@/api/notes-v2';
import { resolveWikiLinkTarget } from './resolve-wiki-link';

/** `mayCreate`: no note has this name, by a whole list of them, so the page may open it empty to write. */
export interface FollowOptions { mayCreate?: true }
export type FollowLink = (path: string, opts?: FollowOptions) => void;

/**
 * Follow a clicked `[[link]]`: open its note, let the person pick among several, or, when no note has
 * the name, open it to be written (the wiki way).
 *
 * While the notes list cannot say that a note is not there (NotesList.unfinished) a link it does not
 * have opens nothing yet: it is followed when a whole list comes, unless the person has pressed
 * anything else by then (they moved on, and the page would turn under their hands).
 */
export function useFollowWikiLink({ list, navigate, onAmbiguous, onUnknown }: {
  list: NotesList;
  navigate?: FollowLink;
  onAmbiguous: (target: string, candidates: NoteListItem[]) => void;
  /** A link was followed that the list cannot answer for: ask for the list again. */
  onUnknown?: () => void;
}): (target: string) => void {
  const now = useRef({ list, navigate, onAmbiguous, onUnknown });
  now.current = { list, navigate, onAmbiguous, onUnknown };
  const waiting = useRef<{ target: string; stop: () => void } | null>(null);
  const drop = useCallback(() => { waiting.current?.stop(); waiting.current = null; }, []);

  const follow = useCallback((target: string) => {
    drop();
    const { list: notes, navigate: open, onAmbiguous: pick, onUnknown: ask } = now.current;
    const res = resolveWikiLinkTarget(target, notes);
    if (res.kind === 'resolved') open?.(res.note.path);
    else if (res.kind === 'ambiguous') pick(target, res.candidates);
    // The backend assigns an id on the first save; an id is never in link text.
    else if (res.kind === 'unresolved') open?.(`${target}.md`, { mayCreate: true });
    else {
      document.addEventListener('pointerdown', drop, true);
      document.addEventListener('keydown', drop, true);
      waiting.current = {
        target,
        stop: () => {
          document.removeEventListener('pointerdown', drop, true);
          document.removeEventListener('keydown', drop, true);
        },
      };
      ask?.();
    }
  }, [drop]);

  useEffect(() => {
    if (waiting.current && !list.unfinished) follow(waiting.current.target);
  }, [list, follow]);
  useEffect(() => drop, [drop]);

  return follow;
}
