import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo, memo } from 'react';
import { searchNotesHybrid, revealNote, treeFilePaths } from '@/api/notes-v2';
import type { NoteTreeNode, SearchResult, SearchFolderGroup, NotesSearchPayload } from '@/api/notes-v2';
import { afterPaintOrSoon } from '@/utils/after-paint';
import { askUntilAnswered, type NotesNoAnswer } from '@/api/notes-index-state';
import { NotesNoAnswerRow } from './NotesNoAnswerRow';
import { noteHitLabel } from '../../../../src/core/note-hit-label';
import { isImeKey } from '@/hooks/usePanelKeyRouter';
import { NotesBookmarksGroup } from './NotesBookmarksGroup';
import { NotesRecentGroup, RECENT_GROUP_KEY } from './NotesRecentGroup';
import { markOf, protectedNotes } from './LockedMark';
import { useHeldState } from '@/hooks/held-state';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { HighlightedText, HighlightedTitle } from '@/components/common/HighlightedText';
import { jumpNeedles, findQueries } from './jump-target';
import { useConfirm, useAlert } from '@/hooks/useConfirm';
import { copyTextDeferred } from '@/utils/clipboard';
import { MicInput } from '@/components/common/BoxMic';
import { SearchField } from '@/components/common/SearchField';
import '@/styles/header-fit.css';
import { folderNoteOf, visibleFolderChildren, folderOfFolderNote, folderRowClickAction, isAttachmentFolder } from './folder-note';
import { EmptyState } from '@/components/common/EmptyState';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { DisclosureChevron } from '@/components/controls';
import { useNotesListCorpus } from '@/stores/notes-corpus-store';

/**
 * Folder expand/collapse persistence (Feature 3). The expanded-folders set is
 * mirrored to localStorage on every toggle and hydrated on mount. Stale paths
 * (folders that no longer exist) are kept verbatim — they simply never match a
 * render, so they're harmless and survive a temporary move/rename.
 *
 * The same set doubles as the Recent group's collapse store via the RECENT_GROUP_KEY
 * sentinel (Feature 4): present in the set ⇒ Recent group is COLLAPSED. Folders use
 * the opposite convention (present ⇒ expanded), so the sentinel is treated specially.
 */
const LS_EXPANDED_KEY = 'open-walnut-notes-expanded';

/**
 * Keystroke debounce before the first (string-only) search fires. 300ms read as
 * laggy on a leg that answers in ~40ms; 120ms is below the ~150ms threshold where
 * a UI stops feeling reactive, while still collapsing a fast typist's burst into
 * one request.
 */
const SEARCH_DEBOUNCE_MS = 120;

function readExpandedFolders(): Set<string> {
  try {
    const raw = localStorage.getItem(LS_EXPANDED_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr.filter((x): x is string => typeof x === 'string'));
    }
  } catch { /* malformed / disabled storage — start fresh */ }
  return new Set();
}

/** Collect every note (non-attachment file) path in the tree — used to skip stale recents. */
function collectNotePaths(nodes: NoteTreeNode[], acc: Set<string> = new Set()): Set<string> {
  for (const n of nodes) {
    if (n.type === 'folder') {
      if (n.children) collectNotePaths(n.children, acc);
    } else if (n.kind !== 'attachment') {
      acc.add(n.path);
    }
  }
  return acc;
}

/**
 * path → file node for every file in the tree. The Bookmarks / Recent / search
 * rows only carry a PATH, so this is how a right-click on one of them recovers
 * the real node (name + note-vs-attachment kind) the context menu needs.
 */
function collectFileNodes(nodes: NoteTreeNode[], acc: Map<string, NoteTreeNode> = new Map()): Map<string, NoteTreeNode> {
  for (const n of nodes) {
    if (n.type === 'folder') {
      if (n.children) collectFileNodes(n.children, acc);
    } else {
      acc.set(n.path, n);
    }
  }
  return acc;
}

interface NotesTreePanelProps {
  tree: NoteTreeNode[];
  /** Every file of `tree`, attachments too. */
  filePaths: Set<string>;
  selectedPath: string | null;
  /**
   * Open a note. `opts.newTab` (⌘-click / context-menu) opens it in a new tab;
   * `opts.scrollToText` (search-result click; string or ordered candidates)
   * scrolls the editor to the first
   * occurrence of the matched text instead of landing at the top.
   */
  onSelect: (path: string, opts?: { newTab?: boolean; scrollToText?: string | string[]; findQueries?: string[] }) => void;
  /** Preview an attachment (image/pdf) — distinct from onSelect, which markdown-loads. */
  onPreviewAttachment: (path: string, opts?: { findQueries?: string[] }) => void;
  /** Pointer resting on a note row: a hint that it is about to be opened (content prefetch). */
  onHoverNote?: (path: string) => void;
  /**
   * New note: the page makes an `Untitled` note in `folder` ('' = vault root) at once
   * and opens it; its name then follows the title written into it.
   */
  onNewNote: (folder: string) => void | Promise<void>;
  onCreateFolder: (path: string) => void;
  onDeleteNote: (path: string) => void;
  /** Recursively delete a folder (notes + attachments). Gated behind a danger confirm. */
  onDeleteFolder: (path: string) => void | Promise<void>;
  /** Delete a binary attachment (png/pdf/docx/…). */
  onDeleteAttachment: (path: string) => void | Promise<void>;
  onRenameNote: (from: string, to: string) => void | Promise<void>;
  /** The user opened the rename box on `path`: a name of their own is coming (ends its auto-naming). */
  onStartRename?: (path: string) => void;
  /** Vault-relative paths (WITH .md) of bookmarked notes — drives the Bookmarks group. */
  favoriteNotes: string[];
  /** Toggle a note's bookmark (used by the inline un-bookmark affordance). */
  onToggleFavorite: (path: string) => void;
  /**
   * Reveal-in-tree target (locate button / auto-locate on tab switch / breadcrumb
   * click). When `revealNonce` changes, every ancestor folder of `revealPath` is
   * expanded and the node is scrolled into view. The nonce lets the SAME path be
   * re-revealed (a plain path-equality effect wouldn't re-fire).
   */
  revealPath?: string | null;
  revealNonce?: number;
  /**
   * Start a REAL Claude Code session (full MCP/skills config) in the chat
   * column, opened on the clicked note/folder (undefined = vault root).
   */
  onStartSession?: (targetPath?: string) => void;
  /**
   * Start a NEW Walnut Agent (note-agent) chat in the chat column, named after
   * the clicked note/folder — a fresh conversation, deletable from the switcher.
   */
  onStartAgentChat?: (targetPath?: string) => void;
}

/** Cumulative folder prefixes of a vault path: `a/b/c.md` → ['a', 'a/b', 'a/b/c.md']. */
/** One folder's slice of the search results: header + its ranked file rows. */
interface SearchGroup {
  /** Vault-relative parent folder; '' = vault root (rendered header-less). */
  folder: string;
  rows: SearchResult[];
  /** Set when the folder's own NAME matched the query (count comes from the server). */
  nameMatched?: SearchFolderGroup;
}

function ancestorFolderPaths(p: string): string[] {
  const segs = p.split('/');
  const out: string[] = [];
  for (let i = 1; i <= segs.length; i++) out.push(segs.slice(0, i).join('/'));
  return out;
}

/** The words in the search box, kept while another page is open (for the life of the tab). */
let keptSearch = '';

/**
 * memo()'d: NotesPage re-renders on every saveStatus tick while typing
 * (saving→saved→idle). The tree's props are referentially stable across those
 * ticks, so memoization keeps the whole left pane out of that render loop —
 * part of the "page flashes while typing" fix.
 */
export const NotesTreePanel = memo(function NotesTreePanel(props: NotesTreePanelProps) {
  const { selectedPath, filePaths } = props;
  // A note just made has no row yet, so all the list can show of it is that no row is picked. That draws
  // every row again: in the frame of the press it held the new note back, longer the more folders there are.
  const [settledPath, setSettledPath] = useState(selectedPath);
  const shown = selectedPath === null || filePaths.has(selectedPath) ? selectedPath : settledPath;
  useEffect(() => {
    let left = false;
    if (settledPath !== selectedPath) afterPaintOrSoon(() => { if (!left) setSettledPath(selectedPath); });
    return () => { left = true; };
  }, [selectedPath, settledPath]);
  return <NotesTree {...props} selectedPath={shown} />;
});

const NotesTree = memo(function NotesTree({
  tree,
  filePaths,
  selectedPath,
  onSelect,
  onPreviewAttachment,
  onHoverNote,
  onNewNote,
  onCreateFolder,
  onDeleteNote,
  onDeleteFolder,
  onDeleteAttachment,
  onRenameNote,
  onStartRename,
  favoriteNotes,
  onToggleFavorite,
  revealPath,
  revealNonce,
  onStartSession,
  onStartAgentChat,
}: NotesTreePanelProps) {
  // A phone: the bar names the page, so the search joins the head's keys (page-head.css).
  const phone = usePhoneLayout();
  const [searchQuery, setSearchQuery] = useState(keptSearch);
  const [searchResults, setSearchResults] = useState<SearchResult[] | null>(null);
  /** This replica's copy leaves notes out: the server's sentence, above the results. */
  const [searchPartial, setSearchPartial] = useState<string | null>(null);
  /** Why the search has no answer (then its results are empty): said in place of "no notes match". */
  const [searchNoAnswer, setSearchNoAnswer] = useState<NotesNoAnswer | null>(null);
  // Folders whose NAME matched the query — rendered ABOVE the note rows so a
  // query like "dairy" answers with the Dairy/ folder, not 30 date-named notes.
  const [searchFolders, setSearchFolders] = useState<SearchFolderGroup[]>([]);
  // Server-tokenized query words for token-wise title/folder highlighting.
  const [searchTokens, setSearchTokens] = useState<string[]>([]);
  const [expandedFolders, expandedFoldersRef, setExpandedFolders] = useHeldState<Set<string>>(readExpandedFolders);
  /** Folders opened or folded, from the ones open now; an edit that changes none gives them back, and draws nothing. */
  const editExpandedFolders = useLeanCallback((edit: (open: Set<string>) => Set<string>) => { setExpandedFolders(edit(expandedFoldersRef.current)); }, []);
  // New folder's inline name input: the folder it is made in ('' = vault root).
  // A note needs no name first (onNewNote), so only a folder asks for one.
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [newItemName, setNewItemName] = useState('');
  // `folderNote` is set when the right-clicked row is a folder that opens its own
  // note (`X/X.md`, see folder-note.ts): the menu then offers note actions too,
  // since that note has no row of its own to right-click.
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; node: NoteTreeNode; folderNote?: NoteTreeNode } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const confirmingRenameRef = useRef(false);
  const [renameValue, setRenameValue] = useState('');
  // Drag-to-move (#5): the path being dragged + the current drop-target folder
  // ('' = vault root). Backend POST /api/notes-v2/move preserves id + backlinks.
  // draggingPathRef mirrors the state so drag handlers read the source
  // SYNCHRONOUSLY — React state hasn't always flushed by the time dragover/drop
  // fire, which made drops silently no-op / land on the wrong target. State is
  // kept only to drive the dragging/drop-target visual classes.
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const draggingPathRef = useRef<string | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const newItemInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const confirm = useConfirm();
  const alert = useAlert();
  // Locked and hidden notes (docs/reference/locked-notes.md) carry a mark in their row; the list says which.
  const notesList = useNotesListCorpus(true);
  const marks = useMemo(() => protectedNotes(notesList.notes), [notesList]);

  // Reveal-in-tree: expand every ancestor folder of revealPath, then scroll the
  // node into view. Re-fires whenever revealNonce changes (so the locate button
  // works even on the already-selected note). `revealPath` may be a folder
  // (breadcrumb click) or a note (locate button / tab switch).
  useEffect(() => {
    if (!revealPath) return;
    editExpandedFolders((prev) => {
      // Expand all prefixes EXCEPT the leaf itself when it's a FILE (its parent
      // folders must open, but a .md/attachment leaf isn't a folder — adding it
      // would persist junk paths in the expanded set). For a folder target we
      // expand it too so its children show.
      const prefixes = ancestorFolderPaths(revealPath);
      const isFile = /\.[A-Za-z0-9]+$/.test(revealPath);
      const folded = prefixes.filter((p) => !(isFile && p === revealPath) && !prev.has(p));
      return folded.length ? new Set([...prev, ...folded]) : prev; // all open: no draw of every row for it
    });
    // Defer scroll until the newly-expanded rows have rendered.
    const t = setTimeout(() => {
      const esc = (window as unknown as { CSS?: typeof CSS }).CSS?.escape ? CSS.escape(revealPath) : revealPath;
      // A folder note has no row of its own: its folder's row stands in for it.
      const el = (bodyRef.current?.querySelector(`[data-node-path="${esc}"]`)
        ?? (folderOfFolderNote(revealPath) ? bodyRef.current?.querySelector(`[data-folder-note="${esc}"]`) : null)) as HTMLElement | null;
      el?.scrollIntoView({ block: 'nearest' });
    }, 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealPath, revealNonce]);

  // Feature 3: persist the expanded-folders set (+ Recent collapse sentinel) on change.
  useEffect(() => {
    try { localStorage.setItem(LS_EXPANDED_KEY, JSON.stringify([...expandedFolders])); } catch { /* ignore */ }
  }, [expandedFolders]);

  // Feature 4: note paths present in the current tree (skip stale recents).
  const existingNotePaths = useMemo(() => collectNotePaths(tree), [tree]);
  // path → node, so a path-only row (Bookmarks / Recent / search hit) can open
  // the SAME context menu the tree rows do.
  const fileNodeByPath = useMemo(() => collectFileNodes(tree), [tree]);
  /**
   * Bookmarks are pruned server-side when a note is deleted or renamed (the
   * notes routes rewrite `favorites.notes` and the existing `config:changed`
   * carries it). This is the BELT: favorites is config and the tree is disk, so
   * anything that removed a note without going through those routes (an agent's
   * `rm`, a git checkout, a sync) would still leave a row that opens a blank
   * editor whose first keystroke RE-CREATES the file. Same self-healing rule the
   * Recent group already applies.
   *
   * Skipped while the tree is empty: that is the pre-load state, not an empty
   * vault, and filtering against it would blink every bookmark away on mount.
   */
  const liveFavoriteNotes = useMemo(() => {
    if (tree.length === 0) return favoriteNotes;
    return favoriteNotes.filter((p) => existingNotePaths.has(p));
  }, [favoriteNotes, existingNotePaths, tree.length]);
  // Recent group is COLLAPSED iff the sentinel is in the expanded-folders set.
  const recentExpanded = !expandedFolders.has(RECENT_GROUP_KEY);
  // A sentinel key flipped in the expanded-folders set: Recent (collapsed iff present).
  const toggleKey = useLeanCallback((key: string) => {
    editExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const toggleRecent = useCallback(() => toggleKey(RECENT_GROUP_KEY), [toggleKey]);

  // Focus input when creating
  useEffect(() => {
    if (creatingIn !== null && newItemInputRef.current) {
      newItemInputRef.current.focus();
    }
  }, [creatingIn]);

  useEffect(() => {
    if (renaming !== null && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renaming]);

  // Close context menu on click outside
  useEffect(() => {
    if (!contextMenu) return;
    const handler = () => setContextMenu(null);
    window.addEventListener('click', handler);
    return () => window.removeEventListener('click', handler);
  }, [contextMenu]);

  // Clamp the context menu into the viewport. A right-click near the bottom
  // edge rendered the menu's tail (incl. Delete) off-screen and unclickable —
  // measure after render and shift up/left as needed.
  useEffect(() => {
    if (!contextMenu) return;
    const el = contextMenuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const overBottom = rect.bottom - window.innerHeight + 8;
    const overRight = rect.right - window.innerWidth + 8;
    if (overBottom > 0 || overRight > 0) {
      setContextMenu((cm) => {
        if (!cm) return cm;
        const y = overBottom > 0 ? Math.max(8, cm.y - overBottom) : cm.y;
        const x = overRight > 0 ? Math.max(8, cm.x - overRight) : cm.x;
        // Fixed point: a menu taller than the viewport pins at 8 and can't be
        // clamped further — returning the SAME object stops the effect re-firing
        // (else this loops forever on very short windows).
        if (x === cm.x && y === cm.y) return cm;
        return { ...cm, x, y };
      });
    }
  }, [contextMenu]);

  // Cleanup search debounce timer on unmount
  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
      searchAbortRef.current?.abort();
    };
  }, []);

  // Search handler — TWO-STAGE so the list feels instant.
  //
  // Stage 1 (`mode=string`) is pure local SQLite FTS/LIKE/folder matching: ~20-60ms,
  // no embedding, no model. It renders at SEARCH_DEBOUNCE_MS so results appear
  // while you're still typing.
  // Stage 2 (`mode=hybrid`) adds the semantic leg and REPLACES stage 1 when it
  // lands. It's the slower leg (embedding + vector lookup), so it must never gate
  // first paint — that ordering is the whole point.
  //
  // Previous results stay rendered during a refetch (we only set state on
  // response) so typing never collapses the list to a flash of "No results". The
  // seq guard drops out-of-order responses so a slow older query can't overwrite
  // a newer one, and each keystroke aborts the previous stage-2 request so the
  // server isn't doing embedding work for text the user already replaced.
  //
  // While the notes are being indexed both stages are told so at once: the list says it, stage 1 asks
  // again until it has rows (askUntilAnswered), and stage 2 follows it. The same after a failure.
  const searchSeqRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  // A new query's first answer shows the list from the top: the body keeps the
  // tree's scroll position otherwise, so a search opened halfway down the list.
  // The hybrid upgrade of the same query leaves the position alone.
  const toppedSeqRef = useRef(0);
  const topPendingRef = useRef(false);
  // The hit the arrow keys are on, by path: the hybrid answer may reorder or
  // shorten the list, and an index would then point at another note or past the end.
  const [activeHitPath, setActiveHitPath] = useState<string | null>(null);
  // The search box Enter was pressed in before the typed query's first answer: opens its first hit when
  // it lands, for a person still in the box. While the notes are being indexed that can be a minute, and
  // one who left the box is writing by then: the page would turn to another note under their hands.
  const enterPendingRef = useRef<HTMLInputElement | null>(null);
  const landResults = useCallback((seq: number, results: SearchResult[]) => {
    if (toppedSeqRef.current !== seq) {
      toppedSeqRef.current = seq;
      topPendingRef.current = true;
      setActiveHitPath(null);
    }
    setSearchResults(results);
  }, []);
  const handleSearchChange = useCallback((value: string) => {
    keptSearch = value;
    setSearchQuery(value);
    enterPendingRef.current = null;
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;

    if (!value.trim()) {
      searchSeqRef.current++; // invalidate any in-flight search
      setSearchResults(null);
      setSearchNoAnswer(null);
      setSearchFolders([]);
      setSearchTokens([]);
      return;
    }

    const seq = ++searchSeqRef.current;
    searchTimerRef.current = setTimeout(() => {
      const q = value.trim();
      const ac = new AbortController();
      searchAbortRef.current = ac;
      const fresh = () => seq === searchSeqRef.current;

      let landed = false;
      const land = (p: NotesSearchPayload) => {
        if (!fresh()) return;
        landed = true;
        landResults(seq, p.results);
        setSearchFolders(p.folders ?? []);
        setSearchTokens(p.queryTokens ?? []);
        setSearchPartial(p.partial?.message ?? null);
        setSearchNoAnswer(null);
      };
      const showNoAnswer = (why: NotesNoAnswer) => {
        setSearchResults([]);
        setSearchFolders([]);
        setSearchPartial(null);
        setSearchNoAnswer(why);
      };

      // Stage 1 — instant, string-only.
      const words = askUntilAnswered(() => searchNotesHybrid(q, { mode: 'string', signal: ac.signal }), {
        signal: ac.signal,
        onNoAnswer: (why) => {
          if (!fresh() || landed) return;
          // While they are being indexed the query's list has not come yet: Enter waits for it, as for
          // any first answer. A failure is its answer for now.
          if (why !== 'indexing') landResults(seq, []);
          showNoAnswer(why);
        },
      });
      // The full answer may be there already (the build ended between the two first asks): it stays.
      words.then((p) => { if (!landed) land(p); }).catch(() => { /* other words, or closed */ });

      // Stage 2 — semantic upgrade, merged in when it arrives.
      const full = () => searchNotesHybrid(q, { mode: 'hybrid', signal: ac.signal });
      full()
        .catch(() => words.then(full))
        .then(land)
        .catch(() => { /* stage 1 already rendered — a semantic failure is not fatal */ });
    }, SEARCH_DEBOUNCE_MS);
  }, [landResults]);

  // Back on the page: the words left in the box are searched for again.
  useEffect(() => { if (keptSearch) handleSearchChange(keptSearch); }, [handleSearchChange]);

  useLayoutEffect(() => {
    if (!topPendingRef.current || !searchResults) return;
    topPendingRef.current = false;
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [searchResults]);

  const toggleFolder = useCallback((path: string) => {
    editExpandedFolders(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  // Exit search and reveal a folder expanded in the tree — the natural answer
  // to "where do these notes live?". Shared by every folder header in the
  // search results.
  const revealFolderInTree = useCallback((folderPath: string) => {
    handleSearchChange(''); // also drops an answer still on its way
    editExpandedFolders(prev => {
      const next = new Set(prev);
      for (const p of ancestorFolderPaths(folderPath)) next.add(p);
      return next;
    });
    // Defer so the newly-expanded rows exist before we scroll.
    setTimeout(() => {
      bodyRef.current
        ?.querySelector(`[data-node-path="${CSS.escape(folderPath)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }, 60);
  }, [handleSearchChange]);

  // ── Search results grouped by FOLDER, rank-preserving (2026-08-27) ──
  // The flat ranked list reduced the vault's structure to a gray per-row path
  // suffix, but the folder is how the user REMEMBERS a note — so search shows
  // it: clickable folder headers with the matching files nested under them.
  //
  // Grouping is by CONSECUTIVE RUN, not by first appearance: the list keeps
  // strict global rank order and a header is inserted wherever the folder
  // changes between neighbors. A folder holding both a strong and a weak hit
  // therefore appears as two runs — its weak hit can never ride up under the
  // strong one and displace another folder's better match (the user's exact
  // objection to first-appearance grouping).
  // Name-matched folders (query token == folder name) get a flagged first
  // run; ones none of whose notes ranked still render header-only at the end.
  const searchGroups = useMemo<SearchGroup[]>(() => {
    if (!searchResults) return [];
    const order: SearchGroup[] = [];
    for (const r of searchResults) {
      const folder = r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : '';
      const last = order[order.length - 1];
      if (last && last.folder === folder) last.rows.push(r);
      else order.push({ folder, rows: [r] });
    }
    for (const f of searchFolders) {
      const first = order.find(g => g.folder === f.path);
      if (first) first.nameMatched = f;
      else order.push({ folder: f.path, rows: [], nameMatched: f });
    }
    return order;
  }, [searchResults, searchFolders]);
  const searchHits = useMemo(() => searchGroups.flatMap((g) => g.rows), [searchGroups]);

  // A single click previews a hit and keeps the search (query, list, scroll), the
  // way VS Code's search view does; a double click or Enter opens it and closes
  // the search; Escape or the clear button closes it.
  const openHit = useCallback((r: SearchResult, closeSearch: boolean) => {
    // Attachment hits (OCR/PDF text) open in the preview pane —
    // the note loader .md-suffixes the path and 404s on binaries.
    if (r.matchType === 'attachment') onPreviewAttachment(r.path, { findQueries: findQueries({ snippet: r.snippet, query: searchQuery }) });
    else {
      // Jump to the MATCH, not the top of the note: candidates are ordered
      // most-specific first (snippet context window → first mark → heading → raw query).
      onSelect(r.path, {
        scrollToText: jumpNeedles({ snippet: r.snippet, headingMatch: r.headingMatch, query: searchQuery.trim() }),
        // ...and open the find bar on the word, that match chosen.
        findQueries: findQueries({ snippet: r.snippet, query: searchQuery }),
      });
    }
    if (closeSearch) handleSearchChange('');
  }, [onPreviewAttachment, onSelect, searchQuery, handleSearchChange]);

  const handleSearchKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    // A key that ends an IME composition (Enter picking a pinyin candidate, Esc
    // cancelling one) belongs to the composition, never to the search.
    if (isImeKey(e.nativeEvent)) return;
    if (e.key === 'Escape') {
      if (!searchQuery) return;
      // Consumed here: the page's own Escape handlers must not also fire.
      e.preventDefault();
      e.stopPropagation();
      handleSearchChange('');
      return;
    }
    // The list on screen until the typed query's first answer lands is the
    // previous query's: keys act on the list of the query in the box only.
    const listIsCurrent = toppedSeqRef.current === searchSeqRef.current;
    if (e.key === 'Enter') {
      if (!searchQuery.trim()) return;
      e.preventDefault();
      if (!listIsCurrent) { enterPendingRef.current = e.currentTarget; return; }
      const hit = searchHits.find((h) => h.path === activeHitPath) ?? searchHits[0];
      if (hit) openHit(hit, true);
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && listIsCurrent && searchHits.length) {
      e.preventDefault();
      const cur = searchHits.findIndex((h) => h.path === activeHitPath);
      const next = cur === -1
        ? (e.key === 'ArrowDown' ? 0 : searchHits.length - 1)
        : Math.max(0, Math.min(searchHits.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)));
      setActiveHitPath(searchHits[next].path);
      bodyRef.current?.querySelector(`[data-search-idx="${next}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [searchQuery, searchHits, activeHitPath, openHit, handleSearchChange]);

  useEffect(() => {
    const box = enterPendingRef.current;
    if (!box || toppedSeqRef.current !== searchSeqRef.current) return;
    enterPendingRef.current = null;
    // A box that went out of sight (its page or pane hidden) may have lost the focus with no blur.
    if (document.activeElement !== box) return;
    if (searchHits[0]) openHit(searchHits[0], true);
  }, [searchHits, openHit]);

  const handleNewItem = useCallback((parentPath: string | null, type: 'file' | 'folder') => {
    // Expand parent folder, so the new note or the folder name input shows inside it.
    if (parentPath) {
      editExpandedFolders(prev => new Set(prev).add(parentPath));
    }
    if (type === 'file') {
      setCreatingIn(null);
      void onNewNote(parentPath ?? '');
      return;
    }
    setCreatingIn(parentPath ?? '');
    setNewItemName('');
  }, [onNewNote]);

  const handleConfirmNewItem = useCallback(async () => {
    const name = newItemName.trim();
    if (!name) { setCreatingIn(null); return; }

    const parentPath = creatingIn || '';
    const fullPath = parentPath ? `${parentPath}/${name}` : name;

    try {
      await onCreateFolder(fullPath);
    } catch { /* silently fail, tree will refresh */ }
    setCreatingIn(null);
    setNewItemName('');
  }, [newItemName, creatingIn, onCreateFolder]);

  const handleContextMenu = useCallback((e: React.MouseEvent, node: NoteTreeNode, folderNote?: NoteTreeNode) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, node, ...(folderNote ? { folderNote } : {}) });
  }, []);

  /**
   * Right-click on a row that only knows a PATH: the Bookmarks group, the Recent
   * group, and search hits. Without this they fell through to the BROWSER's own
   * menu (Look Up / Translate / Services in the Mac app) — the whole tree offers
   * Walnut's menu, so these must too. The real node is preferred so the menu
   * shows note-vs-attachment actions; a synthesized one keeps a row whose file
   * left the tree from regressing to the native menu.
   */
  const handlePathContextMenu = useCallback((e: React.MouseEvent, p: string) => {
    const node: NoteTreeNode = fileNodeByPath.get(p) ?? {
      name: p.split('/').pop() ?? p,
      path: p,
      type: 'file',
      kind: p.toLowerCase().endsWith('.md') ? 'note' : 'attachment',
    };
    handleContextMenu(e, node);
  }, [fileNodeByPath, handleContextMenu]);

  /**
   * Drop rows for files that no longer exist from the SEARCH results. The result
   * list is a private copy that no write invalidated, so deleting from a search
   * row left the row behind — and clicking it opened a blank editor whose first
   * keystroke wrote the file back (a 404 read is how a new note starts).
   * `prefix` covers a folder delete in one pass.
   */
  const dropFromSearchResults = useCallback((gone: { path?: string; prefix?: string }) => {
    const isGone = (p: string) =>
      (gone.path !== undefined && p === gone.path)
      || (gone.prefix !== undefined && p.startsWith(gone.prefix));
    setSearchResults((prev) => (prev ? prev.filter((r) => !isGone(r.path)) : prev));
    setSearchFolders((prev) => prev.filter((f) => !isGone(f.path) && !isGone(`${f.path}/`)));
  }, []);

  const handleStartRename = useCallback((node: NoteTreeNode) => {
    // The inline rename input lives in the TREE body, which search results
    // replace — so Rename from a search row used to arm a state nothing rendered
    // (a dead menu item). Leave search first and reveal the row in the tree, so
    // the input the user is waiting for is actually on screen.
    if (searchResults) {
      handleSearchChange(''); // also drops an answer still on its way
      const folder = node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : '';
      if (folder) {
        editExpandedFolders((prev) => {
          const next = new Set(prev);
          for (const f of ancestorFolderPaths(folder)) next.add(f);
          return next;
        });
      }
    }
    // From here the name is the user's: the note stops following its title, so it is
    // not renamed under the open rename box.
    onStartRename?.(node.path);
    setRenaming(node.path);
    setRenameValue(node.name.replace(/\.md$/, ''));
    setContextMenu(null);
  }, [searchResults, handleSearchChange, onStartRename]);

  const handleConfirmRename = useCallback(async () => {
    if (!renaming || !renameValue.trim()) { setRenaming(null); return; }

    const dir = renaming.includes('/') ? renaming.substring(0, renaming.lastIndexOf('/')) : '';
    const oldName = renaming;
    const newName = renameValue.trim();
    const newPath = dir ? `${dir}/${newName}.md` : `${newName}.md`;

    // Enter sent it, and a click elsewhere blurs the box while the move is out: one rename, not two.
    if (confirmingRenameRef.current) return;
    confirmingRenameRef.current = true;
    try {
      if (newPath !== oldName) await onRenameNote(oldName, newPath);
      setRenaming(null);
    } finally {
      confirmingRenameRef.current = false;
    }
  }, [renaming, renameValue, onRenameNote]);

  // `node` is the menu's own node, or a folder-note row's note ("Delete note").
  const handleDeleteNode = useCallback(async (node: NoteTreeNode) => {
    setContextMenu(null);

    if (node.type === 'folder') {
      // Recursive delete — spell out exactly how much is going away.
      const files = treeFilePaths(node.children ?? []);
      const notes = collectNotePaths(node.children ?? []);
      const attachments = files.size - notes.size;
      const parts = [
        notes.size ? `${notes.size} ${notes.size === 1 ? 'note' : 'notes'}` : '',
        attachments ? `${attachments} ${attachments === 1 ? 'attachment' : 'attachments'}` : '',
      ].filter(Boolean).join(' and ');
      const ok = await confirm({
        title: `Delete folder “${node.name}”?`,
        message: parts
          ? `This permanently deletes the folder and everything inside it (${parts}). This cannot be undone.`
          : 'This permanently deletes the folder and everything inside it. This cannot be undone.',
        confirmLabel: 'Delete folder',
        danger: true,
      });
      if (!ok) return;
      try {
        await onDeleteFolder(node.path);
        dropFromSearchResults({ path: node.path, prefix: `${node.path}/` });
      } catch (e) {
        await alert({ title: 'Delete failed', message: e instanceof Error ? e.message : 'Could not delete the folder.' });
      }
      return;
    }

    if (!(await confirm({ title: `Delete “${node.name}”?`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      if (node.kind === 'attachment') await onDeleteAttachment(node.path);
      else await onDeleteNote(node.path);
      // The tree refetches itself; the search results are a private copy that
      // nothing else invalidates (see dropFromSearchResults).
      dropFromSearchResults({ path: node.path });
    } catch (e) {
      await alert({ title: 'Delete failed', message: e instanceof Error ? e.message : 'Could not delete the file.' });
    }
  }, [onDeleteNote, onDeleteFolder, onDeleteAttachment, confirm, alert, dropFromSearchResults]);

  // Local-machine actions (context menu): Finder / default app / VS Code /
  // Copy path. Failures (cloud mode 400, clipboard denial) surface via alert —
  // a swallowed rejection reads as "the menu item did nothing".
  const handleReveal = useCallback((p: string, mode: 'finder' | 'app' | 'vscode') => {
    setContextMenu(null);
    revealNote(p, mode).catch(() => {
      void alert({ title: 'Not available', message: 'Opening local files only works on the local console.' });
    });
  }, [alert]);

  // Copy path: the text is only known AFTER a network round-trip, which is
  // exactly the case a plain navigator.clipboard.writeText cannot survive —
  // Safari/WKWebView (the Mac app) voids the click's user-activation while the
  // resolve is in flight and rejects the write ("Copy failed" on every use).
  // copyTextDeferred hands the clipboard a promise minted INSIDE the gesture and
  // falls back to the app's NSPasteboard bridge / execCommand, so it must be
  // called synchronously here — never awaited first.
  const handleCopyPath = useCallback((p: string) => {
    setContextMenu(null);
    copyTextDeferred(revealNote(p, 'path')).then(
      (result) => {
        if (result !== 'failed') return;
        void alert({ title: 'Copy failed', message: 'Could not copy the path to the clipboard.' });
      },
      () => {
        // The resolve itself failed (cloud mode 400s, file gone).
        void alert({ title: 'Copy failed', message: 'Could not resolve the file path on this machine.' });
      },
    );
  }, [alert]);

  // ── Drag-to-move (#5) ──
  // The dragged source is held in a ref (read synchronously by dragover/drop)
  // AND state (drives visuals). Drop targets are resolved from the DOM via the
  // nearest `[data-drop-folder]` ancestor of the event target, NOT from
  // per-row handlers — so a drop anywhere inside an EXPANDED folder (its child
  // rows / blank child area) resolves to THAT folder instead of bubbling up to
  // the root drop zone (the old bug that sent files to the vault root).
  const handleDragStart = useCallback((e: React.DragEvent, path: string) => {
    e.stopPropagation();
    draggingPathRef.current = path;
    setDraggingPath(path);
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', path); } catch { /* some browsers restrict */ }
  }, []);

  const handleDragEnd = useCallback(() => {
    draggingPathRef.current = null;
    setDraggingPath(null);
    setDropTarget(null);
  }, []);

  // True if moving `src` into `destFolder` is a no-op or illegal: same dir,
  // onto itself, or into its own subtree (folder dragged into a descendant).
  const isInvalidDrop = useCallback((src: string | null, destFolder: string): boolean => {
    if (src == null) return true;
    const srcDir = src.includes('/') ? src.slice(0, src.lastIndexOf('/')) : '';
    if (srcDir === destFolder) return true;                 // same dir — no-op
    if (destFolder === src) return true;                    // onto itself
    if (destFolder.startsWith(src + '/')) return true;      // into own descendant
    return false;
  }, []);

  // Resolve the drop FOLDER for a drag event from the DOM: walk up from the
  // event target to the nearest element carrying `data-drop-folder`. Returns
  // '' (vault root) when none is found (the blank tree body). This single
  // resolver is the whole fix for "drops land on root / no indicator on open
  // folders" — the innermost folder wins, children included.
  const resolveDropFolder = useCallback((e: React.DragEvent): string => {
    const start = e.target as HTMLElement | null;
    const host = (start?.closest?.('[data-drop-folder]') as HTMLElement | null) ?? null;
    return host?.getAttribute('data-drop-folder') ?? '';
  }, []);

  const handleTreeDragOver = useCallback((e: React.DragEvent) => {
    const src = draggingPathRef.current;
    if (src == null) return;
    e.preventDefault();
    const dest = resolveDropFolder(e);
    e.dataTransfer.dropEffect = isInvalidDrop(src, dest) ? 'none' : 'move';
    // Highlight the resolved folder ('' = root). Only update when it actually
    // changes so moving the cursor within one folder doesn't thrash the class.
    setDropTarget((prev) => (prev === dest ? prev : dest));
  }, [resolveDropFolder, isInvalidDrop]);

  const performMove = useCallback(async (src: string, destFolder: string) => {
    const base = src.split('/').pop() as string;
    const to = destFolder ? `${destFolder}/${base}` : base;
    if (to === src) return;
    // Guard a name collision before hitting the backend (move endpoint 4xx's on
    // an existing destination, which would otherwise fail silently). Attachments
    // collide too, so check ALL files, not just notes.
    if (filePaths.has(to)) {
      await alert({ title: 'Already exists', message: `A file named “${base}” already exists in that folder.` });
      return;
    }
    try {
      // → NotesPage.handleRenameNote → moveNote (preserves id/backlinks)
      await onRenameNote(src, to);
    } catch (e) {
      // Surface the failure — a silently-swallowed rejection made failed drags
      // look like the drop just didn't register (user-reported confusion).
      await alert({ title: 'Move failed', message: e instanceof Error ? e.message : 'Could not move the file.' });
    }
  }, [onRenameNote, filePaths, alert]);

  // Single drop handler for the whole tree (delegated). Resolves the target
  // folder from the DOM so it's correct regardless of which row/area received
  // the event.
  const handleTreeDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const src = draggingPathRef.current;
    const dest = resolveDropFolder(e);
    draggingPathRef.current = null;
    setDraggingPath(null);
    setDropTarget(null);
    if (src == null || isInvalidDrop(src, dest)) return;
    void performMove(src, dest);
  }, [resolveDropFolder, isInvalidDrop, performMove]);

  // Render tree node recursively
  const renderNode = (node: NoteTreeNode, depth: number = 0) => {
    const isExpanded = expandedFolders.has(node.path);
    const isSelected = selectedPath === node.path;
    const isRenaming = renaming === node.path;

    if (node.type === 'folder') {
      // `data-drop-folder` on the WRAPPER (row + children) is what makes a drop
      // anywhere inside this folder — including its expanded child area —
      // resolve to THIS folder via resolveDropFolder, instead of bubbling to the
      // root drop zone. The highlight is driven by dropTarget matching this path.
      const isDropTarget = dropTarget === node.path && !isInvalidDrop(draggingPath, node.path);
      // Folder note (`X/X.md`, see folder-note.ts): the folder row opens it and
      // the note is not listed again below. The chevron alone folds/unfolds.
      const folderNote = folderNoteOf(node);
      const children = visibleFolderChildren(node, folderNote);
      const isFolderNoteSelected = !!folderNote && selectedPath === folderNote.path;
      const isFiles = isAttachmentFolder(node);
      const isRenamingFolderNote = !!folderNote && renaming === folderNote.path;
      return (
        <div key={node.path} data-drop-folder={node.path} className={isDropTarget ? 'notes-tree-folder-drop' : undefined}>
          <div
            className={`notes-tree-item notes-tree-folder depth-${depth}${folderNote ? ' notes-tree-folder-note' : ''}${isFiles ? ' notes-tree-attachments' : ''}${isFolderNoteSelected ? ' selected' : ''}${isDropTarget ? ' notes-tree-drop-target' : ''}`}
            data-node-path={node.path}
            data-folder-note={folderNote?.path}
            title={folderNote ? `Open ${node.name}` : isFiles ? 'Images and files of the notes in this folder (_attachment)' : undefined}
            onClick={(e) => {
              if (isRenamingFolderNote) return;
              const action = folderRowClickAction(folderNote, isExpanded);
              if (action.open) onSelect(action.open, { newTab: e.metaKey || e.ctrlKey });
              if (action.expand === 'toggle') toggleFolder(node.path);
              else if (action.expand === 'expand') editExpandedFolders((prev) => new Set(prev).add(node.path));
            }}
            onMouseEnter={folderNote && onHoverNote ? () => onHoverNote(folderNote.path) : undefined}
            onContextMenu={(e) => handleContextMenu(e, node, folderNote ?? undefined)}
            style={{ paddingLeft: `${12 + depth * 16}px` }}
          >
            <span
              className={`notes-tree-arrow ${isExpanded ? 'expanded' : ''}${folderNote && children.length === 0 ? ' notes-tree-arrow-empty' : ''}`}
              // On a folder-note row the name opens the note, so the chevron is
              // the only fold control; on a plain folder the click bubbles to the
              // row's toggle exactly as before.
              onClick={folderNote ? (e) => { e.stopPropagation(); toggleFolder(node.path); } : undefined}
              aria-label={folderNote ? (isExpanded ? `Collapse ${node.name}` : `Expand ${node.name}`) : undefined}
            >
              <DisclosureChevron open={isExpanded} />
            </span>
            {folderNote ? <FolderNoteIcon /> : <FolderIcon />}
            {isRenamingFolderNote ? (
              <MicInput fieldClassName="mic-field-grow mic-field-compact" data-no-draft="rename"
                ref={renameInputRef}
                className="notes-tree-inline-input"
                value={renameValue}
                setText={setRenameValue}
                onKeyDown={e => {
                  if (e.key === 'Enter') handleConfirmRename();
                  if (e.key === 'Escape') setRenaming(null);
                }}
                onBlur={handleConfirmRename}
                onClick={e => e.stopPropagation()}
              />
            ) : (
              <span className="notes-tree-name wn-title">{isFiles ? 'Attachments' : node.name}</span>
            )}
          </div>
          {isExpanded && node.children && (
            <div className="notes-tree-children">
              {creatingIn === node.path && renderNewItemInput(depth + 1)}
              {children.map(child => renderNode(child, depth + 1))}
            </div>
          )}
        </div>
      );
    }

    // Attachments (image/pdf): preview on click, keep the extension in the label,
    // distinct icon, and no inline markdown-rename input.
    const isAttachment = node.kind === 'attachment';
    if (isAttachment) {
      return (
        <div
          key={node.path}
          className={`notes-tree-item notes-tree-file notes-tree-attachment depth-${depth} ${isSelected ? 'selected' : ''}${draggingPath === node.path ? ' notes-tree-dragging' : ''}`}
          data-node-path={node.path}
          draggable
          onDragStart={(e) => handleDragStart(e, node.path)}
          onDragEnd={handleDragEnd}
          onClick={() => onPreviewAttachment(node.path)}
          onContextMenu={(e) => handleContextMenu(e, node)}
          style={{ paddingLeft: `${12 + depth * 16}px` }}
        >
          <AttachmentIcon name={node.name} />
          <span className="notes-tree-name wn-title">{node.name}</span>
        </div>
      );
    }

    return (
      <div
        key={node.path}
        className={`notes-tree-item notes-tree-file depth-${depth} ${isSelected ? 'selected' : ''}${draggingPath === node.path ? ' notes-tree-dragging' : ''}`}
        data-node-path={node.path}
        draggable={!isRenaming}
        onDragStart={(e) => handleDragStart(e, node.path)}
        onDragEnd={handleDragEnd}
        // ⌘/Ctrl-click opens in a NEW tab (Obsidian/browser convention).
        onClick={(e) => !isRenaming && onSelect(node.path, { newTab: e.metaKey || e.ctrlKey })}
        onMouseEnter={onHoverNote ? () => onHoverNote(node.path) : undefined}
        onContextMenu={(e) => handleContextMenu(e, node)}
        style={{ paddingLeft: `${12 + depth * 16}px` }}
      >
        <FileIcon />
        {isRenaming ? (
          <MicInput fieldClassName="mic-field-grow mic-field-compact" data-no-draft="rename"
            ref={renameInputRef}
            className="notes-tree-inline-input"
            value={renameValue}
            setText={setRenameValue}
            onKeyDown={e => {
              if (e.key === 'Enter') handleConfirmRename();
              if (e.key === 'Escape') setRenaming(null);
            }}
            onBlur={handleConfirmRename}
            onClick={e => e.stopPropagation()}
          />
        ) : (
          <span className="notes-tree-name wn-title">{node.name.replace(/\.md$/, '')}</span>
        )}
        {!isRenaming && markOf(marks, node.path)}
      </div>
    );
  };

  const renderNewItemInput = (depth: number) => (
    <div
      className={`notes-tree-item notes-tree-new-item depth-${depth}`}
      style={{ paddingLeft: `${12 + depth * 16}px` }}
    >
      <FolderIcon />
      <MicInput fieldClassName="mic-field-grow mic-field-compact" data-no-draft="rename"
        ref={newItemInputRef}
        className="notes-tree-inline-input"
        placeholder="folder name"
        value={newItemName}
        setText={setNewItemName}
        onKeyDown={e => {
          if (e.key === 'Enter') handleConfirmNewItem();
          if (e.key === 'Escape') setCreatingIn(null);
        }}
        onBlur={handleConfirmNewItem}
      />
    </div>
  );

  const notesSearch = (
    <SearchField data-no-draft="search"
      type="text"
      placeholder="Search notes…"
      value={searchQuery}
      setText={handleSearchChange}
      onKeyDown={handleSearchKeyDown}
      onBlur={() => { enterPendingRef.current = null; }}
      className="notes-search-input"
      aria-label="Search notes"
      onClear={() => handleSearchChange('')}
      clearLabel="Clear search (Esc)"
      clearClassName="notes-search-clear"
    />
  );
  return (
    <div className="notes-tree-panel">
      {/* On a phone the bar names the page, so the head is the page's search row: the search joins
          the two keys there instead of sitting under a row of their own (page-head.css,
          .page-search-row). */}
      <div className={`notes-tree-header pane-head is-lined${phone ? ' page-search-row' : ''}`} data-fit-header="">
        <h3 className="pane-title page-name" data-fit-title="">Notes</h3>
        {phone && notesSearch}
        <div className="notes-tree-actions" data-fit-actions="">
          <button
            className="btn btn-icon btn-sm btn-ghost notes-tree-action-btn"
            onClick={() => handleNewItem(null, 'file')}
            title="New note"
            aria-label="New note"
          >
            <PlusFileIcon />
          </button>
          <button
            className="btn btn-icon btn-sm btn-ghost notes-tree-action-btn"
            onClick={() => handleNewItem(null, 'folder')}
            title="New folder"
            aria-label="New folder"
          >
            <PlusFolderIcon />
          </button>
        </div>
      </div>

      {!phone && <div className="notes-tree-search">{notesSearch}</div>}

      {/* Bookmarks group (§2.6) — collapsible, at the TOP of the tree. Hidden while
          searching (search owns the body) and when there are no favorited notes. */}
      {!searchResults && (
        <NotesBookmarksGroup
          favoriteNotes={liveFavoriteNotes}
          selectedPath={selectedPath}
          onSelect={onSelect}
          onToggleFavorite={onToggleFavorite}
          onContextMenu={handlePathContextMenu}
          marks={marks}
        />
      )}

      {/* Recent group (Feature 4) — collapsible, directly UNDER Bookmarks. Reads the
          shared Cmd+K recents store; hidden while searching and when empty. */}
      {!searchResults && (
        <NotesRecentGroup
          existingPaths={existingNotePaths}
          selectedPath={selectedPath}
          onSelect={onSelect}
          expanded={recentExpanded}
          onToggle={toggleRecent}
          onContextMenu={handlePathContextMenu}
          marks={marks}
        />
      )}

      <div
        className={`notes-tree-body${dropTarget === '' && draggingPath && !isInvalidDrop(draggingPath, '') ? ' notes-tree-drop-root' : ''}`}
        ref={bodyRef}
        // ONE delegated drag surface for the whole tree. resolveDropFolder walks
        // up from the event target to the nearest [data-drop-folder]; a drop in
        // blank space (no such ancestor) resolves to '' = vault root. This is why
        // dropping inside an expanded folder no longer falls through to root.
        onDragOver={handleTreeDragOver}
        onDrop={handleTreeDrop}
      >
        {searchResults ? (
          <div className="notes-search-results">
            {searchPartial && <div className="notes-search-partial" data-testid="notes-search-partial">{searchPartial}</div>}
            {searchGroups.length === 0 ? (
              searchNoAnswer
                ? <NotesNoAnswerRow why={searchNoAnswer} />
                : <EmptyState size="row" title="No notes match this search" />
            ) : (
              searchGroups.map((g, gi) => (
                // Index-keyed: run-grouping can legitimately repeat a folder.
                <div key={`group:${gi}:${g.folder || '/'}`} className="notes-search-group">
                  {/* Folder header — clicking exits search and reveals the folder
                      in the tree. Root-level hits render header-less. */}
                  {g.folder !== '' && (
                    <div
                      className="notes-tree-item notes-tree-folder notes-search-folder"
                      onContextMenu={(e) => handleContextMenu(e, { name: g.folder.split('/').pop() ?? g.folder, path: g.folder, type: 'folder' })}
                      onClick={() => revealFolderInTree(g.folder)}
                      title={g.folder}
                    >
                      <FolderIcon />
                      <span className="notes-tree-name wn-title">
                        <HighlightedTitle text={g.folder} query={searchQuery} tokens={searchTokens} />
                      </span>
                      {g.nameMatched && (
                        <span className="notes-search-folder-count">{g.nameMatched.noteCount}</span>
                      )}
                    </div>
                  )}
                  {g.rows.map(r => {
                    const hitIdx = searchHits.indexOf(r);
                    // The snippet earns its row only when it shows the MATCHED
                    // QUOTE or real body context. When it merely repeats the
                    // title (a body that opens with its own H1 — makeSnippet
                    // windows from the start when the match sits there), the
                    // highlighted title already carries the information.
                    const label = noteHitLabel(r);
                    const rowTitle = label.title ?? label.name;
                    const snippetPlain = (r.snippet || '').replace(/<\/?mark>/g, '').replace(/^[#\s.]+/, '').trim();
                    const snippetIsTitleEcho = !!snippetPlain
                      && snippetPlain.toLowerCase().startsWith(rowTitle.toLowerCase().slice(0, 60));
                    return (
                    <div
                      key={r.path}
                      data-search-idx={hitIdx}
                      className={`notes-tree-item notes-tree-file notes-search-result wn-pick-row${g.folder ? ' notes-search-result-nested' : ''} ${selectedPath === r.path ? 'selected' : ''}`}
                      data-active={r.path === activeHitPath ? 'true' : undefined}
                      onContextMenu={(e) => handlePathContextMenu(e, r.path)}
                      onClick={() => openHit(r, false)}
                      onDoubleClick={() => openHit(r, true)}
                    >
                      <FileIcon />
                      <div className="notes-search-result-content">
                        {/* The file name leads, as in the tree and the tabs; the folder is
                            the group header above. Server highlights snippets only — names
                            and titles get a client-side token-wise mark. */}
                        <span className="notes-tree-name notes-search-file-name wn-title" title={r.path}>
                          <HighlightedTitle text={label.name} query={searchQuery} tokens={searchTokens} />
                        </span>
                        {markOf(marks, r.path)}
                        {label.title && (
                          <span className="notes-search-note-title wn-title">
                            <HighlightedTitle text={label.title} query={searchQuery} tokens={searchTokens} />
                          </span>
                        )}
                        {!snippetIsTitleEcho && (
                          <span className="notes-search-snippet">
                            {/* Snippet carries literal <mark> tags from the server — render real marks, never raw HTML. */}
                            <HighlightedText text={r.snippet} />
                          </span>
                        )}
                      </div>
                    </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        ) : (
          <>
            {creatingIn === '' && renderNewItemInput(0)}
            {tree.length === 0 ? (
              <EmptyState size="section" title="No notes yet" hint="Click + to create one." />
            ) : (
              tree.map(node => renderNode(node, 0))
            )}
          </>
        )}
      </div>

      {/* Context menu */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="notes-context-menu wn-overlay wn-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          {/* A folder-note row stands for two things: its note first (it has no
              row of its own), then the folder. Labels say which one they act on. */}
          {contextMenu.folderNote && (() => {
            const fn = contextMenu.folderNote;
            return (
              <>
                <button className="wn-menu-row" onClick={() => { setContextMenu(null); onSelect(fn.path, { newTab: true }); }}>
                  Open in new tab
                </button>
                <button className="wn-menu-row" onClick={() => { setContextMenu(null); onToggleFavorite(fn.path); }}>
                  {favoriteNotes.includes(fn.path) ? 'Remove bookmark' : 'Bookmark'}
                </button>
                <button className="wn-menu-row" onClick={() => handleStartRename(fn)}>Rename note</button>
                {/* Its Delete note waits in the danger section at the foot (standard.md, Big menus). */}
                <div className="notes-context-menu-divider" />
              </>
            );
          })()}
          {contextMenu.node.type === 'folder' && (
            <>
              <button className="wn-menu-row" onClick={() => { handleNewItem(contextMenu.node.path, 'file'); setContextMenu(null); }}>
                New note
              </button>
              <button className="wn-menu-row" onClick={() => { handleNewItem(contextMenu.node.path, 'folder'); setContextMenu(null); }}>
                New folder
              </button>
            </>
          )}
          {/* Notes get Open-in-new-tab + bookmark toggle + Rename. Rename stays
              note-only because the rename route speaks the .md-suffix convention,
              which binary files don't; Delete has dedicated routes per node type. */}
          {contextMenu.node.type === 'file' && contextMenu.node.kind !== 'attachment' && (
            <>
              <button className="wn-menu-row" onClick={() => { const p = contextMenu.node.path; setContextMenu(null); onSelect(p, { newTab: true }); }}>
                Open in new tab
              </button>
              <button className="wn-menu-row" onClick={() => { const p = contextMenu.node.path; setContextMenu(null); onToggleFavorite(p); }}>
                {favoriteNotes.includes(contextMenu.node.path) ? 'Remove bookmark' : 'Bookmark'}
              </button>
              <button className="wn-menu-row" onClick={() => handleStartRename(contextMenu.node)}>Rename</button>
            </>
          )}
          {/* Attachments (docx/xlsx/pdf/…): open with the OS default app (Word/Excel). */}
          {contextMenu.node.kind === 'attachment' && (
            <button className="wn-menu-row" onClick={() => handleReveal(contextMenu.node.path, 'app')}>Open in default app</button>
          )}
          {/* Chat-column launchers (a fresh Walnut Agent conversation, or a real Claude Code session),
              opened on this note/folder as named entries in the pane's switcher. Never on a locked
              or hidden note: no agent is opened on one (docs/reference/locked-notes.md). */}
          {onStartAgentChat && contextMenu.node.kind !== 'attachment' && !marks.has(contextMenu.node.path) && (
            <button className="wn-menu-row" onClick={() => { const p = contextMenu.node.path; setContextMenu(null); onStartAgentChat(p); }}>
              New Note Agent chat
            </button>
          )}
          {onStartSession && contextMenu.node.kind !== 'attachment' && !marks.has(contextMenu.node.path) && (
            <button className="wn-menu-row" onClick={() => { const p = contextMenu.node.path; setContextMenu(null); onStartSession(p); }}>
              Start Claude Code session
            </button>
          )}
          {/* Local-machine actions — every node type (file, folder, attachment). */}
          <button className="wn-menu-row" onClick={() => handleReveal(contextMenu.node.path, 'finder')}>Reveal in Finder</button>
          <button className="wn-menu-row" onClick={() => handleCopyPath(contextMenu.node.path)}>Copy path</button>
          <button className="wn-menu-row" onClick={() => handleReveal(contextMenu.node.path, 'vscode')}>Open in VS Code</button>
          {/* The danger section, last and alone under one rule (standard.md, Big menus): the folder
              note's Delete note, then Delete for every node type. Notes/attachments get a plain
              confirm; folders a recursive-delete confirm with the contained note/attachment count. */}
          <div className="notes-context-menu-divider" />
          {contextMenu.folderNote && (
            <button className="wn-menu-row danger" onClick={() => void handleDeleteNode(contextMenu.folderNote!)}>Delete note</button>
          )}
          <button className="wn-menu-row danger" onClick={() => void handleDeleteNode(contextMenu.node)}>
            {contextMenu.node.type === 'folder' ? 'Delete folder' : 'Delete'}
          </button>
        </div>
      )}
    </div>
  );
});

// ─── Inline SVG Icons ────────────────────────────────────────────────────

function FolderIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" className="notes-tree-icon">
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </svg>
  );
}

/**
 * A folder that opens its own note (folder note): the folder outline with two
 * text lines inside, the quiet cue that clicking the name opens a page.
 */
function FolderNoteIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" className="notes-tree-icon notes-tree-icon-folder-note" aria-hidden="true">
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
      <line x1="7" y1="12" x2="17" y2="12" strokeWidth="1.6" />
      <line x1="7" y1="16" x2="13" y2="16" strokeWidth="1.6" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" className="notes-tree-icon">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  );
}

/** Icon for an attachment node — image glyph for pictures, document glyph for PDF/Office. */
function AttachmentIcon({ name }: { name: string }) {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'pdf') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" className="notes-tree-icon notes-tree-icon-attachment">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <path d="M9 15h1.5a1.5 1.5 0 0 0 0-3H9v4M14 12v4M14 12h2M14 14h1.5" strokeWidth="1.4" />
      </svg>
    );
  }
  if (['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt'].includes(ext)) {
    // Office document glyph — file outline with text lines.
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" className="notes-tree-icon notes-tree-icon-attachment">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="8" y1="13" x2="16" y2="13" strokeWidth="1.4" />
        <line x1="8" y1="17" x2="13" y2="17" strokeWidth="1.4" />
      </svg>
    );
  }
  // Image glyph (png/jpg/jpeg/gif/webp).
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" className="notes-tree-icon notes-tree-icon-attachment">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <polyline points="21 15 16 10 5 21" />
    </svg>
  );
}

function PlusFileIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="12" y1="18" x2="12" y2="12" />
      <line x1="9" y1="15" x2="15" y2="15" />
    </svg>
  );
}

function PlusFolderIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
      <line x1="12" y1="11" x2="12" y2="17" />
      <line x1="9" y1="14" x2="15" y2="14" />
    </svg>
  );
}
