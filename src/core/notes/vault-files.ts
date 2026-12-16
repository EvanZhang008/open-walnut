/**
 * Reserved files at the notes vault's root. The root can move at boot (notesRoot()), so a
 * file's absolute path is asked at call time, never kept in a constant.
 */

import crypto from 'node:crypto'
import path from 'node:path'
import { noteAbs, noteRelOf } from './note-paths.js'

/** The global notes file, vault-relative (also its key in a replica's copy). Listings leave it out. */
export const GLOBAL_NOTES_KEY = 'global-notes.md'

/** The global notes file's absolute path in the vault as it is now. */
export function globalNotesFile(): string {
  return noteAbs(GLOBAL_NOTES_KEY)
}

/**
 * Whether a vault file goes into search as a note: not the global notes file, and not a task's
 * memory folder in the one tree (memory/, projects/<p>/memory/: an agent's working notes, which
 * would crowd the user's own notes out of his results).
 */
export function searchableNote(absPath: string): boolean {
  if (path.basename(absPath) === GLOBAL_NOTES_KEY) return false
  return !/^(projects\/[^/]+\/)?memory\//.test(noteRelOf(absPath))
}

/**
 * A file Walnut itself writes in the one tree: a task's memory folder and the skills (memory/,
 * skills/, and the same under projects/<p>/). Their writers own their bytes, so the notes index
 * never stamps an id into them (each writer would drop it and the index stamp it again): such a
 * note's id comes from its path (pathNoteId).
 */
export function walnutOwnedNote(rel: string): boolean {
  return /^(projects\/[^/]+\/)?(memory|skills)\//.test(rel)
}

/**
 * Inbox Triage's own notes (core/triage/batch.ts TRIAGE_STATE_NOTE and TRIAGE_RUNS_NOTE_DIR, pinned
 * equal by tests/core/notes/locked-note-paths.test.ts): kept here so this module stays a leaf.
 */
const TRIAGE_NOTE_RE = /^walnut\/triage\/(state\.md|runs\/[^/]+\.md)$/

/**
 * A note Walnut writes itself, so a person never locks it and a locked note never moves there
 * (docs/reference/locked-notes.md): the global notes file, a memory folder or the skills
 * (walnutOwnedNote), and Inbox Triage's State.md and monthly Runs notes. Their writers replace or
 * delete the file as theirs, and triage would fail on a locked State.md forever. In any letter
 * case: on a Mac's disk `Walnut/triage/state.md` is the same file.
 */
export function walnutWritesNote(rel: string): boolean {
  const lower = rel.replace(/\\/g, '/').toLowerCase()
  return path.posix.basename(lower) === GLOBAL_NOTES_KEY || walnutOwnedNote(lower) || TRIAGE_NOTE_RE.test(lower)
}

/**
 * A note the notes index ids by its path and never stamps an id into: a Walnut-owned note
 * (walnutOwnedNote) and the global notes file. The Scratchpad saves the global notes as the user
 * types, with the hash of the bytes it read: an id the index wrote under it (the file has none
 * when it was first written, or written by a tool that dropped it) changed those bytes, so the
 * Scratchpad's next save answered 409 and it reloaded over the user's typing (2026-12-16,
 * notes-editor-stress.spec.ts:398: the first index rebuild stamped the file while the test typed).
 * An id already in the file is still read; only the back-write stops. Any letter case: on a Mac's
 * disk `Global-Notes.md` is the same file.
 */
export function noteIdFromPath(rel: string): boolean {
  return walnutOwnedNote(rel) || rel.replace(/\\/g, '/').toLowerCase() === GLOBAL_NOTES_KEY
}

/** The id of a note noteIdFromPath names: its path's, never written into the file. */
export function pathNoteId(rel: string): string {
  return `n_w${crypto.createHash('sha1').update(rel).digest('hex').slice(0, 14)}`
}
