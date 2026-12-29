import { useEffect, useRef } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { NoteListItem, NotesList } from '@/api/notes-v2';
import { listIsCurrent } from '@/stores/notes-corpus-store';
import { resolveWikiLinkTarget } from './resolve-wiki-link';

/** `mayCreate`: no note has this name, by a whole list of them, so the page may open it empty to write. */
export interface FollowOptions { mayCreate?: true }
export type FollowLink = (path: string, opts?: FollowOptions) => void;

const MODIFIERS = new Set(['Meta', 'Control', 'Alt', 'Shift']);
/** A key held down, or one that does nothing by itself (Cmd or Ctrl, on the way to another app): the person did not move on. */
export const isIdleKey = (e: Event): boolean =>
  e.type === 'keydown' && ((e as KeyboardEvent).repeat || MODIFIERS.has((e as KeyboardEvent).key));

/**
 * Follow a clicked `[[link]]`: open its note, let the person pick among several, or, when no note has
 * the name, open it to be written (the wiki way).
 *
 * While the notes list cannot say that a note is not there (NotesList.unfinished, or listIsCurrent says
 * that it is an old one) a link it does not have opens nothing yet: it is followed when a whole list comes,
 * unless the person has pressed anything else by then (they moved on, and the page would turn under
 * their hands). The second press of a double click is no other press, nor is a key held down, or one
 * that does nothing by itself (Cmd or Ctrl, on the way to another app).
 */
export function useFollowWikiLink({ list, navigate, onAmbiguous, onUnknown }: {
  list: NotesList;
  navigate?: FollowLink;
  onAmbiguous: (target: string, candidates: NoteListItem[]) => void;
  /** A link was followed that the list cannot answer for: ask for the list again. */
  onUnknown?: () => void;
}): (target: string) => void {
  const waiting = useRef<{ target: string; pressed: boolean; stop: () => void } | null>(null);
  const drop = useLeanCallback(() => { waiting.current?.stop(); waiting.current = null; }, []);

  const wait = useLeanCallback((target: string) => {
    const events = ['pointerdown', 'mousedown', 'keydown'] as const;
    // Which click of a row a press is comes with its mousedown; a touch that scrolls has none.
    const other = (e: Event) => {
      const mine = waiting.current;
      if (isIdleKey(e)) return;
      if (mine && e.type === 'pointerdown') mine.pressed = true;
      else if (mine && e.type === 'mousedown' && (e as MouseEvent).detail > 1) mine.pressed = false;
      else drop();
    };
    for (const name of events) document.addEventListener(name, other, true);
    waiting.current = { target, pressed: false, stop: () => { for (const name of events) document.removeEventListener(name, other, true); } };
    onUnknown?.();
  }, []);

  /** `answered`: the list came since the press. */
  const decide = useLeanCallback((target: string, answered: boolean) => {
    drop();
    const res = resolveWikiLinkTarget(target, list);
    if (res.kind === 'resolved') navigate?.(res.note.path);
    else if (res.kind === 'ambiguous') onAmbiguous(target, res.candidates);
    // The backend assigns an id on the first save; an id is never in link text.
    else if (res.kind === 'unresolved' && listIsCurrent(answered)) navigate?.(`${target}.md`, { mayCreate: true });
    else wait(target);
  }, []);
  // Kept by the editor's plugin for its life: one function, which runs the last render's (useLeanCallback).
  const follow = useLeanCallback((target: string) => decide(target, false), []);

  useEffect(() => {
    if (!waiting.current || list.unfinished) return;
    if (waiting.current.pressed) drop();
    else decide(waiting.current.target, true);
  }, [list, decide, drop]);
  useEffect(() => drop, [drop]);

  return follow;
}
