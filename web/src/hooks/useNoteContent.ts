import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useHeldState } from '@/hooks/held-state';
import { dropHeld, hasHeldText, heldDraft, holdDepartedText, keepBeside, trackSave, useNoteGone } from '@/hooks/useNoteGone';
import { fetchNoteContent, saveNoteContent } from '@/api/notes-v2';
import { useEvent } from '@/hooks/useWebSocket';
import {
  noteDocKey, subscribeDocSaved, wasSavedHere, beginDocSave, endDocSave, isDocSaveInFlight,
  type DocSavedSignal,
} from '@/stores/file-save-signal';
import type { Editor } from '@tiptap/core';
import { log } from '@/utils/log';
import { untilComposed } from '@/utils/until-composed';
import { belowBlankLine, hasPathId, isOnlyId, isPathNoteId, joinFrontmatter, joinTyped, mintNoteId, noteIdOf, splitFrontmatter, splitTyped, stampNoteId } from '@/components/notes/frontmatter';
import { noteProtectionOf, type NoteProtection } from '@/components/notes/locked-note';
import { keepUnsavedEdit } from '@/components/notes/locked-note-saves';
import { leftText, moveUnsavedText, saveLeftText, takeBack, textsArrived, type LeftText, type OutSave } from '@/components/notes/departed-note-save';
import { hasText, mergeOver, sameText, UNREAD_HASH, pauseBeforeRead, waitingRawText, type SaveId, type SentText } from '@/components/notes/unsaved-words';
import { dropCopy, keepAsPageGoes, keepCopy } from '@/components/notes/unsaved-copies';
import { wordsLeftFor } from '@/components/notes/recover-unsaved';
import { mintOpId } from '@/api/op-id';
import { leaderErrorMessage } from '@/api/leader-presence';
import { leavingMarkdown, markdownKeepingSource, quickMarkdown, readAhead, sourceOf, untouchedMarkdown } from '@/components/notes/editor-keep-source';
import { showInEditor } from '@/components/notes/editor-merge';
import {
  dropCachedNote, getCachedNote, loadNoteIntoCache, peekCachedNote, putCachedNote, wireNoteContentCacheEvents, type CachedNote,
} from '@/stores/note-content-cache';
import { KEEP_SAVING_LIMIT_MS, untilAnswered } from '@/api/keep-saving';
import { writeRetryable } from '@/api/write-retry';
import { forgetAutoName, isAutoNamed } from '@/components/notes/note-auto-name';
import type { OwnSave } from '@/hooks/useNoteAutoName';

const DEBOUNCE_MS = 500;
/**
 * A key's words are in the note, or have a copy, this long after it: what a page that is killed without a
 * word (a crash, a phone out of memory) may lose. Typing with no pause never comes to a save, and a save may
 * be out for long, so neither stops this clock; only the answer of a save or a copy does. One second is our
 * own choice: a line of fast typing at most, and one small write a second. The copy is made by a timer, never
 * in a key's own turn, and from the cheap read (quickMarkdown), so a longer or shorter time costs a key
 * nothing. A busy page runs the timer late by as long as it is busy. A page that says it goes keeps every key
 * (keepAsPageGoes).
 */
export const KEEP_TYPED_MS = 1_000;
/** Three-way merges after 409s in a row before a delete gives up saving the last words. */
const MAX_MERGES = 3;
/** How long a delete waits for the note's last words to be saved. */
const DELETE_WAIT_MS = 8_000;
/** A note's name in a message: a folder's delete says which of its notes is meant. */
const noteLabel = (path: string): string => `\u201c${path.replace(/^.*\//, '').replace(/\.md$/i, '')}\u201d`;

/** A note whose last words are saved (beforeDelete): it may be deleted now. */
export interface DeletePass {
  /** The delete failed: what is typed is saved as usual again. */
  undo: () => void;
  /** It is deleted. True: words were typed while that was out, and are held (its tab stays, with the banner). */
  done: () => boolean;
}

/** A save this editor has out. `settled`: whoever sent it is through with its answer. Never rejects. */
type EditorSave = OutSave & { path: string; settled: Promise<void> };
function outSave(path: string, md: string, result: OutSave['result']): { out: EditorSave; settle: () => void } {
  let settle!: () => void;
  const settled = new Promise<void>((r) => { settle = r; });
  return { out: { path, md, result, settled }, settle };
}
/** Reads of the old path, a second apart, after a rename's move answered unclearly. */
const MOVE_PROBES = 3;

/** A move answer that does not say what happened: no HTTP status (a timeout, a dropped connection) or a 5xx. */
function moveOutcomeUnclear(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status !== 'number' || status >= 500;
}

/** One version of a note, as the server or another view gave it. */
interface NoteVersion { content: string; contentHash: string; updatedAt?: string }

/** A rename in place on the server; `departed`: the words of each editor of it that went meanwhile, each with the owner of its copy. */
interface Renaming {
  from: string;
  /** Where the server is moving it; undefined when nothing is moved. */
  to?: string;
  /** Something was written at `from` meanwhile: read once it is known where the note is (takeIn). */
  unread?: boolean;
  departed: Array<{ md: string; base: string | null; hash: string | null; sent: SentText[]; out: OutSave | null; copy: string }>;
}
let departures = 0;

/** Is the note with this `id` at `path` on the server? null when the read did not say. One with another id is someone else's. */
async function noteIsAt(path: string, id: string | null): Promise<boolean | null> {
  try {
    const there = noteIdOf((await fetchNoteContent(path)).content);
    return id === null || there === null || there === id;
  } catch (err) {
    return (err as { status?: unknown } | null)?.status === 404 ? false : null;
  }
}

/**
 * A pending external/AI write that arrived while the user was mid-edit.
 * Surfaced as a non-destructive "note changed on disk — reload" affordance
 * instead of silently blowing the live doc away (§6.2 dirty-guard).
 */
export interface PendingExternalChange {
  /**
   * Source: a WS notes:updated event, a true write-write 409 conflict (one the
   * three-way merge could not resolve), a save the host refused while the Mac
   * is away (`needs-leader`, WP11: `message` says why in plain words), or a save
   * refused because the note was deleted since it was read (`deleted`, a 410: the
   * text stays in the editor, unsaved, until the person saves it as a new note).
   */
  kind: 'external' | 'conflict' | 'needs-leader' | 'deleted' | 'kept';
  /** The note path the change applies to (guards against stale applies after switch). */
  path: string;
  /** needs-leader: the reason (NEEDS_LEADER_REASONS words). deleted: why "Save as a new note" failed. conflict: why "Load latest" could not keep the text. kept: the note the typed text went to. */
  message?: string;
  /** deleted: the note is in fact still there; its text is held because its save was refused or never answered. */
  stillThere?: boolean;
}

export interface NoteContentOptions {
  /**
   * The person is making this note (a link they followed, a capture, New note): it opens empty at
   * once, to be typed in, and the first save creates it when nothing else has (`whenMade`). Any other
   * note that is not there (one opened from the saved tabs, Back, a deep link, or deleted while open)
   * reads as `missing` instead: an empty editor for it would recreate it on the next keystroke.
   */
  mayCreate?: (path: string) => boolean;
  /** The note is being written on the server: its first read, and its first save, wait for that. Resolves with the path it was made at. */
  whenMade?: (path: string) => Promise<string> | undefined;
  /**
   * Another note has the name of this note being made. True: the page had picked that name itself (New note),
   * and now makes the note at the next free one (`whenMade`): nothing of it goes into the other. False: the
   * person named it (a link, a capture), and the note there is the one they meant.
   */
  nameTaken?: (path: string) => boolean;
  /** Held text of a deleted note was saved under another name (its own was taken): open that one. */
  onSavedAs?: (from: string, to: string) => void;
}

export function useNoteContent(notePath: string | null, options: NoteContentOptions = {}) {
  wireNoteContentCacheEvents();
  const mayCreateRef = useRef(options.mayCreate);
  mayCreateRef.current = options.mayCreate;
  const whenMadeRef = useRef(options.whenMade);
  whenMadeRef.current = options.whenMade;
  const nameTakenRef = useRef(options.nameTaken);
  nameTakenRef.current = options.nameTaken;
  /**
   * The first read of a note being made, not answered yet (readFirst). Its words have no version to start
   * from, so nothing is sent; left meanwhile, they wait for it as for a save still out. `result`: '' when
   * there is no such file, UNREAD_HASH when it has text of someone else or could not be read.
   */
  const firstReadRef = useRef<OutSave | null>(null);
  /** Typed into a note being made before the load effect took it as the open one: that effect takes it in. */
  const typedFirstRef = useRef<{ path: string; editor: Editor } | null>(null);
  /**
   * The loaded body, tagged with the path it belongs to. Tagging is what lets the
   * render that follows a click show the right thing at once: the click render
   * happens BEFORE the load effect runs, and an untagged `content` state still
   * held the previous note, so the editor was mounted under the new key with the
   * old note's markdown (a full parse + editor build, thrown away one effect
   * later). Now that render shows the new note from the cache when it has it,
   * and the spinner otherwise, never the wrong note.
   */
  const [doc, docRef, setDoc] = useHeldState<{ path: string | null; body: string | null; protection?: NoteProtection }>({ path: null, body: null });
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error' | 'idle'>('idle');
  /**
   * Non-null when an external/AI write (or a true 409 conflict) was deferred
   * because the editor was dirty. Drives the reload banner; cleared on apply
   * or when the editor goes idle+clean.
   */
  const [pendingExternal, setPendingExternal] = useState<PendingExternalChange | null>(null);
  /**
   * The last save THIS editor made, for the note it is on: what lets a new note's name
   * follow its title only after its owner's own write (useNoteAutoName). Null again
   * whenever another note is opened.
   */
  const [ownSave, setOwnSave] = useState<OwnSave | null>(null);

  const savingRef = useRef(false);
  const dirtyRef = useRef(false);
  /** Counts the user's edits: a save leaves the note dirty when one came in while it was out. */
  const editSeqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedFadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentPathRef = useRef<string | null>(null);
  /** The path prop as of the latest render (currentPathRef only catches up in the load effect). */
  const propPathRef = useRef<string | null>(notePath);
  propPathRef.current = notePath;
  /** Body for the note the load effect is currently serving (always currentPathRef). */
  // Every caller sets frontmatterRef first, so the mark of a locked or hidden note (its first
  // frontmatter block, docs/reference/locked-notes.md) is read with the body it belongs to.
  const setContent = useCallback((body: string | null) => {
    if (body !== null) shownBodyRef.current = body;
    setDoc({ path: currentPathRef.current, body, protection: noteProtectionOf(frontmatterRef.current, body) ?? undefined });
  }, []);
  const editorRef = useRef<Editor | null>(null);
  /**
   * Show a body that did not come from the editor. In the editor at once: its own content sync skips
   * one change after an edit of the person's, and the text it then kept was saved over this version.
   */
  const showBody = (body: string): void => {
    const editor = editorRef.current;
    if (editor && !editor.isDestroyed) showInEditor(editor, body);
    setContent(body);
  };
  const contentHashRef = useRef<string | null>(null);
  /**
   * The current note's verbatim YAML frontmatter block (`---\n…\n---\n`), kept
   * out of the editor and re-prepended on every save so the metadata id never
   * leaks into the body / gets re-stamped (see components/notes/frontmatter.ts).
   * '' when the note has no frontmatter.
   */
  const frontmatterRef = useRef<string>('');
  /** The note's bytes with `body` as its text. */
  const noteBytes = (body: string): string => joinTyped(frontmatterRef.current, body, asRead(), asText());
  /** lastWrittenRef while a block typed here is text in it, as it was not frontmatter yet (half of it typed, say): once it is, it can still become it. */
  const typedAsTextRef = useRef<string | null>(null);
  const asRead = (): string | null => (lastWrittenRef.current !== null && lastWrittenRef.current === typedAsTextRef.current ? '' : lastWrittenRef.current);
  /** The id of a note that had none, if the page is the one to give it (joinTyped): the same one until the note has it. */
  const givenIdRef = useRef<string | null>(null);
  const asText = (): ((body: string) => string) | undefined => {
    if (currentPathRef.current !== null && hasPathId(currentPathRef.current)) return belowBlankLine;
    if (contentHashRef.current === null || contentHashRef.current === UNREAD_HASH) return undefined; // it may have an id
    return (body) => stampNoteId('', givenIdRef.current ??= mintNoteId()) + body;
  };
  /** `md` landed: what the file says now, with the id the server put in it. */
  const wrote = (md: string, id: string | undefined): void => {
    const hadBlock = splitFrontmatter(splitFrontmatter(asRead() ?? '').body).frontmatter !== '';
    if (!frontmatterRef.current && id && !isPathNoteId(id)) {
      frontmatterRef.current = stampNoteId('', id);
      lastWrittenRef.current = noteIdOf(md) === null ? stampNoteId(md, id) : md;
    } else lastWrittenRef.current = md;
    typedAsTextRef.current = hadBlock ? null : lastWrittenRef.current;
  };
  /**
   * The note's full bytes (frontmatter + body) as last loaded from or written to
   * disk. A save whose serialized markdown equals this is a no-op: the editor's
   * own normalization pass on open emits an update for many notes (nested lists,
   * Notion exports), and writing those identical bytes back cost a PUT, an index
   * reconcile, a `notes:updated` broadcast and a backlinks refetch on every open.
   */
  const lastWrittenRef = useRef<string | null>(null);
  /** The body last shown or saved. What is typed is an edit of this text, not of lastWrittenRef: words an earlier visit left, or a merge, are on the screen before they are in the note. */
  const shownBodyRef = useRef<string | null>(null);
  /** The editor's body as it is saved: the bytes of the text it was given (sourceOf) on
   *  every line the user did not edit, so one typed sentence does not rewrite the
   *  rest of the note in the serializer's spelling. */
  const savedBody = (editor: Editor): string => markdownKeepingSource(editor, shownBodyRef.current);
  /** The editor shows lastWrittenRef as it was read, and nobody typed in it yet. */
  const untypedRef = useRef(false);
  /**
   * Mirrors `pendingExternal` for use inside the WS callback / idle-flush
   * without re-subscribing. Tracks whether a deferred external change is
   * waiting so the auto-apply (on idle+clean) can fire it.
   */
  const pendingExternalRef = useRef<PendingExternalChange | null>(null);
  /** Show (or clear) the banner for the open note. Every change of it goes through here. */
  const showPending = useLeanCallback((next: PendingExternalChange | null) => {
    pendingExternalRef.current = next;
    setPendingExternal(next);
  }, []);
  // A note that is not there: missing on open, or deleted under its text (useNoteGone.ts).
  const gone = useNoteGone(notePath, {
    currentPathRef,
    pendingExternalRef,
    showPending,
    heldSaved: (path, md, contentHash, at) => {
      noteSent(md);
      takeIn(path, { content: md, contentHash, updatedAt: at ?? undefined });
    },
    showHeld: (path, draft) => {
      if (currentPathRef.current !== path) return;
      const { frontmatter, body } = splitFrontmatter(draft.md);
      frontmatterRef.current = frontmatter;
      lastWrittenRef.current = draft.base;
      // The read's own hash, so a save once the hold ends never writes over a note made meanwhile.
      contentHashRef.current = draft.hash ?? UNREAD_HASH;
      dirtyRef.current = true;
      showBody(body);
      setUpdatedAt(null);
    },
  });
  /**
   * SELF-ECHO suppression. Every save the server makes emits a notes:updated
   * WS event back to US — and it can arrive BEFORE our PUT response updates
   * contentHashRef (or late, after a newer save changed it). Both windows made
   * the handler misread our own write as an external change and pop the
   * "note changed on disk" banner mid-typing (56×/day; the banner push-down is
   * the "flash while typing").
   *
   * The "was this hash ours?" half now lives in ONE module-level registry keyed
   * by the note itself (stores/file-save-signal.ts), shared with the home Notes
   * panel and the Files-panel editor: global-notes.md is writable from all
   * three, and a private per-hook set meant each one only recognized its own
   * writes. `pendingEcho` stays local — it is an event that arrived while a save
   * was in flight, re-judged once that save lands.
   */
  const pendingEchoRef = useRef<{ hash: string } | null>(null);
  /**
   * Identity of THIS editor instance. It rides every save so the doc-saved
   * signal can tell our own write from another surface's.
   */
  const surfaceIdRef = useRef(`notes-editor-${Math.random().toString(36).slice(2)}`);
  /**
   * The open note the person is deleting (beforeDelete): this editor sends nothing by itself meanwhile.
   * Cleared when the note is left, or when the delete failed.
   */
  const deletingRef = useRef<string | null>(null);
  /**
   * The notes being renamed in place (renameOpenNote), by the path they had, while their moves are on the
   * server. Edits of such a note made meanwhile stay dirty and are written only once its path is known
   * again; `departed` holds them when the user left the note (or the page) before the move answered, since
   * by then the editor is gone. By note: held as one "a rename is out", it kept the words of the note
   * opened next from being saved, and nothing sent them once it ended (2026-12-30).
   */
  const renamesRef = useRef(new Map<string, Renaming>());
  /** The path renameOpenNote moved the open note to: the load effect for it keeps everything. */
  const followedPathRef = useRef<string | null>(null);
  /**
   * The rendered editor's remount key. A new key per note opened, so switching notes
   * remounts the editor as before; a rename in place keeps it, so the editor (its
   * caret, undo history and unsaved text) carries on under the new path.
   */
  const remountKeyRef = useRef<{ path: string | null; key: string; seq: number }>({ path: notePath, key: `0:${notePath ?? ''}`, seq: 0 });
  const keptRemountKeyRef = useRef<{ to: string; key: string } | null>(null);
  if (remountKeyRef.current.path !== notePath) {
    const kept = keptRemountKeyRef.current;
    const seq = remountKeyRef.current.seq + 1;
    remountKeyRef.current = kept && kept.to === notePath
      ? { path: notePath, key: kept.key, seq }
      : { path: notePath, key: `${seq}:${notePath ?? ''}`, seq };
    keptRemountKeyRef.current = null;
  }
  /**
   * Unsaved bytes of an editor that was destroyed while dirty, keyed by its
   * note. The click render shows the NEXT note (from the cache, or a spinner)
   * before the load effect runs, so React unmounts the departing editor first,
   * and tiptap empties its storage on destroy; a flush that reached into it
   * then read `undefined.getMarkdown()` (render crash → crash-recovery reload →
   * the edit lost). The editor serializes itself on its own 'destroy' event
   * instead (see onEditorUpdate), and every flush takes that snapshot when the
   * live instance is gone.
   */
  const departedEditRef = useRef<{ path: string; md: string } | null>(null);
  /** The editor instance whose 'destroy' event is already subscribed. */
  const watchedEditorRef = useRef<Editor | null>(null);
  /**
   * The bytes to flush for `path`: the live editor's, else its destroy snapshot; null when neither exists.
   * `leaving`: the note or the page is being left, and nobody waits for a long note to be checked (leavingMarkdown).
   */
  const departingMarkdown = useCallback((path: string, leaving = false): string | null => {
    const editor = editorRef.current;
    if (editor && !editor.isDestroyed) return noteBytes(leaving ? leavingMarkdown(editor, shownBodyRef.current) : savedBody(editor));
    const snap = departedEditRef.current;
    return snap && snap.path === path ? snap.md : null;
  }, []);

  /**
   * A save met another writer's change on the same lines and its banner waits for a press: the typed
   * text is in the editor alone, marked clean so it is not sent. Nothing replaces it meanwhile.
   */
  const inConflict = (path: string | null): boolean => pendingExternalRef.current?.kind === 'conflict' && pendingExternalRef.current.path === path;
  /** The note is left with that banner up: hold the text, shown with its banner when it is opened again. */
  const holdConflict = (path: string | null): void => {
    const md = path && !dirtyRef.current && inConflict(path) ? departingMarkdown(path, true) : null;
    if (path && md != null && md !== lastWrittenRef.current) holdDepartedText(path, { md, base: lastWrittenRef.current, hash: contentHashRef.current, stillThere: true });
  };

  // ── Who owns the unsaved words (the rule: components/notes/unsaved-words.ts) ──
  /** Counts the notes opened here: an answer for an earlier visit changes nothing of this one. */
  const visitRef = useRef(0);
  /** Texts of this visit sent and not answered: one of them found in the note is no one else's change. */
  const sentRef = useRef<SentText[]>([]);
  const noteSent = (md: string, save?: SaveId): void => {
    if (sentRef.current.at(-1)?.landed !== md) sentRef.current.push({ text: md, landed: md });
    if (save) (sentRef.current.at(-1)!.saves ??= []).push(save);
  };
  /**
   * The op id of this editor's next save, picked before there is one: a copy names it, so a page that finds
   * the copy can ask whether that save, which had all of the copy's words, got through.
   */
  const nextOpRef = useRef<string | null>(null);
  const nextSaveId = (path: string): SaveId => ({ op: nextOpRef.current ??= mintOpId(), at: path });
  const takeSaveId = (path: string): SaveId => {
    const save = nextSaveId(path);
    nextOpRef.current = null;
    return save;
  };
  /** The save this editor has out (doSave, beforeDelete). */
  const outRef = useRef<EditorSave | null>(null);
  /**
   * Set while the open note waits for its first read: takes in what is at hand (a text an earlier visit or
   * page left, or the cached note), true when there was some. Text shown before the note is known would be
   * typed in and then lost to the read's answer (2026-12-28).
   */
  const takeAtHandRef = useRef<(() => boolean) | null>(null);
  /** The open note is one being made, and no file of it is known: one that is there may be another note. */
  const neverWritten = (): boolean => lastWrittenRef.current === '' && (contentHashRef.current ?? UNREAD_HASH) === UNREAD_HASH;
  /** Counts the saves of this editor that landed: a read that went out before one is not the note any more. */
  const landedRef = useRef(0);
  /** Set from a key until the words have a copy or are in the note (KEEP_TYPED_MS). */
  const keepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopKeepTimer = (): void => { if (keepTimerRef.current) { clearTimeout(keepTimerRef.current); keepTimerRef.current = null; } };
  /** The words this editor holds that the server has not taken, in storage too: this page can go before they land. */
  const keepWords = (path: string, md: string, base = lastWrittenRef.current, hash = contentHashRef.current, loadedAs?: string): void => {
    stopKeepTimer();
    keepCopy(surfaceIdRef.current, path, {
      md, base, hash, loadedAs, sent: sentRef.current, next: nextSaveId(path), to: renamesRef.current.get(path)?.to,
    });
  };
  /** They are in the note, let go, or someone else's (whose own copy is written by then). */
  const wordsSettled = (): void => { stopKeepTimer(); dropCopy(surfaceIdRef.current); };
  /**
   * Keep what is typed and not saved, now. `typing`: more keys are coming, so it is read the cheap way, in
   * the editor's spelling, with what tells that spelling from what was typed (UnsavedCopy.loadedAs). Else
   * the page goes, and it is the very text the save of that moment sends. The raw view's text is that already, and
   * is read where it stands: put into the editor it would end a word being composed there.
   */
  const keepTyped = useLeanCallback((typing: boolean) => {
    stopKeepTimer();
    const path = currentPathRef.current;
    const editor = editorRef.current;
    if (!path || !dirtyRef.current) return;
    const live = editor && !editor.isDestroyed ? editor : null;
    const raw = live ? waitingRawText(live) : null;
    if (typing && live && raw === null && !gone.isHeld(path)) {
      try {
        // Said against the note as it was read or written, so only while that is the text the editor is of.
        const seed = lastWrittenRef.current === null ? null : splitFrontmatter(lastWrittenRef.current).body;
        const loadedAs = seed === null || sourceOf(live, shownBodyRef.current) !== seed ? null : untouchedMarkdown(live, seed);
        if (loadedAs !== null) {
          const body = quickMarkdown(live);
          if (body === loadedAs && !sentRef.current.length) dropCopy(surfaceIdRef.current); // typed and taken back
          else keepWords(path, noteBytes(body), lastWrittenRef.current, contentHashRef.current, loadedAs);
          return;
        }
      } catch (err) { log.warn('notes', 'the cheap read of a note failed, it is read as for a save', { path, error: String(err) }); }
    }
    const md = raw === null ? departingMarkdown(path, !typing) : noteBytes(raw);
    if (md == null || gone.keepIfHeld(path, md)) return;
    if (md === lastWrittenRef.current && !sentRef.current.length) dropCopy(surfaceIdRef.current);
    else keepWords(path, md);
  }, []);
  /**
   * The page goes or is hidden. The copy first: it is there whatever comes of the save, which then goes
   * at once instead of after the pause (api/client.ts sends it so that it outlives the page), under the id
   * the copy names. Not in the middle of a word being composed: that one goes as always, if the page stays.
   * A note with nothing unsaved is not even read.
   */
  useEffect(() => keepAsPageGoes(() => {
    keepTyped(false);
    if (!timerRef.current || !editorRef.current || untilComposed()) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    void doSave(editorRef.current, true);
  }), []);
  /**
   * The text shown is one an earlier visit left, still on its way (saveLeftText owns it; this editor
   * is clean). The first edit takes it back.
   */
  const leftRef = useRef<LeftText | null>(null);
  const showLeft = useLeanCallback((t: LeftText) => {
    leftRef.current = t;
    void t.done.then(({ beside }) => {
      if (leftRef.current !== t) return; // taken back, in the note already, or another note is open
      leftRef.current = null;
      const path = t.path;
      if (currentPathRef.current !== path) return;
      if (gone.restoreHeld(path)) { sentRef.current = t.sent; return; }
      if (beside) showPending({ kind: 'kept', path, message: beside });
      // In the note now, and what is typed from here on is typed on that: known before the note is read again, which may take a while or fail.
      const landed = getCachedNote(path);
      if (landed && !untilComposed() && t.sent.some((s) => sameText(s.landed, landed.content))) adopt(landed.content, landed.updatedAt, landed.contentHash);
      reloadContent(path);
    });
  }, []);
  /**
   * The editor goes with words of `path` unsaved (another note opened, or the page closed): they are
   * sent until the server answers, after the save still out, if any.
   */
  const saveUnsavedWords = useLeanCallback((path: string) => {
    const out = outRef.current?.path === path ? outRef.current : null; // another note's save says nothing here
    const md = departingMarkdown(path, true) ?? out?.md;
    if (md == null || (md === lastWrittenRef.current && !sentRef.current.length)) return;
    saveLeftText(path, { text: md, base: lastWrittenRef.current, hash: contentHashRef.current, named: !isAutoNamed(path) }, sentRef.current, out ?? firstReadRef.current);
  }, []);
  /** Left while its rename is on the server: neither path is sure yet, so its words wait for the answer (renameOpenNote). */
  const leaveRenaming = (renaming: Renaming): void => {
    const md = dirtyRef.current ? departingMarkdown(renaming.from, true) : null;
    if (md != null) {
      const base = lastWrittenRef.current, hash = contentHashRef.current, copy = `renaming-note:${++departures}`;
      keepCopy(copy, renaming.from, { md, base, hash, sent: sentRef.current, to: renaming.to }); // this editor's own copy goes with it
      renaming.departed.push({ md, base, hash, sent: sentRef.current, out: outRef.current ?? firstReadRef.current, copy });
    }
    dirtyRef.current = false;
  };
  /** A text another view of this note could not save, held while this editor was typed in: it joins the note now, or goes beside it. */
  const bringHeld = (path: string): void => {
    const held = gone.isHeld(path) ? undefined : heldDraft(path);
    if (!held) return;
    const going = saveLeftText(path, { text: held.md, base: held.base, hash: held.hash ?? UNREAD_HASH }, []);
    dropHeld(path);
    void going.done.then(({ beside }) => {
      if (currentPathRef.current !== path) return;
      if (beside && !pendingExternalRef.current) showPending({ kind: 'kept', path, message: beside });
      reloadContent(path);
    });
  };

  /**
   * The one way another version of the open note comes in, whoever brought it (an event, a read, a
   * 409, another view's save). With nothing unsaved the editor shows it. Unsaved words are merged into
   * it, and are then unsaved on it. When the two change the same lines nothing changes here: false, and
   * the words stay with the version they were typed on. `discard`: the person asked for it instead.
   * While a rename of the note is out, what its old name has may be a note someone made there meanwhile:
   * none of it comes in, and the note is read again once the rename has its answer.
   */
  const takeIn = useLeanCallback((path: string, theirs: NoteVersion, discard = false): boolean => {
    if (currentPathRef.current !== path) return false;
    const renaming = renamesRef.current.get(path);
    if (renaming?.to !== undefined) { renaming.unread = true; return !discard; }
    const held = gone.isHeld(path);
    const unsaved = !discard && (dirtyRef.current || held || inConflict(path));
    const left = leftRef.current;
    const ours = (sent: readonly SentText[]) => sent.some((s) => sameText(s.landed, theirs.content));
    if (neverWritten() && hasText(theirs.content) && !ours(sentRef.current)) {
      if (held) return false; // someone made a note of its name meanwhile: its words go beside that one
      if (nameTakenRef.current?.(path)) { readFirst(path); return true; }
    }
    if (left && !unsaved && !discard && !ours(left.sent)) return false; // the text shown is on its way, and meets this version there
    if (!unsaved && !discard && theirs.contentHash === contentHashRef.current) {
      // Nothing new. The bytes are not pushed back into the editor: many notes do not round-trip byte
      // for byte, and a re-parse of the same note reads as a flash.
      if (pendingExternalRef.current?.kind !== 'kept') showPending(null);
      gone.clearMissing(path);
      return true;
    }
    // Another writer's bytes: it holds this path, so the note keeps its name.
    if (!ours(left ? left.sent : sentRef.current)) forgetAutoName(path);
    let text = theirs.content;
    /** The frontmatter is in the text on the screen, typed there: it stays there. */
    let typedBlock = false;
    if (unsaved) {
      const words = departingMarkdown(path) ?? (held ? heldDraft(path)?.md : null);
      if (words == null) return false;
      const { frontmatter, body } = splitFrontmatter(theirs.content);
      if (noteProtectionOf(frontmatter, body) === 'locked') {
        // Locked meanwhile (docs/reference/locked-notes.md): no plain text goes over it. The words wait as an
        // unsaved edit of the locked note, saved sealed once the person unlocks.
        keepUnsavedEdit(path, { text: words, base: lastWrittenRef.current ?? '', hash: 'before-lock' });
      } else {
        const merge = mergeOver(lastWrittenRef.current, sentRef.current, words, theirs.content);
        if (!merge.ok) {
          log.warn('notes', 'unsaved words and a newer version of the note change the same lines', { path, conflicts: merge.conflicts, overBudget: merge.overBudget });
          return false;
        }
        text = merge.merged;
        typedBlock = (!frontmatterRef.current || isOnlyId(frontmatterRef.current)) && splitFrontmatter(words).frontmatter !== frontmatterRef.current;
      }
    }
    contentHashRef.current = theirs.contentHash;
    lastWrittenRef.current = theirs.content;
    sentRef.current = [];
    leftRef.current = null;
    if (pendingEchoRef.current?.hash === theirs.contentHash) pendingEchoRef.current = null;
    putCachedNote(path, { content: theirs.content, updatedAt: theirs.updatedAt ?? new Date().toISOString(), contentHash: theirs.contentHash });
    const shown = typedBlock ? splitTyped(text) : splitFrontmatter(text);
    frontmatterRef.current = shown.frontmatter;
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    dirtyRef.current = text !== theirs.content;
    untypedRef.current = !dirtyRef.current;
    const live = !!editorRef.current && !editorRef.current.isDestroyed;
    showBody(shown.body);
    setUpdatedAt(theirs.updatedAt ?? null);
    setSaveStatus(dirtyRef.current && mergeTriesRef.current > 0 ? 'saving' : 'idle');
    if (pendingExternalRef.current?.kind !== 'kept') showPending(null);
    if (dirtyRef.current) keepWords(path, text); else wordsSettled();
    if (held) dropHeld(path);
    gone.clearMissing(path);
    if (dirtyRef.current) {
      log.info('notes', 'unsaved words merged into a newer version of the note', { path, inARow: mergeTriesRef.current });
      editSeqRef.current++;
      if (live) saveSoon();
      else {
        // Shown and never typed in, so no editor is known to send it from.
        dirtyRef.current = false;
        showLeft(saveLeftText(path, { text, base: theirs.content, hash: theirs.contentHash }, []));
        wordsSettled();
      }
    }
    return true;
  }, []);

  /** 409s merged in a row for one note: a merge whose save 409s again merges again (pauseBeforeRead). */
  const mergeTriesRef = useRef(0);

  /** Save after a pause in the typing. */
  const saveSoon = useLeanCallback((editor: Editor | null = editorRef.current, ms = DEBOUNCE_MS) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!editor) return;
    // Nulled BEFORE doSave: a stale timer reads as a save still to send.
    timerRef.current = setTimeout(() => { timerRef.current = null; void doSave(editor); }, ms);
  }, []);

  /**
   * A 409 on save: the note as the server holds it (the 409's `serverContent` when it carries one,
   * else a read) is taken in. False: the same lines changed, and the caller shows the conflict. Throws when the server cannot be read: that says nothing about the note.
   */
  const mergeAfterConflict = useCallback(async (pathToSave: string, err: { body?: unknown }): Promise<boolean> => {
    const visit = visitRef.current;
    await pauseBeforeRead(mergeTriesRef.current);
    const b = (err.body && typeof err.body === 'object' ? err.body : {}) as { serverContent?: unknown; serverHash?: unknown; currentHash?: unknown };
    const givenHash = typeof b.serverHash === 'string' ? b.serverHash : typeof b.currentHash === 'string' ? b.currentHash : null;
    let theirs: NoteVersion = typeof b.serverContent === 'string' && givenHash && mergeTriesRef.current < 3
      ? { content: b.serverContent, contentHash: givenHash } : await fetchNoteContent(pathToSave);
    // Merged under a word being composed, its letters so far stay in the note: after it, with the note as it is by then.
    for (let composing = untilComposed(); composing; composing = untilComposed()) { await composing; theirs = await fetchNoteContent(pathToSave); }
    if (visitRef.current !== visit) return false; // another note, or this one opened again: its words went on without this editor
    mergeTriesRef.current++;
    return takeIn(pathToSave, theirs);
  }, []);

  /**
   * Read the note and take it in. `latest`: the person asked for the latest instead of their words
   * (`pressedAt`: the edit count at the press; what they typed since is not part of that), which are in
   * the note `keptAt` by now.
   */
  const reloadContent = useLeanCallback((targetPath: string, latest?: { pressedAt: number; keptAt: string | null }) => {
    const landed = landedRef.current;
    fetchNoteContent(targetPath)
      .then((r) => {
        if (currentPathRef.current !== targetPath) return;
        const composing = untilComposed();
        if (composing) { void composing.then(() => { if (currentPathRef.current === targetPath) reloadContent(targetPath, latest); }); return; }
        if (landedRef.current !== landed) { reloadContent(targetPath, latest); return; } // read before our own save landed
        // A save is out: it meets this version (409), or this is that save. Judged once it answers.
        if (savingRef.current) { pendingEchoRef.current = { hash: r.contentHash }; return; }
        const letGo = latest !== undefined && latest.pressedAt === editSeqRef.current;
        if (takeIn(targetPath, r, letGo) && letGo && latest.keptAt) showPending({ kind: 'kept', path: targetPath, message: latest.keptAt });
      })
      .catch(() => {});
  }, []);

  /** Dismiss the reload affordance without applying (user keeps editing). */
  const dismissExternalChange = useCallback(() => {
    showPending(null);
  }, []);

  const hasUnsavedEdits = useLeanCallback(() => dirtyRef.current || !!timerRef.current || savingRef.current, []);

  /**
   * Call RIGHT BEFORE deleting `path`: its last words are saved first, so they are in its history. For the
   * open note that is what is typed; left meanwhile, the words go on without the editor as always
   * (saveLeftText) and are waited for. Rejects, in words to show, when they could not be saved within
   * DELETE_WAIT_MS: the note is then not deleted, and they stay in it.
   */
  const beforeDelete = useLeanCallback(async (path: string): Promise<DeletePass> => {
    const until = Date.now() + DELETE_WAIT_MS;
    const inTime = <T,>(step: Promise<T>): Promise<T> => Promise.race([step, new Promise<never>((_ok, no) => { setTimeout(() => no(new Error('no answer in time')), Math.max(0, until - Date.now())); })]);
    const open = () => currentPathRef.current === path;
    const undo = () => {
      if (deletingRef.current !== path) return;
      deletingRef.current = null;
      if (open() && dirtyRef.current) saveSoon();
    };
    try {
      for (let merges = 0; ;) {
        if (Date.now() >= until) throw new Error('no answer in time');
        if (open()) deletingRef.current = path; // again: leaving the note and coming back cleared it
        const left = leftText(path);
        if (left) { await inTime(left.done); continue; }
        if (outRef.current?.path === path) { await inTime(outRef.current.settled); continue; }
        if (open() && firstReadRef.current) { await inTime(firstReadRef.current.result); continue; }
        const md = open() ? departingMarkdown(path) : null; // read first: it brings in the raw view's last keys
        if (md == null || !dirtyRef.current || gone.isHeld(path)) break;
        if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
        const seq = editSeqRef.current;
        const visit = visitRef.current;
        const save = takeSaveId(path);
        noteSent(md, save);
        const result = trackSave(path, saveNoteContent(path, md, contentHashRef.current ?? undefined, surfaceIdRef.current, save.op));
        const { out, settle } = outSave(path, md, result);
        outRef.current = out;
        try {
          const r = await inTime(result);
          if (visitRef.current !== visit) continue; // left meanwhile: its words went on by themselves
          contentHashRef.current = r.contentHash;
          wrote(md, r.id);
          sentRef.current = [];
          landedRef.current++;
          mergeTriesRef.current = 0;
          wordsSettled();
          dirtyRef.current = editSeqRef.current !== seq;
        } catch (err) {
          if (visitRef.current !== visit) continue;
          // Changed elsewhere meanwhile: merged, and the merge is what is saved before the delete.
          if ((err as { status?: unknown } | null)?.status !== 409 || merges++ >= MAX_MERGES || !(await inTime(mergeAfterConflict(path, err as { body?: unknown })))) throw err;
        } finally {
          if (outRef.current === out) outRef.current = null;
          settle();
        }
      }
    } catch (err) {
      log.warn('notes', 'A note was not deleted: its last words are not saved', { path, error: err instanceof Error ? err.message : String(err) });
      undo();
      throw new Error(`Not deleted: the last words typed in ${noteLabel(path)} could not be saved. They are still in it. Try again in a moment.`);
    }
    if (heldDraft(path) || (open() && inConflict(path))) {
      undo();
      throw new Error(`Not deleted: ${noteLabel(path)} has words that are not saved. Open it and settle the notice above its text first.`);
    }
    const done = (): boolean => {
      // Left meanwhile, or left and open again: a save of its words is refused, and holds them.
      if (!open() || (deletingRef.current !== path && hasHeldText(path))) return hasHeldText(path);
      const md = departingMarkdown(path);
      if (md == null || !dirtyRef.current || md === lastWrittenRef.current) return false;
      deletingRef.current = null;
      gone.holdDeleted(path, md, lastWrittenRef.current, contentHashRef.current);
      return true;
    };
    return { undo, done };
  }, []);

  /** The note as it was read is what is shown, and what the next save starts from. */
  const adopt = (c: string, u: string, contentHash: string): void => {
    // Split frontmatter out of the editing surface; keep it for re-save so
    // the stamped id never renders as a heading or gets duplicated.
    const { frontmatter, body } = splitFrontmatter(c);
    frontmatterRef.current = frontmatter;
    lastWrittenRef.current = c;
    contentHashRef.current = contentHash;
    untypedRef.current = true;
    showBody(body);
    setUpdatedAt(u);
  };

  const someoneWrote = (path: string, contentHash: string): void => {
    const renaming = renamesRef.current.get(path);
    if (renaming?.to !== undefined) { renaming.unread = true; return; } // this note, or another at its old name (takeIn)
    // Typed text here: say so now, and let its save (or this event's read, for a note not typed in) take
    // the change in. A conflict waits for its press; held words try to merge with every change.
    if (!neverWritten()) forgetAutoName(path); // else it may be another note's name, and this one's is still to pick
    if (inConflict(path)) return;
    if (dirtyRef.current && !gone.isHeld(path)) {
      log.info('notes', 'External note update deferred (editor dirty)', { path, contentHash });
      contentHashRef.current ??= UNREAD_HASH; // a new note, and someone made it: no save goes over theirs
      showPending({ kind: 'external', path });
      return;
    }
    log.info('notes', 'Note updated externally, reloading', { path, contentHash });
    reloadContent(path);
  };

  /**
   * The words shown were sent by a page that is gone, and typed on before the server said whether they are in the
   * note: what is typed goes out once it is known which version it goes on from.
   */
  const waitForVersion = (left: LeftText, asks: OutSave): void => {
    firstReadRef.current = asks;
    void asks.result.then(() => {
      if (firstReadRef.current !== asks) return;
      firstReadRef.current = null;
      lastWrittenRef.current = left.base;
      contentHashRef.current = left.hash;
      const path = currentPathRef.current;
      const echo = pendingEchoRef.current;
      pendingEchoRef.current = null;
      if (path && echo && echo.hash !== left.hash) someoneWrote(path, echo.hash);
      if (dirtyRef.current) saveSoon();
    });
  };

  /**
   * Read the note being made, once its file is written: only then is it known what its first save starts
   * from. A server that cannot be reached is asked again until it answers, as long as the note is open.
   */
  const readFirst = (notePath: string): void => {
    const visit = visitRef.current;
    const here = () => visitRef.current === visit;
    let at = notePath;
    if (contentHashRef.current === UNREAD_HASH) contentHashRef.current = null; // said of a note that had its name
    const read = async (): Promise<{ contentHash: string; readAt: string }> => {
      at = await whenMadeRef.current?.(at) ?? at;
      let r: CachedNote | null = null;
      for (let answered = false; !answered;) {
        try {
          r = await untilAnswered(() => loadNoteIntoCache(at), Date.now() + KEEP_SAVING_LIMIT_MS);
          answered = true;
        } catch (err) {
          if ((err as { status?: unknown } | null)?.status === 404) answered = true; // no such file: the first save makes it
          else if (!here() || !writeRetryable(err)) {
            if (here()) contentHashRef.current ??= UNREAD_HASH; // may be there: nothing is written over it
            return { contentHash: UNREAD_HASH, readAt: at };
          }
        }
      }
      if (!r) return { contentHash: '', readAt: at };
      const { frontmatter, body } = splitFrontmatter(r.content);
      if (body.trim() && nameTakenRef.current?.(at)) return read(); // open or left, it is made at another name
      const base = { contentHash: body.trim() ? UNREAD_HASH : r.contentHash, readAt: at };
      if (!here() || contentHashRef.current !== null) return base;
      if (!body.trim()) {
        // The file just made, with the id the server gave it. The editor is not touched: what is in it was typed.
        frontmatterRef.current = frontmatter;
        lastWrittenRef.current = r.content;
        contentHashRef.current = r.contentHash;
        setUpdatedAt(r.updatedAt);
      } else if (!dirtyRef.current) adopt(r.content, r.updatedAt, r.contentHash);
      else {
        // A note of that name is there after all: the words are merged into it, or their save is refused and says so.
        contentHashRef.current = UNREAD_HASH;
        if (untilComposed()) reloadContent(at); else takeIn(at, r);
      }
      return base;
    };
    const first: OutSave = {
      md: '',
      // Its words wait for this answer, so there is always one: they are sent as onto a version not read.
      result: read().catch((err) => {
        log.warn('notes', 'The first read of a new note failed', { path: at, error: err instanceof Error ? err.message : String(err) });
        if (here()) {
          // It may have failed half way into the note it read: that is no version the words were typed on.
          frontmatterRef.current = lastWrittenRef.current = '';
          contentHashRef.current = UNREAD_HASH;
        }
        return { contentHash: UNREAD_HASH, readAt: at };
      }),
    };
    firstReadRef.current = first;
    void first.result.then(() => {
      if (firstReadRef.current !== first) return;
      firstReadRef.current = null;
      const path = currentPathRef.current;
      const echo = pendingEchoRef.current;
      pendingEchoRef.current = null;
      if (path && echo && echo.hash !== contentHashRef.current) someoneWrote(path, echo.hash);
      if (dirtyRef.current && !timerRef.current) saveSoon(); // typed meanwhile
    });
  };

  // ── Listen for external notes updates via WebSocket ──
  useEvent('notes:updated', (data: unknown) => {
    if (!data || typeof (data as any).source !== 'string') return;
    const { source, contentHash } = data as { source: string; contentHash: string };
    const path = currentPathRef.current;
    if (!path) return;

    // Map current note path to the canonical source format:
    // `notes/{vault-path-without-.md}`. EVERY emitter uses it — the legacy
    // /api/notes/global route and the agent files tool translate their
    // 'notes/global' alias to 'notes/global-notes' before emitting, so
    // global-notes.md edits from any surface land here with one name.
    // ('notes/global' on the wire would mean a literal vault-root global.md.)
    const normalizedPath = path.replace(/\.md$/, '');
    if (source !== `notes/${normalizedPath}`) return;

    // Self-echo: this event is the WS broadcast of a save made in THIS BROWSER
    // (ours, or another surface's — same note, one registry). Never treat it as
    // an external change: the false "note changed on disk" banner was a major
    // source of the mid-typing flash, and a sibling surface's bytes already
    // reached us through the local doc-saved signal.
    if (wasSavedHere(noteDocKey(path), contentHash)) return;

    // A save is in flight — ours, or another surface's on this same note. The
    // server emits the WS event before the PUT response carries the new hash, so
    // this may still be that save's echo. Park it; doSave re-judges it the
    // moment the save response lands.
    // So may the one of a file being written for a new note: judged once that file is read.
    if (savingRef.current || firstReadRef.current || isDocSaveInFlight(noteDocKey(path))) {
      pendingEchoRef.current = { hash: contentHash };
      return;
    }

    if (contentHash !== contentHashRef.current) someoneWrote(path, contentHash);
  });

  // ── The same note, saved by another surface of this page ────────────────────
  // global-notes.md is editable from the home Notes panel, this editor, and the
  // Files panel; any vault note is editable from this editor AND the Files panel
  // rooted at the vault. Those surfaces do not share a content store, so the
  // browser-local doc-saved signal is what keeps them from diverging — it is
  // synchronous and carries the bytes, so nothing here waits for the server.
  useEffect(() => {
    if (!notePath) return;
    return subscribeDocSaved(noteDocKey(notePath), (sig: DocSavedSignal) => {
      if (sig.origin === surfaceIdRef.current) return; // our own save
      if (currentPathRef.current !== notePath) return; // switched away meanwhile
      if (sig.contentHash === contentHashRef.current) return; // already these bytes
      // The parked WS echo (if any) belongs to THIS write — this signal is the
      // authoritative version of it, so drop the parked copy either way.
      pendingEchoRef.current = null;
      if (inConflict(notePath)) { forgetAutoName(notePath); return; }
      const bytes = sig.content;
      const ownWords = bytes != null && sentRef.current.some((s) => sameText(s.landed, bytes));
      if (savingRef.current || (dirtyRef.current && !ownWords && !gone.isHeld(notePath))) {
        // Same dirty-guard as the WS path: the save of what is typed meets this version and merges.
        log.info('notes', 'Note saved in another view — deferred (editor dirty)', { path: notePath });
        if (!ownWords) { forgetAutoName(notePath); showPending({ kind: 'external', path: notePath }); }
        return;
      }
      // No bytes (the server stamped an id into them): read rather than guess.
      if (bytes == null || untilComposed()) reloadContent(notePath);
      else takeIn(notePath, { content: bytes, contentHash: sig.contentHash });
    });
  }, [notePath, reloadContent]);

  // ── Visibility / focus reload — catch external edits when tab regains focus ──
  useEffect(() => {
    let lastCheck = 0;
    const THROTTLE_MS = 2000;

    const check = () => {
      if (dirtyRef.current) return; // don't overwrite unsaved user edits
      if (firstReadRef.current) return; // it is being made: what is at its name now may be another note
      const p = currentPathRef.current;
      if (!p || inConflict(p)) return;
      const now = Date.now();
      if (now - lastCheck < THROTTLE_MS) return;
      lastCheck = now;
      reloadContent(p);
    };

    const onVisibility = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', check);
    };
  }, [reloadContent]);

  // Load content when path changes
  useEffect(() => {
    const first = typedFirstRef.current;
    typedFirstRef.current = null;
    if (followedPathRef.current != null && followedPathRef.current === notePath && currentPathRef.current === notePath) {
      // renameOpenNote moved the open note here: the same note in the same editor,
      // already loaded, hashes and unsaved text included. Nothing to flush or load.
      followedPathRef.current = null;
      return;
    }
    followedPathRef.current = null;
    // Capture the previous path before overwriting the ref so the flush below
    // can save to the correct (old) file.
    const prevPath = currentPathRef.current;
    currentPathRef.current = notePath;
    // Another note: its name waits for this editor's own next save of it.
    setOwnSave(null);

    // Left a note whose rename is still on the server: neither path is sure yet, so
    // its unsaved text waits for the move's answer (renameOpenNote writes it there).
    const renaming = prevPath ? renamesRef.current.get(prevPath) : undefined;
    if (renaming) leaveRenaming(renaming);

    // Switching notes invalidates any deferred external change for the old note (a held
    // deleted note keeps its text in useNoteGone for when the person comes back).
    const heldPrev = gone.keepIfHeld(prevPath, prevPath ? departingMarkdown(prevPath, true) : null);
    holdConflict(prevPath);
    pendingExternalRef.current = null;
    setPendingExternal(null);
    pendingEchoRef.current = null;

    // Clear any "Saved" fade timer from the previous note so it can't
    // overwrite the new note's save status (e.g. masking "Saving...").
    if (savedFadeTimerRef.current) {
      clearTimeout(savedFadeTimerRef.current);
      savedFadeTimerRef.current = null;
    }

    // Left while it is being deleted: beforeDelete waits for its words, or once it is deleted their save
    // is refused (it names a hash, so it never brings the note back) and holds them.
    deletingRef.current = null;

    // The previous note's unsaved words go on without this editor. No timer need be pending: one that
    // fired while another save was out sent nothing (doSave).
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!heldPrev && dirtyRef.current && prevPath) saveUnsavedWords(prevPath);
    wordsSettled(); // on their way, held, or waiting for the rename

    visitRef.current++;
    editorRef.current = null; // the other note's editor: nothing of this one goes into it
    sentRef.current = [];
    leftRef.current = null;
    mergeTriesRef.current = 0;
    departedEditRef.current = null;
    gone.resetMissing();
    setSaveStatus('idle');
    dirtyRef.current = false;
    contentHashRef.current = null;
    firstReadRef.current = null;
    frontmatterRef.current = '';
    givenIdRef.current = null;
    typedAsTextRef.current = null;
    lastWrittenRef.current = null;
    untypedRef.current = false;
    if (!notePath) {
      setContent(null);
      setUpdatedAt(null);
      return;
    }
    let cancelled = false;

    // 404: a note the person is making starts empty (its first save, with no hash, creates
    // it); any other shows as not here (useNoteGone).
    const startEmpty = () => {
      dropCachedNote(notePath);
      setUpdatedAt(null);
      contentHashRef.current = null;
      if (mayCreateRef.current?.(notePath)) {
        frontmatterRef.current = '';
        lastWrittenRef.current = '';
        showBody('');
        return;
      }
      setContent(null);
      gone.markMissing(notePath);
    };

    // Text held for this note when it was deleted under it: shown again, with its banner.
    if (gone.restoreHeld(notePath)) return;

    // Null once the note's text is known here.
    takeAtHandRef.current = () => {
      const cached: CachedNote | undefined = getCachedNote(notePath);
      // Text of this note an earlier visit or page left, still on its way: shown, not the older note.
      const back = leftText(notePath) ?? (cached ? wordsLeftFor(notePath, cached) : null);
      if (back instanceof Promise) return false; // the read below waits for it
      const left = back;
      if (left) {
        takeAtHandRef.current = null;
        const { frontmatter, body } = splitFrontmatter(left.text);
        frontmatterRef.current = frontmatter;
        lastWrittenRef.current = left.base;
        contentHashRef.current = left.hash;
        showBody(body);
        setUpdatedAt(null);
        showLeft(left);
        return true;
      }
      if (!cached) return false;
      takeAtHandRef.current = null;
      adopt(cached.content, cached.updatedAt, cached.contentHash);
      return true;
    };
    // Cache hit: the render that followed the click already shows these bytes (see `doc`); they are the
    // baseline, and the disk is checked quietly. Else `doc` keeps its old tag, so this render and the ones
    // until the bytes land read as loading (spinner), not as an empty or failed note.
    if (takeAtHandRef.current()) {
      if (leftRef.current) return () => { takeAtHandRef.current = null; };
    } else if (mayCreateRef.current?.(notePath)) {
      // No text to wait for: the keys pressed next are its first words, and until the read was answered they
      // went nowhere (2026-12-28: the first letters after Create).
      takeAtHandRef.current = null;
      startEmpty();
      if (first?.path === notePath) onEditorUpdate(first.editor);
      readFirst(notePath);
      return () => { cancelled = true; };
    } else if (docRef.current.path === notePath) setDoc({ path: null, body: null }); // its text of an earlier visit, older than the note
    const landed = landedRef.current;
    const arrived = textsArrived(notePath);
    loadNoteIntoCache(notePath)
      .then(async (r) => {
        if (takeAtHandRef.current) await wordsLeftFor(notePath, r);
        if (textsArrived(notePath) !== arrived && !leftText(notePath)) r = await loadNoteIntoCache(notePath);
        if (cancelled || currentPathRef.current !== notePath) return;
        if (takeAtHandRef.current) {
          if (leftText(notePath) && takeAtHandRef.current()) return;
          takeAtHandRef.current = null;
          adopt(r.content, r.updatedAt, r.contentHash);
          return;
        }
        if (r.contentHash === contentHashRef.current) return;
        if (landedRef.current !== landed || untilComposed()) { reloadContent(notePath); return; } // read before our own save landed, or a word is being composed
        // Changed on disk while it was closed. Typed in already: merged, or its save meets the change.
        if (savingRef.current) showPending({ kind: 'external', path: notePath });
        else takeIn(notePath, r);
      })
      .catch((err) => {
        if (cancelled || currentPathRef.current !== notePath) return;
        if (takeAtHandRef.current) {
          takeAtHandRef.current = null;
          if (err?.status === 404) { startEmpty(); return; }
          setContent(null);
          log.error('notes', 'Failed to load note', { path: notePath, error: err.message });
          return;
        }
        // Gone from disk while cached (moved or deleted elsewhere): the cached
        // bytes must not stand in for a note that is not there.
        if (err?.status === 404 && !dirtyRef.current && !leftRef.current) startEmpty();
        // Dirty: the editor keeps the text, and its save is refused (410) instead of recreating it.
        /* any other failure: the cached bytes stand; the next open re-checks */
      });
    return () => { cancelled = true; takeAtHandRef.current = null; };
  }, [notePath]);

  // Save function
  /** `leaving`: the page goes, see departingMarkdown. */
  const doSave = useCallback(async (editor: Editor, leaving = false) => {
    const pathToSave = currentPathRef.current;
    // Being deleted: nothing is sent.
    if (!pathToSave || deletingRef.current === pathToSave) return;
    if (savingRef.current || firstReadRef.current || renamesRef.current.has(pathToSave)) {
      // A save is still out (this note's, or that of the note open before it), or its file or its path is not
      // known yet: the words are sent once that is answered. Until then they are nowhere but here: a copy is
      // kept, and it shows.
      const words = departingMarkdown(pathToSave, leaving);
      if (words) { keepWords(pathToSave, words); setSaveStatus('saving'); }
      return;
    }
    // Re-attach the preserved frontmatter so the saved bytes are
    // `frontmatter + editedBody` — keeps the id stable (no re-stamp) and the
    // round-trip byte-clean.
    // A timer can outlive its editor (the panel remounted with the path unchanged):
    // the destroyed instance has no storage, but its destroy snapshot has the bytes.
    let editorMd: string, md: string;
    if (editor.isDestroyed) {
      const snap = departedEditRef.current;
      if (!snap || snap.path !== pathToSave) return;
      const { frontmatter, body } = splitFrontmatter(snap.md);
      editorMd = body;
      md = frontmatter ? snap.md : noteBytes(body); // the block it has may be one typed since
    } else {
      editorMd = leaving ? leavingMarkdown(editor, shownBodyRef.current) : savedBody(editor);
      md = noteBytes(editorMd);
    }
    // Deleted since it was read: the text is held, never sent, until the person saves it as a new note.
    if (gone.keepIfHeld(pathToSave, md)) return;
    if (md === lastWrittenRef.current && !sentRef.current.length) {
      // The editor re-emitted the bytes already on disk (its normalization pass
      // on open, or an edit that was undone). Nothing to write. The editor is
      // clean now, so a deferred external write (§6.2) can be applied, exactly as
      // after a real save.
      dirtyRef.current = false;
      wordsSettled();
      setSaveStatus('idle');
      if (pendingExternalRef.current?.kind === 'external' && pendingExternalRef.current.path === pathToSave) {
        log.info('notes', 'Applying deferred external update (editor now clean)', { path: pathToSave });
        reloadContent(pathToSave);
      }
      return;
    }

    savingRef.current = true;
    setSaveStatus('saving');
    // Shared "a save is mid-air for this note" flag: another surface holding the
    // same note parks its echo handling on it, exactly as we park on theirs.
    const docKey = noteDocKey(pathToSave);
    beginDocSave(docKey);

    const editSeq = editSeqRef.current;
    const visit = visitRef.current;
    /** Left meanwhile: the words went on without this editor (saveUnsavedWords), which has this save's answer too. */
    const here = () => visitRef.current === visit;
    // What this save was made from, read before it goes out.
    const sentHash = contentHashRef.current;
    const base = lastWrittenRef.current;
    const save = takeSaveId(pathToSave);
    noteSent(md, save);
    // saveNoteContent announces the write on the shared doc-saved signal (and registers its hash), so
    // every other mounted view of this note converges without waiting for the server's echo.
    const result = trackSave(pathToSave, saveNoteContent(pathToSave, md, sentHash ?? undefined, surfaceIdRef.current, save.op));
    const { out, settle } = outSave(pathToSave, md, result);
    outRef.current = out;
    /** The next save: a merge made after a refusal goes out at once, before the other writer comes first again. */
    let nextMs = DEBOUNCE_MS;
    try {
      const saved = await result;
      if (!here()) return;
      const path = currentPathRef.current!; // renamed in place meanwhile: the bytes went along
      landedRef.current++;
      sentRef.current = [];
      mergeTriesRef.current = 0;
      // An echo parked while this save was in flight: if it matches what we
      // just wrote — or any other save this browser made meanwhile — it was
      // ours. Otherwise it's a REAL external write that raced our save; surface
      // it via the normal deferred affordance.
      const echo = pendingEchoRef.current;
      pendingEchoRef.current = null;
      if (echo && echo.hash !== saved.contentHash && !wasSavedHere(docKey, echo.hash)) {
        forgetAutoName(path);
        showPending({ kind: 'external', path });
      }
      // A save that lands lifts a refusal shown for this note (WP11), and a conflict: the text is in it.
      if (pendingExternalRef.current?.kind === 'needs-leader' || inConflict(path)) showPending(null);
      setUpdatedAt(saved.updatedAt);
      contentHashRef.current = saved.contentHash;
      // First save of a brand-new note: the server just stamped the id into it. Kept, so that
      // subsequent saves re-send it instead of triggering another stamp + a changed identity.
      wrote(md, saved.id);
      if (editSeqRef.current === editSeq) wordsSettled();
      else { stopKeepTimer(); keepTimerRef.current = setTimeout(() => keepTyped(true), 0); } // the keys since then waited as long as this save took
      putCachedNote(path, { content: lastWrittenRef.current!, updatedAt: saved.updatedAt, contentHash: saved.contentHash });
      setSaveStatus('saved');
      // Typed on while this save was out: still dirty, so the finally below saves that too
      // (it was cleared here before, and that text waited for the next keystroke).
      dirtyRef.current = editSeqRef.current !== editSeq;
      setOwnSave((prev) => ({ path, seq: (prev?.seq ?? 0) + 1 }));
      // Adopt what we just wrote as the content STATE (same as the home Notes
      // panel does). Two reasons, and the second one is load-bearing: a remount
      // (pop-out, tab hop) must seed from the saved text rather than the text
      // this note had when it loaded; and NotesEditor skips ONE external
      // `content` change after a local edit (its isSourceRef stays set until a
      // sync effect consumes it), so without a change here the FIRST write from
      // another surface was applied to this hook's state but never reached the
      // editor — leaving stale text that the next save wrote back over the other
      // surface's change.
      setContent(editorMd);
      // Fade "Saved" indicator after 2s
      if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
      savedFadeTimerRef.current = setTimeout(() => setSaveStatus('idle'), 2000);
      if (!dirtyRef.current) {
        // §6.2 auto-apply: an external write that came while we were dirty can now be read.
        // Not while an edit made during this save is still to be written: that save meets it.
        if (pendingExternalRef.current?.kind === 'external') {
          log.info('notes', 'Applying deferred external update (editor now clean)', { path });
          reloadContent(path);
        }
        bringHeld(path);
      }
    } catch (err: any) {
      if (!here()) return;
      const status = err?.status;
      // Renamed while this save was out, or about to be deleted: the refusal is about a path the note
      // left. The words stay unsaved; the new path's save (or the failed delete's undo) sends them.
      // Typed on meanwhile: the copy is of all of it.
      if (status !== 423) keepWords(pathToSave, (editSeqRef.current === editSeq ? null : departingMarkdown(pathToSave)) ?? md, base, sentHash);
      if (status !== 423 && (currentPathRef.current !== pathToSave || renamesRef.current.has(pathToSave) || deletingRef.current === pathToSave)) return;
      if (status === 410) {
        // Deleted since it was read (the server never recreates a note a save names by hash):
        // the text is held, and the banner offers to save it as a new note.
        gone.holdDeleted(pathToSave, md, base, sentHash);
        wordsSettled();
        setSaveStatus('idle');
        return;
      }
      if (status === 423) {
        // Locked meanwhile, here or in another window (docs/reference/locked-notes.md): no plain text
        // goes over it. What was typed waits as an unsaved edit of the locked note and is saved sealed
        // (merged on its plain base) once the person unlocks; the page reads the note again, locked.
        setSaveStatus('idle');
        wordsSettled(); // no plain text of a locked note stays in storage
        savingRef.current = false;
        reloadContent(pathToSave);
        return;
      }
      if (status === 409) {
        // Another writer changed the note since our base: it holds this path, so the note keeps its
        // name from now on (useNoteAutoName), and its version is taken in (WP11): what is typed is
        // merged into it, and the finally below saves the merge.
        let taken = false;
        try { taken = await mergeAfterConflict(pathToSave, err); } catch (e) {
          // The server went away between the two: this save is tried again, as any failed one.
          if (here()) setSaveStatus('error');
          log.warn('notes', 'A changed note could not be read', { path: pathToSave, error: e instanceof Error ? e.message : String(e) });
          return;
        }
        if (taken) nextMs = 0;
        if (taken || !here()) return;
        // The same lines changed: the words stay in the editor with a banner, and nothing is sent or
        // shown over them until the person loads the latest, or an edit makes the two merge.
        mergeTriesRef.current = 0;
        const words = departingMarkdown(pathToSave); // typed on while the note was read
        if (words != null) keepWords(pathToSave, words);
        log.warn('notes', 'Note save conflict (write-write), surfacing before reload', { path: pathToSave });
        showPending({ kind: 'conflict', path: currentPathRef.current ?? pathToSave });
        setSaveStatus('idle');
        dirtyRef.current = false;
        return;
      }
      // A host replica that cannot keep this save while the Mac is away says why (WP11).
      const away = status === 503 ? leaderErrorMessage(err?.body) : null;
      setSaveStatus('error');
      if (away) {
        log.warn('notes', 'Note save needs the Mac', { path: pathToSave, message: away });
        showPending({ kind: 'needs-leader', path: pathToSave, message: away });
        return;
      }
      log.error('notes', 'Failed to save note', { path: pathToSave, error: err.message });
    } finally {
      savingRef.current = false;
      if (outRef.current === out) outRef.current = null;
      settle();
      endDocSave(docKey);
      // If new dirty content arrived while we were saving (in this note, or in the one opened
      // since: its own timer found this save still out), schedule another save.
      if (dirtyRef.current && editorRef.current) saveSoon(editorRef.current, nextMs);
    }
  }, []);

  /**
   * User-initiated (or auto-on-idle) apply of a deferred external change: reload the on-disk
   * content and dismiss the banner ("reload" + the §6.2 auto-apply once idle+clean). For a note
   * deleted under its text (`deleted`): save the held text as a new note (useNoteGone).
   */
  const loadingLatestRef = useRef(false);
  const applyExternalChange = useLeanCallback(async () => {
    const p = currentPathRef.current;
    if (!p) return;
    if (gone.isHeld(p)) { void gone.saveHeldAsNew(); return; }
    if (!inConflict(p)) { reloadContent(p); return; }
    // "Load latest": the one press that takes words out of the editor. They are in a note beside this
    // one first; when they cannot be, they stay. (The read brings the raw view's last keys in too.)
    if (loadingLatestRef.current) return;
    loadingLatestRef.current = true;
    const visit = visitRef.current;
    // Pressed right after a key: the words of that key are in what is kept, not in a save of their own.
    departingMarkdown(p); // the raw view's last keys come in, as an edit
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    if (outRef.current?.path === p) await outRef.current.settled;
    try {
      if (visitRef.current !== visit) return;
      if (!inConflict(p)) { reloadContent(p); return; } // that save landed, or merged
      const md = departingMarkdown(p);
      const pressedAt = editSeqRef.current;
      const keptAt = md == null || md === lastWrittenRef.current ? null : await keepBeside(p, md);
      if (md != null && md !== lastWrittenRef.current && !keptAt) throw new Error('every restored name of it is taken.');
      if (visitRef.current !== visit) return;
      if (editSeqRef.current === pressedAt) dirtyRef.current = false; // all of it is kept: no save of it goes out before the read is back
      reloadContent(p, { pressedAt, keptAt });
    } catch (err) {
      // Locked meanwhile: taken in as it is, the words wait for the unlock (takeIn).
      if ((err as { status?: unknown } | null)?.status === 423) { if (visitRef.current === visit) reloadContent(p); return; }
      const why = err instanceof Error ? err.message : String(err);
      log.warn('notes', 'the latest was not loaded: the unsaved words could not be kept beside the note', { path: p, error: why });
      if (visitRef.current === visit && inConflict(p)) showPending({ kind: 'conflict', path: p, message: why || 'The server did not answer.' });
    } finally {
      loadingLatestRef.current = false;
      if (visitRef.current === visit && dirtyRef.current && !timerRef.current && !savingRef.current) saveSoon();
    }
  }, []);

  // useNoteGone's way into the editor, set once per commit.
  useLayoutEffect(() => {
    gone.actionsRef.current = {
      reload: reloadContent,
      mergeWithServer: (path) => { mergeTriesRef.current = 0; return mergeAfterConflict(path, {}); },
      editorMarkdown: () => (currentPathRef.current ? departingMarkdown(currentPathRef.current) : null),
      onSavedAs: options.onSavedAs,
    };
  });

  // Debounced editor update handler.
  //
  // Every call here is a GENUINE user edit, so it always marks dirty + schedules
  // a save. We do NOT gate on an "external reload" flag: the editor applies
  // external/reload content via setContent(..., { emitUpdate: false }) plus its
  // own isExternalUpdate guard (see NotesEditor.tsx), so a reload never emits an
  // update to this handler in the first place. A hook-level sticky flag here was
  // redundant AND harmful — it could swallow the user's first real edit (e.g. a
  // drag-reorder) when that edit landed in the brief window after a save-triggered
  // reload set the flag, silently dropping the change until the next keystroke.
  const onEditorUpdate = useCallback((editor: Editor, of?: string) => {
    // The click render can mount the NEXT note's editor from the cache before
    // this hook's load effect has switched paths. Its mount-time normalization
    // update is not user input, and marking dirty here would let the flush in
    // that effect write the new note's markdown into the OLD path. Raw text says whose it is (`of`):
    // the old note's own last text comes in exactly then. A note being made has no text to normalize:
    // what is in it was typed.
    if ((of ?? propPathRef.current) !== currentPathRef.current) {
      const path = propPathRef.current;
      if (of === undefined && path && mayCreateRef.current?.(path)) typedFirstRef.current = { path, editor };
      return;
    }
    editorRef.current = editor;
    if (watchedEditorRef.current !== editor) {
      watchedEditorRef.current = editor;
      // tiptap emits 'destroy' before it empties the storage: the last chance to
      // serialize a dirty doc whose editor React already unmounted.
      editor.on('destroy', () => {
        if (editorRef.current !== editor) return;
        const path = currentPathRef.current;
        if ((dirtyRef.current || inConflict(path)) && path) {
          const md = noteBytes(leavingMarkdown(editor, shownBodyRef.current));
          if (md !== lastWrittenRef.current) departedEditRef.current = { path, md };
        }
        editorRef.current = null;
      });
    }

    if (untypedRef.current) {
      untypedRef.current = false;
      readAhead(editor, shownBodyRef.current);
    }

    // The first edit of a text an earlier visit left: it is this editor's again, and that save stops.
    const left = leftRef.current;
    if (left) {
      leftRef.current = null;
      takeBack(left);
      sentRef.current = left.sent;
      lastWrittenRef.current = left.base;
      contentHashRef.current = left.hash;
      keepWords(currentPathRef.current!, left.text); // its copy goes with it
      if (left.asks) waitForVersion(left, left.asks);
      else if (contentHashRef.current === null) readFirst(currentPathRef.current!); // left before its file was read, so that is still to know
    }

    dirtyRef.current = true;
    editSeqRef.current++;
    setSaveStatus('idle');
    // Being deleted: nothing is sent, unless the delete fails (beforeDelete).
    if (deletingRef.current === currentPathRef.current) return;
    saveSoon(editor, DEBOUNCE_MS);
    keepTimerRef.current ??= setTimeout(() => keepTyped(true), KEEP_TYPED_MS);
  }, [doSave]);

  /**
   * Rename the OPEN note without reopening it: the editor, its caret and its unsaved
   * text stay, only the path changes (a new note's name follows its title this way
   * while the user types). `move` does the server move, which keeps the file's bytes;
   * `onMoved` runs the moment the note has its new path, so the caller points its tab
   * there in the same tick. 'busy' (nothing done) unless `from` is the open note with
   * nothing pending, in flight or deferred: the caller tries again after the next save. A rename
   * of another note is its own matter: neither waits for the other.
   * `withUnsaved` (the person's own rename or move): done at once with words unsaved too, since the
   * move carries them along: they stay in the editor and are saved at the new path.
   * A failed move is rethrown and the note keeps its path. A move whose answer says
   * nothing (a timeout, a dropped connection, a 5xx) may have happened on the server, so
   * `from` is read first: gone, or another note there by now, means it moved, so nothing is written back to `from` (a
   * save there would make the old file again beside the moved one).
   * `move` null: there is nothing to move, the note being made has its file at `to`. A real move of a note
   * being made waits for its first read, which is of the old name.
   */
  const renameOpenNote = useLeanCallback(async (
    from: string,
    to: string,
    move: (() => Promise<void>) | null,
    onMoved: (to: string) => void,
    withUnsaved = false,
  ): Promise<'moved' | 'busy'> => {
    if (move && firstReadRef.current && currentPathRef.current === from) {
      if (!withUnsaved) return 'busy';
      await Promise.race([firstReadRef.current.result, new Promise((_ok, no) => {
        setTimeout(() => no(new Error(`${noteLabel(from)} is still being made. Try again in a moment.`)), DELETE_WAIT_MS);
      })]);
    }
    if (currentPathRef.current !== from || propPathRef.current !== from || renamesRef.current.has(from)) return 'busy';
    if (!withUnsaved && (savingRef.current || timerRef.current || dirtyRef.current || pendingExternalRef.current || leftRef.current)) return 'busy';
    const renaming: Renaming = { from, ...(move ? { to } : {}), departed: [] };
    renamesRef.current.set(from, renaming);
    const id = noteIdOf(joinFrontmatter(frontmatterRef.current, ''));
    let failure: unknown = null;
    try { await move?.(); } catch (err) { failure = err ?? new Error('move failed'); }
    if (failure && moveOutcomeUnclear(failure)) {
      let atFrom: boolean | null = null;
      for (let probe = 0; probe < MOVE_PROBES && atFrom == null; probe++) {
        if (probe > 0) await new Promise((r) => setTimeout(r, 1000));
        atFrom = await noteIsAt(from, id);
      }
      if (atFrom === false) {
        log.info('notes', 'A rename whose answer was lost did move the note', { from, to });
        failure = null;
      } else if (atFrom == null) {
        // The server answered none of the reads: the note stays at `from`, where its
        // text is saved once the server is back (at worst a second copy, never lost text).
        log.warn('notes', 'A rename\'s outcome is unknown; the note keeps its old path', { from, to });
      }
    }
    renamesRef.current.delete(from);
    const at = failure ? from : to;
    // Left and opened again meanwhile, it is this note all the same: what is typed there goes along too.
    const open = currentPathRef.current === from && propPathRef.current === from;
    if (!failure) {
      moveUnsavedText(from, to);
      if (move) { // else what is at `from` is another note's
        const cached = peekCachedNote(from);
        dropCachedNote(from);
        if (cached) putCachedNote(to, cached);
      }
      if (open) {
        currentPathRef.current = to;
        propPathRef.current = to;
        followedPathRef.current = takeAtHandRef.current || docRef.current.body === null ? null : to; // never read yet, or read as gone: read at its new path
        keptRemountKeyRef.current = { to, key: remountKeyRef.current.key };
        if (docRef.current.path === from) setDoc({ ...docRef.current, path: to });
        if (firstReadRef.current) pendingEchoRef.current = null; // said of the note that has the name `from`
        // A change from elsewhere that came in during the move belongs to the note, now at `to`.
        // (Read afresh: the busy check above saw none, but the move awaited since.)
        // Without a move it is the other note's.
        const pend = pendingExternalRef.current as PendingExternalChange | null;
        if (pend && pend.path === from) showPending(!move && pend.kind === 'external' ? null : { ...pend, path: to });
      }
      onMoved(to);
    }
    for (const { md, base, hash, sent, out, copy } of renaming.departed) {
      saveLeftText(at, { text: md, base, hash }, sent, out); // with a copy of its own
      dropCopy(copy);
    }
    if (open && renaming.unread) reloadContent(at);
    if (open && dirtyRef.current) { keepTyped(true); saveSoon(); } // typed while the move was out: kept and saved under the path the note has
    if (failure) throw failure;
    return 'moved';
  }, [doSave]);

  // Flush on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (savedFadeTimerRef.current) {
        clearTimeout(savedFadeTimerRef.current);
        savedFadeTimerRef.current = null;
      }
      const path = currentPathRef.current;
      const renaming = path ? renamesRef.current.get(path) : undefined;
      if (renaming) leaveRenaming(renaming);
      // Deleted under its text: held for when the person comes back, never sent.
      else if (!gone.keepIfHeld(path, path ? departingMarkdown(path, true) : null)) {
        holdConflict(path);
        if (dirtyRef.current && path) saveUnsavedWords(path);
      }
      wordsSettled();
      visitRef.current++;
      leftRef.current = null;
      dirtyRef.current = false;
    };
  }, [departingMarkdown]);

  // What this render shows for `notePath`: the loaded body when it is the
  // note's own; otherwise the cached bytes (instant paint, revalidated by the
  // load effect); otherwise nothing yet (spinner). A failed load stores
  // `body: null` under the path, which reads as "not loading, no content".
  let content: string | null = null;
  let loading = false;
  let protection: NoteProtection | null = null;
  let readAt = updatedAt;
  if (notePath) {
    if (doc.path === notePath) {
      content = doc.body;
      protection = doc.protection ?? null;
    } else {
      const hit = leftText(notePath)?.text ?? peekCachedNote(notePath)?.content;
      if (hit != null) {
        const split = splitFrontmatter(hit);
        content = split.body;
        protection = noteProtectionOf(split.frontmatter, split.body);
      } else if (options.mayCreate?.(notePath)) { // being made: to be typed in from this draw on
        content = '';
        readAt = null; // still the note's before it, and this one was never read
      } else loading = true;
    }
  }
  // Text that came up while the note was being read (the words a reload left, brought back by then) is
  // this editor's from the draw that shows it.
  useLayoutEffect(() => {
    if (currentPathRef.current === notePath && content !== null) takeAtHandRef.current?.();
  }, [notePath, content]);

  return {
    content,
    loading,
    /** 'locked': `content` is its stub (LockedNotePanel); 'hidden': its text, covered until Show (HiddenNoteCover). */
    protection,
    updatedAt: readAt,
    saveStatus,
    onEditorUpdate,
    /** Non-null when an external/AI write (or true 409) was deferred while dirty. */
    pendingExternal,
    /** Apply the deferred change now (reload on-disk content + dismiss banner). */
    applyExternalChange,
    /** Dismiss the affordance and keep editing (used for the external, non-conflict case). */
    dismissExternalChange,
    /** Call BEFORE deleting a note: its last words are saved, or it rejects. Say then how the delete went (DeletePass). */
    beforeDelete,
    /** Rename the open note in place, keeping its editor (see renameOpenNote above). */
    renameOpenNote,
    /** Remount key for the rendered editor: new per note opened, kept by a rename in place. */
    remountKey: remountKeyRef.current.key,
    /** The last save this editor made of the open note (null until one): starts an auto-name. */
    ownSave,
    /** Whether the open note holds edits not saved yet (typed, or waiting for the autosave). */
    hasUnsavedEdits,
    /** The note is not there (deleted, or never made) and the person did not ask to make it. */
    missing: gone.missing,
    /** Write the missing note on purpose, create-only: a note someone wrote meanwhile is opened instead. */
    createMissing: gone.writeMissing,
  };
}
