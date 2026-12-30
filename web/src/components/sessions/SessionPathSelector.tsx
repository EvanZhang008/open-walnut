/**
 * SessionPathSelector — popover above chat input for picking a working directory.
 *
 * Four-state input model (see path-selector/input-model.ts): history browse,
 * dir-browse (trailing /), segment fuzzy completion, scoped keyword search. A
 * bare word also lists the home folder (path-selector/home-folders.ts).
 * Unified ranking (path-selector/ranking.ts): history/frecency first, then
 * leaf-hit > mid-hit, prefix > substring > subsequence. All-tab fans out live
 * listings to every host in parallel (path-selector/useLiveDirs.ts).
 *
 * Extras: ghost-text inline completion (ArrowRight accepts), Option+Backspace
 * deletes the last path segment, "create & start" for nonexistent leaf dirs,
 * hidden dirs shown only when the typed segment starts with '.'. Plain Enter
 * drills, uses the typed folder, or creates it (path-selector/enter-action.ts); a
 * tab with no history leads its home listing with Quick access (quick-access.ts).
 */
import { ICON_CHECK, ICON_CLOSE, ICON_RETURN } from '@/components/common/Icons';
import { knownHomeOf, rememberHostHome } from '@/utils/home-folder';
import { homeFromListing, keptFieldPath, resolvedFieldPath, shownFieldPath } from './path-selector/field-home';
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import type { WorkingDirEntry } from '@/api/sessions';
import type { SessionEffort, SessionMode, TaskPriority } from '@open-walnut/core';
import type { FocusTier } from '@/api/focus';
import type { LaunchEngine, LaunchMemory } from '@/utils/engines';
import { classifyInput, resolveSpaceAmbiguity, deleteLastSegment, ghostSuffix, segmentCompletion, pathValidity, liveListingPrefix, restartTypedPath, HOME_LISTING_DIR, type InputState } from './path-selector/input-model';
import { enterAction } from './path-selector/enter-action';
import { buildQuickAccessSections } from './path-selector/quick-access';
import { rankCandidates, buildSections, type Candidate, type RankedItem } from './path-selector/ranking';
import { useLiveDirs, type HostLiveState } from './path-selector/useLiveDirs';
import type { HostDot } from '@open-walnut/host-problem';
import { useWorkingDirs } from './path-selector/useWorkingDirs';
import { buildHomeFolderSections, homeSearchHostStates } from './path-selector/home-folders';
import { hydrateHostStatus } from '@/hooks/useHostStatus';
import { openHostSettings } from '@/utils/host-settings-nav';
import { ALL_TAB, REMOVED_TAB, buildHostTabs, confirmedHistoryRow, historyForTab, hostOfTab, tabInfersHost, usePickerHostView, withPodTabs, type HostTab, type TakenRow } from './path-selector/host-tabs';
import { FoundHostNote, HostNote, HostTabBar, RemoteOffNote, RemovedHostsNote } from './path-selector/HostNote';
import { capHistorySections, isMoreRow } from './path-selector/history-cap';
import { useHistoryCap } from './path-selector/useHistoryCap';
import { GhostTextInput } from './path-selector/GhostTextInput';
import { PathList, type PathListEmpty } from './path-selector/PathList';
import { freshLauncherMeta } from './task-meta-constants';
import { localHostLabel } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { KeyHints } from '@/components/common/KeyHints';
import { useLeanCallback } from '@/hooks/useLeanCallback';

export interface QuickStartPath {
  cwd: string;
  host: string | null;
  hostLabel?: string;
  /** Launch intent — 'fix-walnut' routes through the server-side repair briefing. */
  intent?: 'fix-walnut';
  /** User opted into "create & start": quick-start mkdirs the cwd first. */
  createCwd?: boolean;
  /** A machine's tab was pressed for it: that machine wins over a pod (draft-pod.ts). */
  machinePicked?: boolean;
  /** The user picked this folder in the draft (not a seed, the task's folder or the last
   *  launch's): sent as `cwdChosen` (server: sessions/org-own-folder.ts). */
  cwdChosen?: boolean;
}

/** Task metadata of a launch (the draft row's meta). Applied to the new task on quick-start.
 *  This is the UI state shape (all fields required so React controlled inputs stay stable).
 *  The wire-format counterpart in `@/api/sessions` has every field optional — see that file. */
export interface QuickStartTaskMeta {
  /** Start the task already marked unread, so it carries a dot before you ever
   *  look at its output. */
  unread: boolean;
  priority: TaskPriority;
  pinTier: FocusTier | undefined;
  /** Session model alias (SESSION_MODELS id). undefined = Auto — let the CLI/config default decide. */
  model: string | undefined;
  /** Coding-agent engine. undefined = the default engine (native Claude path);
   *  any other value is an explicitly picked engine (every non-default engine is
   *  ACP-backed and local-only today). */
  engine: LaunchEngine | undefined;
  /** Permission mode the session spawns in. undefined = the launch default
   *  (the engine setting, else Auto when supported), which is what the draft's mode pill shows
   *  until a pick. Not part of a folder's launch memory: the mode is a choice
   *  about THIS task, so a folder pick never rewrites it and picking one never
   *  switches that memory off. */
  mode?: SessionMode;
  /** The permission a Codex draft had when Plan was turned on, back when it is turned off; null: no
   *  pick of this task's own. Codex keeps Plan beside its permission; a start names one mode. */
  modeBeforePlan?: SessionMode | null;
  /** Reasoning effort the session spawns at (the picker's Effort column). undefined = no
   *  --effort, so Claude Code's own settings decide. Claude Code only; like the mode it is a
   *  choice about THIS task, never part of a folder's launch memory. */
  effort?: SessionEffort;
  /** Task dates (ISO strings), same trio as the Quick Task form — a launch IS a
   *  task create, so it carries the same fields. Optional (unlike the controls
   *  above): they render as DatePicker pills, not controlled inputs. */
  dueDate?: string;
  startDate?: string;
  endDate?: string;
  /** Where the new task syncs, in a project that syncs to an outside service: absent or 'local'
   *  keeps it in Walnut (the draft's default), 'project' sends it to the project's service once
   *  Walnut checked it is not private (core/private-tasks/). */
  sync?: 'local' | 'project';
  /** The draft's Pure leader row (pure-leader-choice.ts): left out, the new task's Auto, or a bound
   *  task's own setting unchanged. A choice about THIS task, never part of a folder's launch memory. */
  pureLeader?: 'auto' | 'on' | 'off';
}

interface Props {
  open: boolean;
  onClose: () => void;
  onSelect: (path: QuickStartPath, taskMeta: QuickStartTaskMeta) => void;
  /** Meta the picker hands back on confirm: the host row's CURRENT meta, so a tier
   *  "+" seed, an AI-filled date or a prior pick survives the trip through the
   *  picker instead of silently resetting to the defaults (the draft column draws
   *  no meta of its own any more, so a reset there would be invisible).
   *  undefined → freshLauncherMeta(). Seeding alone does NOT lock the model/engine:
   *  see `lockLaunchMemory`. */
  initialMeta?: QuickStartTaskMeta;
  /** The user already chose the model/engine on the host row (the draft's
   *  `metaTouched`): keep their pick, never apply a directory's remembered launch
   *  config on top of it. Default false: the picked folder's launch memory applies. */
  lockLaunchMemory?: boolean;
  /** Path to seed on open (e.g. re-opening to edit an already-confirmed Quick Start).
   *  When set, the picker opens directly in edit mode with this cwd pre-filled and the
   *  host tab selected — an "edit this selection" view, not a blank search. */
  initialPath?: { cwd: string; host: string | null };
  /** Whether dismissing (outside click / Esc) with a picked path CONFIRMS it
   *  (default true — chat flow, where confirm just sets an undoable Quick Start
   *  bar). Pass false when onSelect has an irreversible effect (todo launcher:
   *  select immediately creates a task + spawns a CLI) so dismiss = cancel. */
  confirmOnDismiss?: boolean;
  /** Pop the panel OUT of its host instead of rendering as an in-flow anchored
   *  popover: portalled to <body> (escapes the host column's stacking context —
   *  anchor-placed-but-in-tree it stayed z-capped and sibling panels painted
   *  over it) and placed AT the trigger by useMenuPlacement (measure → flip
   *  up/down → clamp to the viewport). NOT centered/modal: the panel must
   *  open from the control that was clicked, so it opens from this anchor and
   *  simply escapes the ~300px column that can't contain it. Must be
   *  referentially stable. Omit → the classic `bottom: 100%` popover. */
  popoutAnchor?: RefObject<HTMLElement | null>;
  /** The Kubernetes clusters the draft may run in, each a tab after the machines (draft-pod.ts): a press picks it, a folder confirmed on a machine's tab picks that machine. */
  pods?: { tabs: HostTab[]; selected: string | null; onPick: (key: string) => void };
}


export function SessionPathSelector({
  open, onClose, onSelect, initialMeta, lockLaunchMemory = false, initialPath, confirmOnDismiss = true, popoutAnchor, pods,
}: Props) {
  const navigate = useNavigate();
  const platform = useServerPlatform();
  // History + all hosts from config.hosts (a freshly added remote host must show
  // as a tab even before its first session exists, else the user can't ever start
  // one). Cached answer at once, refetched on every open and on a host change.
  const { dirs, hosts: configuredHosts, found: foundHosts, localHome, loading, error, refresh: refreshDirs } = useWorkingDirs(open);
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  // How the current highlight was placed. Mouse hover must NOT expand the row
  // (content jumping under the pointer reads as flicker) — only keyboard/default
  // selection shows the full multi-line path.
  const [selectionByHover, setSelectionByHover] = useState(false);
  const [hostFilter, setHostFilter] = useState<string>('all');
  // A machine's tab was pressed in this opening: a confirm then picks that machine over a pod. Closing
  // the picker on the folder it opened with picks nothing.
  const [machineTab, setMachineTab] = useState(false);
  const podShown = !machineTab ? pods?.selected ?? null : null;
  const [editMode, setEditMode] = useState(false);
  const [editingPath, setEditingPath] = useState('');

  // Task metadata handed back on confirm. The picker only picks a folder and a
  // host (user, 2026-10-29: engine and pin live in the draft's More and the
  // composer's model pill), so this is the host row's meta as it was at open
  // (initialMeta) or the plain defaults, plus the picked folder's launch memory.
  const [meta, setMeta] = useState<QuickStartTaskMeta>(initialMeta ?? freshLauncherMeta);
  // Same read-latest-without-deps pattern as initialMetaRef below.
  const lockLaunchMemoryRef = useRef(lockLaunchMemory);
  lockLaunchMemoryRef.current = lockLaunchMemory;
  // Read latest initialMeta inside the open effect without adding it to that effect's
  // deps (which would re-trigger the history fetch/pre-warm on every parent re-render).
  const initialMetaRef = useRef(initialMeta);
  initialMetaRef.current = initialMeta;
  // Same ref pattern for initialPath — read in the open effect, kept out of its deps.
  const initialPathRef = useRef(initialPath);
  initialPathRef.current = initialPath;

  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  // Popout placement — engaged only when an anchor was passed (open stays false
  // otherwise, so the classic in-flow popover pays nothing). The shared hook is
  // the overlay hard-rules implementation: measure the real panel → flip
  // up/down from the anchor → clamp into the viewport → maxHeight cap.
  // onAnchorLost closes (trigger unmounted/hidden while open).
  // Popped out it hangs on the body, outside the app shell: on a phone it joins the phone layer, so
  // the shell's finger-sized keys, chips and rows reach it.
  const phone = usePhoneLayout();
  const popoutPlacement = useMenuPlacement(open && !!popoutAnchor, popoutAnchor ?? popoverRef, popoverRef, {
    gap: 6,
    margin: 12,
    minHeight: 320,
    // A phone: the room above the pill is a third of the window, two rows of folders. The picker
    // keeps the height its phone rule gives it (phone-session.css) and lands over the pill.
    phoneMinHeight: 460,
    // Spread evenly around the pill (user: centered on it, fanning out to both
    // sides) — the panel's
    // midpoint sits on the pill's midpoint, clamped at the viewport edges.
    align: 'center',
    onAnchorLost: onClose,
  });
  const statusBtnRef = useRef<HTMLButtonElement>(null);
  const [statusBtnWidth, setStatusBtnWidth] = useState(0);

  // Programmatic path fill (Tab / click / Option+Backspace / seed / ~ rewrite) —
  // marks the change so the caret-to-end effect below runs ONLY for these,
  // never for plain typing (see comment on that effect).
  const programmaticFillRef = useRef(false);
  const fillPath = useCallback((p: string) => {
    programmaticFillRef.current = true;
    setEditingPath(p);
  }, []);
  // The row whose folder the user took into the field (a click, Enter, Tab or a ghost accept on
  // it): on All or Removed hosts its host starts the session, never another host's row for the
  // same folder (confirmedHistoryRow). A hand edit or Escape forgets it: a typed folder takes the
  // first row in the tab's order.
  const takenRowRef = useRef<TakenRow | null>(null);
  const fillFromRow = useLeanCallback((p: string, row: { host?: string | null }) => {
    takenRowRef.current = { cwd: p, host: row.host ?? null };
    fillPath(p);
  }, [fillPath]);

  // Reset the picker on open (history + per-host pre-warm: useWorkingDirs)
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIdx(0);
    takenRowRef.current = null;
    setMachineTab(false);
    setMeta(initialMetaRef.current ?? freshLauncherMeta());
    // Re-opening to edit a confirmed selection: open straight into edit mode with the
    // path pre-filled and its host tab active — an "edit this selection" view. Without
    // a seed path, fall back to the blank browse view (fresh /session invocation).
    const seed = initialPathRef.current;
    if (seed?.cwd) {
      setEditMode(true);
      fillPath(seed.cwd);
      setHostFilter(seed.host ?? '__local__');
    } else {
      setHostFilter('all');
      setEditMode(false);
      setEditingPath('');
    }
    // Cold-read the per-host connect status so the tab dots are right on the first
    // paint; every change after this arrives as a `host:status` push.
    void hydrateHostStatus();
  }, [open]);

  // Focus search on open: at once when the box is there (it is, in the commit that opened the
  // picker), else a moment later. preventScroll: the popover is placed in the same frame.
  useEffect(() => {
    if (!open || loading) return;
    if (searchRef.current) { searchRef.current.focus({ preventScroll: true }); return; }
    const t = setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 50);
    return () => clearTimeout(t);
  }, [open, loading]);

  // New-user / new-host fallback: when the active tab has NO history at all,
  // browse mode is a dead end ("No session history yet"). Seed edit mode with ~/
  // so the live home-directory listing starts immediately — a first-run user (or a
  // freshly added remote host) can pick a folder without knowing to type a path.
  // Seeded once per tab per open (Set) so Escape-out isn't fought.
  const seededFiltersRef = useRef<Set<string>>(new Set());
  const foundTabsRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!open) { seededFiltersRef.current.clear(); return; }
    if (loading || editMode || initialPathRef.current?.cwd) return;
    // Removed hosts exists only for history, and never lists live: seeding ~/ there hid its rows.
    // A found host is not added yet: there is nothing to list until Connect adds it.
    if (hostFilter === REMOVED_TAB || foundTabsRef.current.has(hostFilter) || seededFiltersRef.current.has(hostFilter)) return;
    const hasHistory = dirs.some(d => {
      if (hostFilter === 'all') return true;
      if (hostFilter === '__local__') return !d.host;
      return d.host === hostFilter;
    });
    if (dirs.length > 0 && hasHistory) return;
    seededFiltersRef.current.add(hostFilter);
    setEditMode(true);
    fillPath('~/');
  }, [open, loading, editMode, hostFilter, dirs, fillPath]);

  // Caret-to-end ONLY after PROGRAMMATIC fills (Tab / click / Option+Backspace / ~
  // rewrite). This effect used to run on EVERY editingPath change — i.e. every
  // keystroke — which teleported the caret to the end while the user was editing
  // mid-string, so continued Backspaces silently ate the END of the path.
  useEffect(() => {
    if (!programmaticFillRef.current) return;
    programmaticFillRef.current = false;
    if (editMode && searchRef.current) {
      // The field's own text: it shows the home as `~` (field-home.ts), so it can be shorter than the path.
      const len = searchRef.current.value.length;
      searchRef.current.setSelectionRange(len, len);
    }
  }, [editMode, editingPath]);

  // ── Input classification (four-state model) ──
  const active = editMode ? editingPath : query;
  const preState = useMemo(() => classifyInput(active), [active]);

  // Path whose parent gets live-listed ('' = no live listing). A bare word lists
  // ~/ on the host(s) in view: only the selected tab's host, never a fan-out
  // beyond what the All tab already lists for a path.
  const activePath = liveListingPrefix(preState);
  const homeWord = preState.kind === 'browse' ? preState.homeWord : undefined;

  // Host tabs (path-selector/host-tabs.ts): All, Local, each ENABLED host, then
  // 'Removed hosts' for the history of hosts no longer in Settings. A tombstone
  // push drops a tab live (hostView.gone).
  const configuredLabels = useMemo(
    () => new Map(configuredHosts.map(h => [h.alias, h.label || h.alias] as [string, string])), [configuredHosts]);
  const hostView = usePickerHostView(open, configuredLabels);
  const tabsModel = useMemo(
    () => buildHostTabs({ configured: configuredHosts, dirs, gone: hostView.gone, found: foundHosts }),
    [configuredHosts, dirs, hostView.gone, foundHosts, platform]);
  foundTabsRef.current = tabsModel.foundHosts;
  // A host found in ~/.ssh/config and not added: its tab offers Connect, and nothing lists or starts there.
  const onFoundTab = tabsModel.foundHosts.has(hostFilter);
  const hostTabs = tabsModel.tabs;
  // Never list live for Removed hosts (they cannot start) or a host that is off (a test server).
  const liveHosts = useMemo(
    () => tabsModel.liveHosts.filter(h => !hostView.offHosts.has(h.alias)), [tabsModel.liveHosts, hostView.offHosts]);
  const noLiveTab = hostFilter === REMOVED_TAB || onFoundTab || hostView.offHosts.has(hostFilter);
  const { byHost, anyLoading, retryHost } = useLiveDirs(noLiveTab ? '' : activePath, hostFilter, liveHosts);

  // A tab that vanished under the picker (host removed or turned off in Settings).
  useEffect(() => {
    if (!open || hostTabs.some(t => t.key === hostFilter)) return;
    setHostFilter(tabsModel.removedHosts.has(hostFilter) ? REMOVED_TAB : ALL_TAB);
  }, [open, hostTabs, hostFilter, tabsModel.removedHosts]);

  // Space-ambiguity: once live children of the base are known, a literal dir
  // named "b keyword" flips scoped-search back to a path interpretation.
  const inputState: InputState = useMemo(() => {
    if (preState.kind !== 'scoped-search') return preState;
    const allChildren: string[] = [];
    for (const s of byHost.values()) if (s.status === 'done') allChildren.push(...s.dirs);
    return resolveSpaceAmbiguity(preState, allChildren);
  }, [preState, byHost]);

  // ~ → resolved-path rewrite (single-host modes only; in All mode each host
  // expands ~ differently, so the raw ~ must stay in the input). The path is kept
  // absolute; the FIELD still shows `~` (field-home.ts), so nothing changes on screen.
  // A lone ~ is left alone: it lists the home already, and rewriting it to the home
  // under the user's fingers made the next "/" read as `~//`, a restart at the root.
  useEffect(() => {
    if (!editMode || tabInfersHost(hostFilter)) return;
    if (!editingPath.startsWith('~/')) return;
    const key = hostFilter === '__local__' ? '__local__' : hostFilter;
    const state = byHost.get(key);
    if (state?.status === 'done' && state.parent && !state.parent.startsWith('~')) {
      // Replace the ~-prefix with the resolved parent, keeping any typed partial.
      const typedDir = editingPath.endsWith('/') ? editingPath : editingPath.slice(0, editingPath.lastIndexOf('/') + 1);
      const partial = editingPath.slice(typedDir.length);
      const parent = state.parent.endsWith('/') ? state.parent : state.parent + '/';
      // The listing names the home too: learn it, so the field shows this path as ~.
      const home = homeFromListing(typedDir, parent);
      if (home) {
        rememberHostHome(key, home);
        setHomeByHost((prev) => (prev.get(key) === home ? prev : new Map(prev).set(key, home)));
      }
      fillPath(parent + partial);
    }
  }, [editMode, hostFilter, editingPath, byHost, fillPath]);

  // Each host's resolved home, learned from a `~/` listing. The rewrite above turns
  // '~/' into '/Users/alice/', and Quick access must still know that is the home.
  const [homeByHost, setHomeByHost] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    if (activePath !== HOME_LISTING_DIR) return;
    let next: Map<string, string> | null = null;
    for (const [key, s] of byHost) {
      if (s.status !== 'done' || !s.exists || !s.parent || s.parent.startsWith('~')) continue;
      const home = s.parent.replace(/\/+$/, '') || '/';
      if (homeByHost.get(key) === home) continue;
      next ??= new Map(homeByHost);
      next.set(key, home);
      // The draft names and shows a pick of this home as the home (utils/home-folder.ts).
      rememberHostHome(key, home);
    }
    if (next) setHomeByHost(next);
  }, [activePath, byHost, homeByHost]);

  // The rows' `~`: a home a listing resolved, else this Walnut's own HOME for local rows.
  const rowHomes = useMemo<ReadonlyMap<string, string>>(() => {
    if (!localHome || homeByHost.has('__local__')) return homeByHost;
    return new Map([...homeByHost, ['__local__', localHome.replace(/\/+$/, '') || '/']]);
  }, [homeByHost, localHome]);
  // A host's home as this picker knows it ('__local__' for local), for the field and the create row.
  const homeOfKey = useCallback((key: string | null | undefined): string | undefined => {
    if (!key) return undefined;
    return rowHomes.get(key) ?? knownHomeOf(key === '__local__' ? null : key);
  }, [rowHomes]);
  // The field shows the home as ~ on a single-host tab (All keeps the raw ~: each host has its own).
  const fieldHome = editMode && !tabInfersHost(hostFilter) ? homeOfKey(hostFilter) : undefined;

  const currentHost = hostOfTab(hostFilter);
  const currentHostLabel = hostTabs.find(t => t.key === hostFilter)?.label;
  // Alias → label for the per-host rows ("Big remote host", not "clouddev-2").
  const hostLabels = useMemo(() => new Map<string, string>(hostTabs.map(t => [t.key, t.label])), [hostTabs]);

  // ── Candidates: live children (+preloaded deep hits) merged with history ──
  const pathMode = inputState.kind !== 'browse';
  const rawSections = useMemo(() => {
    const hostFiltered = historyForTab(dirs, hostFilter, tabsModel.removedHosts, tabsModel.foundHosts);
    const historyByKey = new Map<string, WorkingDirEntry>();
    for (const d of hostFiltered) historyByKey.set(`${d.host ?? '__local__'}::${d.cwd}`, d);

    const candidates: Candidate[] = [];

    if (!pathMode) {
      // Browse: history only. Empty query → frecency top list (ranking sorts it).
      for (const d of hostFiltered) {
        candidates.push({ cwd: d.cwd, host: d.host, hostLabel: d.hostLabel, source: 'history', depth: 0, history: d });
      }
    } else {
      const partial = inputState.kind === 'segment' ? inputState.partial
        : inputState.kind === 'scoped-search' ? inputState.keyword : '';
      const showHidden = partial.startsWith('.');
      const seen = new Set<string>();

      for (const [hostKey, state] of byHost) {
        if (state.status !== 'done' || !state.exists) continue;
        const host = hostKey === '__local__' ? null : hostKey;
        const hostLabel = hostTabs.find(t => t.key === hostKey)?.label;
        const parent = state.parent.endsWith('/') ? state.parent : state.parent + '/';
        for (const p of state.dirs) {
          if (!p.startsWith(parent)) continue;
          const rest = p.slice(parent.length);
          if (!rest) continue;
          const depth = rest.split('/').length; // 1 = direct child
          // dir-browse and scoped-search list direct children; segment mode also
          // admits preloaded depth-2 "deep hits" (b/*/*c*) per the design.
          if (inputState.kind !== 'segment' && depth > 1) continue;
          const leaf = rest.slice(rest.lastIndexOf('/') + 1);
          if (leaf.startsWith('.') && !showHidden) continue;
          const key = `${hostKey}::${p}`;
          seen.add(key);
          candidates.push({
            cwd: p, host, hostLabel, source: 'live', depth,
            history: historyByKey.get(key),
          });
        }
        // History entries under this parent the live listing didn't cover (deeper
        // than the preload) — still admitted, tagged as history.
        for (const d of hostFiltered) {
          if ((d.host ?? '__local__') !== hostKey) continue;
          const key = `${hostKey}::${d.cwd}`;
          if (seen.has(key)) continue;
          if (!(d.cwd + '/').startsWith(parent)) continue;
          if (d.cwd.length <= parent.length) continue; // the parent itself isn't a candidate
          seen.add(key);
          const rest = d.cwd.slice(parent.length);
          candidates.push({
            cwd: d.cwd, host: d.host, hostLabel: d.hostLabel,
            source: 'history', depth: rest.split('/').length, history: d,
          });
        }
      }
    }

    const ranked = rankCandidates(inputState, candidates);
    const hostActivity = new Map<string, number>();
    for (const d of dirs) {
      const key = d.host ?? '__local__';
      hostActivity.set(key, (hostActivity.get(key) ?? 0) + d.count);
    }
    const built = buildSections(ranked, {
      hostGrouping: pathMode && hostFilter === 'all',
      hostActivity,
    });
    // No history on this tab and the input lists the home: lead with Quick access.
    const quick = inputState.kind === 'dir-browse' && hostFiltered.length === 0
      // rowHomes, not only the homes a `~/` listing taught: a typed `~/` is kept absolute at once
      // (field-home.ts), so the local home comes from this Walnut's own HOME.
      ? buildQuickAccessSections({ dir: inputState.dir, byHost, homeByHost: rowHomes, hostLabels, perHost: hostFilter === 'all' && byHost.size > 1 })
      : [];
    if (pathMode || !homeWord) return quick.length ? [...quick, ...built] : built;
    // Bare word: history matches first, then the matching home folders.
    const home = buildHomeFolderSections({
      word: homeWord, byHost, hostLabels, history: historyByKey,
      shown: new Set(ranked.map(r => `${r.host ?? '__local__'}::${r.cwd}`)),
      perHost: hostFilter === 'all',
    });
    return home.length ? [...built, ...home] : built;
  }, [dirs, hostFilter, inputState, pathMode, byHost, hostTabs, homeWord, hostLabels, tabsModel.removedHosts, tabsModel.foundHosts, rowHomes, platform]);

  // History cap (path-selector/history-cap.ts): up to 8 rows (as many as fit above
  // the HOME FOLDERS header, at least 3) + 'Show N more' when home folders follow.
  const [historyExpanded, setHistoryExpanded] = useState(false);
  useEffect(() => { setHistoryExpanded(false); }, [active, hostFilter]);
  const historyCap = useHistoryCap(listRef, open && !historyExpanded, rawSections);
  const sections = useMemo(() => capHistorySections(rawSections, historyExpanded, historyCap), [rawSections, historyExpanded, historyCap]);
  const showMoreHistory = useCallback(() => {
    // The more row sits where the 9th history row was: the highlight stays on that index.
    const at = sections.flatMap(sec => sec.items).findIndex(isMoreRow);
    setHistoryExpanded(true);
    if (at >= 0) { manualNavRef.current = true; setSelectionByHover(false); setSelectedIdx(at); }
  }, [sections]);

  const flatItems = useMemo(() => sections.flatMap(s => s.items), [sections]);

  // The first ranked candidate whose leaf prefix-extends the typed partial. This is
  // ONLY used to decide which row auto-highlights (see effect below) — the ghost
  // text and every completion key derive from the *highlighted* row, so the grey
  // prediction, the highlight, and Tab/Enter/→ can never point at different things.
  const ghostAutoIdx = useMemo(() => {
    if (!editMode) return -1;
    const scan = flatItems.slice(0, 10);
    // A segment that already names a folder exactly: highlight that folder. Enter
    // uses it (enter-action.ts), so a sibling's ghost ('app' + '-old') must not sit
    // on the highlight and suggest Enter opens the sibling.
    if (inputState.kind === 'segment' && inputState.partial) {
      const partial = inputState.partial;
      const exact = scan.findIndex(r => r.depth === 1 && r.cwd.slice(r.cwd.lastIndexOf('/') + 1) === partial);
      if (exact >= 0) return exact;
    }
    for (let i = 0; i < scan.length; i++) {
      if (ghostSuffix(inputState, scan[i].cwd)) return i;
    }
    return -1;
  }, [editMode, inputState, flatItems]);

  // Ghost text = inline preview of the currently-highlighted row. Because Tab/Enter
  // complete that same row, what you see (grey suffix) is exactly what you get.
  const ghost = useMemo(() => {
    if (!editMode) return null;
    return ghostSuffix(inputState, flatItems[selectedIdx]?.cwd ?? null);
  }, [editMode, inputState, flatItems, selectedIdx]);

  // Live existence verdict for the typed path — drives the ✓ / "new" badge next
  // to the confirm button, and flips confirm into create-&-start when missing.
  const validity = useMemo(
    () => pathValidity(inputState, byHost.values()),
    [inputState, byHost],
  );

  // "Create & start" — path mode with an unambiguous target host (a specific
  // tab, or All when only one host exists), listing settled, exact path missing.
  const createTarget = useMemo(() => {
    if (hostFilter === REMOVED_TAB || onFoundTab) return null;
    if (hostFilter !== ALL_TAB) return hostFilter === '__local__' ? '__local__' : hostFilter;
    return byHost.size === 1 ? Array.from(byHost.keys())[0] : null;
  }, [hostFilter, onFoundTab, byHost]);

  const createOption = useMemo(() => {
    if (!pathMode || !createTarget) return null;
    const state = byHost.get(createTarget);
    if (!state || state.status !== 'done') return null;
    if (inputState.kind === 'dir-browse') {
      return state.exists ? null : (inputState.dir.replace(/\/+$/, '') || '/');
    }
    if (inputState.kind === 'segment' && inputState.partial) {
      if (!state.exists) return inputState.dir + inputState.partial;
      const parent = state.parent.endsWith('/') ? state.parent : state.parent + '/';
      const hasExact = state.dirs.some(p => {
        if (!p.startsWith(parent)) return false;
        const rest = p.slice(parent.length);
        return !rest.includes('/') && rest === inputState.partial;
      });
      return hasExact ? null : parent + inputState.partial;
    }
    return null;
  }, [createTarget, pathMode, inputState, byHost]);

  useLayoutEffect(() => {
    const el = statusBtnRef.current;
    if (!el) { setStatusBtnWidth(0); return; }
    const measure = () => setStatusBtnWidth(el.offsetWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [validity, createOption, editMode, editingPath]);

  // Reset keyboard selection when the input context changes. Deliberately NOT
  // keyed on byHost — progressive per-host arrivals must not yank the cursor.
  // Also clears the "user drove the cursor with ↑↓" flag so the ghost row can
  // re-take the highlight for the freshly-typed segment.
  // A dir-browse listing ('/a/b/') highlights no row (-1): plain Enter uses the typed
  // folder itself (enter-action.ts), and the first ↓ lands on the first row.
  const manualNavRef = useRef(false);
  const noDefaultRow = editMode && preState.kind === 'dir-browse';
  useEffect(() => { setSelectedIdx(noDefaultRow ? -1 : 0); setSelectionByHover(false); manualNavRef.current = false; }, [active, hostFilter, editMode, noDefaultRow]);

  // Auto-highlight the row that prefix-completes the typed segment, so the grey
  // ghost preview lands on the row the user will Tab into. Skip once the user has
  // manually moved with ↑↓ (their explicit pick wins until the input changes).
  useEffect(() => {
    if (manualNavRef.current) return;
    if (ghostAutoIdx >= 0) { setSelectedIdx(ghostAutoIdx); setSelectionByHover(false); }
  }, [ghostAutoIdx]);

  // Scroll selected into view
  useEffect(() => {
    if (!listRef.current) return;
    const items = listRef.current.querySelectorAll('.sps-path-item');
    items[selectedIdx]?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx]);

  // Per-directory launch memory: merge the remembered model/engine of the picked
  // directory into the meta, unless the host row says the user already chose
  // (lockLaunchMemory). Only model and engine move: the rest of the meta (tier,
  // dates, priority, unread) is the host row's and rides through untouched.
  // No memory on the picked dir → reset to Auto/Claude, so the previous folder's
  // memory never leaks onto an unrelated directory.
  const withLaunchMemory = useCallback((launch: LaunchMemory | undefined): QuickStartTaskMeta => {
    if (lockLaunchMemoryRef.current) return meta;
    return { ...meta, model: launch?.model, engine: launch?.engine };
  }, [meta]);

  const handleSelect = useCallback((d: RankedItem) => {
    onSelect({
      cwd: d.cwd, host: d.host, hostLabel: d.hostLabel, ...(machineTab ? { machinePicked: true } : {}),
    }, withLaunchMemory(d.history?.lastLaunch));
  }, [onSelect, withLaunchMemory, machineTab]);

  // Confirm the current editingPath (Shift+Enter or the Start-session button).
  // The explicitly selected tab is the HOST AUTHORITY: a history row with the
  // same cwd on a different host (dotfiles, mirrored workspace layouts) must
  // never override it. Host inference
  // from a history match is allowed only under the All tab, where no host was
  // explicitly chosen.
  const handleConfirm = useCallback((opts?: { createCwd?: boolean }) => {
    if (!editingPath || onFoundTab) return;
    // A typed `~` or `~/x` the listing has not rewritten yet still names an absolute folder.
    const trimmed = resolvedFieldPath(editingPath, fieldHome).replace(/\/+$/, '') || '/';
    const anyTab = tabInfersHost(hostFilter);
    const t = takenRowRef.current;
    const taken = t ? { host: t.host, cwd: resolvedFieldPath(t.cwd, fieldHome).replace(/\/+$/, '') || '/' } : null;
    const match = anyTab
      ? confirmedHistoryRow(historyForTab(dirs, hostFilter, tabsModel.removedHosts, tabsModel.foundHosts), trimmed, taken)
      : dirs.find(d => d.cwd === trimmed && (d.host ?? null) === currentHost);
    onSelect({
      cwd: trimmed,
      host: anyTab ? (match?.host ?? null) : currentHost,
      hostLabel: anyTab ? match?.hostLabel : currentHostLabel,
      ...(opts?.createCwd ? { createCwd: true } : {}),
      ...(machineTab ? { machinePicked: true } : {}),
    }, withLaunchMemory(match?.lastLaunch));
  }, [machineTab, editingPath, fieldHome, onFoundTab, dirs, onSelect, hostFilter, currentHost, currentHostLabel, withLaunchMemory, tabsModel.removedHosts, tabsModel.foundHosts]);

  // "Create & start" row: confirm the missing path with the createCwd flag.
  // Host comes from createTarget (not hostFilter) so All-tab-with-one-host works.
  const handleCreate = useCallback(() => {
    if (!createOption || !createTarget) return;
    const trimmed = createOption.replace(/\/+$/, '') || '/';
    const host = createTarget === '__local__' ? null : createTarget;
    onSelect({
      cwd: trimmed,
      host,
      hostLabel: hostTabs.find(t => t.key === createTarget)?.label,
      createCwd: true,
      // Brand-new dir → no launch memory; withLaunchMemory(undefined) resets the
      // model/engine to Auto/Claude (unless the host row locked them).
    }, withLaunchMemory(undefined));
  }, [createOption, createTarget, onSelect, hostTabs, withLaunchMemory]);

  // Single confirm entry (⇧Enter + the status button): a path the live listing
  // says is MISSING never silently starts — it routes to create-&-start when a
  // target host is unambiguous, else no-ops (the per-host "does not exist" note
  // explains). 'unknown' (loading / host down) never blocks.
  const confirmCurrent = useCallback(() => {
    if (validity === 'missing') {
      if (createOption && createTarget) handleCreate();
      return;
    }
    handleConfirm();
  }, [validity, createOption, createTarget, handleCreate, handleConfirm]);

  // Item interaction: live dir → drill deeper (stay in picker); history → fill path.
  const drillOrFill = useCallback((d: RankedItem) => {
    if (isMoreRow(d)) { showMoreHistory(); return; }
    // The folder being listed (Quick access's home row): nothing deeper to open, so use it.
    const listed = byHost.get(d.host ?? '__local__');
    if (editMode && d.source === 'live' && inputState.kind === 'dir-browse' && listed?.status === 'done'
      && (listed.parent.replace(/\/+$/, '') || '/') === d.cwd) {
      handleSelect(d);
      return;
    }
    if (!editMode) {
      setEditMode(true);
      setSelectedIdx(0);
    }
    if (d.source === 'live') {
      fillFromRow(d.cwd + '/', d);
      if (d.host && hostFilter === 'all') setHostFilter(d.host);
    } else {
      fillFromRow(d.cwd, d);
    }
  }, [editMode, hostFilter, fillFromRow, showMoreHistory, byHost, inputState, handleSelect]);

  // Dismiss by clicking outside / Esc.
  const handleDismiss = useCallback(() => {
    // A picked path IS the decision — dismissing (outside click / Esc) confirms
    // it as the Quick Start target instead of throwing the pick away; the user
    // shouldn't have to also hit ✓/⇧Enter. Applies to the re-edit flow
    // (initialPath) AND a fresh pick. Only exceptions: no path typed yet
    // (browse mode → plain close), or the live listing PROVED the path missing
    // (never silently target a nonexistent dir from a dismiss — create-&-start
    // stays an explicit button).
    if (confirmOnDismiss && editingPath && validity !== 'missing') {
      handleConfirm();
    } else {
      onClose();
    }
  }, [confirmOnDismiss, editingPath, validity, handleConfirm, onClose]);

  // 'Open Settings' on a host note: close the picker the outside-click way (a
  // typed path is kept, the composer draft too), then open that host's row.
  const openSettingsFor = useCallback((alias: string) => {
    handleDismiss();
    openHostSettings(navigate, alias);
  }, [handleDismiss, navigate]);
  // All tab: a history row's host tag wears its host's dot, only while that host has a problem.
  const problemDots = useMemo(() => {
    const out = new Map<string, HostDot>();
    for (const h of hostView.problemHosts) { const d = hostView.dots.get(h); if (d) out.set(h, d); }
    return out;
  }, [hostView.problemHosts, hostView.dots]);

  // Keyboard navigation
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    // Shift+Tab: cycle host tabs (works in both modes)
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      const idx = hostTabs.findIndex(t => t.key === hostFilter);
      const nextIdx = (idx + 1) % hostTabs.length;
      setMachineTab(!tabInfersHost(hostTabs[nextIdx].key));
      setHostFilter(hostTabs[nextIdx].key);
      return;
    }

    // Skip IME composition (e.g. Chinese input selecting candidate)
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (editMode) {
      // --- EDIT MODE ---
      if (e.key === 'Enter' && (e.shiftKey || e.metaKey)) {
        // Shift+Enter or Cmd+Enter: confirm this path (the draft's own Start launches)
        e.preventDefault();
        confirmCurrent();
      } else if (e.key === 'Enter') {
        // Enter: select or use path (path-selector/enter-action.ts). A row picked
        // with ↑↓, or the completion of a partial segment, is drilled into as
        // before; a typed path that is itself a folder is used; a missing one
        // takes the create row when that is all there is.
        e.preventDefault();
        const sel = flatItems[Math.min(selectedIdx, flatItems.length - 1)];
        const action = enterAction({
          editMode, validity, hasRows: selectedIdx >= 0 && !!sel, manualNav: manualNavRef.current,
          inputKind: inputState.kind, hasCreateOption: !!(createOption && createTarget),
        });
        if (action === 'drill' && sel) drillOrFill(sel);
        else if (action === 'confirm') handleConfirm();
        else if (action === 'create') handleCreate();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        manualNavRef.current = true;
        setSelectionByHover(false);
        setSelectedIdx(prev => Math.min(prev + 1, Math.max(flatItems.length - 1, 0)));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        manualNavRef.current = true;
        setSelectionByHover(false);
        setSelectedIdx(prev => Math.max(prev - 1, 0));
      } else if (e.key === 'ArrowRight') {
        // Ghost accept — only when the caret sits at the end of the input;
        // otherwise let the default caret move happen. Same one-segment descend
        // as Tab, and same REAL-casing rule: never `editingPath + ghost` (typed
        // 'eksai' + suffix would fabricate a wrong-cased path that doesn't exist
        // on case-sensitive hosts) — rebuild from the candidate's actual segment.
        const input = e.currentTarget;
        if (ghost && input.selectionStart === input.value.length && input.selectionEnd === input.value.length) {
          e.preventDefault();
          const row = flatItems[selectedIdx];
          const oneLevel = segmentCompletion(inputState, row?.cwd ?? null);
          if (oneLevel) { if (row) fillFromRow(oneLevel, row); else fillPath(oneLevel); }
        }
      } else if (e.key === 'Backspace' && e.altKey) {
        // Option+Backspace: delete last path segment. Native word-delete already
        // treats '/' as a boundary, so this matches user intuition — we override
        // only to guarantee the trailing slash stays ('/a/b/c/' → '/a/b/').
        // Cmd+Backspace keeps its native delete-to-line-start.
        e.preventDefault();
        fillPath(deleteLastSegment(editingPath));
      } else if (e.key === 'Tab') {
        // Tab: shell-style — complete the CURRENT segment only and descend one
        // level, using the candidate's REAL casing (typed 'eksai' → the actual
        // 'EKSAI…' directory name, never `typed + ghost` concatenation, which
        // fabricates wrong-cased paths on case-sensitive hosts). Never jumps
        // deeper than one level, even when the highlighted row is a deep path.
        // Full-row cwd is the last resort (fuzzy/substring hits, no segment rule).
        e.preventDefault();
        // No highlight (a dir-browse listing): Tab still completes the first row.
        const sel = flatItems[Math.max(selectedIdx, 0)];
        if (sel) {
          const oneLevel = segmentCompletion(inputState, sel.cwd);
          fillFromRow(oneLevel ?? (sel.cwd.endsWith('/') ? sel.cwd : sel.cwd + '/'), sel);
        }
      }
    } else {
      // --- BROWSE MODE ---
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        manualNavRef.current = true;
        setSelectionByHover(false);
        setSelectedIdx(prev => Math.min(prev + 1, Math.max(flatItems.length - 1, 0)));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        manualNavRef.current = true;
        setSelectionByHover(false);
        setSelectedIdx(prev => Math.max(prev - 1, 0));
      } else if (e.key === 'Enter' && (e.shiftKey || e.metaKey)) {
        // Shift+Enter: send selected item directly (skip edit mode)
        e.preventDefault();
        if (flatItems[selectedIdx] && flatItems[selectedIdx].source === 'history') {
          handleSelect(flatItems[selectedIdx]);
        }
      } else if (e.key === 'Enter') {
        // Enter: enter edit mode with selected item
        e.preventDefault();
        if (flatItems[selectedIdx]) drillOrFill(flatItems[selectedIdx]);
      }
    }
  }, [editMode, flatItems, selectedIdx, confirmCurrent, handleSelect, drillOrFill, hostFilter, hostTabs, ghost, editingPath, inputState, fillPath, fillFromRow, validity, createOption, createTarget, handleConfirm, handleCreate]);

  // Escape and an outside press go through the one overlay layer. Escape in edit mode steps
  // back to browse first; otherwise both dismiss (which saves a picked path, see handleDismiss).
  // The outside press's click goes through: a press on the draft's More both takes the typed
  // folder and opens that menu (workspace-scripts.spec.ts). Focus stays in the search box, whose
  // Tab and Shift+Tab complete a path and cycle host tabs, so no focus trap.
  useOverlayLayer({
    open,
    refs: [popoverRef],
    onClose: handleDismiss,
    onEscape: () => {
      if (!editMode) return false;
      setEditMode(false);
      setEditingPath('');
      takenRowRef.current = null;
      return true;
    },
    passOutsideClick: true,
    trapFocus: false,
  });

  if (!open) return null;

  // Live host states drive per-host empty states / host-down rows in path mode;
  // a bare-word home search keeps only the connecting / could-not-connect rows.
  const visibleHostStates: Map<string, HostLiveState> = pathMode ? byHost
    : homeWord ? homeSearchHostStates(byHost) : new Map();

  // The folder the live listing asked for ('/srv/data' for '/srv/data/' or '/srv/data/x'):
  // what 'Could not list {path} on {L}' names.
  const listedDir = activePath
    ? ((activePath.endsWith('/') ? activePath : activePath.slice(0, activePath.lastIndexOf('/') + 1)).replace(/\/+$/, '') || '/')
    : undefined;
  // The note above the list (spec 4.2): the selected host's one note; 'Removed hosts'
  // says why its rows cannot start; All says once when remote hosts are off.
  const topNote = onFoundTab
    ? <FoundHostNote key={hostFilter} alias={hostFilter} label={currentHostLabel ?? hostFilter} onAdded={refreshDirs} />
    : currentHost
    ? <HostNote key={currentHost} hostKey={currentHost} label={currentHostLabel ?? currentHost} live={byHost.get(currentHost)}
        path={listedDir} dot={hostView.dots.get(currentHost)} onRelist={retryHost} onOpenSettings={openSettingsFor} />
    : hostFilter === REMOVED_TAB ? <RemovedHostsNote />
    : hostFilter === ALL_TAB && hostView.offHosts.size > 0 ? <RemoteOffNote />
    : null;
  const renderHostNote = (hostKey: string, state: HostLiveState) => (
    <HostNote hostKey={hostKey} label={hostLabels.get(hostKey) ?? hostKey} live={state} path={listedDir}
      dot={hostView.dots.get(hostKey)} onRelist={retryHost} onOpenSettings={openSettingsFor} />
  );

  const emptyHint: PathListEmpty = homeWord
    ? { title: `No history or home folder matches ‘${homeWord}’`, hint: 'Type a path (e.g. ~/projects) to browse.' }
    : editMode
    ? (anyLoading ? { title: 'Listing folders…', loading: true }
      : validity === 'valid' ? { title: 'No matches', hint: 'Press Enter to use this path.' }
      : validity === 'missing'
        ? (createOption && createTarget
          ? { title: 'Folder does not exist', hint: 'Press Enter to create it and start here.' }
          : { title: 'Folder not found', hint: 'Pick a host tab to create it.' })
      : { title: 'No matches', hint: <span className="wn-keyboard-only">Press ⇧Enter to use this path.</span> })
    : dirs.length === 0
      ? { title: 'No session history yet', hint: 'Type a path (e.g. ~/projects) to browse.' }
      : { title: 'No paths match your search' };

  const panel = (
    <div
      className={`session-path-selector wn-overlay${popoutAnchor ? ' sps-popout' : ''}${popoutAnchor && phone ? ' is-phone-layer' : ''}`}
      ref={popoverRef}
      // Popout: fixed position from useMenuPlacement (top/right/maxHeight),
      // portalled below. Classic mode keeps the stylesheet's anchored geometry.
      style={popoutAnchor ? menuPlacementStyle(popoutPlacement) : undefined}
    >
      {/* One line on what the folder is for: the session runs there once the
          draft's own Start launches it (the picker itself launches nothing). */}
      <div className="sps-header">
        <span className="sps-header-title">Choose folder and host</span>
        <span className="sps-header-hint">
          The session runs in this folder once you start it.
        </span>
        {/* A phone has no Escape, and there the picker lands over the pill it opened from: its own
            close key, which leaves as an outside press does (a picked path is kept). */}
        {popoutAnchor && phone && (
          <button type="button" className="btn btn-icon btn-sm sps-close" aria-label="Close" onClick={handleDismiss}>{ICON_CLOSE}</button>
        )}
      </div>
      <div className="sps-search" style={{ '--sps-status-w': statusBtnWidth ? `${statusBtnWidth + 20}px` : '0px' } as React.CSSProperties}>
        <GhostTextInput
          ref={searchRef}
          value={editMode ? shownFieldPath(editingPath, fieldHome) : query}
          ghost={ghost}
          editing={editMode}
          placeholder={editMode ? 'Type your path…' : 'Type a folder path, or pick one below'}
          onChange={v => {
            // A hand edit forgets the row the user took: a typed folder takes the tab's first row.
            takenRowRef.current = null;
            if (editMode) { setEditingPath(keptFieldPath(restartTypedPath(v), fieldHome)); return; }
            // Path-like input flips straight into edit mode (shell mental model) —
            // ghost text / Option+Backspace / create-row all live there.
            if (v.startsWith('/') || v.startsWith('~')) {
              setEditMode(true);
              setEditingPath(v);
              setQuery('');
            } else {
              setQuery(v);
            }
          }}
          onKeyDown={handleKeyDown}
        />
        {/* Compact status/confirm button — color answers "is this a real folder?":
            green ✓ = exists (use it), amber "+ folder" = missing (create the folder),
            neutral ↵ = no verdict yet (loading / host down — never blocks).
            Kept small on purpose: the header + keys-hint already say what Enter does.
            Label says "folder" explicitly — "+ new" read as "new session" to users. */}
        {editMode && editingPath && (
          <button
            ref={statusBtnRef}
            className={`wn-text-icon sps-status-btn sps-status-${validity} wn-finger-target`}
            disabled={validity === 'missing' && !createOption}
            onClick={confirmCurrent}
            title={
              validity === 'valid' ? 'Folder exists: use it (Enter)'
              : validity === 'missing'
                ? (createOption ? "Folder doesn't exist: create it, then use it (Enter)" : 'Folder not found on any host: pick a host tab to create it')
              : 'Use this folder (⇧Enter)'
            }
          >
            {validity === 'valid' ? ICON_CHECK : validity === 'missing' ? '+ folder' : ICON_RETURN}
          </button>
        )}
      </div>

      {/* A host pick hands the keys back to the search box: WebKit never focuses a
          clicked button, so focus fell to <body> and typing or Escape did nothing. */}
      {(hostTabs.length > 2 || !!pods?.tabs.length) && (
        <HostTabBar tabs={pods?.tabs.length ? withPodTabs(hostTabs, pods.tabs) : hostTabs} selected={podShown ?? hostFilter} dots={hostView.dots} onSelect={(key) => {
          if (pods?.tabs.some((t) => t.key === key)) { pods.onPick(key); return; }
          setMachineTab(key !== ALL_TAB && key !== REMOVED_TAB);
          setHostFilter(key);
          searchRef.current?.focus({ preventScroll: true });
        }} />
      )}

      {/* Nudge shown ONLY while a raw auto-discovered host tab is selected — zero
          cost to the crowded tab row, appears exactly when the user is looking
          at the ugly name and cares. */}
      {hostTabs.find(t => t.key === hostFilter)?.rawName && (
        <div className="sps-raw-host-nudge">
          Auto-discovered host:{' '}
          <a
            href="/settings#remote-hosts"
            onClick={(e) => {
              e.preventDefault();
              openSettingsFor(hostFilter);
            }}
          >
            give it a friendly name in Settings
          </a>
        </div>
      )}

      <PathList
        ref={listRef}
        sections={sections}
        selectedIdx={selectedIdx}
        expandSelected={!selectionByHover}
        loading={loading || (anyLoading && flatItems.length === 0)}
        loadError={error}
        hostStates={visibleHostStates}
        hostLabels={hostLabels}
        pathMode={pathMode || !!homeWord}
        activeHostLabel={currentHostLabel ?? localHostLabel()}
        createOption={createOption && shownFieldPath(createOption, homeOfKey(createTarget))}
        emptyHint={emptyHint}
        onItemClick={drillOrFill}
        onItemHover={(idx) => { setSelectionByHover(true); setSelectedIdx(idx); }}
        onCreate={handleCreate}
        topNote={topNote}
        noteHosts={currentHost ? new Set([currentHost]) : undefined}
        renderHostNote={renderHostNote}
        rowDots={hostFilter === ALL_TAB ? problemDots : undefined}
        onShowMore={showMoreHistory}
        homeByHost={rowHomes}
      />

      {/* Key hints live here (not in the placeholder) so the placeholder can say
          what the popover is FOR — new users scan purpose first, keys later. */}
      <KeyHints className="sps-keys-hint" hints={[['↑↓', 'navigate'], ['Enter', 'select or use path'], ['→', 'complete'], ['⇧Enter', 'use it'], ['Esc', editMode ? 'back' : 'close']]} />

    </div>
  );

  // Popout: portal to <body> so no ancestor stacking context can paint over
  // the panel (kept in-tree it stayed z-capped inside its column and sibling
  // panels covered it), but PLACED at the trigger — it pops from where the
  // user clicked, not into a centered modal. No scrim: outside interactions
  // stay live, and the existing document-mousedown closer (contains() on the
  // panel itself) works unchanged through the portal.
  if (popoutAnchor) return createPortal(panel, document.body);
  return panel;
}
