/**
 * Client-side wiki-link target resolution (§2.2 Obsidian-native, FROZEN).
 *
 * Mirrors the backend resolution order so a click lands on the same note the
 * index would key the edge on. The id is display-only here — navigation is by
 * `path`; the id never appears in link text.
 *
 *   1. Path form `[[folder/Title]]` (target contains `/`) → match by exact path
 *      (case-insensitive, `.md` optional), collision-free. No note at that path: it may be a title
 *      with a `/` of its own ("TCP/IP notes"), so the name form is next.
 *   2. Name form `[[Title]]` → match by `title` or basename:
 *        - exactly one  → resolved
 *        - multiple     → ambiguous (caller shows a disambiguation picker)
 *        - none         → unresolved (caller may create / navigate-by-name)
 *   3. None, in a list that is unfinished (NotesList.unfinished): unknown. The note may be there,
 *      so nothing is made (2026-12-26: a click on such a link during an index build made a second
 *      note of the same name). How such a link is drawn: drawnAsMissing.
 *
 * Once the notes and artifacts are one tree, a path form written before the move (its old
 * folder) points where that note is now, through the server's move map that rides the notes
 * list (the same lookup the server's resolvers use: src/core/artifacts/unify/map.ts).
 */

import type { NoteListItem, NotesList } from '@/api/notes-v2';
import type { NotesNoAnswer } from '@/api/notes-index-state';
import { movedPath, type MoveMap } from '../../../../../src/core/artifacts/unify/map';

let linkMoves: MoveMap | null = null;
/** The server's move map, from the last notes list (null: no tree, links are what they say). */
export function setWikiLinkMoves(moves: MoveMap | null | undefined): void {
  linkMoves = moves ?? null;
}

export type WikiLinkResolution =
  | { kind: 'resolved'; note: NoteListItem }
  | { kind: 'ambiguous'; candidates: NoteListItem[] }
  | { kind: 'unresolved' }
  | { kind: 'unknown' };

/** Strip a trailing `.md` and lowercase for tolerant comparison. */
function norm(s: string): string {
  return s.replace(/\.md$/i, '').toLowerCase();
}

export function resolveWikiLinkTarget(target: string, list: NotesList, moves: MoveMap | null = linkMoves): WikiLinkResolution {
  const whole = findTarget(target, list.notes, moves);
  if (whole.kind !== 'unresolved') return whole;
  // `[[Note#Heading]]` leads to the note. A name with a `#` of its own ("C# tips", "Bug #12") does not:
  // no space stands beside a heading's `#`, and what is before it is a note.
  const noteOf = /^(.*?\S)#\S/.exec(target.trim())?.[1];
  const found = noteOf ? findTarget(noteOf, list.notes, moves) : whole;
  return found.kind === 'unresolved' && list.unfinished ? { kind: 'unknown' } : found;
}

function findTarget(target: string, notes: NoteListItem[], moves: MoveMap | null): WikiLinkResolution {
  const t = target.trim();
  if (!t) return { kind: 'unresolved' };

  // 1. Path form — exact path match (collision-free): where it points now, then as written.
  if (t.includes('/')) {
    const moved = movedPath(t, moves);
    for (const p of moved === t ? [t] : [moved, t]) {
      const want = norm(p);
      const byPath = notes.filter((n) => norm(n.path) === want);
      if (byPath.length === 1) return { kind: 'resolved', note: byPath[0] };
      if (byPath.length > 1) return { kind: 'ambiguous', candidates: byPath };
    }
  }

  // 2. Name form — match title or basename.
  const want = norm(t);
  const matches = notes.filter((n) => norm(n.title || n.name) === want || norm(n.name) === want);
  if (matches.length === 1) return { kind: 'resolved', note: matches[0] };
  if (matches.length > 1) return { kind: 'ambiguous', candidates: matches };
  return { kind: 'unresolved' };
}

/**
 * Whether a list may offer to make a note named `name`: no note has it. While the server has yet to
 * look for files changed while it was down that is not certain, and the offer stands all the same (it
 * lasts half a minute after every start): what is chosen is followed (useFollowWikiLink), which has
 * the server look first, and opens the note when there is one.
 *
 * It goes through every note: a component keeps the answer for as long as the name and the list are the same.
 */
export function mayOfferNew(name: string, list: NotesList): boolean {
  if (!name.trim()) return false;
  const { kind } = resolveWikiLinkTarget(name, list);
  return kind === 'unresolved' || (kind === 'unknown' && list.unfinished === 'scanning');
}

/**
 * How a link is drawn: true for one that leads nowhere, null when that is not known (the list has no
 * titles). A list from before the server looked for files changed while it was down is drawn as it is: it
 * is so for half a minute after every start, and every such link on screen would change its look twice.
 * Pressed, the link has the server look first all the same (useFollowWikiLink).
 */
export function drawnAsMissing(target: string, list: NotesList): boolean | null {
  const { kind } = resolveWikiLinkTarget(target, list);
  return kind === 'unknown' ? (list.unfinished === 'scanning' ? true : null) : kind === 'unresolved';
}

/** Why a list that shows no note cannot say "no notes found", or null when it can. */
export function listNoAnswer(list: NotesList): NotesNoAnswer | null {
  return list.unfinished === 'scanning' ? null : list.unfinished;
}
