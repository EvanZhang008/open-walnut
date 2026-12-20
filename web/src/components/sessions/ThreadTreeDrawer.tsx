/**
 * The tree drawer (spec 6): an OVERLAY inside its session panel's left edge,
 * never a sidebar. It never changes the transcript's width or padding (C7):
 * absolute, clipped by the panel, opaque body (the prose under it is dense, so
 * glass would make the titles' contrast swing), glass only on the outer 12px
 * shadow band.
 *
 * Modes (6.1): `closed` renders nothing: the list opens only from its own
 * marker (the question map's rail or list button) or the shortcut, never from
 * the pointer passing the panel's left edge (2026-11-09, the user: "only if i go
 * there this pannel shod the other reglar like middel left shoudln't"; the 8px
 * edge band that opened it on a dwell is gone). `peek` (kept for the pointer
 * close, useDrawerPeekClose) has no entry now; `open` closes on Esc
 * (the search is cleared first), the toggle, the × and an outside click
 * (toast, selection pill, confirm and menu portals exempt). A row jump closes
 * either mode; focus goes back to what had it before the drawer opened.
 *
 * Props in, no fetching: writes go through `actions`, `meta.patch` (lazy
 * naming, 7.1) and the pins api only.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ThreadDrawerFilter, ThreadTreeDrawerProps } from '@/components/sessions/thread-ui-contract';
import { THREAD_OVERLAY_SELECTOR } from '@/components/sessions/ThreadConfirm';
import { ThreadSearchIcon } from '@/components/sessions/ThreadIcons';
import { ICON_CLOSE } from '@/components/common/Icons';
import { ThreadTreeRows, type ThreadTreeRowsHandle } from '@/components/sessions/ThreadTreeRows';
import { useDrawerPeekClose } from '@/hooks/useDrawerPeekClose';
import {
  chipCounts, counts as countQuestions, hiddenKeysOf, isOpenish, metaOf, openChipTitle, pluralQuestions, statusOf, summaryText,
} from '@/utils/thread-meta';
import { ROOT_THREAD_KEY, type ThreadTree } from '@/utils/thread-tree';
import { ancestorKeysOf, defaultDrawerFilter, isTreeRowKey, isTypeToSearchKey } from '@/utils/thread-tree-rows';
import { widthTier } from '@/utils/thread-stack-state';
import type { SessionThreadMetaPatch } from '@/types/session';
import { log } from '@/utils/log';
import { isModifierOnly, markKeyboardFocus } from '@/utils/keyboard-focus';
import '@/styles/thread-stack.css';
import { Chip, ChipGroup } from '@/components/controls';
import { SELECTION_BAR_LAYERS } from './selection-bar-layers';
import { SearchField } from '@/components/common/SearchField';

const EXIT_MS = 160;
const LAZY_NAME_LIMIT = 10;
const LAZY_NAME_CONCURRENCY = 2;
/** The drawer only needs to know "narrower than 420" (bucketed so a resize
 *  renders it once per crossing, not per pixel). */
const DRAWER_WIDTH_TIERS = [420] as const;
/** Clicks here are not "outside" (portals the drawer's own actions open). */
const OUTSIDE_EXEMPT = `${THREAD_OVERLAY_SELECTOR}, ${SELECTION_BAR_LAYERS}, .thread-menu`;
/** Where focus goes back to after a close when the opener is unknown: the map's
 *  list button (panel shape) or its rail (the map's one tab stop when narrow). */
const MAP_OPENER = '.thread-map .thread-map-icon[aria-label="Open the question list"], .thread-map .thread-map-rail';

/** Filter, search and fold state per session, for the panel's lifetime
 *  (closing the drawer keeps it; a reload starts fresh). */
interface DrawerMemory {
  filter?: ThreadDrawerFilter;
  query: string;
  collapsed: ReadonlySet<string>;
  doneGroupsOpen: ReadonlySet<string>;
}
const memory = new Map<string, DrawerMemory>();
function memoryOf(sessionId: string): DrawerMemory {
  let m = memory.get(sessionId);
  if (!m) { m = { query: '', collapsed: new Set(), doneGroupsOpen: new Set() }; memory.set(sessionId, m); }
  return m;
}

/** Lazy naming (7.1): `<sessionId>:<headId>` already asked, never twice. */
const lazyNamed = new Set<string>();

/** Up to `limit` visible questions with no meta, in tree order (pure). */
export function lazyNameCandidates(tree: ThreadTree, index: Parameters<typeof metaOf>[1], limit = LAZY_NAME_LIMIT): SessionThreadMetaPatch[] {
  const hidden = hiddenKeysOf(tree, index);
  const out: SessionThreadMetaPatch[] = [];
  for (const node of tree.threads) {
    if (out.length >= limit) break;
    if (node.key === ROOT_THREAD_KEY || hidden.has(node.key) || !node.headId || metaOf(node, index)) continue;
    const question = node.quote ? undefined : node.label || undefined;
    out.push({ headId: node.headId, status: 'older', titleState: 'pending', ...(question ? { question } : {}) });
  }
  return out;
}

/** Run `jobs` with at most `n` in flight. */
async function runLimited(jobs: Array<() => Promise<unknown>>, n: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      try { await job(); } catch { /* a failed lazy name keeps the fallback title */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
}

export function ThreadTreeDrawer(p: ThreadTreeDrawerProps) {
  const { sessionId, panelRef, tree, index, pins, live, mode, setMode } = p;
  const mem = memoryOf(sessionId);
  const c = useMemo(() => countQuestions(tree, index, pins, live), [tree, index, pins, live]);
  const [filter, setFilterState] = useState<ThreadDrawerFilter>(mem.filter ?? p.initialFilter ?? defaultDrawerFilter(c));
  const [query, setQueryState] = useState(mem.query);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(mem.collapsed);
  const [doneGroupsOpen, setDoneGroupsOpen] = useState<ReadonlySet<string>>(mem.doneGroupsOpen);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [visible, setVisible] = useState(mode !== 'closed');
  const [panelWidth, setPanelWidth] = useState(0);
  /** Where the drawer starts: below the session header, so the header toggle
   *  (click again to close) and the session name stay visible (N13). */
  const [drawerTop, setDrawerTop] = useState<number | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const rowsRef = useRef<ThreadTreeRowsHandle | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const prevMode = useRef(mode);

  const setFilter = useCallback((f: ThreadDrawerFilter) => { mem.filter = f; setFilterState(f); }, [mem]);
  const setQuery = useCallback((q: string) => { mem.query = q; setQueryState(q); }, [mem]);
  useEffect(() => { mem.collapsed = collapsed; mem.doneGroupsOpen = doneGroupsOpen; }, [mem, collapsed, doneGroupsOpen]);

  // Panel width picks the drawer width tier (< 420px: calc(100% - 24px)).
  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    // Only a change is set: the observer's first callback reads what the call below just read, and
    // the same value set again right after an update draws again (useThreadStack.ts, panelWidth).
    let last: { tier: number; top: number | null } | null = null;
    const measure = () => {
      const tier = widthTier(el.clientWidth, DRAWER_WIDTH_TIERS);
      const header = el.querySelector<HTMLElement>('.session-panel-header');
      const bottom = header ? header.getBoundingClientRect().bottom - el.getBoundingClientRect().top : 0;
      const top = bottom > 0 ? Math.round(bottom) + 6 : null;
      if (last && last.tier === tier && last.top === top) return;
      last = { tier, top };
      setPanelWidth(tier);
      setDrawerTop(top);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const header = el.querySelector('.session-panel-header');
    if (header) ro.observe(header);
    measure();
    return () => ro.disconnect();
  }, [panelRef]);

  const expandTo = useCallback((key: string) => {
    const up = ancestorKeysOf(tree, key);
    setCollapsed((s) => (up.some((k) => s.has(k)) ? new Set([...s].filter((k) => !up.includes(k))) : s));
  }, [tree]);

  /** What the drawer's own close said about the focus, for the mode effect that gives it back:
   *  'back' (to what had it, also when nothing has it now) or 'stay' (an outside press, a jump). A
   *  close that comes from outside the drawer says neither. */
  const closing = useRef<'back' | 'stay' | null>(null);
  const close = useCallback((restoreFocus = true) => {
    closing.current = restoreFocus ? 'back' : 'stay';
    setMode('closed');
  }, [setMode]);

  /** The focus goes back to what had it before the list opened, when the list holds it now
   *  (`fromNowhere`: or when nothing does). */
  const giveFocusBack = (fromNowhere: boolean) => {
    const el = drawerRef.current;
    const active = document.activeElement;
    const held = !active || active === document.body ? fromNowhere : !!el?.contains(active);
    if (!held) return;
    // The rail's list button unmounts with its card the moment the drawer opens,
    // so an opener that is gone hands focus to whatever the map shows now.
    const remembered = opener.current;
    const back = remembered && document.contains(remembered) ? remembered : panelRef.current?.querySelector<HTMLElement>(MAP_OPENER) ?? null;
    if (!back) return;
    // WebKit never matches :focus-visible on a programmatic focus, so a
    // keyboard close marks the opener itself: its ring stays until it blurs.
    if (el?.dataset.kb === 'true') markKeyboardFocus(back);
    back.focus({ preventScroll: true });
  };

  /** May the cursor's row take over the focus the drawer took as it opened? Only while the list
   *  is open (an Esc before the row took it gave the focus back: it stays there), and only from
   *  the drawer itself or from nowhere (<body>). A focus the reader put anywhere else meanwhile
   *  is theirs: another part of the list (the search they typed into, a chip) or a place outside
   *  it (Shift+Tab, another panel's box, a dialog that came up). */
  const rowMayTakeFocus = () => {
    const el = drawerRef.current;
    const active = document.activeElement;
    return prevMode.current === 'open' && !!el && (active === el || !active || active === document.body);
  };

  // Mode transitions: remember the opener, expand to the current page, focus
  // the current row when opened straight into `open` (toggle or shortcut).
  // In the commit that opens it, before it is painted: the drawer holds the keyboard (its Esc)
  // from then on, with what had the focus noted first.
  useLayoutEffect(() => {
    const was = prevMode.current;
    prevMode.current = mode;
    if (mode === 'closed') {
      if (was === 'closed') return;
      // Every close gives the focus back here, by one rule: the drawer's own (Esc, its Close), the
      // panels' key router (the chord again, an Esc the drawer did not take) and a change of
      // session. A focus left in the leaving drawer is on nothing once the drawer is gone.
      const how = closing.current;
      closing.current = null;
      if (how !== 'stay') giveFocusBack(how === 'back');
      const t = setTimeout(() => setVisible(false), EXIT_MS);
      return () => clearTimeout(t);
    }
    closing.current = null;
    setVisible(true);
    if (was === 'closed') {
      // WebKit never focuses a clicked button, so a click on the map's list
      // button leaves focus on <body>: the map is then the element to give focus back to.
      const active = document.activeElement;
      const toggle = panelRef.current?.querySelector<HTMLElement>(MAP_OPENER) ?? null;
      opener.current = active instanceof HTMLElement && active !== document.body && !drawerRef.current?.contains(active) ? active : toggle;
      expandTo(p.currentKey);
      // Until a filter is picked, it follows the rule (Open when anything is open).
      if (mem.filter === undefined) setFilterState(p.initialFilter ?? defaultDrawerFilter(c));
      log.info('threads', 'drawer opened', { sessionId, mode, filter: mem.filter ?? 'default' });
      if (mode === 'open') {
        // The drawer itself first, its row a frame later. The row to land on may not be drawn
        // yet (the updates just above unfold the page's ancestors and set the filter, Show in
        // tree clears the search after this), and focusing a row makes it the cursor, so a row
        // focused now could change where the focus lands. Until the row took it, an Esc went to
        // the panels' key router, which closed the drawer without giving the focus back
        // (2026-12-20, WebKit: an Esc 0 or 1 frames after the chord, 20 times in 20).
        drawerRef.current?.focus({ preventScroll: true });
        requestAnimationFrame(() => { if (rowMayTakeFocus()) rowsRef.current?.focusCursor(rowMayTakeFocus); });
      }
    }
    return undefined;
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // A caller that opens the drawer ON a filter (`Show hidden questions` opens on
  // All, the rail's `<n> more` on Pinned) passes it here; a change wins once.
  const lastInitial = useRef(p.initialFilter);
  useEffect(() => {
    if (p.initialFilter === lastInitial.current) return;
    lastInitial.current = p.initialFilter;
    if (p.initialFilter) setFilter(p.initialFilter);
  }, [p.initialFilter, setFilter]);

  // `Show in tree`: expand the ancestors, make sure the current row can show.
  const lastReveal = useRef(p.revealNonce);
  useEffect(() => {
    if (lastReveal.current === p.revealNonce) return;
    lastReveal.current = p.revealNonce;
    expandTo(p.currentKey);
    if (query) setQuery('');
    const cur = tree.byKey.get(p.currentKey);
    const passes = filter === 'all' || (filter === 'open' && !!cur && isOpenish(statusOf(cur, index)));
    if (!passes && p.currentKey !== ROOT_THREAD_KEY) setFilter('all');
  }, [p.revealNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lazy naming (7.1): up to 10 unnamed questions, 2 writes in flight, once each.
  useEffect(() => {
    if (mode === 'closed') return;
    const jobs = lazyNameCandidates(tree, index)
      .filter((e) => !lazyNamed.has(`${sessionId}:${e.headId}`))
      .map((e) => {
        lazyNamed.add(`${sessionId}:${e.headId}`);
        return () => p.meta.patch([e]);
      });
    if (jobs.length === 0) return;
    log.info('threads', 'lazy naming older questions', { sessionId, count: jobs.length });
    void runLimited(jobs, LAZY_NAME_CONCURRENCY);
  }, [mode, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Open mode: an outside click closes (the drawer's own portals are exempt).
  useEffect(() => {
    if (mode !== 'open') return;
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (drawerRef.current?.contains(t) || t.closest(OUTSIDE_EXEMPT)) return;
      close(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [mode, close]);

  const blocked = useCallback(() => overlayOpen
    || document.activeElement === searchRef.current
    || document.querySelector(`${THREAD_OVERLAY_SELECTOR}[data-thread-overlay="confirm"], .thread-menu`) !== null, [overlayOpen]);
  useDrawerPeekClose({ active: mode === 'peek', panelRef, drawerRef, blocked, onClose: () => close(false) });

  const onJumped = useCallback(() => close(false), [close]);
  const clearSearch = useCallback(() => { setQuery(''); searchRef.current?.focus({ preventScroll: true }); }, [setQuery]);
  const showAll = useCallback(() => { setQuery(''); setFilter('all'); searchRef.current?.focus({ preventScroll: true }); }, [setQuery, setFilter]);

  // Finder-style type-to-search: the key lands at the END of the query. The end is read when the
  // frame comes: more may be typed into the search before it (a page slow to draw), and the caret
  // must not go back in front of that.
  const typeToSearch = useCallback((ch: string) => {
    setQuery(query + ch);
    const el = searchRef.current;
    el?.focus({ preventScroll: true });
    requestAnimationFrame(() => { if (el) el.setSelectionRange(el.value.length, el.value.length); });
  }, [query, setQuery]);

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const take = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'ArrowDown') { take(); rowsRef.current?.focusFirstMatch(); }
    else if (e.key === 'Enter') { take(); rowsRef.current?.openFirstMatch(); }
    else if (e.key === 'Escape') { take(); if (query) setQuery(''); else close(); }
  };
  // Esc anywhere else in the drawer (chips, header buttons) closes it. A key the rows answer,
  // pressed while the drawer itself holds the focus (as it opens, until its row takes it), is the
  // drawer's too and never the page's, where Enter and the digits answer a question card and End
  // takes the chat to its end. A character goes to the search as from a row, so nothing typed is
  // lost. The keys that act on a row do nothing: which row is the cursor's is sure only once it
  // has the focus.
  const onDrawerKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return;
    const rowKey = mode !== 'closed' && e.target === e.currentTarget && isTreeRowKey(e);
    if (e.key !== 'Escape' && !rowKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') close();
    else if (isTypeToSearchKey(e)) typeToSearch(e.key);
  };

  if (mode === 'closed' && !visible) return null;

  const chips = chipCounts(c);
  const summary = summaryText(c);
  const olderKeys = c.older > 0 ? p.actions.olderKeys() : [];
  const loading = tree.threads.length <= 1;
  return (
    <div
      ref={drawerRef}
      className="thread-drawer"
      data-mode={mode}
      data-state={mode === 'closed' ? 'closing' : 'open'}
      data-narrow={panelWidth > 0 && panelWidth < 420 ? 'true' : undefined}
      style={drawerTop !== null ? { top: drawerTop } : undefined}
      role="dialog"
      aria-modal="false"
      aria-label="All questions"
      tabIndex={-1}
      onKeyDown={onDrawerKey}
      onKeyDownCapture={(e) => { if (!isModifierOnly(e.key)) e.currentTarget.dataset.kb = 'true'; }}
      onPointerDownCapture={(e) => { delete e.currentTarget.dataset.kb; }}
      onPointerDown={() => { if (mode === 'peek') setMode('open'); }}
    >
      <div className="thread-drawer-body">
        <div className="thread-drawer-head">
          {/* Each `<n> word` segment is kept whole: a wrap goes between
              segments, never between a number and its noun (N10). */}
          <span className="thread-drawer-summary">
            {summary.split(' · ').map((seg, i) => (
              <Fragment key={seg}>{i > 0 && ' · '}<span className="thread-drawer-summary-seg" data-choice-exempt="a piece of the summary text, not a segmented control">{seg}</span></Fragment>
            ))}
          </span>
          <button type="button" className="btn btn-icon btn-sm thread-drawer-close" title="Close (Esc)" aria-label="Close (Esc)" onClick={() => close()}>
            {ICON_CLOSE}
          </button>
        </div>
        {/* Removed questions come back through the drawer (the root More menu
            that used to offer this is gone): a row under All, like the older row. */}
        {p.hiddenCount > 0 && !p.showHidden && filter === 'all' && (
          <div className="thread-drawer-hidden">
            <span>{p.hiddenCount === 1 ? '1 hidden question' : `${p.hiddenCount} hidden questions`}</span>
            <button type="button" className="btn btn-link btn-sm thread-tree-text-btn" onClick={() => p.setShowHidden(true)}>
              {`Show hidden questions (${p.hiddenCount})`}
            </button>
          </div>
        )}
        {olderKeys.length > 0 && (
          <div className="thread-drawer-older">
            <span>{pluralQuestions(olderKeys.length).replace(/question/, 'older question')}</span>
            <button type="button" className="btn btn-link btn-sm thread-tree-text-btn" onClick={() => { void p.actions.markOlderDone(olderKeys); }}>
              Archive older questions
            </button>
          </div>
        )}
        <SearchField small fieldClassName="thread-drawer-search" data-no-draft="search"
          icon={<ThreadSearchIcon size={13} />}
          ref={searchRef}
          type="search"
          className="thread-drawer-search-input"
          placeholder="Search questions and pins"
          aria-label="Search questions and pins"
          value={query}
          spellCheck={false}
          setText={setQuery}
          onKeyDown={onSearchKey}
          onClear={clearSearch}
          clearClassName="thread-drawer-search-clear"
        />
        <ChipGroup className="thread-drawer-chips" role="group" aria-label="Filter">
          {(['all', 'open', 'pinned'] as const).map((f) => (
            <Chip key={f} className="thread-drawer-chip" pressed={filter === f} onClick={() => setFilter(f)}
              title={f === 'open' ? openChipTitle(c) : undefined} count={chips[f]}>
              {/* The space keeps the chip's text "All 3", as it reads aloud. */}
              {f === 'all' ? 'All' : f === 'open' ? 'Open' : 'Pinned'}{' '}
            </Chip>
          ))}
        </ChipGroup>
        <div className="thread-drawer-scroll">
          <ThreadTreeRows
            ref={rowsRef}
            sessionId={sessionId} tree={tree} index={index} pins={pins} pinsApi={p.pinsApi} live={live}
            drafts={p.drafts} pending={p.pending} currentKey={p.currentKey} unreadKeys={p.unreadKeys}
            answeredAt={p.answeredAt} actions={p.actions} filter={filter} query={query}
            collapsed={collapsed} doneGroupsOpen={doneGroupsOpen} showHidden={p.showHidden} loading={loading}
            onToggleCollapsed={(k) => setCollapsed((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; })}
            onToggleDoneGroup={(k) => setDoneGroupsOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; })}
            revealNonce={p.revealNonce} onNavigate={p.onNavigate} onJumpPin={p.onJumpPin} onJumped={onJumped}
            onEscape={() => close()} onShowAll={showAll} onOverlayChange={setOverlayOpen}
            onFocusSearch={() => searchRef.current?.focus({ preventScroll: true })}
            onTypeToSearch={typeToSearch}
          />
        </div>
      </div>
    </div>
  );
}
