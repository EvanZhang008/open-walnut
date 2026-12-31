/**
 * SessionFileExplorer — VS Code-style two-pane file browser for a session.
 *
 * Left:  multi-root, lazy-loaded, in-place expandable directory tree.
 *        Roots = the session cwd (expanded by default) + every git repo the
 *        session changed files in (collapsed quick-access sections, like the
 *        Changed tab's repo groups). Local + remote (daemon) via /api/files/list.
 * Right: inline file content preview (FileContentView, syntax-highlight + line numbers).
 *
 * The toolbar path field fuzzy-matches recent folders (same scorer as the "@"
 * mention picker) — type a fragment, pick a suggestion, jump there.
 *
 * Expanded-dir state persists in localStorage, keyed per host + resolved root.
 *
 * Every listing is stale-while-revalidate over `cache/dirlist-idb`: the last
 * known rows paint immediately (a remote listing is an SSH-tunnel round trip, and
 * the tree used to render a bare `Loading…` until the first one landed), and the
 * network fetch always still runs and overwrites them.
 */
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { timeAgo } from '@/utils/time';
import { usePhoneLayerWithBar } from './phone-session-layer';
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { useDragGesture } from '@/hooks/useDragGesture';
import { fetchDirList, fetchDirListMany, downloadFileUrl, fetchReferences, isHostReconnectingListing, isComingBackCode, isWalnutUnreachable, type DirEntry, type DirListResponse, type ReferencesResponse } from '@/api/files';
import { useHostDisplayLabel } from '@/hooks/useHostDisplayLabel';
import { visibleInterval } from '@/utils/page-visibility';
import { fetchSessionChangedPaths } from '@/api/session-changes';
import { useFileContentPrefetch } from '@/hooks/useFileContentPrefetch';
import { useDirectoryRefresh } from '@/hooks/useDirectoryRefresh';
import { useEvent } from '@/hooks/useWebSocket';
import { applyDirectoryListings, removedDirectoryPaths, visibleDirectoryPaths } from './directory-refresh';
import { FileContentView } from '@/components/common/FileContentView';
import { ReferencePanel } from '@/components/common/ReferencePanel';
import { FileTreeContextMenu, type FileTreeContextTarget } from './FileTreeContextMenu';
import { FileTreeEditRow } from './FileTreeEditRow';
import { useFileTreeMutations, judgeRestoredSelection } from './useFileTreeMutations';
import { parentPath, revealAncestors } from './reveal-ancestors';
import {
  ICON_REFRESH, ICON_CLOSE, ICON_PANEL_LEFT, ICON_PANEL_LEFT_FILLED, ICON_ARROW_UP, ICON_EYE, ICON_CHEVRON_RIGHT, ICON_CHEVRON_LEFT, ICON_FOLDER, ICON_FILE, ICON_STATE_DOT
} from '@/components/common/Icons';
import { DisclosureChevron } from '@/components/controls';
import type { ContextMenuItem } from '@/components/common/ContextMenu';
import { formatSize } from '@/utils/format';
import { getRecentFolders, fuzzyMatchRecents, type RecentFolder } from '@/utils/recentFolders';
import {
  loadSelectedFile, saveSelectedFile,
  loadFileHistory, saveFileHistory, pushFileHistory, removeFromFileHistory,
  stampFileHistoryLine,
  type FileHistory,
} from '@/utils/file-view-state';
import { vaultRelativeNotePath } from '@/utils/notes-link';
import { useFileDraftPaths } from '@/utils/file-drafts';
import {
  getCachedDirList, getCachedDirListsBulk, setCachedDirList, deleteCachedDirListsUnder,
} from '@/cache/dirlist-idb';
import { useRevealFile } from '@/hooks/useRevealFile';
import { openPopout } from '@/popout/openPopout';
import { log } from '@/utils/log';
import { folderNameIn, homeFolderWords, HOME_FOLDER_LABEL, knownHomeOf, pathCrumbs, rememberHostHome, tildePath, untildePath } from '@/utils/home-folder';
import '@/styles/header-fit.css';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useKeyedLineClose, useLineClose } from '@/utils/notice-dismiss';
import { frameLater } from '@/utils/frame-later';
import '@/styles/pick-and-nav.css';

interface SessionFileExplorerProps {
  cwd?: string;
  host?: string;
  /** Session id — enables the changed-repo quick-access root sections. */
  sessionId?: string;
  /** Line to highlight/scroll-to in the initially-selected file's preview. */
  initialLine?: number;
  /** Keyword to flash at `initialLine` (a reference jump from the Changed tab
   *  lands on the symbol, not just the row). */
  initialTerm?: string;
  /** Last line of a range deep link (`x.go:31-34`): lines initialLine..initialEndLine are highlighted. */
  initialEndLine?: number;
  /** Bumped by every open of a path (a chat path click, a question's file): the
   *  same path opened again lands on it even after the reader browsed to another
   *  file in the tree, which a reset keyed on `cwd` alone never noticed
   *  (2026-10-03: a file question reopened from another file did nothing). */
  openNonce?: number;
  /**
   * Stable key for "which file was I reading" + the back/forward history.
   *
   * MUST NOT be the tree root: `cwd` differs between the two ways into this panel
   * for the SAME session (Files chip → session cwd; a file-path click in the chat
   * → that file's parent dir), and keying the memory by root made the two entries
   * write/read different keys — so the chip always reopened on the empty preview
   * pane. Callers pass the session cwd here; omitted → falls back to the root.
   */
  memoryScope?: string;
  /**
   * Quote-to-ask sink. Forwarded to the preview pane so selecting text in a file
   * raises the "Ask about this" pill (same affordance as the Changed tab). Absent
   * → no pill; the standalone FileViewer overlay has no chat input to prefill.
   */
  onSelectCode?: (filePath: string, line: number | undefined, code: string) => void;
  /**
   * The chat segment of the full-width bar. In split view the panel passes its
   * chat toggle here so the ONE bar reads: [tree toggle] nav … | chat [toggle]
   * — both layout controls live on the same bar, at its two corners.
   */
  barRightSlot?: ReactNode;
  /** The clicked file lives on `host`, not on the session's own host: the toolbar
   *  names where it is opened from (useClickedPathOpener). */
  onHostNote?: { host?: string; sessionHost?: string; found?: boolean };
  /** No host has the clicked path: this line shows above the tree instead of a
   *  stand-in folder (useClickedPathOpener's missingPathLine). */
  missingNote?: string;
  /** A machine that did not answer may have the missing path: asks every machine once more. */
  onMissingRetry?: () => void;
  /** Phone: the layer of the view hosting this explorer; the file layer registers above it. */
  phoneParentId?: string;
  /**
   * 'picked': a host that is one phone layer itself (the FileViewer overlay) owns Back for the file
   * it was opened on; only a file picked from the tree registers a layer (on the host's, through its
   * PhoneLayerScope), so Back from it returns to the tree.
   */
  phoneFileLayer?: true | 'picked';
}

interface TreeNode {
  path: string;
  name: string;
  type: 'dir' | 'file';
  size?: number;
  depth: number;
}

interface RootSection {
  path: string;
  label: string;
  /** Muted repo context rendered before `label` ("repo" or "repo/…") — a bare
   *  folder name like "templates" says nothing on a deep monorepo path. */
  prefix?: string;
  /** 'cwd' = session working dir; 'changed' = a git repo (or submodule) the
   *  session edited — GIT ROOTS ONLY, per-folder sections were noise. */
  kind: 'cwd' | 'changed';
  /** Changed-file count badge. */
  fileCount?: number;
}

const LS_EXPANDED = 'open-walnut-file-explorer-expanded';
const LS_OPEN_ROOTS = 'open-walnut-file-explorer-open-roots';
// v2 key: re-baseline everyone — old persisted drags left the tree eating half
// the panel; the preview pane is the star, the tree is navigation chrome.
const LS_TREE_WIDTH = 'open-walnut-file-explorer-tree-width2';
const LS_TREE_COLLAPSED = 'open-walnut-file-explorer-tree-collapsed';
// How many persisted-expanded dirs a re-open reconstructs: the cache prime and
// the eager refetch walk the SAME list, so one bound keeps them in step.
const MAX_RESTORE_LOADS = 64;
/** How often a root listing the host could not answer yet ("Reconnecting to ...") is asked again. */
const ROOT_RECONNECT_RETRY_MS = 5_000;
const TREE_WIDTH_DEFAULT = 200;
const TREE_WIDTH_MIN = 140;
const TREE_WIDTH_MAX = 600;
/** The tree's share of the explorer while the user has not sized it, and its cap. */
const TREE_AUTO_SHARE = 0.16;
const TREE_AUTO_MAX = 360;

function lsKeyFor(host: string | undefined, root: string): string {
  return `${LS_EXPANDED}:${host ?? 'local'}:${root}`;
}

function lsOpenRootsKey(host: string | undefined, root: string): string {
  return `${LS_OPEN_ROOTS}:${host ?? 'local'}:${root}`;
}

function loadExpandedSet(host: string | undefined, root: string): Set<string> {
  try {
    const raw = localStorage.getItem(lsKeyFor(host, root));
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch { /* corrupt/denied — start collapsed */ }
  return new Set();
}

function loadOpenRoots(host: string | undefined, root: string): Set<string> | null {
  try {
    const raw = localStorage.getItem(lsOpenRootsKey(host, root));
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch { /* corrupt/denied */ }
  return null;
}

/** The width the user dragged the tree to, or null when they never did. */
function loadTreeWidth(): number | null {
  try {
    const raw = localStorage.getItem(LS_TREE_WIDTH);
    const n = raw == null ? NaN : Number(raw);
    if (Number.isFinite(n) && n >= TREE_WIDTH_MIN && n <= TREE_WIDTH_MAX) return n;
  } catch { /* denied */ }
  return null;
}

/** Until the user drags it, the tree takes a share of the explorer: a fixed
 *  width would leave names cut short in a wide explorer that has room for them. */
function autoTreeWidth(explorerWidth: number): number {
  if (!(explorerWidth > 0)) return TREE_WIDTH_DEFAULT;
  return Math.round(Math.min(TREE_AUTO_MAX, Math.max(TREE_WIDTH_DEFAULT, explorerWidth * TREE_AUTO_SHARE)));
}

function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`;
}

/**
 * The recent-folder suggestions under the path input, as a floating list in a
 * portal. The input sits in the document bar, whose lead clips its overflow so a
 * long path gives way; a list nested inside it was cut off at the bar's bottom
 * edge, so it is placed against the viewport instead (useMenuPlacement).
 */
function PathSuggestions({ anchorRef, paths, active, onPick }: {
  anchorRef: RefObject<HTMLDivElement | null>;
  paths: string[];
  active: number;
  onPick: (path: string) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(true, anchorRef, listRef, { align: 'start', edgeOverflow: 'clamp', gap: 2, minHeight: 80 });
  const width = Math.max(anchorRef.current?.getBoundingClientRect().width ?? 0, 280);
  return createPortal(
    <div
      ref={listRef}
      className="sfe-path-suggest sfe-path-suggest-floating wn-overlay wn-menu"
      role="listbox"
      style={{ ...menuPlacementStyle(placement), width }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {paths.map((p, i) => (
        <div
          key={p}
          role="option"
          aria-selected={i === active}
          // aria-selected is the row the arrows are on (a browse list): the shared highlight fill only.
          className="sfe-path-suggest-item wn-pick-row"
          data-pick="browse"
          data-active={i === active ? 'true' : undefined}
          // mousedown, not click: the input's blur-commit must not win the race.
          onMouseDown={(e) => { e.preventDefault(); onPick(p); }}
        >
          {p}
        </div>
      ))}
    </div>,
    document.body,
  );
}

function lastSegment(p: string): string {
  const trimmed = p.replace(/\/+$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed;
}

export function SessionFileExplorer({ cwd, host, sessionId, initialLine, initialEndLine, initialTerm, openNonce, memoryScope, onSelectCode, barRightSlot, onHostNote, missingNote, onMissingRetry, phoneParentId, phoneFileLayer = true }: SessionFileExplorerProps) {
  const fileHostName = useHostDisplayLabel(onHostNote?.host ?? null);
  const sessionHostName = useHostDisplayLabel(onHostNote?.sessionHost ?? null);
  // Shown per open (the nonce), dismissible like the not-found note below.
  const [missingShown, setMissingShown] = useState<string | null>(missingNote ?? null);
  useEffect(() => { setMissingShown(missingNote ?? null); }, [missingNote, openNonce]);
  const [root, setRoot] = useState<string>(cwd || '~');
  /** The file a deep link (`cwd` naming a file) opened, by its canonical path; the mount-time line is for it. */
  const [deepLinkFile, setDeepLinkFile] = useState<string | null>(null);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  // This host's home, so the tree, its head and the crumbs show it as `~` (utils/home-folder.ts):
  // the Demo's home is named by an id, anyone else's by their user name (2026-11-10 review).
  const [hostHome, setHostHome] = useState<string | undefined>(() => knownHomeOf(host));
  useEffect(() => { setHostHome(knownHomeOf(host)); }, [host]);
  const learnHome = useCallback((resolved: string | undefined) => {
    if (!resolved) return;
    rememberHostHome(host, resolved);
    setHostHome(knownHomeOf(host));
  }, [host]);
  // Hidden files shown or not stays as it was left, in every session's explorer (utils/view-memory.ts).
  const [showHidden, setShowHidden] = usePageView('files', 'showHidden', false, isBoolean);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [childrenMap, setChildrenMap] = useState<Map<string, DirEntry[]>>(new Map());
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(new Set());
  const [errorPaths, setErrorPaths] = useState<Map<string, string>>(new Map());
  // Dirs currently showing CACHED rows that no fetch has confirmed yet. Only
  // consumed to decide what a failed refetch does: with cached rows on screen a
  // failure is a quiet note (below), never a wipe-and-error.
  const [stalePaths, setStalePaths] = useState<Set<string>>(new Set());
  const stalePathsRef = useRef(stalePaths);
  stalePathsRef.current = stalePaths;
  // "Showing the last known contents — couldn't reach the host." Muted, keeps rows.
  const [staleErrors, setStaleErrors] = useState<Map<string, string>>(new Map());
  // The stale notes' ×: a folder whose failure clears (a good refresh) or changes forgets its close,
  // so the next failed refresh says it again.
  const staleClose = useKeyedLineClose(staleErrors);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const selectedFileRef = useRef(selectedFile);
  const selectionRevisionRef = useRef(0);
  // Cache/fetch restores are defaults, never a replacement for a newer click.
  // Root navigation has its own revision: expanding a folder must not prevent
  // HOME's canonical path or its fresh listing from landing.
  const directoryIntentRevisionRef = useRef(0);
  const rootIntentRevisionRef = useRef(0);
  const rootRestoreRevisionRef = useRef(0);
  const canonicalRootFromRef = useRef<string | null>(null);
  // Phone: the tree OR one file; an open file is a layer (back returns to the tree, C78).
  const phone = usePhoneLayout();
  // The file the host opened the explorer on: `cwd` itself, or what the host resolved it to.
  const openedOn = selectedFile !== null && (selectedFile === cwd || selectedFile === deepLinkFile);
  usePhoneLayerWithBar({
    id: `file:${selectedFile ?? ''}`, kind: 'file', active: phone && !!selectedFile && (phoneFileLayer === true || !openedOn),
    // The folder: the file's own name is the doc bar's, once on screen.
    title: selectedFile ? (folderNameIn(parentPath(selectedFile), hostHome) || selectedFile) : '', withAction: false,
    // A resize to desktop keeps the open file.
    keepOnBreakpoint: true,
    // Unset when standalone (Files page, plugin view): not gated.
    parentId: phoneParentId,
    onClose: () => { selectionRevisionRef.current++; selectedFileRef.current = null; setSelectedFile(null); },
  });
  const [rootError, setRootError] = useState<string | null>(null);
  // The root listing answered "Reconnecting to <host>" (503 host_reconnecting).
  // The host comes back on its own, so the tree asks again on a clock until it
  // lists; it used to keep the sentence until Refresh, long after the host was
  // back (gate review, 2026-10-03: 40s and counting).
  const [rootReconnecting, setRootReconnecting] = useState(false);
  // Folders below the root whose listing answered the same: each is asked again on
  // the root's clock until it lists (gate review, 2026-10-07: a folder expanded
  // while the link was down kept "Reconnecting to Cloud" until it was clicked).
  const [reconnectingDirs, setReconnectingDirs] = useState<ReadonlySet<string>>(() => new Set());
  const reconnectingDirsRef = useRef(reconnectingDirs);
  reconnectingDirsRef.current = reconnectingDirs;
  const markReconnecting = useCallback((paths: string[], waiting: boolean) => {
    setReconnectingDirs((prev) => {
      if (paths.every((p) => prev.has(p) === waiting)) return prev;
      const next = new Set(prev);
      for (const p of paths) { if (waiting) next.add(p); else next.delete(p); }
      return next;
    });
  }, []);
  // The path the user asked for when the backend could only offer a nearby
  // directory instead. Rendered as a calm, dismissible note above the tree — a raw
  // `ENOENT: scandir` was the whole reported complaint. Only set when the answer is
  // a STAND-IN: a successful heal explains itself, since the tree is already
  // showing the right folder.
  const [notFound, setNotFound] = useState<string | null>(null);
  // The folder the user last clicked into — shown in the toolbar path so it
  // follows navigation (falls back to the root when nothing is focused).
  const [focusedDir, setFocusedDir] = useState<string | null>(null);
  // Changed-repo quick-access roots (collapsed by default; cwd root expanded).
  const [changedRoots, setChangedRoots] = useState<RootSection[]>([]);
  const [openRoots, setOpenRoots] = useState<Set<string>>(new Set());
  // Tree pane collapse — same affordance as the Changed tab's tree toggle and
  // the split chat column: hide navigation chrome, give the preview the width.
  const [treeCollapsed, setTreeCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem(LS_TREE_COLLAPSED) === '1'; } catch { return false; }
  });
  const toggleTreeCollapsed = useCallback(() => {
    // Persist OUTSIDE the updater: StrictMode double-invokes updaters, and this
    // key syncs to the server via ui-prefs — an impure updater would double-PUT.
    const next = !treeCollapsed;
    try { localStorage.setItem(LS_TREE_COLLAPSED, next ? '1' : '0'); } catch { /* denied */ }
    setTreeCollapsed(next);
  }, [treeCollapsed]);
  // Tree pane width — drag the divider to resize; persisted globally.
  // The preview pane immediately right of this divider renders an <iframe> for
  // HTML files, which is why this drag used to stick: a raw document mouseup
  // listener never fires once the cursor is over the iframe. useDragGesture
  // captures the pointer so every move/up comes back to the handle.
  const userTreeWidth = useMemo(loadTreeWidth, []);
  const userSizedRef = useRef(userTreeWidth != null);
  const [treeWidth, setTreeWidth] = useState<number>(userTreeWidth ?? TREE_WIDTH_DEFAULT);
  const treeWidthRef = useRef(treeWidth);
  treeWidthRef.current = treeWidth;
  const startWidthRef = useRef(treeWidth);

  const { onPointerDown: onDividerPointerDown } = useDragGesture({
    cursor: 'col-resize',
    // From the width on screen: in a narrow window the CSS cap may hold the tree below the stored one.
    onStart: () => { startWidthRef.current = Math.min(treeWidthRef.current, treeRef.current?.getBoundingClientRect().width || treeWidthRef.current); },
    onMove: ({ dx }) => {
      treeWidthRef.current = Math.min(TREE_WIDTH_MAX, Math.max(TREE_WIDTH_MIN, startWidthRef.current + dx));
      setTreeWidth(treeWidthRef.current);
    },
    onEnd: () => {
      userSizedRef.current = true;
      try { localStorage.setItem(LS_TREE_WIDTH, String(treeWidthRef.current)); } catch { /* denied */ }
    },
  });

  // toggleDir must persist to the CURRENT root's localStorage key, but we don't
  // want it re-created every time `root` changes (~ → absolute resolution). A ref
  // mirror lets the stable callback read the latest key without taking it as a dep.
  const lsKeyRef = useRef(lsKeyFor(host, root));
  lsKeyRef.current = lsKeyFor(host, root);
  const lsOpenRootsKeyRef = useRef(lsOpenRootsKey(host, root));
  lsOpenRootsKeyRef.current = lsOpenRootsKey(host, root);

  // Mirror of loaded-dir keys + in-flight set, read inside callbacks/effects
  // without adding them as deps (avoids needless callback churn / stale resets).
  const childrenMapRef = useRef(childrenMap);
  childrenMapRef.current = childrenMap;
  const inFlightRef = useRef<Set<string>>(new Set());
  // Self-reference for the restore-expanded eager loads inside loadDir's body.
  const loadDirRef = useRef<((dirPath: string, opts?: { isRoot?: boolean; restoreExpanded?: boolean; noCache?: boolean }) => Promise<void>) | null>(null);
  // Same self-reference, for the ONE batched restore loadDir's body kicks off.
  const loadDirsBatchRef = useRef<((dirPaths: string[]) => Promise<void>) | null>(null);
  // A restored selection awaiting existence-check against its parent listing —
  // a file deleted since the last visit must not leave a dead preview pane.
  const pendingValidateRef = useRef<string | null>(null);
  // Dirs a NETWORK listing has answered for since the last reset. `stalePaths`
  // can't answer this: the bulk prime marks every candidate it read, INCLUDING
  // dirs the fetch already beat it to (deliberately — the mark also picks "muted
  // note" over "red error" for a later failure), so a fresh dir can carry a stale
  // mark. The stale-selection pruner destroys persisted state, so it needs the
  // strict truth, not the conservative one.
  const freshDirsRef = useRef<Set<string>>(new Set());
  // Bumped on every full reset (cwd/host change). The cache prime is async, so
  // this is what stops one session's cached rows landing in another's tree.
  const resetGenRef = useRef(0);
  const directoryReadRevisionsRef = useRef(new Map<string, number>());
  const mutationPendingRef = useRef(0);
  const mutationRevisionRef = useRef(0);
  const bumpDirectoryRead = (path: string) => {
    const revisions = directoryReadRevisionsRef.current;
    revisions.set(path, (revisions.get(path) ?? 0) + 1);
  };

  // ── Remembered file + browser-style back/forward history ──────────────────
  // Keyed by a STABLE scope, never by `root`: the Files chip roots at the session
  // cwd while a chat file-path click roots at that file's parent dir, so a
  // root-keyed memory had the two entries writing different keys (the reported
  // bug — the chip always reopened on the empty preview pane).
  const scope = memoryScope || root;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [history, setHistory] = useState<FileHistory>(() => loadFileHistory(host, memoryScope || (cwd || '~')));
  const historyRef = useRef(history);
  historyRef.current = history;

  /** Single writer for "the preview is now showing this file". */
  const commitSelection = useCallback((filePath: string | null, opts: { push?: boolean; line?: number } = {}) => {
    if (opts.push !== false) selectionRevisionRef.current++;
    if (opts.push !== false) directoryIntentRevisionRef.current++;
    selectedFileRef.current = filePath;
    setSelectedFile(filePath);
    saveSelectedFile(host, scopeRef.current, filePath);
    if (!filePath || opts.push === false) return;
    // pushFileHistory no-ops when this file is already the current entry, so a
    // restore (or a re-click on the open file) can't duplicate or truncate.
    // A positioned jump (opts.line — reference panel) records the line so
    // Back/Forward return to the exact spot, editor-style.
    const next = pushFileHistory(historyRef.current, filePath, opts.line, Date.now());
    if (next === historyRef.current) return;
    historyRef.current = next;
    setHistory(next);
    saveFileHistory(host, scopeRef.current, next);
  }, [host]);
  const commitSelectionRef = useRef(commitSelection);
  commitSelectionRef.current = commitSelection;

  /** Fresh rows landed for these paths: drop the cached-guess mark and any
   *  "showing the last known contents" note. */
  const clearStale = useCallback((...paths: string[]) => {
    setStalePaths((prev) => {
      if (!paths.some((p) => prev.has(p))) return prev;
      const next = new Set(prev);
      for (const p of paths) next.delete(p);
      return next;
    });
    setStaleErrors((prev) => {
      if (!paths.some((p) => prev.has(p))) return prev;
      const next = new Map(prev);
      for (const p of paths) next.delete(p);
      return next;
    });
  }, []);

  const loadDir = useCallback(async (
    dirPath: string,
    opts: { isRoot?: boolean; restoreExpanded?: boolean; noCache?: boolean } = {},
  ): Promise<void> => {
    const { isRoot = false, restoreExpanded = false, noCache = false } = opts;
    const gen = resetGenRef.current;
    const selectionRevision = selectionRevisionRef.current;
    const directoryIntentRevision = directoryIntentRevisionRef.current;
    const rootIntentRevision = rootIntentRevisionRef.current;
    const ownsRoot = () => rootIntentRevisionRef.current === rootIntentRevision;
    // Dedupe concurrent loads of the same dir (rapid double-clicks, overlapping refetch)
    if (inFlightRef.current.has(dirPath)) return;
    bumpDirectoryRead(dirPath);
    const revision = directoryReadRevisionsRef.current.get(dirPath);
    const stillCurrent = () => resetGenRef.current === gen && directoryReadRevisionsRef.current.get(dirPath) === revision;
    inFlightRef.current.add(dirPath);
    setLoadingPaths((prev) => new Set(prev).add(dirPath));
    setErrorPaths((prev) => { const next = new Map(prev); next.delete(dirPath); return next; });

    // ── Stale-while-revalidate ────────────────────────────────────────────────
    // Kick the cache read WITHOUT awaiting it, then fall straight through to the
    // fetch below. This ordering is the whole contract: the network call is
    // issued on this same synchronous run, so a slow, empty or broken cache read
    // can neither delay it nor replace it. The cached rows only ever land in a
    // dir the tree has nothing for, and only while the fetch has not answered.
    //   noCache (Refresh, post-mutation re-lists) skips the paint entirely.
    //   showHidden changes the CONTENT of a listing, so hidden mode skips the
    //   cache on BOTH sides rather than keying by the flag: the flag is per-mount
    //   state that always starts false, so the instant-paint path never runs in
    //   hidden mode and keying it would buy nothing — while a second key scope
    //   would double every invalidation and put a wrong-mode listing (hidden rows
    //   in a hidden-off tree) one mistake away from painting.
    let painted = false;
    let paintedPath = dirPath;
    let freshLanded = false;
    const cacheRead = (!noCache && !showHidden && !childrenMapRef.current.has(dirPath))
      ? getCachedDirList(host, dirPath).catch(() => null)
      : null;
    void cacheRead?.then((rec) => {
      if (!stillCurrent() || freshLanded || !rec || rec.entries.length === 0) return;
      painted = true;
      const cachedPath = dirPath === '~' ? rec.path : dirPath;
      if (dirPath === '~') learnHome(rec.path);
      paintedPath = cachedPath;
      if (isRoot && ownsRoot()) {
        if (cachedPath !== dirPath) {
          rootRestoreRevisionRef.current = directoryIntentRevision;
          canonicalRootFromRef.current = dirPath;
          setRoot(cachedPath);
        }
        if (restoreExpanded && selectionRevisionRef.current === selectionRevision) {
          if (directoryIntentRevisionRef.current === directoryIntentRevision) {
            const remembered = loadSelectedFile(host, scopeRef.current);
            if (remembered) {
              commitSelectionRef.current(remembered, { push: false });
              pendingValidateRef.current = remembered;
            }
          }
        }
      }
      setChildrenMap((prev) => (prev.has(cachedPath) ? prev : new Map(prev).set(cachedPath, rec.entries)));
      setStalePaths((prev) => new Set(prev).add(dirPath).add(cachedPath));
    });

    try {
      // cwd + sessionId let the backend SELF-HEAL a path that doesn't exist
      // (resolve it against the session's transcript / git index, then list what
      // it found) instead of answering `ENOENT: scandir`.
      const res = await fetchDirList(dirPath, host, showHidden, { noCache, cwd, sessionId });
      if (!stillCurrent()) return;
      // Backend resolves ~ → absolute path and returns it; adopt it as the canonical
      // root so localStorage keys and child paths are all absolute (keeps the
      // persisted expand-state key stable instead of split between ~ and /abs).
      // The same applies when the backend HEALED an unlistable path: `res.path` is
      // then a different directory entirely, and every child path must hang off it.
      const canonical = res.path && (isRoot || res.path !== dirPath) ? res.path : dirPath;
      if (dirPath === '~' && !res.requestedPath) learnHome(res.path);
      if (canonical !== dirPath) bumpDirectoryRead(canonical);
      freshLanded = true;
      freshDirsRef.current.add(dirPath);
      freshDirsRef.current.add(canonical);
      setChildrenMap((prev) => new Map(prev).set(canonical, res.entries));
      // Fresh rows are on screen: this dir is no longer a cached guess, and any
      // "couldn't reach the host" note from an earlier attempt is answered.
      clearStale(dirPath, canonical);
      markReconnecting([dirPath, canonical], false);
      // Persist for the next open. Writes on the noCache path too — a Refresh
      // must correct what a later panel-open will paint from, not bypass it.
      if (!showHidden) void setCachedDirList(host, dirPath === '~' ? dirPath : canonical, res);
      // A stand-in listing gets a plain "couldn't find X" note, not an error.
      if (!isRoot || ownsRoot()) setNotFound(res.requestedPath ?? null);
      if (isRoot && ownsRoot()) {
        if (canonical !== root) {
          rootRestoreRevisionRef.current = directoryIntentRevision;
          canonicalRootFromRef.current = dirPath;
          setRoot(canonical);
        }
        setRootError(null);
        setRootReconnecting(false);
        if (restoreExpanded && directoryIntentRevisionRef.current === directoryIntentRevision) {
          const restored = loadExpandedSet(host, canonical);
          setExpanded(restored);
          // ROOT-CAUSE fix for "refresh auto-closed my folders + first click is
          // dead": restoring `expanded` alone re-marks dirs as open, but their
          // children were never fetched, so nothing renders below them and the
          // first click merely flips the stale expanded bit (invisible). Eagerly
          // load every restored dir's children so the tree actually reopens.
          // NO `childrenMap.has` guard: the reset effect primes exactly these
          // paths from the cache, and skipping them here would turn an instant
          // paint into a tree that never refreshes.
          // ONE request for all of them — see loadDirsBatch for why a fetch per
          // directory made the whole app wait.
          void loadDirsBatchRef.current?.([...restored].slice(0, MAX_RESTORE_LOADS));
        }
        // If the user typed a file path (or a click deep-linked one), the backend
        // listed its parent and flagged the file — open it in the preview pane
        // (VS Code style). An EXPLICIT target always beats the remembered one.
        if (res.selectedFile) {
          const target = joinPath(canonical, res.selectedFile);
          // The deep link's own file, as the host spelled it (`~/x` comes back absolute): its line applies to it.
          // Only the mount's own path: a file typed in the path bar later is not the deep link.
          if (dirPath === cwdRef.current) setDeepLinkFile(target);
          // A deep-linked file IS a navigation — it joins the back/forward stack.
          commitSelectionRef.current(target);
        } else if (restoreExpanded && selectionRevisionRef.current === selectionRevision) {
          // Nothing explicit: reopen the file that was last being read in this
          // scope, so toggling the Files panel resumes instead of showing the empty
          // "Select a file to preview" pane. Validated below once its parent
          // listing arrives (the file may have been deleted since).
          const remembered = directoryIntentRevisionRef.current === directoryIntentRevision
            ? loadSelectedFile(host, scopeRef.current) : null;
          if (remembered) {
            // push:false — restoring what you were already reading is not a new
            // navigation, so it must not truncate the forward tail.
            commitSelectionRef.current(remembered, { push: false });
            pendingValidateRef.current = remembered;
            const dir = parentPath(remembered);
            // Fetch unless a FRESH listing already answered for this dir — the
            // validation below waits for one, so skipping the fetch because the
            // cache had painted rows would leave the question open forever (and
            // answering it FROM those cached rows is what deleted a live file's
            // remembered selection + history stop).
            if (dir !== canonical && !freshDirsRef.current.has(dir)) void loadDirRef.current?.(dir);
          }
        }
      }
    } catch (err) {
      if (!stillCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      log.error('file-explorer', 'failed to list dir', { dirPath, host, error: msg });
      // The cache read may still be in flight; the fetch has already failed, so
      // letting it finish costs nothing and can only turn an error pane into
      // usable rows. (Registered second, so its paint runs before this line.)
      if (cacheRead) await cacheRead;
      if (!stillCurrent()) return;
      // A stale listing is far more useful than an error pane, so when rows are
      // on screen — from this call's paint OR from the reset effect's bulk prime
      // — the failure is a muted note beside them, not a replacement for them.
      if (painted || stalePathsRef.current.has(dirPath)) {
        setStaleErrors((prev) => new Map(prev).set(paintedPath, msg));
      } else if (isRoot) {
        if (ownsRoot()) setRootError(msg);
      } else setErrorPaths((prev) => new Map(prev).set(dirPath, msg));
      // The host, or Walnut itself, is not answering now: asked again on the clock until it lists.
      const waiting = isHostReconnectingListing(err) || isWalnutUnreachable(err);
      if (isRoot && ownsRoot()) {
        setRootReconnecting(waiting);
        // The open folders were to be asked with the root's answer: they wait
        // for the host too, so the clock asks for them as well.
        if (waiting && restoreExpanded && directoryIntentRevisionRef.current === directoryIntentRevision) markReconnecting([...loadExpandedSet(host, paintedPath)].slice(0, MAX_RESTORE_LOADS), true);
      } else if (!isRoot) markReconnecting([dirPath], waiting);
    } finally {
      if (resetGenRef.current === gen) {
        bumpDirectoryRead(dirPath);
        inFlightRef.current.delete(dirPath);
        setLoadingPaths((prev) => { const next = new Set(prev); next.delete(dirPath); return next; });
      }
    }
  }, [host, showHidden, root, cwd, sessionId, clearStale, markReconnecting, learnHome]);
  loadDirRef.current = loadDir;

  /** Refresh every remembered-expanded directory in ONE request.
   *
   *  This used to be a loop of loadDir calls, i.e. up to 64 parallel fetches on
   *  every panel open. A browser runs 6 connections per origin, so on a remote
   *  session (one SSH round trip per listing, ~1.4s cold) the restore held the
   *  whole pool and every other request in the app waited behind it — which is
   *  what "opening Files makes Walnut slow" actually was.
   *
   *  Deliberately narrower than loadDir: no cache paint (the reset effect already
   *  primes exactly these paths from one IndexedDB transaction), no root
   *  canonicalisation, and no self-healing. These paths come from the client's own
   *  persisted expand set, so a path that will not list means the directory is
   *  gone; resolving 64 of them would reintroduce the cost this removes. */
  const loadDirsBatch = useCallback(async (dirPaths: string[]): Promise<void> => {
    const gen = resetGenRef.current;
    const wanted = dirPaths.filter((p) => !inFlightRef.current.has(p));
    if (!wanted.length) return;
    for (const p of wanted) {
      bumpDirectoryRead(p);
      inFlightRef.current.add(p);
    }
    const revisions = new Map(wanted.map(path => [path, directoryReadRevisionsRef.current.get(path)]));
    setLoadingPaths((prev) => { const next = new Set(prev); for (const p of wanted) next.add(p); return next; });
    try {
      const result = await fetchDirListMany(wanted, host, showHidden);
      if (resetGenRef.current !== gen) return;
      const { timedOut } = result;
      const listings = result.listings.filter(listing => revisions.get(listing.path) === directoryReadRevisionsRef.current.get(listing.path));
      const fresh = listings.filter((l): l is Extract<typeof l, { entries: DirEntry[] }> => !l.error);
      // One setState for the whole batch: 64 sequential map copies would be 64
      // renders of a tree whose rows are the expensive part.
      if (fresh.length) {
        setChildrenMap((prev) => {
          const next = new Map(prev);
          for (const l of fresh) next.set(l.path, l.entries);
          return next;
        });
      }
      for (const l of fresh) {
        freshDirsRef.current.add(l.path);
        clearStale(l.path);
        if (!showHidden) void setCachedDirList(host, l.path, l);
      }
      // Rows that arrived answer an error an earlier attempt left on the folder
      // (a retry while the host was reconnecting is one of these).
      if (fresh.length) {
        setErrorPaths((prev) => {
          if (!fresh.some((l) => prev.has(l.path))) return prev;
          const next = new Map(prev);
          for (const l of fresh) next.delete(l.path);
          return next;
        });
        markReconnecting(fresh.map((l) => l.path), false);
      }
      for (const l of listings) {
        if (!l.error) continue;
        // Same rule as loadDir: with rows already on screen a failure is a note
        // beside them, never a replacement for them.
        if (stalePathsRef.current.has(l.path)) setStaleErrors((prev) => new Map(prev).set(l.path, l.error));
        else setErrorPaths((prev) => new Map(prev).set(l.path, l.error));
        markReconnecting([l.path], isComingBackCode(l.code));
      }
      if (timedOut) {
        log.info('file-explorer', 'tree restore answered partially', { host, asked: wanted.length, got: fresh.length });
      }
    } catch (err) {
      // The batch is a correction on top of the cache paint, so a total failure
      // leaves the tree exactly as the cache drew it rather than erroring over it.
      log.warn('file-explorer', 'batch dir restore failed', {
        host, count: wanted.length, error: err instanceof Error ? err.message : String(err),
      });
      // Walnut did not answer at all (apiPost's network failure): these folders wait for it.
      if (resetGenRef.current === gen && err instanceof TypeError) markReconnecting(wanted, true);
    } finally {
      if (resetGenRef.current === gen) {
        for (const p of wanted) {
          bumpDirectoryRead(p);
          inFlightRef.current.delete(p);
        }
        setLoadingPaths((prev) => { const next = new Set(prev); for (const p of wanted) next.delete(p); return next; });
      }
    }
  }, [host, showHidden, clearStale, markReconnecting]);
  loadDirsBatchRef.current = loadDirsBatch;

  // Full reset + load root only when the session (cwd/host) changes or a path is
  // opened again (`openNonce`) — NOT when showHidden flips (that's handled below
  // without nuking expand/selection state).
  // loadDir is intentionally omitted: it changes with showHidden, which must not reset.
  useEffect(() => {
    const gen = ++resetGenRef.current;
    const directoryIntentRevision = ++directoryIntentRevisionRef.current;
    rootIntentRevisionRef.current++;
    rootRestoreRevisionRef.current = directoryIntentRevision;
    canonicalRootFromRef.current = null;
    directoryReadRevisionsRef.current.clear();
    inFlightRef.current = new Set();
    setLoadingPaths(new Set());
    const initialRoot = cwd || '~';
    setRoot(initialRoot);
    setChildrenMap(new Map());
    // Dropping the rows drops their freshness: whatever repaints these dirs next
    // may well be the cache.
    freshDirsRef.current = new Set();
    setErrorPaths(new Map());
    setStalePaths(new Set());
    setStaleErrors(new Map());
    setRootReconnecting(false);
    setReconnectingDirs(new Set());
    selectedFileRef.current = null;
    setSelectedFile(null);
    setDeepLinkFile(null);
    setFocusedDir(null);
    pendingValidateRef.current = null;
    // Which dirs were open last time is ALREADY on disk in localStorage, so it
    // needs no await — which is what makes an instant reconstruction possible.
    // loadDir re-reads it under the canonical root and wins on any disagreement.
    const restored = loadExpandedSet(host, initialRoot);
    setExpanded(restored);
    setOpenRoots(new Set([initialRoot])); // cwd section open; re-keyed on canonicalization below
    // Paint the whole previously-visible tree from ONE IndexedDB transaction.
    // Only the root and the RESTORED-expanded paths, never everything cached:
    // a dir the user collapsed left the persisted set, so it can't be resurrected.
    if (!showHidden) {
      const wanted = [initialRoot, ...[...restored].slice(0, MAX_RESTORE_LOADS)];
      const cachedTree = initialRoot === '~'
        ? getCachedDirList(host, initialRoot).then(async home => {
          if (!home || resetGenRef.current !== gen || freshDirsRef.current.has(initialRoot)) return getCachedDirListsBulk(host, []);
          const expandedHome = loadExpandedSet(host, home.path);
          if (directoryIntentRevisionRef.current === directoryIntentRevision) {
            setExpanded(expandedHome);
          }
          return getCachedDirListsBulk(host, [initialRoot, ...[...expandedHome].slice(0, MAX_RESTORE_LOADS)]);
        })
        : getCachedDirListsBulk(host, wanted);
      void cachedTree.then((cached) => {
        // A newer reset (different session) owns the tree now — its rows are not ours.
        if (resetGenRef.current !== gen || cached.size === 0) return;
        const paintable = [...cached.keys()].filter((p) => cached.get(p)!.entries.length > 0);
        if (paintable.length === 0) return;
        // "Already loaded?" is decided INSIDE the updater, against the map React
        // actually holds — childrenMapRef out here still points at the render
        // before this effect's clear, so it is not an authority yet.
        setChildrenMap((prev) => {
          let next = prev;
          for (const p of paintable) {
            // Never clobber: the fetch may already have answered for this dir.
            const cachedPath = p === '~' ? cached.get(p)!.path : p;
            if (next.has(cachedPath)) continue;
            if (next === prev) next = new Map(prev);
            next.set(cachedPath, cached.get(p)!.entries);
          }
          return next;
        });
        // Deliberately marks every candidate, including one the fetch just beat us
        // to: the mark only chooses "muted note" over "red error" on a LATER
        // failure, and with real rows on screen that is the better of the two.
        setStalePaths((prev) => {
          const next = new Set(prev);
          for (const p of paintable) { next.add(p); next.add(cached.get(p)!.path); }
          return next;
        });
      });
    }
    // Unconditional and NOT gated on the prime: the cache is a prefill, the fetch
    // is the answer. Every restored dir gets refetched from inside this call.
    void loadDir(initialRoot, { isRoot: true, restoreExpanded: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, host, openNonce]);

  // While the root, or a folder under it, waits on its host: ask again until it
  // lists. A tree with no rows yet restores its open folders on the root's answer,
  // as the first load would; the waiting folders go in one request.
  const dirsReconnecting = reconnectingDirs.size > 0;
  useEffect(() => {
    if (!rootReconnecting && !dirsReconnecting) return;
    const retryMs = (window as unknown as { __filesRetryMs?: number }).__filesRetryMs || ROOT_RECONNECT_RETRY_MS;
    return visibleInterval(() => {
      if (rootReconnecting) {
        void loadDirRef.current?.(root, { isRoot: true, noCache: true, restoreExpanded: childrenMapRef.current.size === 0 });
      }
      const dirs = [...reconnectingDirsRef.current].filter((p) => p !== root).slice(0, MAX_RESTORE_LOADS);
      if (dirs.length) void loadDirsBatchRef.current?.(dirs);
    }, retryMs);
  }, [rootReconnecting, dirsReconnecting, root]);

  // Walnut is back (the socket reconnected): whatever failed to list while it was gone is asked
  // again now, whatever the failure said, instead of keeping "Load failed" until Refresh (D13).
  useEvent('_ws:reconnected', () => {
    if (rootError) void loadDirRef.current?.(root, { isRoot: true, noCache: true, restoreExpanded: childrenMapRef.current.size === 0 });
    const dirs = [...errorPaths.keys()].filter((p) => p !== root).slice(0, MAX_RESTORE_LOADS);
    if (dirs.length) void loadDirsBatchRef.current?.(dirs);
  });

  // Keep the open-state key in sync when ~ resolves to the canonical absolute
  // root, restoring any persisted open sections (survives Refresh + reload) and
  // eagerly loading their children so restored sections actually render.
  useEffect(() => {
    const directoryIntentRevision = rootRestoreRevisionRef.current;
    const canonicalFrom = canonicalRootFromRef.current;
    const persisted = loadOpenRoots(host, root);
    if (directoryIntentRevisionRef.current === directoryIntentRevision) {
      setOpenRoots((prev) => {
        const next = persisted ? new Set(persisted) : new Set(prev);
        next.add(root);
        return next;
      });
    } else {
      // Canonicalization changes a header's identity, not its open/closed choice.
      // This covers HOME, an explicit file's parent and a healed path alike.
      setOpenRoots((prev) => {
        if (!canonicalFrom || canonicalFrom === root || !prev.has(canonicalFrom)) return prev;
        const next = new Set(prev);
        next.delete(canonicalFrom);
        next.add(root);
        return next;
      });
    }
    if (persisted) {
      for (const p of [...persisted].slice(0, 16)) {
        if (!childrenMapRef.current.has(p)) void loadDirRef.current?.(p);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, host]);

  // The remembered file + history belong to the scope, so re-read them when the
  // scope (or host) changes — i.e. when this explorer is pointed at a different
  // session — NOT on every re-root inside the same session.
  useEffect(() => {
    const loaded = loadFileHistory(host, scope);
    historyRef.current = loaded;
    setHistory(loaded);
  }, [host, scope]);

  // REVEAL the selected file in the tree: expand every ancestor between the root
  // and the file and load their listings. Without this, "remembered the file" only
  // fills the preview pane: the tree stays collapsed at the root, so the selected
  // row is invisible and the file looks un-found. Also what makes Back/Forward
  // land on a visible row.
  useEffect(() => {
    if (!selectedFile) return;
    const ancestors = revealAncestors(root, selectedFile);
    if (ancestors.length === 0) return; // direct child of the root — already visible
    setExpanded((prev) => {
      if (ancestors.every((a) => prev.has(a))) return prev; // no-op guard: keeps this effect from looping
      const next = new Set(prev);
      for (const a of ancestors) next.add(a);
      try { localStorage.setItem(lsKeyRef.current, JSON.stringify([...next])); } catch { /* quota/denied */ }
      return next;
    });
    for (const a of ancestors) {
      if (!childrenMapRef.current.has(a)) void loadDirRef.current?.(a);
    }
  }, [selectedFile, root]);

  // Drop a restored selection whose file no longer exists (deleted/renamed since
  // the last visit) once its parent directory listing lands — otherwise the
  // preview pane sits on a permanent "file not found". It leaves the history too:
  // a Back button that lands on a dead file is worse than a shorter stack.
  //
  // Gated on a FRESH listing (judgeRestoredSelection). This effect runs on every
  // childrenMap change, which includes the bulk cache prime and loadDir's cached
  // paint — and a cached listing that predates the file said "not there", so the
  // pruner used to clear the remembered file and drop its history stop, both
  // PERSISTED, for a file that exists. `pendingValidateRef` stays armed until real
  // rows land so the fresh answer is the one that decides.
  useEffect(() => {
    const pending = pendingValidateRef.current;
    if (!pending) return;
    const dir = parentPath(pending);
    const verdict = judgeRestoredSelection({
      path: pending,
      entries: childrenMap.get(dir),
      parentIsFresh: freshDirsRef.current.has(dir),
    });
    if (verdict === 'wait') return;
    pendingValidateRef.current = null;
    if (verdict === 'keep') return;
    // A dead restored file may prune history, but cannot clear a newer selection.
    if (selectedFileRef.current === pending) {
      selectedFileRef.current = null;
      setSelectedFile((cur) => (cur === pending ? null : cur));
      saveSelectedFile(host, scopeRef.current, null);
    }
    const pruned = removeFromFileHistory(historyRef.current, pending);
    if (pruned !== historyRef.current) {
      historyRef.current = pruned;
      setHistory(pruned);
      saveFileHistory(host, scopeRef.current, pruned);
    }
    // childrenMap is the trigger: every fresh listing installs a NEW map, so this
    // re-runs the moment real rows for the pending file's dir land.
  }, [childrenMap, host]);

  // Changed-file quick access: ONE section per git repo/submodule the session
  // edited (git roots only — a section per changed folder was a noisy wall).
  // Browsing AROUND the changed files happens by expanding inside the repo
  // section. Light fetch (paths only). Best-effort — a failure must not break
  // plain browsing.
  useEffect(() => {
    if (!sessionId) { setChangedRoots([]); return; }
    let cancelled = false;
    const ctrl = new AbortController();
    fetchSessionChangedPaths(sessionId, { signal: ctrl.signal })
      .then((res) => {
        if (cancelled) return;
        const roots: RootSection[] = [];
        const seen = new Set<string>();
        for (const g of res.groups) {
          const repoRoot = g.repoRoot.replace(/\/+$/, '');
          if (repoRoot && !seen.has(repoRoot)) {
            seen.add(repoRoot);
            // Name only — g.label is a submodule's whole path under the
            // superproject, which clips from the right and hides the name.
            // The header's title already carries the full path for hover.
            roots.push({ path: repoRoot, label: folderNameIn(repoRoot, knownHomeOf(host)) || g.label, kind: 'changed', fileCount: g.files.length });
          }
        }
        setChangedRoots(roots);
      })
      .catch((err) => {
        if (!cancelled) log.info('file-explorer', 'changed-roots fetch failed (non-fatal)', { sessionId, error: String(err) });
      });
    return () => { cancelled = true; ctrl.abort(); };
  }, [sessionId]);

  // Toggling hidden files refetches in place, preserving expansion + selection
  // (VS Code keeps your tree open). Skip the initial mount (reset effect already loaded).
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) { mountedRef.current = true; return; }
    for (const p of childrenMapRef.current.keys()) {
      void loadDir(p, { isRoot: p === root });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHidden]);

  const toggleDir = useCallback((node: TreeNode) => {
    directoryIntentRevisionRef.current++;
    setFocusedDir(node.path);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(node.path)) {
        // Desync guard: marked expanded but children never loaded (state was
        // restored / refresh raced) — a "collapse" here would be an invisible
        // no-op (the dead first click). Load the children and stay expanded.
        if (!childrenMapRef.current.has(node.path)) {
          void loadDir(node.path);
          return prev;
        }
        next.delete(node.path);
      } else {
        next.add(node.path);
        if (!childrenMapRef.current.has(node.path)) void loadDir(node.path);
      }
      try { localStorage.setItem(lsKeyRef.current, JSON.stringify([...next])); } catch { /* quota/denied */ }
      return next;
    });
  }, [loadDir]);

  const toggleRoot = useCallback((rootPath: string) => {
    directoryIntentRevisionRef.current++;
    setFocusedDir(rootPath);
    setOpenRoots((prev) => {
      const next = new Set(prev);
      if (next.has(rootPath)) {
        // Same desync guard as toggleDir: open-but-unloaded → load, don't close.
        if (!childrenMapRef.current.has(rootPath)) {
          void loadDir(rootPath);
          return prev;
        }
        next.delete(rootPath);
      } else {
        next.add(rootPath);
        if (!childrenMapRef.current.has(rootPath)) void loadDir(rootPath);
      }
      try { localStorage.setItem(lsOpenRootsKey(host, root), JSON.stringify([...next])); } catch { /* quota/denied */ }
      return next;
    });
  }, [loadDir, host, root]);

  // The rendered root sections: cwd first (labelled with its folder name), then
  // each changed repo. A changed repo that IS the cwd doesn't get its own
  // section — its count badge folds into the cwd header instead.
  const rootSections = useMemo<RootSection[]>(() => {
    const rootNorm = root.replace(/\/+$/, '');
    const cwdChanged = changedRoots.find((r) => r.path === rootNorm);
    // A cwd deep inside a monorepo labels as just its folder name ("templates"),
    // which identifies nothing. When a known repo root CONTAINS the cwd (deepest
    // wins — a submodule is more specific than its superproject), prefix the
    // header with the repo: "repo/…/templates". Full path stays on hover.
    const container = changedRoots
      .filter((r) => rootNorm.startsWith(`${r.path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    let prefix: string | undefined;
    if (container) {
      const repoName = lastSegment(container.path);
      const isDirectChild = !rootNorm.slice(container.path.length + 1).includes('/');
      prefix = isDirectChild ? repoName : `${repoName}/…`;
    }
    const cwdSection: RootSection = {
      path: root, label: homeFolderWords(folderNameIn(root, hostHome)), prefix, kind: 'cwd', fileCount: cwdChanged?.fileCount,
    };
    const rest = changedRoots.filter((r) => r.path !== rootNorm);
    return [cwdSection, ...rest];
  }, [root, changedRoots, hostHome]);

  // Which paths are SECTION HEADERS: they open via `openRoots`, and they can't be
  // renamed/deleted (the mutation hook needs both facts).
  const rootPaths = useMemo(() => new Set(rootSections.map((s) => s.path)), [rootSections]);
  const rootPathsRef = useRef(rootPaths);
  rootPathsRef.current = rootPaths;

  const treeRef = useRef<HTMLDivElement | null>(null);
  const scrollAnchorRef = useRef<{ path: string; section: string; top: number; scrollTop: number } | null>(null);
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    scrollAnchorRef.current = null;
    const tree = treeRef.current;
    if (!anchor || !tree) return;
    const row = [...tree.querySelectorAll<HTMLElement>('.session-file-explorer-node')].find(row => row.title === anchor.path
      && row.closest<HTMLElement>('.sfe-root-section')?.dataset.rootPath === anchor.section);
    if (row) tree.scrollTop += row.getBoundingClientRect().top - tree.getBoundingClientRect().top - anchor.top;
    else tree.scrollTop = anchor.scrollTop;
  }, [childrenMap]);

  const liveDirectoryPaths = useMemo(() => treeCollapsed ? [] : visibleDirectoryPaths(
    rootSections.filter((section) => openRoots.has(section.path)).map((section) => section.path),
    expanded,
    childrenMap,
  ).filter((path) => path !== root || freshDirsRef.current.has(root)), [treeCollapsed, rootSections, openRoots, expanded, childrenMap, root]);
  useDirectoryRefresh(liveDirectoryPaths, host, showHidden, (listings) => {
    // A foreground load or mutation owns its directory until it finishes.
    if (mutationPendingRef.current || pendingNotice) return;
    const accepted = listings.filter((listing) => !inFlightRef.current.has(listing.path));
    const failures = accepted.filter((listing) => listing.error);
    if (failures.length) setStaleErrors((prev) => {
      const next = new Map(prev);
      for (const listing of failures) next.set(listing.path, listing.error!);
      return next;
    });
    const available = accepted.filter((listing): listing is DirListResponse => !listing.error);
    if (!available.length) return;
    const tree = treeRef.current;
    const changed = applyDirectoryListings(childrenMapRef.current, available, rootPathsRef.current) !== childrenMapRef.current;
    if (changed && tree && !scrollAnchorRef.current) {
      const bounds = tree.getBoundingClientRect();
      const row = [...tree.querySelectorAll<HTMLElement>('.session-file-explorer-node:not(.sfe-root-header)')].find(row => {
        const rect = row.getBoundingClientRect();
        return rect.bottom > bounds.top && rect.top < bounds.bottom;
      });
      if (row) scrollAnchorRef.current = {
        path: row.title, section: row.closest<HTMLElement>('.sfe-root-section')?.dataset.rootPath ?? '',
        top: row.getBoundingClientRect().top - bounds.top, scrollTop: tree.scrollTop,
      };
    }
    const before = childrenMapRef.current;
    const removed = removedDirectoryPaths(before, available).filter((path) => !rootPathsRef.current.has(path));
    if (removed.length) {
      const underRemoved = (path: string) => removed.some(dir => path === dir || path.startsWith(`${dir}/`));
      for (const path of removed) void deleteCachedDirListsUnder(host, path);
      for (const path of freshDirsRef.current) if (underRemoved(path)) freshDirsRef.current.delete(path);
      for (const path of new Set([...before.keys(), ...inFlightRef.current])) if (underRemoved(path)) bumpDirectoryRead(path);
      setExpanded((prev) => {
        const next = new Set([...prev].filter(path => !underRemoved(path)));
        try { localStorage.setItem(lsKeyRef.current, JSON.stringify([...next])); } catch { /* denied */ }
        return next;
      });
    }
    const fresh = available.filter((listing) => rootPathsRef.current.has(listing.path)
      || !removed.some(path => listing.path === path || listing.path.startsWith(`${path}/`)));
    const next = applyDirectoryListings(before, fresh, rootPathsRef.current);
    setChildrenMap((prev) => applyDirectoryListings(prev, fresh, rootPathsRef.current));
    for (const listing of fresh) {
      freshDirsRef.current.add(listing.path);
      clearStale(listing.path);
      if (!showHidden && before.get(listing.path) !== next.get(listing.path)) void setCachedDirList(host, listing.path, listing);
    }
    if (fresh.some((listing) => listing.path === root)) {
      setRootError(null);
      setRootReconnecting(false);
    }
    setErrorPaths((prev) => {
      if (!fresh.some((listing) => prev.has(listing.path))) return prev;
      const next = new Map(prev);
      for (const listing of fresh) next.delete(listing.path);
      return next;
    });
    markReconnecting(fresh.map((listing) => listing.path), false);
  }, (path) => `${resetGenRef.current}:${mutationRevisionRef.current}:${directoryReadRevisionsRef.current.get(path) ?? 0}`);

  // Flatten one root's expanded subtree into visible rows (DFS). Memoized per
  // childrenMap/expanded change so unrelated re-renders don't re-walk the tree.
  const rowsByRoot = useMemo(() => {
    const byRoot = new Map<string, TreeNode[]>();
    const walk = (dirPath: string, depth: number, out: TreeNode[]) => {
      const entries = childrenMap.get(dirPath);
      if (!entries) return;
      for (const e of entries) {
        const full = joinPath(dirPath, e.name);
        out.push({ path: full, name: e.name, type: e.type, size: e.size, depth });
        if (e.type === 'dir' && expanded.has(full)) walk(full, depth + 1, out);
      }
    };
    for (const s of rootSections) {
      if (!openRoots.has(s.path)) continue;
      const out: TreeNode[] = [];
      walk(s.path, 1, out);
      byRoot.set(s.path, out);
    }
    return byRoot;
  }, [rootSections, openRoots, childrenMap, expanded]);

  const goUp = useCallback(() => {
    const parent = parentPath(root);
    if (parent !== root) {
      directoryIntentRevisionRef.current++;
      rootIntentRevisionRef.current++;
      // A new root owns its reads too: A -> B -> A must not dedupe the new A
      // against the abandoned A request or let that request finish its loading.
      resetGenRef.current++;
      inFlightRef.current = new Set();
      directoryReadRevisionsRef.current.clear();
      setLoadingPaths(new Set());
      rootRestoreRevisionRef.current = directoryIntentRevisionRef.current;
      canonicalRootFromRef.current = null;
      setRoot(parent);
      setOpenRoots(new Set([parent]));
      setChildrenMap(new Map());
      freshDirsRef.current = new Set();
      setStalePaths(new Set());
      setStaleErrors(new Map());
      // The open file SURVIVES a re-root (VS Code keeps your editor open while you
      // browse elsewhere), and the memory is scope-keyed now, so clearing it here
      // would only flash the empty pane before loadDir restored the same file.
      setFocusedDir(null);
      pendingValidateRef.current = null;
      void loadDir(parent, { isRoot: true, restoreExpanded: true });
    }
  }, [root, loadDir]);

  // Bumped on every Refresh so the preview pane refetches the open file too —
  // "refresh the file panel" means the tree AND the content you're looking at.
  const [reloadToken, setReloadToken] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = useCallback(() => {
    // Refetch root + every loaded dir IN PLACE — do NOT clear childrenMap first.
    // Nuking it collapsed every expanded subtree until refetches trickled in
    // (and left `expanded` pointing at unloaded dirs → the dead first click).
    // loadDir overwrites each dir's entries as fresh listings arrive.
    const loaded = [...childrenMapRef.current.keys()];
    const targets = loaded.length === 0 ? [root] : loaded;
    setReloadToken((n) => n + 1);
    setRefreshing(true);
    void Promise.all(targets.map((p) => loadDir(p, { isRoot: p === root, noCache: true })))
      .finally(() => setRefreshing(false));
  }, [root, loadDir]);

  // ── Editable root path with fuzzy recent-folder suggestions (same scorer as "@") ──
  const [editingPath, setEditingPath] = useState(false);
  const [pathQuery, setPathQuery] = useState('');
  const [recents, setRecents] = useState<RecentFolder[]>([]);
  const [suggestIdx, setSuggestIdx] = useState(0);

  useEffect(() => {
    if (!editingPath) return;
    let cancelled = false;
    getRecentFolders(host).then((r) => { if (!cancelled) setRecents(r); });
    return () => { cancelled = true; };
  }, [editingPath, host]);

  const suggestions = useMemo(() => {
    if (!editingPath) return [];
    // Absolute paths are a direct jump — no suggestions needed once it looks like one.
    const q = pathQuery.trim();
    if (!q || q.startsWith('/') || q.startsWith('~')) return [];
    return fuzzyMatchRecents(q, recents).slice(0, 8);
  }, [editingPath, pathQuery, recents]);

  const commitPath = useCallback((raw: string) => {
    // The field shows the home as ~ (tildePath above): the same folder is not a new root.
    const next = untildePath(raw.trim(), hostHome);
    setEditingPath(false);
    setPathQuery('');
    if (!next || next === root) return;
    directoryIntentRevisionRef.current++;
    rootIntentRevisionRef.current++;
    resetGenRef.current++;
    inFlightRef.current = new Set();
    directoryReadRevisionsRef.current.clear();
    setLoadingPaths(new Set());
    rootRestoreRevisionRef.current = directoryIntentRevisionRef.current;
    canonicalRootFromRef.current = null;
    setRoot(next);
    setOpenRoots(new Set([next]));
    setChildrenMap(new Map());
    freshDirsRef.current = new Set();
    setStalePaths(new Set());
    setStaleErrors(new Map());
    // Selection survives the jump for the same reason as goUp: the memory is
    // scope-keyed, so clearing it here would just flash the empty preview pane.
    // Typing a FILE path still wins — loadDir's res.selectedFile is explicit.
    setFocusedDir(null);
    pendingValidateRef.current = null;
    void loadDir(next, { isRoot: true, restoreExpanded: true });
  }, [root, loadDir, hostHome]);

  // ── Right-click menu (Walnut's own, not the browser's) ────────────────────
  const navigate = useStableNavigate();
  const { canReveal, reveal, error: revealError, clearError: clearRevealError } = useRevealFile(host);
  // Files with unsaved edits parked in the draft store (survives closing the pane).
  const draftPaths = useFileDraftPaths(host);
  // Hovering a file row reads it ahead of the click, into the same content cache
  // the viewer paints from.
  const prefetch = useFileContentPrefetch(host);
  const [ctxMenu, setCtxMenu] = useState<FileTreeContextTarget | null>(null);

  const openContextMenu = useCallback((
    e: React.MouseEvent,
    node: { path: string; type: 'dir' | 'file'; isRoot?: boolean; relativeRoot?: string },
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const point = { x: e.clientX, y: e.clientY };
    // Open immediately (a right-click must never feel laggy); the vault-note
    // check is async (notesDir fetch) and patches "Open in Notes" in when it
    // resolves — for the same target only, so a fast re-click can't cross-fill.
    setCtxMenu({ point, path: node.path, type: node.type, isRoot: node.isRoot, relativeRoot: node.relativeRoot });
    if (node.type === 'file') {
      void vaultRelativeNotePath(node.path, host).then((rel) => {
        if (!rel) return;
        setCtxMenu((cur) => (cur && cur.path === node.path ? { ...cur, notePath: rel } : cur));
      }).catch(() => { /* not a note — menu just lacks the item */ });
    }
  }, [host]);

  // Jump target of a positioned navigation (reference row / lined history stop):
  // open that file at that line in the preview pane. `term` is the symbol that
  // was jumped to — the preview flashes it so the eye lands on the keyword, not
  // just the line. Rides separate state — `initialLine` is the mount deep link.
  const [refLine, setRefLine] = useState<{ file: string; line: number; term?: string } | null>(null);

  const selectFile = useCallback((filePath: string) => {
    setFocusedDir(parentPath(filePath));
    // A plain tree click is NOT a positioned jump — drop any leftover reference
    // target, or reopening the same file would re-land on the old jump line.
    setRefLine(null);
    commitSelection(filePath);
  }, [commitSelection]);

  // ── File mutations (create / rename / duplicate / delete) ─────────────────
  // All the API calls + tree-state repair live in the hook; this component only
  // renders `editing` as a row and hands the menu its callbacks.
  // A renamed/deleted DIRECTORY invalidates more than its parent's listing: its
  // own persisted record and every descendant's still point at a path that no
  // longer exists, and re-listing the parent can't see any of them. The mutation
  // hook reports the affected dir paths; dropping the subtree is our business.
  const forgetCachedSubtrees = useCallback((paths: string[]) => {
    for (const p of paths) void deleteCachedDirListsUnder(host, p);
  }, [host]);

  const {
    editing, editError, pendingNotice, startCreate, startRename, cancelEdit, commitEdit, duplicate, remove,
  } = useFileTreeMutations({
    host, loadDir, childrenMapRef, rootPathsRef, selectedFileRef, scopeRef, historyRef,
    lsExpandedKeyRef: lsKeyRef, lsOpenRootsKeyRef,
    setExpanded, setChildrenMap, setOpenRoots, setHistory, commitSelection, selectFile,
    onDirPathsChanged: forgetCachedSubtrees,
  });
  // A pending delete or duplicate's line: its × takes it away now (the tree re-lists on its own).
  const pendingLine = useLineClose(pendingNotice);

  // WHERE the edit row renders. A dir can be visible in more than one open root
  // section (a changed-repo section overlapping the cwd tree), and rendering the
  // input in each of them would put two focused inputs on screen — so the first
  // section that shows the target wins, and a target that is only a section
  // HEADER (its children are rows, it is not) renders above its children.
  const editTarget = editing ? (editing.kind === 'rename' ? editing.path : editing.parentDir) : null;
  const editAnchor = useMemo<{ rootPath: string; asRow: boolean } | null>(() => {
    if (!editTarget) return null;
    for (const s of rootSections) {
      if (!openRoots.has(s.path)) continue;
      if (rowsByRoot.get(s.path)?.some((n) => n.path === editTarget)) {
        return { rootPath: s.path, asRow: true };
      }
    }
    const section = rootSections.find((s) => s.path === editTarget);
    return section ? { rootPath: section.path, asRow: false } : null;
  }, [editTarget, rootSections, rowsByRoot, openRoots]);

  const runTreeMutation = useCallback(async (run: () => Promise<void>) => {
    directoryIntentRevisionRef.current++;
    mutationPendingRef.current += 1;
    mutationRevisionRef.current += 1;
    try { await run(); }
    finally {
      mutationPendingRef.current -= 1;
      mutationRevisionRef.current += 1;
    }
  }, []);

  const renderEditRow = useCallback((depth: number) => {
    if (!editing) return null;
    const currentName = editing.kind === 'rename' ? lastSegment(editing.path) : '';
    // Rename preselects the STEM (VS Code): typing replaces the name and keeps
    // the extension. Dirs and dotfiles have no stem to isolate — select it all.
    const dot = currentName.lastIndexOf('.');
    const stemLength = editing.kind === 'rename' && editing.type === 'file' && dot > 0
      ? dot
      : undefined;
    return (
      <FileTreeEditRow
        // Keyed on the edit identity: switching New File → New Folder (or to a
        // different target) must REMOUNT, or the input keeps the old typed value
        // and never re-runs its focus/select effect.
        key={`${editing.kind}:${editTarget ?? ''}`}
        kind={editing.kind}
        depth={depth}
        initialValue={currentName}
        entryType={editing.kind === 'rename' ? editing.type : undefined}
        stemLength={stemLength}
        error={editError}
        onCommit={(name) => { void runTreeMutation(() => commitEdit(name)); }}
        onCancel={cancelEdit}
      />
    );
  }, [editing, editTarget, editError, commitEdit, cancelEdit, runTreeMutation]);

  // ── Browser-style Back / Forward over the files read in this scope ─────────
  // Both buttons move the index WITHOUT pushing (that would truncate the tail —
  // the classic broken-back-button bug), and load the target's parent dir so the
  // tree row is visible/selected when you land there, exactly like a tree click.
  const canGoBack = history.index > 0;
  const canGoForward = history.index >= 0 && history.index < history.entries.length - 1;
  // Nothing open: the last few files read here, newest first, one click back in.
  const recentFiles = useMemo(() => {
    const out: { path: string; at?: number }[] = [];
    for (let i = history.entries.length - 1; i >= 0 && out.length < 3; i--) {
      const e = history.entries[i]!;
      if (!out.some((r) => r.path === e.path)) out.push({ path: e.path, at: e.at });
    }
    return out;
  }, [history.entries]);

  const navigateHistory = useCallback((delta: -1 | 1) => {
    const cur = historyRef.current;
    const nextIdx = cur.index + delta;
    const target = cur.entries[nextIdx];
    if (!target) return;
    selectionRevisionRef.current++;
    directoryIntentRevisionRef.current++;
    const next = { entries: cur.entries, index: nextIdx };
    historyRef.current = next;
    setHistory(next);
    saveFileHistory(host, scopeRef.current, next);
    selectedFileRef.current = target.path;
    setSelectedFile(target.path);
    setFocusedDir(parentPath(target.path));
    saveSelectedFile(host, scopeRef.current, target.path);
    // A stop recorded with a line (reference jump / stamped departure) returns
    // to that exact position; un-lined stops resume via the scroll memory.
    setRefLine(target.line ? { file: target.path, line: target.line } : null);
    const dir = parentPath(target.path);
    if (!childrenMapRef.current.has(dir)) void loadDirRef.current?.(dir);
  }, [host]);

  // ── Reference search (cmd+click an identifier in the preview) ──────────────
  // The panel lives HERE (a third column of the explorer body) so a match click
  // can reuse the normal file-open path — history, tree reveal, everything.
  const [refState, setRefState] = useState<{
    symbol: string; fromFile: string; loading: boolean; result: ReferencesResponse | null; error: string | null;
  } | null>(null);
  const refSeqRef = useRef(0);

  const openReference = useCallback((file: string, lineNum: number, term?: string) => {
    setRefLine({ file, line: lineNum, term });
    setFocusedDir(parentPath(file));
    commitSelectionRef.current(file, { line: lineNum });
  }, []);

  /** Editor-style history: before a positioned jump leaves, pin the departure
   *  line on the CURRENT entry so Back returns to the exact spot, not just the
   *  file. Plain scrolls don't stamp (the scroll memory owns those). */
  const stampDeparture = useCallback((fromFile: string, fromLine: number) => {
    const next = stampFileHistoryLine(historyRef.current, fromFile, fromLine);
    if (next === historyRef.current) return;
    historyRef.current = next;
    setHistory(next);
    saveFileHistory(host, scopeRef.current, next);
  }, [host]);

  const handleSymbolLookup = useCallback((symbol: string, fromFile: string, fromLine?: number) => {
    if (fromLine) stampDeparture(fromFile, fromLine);
    const seq = ++refSeqRef.current;
    setRefState({ symbol, fromFile, loading: true, result: null, error: null });
    fetchReferences(fromFile, symbol, host)
      .then((res) => {
        if (refSeqRef.current !== seq) return; // a newer lookup superseded this one
        // Exactly one definition somewhere else → jump straight there (VS Code
        // behavior); the panel still opens so the reader keeps the full picture.
        setRefState({ symbol, fromFile, loading: false, result: res, error: null });
        const defs = res.matches.filter((m) => m.kind === 'def');
        if (defs.length === 1 && defs[0]!.file !== fromFile) {
          openReference(defs[0]!.file, defs[0]!.line, symbol);
        }
        log.info('file-explorer', 'reference lookup', {
          symbol, fromFile, host, matches: res.matches.length, tool: res.tool, truncated: res.truncated,
        });
      })
      .catch((err) => {
        if (refSeqRef.current !== seq) return;
        setRefState({ symbol, fromFile, loading: false, result: null, error: err instanceof Error ? err.message : String(err) });
      });
  }, [host, openReference, stampDeparture]);

  const closeReferences = useCallback(() => {
    refSeqRef.current += 1;
    setRefState(null);
  }, []);

  // Esc closes the panel (capture so the fullscreen/overlay handlers don't eat it).
  useEffect(() => {
    if (!refState) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeReferences(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [refState, closeReferences]);

  // ⌘/Ctrl + [ / ] — the shortcut every editor and browser uses. Listened on
  // window, NOT on the explorer subtree: tree rows are plain divs with no
  // tabindex, so nothing inside here ever holds focus and a local listener would
  // simply never fire. Guards: text fields keep their brackets, and when more
  // than one explorer is mounted the keys only drive the focused one.
  const explorerRef = useRef<HTMLDivElement | null>(null);
  // The tree follows the explorer's width (autoTreeWidth) until the user drags it.
  useLayoutEffect(() => {
    const el = explorerRef.current;
    if (!el || userSizedRef.current) return;
    const fit = () => { if (!userSizedRef.current) setTreeWidth(autoTreeWidth(el.clientWidth)); };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key !== '[' && e.key !== ']') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const el = explorerRef.current;
      if (!el) return;
      if (document.querySelectorAll('.session-file-explorer').length > 1
        && !el.contains(document.activeElement)) return;
      e.preventDefault();
      navigateHistory(e.key === '[' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigateHistory]);

  // The path, the folder's tools and the ‹ › are split by what each part acts
  // on, so no full-width bar sits over both columns and the document comes first:
  // the tree gets a head with its folder, ↑, Refresh and hidden files; the
  // file side gets the document bar (FileContentView), which starts with the
  // tree toggle, ‹ › and the path of what is open.
  const shownPath = selectedFile ?? focusedDir ?? root;
  const pathEditRef = useRef<HTMLDivElement>(null);
  // The path field and its list of recent folders (a portal, PathSuggestions) are one layer
  // while the field is open: Escape gives the edit up, list and all. A press outside is the
  // field's blur, which commits what was typed (onBlur below), so the layer leaves it alone.
  useOverlayLayer({
    open: editingPath,
    refs: [pathEditRef],
    trapFocus: false,
    passOutsideClick: true,
    onClose: (reason) => {
      if (reason !== 'escape') return;
      setEditingPath(false);
      setPathQuery('');
    },
  });
  // The crumbs give the file's name the room first: folders drop from the start
  // (the "…" crumb stands for them) while the name would be cut, rather than
  // every segment squeezing down to a letter (measured at a 700px window:
  // "… › p › e › doc-bar-na…").
  const crumbsRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = crumbsRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const fit = () => {
      const folders = Array.from(el.querySelectorAll<HTMLElement>('.sfe-crumb:not(.is-last)'));
      const name = el.querySelector<HTMLElement>('.sfe-crumb.is-last .sfe-crumb-text');
      for (const f of folders) delete f.dataset.dropped;
      const cut = () => (name ? name.scrollWidth > name.clientWidth + 1 : false) || el.scrollWidth > el.clientWidth + 1;
      for (const f of folders) {
        if (!cut()) break;
        if (f.textContent === '…') continue;
        f.dataset.dropped = 'true';
      }
    };
    fit();
    // A resize drops crumbs on the next frame: dropping one changes the crumbs box's own width.
    const later = frameLater(fit);
    const ro = new ResizeObserver(later);
    ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => { ro.disconnect(); later.cancel(); };
  }, [shownPath, editingPath, selectedFile]);
  const pathEditor = (
    <>
      {editingPath ? (
        <div className="sfe-path-edit" ref={pathEditRef}>
          <input data-no-draft="picker"
            className="sfe-root-path-input"
            // The home reads ~ here as in the crumbs; commitPath reads it back (untildePath).
            defaultValue={hostHome ? tildePath(focusedDir ?? root, hostHome) : focusedDir ?? root}
            autoFocus
            // Opens on the folder shown, selected, so a path typed in replaces it
            // instead of landing after it (which would join two paths into one invalid path).
            onFocus={(e) => e.currentTarget.select()}
            spellCheck={false}
            placeholder="Absolute path, or type to fuzzy-match recent folders"
            onChange={(e) => { setPathQuery(e.target.value); setSuggestIdx(0); }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && suggestions.length) { e.preventDefault(); setSuggestIdx((i) => Math.min(i + 1, suggestions.length - 1)); }
              else if (e.key === 'ArrowUp' && suggestions.length) { e.preventDefault(); setSuggestIdx((i) => Math.max(i - 1, 0)); }
              else if (e.key === 'Enter') {
                e.preventDefault();
                const picked = suggestions[suggestIdx];
                commitPath(picked ? picked.path : (e.target as HTMLInputElement).value);
              }
            }}
            onBlur={(e) => {
              // Let a suggestion mousedown win over blur-commit.
              const val = (e.target as HTMLInputElement).value;
              setTimeout(() => { if (editingPath) commitPath(val); }, 150);
            }}
          />
          {suggestions.length > 0 && (
            <PathSuggestions
              anchorRef={pathEditRef}
              paths={suggestions.map((s) => s.path)}
              active={suggestIdx}
              onPick={commitPath}
            />
          )}
        </div>
      ) : (
        <button
          type="button"
          ref={crumbsRef}
          className="sfe-root-path sfe-crumbs"
          title={`${shownPath}: click to type a path (fuzzy-matches recent folders)`}
          onClick={() => setEditingPath(true)}
        >
          {/* With no file open the tree already names its folder: the bar offers the path
              field instead of a second copy of the same place. */}
          {/* In a narrow bar it is its folder icon alone, named on hover (the header rule: a button folds to its icon). */}
          {!selectedFile ? <span className="sfe-crumb is-last sfe-goto"><span className="header-fit-icon sfe-goto-icon" aria-hidden="true">{ICON_FOLDER}</span><span className="sfe-crumb-text sfe-goto-label">Go to a folder…</span></span>
            : pathCrumbs(tildePath(shownPath, hostHome)).map((seg, idx, all) => (
            <span key={idx} className={`sfe-crumb${idx === all.length - 1 ? ' is-last' : ''}`}>
              {idx > 0 && <span className="sfe-crumb-sep" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>}
              <span className="sfe-crumb-text">{seg}</span>
            </span>
          ))}
        </button>
      )}
    </>
  );
  const navLead = (
    <div className="sfe-nav-lead">
      {/* VS Code-style layout toggle: window glyph, left compartment filled
          while the tree shows. A fixed spot at the start of the bar: the
          floating chevron + collapsed rail were unfindable/unreadable. */}
      <button
        type="button"
        data-choice-exempt="layout tool button with a panel glyph that shows or hides a pane, not a disclosure row"
        className="btn btn-icon btn-ghost sfe-btn sfe-tree-toggle"
        onClick={toggleTreeCollapsed}
        title={treeCollapsed ? 'Show file tree' : 'Hide file tree'}
        aria-label={treeCollapsed ? 'Show file tree' : 'Hide file tree'}
        aria-expanded={!treeCollapsed}
      >
        {treeCollapsed ? ICON_PANEL_LEFT : ICON_PANEL_LEFT_FILLED}
      </button>
      {/* ‹ › only once there is somewhere to go: two greyed arrows on every
          first open took the room the file's name needs. */}
      {(canGoBack || canGoForward) && <div className="sfe-nav-group">
        <button
          type="button"
          className="btn btn-icon btn-ghost sfe-btn sfe-nav-btn"
          onClick={() => navigateHistory(-1)}
          disabled={!canGoBack}
          title={canGoBack ? `Back to ${lastSegment(history.entries[history.index - 1]!.path)} (⌘[)` : 'Back (no earlier file)'}
          aria-label="Back to the previously viewed file"
        >{ICON_CHEVRON_LEFT}</button>
        <button
          type="button"
          className="btn btn-icon btn-ghost sfe-btn sfe-nav-btn"
          onClick={() => navigateHistory(1)}
          disabled={!canGoForward}
          title={canGoForward ? `Forward to ${lastSegment(history.entries[history.index + 1]!.path)} (⌘])` : 'Forward (no later file)'}
          aria-label="Forward to the next viewed file"
        >{ICON_CHEVRON_RIGHT}</button>
      </div>}
      {/* On a phone the tree and the file take turns: with no file open the
          tree's head holds the path instead (one editor on screen, never two). */}
      {!(phone && !selectedFile) && pathEditor}
      {onHostNote && (
        <span
          className="badge sfe-host-chip"
          data-testid="sfe-host-chip"
          title={onHostNote.found ? `Walnut found this file on ${fileHostName}.` : `This file is on ${fileHostName}; the session runs on ${sessionHostName}.`}
        >
          <span>on {fileHostName}</span>
        </span>
      )}
    </div>
  );
  const headIsHome = folderNameIn(focusedDir ?? root, hostHome) === '~';
  const treeHead = (
    <div className="sfe-tree-head" data-fit-header="">
      {phone && !selectedFile && editingPath ? pathEditor : (
        <button
          type="button"
          className="sfe-tree-head-name"
          data-fit-title=""
          onClick={() => setEditingPath(true)}
          title={`In ${parentPath(focusedDir ?? root)}: click to type a path`}
        >
          {/* Where the folder below lives (its parent's name); the folder itself
              is the tree's first row. The home lives nowhere worth naming ("in homes",
              "in Users"), so its head names the home itself. */}
          {headIsHome ? HOME_FOLDER_LABEL : <><span className="sfe-tree-head-in">in</span>{homeFolderWords(folderNameIn(parentPath(focusedDir ?? root), hostHome))}</>}
        </button>
      )}
      <span className="sfe-tree-head-tools" data-fit-actions="">
        <button type="button" className="btn btn-icon btn-ghost sfe-btn" onClick={goUp} title="Go to parent directory" aria-label="Go to parent directory">
          {ICON_ARROW_UP}
        </button>
        <button
          type="button"
          className={`btn btn-icon btn-ghost sfe-btn sfe-refresh-btn${refreshing ? ' is-refreshing' : ''}`}
          onClick={handleRefresh}
          title="Refresh: re-list folders and reload the open file"
          aria-label="Refresh file panel"
        >
          {ICON_REFRESH}
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost sfe-btn"
          onClick={() => setShowHidden((v) => !v)}
          aria-pressed={showHidden}
          aria-label="Show hidden files"
          title={showHidden ? 'Hidden files are shown: click to hide them' : 'Show hidden files'}
        >
          {ICON_EYE}
        </button>
      </span>
    </div>
  );
  // A tight bar has no room for ‹ ›; they lead its ⋯ instead (keyboard ⌘[ ⌘]
  // does not reach a touch screen, nor an editor that has the focus).
  const navMenuItems: ContextMenuItem[] = !(canGoBack || canGoForward) ? [] : [
    {
      key: 'back',
      label: canGoBack ? `Back to ${lastSegment(history.entries[history.index - 1]!.path)}` : 'Back',
      icon: ICON_CHEVRON_LEFT,
      disabled: !canGoBack,
      onSelect: () => navigateHistory(-1),
    },
    {
      key: 'forward',
      label: canGoForward ? `Forward to ${lastSegment(history.entries[history.index + 1]!.path)}` : 'Forward',
      icon: ICON_CHEVRON_RIGHT,
      disabled: !canGoForward,
      onSelect: () => navigateHistory(1),
    },
  ];
  const refreshItem: ContextMenuItem[] = [
    { key: 'refresh', label: 'Refresh', icon: ICON_REFRESH, title: 'Re-list folders and reload the open file', onSelect: handleRefresh },
    // The only way back to "No file open" (and its Recent list) on the desktop.
    // Unsaved text is safe: the view flushes its draft and its pending write on unmount.
    { key: 'close-file', label: 'Close file', icon: ICON_CLOSE, onSelect: () => commitSelection(null) },
  ];

  // The deep link's file: `cwd` itself, or what the host resolved it to (`~/x:5` opens `/home/u/x`).
  const deepLinked = openedOn;

  // Nothing open beside a shown tree (desktop): the tree takes the room and the preview shrinks
  // to its hint, with no divider to drag; the tree's own width (auto or dragged) returns with a file.
  const noFileBeside = !phone && !selectedFile && !treeCollapsed;
  const bodyMode = phone ? (selectedFile ? ' is-phone-file' : ' is-phone-tree') : noFileBeside ? ' is-no-file' : '';

  return (
    <div className="session-file-explorer" ref={explorerRef}>
      <div className={`session-file-explorer-body${bodyMode}`}>
        {!treeCollapsed && (
        <div
          className="session-file-explorer-tree"
          ref={treeRef}
          style={{ width: `${treeWidth}px` }}
          // Empty background: every row handler stopPropagations, so anything
          // reaching here is the blank space — right-clicking it targets the tree
          // ROOT, which is what makes "New File… at the cwd" reachable with no row.
          onContextMenu={(e) => openContextMenu(e, { path: root, type: 'dir', isRoot: true, relativeRoot: root })}
        >
          {treeHead}
          {rootError && <div className="sfe-error">{rootError}</div>}
          {/* A delete/duplicate the server answered 202 for: still running on the
              host. Muted, not red — nothing failed, the tree re-lists on its own. */}
          {pendingLine.shown && (
            <div className="sfe-notice sfe-notice-pending" role="status">
              {pendingNotice}
              <NoticeClose onClose={pendingLine.close} label="Hide this line" testId="sfe-pending-close" className="sfe-notice-close" />
            </div>
          )}
          {/* Cached rows are on screen and the refetch failed. Muted, not red, and
              NOT in place of the tree: a listing from two minutes ago is far more
              useful than an error pane where the files used to be. */}
          {staleClose.shown(root) && (
            <div className="sfe-notice" title={staleErrors.get(root)}>
              Showing the last known contents — the refresh didn't get through.
              <NoticeClose onClose={() => staleClose.close(root)} label="Hide this note until the next failed refresh" testId="sfe-stale-close" className="sfe-notice-close" />
            </div>
          )}
          {/* Only a GENUINE miss gets a note (the errno-replacement contract).
              A successful heal ("found it nearby") explains itself — the tree
              is already showing the right folder, so a banner is just noise
              (2026-08-18 feedback). Dismissible either way. */}
          {missingShown && (
            <div className="sfe-notice" data-testid="sfe-missing-note">
              {missingShown}
              {onMissingRetry && <button type="button" className="btn btn-sm" data-testid="sfe-missing-retry" onClick={onMissingRetry}>Try again</button>}
              <NoticeClose onClose={() => setMissingShown(null)} label="Dismiss path notice" testId="sfe-missing-close" className="sfe-notice-close" />
            </div>
          )}
          {notFound && (
            <div className="sfe-notice" title={notFound}>
              Couldn't find <code>{notFound}</code> — showing the nearest folder.
              <NoticeClose onClose={() => setNotFound(null)} label="Dismiss path notice" testId="sfe-not-found-close" className="sfe-notice-close" />
            </div>
          )}
          {rootSections.map((section) => {
            const isOpen = openRoots.has(section.path);
            const rows = rowsByRoot.get(section.path) ?? [];
            const isRootLoading = loadingPaths.has(section.path);
            const editRowHere = !!editAnchor && !editAnchor.asRow && editAnchor.rootPath === section.path;
            return (
              <div key={section.path} className="sfe-root-section" data-root-path={section.path}>
                <div
                  className={`session-file-explorer-node sfe-root-header${section.kind === 'changed' ? ' sfe-root-changed' : ''}`}
                  onClick={() => toggleRoot(section.path)}
                  onContextMenu={(e) => openContextMenu(e, {
                    path: section.path, type: 'dir', isRoot: true, relativeRoot: section.path,
                  })}
                  title={section.path}
                >
                  <span className="sfe-arrow" data-state={isRootLoading ? 'loading' : isOpen ? 'open' : 'closed'}>
                    {isRootLoading ? '…' : <DisclosureChevron open={isOpen} />}
                  </span>
                  <span className="sfe-icon" data-kind="dir">{ICON_FOLDER}</span>
                  <span className={`sfe-name wn-title${section.prefix ? ' sfe-name-ctx' : ''}`}>
                    {section.prefix && <span className="sfe-name-prefix">{section.prefix}/</span>}
                    <span className="sfe-name-base">{section.label}</span>
                  </span>
                  {section.fileCount != null && section.fileCount > 0 && (
                    <span className="sfe-size badge sfe-changed-badge"><span>{section.fileCount} changed</span></span>
                  )}
                </div>
                {/* A create straight into this root: first row under the header. */}
                {isOpen && editRowHere && renderEditRow(1)}
                {isOpen && !rootError && isRootLoading && rows.length === 0 && (
                  <LoadingState size="row" className="sfe-tree-state" title="Loading files…" />
                )}
                {isOpen && childrenMap.has(section.path) && rows.length === 0 && !editRowHere && (
                  <EmptyState size="row" className="sfe-tree-state" title="Empty folder" />
                )}
                {isOpen && rows.map((node) => {
                  const isExpanded = expanded.has(node.path);
                  const isSelected = node.type === 'file' && selectedFile === node.path;
                  const isLoading = loadingPaths.has(node.path);
                  const err = errorPaths.get(node.path);
                  // Mutually exclusive with `err`: loadDir's catch picks one.
                  const staleNote = staleErrors.get(node.path);
                  const anchored = !!editAnchor && editAnchor.asRow && editAnchor.rootPath === section.path;
                  const isRenaming = anchored && editing?.kind === 'rename' && editing.path === node.path;
                  const createsHere = anchored && !!editing && editing.kind !== 'rename'
                    && editing.parentDir === node.path;
                  return (
                    <div key={node.path}>
                      {isRenaming ? renderEditRow(node.depth) : (
                      <div
                        className={`session-file-explorer-node${isSelected ? ' selected' : ''}`}
                        style={{ paddingLeft: `${8 + node.depth * 14}px` }}
                        onClick={() => {
                          if (node.type === 'dir') toggleDir(node);
                          // Remember the file being read so reopening the panel resumes here.
                          else selectFile(node.path);
                        }}
                        onContextMenu={(e) => openContextMenu(e, { ...node, relativeRoot: section.path })}
                        // Resting on a file row is the earliest signal it is about
                        // to be opened; the read finishes before the click lands.
                        // Bounded in useFileContentPrefetch (dwell, one in flight,
                        // raw kinds and big files skipped, once per path).
                        onMouseEnter={node.type === 'file'
                          ? () => prefetch.hover(node.path, node.size)
                          : undefined}
                        onMouseLeave={node.type === 'file' ? prefetch.cancel : undefined}
                        title={node.path}
                      >
                        <span
                          className="sfe-arrow"
                          data-state={node.type !== 'dir' ? undefined : isLoading ? 'loading' : isExpanded ? 'open' : 'closed'}
                        >
                          {node.type === 'dir' ? (isLoading ? '…' : <DisclosureChevron open={isExpanded} />) : null}
                        </span>
                        <span className="sfe-icon" data-kind={node.type}>{node.type === 'dir' ? ICON_FOLDER : ICON_FILE}</span>
                        <span className="sfe-name wn-title">{node.name}</span>
                        {/* Unsaved edits live in the draft store, not in this pane, so a
                            file can hold work while its editor is closed — the dot is the
                            only way to find it again. */}
                        {node.type === 'file' && draftPaths.has(node.path) && (
                          <span className="sfe-draft-dot wn-text-icon" title="Unsaved changes">{ICON_STATE_DOT}</span>
                        )}
                        {/* size is local-only — daemon fs.ls returns just {name,type} for remote */}
                        {node.type === 'file' && node.size != null && (
                          <span className="sfe-size">{formatSize(node.size)}</span>
                        )}
                      </div>
                      )}
                      {/* A create INTO this dir: first row under it, one level deeper. */}
                      {createsHere && renderEditRow(node.depth + 1)}
                      {err && (
                        <div className="sfe-error" style={{ paddingLeft: `${8 + (node.depth + 1) * 14}px` }}>{err}</div>
                      )}
                      {staleNote && isExpanded && staleClose.shown(node.path) && (
                        <div
                          className="sfe-notice"
                          style={{ paddingLeft: `${8 + (node.depth + 1) * 14}px` }}
                          title={staleNote}
                        >
                          Showing the last known contents.
                          <NoticeClose onClose={() => staleClose.close(node.path)} label="Hide this note until the next failed refresh" testId="sfe-stale-close" className="sfe-notice-close" />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        )}

        {!treeCollapsed && !noFileBeside && (
        <div
          className="sfe-divider"
          onPointerDown={onDividerPointerDown}
          title="Drag to resize"
          role="separator"
          aria-orientation="vertical"
        />
        )}

        {/* data-time-file: the file the user's input was on (time tracking, kept on this Mac). */}
        <div className="session-file-explorer-preview" data-time-file={selectedFile ?? undefined}>
          {selectedFile ? (
            <FileContentView
              key={selectedFile}
              path={selectedFile}
              host={host}
              // Live Edit uses it to hear this session's agent writing the open
              // file (session:tool-use/result) and pull those bytes in.
              sessionId={sessionId}
              // Reference jumps ride refLine; the mount-time deep link keeps initialLine.
              line={refLine?.file === selectedFile ? refLine.line : (deepLinked ? initialLine : undefined)}
              lineEnd={refLine?.file === selectedFile ? undefined : (deepLinked ? initialEndLine : undefined)}
              lineTerm={refLine?.file === selectedFile ? refLine.term : (deepLinked ? initialTerm : undefined)}
              reloadToken={reloadToken}
              onSelectCode={onSelectCode}
              onSymbolLookup={handleSymbolLookup}
              // A link inside an HTML preview to another file opens it exactly
              // like a tree click: history stop, tree reveal, its own viewer.
              onOpenPath={selectFile}
              // A save changes the file's size on disk, so the tree's size column
              // is now stale — re-list just that file's directory (not the whole
              // tree: a full Refresh would also reload the file we just wrote).
              onSaved={(saved) => { void loadDir(parentPath(saved), { noCache: true }); }}
              barLeading={navLead}
              barTrailing={barRightSlot}
              extraMenuItems={refreshItem}
              tightMenuItems={navMenuItems}
            />
          ) : (
            <div className="sfe-preview-empty-wrap">
              <div className="fv-html-toolbar fv-doc-bar sfe-empty-bar">
                <div className="fv-doc-bar-lead">{navLead}</div>
                <div className="fv-doc-bar-tools" />
                {barRightSlot}
              </div>
              <EmptyState size="pane" icon={ICON_FILE} title="No file open" hint="Choose a file from the folder on the left." testId="sfe-preview-empty">
                {recentFiles.length > 0 && (
                  <div className="sfe-recent" data-testid="sfe-recent">
                    <span className="sfe-recent-label">Recent</span>
                    <div className="sfe-recent-list">
                    {recentFiles.map(({ path: p, at }) => (
                      <button key={p} type="button" className="sfe-recent-file" title={p} onClick={() => selectFile(p)}>
                        <span className="sfe-icon" data-kind="file">{ICON_FILE}</span>
                        <span className="sfe-recent-text">
                          <span className="sfe-recent-name wn-title">{lastSegment(p)}</span>
                          {/* Its folder, so two README.md stay two different rows; the
                              time only when the visit was recorded with one. */}
                          <span className="sfe-recent-dir">
                            {tildePath(parentPath(p), hostHome).split('/').filter(Boolean).slice(-2).join('/') || '/'}
                            {at ? ` · ${timeAgo(new Date(at).toISOString(), { long: true })}` : ''}
                          </span>
                        </span>
                      </button>
                    ))}
                    </div>
                  </div>
                )}
              </EmptyState>
            </div>
          )}
        </div>

        {refState && (
          <ReferencePanel
            symbol={refState.symbol}
            currentFile={refState.fromFile}
            result={refState.result}
            loading={refState.loading}
            error={refState.error}
            onOpen={(file, lineNum) => openReference(file, lineNum, refState.symbol)}
            onClose={closeReferences}
          />
        )}
      </div>

      {ctxMenu && (
        <FileTreeContextMenu
          target={ctxMenu}
          onClose={() => setCtxMenu(null)}
          onOpen={selectFile}
          onOpenInNotes={(rel) => navigate(`/notes?path=${encodeURIComponent(rel)}`)}
          onOpenInNewTab={(p) => openPopout('file', { path: p, host })}
          onDownload={(p) => { window.location.href = downloadFileUrl(p, host); }}
          onReveal={reveal}
          canReveal={canReveal}
          onNewFile={(dir) => { directoryIntentRevisionRef.current++; startCreate(dir, 'create-file'); }}
          onNewFolder={(dir) => { directoryIntentRevisionRef.current++; startCreate(dir, 'create-dir'); }}
          onRename={(p) => { directoryIntentRevisionRef.current++; startRename(p, ctxMenu.type); }}
          onDuplicate={(p) => { void runTreeMutation(() => duplicate(p, ctxMenu.type)); }}
          onDelete={(p, t) => { void runTreeMutation(() => remove(p, t)); }}
        />
      )}
      {revealError && (
        <div className="sfe-reveal-error" role="alert" onClick={clearRevealError} title="Click to dismiss">
          {revealError}
        </div>
      )}
    </div>
  );
}
