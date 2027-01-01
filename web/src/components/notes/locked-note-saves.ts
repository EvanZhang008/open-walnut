/**
 * Saving a locked note's text (docs/reference/locked-notes.md): sealed through
 * /api/v1/vault/notes/save, and never with the master password sheet. Only Show, Lock and Remove
 * lock ask for the password; a save made while this window has no Passwords unlock waits.
 *
 * An edit no open editor holds waits here, in this page's memory only (never storage):
 *  - one the panel could not save before it went (a note switch inside the save delay, Hide after
 *    a failed save, Passwords locking, a conflict the person has not settled), and
 *  - every save a panel sends, written here first and removed only once it is saved, so one that
 *    fails after the panel went is kept too.
 * A waiting edit is saved, merged three ways with the newest text, while this window has an
 * unlock: at once, again after a growing wait for as long as the server cannot be reached or fails,
 * and whenever an unlock comes back. It names the version it was made on, so however late it lands
 * it writes over no one. What the page sends by itself is no use of Passwords: it never keeps it
 * unlocked. An edit that cannot merge waits for the next Show, which shows it. A rename takes an
 * edit along, one made in another window too (the note is found by its id), a delete drops it, and a
 * reload or a restart asks first (holdUnsavedWork).
 */
import { threeWayMerge } from '@open-walnut/three-way-merge';
import { lockedNotesApi, type LockedNoteCall, type LockedNoteText } from '@/api/locked-notes';
import { resendWaitMs } from '@/api/keep-saving';
import { fetchNotesList } from '@/api/notes-v2';
import { VaultApiError, isLockedError, onVaultSessionChange, vaultSession } from '@/api/vault';
import '@/api/vault-live';
import { holdUnsavedWork } from '@/utils/unsaved-work';
import { operationErrorWords } from '@/utils/operation-error-words';
import { log } from '@/utils/log';
import { noteIdOf, splitFrontmatter } from './frontmatter';
import { pauseBeforeRead } from './unsaved-words';

export const SHOW_SUB = 'Enter your master password to show this locked note. Walnut keeps its text encrypted, so agents cannot read it.';
export const CONFLICT_WORDS = 'This note changed in another window, and the two versions could not be merged. The editor shows yours.';

/**
 * An edit to save: the text, and the text and file hash it was made on (the merge base). `sent`: texts
 * it was typed on that this page sent with no answer yet. One of them may be the note by now.
 */
export interface LockedEdit { text: string; base: string; hash: string; sent?: readonly string[] }

/** How one save went. `stale`: another save came first (its text is read); `locked`: no unlock here. */
export type Sent =
  | { status: 'saved'; hash: string; updatedAt: string }
  | { status: 'stale'; theirs: LockedNoteText }
  | { status: 'locked' }
  /** `again`: the server was not reached, or failed: the same save may pass later. `gone`: no note at that path. */
  | { status: 'error'; message: string; again: boolean; gone: boolean };

const words = (err: unknown) => operationErrorWords(err instanceof Error ? err.message : String(err));

const failed = (err: unknown): Sent => {
  const status = err instanceof VaultApiError ? err.status : null;
  return { status: 'error', message: words(err), again: status === null || status >= 500, gone: status === 404 };
};

/** Send one save, sealed. Never shows the sheet. `quiet`: sent by the page itself, not by the person typing. */
export async function sendLockedEdit(path: string, text: string, hash: string, call: LockedNoteCall = {}): Promise<Sent> {
  if (!vaultSession()) return { status: 'locked' };
  try {
    const r = await lockedNotesApi.save(path, text, hash, call);
    return { status: 'saved', hash: r.contentHash, updatedAt: r.updatedAt };
  } catch (err) {
    if (isLockedError(err)) return { status: 'locked' };
    if (!(err instanceof VaultApiError && err.status === 409 && err.code === 'conflict')) return failed(err);
    try {
      return { status: 'stale', theirs: await lockedNotesApi.read(path, { quiet: true }) };
    } catch (e) {
      return isLockedError(e) ? { status: 'locked' } : failed(e);
    }
  }
}

/**
 * What `edit` and `theirs`, the note as it is now, both go on from. This page's own save that landed
 * without an answer is no other window's change: the edit was typed on that text.
 */
export function mergeBase(edit: LockedEdit, theirs: string): string {
  return theirs === edit.text || edit.sent?.includes(theirs) ? theirs : edit.base;
}

/** `edit` merged with `theirs` (made from the same base); null when the two change the same lines. */
export function mergeEdit(edit: LockedEdit, theirs: string): string | null {
  const m = threeWayMerge(mergeBase(edit, theirs), edit.text, theirs, { idFrom: 'theirs' });
  return m.ok ? m.merged : null;
}

/**
 * One waiting edit. `owner`: the open panel whose save this is, on its way (that panel's editor
 * still holds the text); null once no panel holds it. `conflict`: it met text it cannot merge
 * with, and waits for the next Show. `tries`: how often it goes again.
 */
interface Waiting { edit: LockedEdit; owner: symbol | null; busy: boolean; conflict: boolean; tries: number; timer?: ReturnType<typeof setTimeout> }

const waiting = new Map<string, Waiting>();

/** Where `entry` waits now (a rename moves it), or null once it is saved, taken or dropped. */
function pathOf(entry: Waiting): string | null {
  for (const [p, e] of waiting) if (e === entry) return p;
  return null;
}

/** `path` waits for nothing any more, or for something else. */
function drop(path: string): void {
  clearTimeout(waiting.get(path)?.timer); // it holds the text
  waiting.delete(path);
}

/** `entry` waits at `path`, in place of what waited there. */
function put(path: string, entry: Waiting): void {
  drop(path);
  waiting.set(path, entry);
}

/** The note `edit` was typed in, by the id the server gave it, which stays with it under any name. */
const idOf = (edit: LockedEdit): string | null => noteIdOf(edit.text) ?? noteIdOf(edit.base);
/** `content` is another note than the one `edit` was typed in: that one has another name now, or is gone. */
function isAnother(edit: LockedEdit, content: string): boolean {
  const [id, there] = [idOf(edit), noteIdOf(content)];
  return id !== null && there !== null && id !== there;
}

/**
 * The note of `e` is not at its path: renamed in another window, which this page is not told, or
 * deleted. Found by its id, `e` waits at the new path from now on: 'moved'.
 */
async function follow(e: Waiting, from: string): Promise<'moved' | 'again' | 'kept'> {
  const known = () => pathOf(e) !== from; // the page renamed it itself, or the edit is settled
  if (known()) return 'moved';
  const id = idOf(e.edit);
  if (id === null) return 'kept';
  let to: string | undefined;
  try {
    const { notes, unfinished } = await fetchNotesList({ scanned: true });
    const at = notes.filter((n) => n.id === id);
    if (at.length > 1) return 'kept'; // copies of the file: which one is meant shows at the next Show
    to = at[0]?.path;
    if (to === undefined && unfinished === 'indexing') return 'again';
  } catch { return 'again'; }
  if (known()) return 'moved';
  if (to === undefined) return 'kept';
  // The list is behind the files, or another edit waits at that name: it goes first.
  if (to === from || waiting.has(to)) return 'again';
  waiting.delete(from);
  waiting.set(to, e);
  log.info('notes', 'a kept change to a locked note follows it to the name another window gave it', { from, to });
  return 'moved';
}

/**
 * Save an edit no editor holds, merged with the newest text when another save came first. Not saved:
 * 'again' (the server was away or failed, or this unlock ended), 'kept' (the server refused it, or
 * it waits here no more), 'conflict'. Only the first send may count as the person's (`typed`).
 */
async function saveDetached(e: Waiting, typed: boolean): Promise<'saved' | 'again' | 'kept' | 'conflict'> {
  let moves = 0;
  for (let merges = 0; ; merges++) {
    const path = pathOf(e);
    if (path == null) return 'kept'; // taken by Show, replaced or deleted while it was out
    const { edit } = e;
    const r = await sendLockedEdit(path, edit.text, edit.hash, { quiet: !typed || merges > 0 });
    if (r.status === 'saved') return 'saved';
    if (r.status === 'error' ? r.gone : r.status === 'stale' && isAnother(edit, r.theirs.content)) {
      const where = await follow(e, path);
      if (where === 'moved' && moves++ < 3) continue;
      return where === 'kept' ? 'kept' : 'again';
    }
    if (r.status !== 'stale') {
      const moved = pathOf(e) !== path; // renamed meanwhile: refused at the old path only
      return r.status === 'locked' || r.again || moved ? 'again' : 'kept';
    }
    let { theirs } = r;
    if (merges >= 3) {
      await pauseBeforeRead(merges);
      try { theirs = await lockedNotesApi.read(path, { quiet: true }); } catch { return 'again'; }
    }
    if (theirs.content === edit.text) return 'saved';
    const merged = mergeEdit(edit, theirs.content);
    if (merged == null) return 'conflict';
    // Kept as merged: should its answer be lost, the next try knows this text as its own, and does
    // not merge the words into a note that has them.
    e.edit = { text: merged, base: theirs.content, hash: theirs.contentHash };
  }
}

let wired = false;
function wire(): void {
  if (wired) return;
  wired = true;
  // An unlock came back (here, or in another window of this browser): what waits is saved now.
  onVaultSessionChange(() => { if (vaultSession()) flushUnsavedEdits(); });
  // Only in this page's memory: a reload, a restart or a closing window asks first.
  holdUnsavedWork(() => {
    const n = waiting.size;
    if (n === 0) return null;
    return { what: n === 1 ? 'A change to a locked note, not saved yet' : `${n} changes to locked notes, not saved yet`, where: 'Notes', lostOn: 'both' };
  });
}

/**
 * Keep `edit` for `path` until it is saved (it replaces an older one, made before it), and try now.
 * `typed`: an open editor held it until now, so this first send is the person's own use of Passwords.
 */
export function keepUnsavedEdit(path: string, edit: LockedEdit, { typed = false }: { typed?: boolean } = {}): void {
  wire();
  const entry: Waiting = { edit, owner: null, busy: false, conflict: false, tries: 0 };
  put(path, entry);
  saveWaiting(entry, typed);
  flushUnsavedEdits();
}

/** Another text of `path` with no version of its own (it was kept from before the note was locked): it waits below the one that waits already. */
export function keepOtherText(path: string, text: string): void {
  const e = waiting.get(path);
  if (e?.owner) { setTimeout(() => keepOtherText(path, text), 1_000); return; } // a panel's save is out: after it
  if (!e) { keepUnsavedEdit(path, { text, base: '', hash: 'before-lock' }); return; }
  if (!e.edit.text.includes(text)) keepUnsavedEdit(path, { ...e.edit, text: `${e.edit.text.replace(/\n*$/, '')}\n\n${splitFrontmatter(text).body}` });
}

/** A panel's save about to go out, written here first; `settleSending` gets its answer. */
export function holdSending(path: string, edit: LockedEdit, owner: symbol): object {
  wire();
  const entry: Waiting = { edit, owner, busy: true, conflict: false, tries: 0 };
  put(path, entry);
  return entry;
}

/**
 * A panel's save answered. Saved, or not saved while its panel is still open (the editor keeps
 * the text): it goes from here. Not saved after the panel went: it stays and is tried again.
 */
export function settleSending(token: object, saved: boolean): void {
  const entry = token as Waiting;
  entry.busy = false;
  const path = pathOf(entry);
  if (path == null) return;
  if (saved || entry.owner) { drop(path); return; }
  flushUnsavedEdits();
}

/** The panel went (Hide, a note switch, Passwords locking): its saves on their way stay here if they fail. */
export function releaseSending(owner: symbol): void {
  for (const e of waiting.values()) if (e.owner === owner) e.owner = null;
}

/** The edit still waiting for `path`, taken: the caller shows it again and saves it. */
export function takeUnsavedEdit(path: string): LockedEdit | null {
  const e = waiting.get(path);
  if (!e || e.owner) return null;
  drop(path);
  return e.edit;
}

/**
 * The note at `path` is open and reads `content`: an edit of it that waits under a name it had before
 * (renamed in another window) waits at `path` from now on, for Show to take.
 */
export async function bringRenamedEdit(path: string, content: string): Promise<void> {
  const id = noteIdOf(content);
  if (id === null || waiting.has(path)) return;
  for (const [from, e] of [...waiting]) {
    if (e.owner || idOf(e.edit) !== id) continue;
    // A copy of the file has the same id: the edit goes along only when its own note is not there.
    const there = await lockedNotesApi.read(from, { quiet: true }).catch((err: unknown) => (err instanceof VaultApiError && err.status === 404 ? null : undefined));
    if (there === undefined || (there !== null && !isAnother(e.edit, there.content))) continue;
    if (pathOf(e) !== from || waiting.has(path)) return;
    waiting.delete(from);
    waiting.set(path, e);
    return;
  }
}

/** Save every waiting edit no panel holds, while this window has an unlock. Never a sheet. */
export function flushUnsavedEdits(): void {
  for (const e of [...waiting.values()]) saveWaiting(e);
}

/** Save `e` now, unless it is on its way, held by a panel, or waits for an unlock or the next Show. */
function saveWaiting(e: Waiting, typed = false): void {
  if (pathOf(e) == null || e.owner || e.busy || e.conflict || !vaultSession()) return;
  clearTimeout(e.timer);
  e.busy = true;
  void saveDetached(e, typed).then((how) => {
    e.busy = false;
    const at = pathOf(e);
    if (at == null) return;
    if (how === 'saved') drop(at);
    else if (how === 'conflict') {
      e.conflict = true;
      log.info('notes', 'a kept change to a locked note met a newer one; it shows on the next Show', { path: at });
    } else if (how === 'again') {
      e.timer = setTimeout(() => saveWaiting(e), resendWaitMs(e.tries++));
    }
  });
}

/** A note path changed under its waiting edits and open panels: moved to `to`, or deleted (`to` null). */
export interface LockedPathChange { match: (path: string) => boolean; to: string | null }
const pathListeners = new Set<(change: LockedPathChange) => void>();

/** An open panel follows its note: a rename saves at the new path, a delete keeps nothing. */
export function onLockedNotePathChange(fn: (change: LockedPathChange) => void): () => void {
  pathListeners.add(fn);
  return () => { pathListeners.delete(fn); };
}

/** A note renamed or moved: its waiting edit goes with it, and its open panel saves there. */
export function moveUnsavedEdits(from: string, to: string): void {
  const e = waiting.get(from);
  if (e) {
    drop(from);
    put(to, e);
    saveWaiting(e); // refused at the old path before the page knew of the rename, nothing else sends it
  }
  for (const fn of [...pathListeners]) fn({ match: (p) => p === from, to });
}

/** Notes deleted: their waiting edits go too, and their open panels keep nothing more. */
export function dropUnsavedEdits(match: (path: string) => boolean): void {
  for (const p of [...waiting.keys()]) if (match(p)) drop(p);
  for (const fn of [...pathListeners]) fn({ match, to: null });
}

/** Test hook. */
export function resetLockedNoteSavesForTest(): void {
  for (const p of [...waiting.keys()]) drop(p);
  pathListeners.clear();
}
