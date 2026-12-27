import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchGlobalNotes, saveGlobalNotes, GLOBAL_NOTES_DOC_KEY } from '@/api/notes';
import { useEvent } from '@/hooks/useWebSocket';
import {
  subscribeDocSaved, wasSavedHere, beginDocSave, endDocSave, isDocSaveInFlight,
  type DocSavedSignal,
} from '@/stores/file-save-signal';
import { log } from '@/utils/log';
import { untilComposed } from '@/utils/until-composed';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { leftText, saveDepartedNote, saveLeftText, takeBack, type LeftText, type OutSave } from '@/components/notes/departed-note-save';
import { mergeOver, sameText, UNREAD_HASH, pauseBeforeRead, type SentText } from '@/components/notes/unsaved-words';
import { dropCopy, keepCopy, keepCopyIfSlow } from '@/components/notes/unsaved-copies';
import { dropHeld, heldDraft, holdDepartedText, setHeld } from '@/hooks/useNoteGone';
import type { PendingExternalChange } from '@/hooks/useNoteContent';
import { showInEditor } from '@/components/notes/editor-merge';
import { splitFrontmatter, joinFrontmatter } from '@/components/notes/frontmatter';
import type { Editor } from '@tiptap/core';
import { markdownKeepingSource } from '@/components/notes/editor-keep-source';

export interface UseGlobalNotesReturn {
  content: string;
  onEditorUpdate: (editor: Editor) => void;
  /** True while a save is pending or in flight. */
  saving: boolean;
  saveError: string | null;
  collapsed: boolean;
  toggleCollapse: () => void;
  /**
   * The note has been read from the server. Until then no editor may take typing: an editor seeded
   * with nothing whose words were saved before the read landed wrote over the whole note.
   */
  loaded: boolean;
  /** The read failed (it is tried again by itself, and `retryLoad` tries at once). */
  loadError: string | null;
  retryLoad: () => void;
  /** In-app fullscreen overlay state (GlobalNotesPopup) — NOT the new-tab pop-out. */
  popupOpen: boolean;
  openPopup: () => void;
  closePopup: () => void;
  /** Typed text the note did not take, or where it went: the banner over the editor (ReloadBanner). */
  pendingExternal: PendingExternalChange | null;
  /** The banner's button: save the held text now. */
  applyExternalChange: () => void;
}

const COLLAPSE_KEY = 'open-walnut-global-notes-collapsed';
const DEBOUNCE_MS = 500;
/** The scratchpad's note, and the doc key its full screen and pop-out editors carry. */
const NOTE_PATH = 'global-notes.md';
const DOC_ID = 'notes/global';

export function useGlobalNotes(): UseGlobalNotesReturn {
  const [content, setContent] = useState('');
  /** The body as it is on disk (content state follows every load, adopt and
   *  save): what a save keeps on every line the user did not edit. */
  const diskBodyRef = useRef(content);
  diskBodyRef.current = content;
  /** The editor's body as it is saved. */
  const bodyOf = (ed: Editor) => markdownKeepingSource(ed, diskBodyRef.current);
  /** The body contentHashRef names (`content` also shows text still on its way): a merge's base. */
  const landedBodyRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [popupOpen, setPopupOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    const stored = localStorage.getItem(COLLAPSE_KEY);
    return stored === null ? true : stored === 'true';
  });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const dirty = useRef(false);
  /** True only while a PUT is actually in flight (savingRef also covers "debounce pending"). */
  const inFlightRef = useRef(false);
  /** Bumped on every keystroke — lets a settling save detect newer edits it didn't include. */
  const editSeqRef = useRef(0);
  const contentHashRef = useRef<string | null>(null);
  /**
   * Hash from a notes:updated WS event that arrived while OUR save was in
   * flight. The server emits the bus event BEFORE the PUT response is sent, so
   * the echo of our own save always races ahead of the response — comparing it
   * against the stale contentHashRef made EVERY save look like an external
   * write and reloaded the doc mid-typing (cursor vanished + last ~500ms of
   * keystrokes rolled back). Defer the comparison until the save settles.
   */
  const deferredWsHashRef = useRef<string | null>(null);
  /**
   * Identity of THIS panel instance, stamped on every save so the shared
   * doc-saved signal can tell our own write from the /notes editor's (or the
   * Files panel's) write of the SAME file. The "is this hash one of ours?"
   * question itself is answered by the module-level registry in
   * stores/file-save-signal.ts, shared by every surface that writes this note —
   * a private per-hook set only ever recognized its own surface's saves.
   */
  const surfaceIdRef = useRef(`global-notes-${Math.random().toString(36).slice(2)}`);
  /**
   * global-notes.md now appears in the vault tree, so the notes-v2 editor/indexer
   * may stamp a frontmatter id into it. Keep that block out of the editing
   * surface (same contract as useNoteContent) and re-attach it on save so the
   * id never renders as text and never gets duplicated.
   */
  const frontmatterRef = useRef('');

  // ── Text the note did not take ──
  // Another writer changed the same lines (409), or a save was refused or never answered: the text is
  // held (useNoteGone.ts, so a reload keeps it and the Notes page shows it too) and stays in the editor
  // with its banner. Nothing is sent, and nothing from elsewhere is shown over it, until he asks.
  const [pendingExternal, setPendingExternal] = useState<PendingExternalChange | null>(null);
  const pendingRef = useRef<PendingExternalChange | null>(null);
  const showPending = useLeanCallback((next: PendingExternalChange | null) => { pendingRef.current = next; setPendingExternal(next); }, []);
  /** The held text is what this editor shows. */
  const holding = () => pendingRef.current?.kind === 'deleted' && heldDraft(NOTE_PATH) !== undefined;
  /**
   * Show a body that did not come from the editor. In the editor at once: its own content sync skips
   * one change after an edit of the person's, and the text it then kept was saved over this version.
   */
  const showBody = (body: string) => {
    const ed = editorRef.current;
    if (ed && !ed.isDestroyed) showInEditor(ed, body);
    setContent(body);
  };
  /** Show `text`, unsaved elsewhere than in this editor, with the version it was typed on. */
  const showWithBase = (t: { text: string; base: string | null; hash: string | null }) => {
    const { frontmatter, body } = splitFrontmatter(t.text);
    frontmatterRef.current = frontmatter;
    landedBodyRef.current = t.base == null ? null : splitFrontmatter(t.base).body;
    contentHashRef.current = t.hash;
    dirty.current = false;
    showBody(body);
  };
  const showHeld = useLeanCallback(() => {
    const held = heldDraft(NOTE_PATH);
    if (!held) return;
    showWithBase({ text: held.md, base: held.base, hash: held.hash ?? UNREAD_HASH });
    showPending({ kind: 'deleted', path: DOC_ID, stillThere: held.stillThere });
  }, []);
  const refreshHeld = (md: string) => { setHeld(NOTE_PATH, { ...heldDraft(NOTE_PATH)!, md: joinFrontmatter(frontmatterRef.current, md) }); };

  // ── Who owns the unsaved words (the rule: components/notes/unsaved-words.ts) ──
  /** Counts the editors opened on this note: an answer for an earlier one changes nothing of this one. */
  const visitRef = useRef(0);
  /** Texts sent and not answered: one of them found in the note is no one else's change. */
  const sentRef = useRef<SentText[]>([]);
  /** The save that is out. */
  const outRef = useRef<OutSave | null>(null);
  /** Counts the saves that landed: a read that went out before one is not the note any more. */
  const landedRef = useRef(0);
  /** The text shown is one a closed editor left, still on its way: the first edit takes it back. */
  const leftRef = useRef<LeftText | null>(null);
  const full = (body: string) => joinFrontmatter(frontmatterRef.current, body);
  const landedText = () => (landedBodyRef.current == null ? null : full(landedBodyRef.current));
  const showLeft = useLeanCallback((t: LeftText) => {
    leftRef.current = t;
    void t.done.then(({ beside }) => {
      if (leftRef.current !== t) return; // taken back, or in the note already
      leftRef.current = null;
      if (heldDraft(NOTE_PATH)) {
        showHeld();
        sentRef.current = t.sent;
        setSaveError('Your last text was not saved. Open this note in Notes to save it.');
        return;
      }
      if (beside) showPending({ kind: 'kept', path: DOC_ID, message: beside });
      reloadContent();
    });
  }, []);
  /** The editor goes with `md` unsaved: it is sent until the server answers, after the save still out, if any. */
  const saveUnsavedWords = useLeanCallback((md: string) => {
    const t = saveLeftText(NOTE_PATH, { text: full(md), base: landedText(), hash: contentHashRef.current }, sentRef.current, outRef.current);
    visitRef.current++;
    sentRef.current = [];
    dirty.current = false;
    dropCopy(surfaceIdRef.current); // the text on its way has its own
    setContent(md); // opened again before it lands, the note shows this text
    showLeft(t);
  }, []);

  /**
   * The one way another version of the note comes in: with nothing unsaved it is shown, unsaved words
   * are merged into it, and when the two change the same lines nothing changes here (false).
   */
  const takeIn = useLeanCallback((theirs: { content: string; contentHash: string }): boolean => {
    const held = holding();
    const unsaved = dirty.current || held;
    const left = leftRef.current;
    if (!unsaved && left && !left.sent.some((s) => sameText(s.landed, theirs.content))) return false; // it meets this version there
    if (!unsaved && heldDraft(NOTE_PATH)) { showHeld(); return false; } // held by another view of the note
    const ed = editorRef.current && !editorRef.current.isDestroyed ? editorRef.current : null;
    let text = theirs.content;
    if (unsaved) {
      const ours = dirty.current && ed ? full(bodyOf(ed)) : heldDraft(NOTE_PATH)?.md;
      const merge = ours == null ? null : mergeOver(landedText(), sentRef.current, ours, theirs.content);
      if (!merge?.ok) return false;
      text = merge.merged;
    }
    const shown = splitFrontmatter(text);
    frontmatterRef.current = shown.frontmatter;
    landedBodyRef.current = splitFrontmatter(theirs.content).body;
    contentHashRef.current = theirs.contentHash;
    sentRef.current = [];
    leftRef.current = null;
    deferredWsHashRef.current = null; // we now hold the latest: nothing deferred
    dirty.current = text !== theirs.content;
    showBody(shown.body);
    if (held) dropHeld(NOTE_PATH);
    if (pendingRef.current?.kind === 'deleted') showPending(null); // merged, or saved or let go on the Notes page
    setLoadError(null);
    setLoaded(true);
    if (dirty.current) keepCopy(surfaceIdRef.current, NOTE_PATH, { md: text, base: theirs.content, hash: theirs.contentHash });
    else dropCopy(surfaceIdRef.current);
    if (dirty.current) {
      editSeqRef.current++;
      if (ed) scheduleSaveRef.current();
      else { dirty.current = false; showLeft(saveLeftText(NOTE_PATH, { text, base: theirs.content, hash: theirs.contentHash }, [])); dropCopy(surfaceIdRef.current); }
    }
    return true;
  }, []);

  // Load on mount with cancellation guard. A failed read is tried again (2s, 4s, 8s, 16s, then on
  // Retry) and the editor stays closed until one lands: an empty editor that took typing saved
  // those words alone over the note.
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const retryLoad = useCallback(() => setLoadAttempt((n) => n + 1), []);
  useEffect(() => {
    if (loaded) return;
    // Words of this note not in it yet, left by a closed editor or held: shown, not the older note.
    const left = leftText(NOTE_PATH);
    if (left || heldDraft(NOTE_PATH)) {
      if (left) { showWithBase(left); showLeft(left); } else showHeld();
      setLoaded(true);
      return;
    }
    let mounted = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    const read = () => {
      fetchGlobalNotes()
        .then(({ content: c, contentHash }) => {
          if (!mounted) return;
          // A reload or another view's save landed first: it is newer than this read.
          if (contentHashRef.current === null) takeIn({ content: c, contentHash });
          setLoadError(null);
          setLoaded(true);
        })
        .catch((e) => {
          if (!mounted) return;
          setLoadError(e instanceof Error ? e.message : String(e));
          if (tries < 4) retry = setTimeout(read, 2000 * 2 ** tries++);
        });
    };
    read();
    return () => { mounted = false; if (retry) clearTimeout(retry); };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a Retry starts the reads again; a landed read ends them
  }, [loadAttempt]);

  // ── Reload helper (used by WS handler and 409 recovery) ──
  const reloadContent = useLeanCallback(() => {
    const landed = landedRef.current;
    fetchGlobalNotes()
      .then((r) => {
        if (landedRef.current !== landed) { reloadContent(); return; } // read before our own save landed
        const composing = untilComposed();
        if (composing) { void composing.then(() => reloadContent()); return; }
        // A save is out: it meets this version (409), or this is that save. Judged once it answers.
        if (inFlightRef.current) { deferredWsHashRef.current = r.contentHash; return; }
        takeIn(r);
      })
      .catch(() => {});
  }, []);

  // ── Listen for external notes updates via WebSocket ──
  // The SAME file (global-notes.md) is editable from TWO surfaces speaking
  // different APIs: this hook (legacy /api/notes/global) and the /notes page's
  // vault editor (/api/notes-v2). Every emitter — including the legacy route
  // and the agent files tool — now emits the canonical 'notes/global-notes'
  // source, so one match covers all surfaces. Only matching our own surface
  // made /notes-page edits invisible here until a lucky window-focus reload,
  // and typing into that stale panel then 409-rolled the user back.
  useEvent('notes:updated', (data: unknown) => {
    if (!data || typeof (data as any).source !== 'string') return;
    const { source, contentHash } = data as { source: string; contentHash: string };
    if (source !== 'notes/global-notes') return;
    if (contentHash === contentHashRef.current) return;
    // A save made anywhere in THIS browser produced these bytes, so this event
    // is an echo: the local doc-saved signal already delivered the content (or
    // we wrote it ourselves). One registry across surfaces is what makes this
    // true for the /notes editor's saves too, not just our own.
    if (wasSavedHere(GLOBAL_NOTES_DOC_KEY, contentHash)) return;

    // A save is pending or in flight — ours, or another surface's on this same
    // file. This event is almost certainly its echo racing ahead of the PUT
    // response. Defer the check: the save's .then() compares against the settled
    // hash, and a sibling's save arrives on the local signal. (If a REAL
    // external write raced our save, the PUT 409s and the catch reloads.)
    if (savingRef.current || dirty.current || isDocSaveInFlight(GLOBAL_NOTES_DOC_KEY)) {
      deferredWsHashRef.current = contentHash;
      return;
    }

    log.info('notes', 'Global notes updated externally, reloading', { contentHash });
    reloadContent();
  });

  // ── The same file, saved by another surface of this page ────────────────────
  // global-notes.md is one document with three editors (this panel, the /notes
  // vault editor, the Files panel). The browser-local doc-saved signal is what
  // makes a save in any of them land here in the same tick, bytes included —
  // before this, a /notes-page edit stayed invisible until a lucky window-focus
  // reload, and typing into the stale panel then 409-rolled the user back.
  useEffect(() => {
    return subscribeDocSaved(GLOBAL_NOTES_DOC_KEY, (sig: DocSavedSignal) => {
      if (sig.origin === surfaceIdRef.current) return; // our own save
      if (sig.contentHash === contentHashRef.current) return; // already these bytes
      deferredWsHashRef.current = null; // this signal supersedes the parked echo
      if (dirty.current || inFlightRef.current) {
        // Unsaved typing here: its save meets this version (409) and merges.
        log.info('notes', 'Global notes changed in another view while dirty — deferring');
        deferredWsHashRef.current = sig.contentHash;
        return;
      }
      if (sig.content == null || untilComposed()) { reloadContent(); return; }
      log.info('notes', 'Adopting global notes saved in another view');
      takeIn({ content: sig.content, contentHash: sig.contentHash });
    });
  }, [reloadContent]);

  // ── Visibility / focus reload — catch external edits when tab regains focus ──
  useEffect(() => {
    let lastCheck = 0;
    const THROTTLE_MS = 2000;

    const check = () => {
      if (dirty.current) return; // don't overwrite unsaved user edits
      const now = Date.now();
      if (now - lastCheck < THROTTLE_MS) return;
      lastCheck = now;
      reloadContent();
    };

    const onVisibility = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', check);
    };
  }, [reloadContent]);

  // ── Save pipeline ──
  // performSave is the SINGLE path that issues the PUT (used by the debounce
  // timer, the editor destroy-flush, and the post-settle reschedule). It never
  // overlaps requests: a second PUT while one is in flight would carry the
  // pre-save expectedHash, self-409, and roll back the user's newest typing.
  const scheduleSaveRef = useRef<(delayMs?: number) => void>(() => {});
  const lastSaveFailedRef = useRef(false);

  /**
   * Another writer changed the note since our base (409): it is taken in, and the next save writes the
   * merge. The same lines changed: the text is held. Throws when the note cannot be read.
   */
  const mergeTriesRef = useRef(0);
  const mergeOrHold = useLeanCallback(async (visit: number) => {
    await pauseBeforeRead(mergeTriesRef.current);
    let theirs = await fetchGlobalNotes();
    for (let composing = untilComposed(); composing; composing = untilComposed()) { await composing; theirs = await fetchGlobalNotes(); }
    if (visitRef.current !== visit) return; // closed meanwhile: its text went on without this editor
    mergeTriesRef.current++;
    if (takeIn(theirs)) { lastSaveFailedRef.current = false; return; }
    mergeTriesRef.current = 0;
    holdDepartedText(NOTE_PATH, { md: full(bodyOf(editorRef.current!)), base: landedText(), hash: contentHashRef.current, stillThere: true });
    showHeld();
    dropCopy(surfaceIdRef.current); // the held text has its own
  }, []);

  const performSave = useCallback((md: string) => {
    if (inFlightRef.current) return; // in-flight settle path reschedules if newer edits arrived
    if (holding()) {
      refreshHeld(md);
      dirty.current = false;
      savingRef.current = false;
      setSaving(false);
      setContent(md);
      return;
    }
    inFlightRef.current = true;
    savingRef.current = true;
    setSaving(true);
    beginDocSave(GLOBAL_NOTES_DOC_KEY);
    const seqAtSerialize = editSeqRef.current;
    const visit = visitRef.current;
    /** False once this editor closed: its words went on without it (saveUnsavedWords), this save's answer too. */
    const here = () => visitRef.current === visit;
    const text = full(md);
    if (sentRef.current.at(-1)?.landed !== text) sentRef.current.push({ text, landed: text });
    // saveGlobalNotes announces the write on the shared doc-saved signal, so the
    // /notes editor (or a Files-panel view) holding this same file converges
    // without waiting for the server's echo.
    const from = { base: landedText(), hash: contentHashRef.current };
    const result = saveGlobalNotes(text, contentHashRef.current ?? undefined, surfaceIdRef.current);
    const out = { md: text, result };
    outRef.current = out;
    const answered = keepCopyIfSlow(surfaceIdRef.current, NOTE_PATH, { md: text, ...from });
    let merged = false;
    result
      .then(({ contentHash: newHash }) => {
        if (!here()) return;
        landedRef.current++;
        contentHashRef.current = newHash;
        landedBodyRef.current = md;
        sentRef.current = [];
        lastSaveFailedRef.current = false;
        mergeTriesRef.current = 0;
        dropCopy(surfaceIdRef.current);
        // Only mark clean if no keystrokes landed while the PUT was in flight —
        // those aren't in `md` and still need their own save (rescheduled below).
        if (editSeqRef.current === seqAtSerialize) dirty.current = false;
        // Keep content state in sync — needed when editor remounts
        // (collapse/expand, popup). The external sync useEffect will
        // short-circuit because editor already has this content.
        setContent(md);
        // Settle any WS event deferred during the save: if it was just our own
        // echo the hashes now match (no-op); a different hash means a real
        // external write landed meanwhile — read it (unless we're dirty again,
        // in which case the next save meets it).
        if (!dirty.current && deferredWsHashRef.current) {
          const deferred = deferredWsHashRef.current;
          deferredWsHashRef.current = null;
          if (deferred !== newHash && !wasSavedHere(GLOBAL_NOTES_DOC_KEY, deferred)) {
            log.info('notes', 'Global notes updated externally (deferred), reloading', { contentHash: deferred });
            reloadContent();
          }
        }
      })
      .catch(async (err) => {
        if (!here()) return;
        keepCopy(surfaceIdRef.current, NOTE_PATH, { md: text, ...from });
        if (err?.status === 409) {
          try { await mergeOrHold(visit); merged = true; return; } catch { /* the note could not be read: this save is tried again */ }
          if (!here()) return;
        }
        lastSaveFailedRef.current = true;
        setSaveError(err instanceof Error ? err.message : 'Save failed');
      })
      .finally(() => {
        answered();
        inFlightRef.current = false;
        if (outRef.current === out) outRef.current = null;
        savingRef.current = false;
        setSaving(false);
        endDocSave(GLOBAL_NOTES_DOC_KEY);
        // Keystrokes (or a failed save) left us dirty — schedule the next
        // attempt. Back off to 5s after a failure so a persistent 5xx doesn't
        // become a 2-req/s retry storm.
        if (dirty.current) scheduleSaveRef.current(lastSaveFailedRef.current ? 5000 : merged ? 0 : DEBOUNCE_MS);
      });
  }, []);

  const scheduleSave = useCallback((delayMs: number = DEBOUNCE_MS) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    savingRef.current = true;
    setSaving(true);
    saveTimer.current = setTimeout(() => {
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed) {
        // Editor unmounted before the timer fired and the destroy-flush didn't
        // run (nothing recoverable). Reset the flags — leaving dirty=true here
        // permanently blocked WS + focus reloads, freezing the panel stale.
        savingRef.current = false;
        setSaving(false);
        dirty.current = false;
        const deferred = deferredWsHashRef.current;
        deferredWsHashRef.current = null;
        if (deferred && deferred !== contentHashRef.current) reloadContent();
        return;
      }
      try {
        performSave(bodyOf(ed));
      } catch {
        savingRef.current = false;
        setSaving(false);
      }
    }, delayMs);
  }, [performSave, reloadContent]);
  scheduleSaveRef.current = scheduleSave;

  // Lightweight dirty signal — no serialization, no React state update per keystroke
  const onEditorUpdate = useCallback((editor: Editor) => {
    if (editorRef.current !== editor) {
      editorRef.current = editor;
      // Flush on editor teardown (panel collapse / popup close). The debounce
      // timer usually fires AFTER the editor is destroyed, which used to drop
      // the last ≤500ms of typing AND leave dirty=true forever (panel then
      // rejected every external update until a full page reload). Serialize
      // during the destroy event while the editor state is still readable.
      editor.on('destroy', () => {
        if (editorRef.current !== editor) return; // superseded by a newer editor
        if (!dirty.current) return;
        if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
        try {
          const md = bodyOf(editor);
          savingRef.current = false;
          setSaving(false);
          if (holding()) { refreshHeld(md); dirty.current = false; setContent(md); } else saveUnsavedWords(md);
        } catch {
          // State already torn down — nothing recoverable; reset so the panel
          // keeps accepting external updates.
          dirty.current = false;
          savingRef.current = false;
          setSaving(false);
        }
      });
    }

    // No guard for content set by a reload or another view: NotesEditor applies it with
    // emitUpdate off and its own isExternalUpdate flag, so onDirty only ever sees the user's
    // edits. A flag here waited for an update that never came (and none at all when the
    // content was the same), then swallowed the user's NEXT edit: not dirty, not saved, and
    // the next focus reload wrote over it (2026-11-07, review of the side bar).

    // The first edit of a text a closed editor left: it is this editor's again, and that save stops.
    const left = leftRef.current;
    if (left) {
      leftRef.current = null;
      takeBack(left);
      sentRef.current = left.sent;
      keepCopy(surfaceIdRef.current, NOTE_PATH, { md: left.text, base: left.base, hash: left.hash }); // its copy goes with it
    }

    editSeqRef.current++;
    dirty.current = true;
    if (saveError) setSaveError(null);
    scheduleSave();
  }, [saveError, scheduleSave, performSave]);

  // Cleanup timer on unmount — only flush if content was actually modified.
  // The component is gone: what it holds unsaved goes on until the server answers.
  useEffect(() => {
    return () => {
      if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
      const ed = editorRef.current;
      if (dirty.current && ed && !ed.isDestroyed) {
        try {
          const md = bodyOf(ed);
          if (holding()) refreshHeld(md); else saveUnsavedWords(md);
          dirty.current = false;
        } catch { /* editor already gone */ }
      }
      leftRef.current = null;
    };
  }, []);

  const toggleCollapse = useCallback(() => {
    setCollapsed(prev => {
      const next = !prev;
      localStorage.setItem(COLLAPSE_KEY, String(next));
      return next;
    });
  }, []);

  /** "Try again": saved, merged, or kept beside the note under a name the banner then says. */
  const applyingRef = useRef(false);
  const applyExternalChange = useLeanCallback(async () => {
    if (applyingRef.current) return;
    if (!holding()) { showPending(null); reloadContent(); return; }
    applyingRef.current = true;
    const ed = editorRef.current;
    if (dirty.current && ed && !ed.isDestroyed) performSave(bodyOf(ed));
    const { md, base, hash } = heldDraft(NOTE_PATH)!;
    try {
      let beside: string | null = null;
      try {
        // No hash (text of a raw view): one no version has, so it can only merge or go beside, never over.
        beside = await saveDepartedNote(NOTE_PATH, { text: md, base, hash: hash ?? UNREAD_HASH });
      } catch (e) {
        if ((e as { status?: number } | null)?.status !== 410) throw e;
        // The file is gone: made again, unless someone does it first.
        await saveGlobalNotes(md, (await fetchGlobalNotes()).contentHash);
      }
      if (dirty.current || heldDraft(NOTE_PATH)?.md !== md) return; // typed on meanwhile: that text is still held
      dropHeld(NOTE_PATH);
      showPending(beside ? { kind: 'kept', path: DOC_ID, message: beside } : null);
      reloadContent();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      log.warn('notes', 'Could not save the held text of the global notes', { error: why });
      showPending({ kind: 'deleted', path: DOC_ID, stillThere: heldDraft(NOTE_PATH)?.stillThere, message: why });
    } finally {
      applyingRef.current = false;
    }
  }, [performSave, reloadContent]);

  const openPopup = useCallback(() => setPopupOpen(true), []);
  const closePopup = useCallback(() => setPopupOpen(false), []);

  return { content, onEditorUpdate, saving, saveError, loaded, loadError, retryLoad, collapsed, toggleCollapse, popupOpen, openPopup, closePopup, pendingExternal, applyExternalChange };
}
