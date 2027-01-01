import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, type ComponentProps } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { isPhoneLayout, usePhoneLayout } from '@/hooks/usePhoneLayout';
import { fullTime, lineStart, pointInTime, timeAgo } from '@/utils/time';
import type { Editor } from '@tiptap/core';
import { NOTES_PLACEHOLDER, NotesEditor } from './NotesEditor';
import { EditorSlotPlace, inSlot, useEditorAhead } from './useEditorAhead';
import { NotesFormatToolbar } from './NotesFormatToolbar';
import { BacklinksPanel } from './BacklinksPanel';
import { RawMarkdownView } from './RawMarkdownView';
import { notesListCorpus, renewListAfterScan, useNotesListCorpus, useNoteTagsCorpus } from '@/stores/notes-corpus-store';
import type { NotesList, TagCount } from '@/api/notes-v2';
import type { FollowLink } from './wiki-link/useFollowWikiLink';
import type { PendingExternalChange } from '@/hooks/useNoteContent';
import { flushRawNote } from './raw-note-flush';
import { bindRawText } from './unsaved-words';
import { fromOutside } from './extensions/outside-write';
import { readable, markdownKeepingSource, setSource } from './editor-keep-source';
import { withLineEnds } from '@/utils/markdown-copy-source';
import {
  rememberScrollFraction,
  recallScrollFraction,
  scrollFraction,
  applyScrollFraction,
} from './scroll-memory';
import { UnavailableState } from '@/components/common/EmptyState';
import { NoticeClose } from '@/components/common/NoticeClose';
import { AskFoldLine, FOLD_WORDS } from '@/components/actions/AskFold';
import { leaderText } from '@/api/leader-presence';
import './notes-width.css';

/** A link drawn as missing: the shared notes list looks again (it can lag a bulk write). */
const recheckNotesList = () => notesListCorpus.recheck();

/**
 * MarkdownEditorPanel — the ONE reusable editor shell for EVERY markdown surface
 * in Walnut (the /notes page, pop-outs, the global-notes widget/popup, and —
 * via save-hook adapters — task description/note and memory files).
 *
 * It bundles the chrome around the pure `NotesEditor` so all surfaces share the
 * SAME toolbar + behavior:
 *   - width toggle (Normal ⇄ Full)               — prop `showWidthToggle`
 *   - raw-markdown ↔ rendered toggle (⌘E)        — prop `showRawToggle`
 *   - always-visible format toolbar row          — prop `showFormatToolbar`
 *   - save-status indicator + last-updated time
 *   - optional bookmark glyph                     — prop `showBookmark`
 *   - optional breadcrumb header                  — prop `showBreadcrumb`
 *   - optional external-write reload banner       — `pendingExternal`
 *   - optional backlinks panel                    — prop `showBacklinks`
 *
 * Content + save are INJECTED by the caller's hook (useNoteContent / useGlobalNotes
 * / useTaskContent / useMemoryContent) via {content, onEditorUpdate, saveStatus,
 * updatedAt}. The raw-mode flush's cold-start fallback is injected via `rawFlushIO`
 * so a non-vault surface (no frontmatter / no contentHash) works too.
 */

/** Editor width preference (Feature 1) — global, persisted, applied as a CSS class.
 * Two Notion-style stops: 'normal' (comfortable wide column) ⇄ 'full' (edge-to-edge). */
type EditorWidth = 'normal' | 'full';
const LS_WIDTH_KEY = 'open-walnut-notes-width';
const RAW_SAVE_DEBOUNCE_MS = 500;

function readEditorWidth(): EditorWidth {
  try {
    const v = localStorage.getItem(LS_WIDTH_KEY);
    if (v === 'normal') return 'normal';
    // Legacy 3-tier value 'wide' folds into 'full' so old users aren't stuck on
    // a now-invalid stop.
    if (v === 'full' || v === 'wide') return 'full';
  } catch { /* ignore */ }
  return 'normal';
}

/**
 * Read/save adapter for the raw-mode COLD-START fallback (when the user toggles to
 * raw before the rendered TipTap instance was ever captured). Vault surfaces pass
 * frontmatter-preserving notes-v2 IO; flat surfaces (task/memory) pass plain IO
 * with `splitFrontmatter: false`.
 */
export interface RawFlushIO {
  /** The vault note `path` stands for, when `path` is another name for it. */
  notePath?: string;
  read: (id: string) => Promise<{ content: string; contentHash?: string }>;
  save: (id: string, content: string, contentHash?: string) => Promise<unknown>;
  /** When true, preserve the on-disk frontmatter block across the fallback save. */
  splitFrontmatter?: boolean;
}

export interface MarkdownEditorPanelProps {
  /** Body markdown (frontmatter already stripped by the caller's hook). Null = loading/failed. */
  content: string | null;
  /** `of`: the doc the change belongs to, for raw text flushed into its editor (as it is left, too). */
  onEditorUpdate: (editor: Editor, of?: string) => void;
  saveStatus: 'saved' | 'saving' | 'error' | 'idle';
  updatedAt?: string | null;

  // ── Editor feature flags (passed through to NotesEditor) ──
  enableWikiLinks?: boolean;
  enableBlockTools?: boolean;
  /** Read only (the phone's default for a note): see NotesEditor. */
  readOnly?: boolean;
  /** Wiki-link autocomplete corpus. If enableWikiLinks and omitted, the shell fetches it. */
  wikiLinkNotes?: NotesList;
  /** #tag autocomplete corpus. If enableWikiLinks and omitted, the shell fetches it. */
  tagSuggestions?: TagCount[];
  onWikiLinkClick?: FollowLink;
  /**
   * Vault-relative note path — set ONLY by vault surfaces (/notes, note pop-outs).
   * Routes pasted images into the note's `_attachment/` folder as `![[...]]`
   * embeds instead of the chat image store (see NotesEditor.attachmentNotePath).
   */
  attachmentNotePath?: string | null;
  /** No image goes in (a locked note: an image would be stored unencrypted, docs/reference/locked-notes.md). */
  noImages?: boolean;
  /** The mic in the editor (off in a locked note: speech would go to the voice provider). */
  dictation?: boolean;
  tasks?: React.ComponentProps<typeof NotesEditor>['tasks'];
  focusedTaskId?: string | null;
  placeholder?: string;
  autoFocus?: boolean;

  // ── Chrome flags ──
  showWidthToggle?: boolean;
  showRawToggle?: boolean;
  /**
   * Always-visible format toolbar row under the header (undo/redo, marks,
   * block picker, indent, insert, clear). Hidden while in raw mode. Off by
   * default so compact hosts (task fields, memory) keep their quiet chrome.
   */
  showFormatToolbar?: boolean;
  showBookmark?: boolean;
  showBreadcrumb?: boolean;
  showBacklinks?: boolean;
  /** Show a "locate in sidebar tree" button (only /notes, which owns the tree). */
  showLocate?: boolean;
  /** Path string for the breadcrumb + as the doc key fed to rawFlushIO / NotesEditor `key`. */
  breadcrumbPath?: string | null;
  onNavigate?: (path: string) => void;
  /** Locate the current doc in the sidebar tree (#1 button). */
  onLocate?: () => void;
  /**
   * Reveal a breadcrumb folder segment in the sidebar tree (#4). When provided,
   * breadcrumb segments become clickable; folder segments call this with their
   * cumulative path, the leaf (current note) calls onLocate.
   */
  onBreadcrumbNavigate?: (folderPath: string) => void;

  isFavorite?: boolean;
  onToggleFavorite?: () => void;

  // ── External-write reload banner (only surfaces with contentHash locking) ──
  pendingExternal?: PendingExternalChange | null;
  onApplyExternal?: () => void;
  onDismissExternal?: () => void;

  // ── Raw-flush cold-start IO (required if showRawToggle) ──
  rawFlushIO?: RawFlushIO;
  /** Key fed to rawFlushIO and used as the NotesEditor remount key. */
  docId?: string | null;
  /**
   * Remount key for the rendered editor when it is not `docId`. A caller that renames
   * the open doc in place keeps it, so the editor carries on under the new `docId`
   * (caret, undo, unsaved text) instead of being rebuilt from the saved bytes.
   */
  remountKey?: string | null;

  /** Notes are made here: keep an empty editor ready for the next one (useEditorAhead). */
  emptyEditorAhead?: boolean;

  /** Buttons of the surface's own, first in the header's row (a locked note's Hide, the Lock). */
  headerActions?: React.ReactNode;
  /** Keys last in the header's row, after the time (the Notes page's Open in new window). They sit in
   *  the row's flow, so nothing in the row is drawn under them. */
  headerEnd?: React.ReactNode;
  /** Fallback shown when content === null (loading / failed). */
  loadingFallback?: React.ReactNode;
  /** This document is the page's own: Cmd+F searches it from anywhere on the
   *  page but a chat (the Notes page; utils/find-doc.ts). */
  findPrimary?: boolean;
}

/**
 * The header row with only its end keys (`headerEnd`), for a pane that shows a cover, a lock or an
 * error in place of the note: the note's Open in new window stays where it is on an open note.
 */
export function HeaderEndRow({ children }: { children?: React.ReactNode }) {
  if (!children) return null;
  return (
    <div className="notes-editor-header notes-editor-header-end-only">
      <div />
      <div className="notes-editor-meta">{children}</div>
    </div>
  );
}

const nothing = () => {};

export function MarkdownEditorPanel({
  content,
  onEditorUpdate,
  saveStatus,
  updatedAt,
  enableWikiLinks = false,
  enableBlockTools = false,
  readOnly = false,
  wikiLinkNotes,
  tagSuggestions,
  onWikiLinkClick,
  attachmentNotePath,
  noImages = false,
  dictation = true,
  tasks,
  focusedTaskId,
  placeholder,
  autoFocus,
  showWidthToggle = false,
  showRawToggle = false,
  showFormatToolbar = false,
  showBookmark = false,
  showBreadcrumb = false,
  showBacklinks = false,
  showLocate = false,
  findPrimary = false,
  breadcrumbPath,
  onNavigate,
  onLocate,
  onBreadcrumbNavigate,
  isFavorite,
  onToggleFavorite,
  pendingExternal,
  onApplyExternal,
  onDismissExternal,
  rawFlushIO,
  docId,
  remountKey,
  emptyEditorAhead = false,
  headerActions,
  headerEnd,
  loadingFallback,
}: MarkdownEditorPanelProps) {
  // Wiki/tag corpora: caller may inject, else the shell reads the page-lifetime
  // store when wikilinks are on (fetched once, refreshed from server events; a
  // note switch costs no request here).
  const fetchedNotes = useNotesListCorpus(!!enableWikiLinks && !wikiLinkNotes);
  const fetchedTags = useNoteTagsCorpus(!!enableWikiLinks && !tagSuggestions);
  const notesList = wikiLinkNotes ?? fetchedNotes;
  const tagList = tagSuggestions ?? fetchedTags;

  // The doc key used for the editor remount + raw buffer ownership.
  const key = docId ?? breadcrumbPath ?? null;

  // ── Per-doc scroll memory (Obsidian parity) ──
  // One capture-phase listener on .notes-editor-content records the scroll
  // FRACTION for the current doc — capture catches both the rendered surface
  // (the content div itself) and the raw CodeMirror .cm-scroller inside it
  // (scroll events don't bubble but do propagate in capture). Restores on doc
  // switch, on raw↔rendered toggle, and across route changes / refresh.
  const contentElRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = contentElRef.current;
    if (!el || !key) return;
    const onScroll = (e: Event) => {
      const t = e.target as HTMLElement;
      if (!t || t !== el && !t.classList?.contains('cm-scroller')) return;
      // Ignore clamp events from a collapsed container (entering raw mode
      // shrinks the content div → scrollTop clamps to 0 → would clobber memory).
      if (t.scrollHeight - t.clientHeight <= 0) return;
      rememberScrollFraction(key, scrollFraction(t));
    };
    el.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => el.removeEventListener('scroll', onScroll, { capture: true });
  }, [key]);

  // ── Feature 1: editor width control (global, persisted) ──
  const [width, setWidth] = useState<EditorWidth>(readEditorWidth);
  // A phone's column is the whole screen, so Normal and Full look the same there: no width
  // button, and no header row kept only for it (2026-11-26: Memory showed a row with one icon).
  const phone = usePhoneLayout();
  const widthToggle = showWidthToggle && !phone;
  useEffect(() => {
    try { localStorage.setItem(LS_WIDTH_KEY, width); } catch { /* ignore */ }
  }, [width]);

  // ── Feature 2: raw markdown ↔ rendered toggle ──
  // `rawMode` shows a monospace source view of the CURRENT body. The rendered
  // NotesEditor stays MOUNTED but hidden while in raw mode so its TipTap instance
  // survives; on flush we push the raw text into it via setContent(emitUpdate:true)
  // → the normal onEditorUpdate → caller's debounced save. ONE save path, ONE
  // frontmatter owner (the caller's hook).
  const [rawMode, setRawMode] = useState(false);
  const [rawText, setRawText] = useState('');
  const editorRef = useRef<Editor | null>(null);
  // The live TipTap instance for the toolbar row, handed over by NotesEditor on
  // mount (editorRef above is only captured on the FIRST EDIT, too late for a
  // toolbar that must work on an untouched doc). `gen` keys the toolbar so it
  // REMOUNTS per editor instance: useEditorState snapshots the instance it was
  // created with and a later swap only shows up on the next transaction, so a
  // toolbar kept alive across a doc switch would read the destroyed editor.
  const [live, setLive] = useState<{ editor: Editor | null; gen: number }>({ editor: null, gen: 0 });
  const handleEditorReady = useCallback((ed: Editor | null) => {
    setLive((prev) => ({ editor: ed, gen: prev.gen + 1 }));
    // Captured on mount too, not only on the first edit: an editor that never emitted an update
    // (opening one no longer does) would otherwise send the raw toggle down its cold path.
    if (ed) { editorRef.current = ed; editorKeyRef.current = keyRef.current; }
  }, []);
  const rawDirtyRef = useRef(false);
  const rawSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rawPathRef = useRef<string | null>(null);
  // ALWAYS-current mirror of rawText — flushRaw reads from here, not a stale closure.
  const rawTextRef = useRef('');
  /** The body the raw text was typed on. */
  const rawSeedRef = useRef<string | null>(null);
  const onEditorUpdateRef = useRef(onEditorUpdate);
  onEditorUpdateRef.current = onEditorUpdate;
  const contentRef = useRef(content);
  contentRef.current = content;
  /** The raw view shows the doc's own bytes, never the editor's spelling of them: what is typed there is then all that changes. */
  const showRaw = useLeanCallback((body: string) => {
    setRawText(body.replace(/\r\n?/g, '\n')); // the view knows no other line end
    rawTextRef.current = body;
    rawSeedRef.current = body;
  }, []);

  // Always-current key mirror + which doc the captured editor instance belongs
  // to. NotesEditor remounts per key but editorRef is only (re)captured on the
  // first edit in a doc — without this tag, a doc switch followed by a raw
  // toggle could read the PREVIOUS doc's editor.
  const keyRef = useRef(key);
  keyRef.current = key;
  const editorKeyRef = useRef<string | null>(null);
  const rawModeRef = useRef(rawMode);
  rawModeRef.current = rawMode;

  /** The doc whose raw text flushRaw is putting in its editor right now. */
  const flushingRef = useRef<string | null>(null);

  const handleEditorUpdate = useCallback((editor: Editor) => {
    const of = flushingRef.current;
    // The last text of a doc being left: its editor never becomes the next doc's.
    if (of != null && of !== keyRef.current) { onEditorUpdate(editor, of); return; }
    editorRef.current = editor;
    editorKeyRef.current = keyRef.current;
    // Raw view open with no local raw edits → mirror editor-side changes into
    // the buffer. Covers async edits landing AFTER the raw seed (e.g. an image
    // paste whose upload+insert completes right as the user toggles to source).
    if (rawModeRef.current && !rawDirtyRef.current && of == null) showRaw(markdownKeepingSource(editor, contentRef.current));
    onEditorUpdate(editor, of ?? undefined);
  }, [onEditorUpdate, showRaw]);

  const hasContent = content !== null;
  // Restore the remembered position on doc open AND on raw↔rendered toggle
  // (the fraction is mode-agnostic, so the location carries across surfaces).
  // Staggered retries because TipTap/CodeMirror paint async — scrollHeight isn't
  // final on the first frame; re-applying the same fraction is idempotent.
  useEffect(() => {
    if (!key || !hasContent) return;
    const frac = recallScrollFraction(key);
    if (frac === undefined) return;
    const apply = () => {
      const el = contentElRef.current;
      if (!el) return;
      const target = rawMode ? el.querySelector<HTMLElement>('.cm-scroller') : el;
      if (target) applyScrollFraction(target, frac);
    };
    const raf = requestAnimationFrame(apply);
    const t1 = setTimeout(apply, 60);
    const t2 = setTimeout(apply, 200);
    return () => { cancelAnimationFrame(raf); clearTimeout(t1); clearTimeout(t2); };
  }, [key, rawMode, hasContent]);

  /**
   * Flush the current raw buffer into the rendered editor (happy path), or — as a
   * cold-start fallback when no editor instance was captured yet — write straight
   * through rawFlushIO. Safe to call when not dirty. `leaving`: the editor goes too, so it only loads the
   * text (long for a long note) if whoever saves it asks for its document; a note's save does not (leavingMarkdown).
   */
  const flushRaw = useCallback(async (path: string | null, leaving = false) => {
    if (rawSaveTimerRef.current) { clearTimeout(rawSaveTimerRef.current); rawSaveTimerRef.current = null; }
    if (!rawDirtyRef.current || !path) { rawDirtyRef.current = false; return; }
    rawDirtyRef.current = false;
    const body = rawTextRef.current; // ref, not state — avoid stale closure

    const editor = editorRef.current;
    if (editor && !editor.isDestroyed && editorKeyRef.current === path && rawPathRef.current === path) {
      // Happy path: the editor loads the text as it would from the file. emitUpdate:true → onDirty →
      // caller's hook save, which writes this very text (setSource).
      if (body === rawSeedRef.current) return; // typed and taken back
      rawSeedRef.current = body;
      const load = (emitUpdate: boolean) => {
        flushingRef.current = path;
        setSource(editor, body, true);
        try { fromOutside(editor.view, () => editor.commands.setContent(readable(body), { emitUpdate })); } finally { flushingRef.current = null; }
      };
      if (!leaving) { load(true); return; }
      let waits = true;
      bindRawText(editor, { flush: () => { if (waits) { waits = false; load(false); } }, text: () => (waits ? body : null) });
      onEditorUpdateRef.current(editor, path);
      return;
    }

    // Cold-start fallback: no editor instance yet. Save through the injected IO.
    if (rawFlushIO) await flushRawNote(rawFlushIO, path, body, rawSeedRef.current);
  }, [rawFlushIO]);

  // Seed / re-seed the raw buffer when entering raw mode or the body changes while
  // in raw mode (and we have no pending local raw edits to lose).
  //
  // Seed from the LIVE TipTap doc when it belongs to this key — the `content`
  // prop is only the last LOADED body: editor-first edits (typing, image paste)
  // are saved by the caller's hook WITHOUT flowing back into that prop (the WS
  // self-echo is deliberately suppressed). Seeding from the prop showed a STALE
  // source (user-reported: a pasted image's `![[...]]` missing in raw view) and,
  // worse, editing that stale raw then flushed it back over the live doc —
  // wiping the embed from disk.
  const seedRaw = () => {
    if (!rawMode) return;
    if (rawDirtyRef.current && rawPathRef.current === key) return;
    const editor = editorRef.current;
    const live = editor && !editor.isDestroyed && editorKeyRef.current === key
      ? markdownKeepingSource(editor, content)
      : null;
    showRaw(live ?? content ?? '');
    rawPathRef.current = key;
    rawDirtyRef.current = false;
  };
  useEffect(seedRaw, [rawMode, content, key, showRaw]);
  // As the view opens, before it can take a key: a key typed in the empty view was all the note said from then on.
  useLayoutEffect(seedRaw, [rawMode]);

  // The same doc under a new key (renamed in place: `remountKey` held still): its
  // editor and raw buffer now belong to the new key, and nothing is flushed to the
  // old one, a path that no longer exists. Set during render so the effects below,
  // the raw seed included, already see the new owner.
  const docKeysRef = useRef({ key, remountKey });
  if (docKeysRef.current.key !== key) {
    const prev = docKeysRef.current;
    if (remountKey != null && prev.remountKey === remountKey) {
      if (editorKeyRef.current === prev.key) editorKeyRef.current = key;
      if (rawPathRef.current === prev.key) rawPathRef.current = key;
    }
    docKeysRef.current = { key, remountKey };
  } else if (docKeysRef.current.remountKey !== remountKey) {
    docKeysRef.current = { key, remountKey };
  }
  // Leaving the doc, for another one or by closing: its raw text goes into its own editor first, and
  // so out the way rendered typing does (its hash, a merge). Layout effects, because the passive ones
  // of the same commit seed the buffer with the next doc's text (above), send what the caller's hook
  // holds of this one, and destroy the editor.
  useLayoutEffect(() => {
    if (rawDirtyRef.current && rawPathRef.current !== key) void flushRaw(rawPathRef.current, true);
  }, [key, flushRaw]);
  useLayoutEffect(() => {
    return () => { if (rawDirtyRef.current) void flushRaw(rawPathRef.current, true); };
  }, [flushRaw]);

  const onRawChange = useCallback((next: string) => {
    setRawText(next);
    rawTextRef.current = withLineEnds(rawTextRef.current, next);
    rawDirtyRef.current = true;
    rawPathRef.current = key;
    if (rawSaveTimerRef.current) clearTimeout(rawSaveTimerRef.current);
    // The buffer's owner when the timer fires: a doc renamed in place meanwhile has
    // moved it to its new key (above), and the old key's path no longer exists.
    rawSaveTimerRef.current = setTimeout(() => { void flushRaw(rawPathRef.current); }, RAW_SAVE_DEBOUNCE_MS);
    // Unsaved from the first key, not from the flush: a change from elsewhere meanwhile waits, as in the
    // rendered view, instead of being loaded under this text and then written over by it.
    const editor = editorRef.current;
    if (editor && !editor.isDestroyed && editorKeyRef.current === key) {
      // Whoever reads the editor meanwhile (a save, a merge) gets this text too, not the one before it.
      bindRawText(editor, {
        flush: () => { if (rawDirtyRef.current) void flushRaw(rawPathRef.current); },
        text: () => (rawDirtyRef.current ? rawTextRef.current : null),
      });
      onEditorUpdate(editor);
    }
  }, [key, flushRaw, onEditorUpdate]);

  // Toggled while the caret was in the note: it lands in the view that shows
  // next, never on the page body (the raw view's editor is removed under it).
  const refocusAfterToggleRef = useRef(false);
  const toggleRawMode = useCallback(() => {
    refocusAfterToggleRef.current = !!contentElRef.current?.contains(document.activeElement);
    setRawMode((on) => {
      if (on) { if (rawDirtyRef.current) void flushRaw(key); }
      return !on;
    });
  }, [key, flushRaw]);

  useEffect(() => {
    if (!refocusAfterToggleRef.current) return;
    refocusAfterToggleRef.current = false;
    let tries = 0;
    let timer = 0;
    const place = () => {
      const root = contentElRef.current;
      const active = document.activeElement;
      // Someone else took focus meanwhile (the find bar, a click): leave it.
      if (!root || (active && active !== document.body && !root.contains(active))) return;
      if (active && root.contains(active) && (active as HTMLElement).getClientRects().length) return;
      const target = Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"], .cm-content'))
        .find((el) => el.getClientRects().length > 0);
      if (target) { target.focus({ preventScroll: true }); return; }
      if (++tries < 20) timer = window.setTimeout(place, 50);
    };
    timer = window.setTimeout(place, 0);
    return () => window.clearTimeout(timer);
  }, [rawMode]);

  // Cmd/Ctrl+E toggles raw ↔ rendered (Obsidian parity). Only when raw is enabled.
  useEffect(() => {
    if (!showRawToggle || !key) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'e' || e.key === 'E')) {
        if (!contentElRef.current?.getClientRects().length || contentElRef.current.closest('[inert]')) return;
        e.preventDefault();
        toggleRawMode();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showRawToggle, key, toggleRawMode]);

  const editorKey = remountKey ?? key ?? 'editor';
  const editorAhead = useEditorAhead(emptyEditorAhead && !readOnly, editorKey, content === '');
  const { spare } = editorAhead;
  // The options an editor is built with are the same as below: they are read once, when it is made.
  const spareEditor = useMemo(() => inSlot(spare,
    <NotesEditor ahead content="" onDirty={nothing} placeholder={placeholder ?? NOTES_PLACEHOLDER} enableWikiLinks={enableWikiLinks} enableBlockTools={enableBlockTools} dictation={false} autoFocus={autoFocus} />,
  ), [spare, placeholder, enableWikiLinks, enableBlockTools, autoFocus]);

  if (content === null) {
    return (
      <><HeaderEndRow>{headerEnd}</HeaderEndRow>{loadingFallback ?? (
        <UnavailableState size="pane" title="Couldn't load this document" />
      )}</>
    );
  }

  const editorProps: ComponentProps<typeof NotesEditor> = {
    content,
    readOnly,
    onDirty: handleEditorUpdate,
    autoFocus: autoFocus && !readOnly,
    placeholder: placeholder ?? NOTES_PLACEHOLDER,
    enableWikiLinks,
    enableBlockTools,
    wikiLinkNotes: notesList,
    onWikiLinkMissing: wikiLinkNotes ? undefined : recheckNotesList,
    onWikiLinkUnknown: wikiLinkNotes ? undefined : renewListAfterScan,
    tagSuggestions: tagList,
    onWikiLinkClick,
    attachmentNotePath: attachmentNotePath ?? undefined,
    noImages,
    dictation,
    tasks,
    focusedTaskId: focusedTaskId ?? undefined,
    onEditorReady: showFormatToolbar ? handleEditorReady : undefined,
  };

  const breadcrumb = showBreadcrumb && breadcrumbPath
    ? breadcrumbPath.replace(/\.md$/, '').split('/')
    : null;

  const hasToolbar = !!headerActions || !!headerEnd || widthToggle || showRawToggle || showBookmark || showLocate || saveStatus !== 'idle' || !!updatedAt;
  // Breadcrumb segments are clickable only when a navigate handler is wired
  // (the /notes page owns the tree; pop-outs have no tree → plain text).
  const breadcrumbClickable = !!onBreadcrumbNavigate;

  return (
    <div className={`notes-editor-panel notes-width-${width}`}>
      {(breadcrumb || hasToolbar) && (
        <div className="notes-editor-header">
          {breadcrumb ? (
            // The path's full text on hover, for a pane too narrow for all of it (it cuts at the end).
            <div className="notes-editor-breadcrumb" title={breadcrumb.join(' / ')}>
              {breadcrumb.map((part, i) => {
                const isLast = i === breadcrumb.length - 1;
                // Cumulative vault path for this segment. Folder segments have no
                // .md; the leaf is the current note (breadcrumbPath, with .md).
                const segPath = isLast
                  ? (breadcrumbPath ?? breadcrumb.slice(0, i + 1).join('/'))
                  : breadcrumb.slice(0, i + 1).join('/');
                const cls = isLast ? 'notes-breadcrumb-current' : 'notes-breadcrumb-parent';
                return (
                  <span key={i}>
                    {i > 0 && <span className="notes-breadcrumb-sep">/</span>}
                    {breadcrumbClickable ? (
                      <button
                        type="button"
                        className={`${cls} notes-breadcrumb-link`}
                        onClick={() => (isLast ? onLocate?.() : onBreadcrumbNavigate?.(segPath))}
                        // The path up to this part: a cut breadcrumb shows its full text here too.
                        title={isLast ? `Locate “${breadcrumb.join(' / ')}” in sidebar` : `Reveal “${breadcrumb.slice(0, i + 1).join(' / ')}” in sidebar`}
                      >
                        {part}
                      </button>
                    ) : (
                      <span className={cls}>{part}</span>
                    )}
                  </span>
                );
              })}
            </div>
          ) : <div />}
          <div className="notes-editor-meta">
            {headerActions}
            {showLocate && onLocate && (
              <button
                className="btn btn-icon notes-locate-btn"
                onClick={onLocate}
                aria-label="Locate in sidebar"
                title="Locate in sidebar"
              >
                <LocateIcon />
              </button>
            )}
            {widthToggle && <WidthToggleButton width={width} onChange={setWidth} />}
            {showRawToggle && (
              <button
                className="btn btn-icon notes-raw-toggle-btn"
                onClick={toggleRawMode}
                aria-pressed={rawMode}
                aria-label={rawMode ? 'Show rendered editor' : 'Show raw markdown'}
                title={rawMode ? 'Rendered (⌘E)' : 'Raw markdown (⌘E)'}
              >
                <CodeIcon />
              </button>
            )}
            {showBookmark && onToggleFavorite && (
              <button
                className="btn btn-icon notes-bookmark-btn"
                onClick={onToggleFavorite}
                aria-pressed={!!isFavorite}
                aria-label={isFavorite ? 'Remove bookmark' : 'Bookmark this note'}
                title={isFavorite ? 'Remove bookmark' : 'Bookmark this note'}
              >
                <BookmarkIcon filled={!!isFavorite} />
              </button>
            )}
            <SaveStatusIndicator status={saveStatus} />
            {updatedAt && (
              // A phone reads "Edited 5m ago"; the exact time stays in the title (N2-29).
              <span className="notes-editor-updated" title={fullTime(updatedAt)}>
                {isPhoneLayout() ? `Edited ${timeAgo(new Date(updatedAt).toISOString())}` : lineStart(pointInTime(updatedAt))}
              </span>
            )}
            {headerEnd}
          </div>
        </div>
      )}
      {/* A read-only note (the phone's reading mode) has nothing to format. */}
      {showFormatToolbar && !rawMode && !readOnly && live.editor && (
        <NotesFormatToolbar
          key={live.gen}
          editor={live.editor}
          attachmentNotePath={attachmentNotePath ?? undefined}
          noImages={noImages}
        />
      )}
      {pendingExternal && pendingExternal.path === key && (
        <ReloadBanner
          pending={pendingExternal}
          onApply={onApplyExternal}
          onDismiss={onDismissExternal}
        />
      )}
      {/* The document the page find searches, rendered or raw (utils/find-doc.ts);
          "primary" when it is the page's own (the Notes page). */}
      <div
        className="notes-editor-content"
        ref={contentElRef}
        data-find-doc={findPrimary ? 'primary' : ''}
        data-find-label={findPrimary ? 'Find in note' : 'Find in document'}
      >
        {/* Both surfaces stay mounted; raw mode hides the rendered editor so the
            TipTap instance survives a flush. */}
        <div style={rawMode ? { display: 'none' } : undefined} className="notes-rendered-wrap" data-editor-ahead={spare ? 'ready' : undefined}>
          {editorAhead.taken ? <EditorSlotPlace key={editorAhead.taken.id} el={editorAhead.taken.el} /> : <NotesEditor key={editorKey} {...editorProps} />}
          {[inSlot(editorAhead.taken, <NotesEditor {...editorProps} />), spareEditor]}
        </div>
        {rawMode && showRawToggle && (
          <RawMarkdownView value={rawText} onChange={onRawChange} />
        )}
      </div>
      {showBacklinks && key && onNavigate && (
        <BacklinksPanel notePath={key} onNavigate={onNavigate} />
      )}
    </div>
  );
}

/**
 * Single Normal⇄Full width toggle (Feature 1, Notion-style). One button: click to
 * flip between a comfortable wide column and edge-to-edge. Active (accent) = Full.
 * The outward double-arrow icon reads universally as "make it wider".
 */
function WidthToggleButton({ width, onChange }: { width: EditorWidth; onChange: (w: EditorWidth) => void }) {
  const isFull = width === 'full';
  return (
    <button
      className="btn btn-icon notes-width-btn"
      onClick={() => onChange(isFull ? 'normal' : 'full')}
      aria-pressed={isFull}
      aria-label={isFull ? 'Switch to normal width' : 'Switch to full width'}
      title={isFull ? 'Full width' : 'Wider editor'}
    >
      <WidthArrowsIcon />
    </button>
  );
}

/** Outward double-arrow ↔ — "expand width" affordance. */
function WidthArrowsIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <line x1="8" y1="3.5" x2="8" y2="12.5" opacity="0.45" />
      <line x1="2" y1="8" x2="6" y2="8" />
      <polyline points="4 6 2 8 4 10" />
      <line x1="14" y1="8" x2="10" y2="8" />
      <polyline points="12 6 14 8 12 10" />
    </svg>
  );
}

/** Crosshair/target glyph — "locate this note in the sidebar tree". */
function LocateIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="8" r="3" />
      <line x1="8" y1="1.5" x2="8" y2="3.5" />
      <line x1="8" y1="12.5" x2="8" y2="14.5" />
      <line x1="1.5" y1="8" x2="3.5" y2="8" />
      <line x1="12.5" y1="8" x2="14.5" y2="8" />
    </svg>
  );
}

/** </> glyph for the raw-markdown toggle. */
function CodeIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="5 4 1.5 8 5 12" />
      <polyline points="11 4 14.5 8 11 12" />
    </svg>
  );
}

/** What the page's unsaved-work check (utils/unsaved-work.ts) says of a deleted note's text. */
const DELETED_UNSAVED = "A deleted note's text, not saved";
const HELD_UNSAVED = "A note's last edit, not saved";

/**
 * Non-destructive reload affordance for a deferred external/AI write (§6.2). Exported for its test
 * (tests/web/notice-close-review-fixes.test.ts).
 */
export function ReloadBanner({
  pending,
  onApply,
  onDismiss,
}: {
  pending: PendingExternalChange;
  onApply?: () => void;
  onDismiss?: () => void;
}) {
  const { kind, message, stillThere } = pending;
  // The banner's ×, for this change only (each change is a new `pending`): the text stays in the
  // editor, nothing is loaded or saved, and a save still goes with the hash it was read at, so the
  // server refuses one over a newer version (409): useNoteContent merges the two or shows a new
  // conflict here. A banner that waits on a decision (a conflict, a deleted note) folds to one line
  // with Show, never gone while the text stays unsaved; the others hide.
  const [closedFor, setClosedFor] = useState<PendingExternalChange | null>(null);
  const decides = kind === 'deleted' || kind === 'conflict';
  if (closedFor === pending) {
    if (!decides) return null;
    return (
      <div className="notes-fold" data-walnut-unsaved={stillThere || kind === 'conflict' ? HELD_UNSAVED : DELETED_UNSAVED}>
        <AskFoldLine testId="notes-reload-banner-folded" showTestId="notes-reload-banner-show" lead="Not saved"
          words={<span className={FOLD_WORDS}>{stillThere ? 'your last edit of this note' : kind === 'deleted' ? 'this note was deleted or moved' : 'this note was changed elsewhere'}</span>}
          onShow={() => setClosedFor(null)} />
      </div>
    );
  }
  const close = (
    <NoticeClose onClose={() => setClosedFor(pending)} label={decides ? 'Fold to one line: your text stays here, unsaved' : 'Hide this banner'}
      testId="notes-reload-banner-close" />
  );
  if (kind === 'needs-leader') {
    // A save this host could not keep while the Mac is away (WP11): the editor keeps the text.
    return (
      <div className="notes-reload-banner conflict" role="status" data-testid="notes-needs-leader-banner">
        <span className="notes-reload-banner-text">{message ?? leaderText('This change needs your Mac.')} Your text stays here, unsaved.</span>
        <div className="notes-reload-banner-actions">
          <button className="btn btn-sm btn-ghost" onClick={onDismiss}>Keep editing</button>
          {close}
        </div>
      </div>
    );
  }
  if (kind === 'deleted') {
    // Deleted since it was read: the save was refused rather than recreating it; the text stays.
    // Unsaved work for the page (utils/unsaved-work.ts): a deploy's reload waits for it.
    return (
      <div className="notes-reload-banner conflict" role="status" data-testid="notes-deleted-banner" data-walnut-unsaved={stillThere ? HELD_UNSAVED : DELETED_UNSAVED}>
        <span className="notes-reload-banner-text">
          {message ? `Could not save it${stillThere ? '' : ' as a new note'}: ${message} ` : stillThere ? 'Your last edit of this note was not saved. ' : 'This note was deleted or moved. '}
          Your text stays here, unsaved.
        </span>
        <div className="notes-reload-banner-actions">
          <button className="btn btn-sm btn-primary" onClick={onApply}>{message || stillThere ? 'Try again' : 'Save as a new note'}</button>
          {close}
        </div>
      </div>
    );
  }
  if (kind === 'kept') {
    return (
      <div className="notes-reload-banner" role="status" data-testid="notes-kept-banner">
        <span className="notes-reload-banner-text">The same lines were changed elsewhere, so your text is in the note “{message?.replace(/\.md$/, '')}”.</span>
        <div className="notes-reload-banner-actions">{close}</div>
      </div>
    );
  }
  const conflict = kind === 'conflict';
  return (
    <div className={`notes-reload-banner ${conflict ? 'conflict' : ''}`} role="status" data-walnut-unsaved={conflict ? HELD_UNSAVED : undefined}>
      <span className="notes-reload-banner-text">
        {conflict
          ? <>{message ? `Could not keep your text in a note of its own: ${message} ` : 'The lines you were typing in were changed elsewhere. '}Your text stays here, unsaved. Load latest shows the other version and keeps yours in a note of its own.</>
          : 'This note changed on disk. Reload to see the latest?'}
      </span>
      <div className="notes-reload-banner-actions">
        <button className="btn btn-sm btn-primary" onClick={onApply}>
          {conflict ? 'Load latest' : 'Reload'}
        </button>
        {!conflict && (
          <button className="btn btn-sm btn-ghost" onClick={onDismiss}>
            Keep editing
          </button>
        )}
        {close}
      </div>
    </div>
  );
}

/**
 * ALWAYS renders a fixed-width slot — mounting/unmounting on every debounced save
 * made the header row reflow on each keystroke (read as the page "flashing").
 */
function SaveStatusIndicator({ status }: { status: string }) {
  const label =
    status === 'saving' ? 'Saving…' :
    status === 'saved' ? 'Saved' :
    status === 'error' ? 'Save failed' : '';
  return (
    <span
      className={`notes-save-status ${status}`}
      style={{ opacity: label ? 1 : 0 }}
      aria-live="polite"
    >
      {label || 'Saved'}
    </span>
  );
}

/** Bookmark glyph — filled when favorited, outline otherwise. */
function BookmarkIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    >
      <path d="M3.5 2.5h9a1 1 0 0 1 1 1v10l-5.5-3-5.5 3v-10a1 1 0 0 1 1-1z" />
    </svg>
  );
}
