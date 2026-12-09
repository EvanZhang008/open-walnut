/**
 * The question stack of one session panel (spec 5.4, 5.5): the path from the
 * main conversation to the page on screen, push / pop / cross-branch jumps, the
 * pending page an Ask opens, per-page drafts and landing records, reload
 * restore, the key router registration (Esc pops, Cmd/Ctrl+Shift+E toggles the
 * drawer) and `data-thread-depth` on the panel root.
 *
 * Only the page on screen renders; the timeline (SessionChatHistory) filters the
 * ONE row pipeline by `currentKey`. The pure rules live in thread-stack-state.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { askPlacement, type NavRetarget } from '@/utils/tree-split-state';
import type { SessionPinnedQuote, SessionThreadAnchor } from '@/types/session';
import type { ThreadStackApi, ThreadStackNav } from '@/contexts/SessionThreadsContext';
import type {
  ThreadDraftRow, ThreadDrawerFilter, ThreadDrawerMode, ThreadMetaIndex, ThreadNavBridge, ThreadNavVia,
  ThreadPendingPage, ThreadToastApi,
} from '@/components/sessions/thread-ui-contract';
import { usePanelKeyRouter } from '@/hooks/usePanelKeyRouter';
import { ROOT_THREAD_KEY, fileOfParent, findSamePassageThread, type ThreadTree } from '@/utils/thread-tree';
import { fallbackTitle } from '@/utils/thread-meta';
import {
  DRAFT_ROW_LABEL, composerDraftKey, escapeDecision, isPendingKey, pageLeave, pendingPageKey, planNavigation,
  stackPathOf, widthTier, type PageLanding,
} from '@/utils/thread-stack-state';
import { readDraft, writeDraft as writeStoredDraft } from '@/utils/drafts';
import {
  headIdsOfPath, pathForLeaf, readAskDrafts, readPersistedStack, readUrlLeaf, restorePath, setThreadLeaf,
  writeAskDrafts, writePersistedStack, type PersistedStack,
} from '@/utils/thread-stack-persist';
import { onDraftSettled, subscribeDraft } from '@/utils/drafts';
import { nextSamePassageKeys } from '@/utils/thread-same-passage';
import { VIEWED_PREFIX, readViewed, writeViewed } from '@/utils/thread-viewed-store';
import { log } from '@/utils/log';

/** The widths `panelWidth` is compared against (the drawer toggle's narrow form, 560). */
const PANEL_WIDTH_TIERS = [560, 600, 720] as const;

export const HEAD_GONE_TEXT = 'This question is no longer in the transcript.';

export interface ComposerProbe {
  /** Is the composer's textarea focused? */
  focused: () => boolean;
  /** The composer's text right now (composed, chips included). */
  text: () => string;
}

export interface UseThreadStackArgs {
  sessionId: string;
  tree: ThreadTree;
  anchors: SessionThreadAnchor[];
  hiddenKeys: ReadonlySet<string>;
  metaIndex: ThreadMetaIndex;
  panelRef: RefObject<HTMLElement | null>;
  /** Tree Mode is chosen (not Conversation Mode). The stack is live when
   *  this holds AND the session has questions (or a pending page). */
  stackView: boolean;
  composer: ComposerProbe;
  /** What Esc reads instead of `composer` when a second composer can hold the
   *  focus (Tree Mode's split: the left half's). The draft flush on a navigation
   *  always reads `composer`, the one that writes into the page on screen. */
  escapeProbe?: ComposerProbe;
  /** Cmd+[ / Cmd+] (Tree Mode's path bar, useTreeSplit): true when used. */
  onPairMove?: (dir: -1 | 1) => boolean;
  /** Tree Mode's split (useTreeSplit.retarget): what a navigation onto a level
   *  of the trail does instead while pages sit side by side (focus a page on
   *  screen, or slide the pages), or null to go as asked. */
  retarget?: (toPath: readonly string[], via: ThreadNavVia) => NavRetarget | null;
  toast: ThreadToastApi;
  /** Focus the composer without moving the timeline. */
  focusComposer: () => void;
  /** Conversation Mode: a pending page the composer is writing to (the reader
   *  quoted it into the chat) stays a draft when the stack moves off it. */
  keepPending?: (pageKey: string) => boolean;
  /** The newest answer's time of a question, when it has one (for unread). */
  answeredAtOf?: (key: string) => number | undefined;
  /** The whole transcript is loaded (not phase 1, not a windowed tail). Until
   *  then a reload restore whose page head is missing keeps waiting for it. */
  historyComplete?: boolean;
}

/** What a reload asks to land on: the stored path (head ids), else the URL's leaf. */
export type RestoreWant = { path: readonly string[] } | { leaf: string };

/**
 * One reload-restore attempt: the path to land on, `null` to give up (the root,
 * no toast), or `'wait'` while the page head may sit in a part of the transcript
 * that is not loaded yet (phase 1, a windowed tail).
 */
export function restoreAttempt(
  tree: ThreadTree,
  want: RestoreWant | null,
  hiddenKeys: ReadonlySet<string>,
  historyComplete: boolean,
): string[] | null | 'wait' {
  if (!want) return null;
  const path = 'path' in want ? restorePath(tree, want.path) : pathForLeaf(tree, want.leaf);
  if (!path) return historyComplete ? null : 'wait';
  if (path.length < 2 || path.some((k) => hiddenKeys.has(k))) return null;
  return path;
}

export interface ThreadDrawerState {
  mode: ThreadDrawerMode;
  setMode: (mode: ThreadDrawerMode) => void;
  filter?: ThreadDrawerFilter;
  revealNonce: number;
  showHidden: boolean;
  setShowHidden: (show: boolean) => void;
  open: (filter?: ThreadDrawerFilter) => void;
  reveal: () => void;
}

export interface ThreadStackHandle {
  api: ThreadStackApi;
  bridge: ThreadNavBridge;
  drawer: ThreadDrawerState;
  /** A pending page's first send landed under `key`: swap it in place. `pageKey`
   *  names a draft that is not on the path (sent from the chat's composer). */
  promotePending: (key: string, pageKey?: string) => void;
  /** That first send settled: its words go when it was accepted, and come back
   *  as a draft row when it was refused. */
  settlePending: (page: ThreadPendingPage, ok: boolean) => void;
  /** Head id to when that page was last on screen. */
  lastViewedAt: ReadonlyMap<string, number>;
  /** The question `key` is (or was until now) on screen: viewed now, or at
   *  `atLeast` when that is later (its newest answer, so a clock skew between
   *  the host and this browser never leaves a read answer unread). */
  markViewed: (key: string, atLeast?: number) => void;
  /** The same by head id, for a question the tree does not know yet (its first send). */
  markHeadViewed: (headId: string) => void;
  /** The stack is live (stack view, and questions or a pending page exist). */
  enabled: boolean;
  /**
   * Questions exist (or a pending page / a draft does), whichever view is on.
   * In Conversation Mode the path is not a page but the composer's TARGET: the
   * question a click on a turn label or a sidebar row selected, or the pending
   * question an Ask opened; the timeline stays unfiltered. Esc clears it.
   */
  active: boolean;
  /** The panel's width TIER (widthTier: 0 unmeasured or no questions; the
   *  toggle's narrow label reads it). */
  panelWidth: number;
}

interface StackState {
  path: string[];
  pending?: ThreadPendingPage;
  nav: ThreadStackNav | null;
  /** Pages on the path that carry the same-passage note (thread-same-passage.ts). */
  samePassageKeys: string[];
}

const ROOT_STATE: StackState = { path: [ROOT_THREAD_KEY], nav: null, samePassageKeys: [] };

/** A page's words in the draft store (utils/drafts.ts); blank words are no draft. */
function writeDraft(key: string, text: string) {
  writeStoredDraft(key, text.trim() ? text : '');
}

interface LeaveOpts {
  /** The open comment card's box: for a pending page, the Ask's words (the
   *  composer probe cannot see them). Absent when no card is open. */
  leftText?: string;
}

export function useThreadStack(args: UseThreadStackArgs): ThreadStackHandle {
  const { sessionId, tree } = args;
  const [state, setState] = useState<StackState>(ROOT_STATE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const argsRef = useRef(args);
  argsRef.current = args;
  const landings = useRef(new Map<string, PageLanding>()).current;
  const capture = useRef<((from: string, to: string, pending?: ThreadPendingPage) => void) | null>(null);
  const seq = useRef(0);
  const [drafts, setDrafts] = useState<Map<string, ThreadPendingPage>>(() => new Map());
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  // A draft question (an unsent page left with text) keeps the stack on too: its
  // row is the way back to it.
  const active = tree.threads.length > 1 || !!state.pending || drafts.size > 0;
  const enabled = args.stackView && active;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const activeRef = useRef(active);
  activeRef.current = active;
  const lastViewed = useRef(new Map<string, number>());
  const [viewedTick, setViewedTick] = useState(0);
  /** The reload restore is decided (landed, given up, or the reader moved first). */
  const restored = useRef(false);
  /** What storage / the URL asked for, read once per session (later writes of
   *  this tab must not change what the reload wanted). */
  const restoreWant = useRef<{ want: RestoreWant | null; pages: PersistedStack['pages'] } | null>(null);
  const grace = useRef(new Map<string, number>());

  // Session switch: a fresh stack (never carry a page across transcripts). The
  // viewed times come from localStorage at once (they decide unread marks). The
  // Asks left with words come back at once, from the durable list: a navigation
  // before the tree is ready must not write a list without them.
  useEffect(() => {
    setState(ROOT_STATE);
    landings.clear();
    lastViewed.current = readViewed(sessionId);
    setViewedTick((n) => n + 1);
    const kept = new Map(readAskDrafts(sessionId).filter((d) => readDraft(composerDraftKey(sessionId, d.pageKey, argsRef.current.tree)).trim())
      .map((d) => [d.pageKey, d] as const));
    draftsRef.current = kept;
    setDrafts(kept);
    restored.current = false;
    restoreWant.current = null;
  }, [sessionId, landings]);

  const headOf = useCallback((key: string) => (key === ROOT_THREAD_KEY || isPendingKey(key)
    ? key : argsRef.current.tree.byKey.get(key)?.headId ?? key), []);

  const persist = useCallback(() => {
    const s = stateRef.current;
    const t = argsRef.current.tree;
    const pages: PersistedStack['pages'] = {};
    for (const [key, rec] of landings) {
      if (isPendingKey(key)) continue;
      pages[key === ROOT_THREAD_KEY ? '' : headOf(key)] = rec;
    }
    const sid = argsRef.current.sessionId;
    const hasWords = (pageKey: string) => !!readDraft(composerDraftKey(sid, pageKey, t)).trim();
    const drafts = [...draftsRef.current.values()];
    // The Ask on screen with words typed for it is a draft too: a reload or a
    // restart before it is left must not lose which passage it was about.
    if (s.pending && !draftsRef.current.has(s.pending.pageKey) && hasWords(s.pending.pageKey)) drafts.push(s.pending);
    writePersistedStack(sid, {
      path: headIdsOfPath(t, s.path),
      pages,
      lastViewedAt: Object.fromEntries(lastViewed.current),
      drafts,
    });
    // Another tab or browser keeps its own Asks in the same list: theirs stay
    // while their words do (a sent or emptied Ask has none left).
    const mine = new Set(drafts.map((d) => d.pageKey));
    const theirs = readAskDrafts(sid).filter((d) => !mine.has(d.pageKey));
    writeAskDrafts(sid, [...drafts, ...theirs].filter((d) => hasWords(d.pageKey)));
  }, [landings, headOf]);

  /** A later view of an answer already viewed changes no unread mark, so it
   *  re-renders nothing: the stack's push views the page, and the viewing
   *  effect views it again a frame later; that second render of the whole
   *  timeline cost ~35ms per push (C38). `answeredAt`: its newest answer. */
  const noteViewed = useCallback((head: string, at: number, answeredAt?: number) => {
    const prev = lastViewed.current.get(head) ?? -Infinity;
    if (prev >= at) return;
    lastViewed.current.set(head, at);
    writeViewed(argsRef.current.sessionId, { [head]: at });
    if (answeredAt === undefined || prev < answeredAt) setViewedTick((n) => n + 1);
  }, []);
  const markViewed = useCallback((key: string, atLeast?: number) => {
    if (key === ROOT_THREAD_KEY || isPendingKey(key)) return;
    // A key the tree does not know has no head to keep it under.
    const head = argsRef.current.tree.byKey.get(key)?.headId;
    if (!head) return;
    const answeredAt = atLeast ?? argsRef.current.answeredAtOf?.(key);
    noteViewed(head, Math.max(Date.now(), answeredAt ?? 0), answeredAt);
  }, [noteViewed]);
  const markHeadViewed = useCallback((head: string) => {
    if (head) noteViewed(head, Date.now());
  }, [noteViewed]);
  // Another tab of this session viewed a question: take its times too.
  useEffect(() => {
    const key = `${VIEWED_PREFIX}${sessionId}`;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key) return;
      let changed = false;
      for (const [head, at] of readViewed(sessionId)) {
        if ((lastViewed.current.get(head) ?? -Infinity) < at) { lastViewed.current.set(head, at); changed = true; }
      }
      if (changed) setViewedTick((n) => n + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [sessionId]);

  /** Every navigation goes through here: plan, capture the page being left,
   *  keep or drop a pending page's draft, then swap the path. */
  /** 'focus': the split kept its pages and focused the level (its composer has the focus). */
  const navigate = useCallback((askedPath: string[], via: ThreadNavVia, toPending?: ThreadPendingPage, opts?: LeaveOpts): 'focus' | 'moved' | 'none' => {
    const s = stateRef.current;
    // Pages side by side (Tree Mode's split): a move onto a level already on
    // screen only focuses it, one onto a level left of them slides them.
    const re = toPending ? null : argsRef.current.retarget?.(askedPath, via) ?? null;
    if (re?.kind === 'focus') return 'focus';
    const toPath = re?.kind === 'path' ? re.path : askedPath;
    const plan = planNavigation(s.path, toPath);
    if (plan.direction === 'none') return 'none';
    // The reader moved before a waiting reload restore found its page: his move wins.
    restored.current = true;
    const a = argsRef.current;
    const leavingPending = !!s.pending && plan.from === s.pending.pageKey;
    // Conversation Mode: the path is the card's question, never the composer's,
    // so the composer's words stay under its own key; only a card's words for
    // an Ask are kept here.
    const cardOnly = !a.stackView;
    const leave = pageLeave({
      leavingPending,
      composerText: cardOnly ? '' : a.composer.text(),
      ...(opts?.leftText !== undefined ? { cardText: opts.leftText } : {}),
    });
    // A quoted Ask's words are the composer's, under the same key: left alone.
    const quoted = leavingPending && !!s.pending && !!a.keepPending?.(s.pending.pageKey);
    if (!cardOnly || (leavingPending && opts?.leftText !== undefined && !quoted)) {
      writeDraft(composerDraftKey(a.sessionId, plan.from, a.tree), leave.fromDraft);
    }
    if (leavingPending && s.pending) {
      const left = s.pending;
      const keep = leave.keepPendingDraft || quoted;
      setDrafts((prev) => {
        if (!keep && !prev.has(left.pageKey)) return prev;
        const next = new Map(prev);
        if (keep) next.set(left.pageKey, left); else next.delete(left.pageKey);
        return next;
      });
    }
    capture.current?.(plan.from, plan.pushed[0] ?? plan.to, toPending ?? s.pending);
    // The page being left takes its rows with it. The click that asked for this
    // push left a caret (a collapsed selection) in one of them, and removing the
    // node a selection sits in made Chromium update style and layout inside
    // React's commit: 17 to 20 ms of the push's long task (C38). A caret in a
    // row carries nothing; a real selection (a dragged range) is left alone.
    const sel = document.getSelection();
    const anchor = sel?.anchorNode;
    const anchorEl = anchor instanceof Element ? anchor : anchor?.parentElement;
    if (sel && sel.isCollapsed && anchorEl?.closest('[data-message-id]') && a.panelRef.current?.contains(anchorEl)) sel.removeAllRanges();
    markViewed(plan.from);
    markViewed(plan.to);
    seq.current += 1;
    const firstEntry = !landings.has(plan.to);
    const pending = toPending ?? (s.pending && toPath.includes(s.pending.pageKey) ? s.pending : undefined);
    const next: StackState = {
      path: toPath,
      ...(pending ? { pending } : {}),
      nav: { seq: seq.current, from: plan.from, to: plan.to, direction: plan.direction, via, popped: plan.popped, firstEntry },
      samePassageKeys: nextSamePassageKeys(s.samePassageKeys, toPath, plan, via),
    };
    stateRef.current = next;
    setState(next);
    log.info('threads', plan.direction, {
      sessionId: a.sessionId, headId: headOf(plan.to), from: headOf(plan.from), to: headOf(plan.to), via,
    });
    queueMicrotask(persist);
    return 'moved';
  }, [landings, markViewed, headOf, persist]);

  const pushTo = useCallback((key: string, via: ThreadNavVia, opts?: LeaveOpts) => {
    const draft = draftsRef.current.get(key);
    if (draft) {
      navigate([...stackPathOf(argsRef.current.tree, draft.parentKey), draft.pageKey], via, draft, opts);
      return;
    }
    // The pending page is no tree node: its path is its parent's plus itself
    // (the tree would path an unknown key to Main and drop the page).
    const pending = stateRef.current.pending;
    if (pending && key === pending.pageKey) {
      navigate([...stackPathOf(argsRef.current.tree, pending.parentKey), pending.pageKey], via, pending, opts);
      return;
    }
    navigate(stackPathOf(argsRef.current.tree, key), via, undefined, opts);
  }, [navigate]);

  const popTo = useCallback((key: string, via: ThreadNavVia) => {
    const path = stateRef.current.path;
    const at = path.indexOf(key);
    navigate(at >= 0 ? path.slice(0, at + 1) : stackPathOf(argsRef.current.tree, key), via);
  }, [navigate]);

  const back = useCallback((via: ThreadNavVia) => {
    const path = stateRef.current.path;
    if (path.length > 1) navigate(path.slice(0, -1), via);
  }, [navigate]);

  const popToVisibleAncestor = useCallback((key: string) => {
    const path = stateRef.current.path;
    const at = path.indexOf(key);
    if (at <= 0) return;
    let target = at - 1;
    while (target > 0 && argsRef.current.hiddenKeys.has(path[target])) target--;
    navigate(path.slice(0, target + 1), 'remove');
  }, [navigate]);

  /** Ask on a passage (spec 5.4): the question already about this exact passage,
   *  or a pending page on top of the page the passage is on. Nothing is written. */
  const ask = useCallback((target: { msgId: string; quote: SessionPinnedQuote; line?: number }, opts?: { focusComposer?: boolean; onScreenKey?: string; onScreenPath?: readonly string[] }) => {
    const a = argsRef.current;
    const focus = opts?.focusComposer !== false;
    const same = findSamePassageThread(a.tree, a.anchors, a.hiddenKeys, { parent: target.msgId, quote: target.quote });
    if (same) {
      // A question on screen beside the page took the focus itself.
      const went = navigate(stackPathOf(a.tree, same), 'same-passage');
      if (went !== 'focus' && focus) a.focusComposer();
      return;
    }
    // A passage in an answer that is still streaming (or not refetched yet) is
    // not in the tree: it is on the page on screen, so the question goes on top
    // of THAT page, never under Main (C4). A passage of a FILE hangs off root.
    // A page beside the right one names its own (`onScreenKey`, and its path when
    // it is no level of the stack's, the sibling page): a passage there is on
    // that page, not on the right page.
    const s = stateRef.current;
    const isFile = fileOfParent(target.msgId) !== null;
    const known = isFile ? ROOT_THREAD_KEY : a.tree.byRow.get(target.msgId)?.key;
    const place = askPlacement({ path: s.path, pendingParentKey: s.pending?.parentKey, known, onScreenKey: opts?.onScreenKey, onScreenPath: opts?.onScreenPath });
    const parentKey = place.parentKey;
    const pending: ThreadPendingPage = {
      pageKey: pendingPageKey(target.msgId, target.quote.exact),
      parentKey,
      parentMsgId: target.msgId,
      quote: target.quote,
      ...(isFile && target.line ? { line: target.line } : {}),
      title: fallbackTitle(target.quote.exact),
    };
    const base = known !== undefined ? stackPathOf(a.tree, parentKey) : place.base;
    navigate([...(base.length ? base : [ROOT_THREAD_KEY]), pending.pageKey], 'ask', pending);
    if (focus) a.focusComposer();
  }, [navigate]);

  const openDraft = useCallback((pageKey: string) => pushTo(pageKey, 'draft'), [pushTo]);

  const leavePending = useCallback((cardText: string | undefined, via: ThreadNavVia) => {
    const s = stateRef.current;
    const p = s.pending;
    if (!p || s.path[s.path.length - 1] !== p.pageKey) return false;
    navigate(s.path.slice(0, -1), via, undefined, cardText !== undefined ? { leftText: cardText } : undefined);
    return true;
  }, [navigate]);

  /** Drop an Ask not sent yet, wherever it is: the page on screen leaves as an
   *  Ask closed with nothing written, and a draft off the path goes from the
   *  drafts with its stored words (the composer chip's × on a quoted Ask). */
  const dropDraft = useCallback((pageKey: string, via: ThreadNavVia) => {
    const s = stateRef.current;
    if (s.pending?.pageKey === pageKey && s.path[s.path.length - 1] === pageKey) {
      navigate(s.path.slice(0, -1), via, undefined, { leftText: '' });
    }
    writeDraft(composerDraftKey(argsRef.current.sessionId, pageKey, argsRef.current.tree), '');
    setDrafts((prev) => {
      if (!prev.has(pageKey)) return prev;
      const next = new Map(prev);
      next.delete(pageKey);
      return next;
    });
  }, [navigate]);

  /** The first send of a pending page: the page becomes the question in place
   *  (same scroll box, no animation), its draft row goes away. Its words stay
   *  stored until the send is accepted (settlePending). */
  const promotePending = useCallback((key: string, draftKey?: string) => {
    const s = stateRef.current;
    const pageKey = draftKey ?? s.pending?.pageKey;
    if (!pageKey) return;
    setDrafts((prev) => {
      if (!prev.has(pageKey)) return prev;
      const next = new Map(prev);
      next.delete(pageKey);
      return next;
    });
    // A draft off the path (sent from the chat's composer): nothing on screen to swap.
    if (s.pending?.pageKey !== pageKey) return;
    const rec = landings.get(pageKey);
    if (rec) { landings.set(key, rec); landings.delete(pageKey); }
    grace.current.set(key, Date.now() + 15_000);
    const next: StackState = {
      path: s.path.map((k) => (k === pageKey ? key : k)),
      nav: s.nav,
      samePassageKeys: s.samePassageKeys.filter((k) => k !== pageKey),
    };
    stateRef.current = next;
    setState(next);
    log.info('threads', 'pending page sent', { sessionId: argsRef.current.sessionId, headId: headOf(key) });
    queueMicrotask(persist);
  }, [landings, headOf, persist]);

  const settlePending = useCallback((page: ThreadPendingPage, ok: boolean) => {
    const key = composerDraftKey(argsRef.current.sessionId, page.pageKey, argsRef.current.tree);
    if (ok) { writeDraft(key, ''); queueMicrotask(persist); return; }
    if (!readDraft(key).trim()) return;
    const next = new Map(draftsRef.current);
    next.set(page.pageKey, page);
    draftsRef.current = next;
    setDrafts(next);
    log.info('threads', 'pending page send refused, kept as a draft', { sessionId: argsRef.current.sessionId });
    queueMicrotask(persist);
  }, [persist]);

  // A Retry sent the words a refused first send left as a draft row: that row goes, no other.
  useEffect(() => onDraftSettled((origin) => {
    const a = argsRef.current;
    const pageKey = [...draftsRef.current.keys()].find((k) => composerDraftKey(a.sessionId, k, a.tree) === origin.key);
    if (!pageKey) return;
    const next = new Map(draftsRef.current);
    next.delete(pageKey);
    draftsRef.current = next;
    setDrafts(next);
    queueMicrotask(persist);
  }), [persist]);

  // ── Reload restore (C69): once per session, when the tree knows its questions.
  // Every head on the stored path must still exist, else the root, silently.
  const treeReady = tree.threads.length > 1;
  const historyComplete = args.historyComplete ?? true;
  useEffect(() => {
    if (restored.current || !treeReady) return;
    if (!restoreWant.current) {
      const stored = readPersistedStack(sessionId);
      if (stored) {
        // The tab's own copy and localStorage's: the later time wins.
        for (const [head, at] of Object.entries(stored.lastViewedAt)) {
          if ((lastViewed.current.get(head) ?? -Infinity) < at) lastViewed.current.set(head, at);
        }
        setViewedTick((n) => n + 1);
        if (stored.drafts.length) {
          setDrafts((prev) => {
            const next = new Map(prev);
            for (const d of stored.drafts) if (!next.has(d.pageKey)) next.set(d.pageKey, d);
            return next;
          });
        }
      }
      let want: RestoreWant | null = null;
      if (stored && stored.path.length > 0) want = { path: stored.path };
      else {
        const leaf = typeof window === 'undefined' ? null : readUrlLeaf(window.location.search, sessionId);
        if (leaf) want = { leaf };
      }
      restoreWant.current = { want, pages: stored?.pages ?? {} };
    }
    const { want, pages } = restoreWant.current;
    // Each attempt: the remembered scroll of every page the tree knows so far.
    for (const node of tree.threads) {
      const rec = pages[node.key === ROOT_THREAD_KEY ? '' : node.headId];
      if (rec && !landings.has(node.key)) landings.set(node.key, rec);
    }
    const path = restoreAttempt(tree, want, argsRef.current.hiddenKeys, historyComplete);
    if (path === 'wait') return;
    restored.current = true;
    if (!path) return;
    seq.current += 1;
    const leafKey = path[path.length - 1];
    const next: StackState = {
      path,
      nav: { seq: seq.current, from: ROOT_THREAD_KEY, to: leafKey, direction: 'none', via: 'reload', popped: [], firstEntry: !landings.has(leafKey) },
      samePassageKeys: [],
    };
    stateRef.current = next;
    setState(next);
    log.info('threads', 'restored', { sessionId, headId: headOf(leafKey), depth: path.length - 1 });
  }, [treeReady, tree, sessionId, landings, headOf, historyComplete]);

  // Drafts changed (a pending page left with text, or sent): persist.
  useEffect(() => { if (restored.current) persist(); }, [drafts, persist]);
  // Words typed for the Ask on screen (its card or the composer): the durable
  // list follows, so the Ask is there after a reload even before it is left.
  const pendingKey = state.pending?.pageKey;
  useEffect(() => {
    if (!pendingKey) return;
    return subscribeDraft(composerDraftKey(sessionId, pendingKey, argsRef.current.tree), () => { queueMicrotask(persist); });
  }, [pendingKey, sessionId, persist]);

  // The page's question left the transcript (a rewrite): back to the root, once.
  // A just-promoted page gets a grace period: the tree that knows it is published
  // by the timeline one render later.
  const pathGone = treeReady && state.path.some((k) => k !== ROOT_THREAD_KEY && !isPendingKey(k)
    && !tree.byKey.has(k) && (grace.current.get(k) ?? 0) < Date.now());
  useEffect(() => {
    if (!pathGone) return;
    log.warn('threads', 'page head is gone from the transcript, back to the root', { sessionId });
    navigate([ROOT_THREAD_KEY], 'head-gone');
    argsRef.current.toast.show({ text: HEAD_GONE_TEXT, toastReason: 'failure', ms: 4000 });
  }, [pathGone, navigate, sessionId]);

  // ── Drawer state (P4's ThreadTreeDrawer is controlled from here) ──
  const [drawerMode, setDrawerMode] = useState<ThreadDrawerMode>('closed');
  const [drawerFilter, setDrawerFilter] = useState<ThreadDrawerFilter | undefined>(undefined);
  const [revealNonce, setRevealNonce] = useState(0);
  const [showHidden, setShowHidden] = useState(false);
  const drawerModeRef = useRef(drawerMode);
  drawerModeRef.current = drawerMode;
  useEffect(() => { setDrawerMode('closed'); setShowHidden(false); setDrawerFilter(undefined); }, [sessionId]);
  const openDrawer = useCallback((filter?: ThreadDrawerFilter) => {
    setDrawerFilter(filter);
    setDrawerMode('open');
  }, []);
  const reveal = useCallback(() => { setDrawerMode('open'); setRevealNonce((n) => n + 1); }, []);

  // ── Keys: one router picks ONE panel per press (focus first, pointer second).
  usePanelKeyRouter(args.panelRef, {
    sessionId,
    onEscape: () => {
      if (!activeRef.current) return false;
      if (drawerModeRef.current !== 'closed') { setDrawerMode('closed'); return true; }
      // Conversation Mode: the path is the composer's target, not a page, and
      // Esc is not how it is let go (the composer chip's × is). Esc goes on to
      // the panel: once the card is closed, the next Esc leaves fullscreen
      // (2026-10-03: it took three, the second one silently moving the target).
      if (!argsRef.current.stackView) return false;
      const c = argsRef.current.escapeProbe ?? argsRef.current.composer;
      const decision = escapeDecision({ depth: stateRef.current.path.length - 1, composerFocused: c.focused(), composerText: c.text() });
      if (decision !== 'pop') return false;
      back('esc');
      return true;
    },
    onToggleDrawer: () => {
      if (!activeRef.current) return false;
      setDrawerMode((m) => (m === 'closed' ? 'open' : 'closed'));
      return true;
    },
    hasEscapeLayer: () => activeRef.current && drawerModeRef.current !== 'closed',
    onPairMove: (dir) => !!argsRef.current.onPairMove?.(dir),
  });

  const depth = state.path.length - 1;
  // `data-thread-depth` on the panel root: useFullscreen and the key router read
  // it, so one Esc never pops a page AND leaves fullscreen.
  // Tree Mode only: Conversation Mode has no pages for an Esc to pop.
  const pagesOnScreen = active && args.stackView;
  useEffect(() => {
    const el = args.panelRef.current;
    if (!el) return;
    if (pagesOnScreen) el.setAttribute('data-thread-depth', String(depth));
    else el.removeAttribute('data-thread-depth');
  }, [args.panelRef, pagesOnScreen, depth]);

  // The leaf rides the URL (`t<n>` beside the column's `s<n>`).
  const leafKey = state.path[state.path.length - 1];
  const leafHead = enabled && depth > 0 && !isPendingKey(leafKey) ? tree.byKey.get(leafKey)?.headId ?? null : null;
  useEffect(() => { setThreadLeaf(sessionId, leafHead); }, [sessionId, leafHead]);
  useEffect(() => () => setThreadLeaf(sessionId, null), [sessionId]);

  const draftRows = useMemo<ThreadDraftRow[]>(() => [...drafts.values()]
    .filter((d) => d.pageKey !== leafKey)
    .map((d) => ({ pageKey: d.pageKey, parentKey: d.parentKey, label: DRAFT_ROW_LABEL })), [drafts, leafKey]);

  const draftPages = useMemo(() => [...drafts.values()].filter((d) => d.pageKey !== leafKey), [drafts, leafKey]);

  const setCapture = useCallback((fn: ((from: string, to: string, pending?: ThreadPendingPage) => void) | null) => { capture.current = fn; }, []);

  const api = useMemo<ThreadStackApi>(() => ({
    path: state.path,
    currentKey: leafKey,
    depth,
    ...(state.pending && state.path.includes(state.pending.pageKey) ? { pending: state.pending } : {}),
    nav: state.nav,
    pushTo,
    popTo,
    back,
    ask,
    landings,
    setCapture,
    samePassageKey: state.samePassageKeys.includes(leafKey) ? leafKey : null,
    drafts: draftRows,
    draftPages,
    openDraft,
    leavePending,
    dropDraft,
    persist,
  }), [state, leafKey, depth, pushTo, popTo, back, ask, landings, setCapture, draftRows, draftPages, openDraft, leavePending, dropDraft, persist]);

  const bridge = useMemo<ThreadNavBridge>(() => ({
    currentKey: leafKey, depth, pushTo, popTo, popToVisibleAncestor,
  }), [leafKey, depth, pushTo, popTo, popToVisibleAncestor]);

  const drawer = useMemo<ThreadDrawerState>(() => ({
    mode: drawerMode,
    setMode: setDrawerMode,
    ...(drawerFilter ? { filter: drawerFilter } : {}),
    revealNonce,
    showHidden,
    setShowHidden,
    open: openDrawer,
    reveal,
  }), [drawerMode, drawerFilter, revealNonce, showHidden, openDrawer, reveal]);

  // viewedTick re-derives the map identity so unread consumers re-render.
  const lastViewedAt = useMemo(() => new Map(lastViewed.current), [viewedTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // The panel's width TIER (its readers only compare against these), observed
  // only while the session has questions: a resize of a session without them
  // never re-renders the panel, and one with them only when a tier is crossed.
  const [panelWidth, setPanelWidth] = useState(0);
  // The tier last set: the observer's first callback reads the width the effect just read, and a
  // set of the same value right after an update draws the whole panel again (React skips its
  // same-value check while the last update is still on the fiber), one empty draw on every open.
  const tierSet = useRef(0);
  const hasQuestions = tree.threads.length > 1 || !!state.pending || drafts.size > 0;
  useEffect(() => {
    const el = args.panelRef.current;
    if (!hasQuestions || !el || typeof ResizeObserver === 'undefined') return;
    const read = () => {
      const tier = widthTier(el.getBoundingClientRect().width, PANEL_WIDTH_TIERS);
      if (tier === tierSet.current) return;
      tierSet.current = tier;
      setPanelWidth(tier);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [args.panelRef, hasQuestions]);

  return { api, bridge, drawer, promotePending, settlePending, lastViewedAt, markViewed, markHeadViewed, enabled, active, panelWidth };
}
