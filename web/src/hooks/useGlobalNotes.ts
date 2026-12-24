import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchGlobalNotes, saveGlobalNotes, GLOBAL_NOTES_DOC_KEY } from '@/api/notes';
import { useEvent } from '@/hooks/useWebSocket';
import {
  subscribeDocSaved, wasSavedHere, beginDocSave, endDocSave, isDocSaveInFlight,
  type DocSavedSignal,
} from '@/stores/file-save-signal';
import { log } from '@/utils/log';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { saveDepartedNote } from '@/components/notes/departed-note-save';
import { holdDepartedText } from '@/hooks/useNoteGone';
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
}

const COLLAPSE_KEY = 'open-walnut-global-notes-collapsed';
const DEBOUNCE_MS = 500;

export function useGlobalNotes(): UseGlobalNotesReturn {
  const [content, setContent] = useState('');
  /** The body as it is on disk (content state follows every load, adopt and
   *  save): what a save keeps on every line the user did not edit. */
  const diskBodyRef = useRef(content);
  diskBodyRef.current = content;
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

  // Load on mount with cancellation guard. A failed read is tried again (2s, 4s, 8s, 16s, then on
  // Retry) and the editor stays closed until one lands: an empty editor that took typing saved
  // those words alone over the note.
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const retryLoad = useCallback(() => setLoadAttempt((n) => n + 1), []);
  useEffect(() => {
    if (loaded) return;
    let mounted = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    const read = () => {
      fetchGlobalNotes()
        .then(({ content: c, contentHash }) => {
          if (!mounted) return;
          // A reload or another view's save landed first: it is newer than this read.
          if (contentHashRef.current !== null) { setLoadError(null); setLoaded(true); return; }
          const { frontmatter, body } = splitFrontmatter(c);
          frontmatterRef.current = frontmatter;
          setContent(body);
          contentHashRef.current = contentHash;
          landedBodyRef.current = body;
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
  const reloadContent = useCallback(() => {
    fetchGlobalNotes()
      .then(({ content: c, contentHash }) => {
        contentHashRef.current = contentHash;
        deferredWsHashRef.current = null; // we now hold the latest — nothing deferred
        dirty.current = false;
        const { frontmatter, body } = splitFrontmatter(c);
        frontmatterRef.current = frontmatter;
        landedBodyRef.current = body;
        setContent(body);
        setLoadError(null);
        setLoaded(true);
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
        // Unsaved typing here: leave it alone. Our next save either wins or 409s
        // into a reload — the same convergence this panel has always used.
        log.info('notes', 'Global notes changed in another view while dirty — deferring');
        deferredWsHashRef.current = sig.contentHash;
        return;
      }
      if (sig.content == null) { reloadContent(); return; }
      log.info('notes', 'Adopting global notes saved in another view');
      contentHashRef.current = sig.contentHash;
      dirty.current = false;
      const { frontmatter, body } = splitFrontmatter(sig.content);
      frontmatterRef.current = frontmatter;
      landedBodyRef.current = body;
      setContent(body);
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

  /** What an editor held when it closed during a save: sent once that save settles. */
  const leftMdRef = useRef<string | null>(null);
  const editorGone = () => !editorRef.current || editorRef.current.isDestroyed;
  /** Save text whose editor is gone until the server answers, so a restart loses nothing. */
  const saveLeftText = useLeanCallback((md: string) => {
    const full = (body: string) => joinFrontmatter(frontmatterRef.current, body);
    const base = landedBodyRef.current;
    const left = { text: full(md), base: base == null ? null : full(base), hash: contentHashRef.current };
    saveDepartedNote('global-notes.md', left).catch((e) => {
      log.warn('notes', 'Saving the text left behind failed', { error: e instanceof Error ? e.message : String(e) });
      // Shown, with its banner, when the note is opened on the Notes page.
      holdDepartedText('global-notes.md', { md: left.text, base: left.base, hash: left.hash, stillThere: e?.status !== 410 });
      setSaveError('Your last text was not saved. Open this note in Notes to save it.');
    });
  }, []);

  const performSave = useCallback((md: string) => {
    if (inFlightRef.current) return; // in-flight settle path reschedules if newer edits arrived
    inFlightRef.current = true;
    savingRef.current = true;
    setSaving(true);
    beginDocSave(GLOBAL_NOTES_DOC_KEY);
    const seqAtSerialize = editSeqRef.current;
    const hash = contentHashRef.current ?? undefined;
    // saveGlobalNotes announces the write on the shared doc-saved signal, so the
    // /notes editor (or a Files-panel view) holding this same file converges
    // without waiting for the server's echo.
    saveGlobalNotes(joinFrontmatter(frontmatterRef.current, md), hash, surfaceIdRef.current)
      .then(({ contentHash: newHash }) => {
        contentHashRef.current = newHash;
        landedBodyRef.current = md;
        lastSaveFailedRef.current = false;
        // Only mark clean if no keystrokes landed while the PUT was in flight —
        // those aren't in `md` and still need their own save (rescheduled below).
        if (editSeqRef.current === seqAtSerialize) dirty.current = false;
        // Settle any WS event deferred during the save: if it was just our own
        // echo the hashes now match (no-op); a different hash means a real
        // external write landed meanwhile — reload it (unless we're dirty again,
        // in which case the next save either wins or 409s into a reload).
        if (!dirty.current && deferredWsHashRef.current) {
          const deferred = deferredWsHashRef.current;
          deferredWsHashRef.current = null;
          if (deferred !== newHash && !wasSavedHere(GLOBAL_NOTES_DOC_KEY, deferred)) {
            log.info('notes', 'Global notes updated externally (deferred), reloading', { contentHash: deferred });
            reloadContent();
            return;
          }
        }
        // Keep content state in sync — needed when editor remounts
        // (collapse/expand, popup). The external sync useEffect will
        // short-circuit because editor already has this content.
        setContent(md);
      })
      .catch((err) => {
        if (editorGone()) return; // the text left behind is sent again below
        // 409 Conflict — agent/external writes take priority over unsaved user
        // edits; the un-flushed typing since the last successful save is lost.
        // (The home panel has no conflict banner — unlike useNoteContent's
        // surfaced affordance — so this hook converges silently on disk truth.)
        if (err?.status === 409) {
          log.info('notes', 'Global notes save conflict, reloading');
          reloadContent();
          return;
        }
        lastSaveFailedRef.current = true;
        setSaveError(err instanceof Error ? err.message : 'Save failed');
      })
      .finally(() => {
        inFlightRef.current = false;
        savingRef.current = false;
        setSaving(false);
        endDocSave(GLOBAL_NOTES_DOC_KEY);
        if (dirty.current && editorGone()) {
          // The editor closed while this save was out: nothing else holds its text.
          dirty.current = false;
          saveLeftText(leftMdRef.current ?? md);
          leftMdRef.current = null;
          return;
        }
        leftMdRef.current = null; // an editor opened since shows that text and saves it with its own
        // Keystrokes (or a failed save) left us dirty — schedule the next
        // attempt. Back off to 5s after a failure so a persistent 5xx doesn't
        // become a 2-req/s retry storm.
        if (dirty.current) scheduleSaveRef.current(lastSaveFailedRef.current ? 5000 : DEBOUNCE_MS);
      });
  }, [reloadContent]);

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
        performSave(markdownKeepingSource(ed, diskBodyRef.current));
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
          const md = markdownKeepingSource(editor, diskBodyRef.current);
          if (inFlightRef.current) leftMdRef.current = md;
          performSave(md);
          setContent(md); // opened again before the save lands, it shows this text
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

    editSeqRef.current++;
    dirty.current = true;
    if (saveError) setSaveError(null);
    scheduleSave();
  }, [saveError, scheduleSave, performSave]);

  // Cleanup timer on unmount — only flush if content was actually modified.
  // The component is gone: a save still in flight sends the newest text once it
  // settles (performSave), else it goes now, until the server answers.
  useEffect(() => {
    return () => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        const ed = editorRef.current;
        if (dirty.current && ed && !ed.isDestroyed) {
          try {
            const md = markdownKeepingSource(ed, diskBodyRef.current);
            if (inFlightRef.current) leftMdRef.current = md;
            else saveLeftText(md);
          } catch { /* editor already gone */ }
        }
      }
    };
  }, []);

  const toggleCollapse = useCallback(() => {
    setCollapsed(prev => {
      const next = !prev;
      localStorage.setItem(COLLAPSE_KEY, String(next));
      return next;
    });
  }, []);

  const openPopup = useCallback(() => setPopupOpen(true), []);
  const closePopup = useCallback(() => setPopupOpen(false), []);

  return { content, onEditorUpdate, saving, saveError, loaded, loadError, retryLoad, collapsed, toggleCollapse, popupOpen, openPopup, closePopup };
}
