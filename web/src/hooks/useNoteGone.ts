import { useState, useRef } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { createNote, fetchNoteContent } from '@/api/notes-v2';
import { splitFrontmatter, withoutNoteId } from '@/components/notes/frontmatter';
import { noteProtectionOf } from '@/components/notes/locked-note';
import { keepOtherText } from '@/components/notes/locked-note-saves';
import { dropCopy, keepCopy } from '@/components/notes/unsaved-copies';
import type { SentText } from '@/components/notes/unsaved-words';
import { KEEP_SAVING_LIMIT_MS, untilAnswered } from '@/api/keep-saving';
import { log } from '@/utils/log';
import type { PendingExternalChange } from '@/hooks/useNoteContent';

/**
 * A note that is not there, in the two ways the editor meets one (2026-11-16, CI: a deleted
 * note came back with the words typed after it, written into an empty editor for it):
 *
 *  - missing: opened and not found (Back, a deep link, a restored tab), and the person did not
 *    set out to make it. Shown as "not here", never as an empty editor; "Write it" makes it
 *    create-only, so a note someone wrote meanwhile is opened, never overwritten.
 *  - deleted under its text: a save the server refused (410) because the note was deleted
 *    since it was read. The text is held, never sent: while the page lives it is kept here per
 *    note, so leaving the note (another tab, closing it, leaving Notes) and coming back shows
 *    the text and the banner again. "Save as a new note" writes it create-only; when someone
 *    made the note meanwhile it merges into theirs, or else lands beside it under a new name.
 *
 * A hold ends only when its text is saved, is merged into the note (`takeIn`, on any change that
 * merges with it), or is let go by a press; never because the banner or the note changed
 * (the rule in components/notes/unsaved-words.ts).
 */

/**
 * A deleted note's held text: the editor's full bytes, the bytes its last read had, and that
 * read's hash. The hash goes out with the next save once the hold ends (the note made again
 * meanwhile): a save without one would write over whoever made it.
 */
export interface HeldDraft {
  md: string; base: string | null; hash: string | null;
  /** The note is still there: its save was refused for another reason, or never answered. */
  stillThere?: boolean;
  /** Other texts of this note held before this one: each is kept beside the note once the hold ends. */
  older?: string[];
  /** Its saves nobody answered: for its copy only, a reload of this tab holds the text without them. */
  sent?: readonly SentText[];
}

/**
 * Held text of deleted notes, by path: kept for the life of the tab. A module, not a mount, and
 * mirrored into sessionStorage (never synced to other browsers), so a full reload (a deploy's
 * auto-reload, the person's own) brings it back instead of dropping it. The tab gone too, its copy
 * in storage has it (components/notes/unsaved-copies.ts).
 */
const HELD_KEY = 'walnut.notes.held-drafts';

function heldStore(): Storage | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

function readHeld(): Map<string, HeldDraft> {
  const out = new Map<string, HeldDraft>();
  let raw: unknown;
  try { raw = JSON.parse(heldStore()?.getItem(HELD_KEY) ?? '{}'); } catch { return out; }
  if (!raw || typeof raw !== 'object') return out;
  for (const [path, d] of Object.entries(raw as Record<string, unknown>)) {
    const v = d as Partial<HeldDraft> | null;
    if (!v || typeof v.md !== 'string') continue;
    out.set(path, { md: v.md, base: typeof v.base === 'string' ? v.base : null, hash: typeof v.hash === 'string' ? v.hash : null, ...(v.stillThere === true ? { stillThere: true } : {}),
      ...(Array.isArray(v.older) ? { older: v.older.filter((t) => typeof t === 'string') } : {}) });
  }
  return out;
}

const heldDrafts = readHeld();
/** The texts this page found held as it started (a reload): theirs is the copy of the page before it. */
const heldFromStart = new Map([...heldDrafts].map(([path, d]) => [path, new Set([d.md, ...(d.older ?? [])])]));
/** This page had `md` from its start, so it was saved, let go or is held here since: an older copy of it says nothing new. */
export const hadFromStart = (path: string, md: string): boolean => heldFromStart.get(path)?.has(md) === true;

const FIELD = /^(field|session-note):/;
/** Held text's key of a text field or a session's note, which is no file in Notes and has no place beside it. */
export const isFieldKey = (path: string): boolean => FIELD.test(path);
/** The note a text goes beside: a field's text gets a note of its own in "Kept text". */
export const besideOf = (path: string): string =>
  (isFieldKey(path) ? `Kept text/${path.replace(FIELD, '').replace(/\.md$/i, '').replace(/[/:]+/g, ' ')}.md` : path);

function writeHeld(): void {
  const s = heldStore();
  if (!s) return;
  try {
    if (heldDrafts.size) s.setItem(HELD_KEY, JSON.stringify(Object.fromEntries([...heldDrafts].map(([path, d]) => [path, { ...d, sent: undefined }]))));
    else s.removeItem(HELD_KEY);
  } catch { /* a full or blocked storage keeps the text in memory only */ }
}

/** The text held under `path` (a note's path, or a field's own key), if any. */
export function heldDraft(path: string): HeldDraft | undefined { return heldDrafts.get(path); }

/** Every note (and field key) with held text. */
export function heldPaths(): string[] { return [...heldDrafts.keys()]; }

/** End a hold whose text is saved or let go; its older texts are the caller's (dropHeld). */
export function forgetHeld(path: string): void {
  if (!heldDrafts.delete(path)) return;
  writeHeld();
  dropCopy(`held:${path}`);
}

export function setHeld(path: string, draft: HeldDraft): void {
  heldDrafts.set(path, draft);
  writeHeld();
  keepCopy(`held:${path}`, path, draft);
}

/** Hold a field's `draft` in place of the text held before it; that one is kept with it unless `had` says the draft contains it. */
export function holdOver(path: string, draft: HeldDraft, had: (text: string) => boolean): void {
  const before = heldDrafts.get(path);
  if (before && had(before.md)) { setHeld(path, { ...draft, ...(before.older ? { older: before.older } : {}) }); return; }
  addHeld(path, draft);
}

/** The note was renamed: its held text goes with it. */
export function moveHeld(from: string, to: string): void {
  const held = heldDrafts.get(from);
  if (!held) return;
  addHeld(to, held);
  forgetHeld(from);
}

/** Hold a new text for the note; a different one held before it is kept with it, never replaced. */
function addHeld(path: string, draft: HeldDraft): void {
  const before = heldDrafts.get(path);
  const older = [...(before ? [...(before.older ?? []), before.md] : []), ...(draft.older ?? [])].filter((t) => withoutNoteId(t) !== withoutNoteId(draft.md));
  setHeld(path, { ...draft, ...(older.length ? { older } : {}) });
}

/** The hold is over: its text was saved, merged, or let go. The older texts go beside the note. */
export function dropHeld(path: string): void {
  const held = heldDrafts.get(path);
  if (!held) return;
  void keepAllBeside(path, held.older ?? []); // writes their copies first
  forgetHeld(path);
}

let besideSeq = 0;
/** Keep each of `texts` beside the note; one that cannot be is held. The notes they are in. */
export async function keepAllBeside(path: string, texts: readonly string[]): Promise<string[]> {
  const giveUpAt = Date.now() + KEEP_SAVING_LIMIT_MS;
  const batch = ++besideSeq;
  const owner = (i: number) => `beside:${batch}:${i}`;
  texts.forEach((md, i) => keepCopy(owner(i), path, { md, base: null, hash: null }));
  const made: string[] = [];
  for (const [i, md] of texts.entries()) {
    let locked = false;
    const to = await keepBeside(besideOf(path), md, (call) => untilAnswered(call, giveUpAt))
      .catch((err) => { locked = (err as { status?: unknown } | null)?.status === 423; return null; });
    if (to) made.push(to);
    else if (locked) keepOtherText(path, md);
    // An open field would not see a hold: the copy stays, and the next page tries again.
    else if (isFieldKey(path)) { log.warn('notes', 'a text of a field could not be kept in a note of its own, its copy stays', { path }); continue; }
    else addHeld(path, { md, base: null, hash: null, stillThere: true });
    dropCopy(owner(i));
  }
  return made;
}

/** Saves of each note still out: one refused (410) holds its text, so until it answers the tab stays. */
const outgoing = new Map<string, number>();

/** Count a save of `path` as out until it settles. */
export function trackSave<T>(path: string, save: Promise<T>): Promise<T> {
  outgoing.set(path, (outgoing.get(path) ?? 0) + 1);
  const done = () => { const n = (outgoing.get(path) ?? 1) - 1; if (n > 0) outgoing.set(path, n); else outgoing.delete(path); };
  save.then(done, done);
  return save;
}

/**
 * This page holds text for the note (deleted under it), or has a save of it still out that may
 * come back refused: its tab stays open, whatever the tree says.
 */
export function hasHeldText(path: string): boolean { return heldDrafts.has(path) || outgoing.has(path); }

/** Create-only: true when it made the note, false when a note was already at the path. */
async function createOnce(path: string, content: string): Promise<{ contentHash: string; updatedAt: string } | null> {
  try {
    return await createNote(path, content);
  } catch (err) {
    if ((err as { status?: number } | null)?.status === 409) return null;
    throw err;
  }
}

/** `dir/Name (restored).md`, `dir/Name (restored 2).md`, ...: where held text goes when its name is taken. After five, the time it is kept. */
export function restoredPathFor(path: string, attempt: number, at = new Date()): string {
  const base = path.replace(/\.md$/i, '');
  if (attempt > 5) {
    const two = (n: number) => String(n).padStart(2, '0');
    const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
    return `${base} (restored ${day} ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}${attempt > 6 ? ` ${attempt - 5}` : ''}).md`;
  }
  return `${base} (restored${attempt > 1 ? ` ${attempt}` : ''}).md`;
}

/** Open fields, by key: each takes a text of its field that comes back while it is open (true), or cannot now. */
const openFields = new Map<string, (draft: HeldDraft) => boolean>();
export function onFieldText(key: string, take: (draft: HeldDraft) => boolean): () => void {
  openFields.set(key, take);
  return () => { if (openFields.get(key) === take) openFields.delete(key); };
}
/** Give a field its text of a page that is gone: to its open editor, held for when it opens, or (that editor is busy) kept in a note, named. */
export async function giveFieldText(key: string, draft: HeldDraft): Promise<string | null> {
  const open = openFields.get(key);
  if (!open) { holdDepartedText(key, draft); return null; }
  return open(draft) ? null : (await keepAllBeside(key, [draft.md]))[0] ?? null;
}

/** Hold text of a note no editor shows, for when it is opened again. */
export function holdDepartedText(path: string, draft: HeldDraft): void {
  addHeld(path, draft);
  log.warn('notes', 'the text of a note left behind was not saved, it is held', { path, stillThere: draft.stillThere === true });
}

/**
 * Keep `text` beside its note as "Name (restored).md", or the next free name; the path it has, or
 * null when all are taken. A name that already holds this text is it: an earlier create landed and
 * only its answer was lost. `send` makes each call (the default: once). Refused (423) when the note is
 * locked by now: agents and search read every plain note, so no text of a locked one goes into one.
 */
export async function keepBeside(path: string, text: string, send: <T>(call: () => Promise<T>) => Promise<T> = (call) => call()): Promise<string | null> {
  const now = await send(() => fetchNoteContent(path)).catch((err) => {
    if ([404, 410].includes(Number((err as { status?: unknown } | null)?.status))) return null;
    throw err;
  });
  const parts = now && splitFrontmatter(now.content);
  if (parts && noteProtectionOf(parts.frontmatter, parts.body) === 'locked') throw Object.assign(new Error('this note is locked now.'), { status: 423 });
  for (let attempt = 1; attempt <= 8; attempt++) {
    const to = restoredPathFor(path, attempt);
    if (await send(() => createOnce(to, text))) return to;
    if (withoutNoteId((await send(() => fetchNoteContent(to))).content) === withoutNoteId(text)) return to;
  }
  return null;
}

export interface NoteGoneActions {
  /** Read the note into the editor (the hook's reloadContent). */
  reload: (path: string) => void;
  /** Merge the editor's text into the note as the server now holds it, which ends the hold; false when it cannot. */
  mergeWithServer: (path: string) => Promise<boolean>;
  /** The editor's full bytes now (frontmatter + body), or null with no editor. */
  editorMarkdown: () => string | null;
  /** The held text was written under another name: the page opens that note instead. */
  onSavedAs?: (from: string, to: string) => void;
}

export interface NoteGoneDeps {
  currentPathRef: { current: string | null };
  pendingExternalRef: { current: PendingExternalChange | null };
  showPending: (next: PendingExternalChange | null) => void;
  /** The held text `md` is the note now: end the hold; what was typed since is saved on top of it. */
  heldSaved: (path: string, md: string, contentHash: string, updatedAt: string | null) => void;
  /** Show held text in the editor: unsaved, with `base` as the bytes it was edited from. */
  showHeld: (path: string, draft: HeldDraft) => void;
}

/**
 * The missing / deleted state of the open note. Its callbacks are lean (useLeanCallback): each
 * runs the latest committed render's body, so they read the current `deps` without listing them.
 */
export function useNoteGone(notePath: string | null, deps: NoteGoneDeps) {
  const [missingPath, setMissingPath] = useState<string | null>(null);
  const actionsRef = useRef<NoteGoneActions | null>(null);
  const { currentPathRef, pendingExternalRef, showPending } = deps;

  const isHeld = (path: string | null): boolean =>
    !!path && pendingExternalRef.current?.kind === 'deleted' && pendingExternalRef.current.path === path;

  /** Another note opens: whatever was missing was another note's. */
  const resetMissing = useLeanCallback(() => { setMissingPath(null); }, []);

  /** A 404 for a note the person did not set out to make. */
  const markMissing = useLeanCallback((path: string) => {
    setMissingPath(path);
    log.info('notes', 'note not found, shown as not here', { path });
  }, []);

  /** The note is there after all (read, or saved by another view). */
  const clearMissing = useLeanCallback((path: string) => { setMissingPath((cur) => (cur === path ? null : cur)); }, []);

  /** A save answered 410: hold the text and show the banner. */
  const holdDeleted = useLeanCallback((path: string, md: string, base: string | null, hash: string | null) => {
    addHeld(path, { md, base, hash });
    log.warn('notes', 'note deleted while open, its text is held', { path });
    showPending({ kind: 'deleted', path });
  }, []);

  /** While held, a save only refreshes the held text. True when the save must not be sent. */
  const keepIfHeld = useLeanCallback((path: string | null, md: string | null): boolean => {
    if (!path || !isHeld(path)) return false;
    const held = heldDrafts.get(path);
    if (md != null) setHeld(path, { base: null, hash: null, ...held, md });
    return true;
  }, []);

  /** Opening a note: its held text, shown with the banner again, instead of a read. */
  const restoreHeld = useLeanCallback((path: string): boolean => {
    const draft = heldDrafts.get(path);
    if (!draft) return false;
    deps.showHeld(path, draft);
    showPending({ kind: 'deleted', path, stillThere: draft.stillThere });
    return true;
  }, []);

  /** "Write it": make the missing note create-only, then read it (theirs, if someone made it meanwhile). */
  const writeMissing = useLeanCallback(async () => {
    const path = currentPathRef.current;
    const actions = actionsRef.current;
    if (!path || missingPath !== path || !actions) return;
    try {
      const made = await createOnce(path, '');
      log.info('notes', made ? 'missing note written' : 'missing note already written by someone else, opened', { path });
    } catch (err) {
      log.warn('notes', 'Could not write the missing note', { path, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (currentPathRef.current === path) actions.reload(path);
  }, [missingPath]);

  /** "Save as a new note": create-only; a note made meanwhile is merged into, or else kept beside. */
  const saveHeldAsNew = useLeanCallback(async () => {
    const path = currentPathRef.current;
    const actions = actionsRef.current;
    if (!path || !isHeld(path) || !actions) return;
    const md = actions.editorMarkdown() ?? heldDrafts.get(path)?.md;
    if (md == null) return;
    try {
      const made = await createOnce(path, md);
      if (made) {
        // Written: nothing is held any more, whichever note is open now.
        log.info('notes', 'deleted note saved as a new note', { path });
        if (currentPathRef.current === path) deps.heldSaved(path, md, made.contentHash, made.updatedAt);
        else if (heldDrafts.get(path)?.md === md) dropHeld(path);
        return;
      }
      if (currentPathRef.current !== path) return;
      // Someone made the note again meanwhile: never over theirs. The hold stays until the merge
      // is in the editor (with their hash), so no save goes out in between.
      if (await actions.mergeWithServer(path)) {
        log.info('notes', 'held text merged into the note made meanwhile', { path });
        return;
      }
      const to = await keepBeside(path, md);
      // Typed on while the copy was made: that text is not in it, so it stays held here.
      if (to && currentPathRef.current === path && (actions.editorMarkdown() ?? md) !== md) return;
      if (to) {
        dropHeld(path);
        log.info('notes', 'held text saved beside the note made meanwhile', { path, to });
        actions.onSavedAs?.(path, to);
        return;
      }
      log.warn('notes', 'Could not save the held text: every restored name is taken', { path });
      if (currentPathRef.current === path) showPending({ kind: 'deleted', path, stillThere: heldDrafts.get(path)?.stillThere, message: `${restoredPathFor(path, 1).split('/').pop()} and the next names are taken.` });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      log.warn('notes', 'Could not save the held text', { path, error: why });
      // The banner says why, so the button is not a press that does nothing.
      if (currentPathRef.current === path) showPending({ kind: 'deleted', path, stillThere: heldDrafts.get(path)?.stillThere, message: why || 'The server did not answer.' });
    }
  }, []);

  return {
    missing: !!notePath && missingPath === notePath,
    /** The editor's own functions: set by useNoteContent in a layout effect, once per commit. */
    actionsRef,
    isHeld, resetMissing, markMissing, clearMissing, holdDeleted, keepIfHeld, restoreHeld,
    writeMissing, saveHeldAsNew,
  };
}
