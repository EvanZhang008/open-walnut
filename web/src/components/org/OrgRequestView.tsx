/**
 * The new Threads screen (experiment threads_request_view; the design he approved on 2026-12-08,
 * "the recommended one"). Two views of the node's threads, read from the stored requests and replies
 * (threads_requests):
 *
 *   List         his requests in their status groups (Needs you, For your information, In progress,
 *                Done folded), each under its thread's header; a thread stands in every group one
 *                of its requests is in, and says how many stand elsewhere.
 *   Thread page  one thread whole, in order: every request with its status, its cards, and the
 *                cards he has read folded behind one line. Its title on the list opens it.
 *
 * Every press greys its card in place for the page's one stay (useRequestStay.ts); nothing animates
 * away. With threads_layers on a sub-thread says its parent, a parent lists its sub-threads, and the
 * list's bar switches to the Tree (request-view-tree.tsx).
 *
 * No search box of its own: the view around it mounts the Threads search (ThreadsViewSearch.tsx), and
 * a hit opens its thread's page here at its request, through the page's own jump (`go`); that page
 * stands in place of the list until the search ends, then gives the list back (threads-search-place.ts).
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { jumpTo } from '@/hooks/scroll-jump';
import type { Task } from '@open-walnut/core';
import { useMinuteNow } from '@/utils/minute-clock';
import { useExperimental, useExperimentalFlags } from '@/hooks/useExperimental';
import { cardView, replyIsCardIn, sharedAnswers, watchedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { usePageViewOf } from '@/utils/view-memory';
import { resolveTaskSessionId } from '@/utils/session-status';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { ICON_CHEVRON_LEFT } from '@/components/common/Icons';
import type { OrgThreadsState } from './useOrgThreads';
import type { OnFollowUp } from './thread-card-answer';
import { ThreadTools } from './thread-card-answer';
import { SnoozedUntil } from './OrgThreadSnooze';
import { focusOnwardFrom } from './ack-stay-focus';
import { useRequestStay, type FiledRecord, type RequestStay } from './useRequestStay';
import type { StayClear } from './ack-stay-release';
import { entriesOf, groupCounts, pageThread, requestGroups, snoozedThreads, REQUEST_GROUPS, REQUEST_GROUP_LABEL, REQUEST_VIEW_PAGE, type LegacyEntry, type RequestEntry, type RequestGroups } from './request-view-model';
import { oldCardsAfter } from './request-view-old-model';
import { OldCardsAtContext, type OldCardsAt } from './request-view-old-cards';
import { DisclosureButton, SegmentedControl } from '@/components/controls';
import { Counts, MovedOutLine, NamedParentPage, RequestParentLine, RequestTree, SubThreads } from './request-view-tree';
import { movedOutOf, namedParent, startedFrom, threadTree, type MovedOut } from './request-view-tree-model';
import { treeActs } from './request-view-tree-acts';
import type { Reveal } from './request-view-parts';
import { RequestBlock, ThreadHeader, ThreadWriteFailure, type RequestActs } from './request-view-cards';
import { pageCounts } from './request-view-watching';
import { useFocusedThread } from './thread-focus';
import { showHitPage } from './threads-search-place';
import { useThreadsSearchHolds } from './useThreadsViewSearch';
import { useKeepCardPlace } from './useKeepCardPlace';
import { RequestListBar, requestDoor, useScreenClear } from './request-view-clear';
import { ThreadOrganize, ThreadOrganizePanel } from './ThreadOrganize';
import '@/styles/notice-card.css';
// The one card frame its reply cards share with the old screen's (.org-request-frame).
import '@/styles/org-threads.css';
import '@/styles/org-requests.css';

const PAGE = REQUEST_VIEW_PAGE;
const isText = (v: unknown): v is string => typeof v === 'string';
type ViewName = 'list' | 'tree';
const isView = (v: unknown): v is ViewName => v === 'list' || v === 'tree';
const VIEW_OPTIONS = [{ value: 'list', label: 'List', testId: 'org-request-view-list' }, { value: 'tree', label: 'Tree', testId: 'org-request-view-tree' }] as const;
const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';
/** The name of threads_layers_auto in Settings (src/core/experimental.ts). */
const WALNUT_PLACES = 'Walnut puts threads of one matter under one parent';

/** Where the focus goes on after a press (ack-stay-focus.ts focusOnwardFrom): the next key he can press, never a greyed one. */
const ONWARD = {
  keys: '[data-testid=org-request-ack], [data-testid=org-answer-option]',
  list: '[data-testid=org-requests]',
  cards: '[data-testid=org-request-card], [data-testid=org-request-decision]',
  head: '[data-testid=org-request-ack], [data-testid=org-answer-option], [data-testid=org-request-reply-key]',
};
/** What the bar's Clear all reads of the list for the focus after its press: every card of the screen, the old ones too. */
const DOOR = requestDoor(ONWARD);

export interface OrgRequestViewProps {
  name: string;
  owner?: Task;
  state: OrgThreadsState;
  onFollowUp: OnFollowUp;
  now?: number;
  /** Threads only: his messages not filed yet, drawn first (ThreadsOnlyView's own rows). */
  pending?: ReactNode;
  /** Watching, drawn by the list (OrgThreads, as the cards' Watching): `onOpen` opens a thread's page. */
  watching?: (onOpen: (id: string) => void) => ReactNode;
  /**
   * The threads drawn with their old card above the groups (request-view-old-cards.tsx: from a task
   * below, or an approval waits on it): `ids` are drawn there alone, never in a group too. `node` is
   * drawn under OldCardsAtContext: the groups and the way to a page, where a card that leaves it says it went.
   */
  oldCards?: { ids: ReadonlySet<string>; node: ReactNode; needs?: boolean };
}

/** One card view per thread object, read once (built at module level: it keeps no render alive, useLeanCallback.ts). */
function entriesMemo(shared: ReturnType<typeof sharedAnswers>, replyCard: boolean): (t: OrgThread) => readonly LegacyEntry[] | undefined {
  const memo = new WeakMap<OrgThread, readonly LegacyEntry[] | undefined>();
  return (t: OrgThread) => {
    if (!memo.has(t)) memo.set(t, replyCard ? cardView(t, shared, { reply: true }).entries ?? [] : undefined);
    return memo.get(t);
  };
}

interface ActsInput {
  state: OrgThreadsState; onFollowUp: OnFollowUp; entriesFor: RequestActs['entries']; node: string; owner: Task | undefined;
  stay: RequestStay; groups: RequestGroups; now: number; go: (id: string, no?: number) => void; rootRef: RefObject<HTMLDivElement | null>;
  tree: RequestActs['tree']; reveal: Reveal | null;
}


/** The page's controls (built at module level, so they keep no render alive: useLeanCallback.ts). */
function requestActs({ state, onFollowUp, entriesFor, node, owner, stay, groups, now, go, rootRef, tree, reveal }: ActsInput): RequestActs {
  return {
    tree, reveal,
    state, onFollowUp, canSend: !!onFollowUp, entries: entriesFor, node, chatSid: owner ? resolveTaskSessionId(owner) : null,
    press: (e, names, word) => stay.press(groups, e.key, names, word, now),
    undoOf: (e, names) => undoOfPress(state, e, names, stay),
    clear: stay.clear && clearPast(stay.clear, rootRef),
    filed: (e, names, record) => stay.file(e.key, names, record),
    open: (id, no) => go(id, no),
    focusOn: (key, cardName) => {
      const root = rootRef.current;
      const request = root?.querySelector<HTMLElement>(`[data-testid=org-request][data-key="${CSS.escape(key)}"]`);
      const card = cardName ? request?.querySelector<HTMLElement>(`[data-name="${CSS.escape(cardName)}"]`) : request;
      if (card) focusOnwardFrom(card, card, ONWARD);
    },
  };
}

/**
 * His Clear all, pressed on a greyed card: the focus goes on to the next key he can press first (the key
 * leaves with the grey), from the key he pressed when the click gave it no focus (WebKit).
 */
function clearPast(clear: StayClear, rootRef: RefObject<HTMLDivElement | null>): StayClear {
  return {
    n: clear.n,
    run: (from) => {
      const card = document.activeElement?.closest<HTMLElement>(ONWARD.cards) ?? from?.closest<HTMLElement>(ONWARD.cards);
      if (card && rootRef.current?.contains(card)) focusOnwardFrom(card, card, ONWARD);
      clear.run();
    },
  };
}

/** The requests moved out that stood before request `e` (after `prev`), by number; `e` null: those after the last. Pure. */
function movedBefore(moved: readonly MovedOut[], e: RequestEntry | null, prev: RequestEntry | undefined): MovedOut[] {
  const lo = prev?.r.no ?? -Infinity;
  const hi = e ? e.r.no ?? -Infinity : Infinity;
  return moved.filter((m) => m.no > lo && m.no < hi);
}

export function OrgRequestView({ name, owner, state, onFollowUp, now: nowGiven, pending, watching, oldCards }: OrgRequestViewProps) {
  const all = state.threads;
  // What the groups draw: every thread but those drawn with their old card.
  const oldIds = oldCards?.ids;
  const listed = useMemo(() => (all && oldIds?.size ? all.filter((t) => !oldIds.has(t.id)) : all ?? []), [all, oldIds]);
  const ownNow = useMinuteNow(nowGiven === undefined && !!all?.length);
  const now = nowGiven ?? ownNow;
  const node = owner?.id ?? name;
  const stay = useRequestStay();
  // The thread page he has open, and whether Done and Snoozed are unfolded: one key each, per node (view-memory.ts usePageViewOf).
  const [threadId, setThreadId] = usePageViewOf(PAGE, 'thread', node, '', isText);
  const [doneUnfolded, setDoneUnfolded] = usePageViewOf(PAGE, 'done', node, false, isFlag);
  const [snoozedUnfolded, setSnoozedUnfolded] = usePageViewOf(PAGE, 'snoozed', node, false, isFlag);
  const groups = useMemo(() => requestGroups(listed, now, stay.placed, stay.order), [listed, now, stay.placed, stay.order]);
  const counts = groupCounts(groups);
  // A thread he snoozed in this stay keeps its place till the stay ends (request-view-model.ts drawnHere), then moves here.
  // One the old cards hold is theirs till their stay ends (`listed`): its snooze, written, taken off by his Undo or put
  // back by a refused one, never draws the Snoozed group beside its greyed card meanwhile (ov6i: the group came and went).
  const snoozed = useMemo(() => snoozedThreads(listed, now, stay.placed), [listed, now, stay.placed]);

  // What the server's card holds now (thread-view.ts cardView): an Acknowledge names only those entries.
  const replyCard = replyIsCardIn(useExperimentalFlags());
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const entriesFor = useMemo(() => entriesMemo(shared, replyCard), [shared, replyCard]);
  const rootRef = useRef<HTMLDivElement>(null);
  // The page's title takes the focus when he opens it, and Back gives it to that thread's title in the list
  // (never on a load that only restores the page he had open).
  const back = useRef<string | null>(null);
  const moved = useRef(false);
  // The request he named by its number (a "#57" link): the page opens at it instead of at its title.
  const aim = useRef<number | null>(null);
  const openRef = useRef<string | undefined>(undefined);
  // A reply a "started from" link names: its folds open (useRevealed) and it takes the focus once drawn.
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const go = useLeanCallback((id: string, no?: number, name?: string) => {
    aim.current = no ?? null;
    setReveal(id && no !== undefined && name ? { threadId: id, no, name, at: Date.now() } : null);
    // A link to a request of the page he is on: brought into view there, nothing else changes.
    if (id && id === openRef.current) { showOnPage(rootRef.current, aim.current); aim.current = null; return; }
    moved.current = true;
    setThreadId(id);
  }, [setThreadId]);
  // List or Tree (threads_layers on): one click shows every thread with its sub-threads (request-view-tree.tsx).
  const layersOn = useExperimental('threads_layers');
  const walnutOn = useExperimental('threads_layers_auto');
  const [view, setView] = usePageViewOf(PAGE, 'view', node, 'list', isView);
  const showTree = useLeanCallback(() => { setThreadId(''); setView('tree'); }, [setThreadId, setView]);
  const tree = useMemo(() => (layersOn && all ? treeActs({ all, walnutOn, state, go, showTree }) : null), [layersOn, all, walnutOn, state, go, showTree]);
  // Each control writes through the one way a card's control writes (useLeaveCard.ts, request-view-cards.tsx); the page greys it.
  const ownActs = useMemo(() => requestActs({ state, onFollowUp, entriesFor, node, owner, stay, groups, now, go, rootRef, tree, reveal }), [onFollowUp, state, stay, groups, entriesFor, node, owner, now, go, tree, reveal]);
  // One Clear all for the whole screen, its own requests' and the old cards' as one, on every key that offers it (request-view-clear.tsx).
  const clears = useScreenClear(ownActs.clear);
  const acts = useMemo(() => (clears.all === ownActs.clear ? ownActs : { ...ownActs, clear: clears.all }), [ownActs, clears.all]);
  // Where a card that leaves the old cards may go: the groups as drawn, and its page; and the screen's Clear all (request-view-old-cards.tsx).
  const oldAtValue = useMemo<OldCardsAt>(() => ({ groups, go, clear: clears }), [groups, go, clears]);
  // One list for the tree and the parent lines: every thread of the node, old-card ones too.
  const treeRows = useMemo(() => (tree && all ? threadTree(all, walnutOn) : []), [tree, all, walnutOn]);

  const open = threadId && all ? pageThread(all, threadId) : undefined;
  // A named parent (no thread of its own) has a page too: its sub-threads.
  const named = !open && threadId && tree ? namedParent(treeRows, threadId) : undefined;
  const pageId = open?.id ?? named?.id;
  useEffect(() => {
    const root = rootRef.current;
    // A page he asked for that is not drawn yet (not loaded): wait for it, nothing focused meanwhile.
    if (!pageId && threadId && moved.current) return;
    const his = moved.current;
    moved.current = false;
    openRef.current = pageId;
    if (pageId) { if (his) showOnPage(root, aim.current); aim.current = null; back.current = pageId; return; }
    const was = back.current;
    back.current = null;
    // Back on the list or the tree: the row of the thread he left takes the focus.
    if (was && his) root?.querySelector<HTMLElement>(`:is([data-testid=org-request-thread][data-thread-id="${CSS.escape(was)}"] [data-testid=org-request-thread-open], [data-testid=org-request-tree-row][data-thread-id="${CSS.escape(was)}"] > [data-testid=org-request-tree-open])`)?.focus({ preventScroll: true });
  }, [pageId]);
  // The reply a link asked for, once its folds opened: brought into view and focused.
  useEffect(() => {
    if (!reveal || reveal.threadId !== pageId) return;
    // Its folds open over a few renders (the read replies, then the fold inside): a few frames at most.
    let id = 0;
    let tries = 12;
    const look = () => {
      const el = rootRef.current?.querySelector<HTMLElement>(`[data-testid=org-request][data-no="${reveal.no}"] [data-name="${CSS.escape(reveal.name)}"]`);
      if (!el) { if (--tries > 0) id = requestAnimationFrame(look); return; }
      if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
      jumpTo(el, { block: 'center' });
      el.focus({ preventScroll: true });
      el.setAttribute('data-revealed', 'true');
    };
    id = requestAnimationFrame(look);
    return () => cancelAnimationFrame(id);
  }, [reveal, pageId]);
  // The sub-threads a page lists, held in their order while a press stays.
  const heldBranches = useRef<{ id: string; list: OrgThread[] } | null>(null);
  // A chat message's thread line asked for one of these (thread-focus.ts askThreadFocus): its page opens,
  // its head brought into view (the head carries its id) and the page marked a moment. A search hit
  // names its request: the page opens at it, and it is that request that is brought up.
  // The page a hit of the node's search opened (the one drawn: a merged thread's is its target's) and
  // the one he stood on as the search began, kept per node beside `thread` so a remount mid-search
  // still gives his place back as the search ends.
  const [hitPage, setHitPage, clearHitPage] = usePageViewOf<HitPageKept | null>(PAGE, 'hitPage', node, null, isHitPage);
  const searching = useThreadsSearchHolds(node);
  const focused = useFocusedThread(owner?.id, all, rootRef, (t, at) => {
    go(t.id, at.no);
    const page = at.search && all ? pageThread(all, t.id) : undefined;
    if (page) setHitPage({ thread: page.id, from: hitPage?.from ?? pageId ?? '' }); else if (hitPage) clearHitPage();
  }, (id, at) => (at.no !== undefined && all && pageThread(all, id)?.id === id ? requestOnPage(id, at.no) : null));
  // The page a hit opened stands in place of the list while it is on show; the search's end gives back
  // what he stood on as it began (the list, or the page he had open), the focus left where the search
  // put it (no Back focus on the thread's row). A search that ended while this view was not mounted
  // gives it back on the next draw.
  const loaded = all !== null;
  useEffect(() => {
    if (!hitPage || !loaded) return;
    if (pageId !== hitPage.thread) { clearHitPage(); return; }
    const back = () => { clearHitPage(); setThreadId(hitPage.from); };
    if (!searching) { back(); return; }
    return showHitPage(node, { thread: hitPage.thread, back });
  }, [hitPage, pageId, node, loaded, searching, clearHitPage, setThreadId]);
  // A sub-thread joining the page's list while his press stays comes in above the card he uses, which keeps its place.
  useKeepCardPlace(rootRef, open?.id ?? '', open && tree ? tree.branches(open.id).length : 0, !!stay.until);
  // List / Tree above the list, the tree and a thread page alike (the design's bar): one click opens
  // the Tree from anywhere; on a page neither is picked, and List goes back to the list.
  const bar = tree && (
    <div className="org-request-bar" data-testid="org-request-bar">
      <SegmentedControl<ViewName> size="sm" aria-label="Show threads as" value={pageId ? null : view} onChange={(v) => { if (v === 'tree') showTree(); else { setView('list'); if (pageId) go(''); } }} options={VIEW_OPTIONS} />
    </div>
  );
  // A run of Organize started on the list stays in sight on a thread's page and the Tree (no bar row there, so no key).
  const organizeRun = <ThreadOrganizePanel node={owner?.id} state={state} />;
  if (all === null) return <div className="org-requests" data-testid="org-requests">{state.error ? <p className="org-thread-error">{state.error}</p> : <LoadingState size="section" title="Loading threads…" />}</div>;
  if (named && tree) {
    return (
      <div ref={rootRef} className="org-requests is-page" data-testid="org-requests" data-view="parent" data-thread-id={named.id}>
        {bar}
        {organizeRun}
        <NamedParentPage n={named} nav={tree.nav} onBack={() => go('')} />
      </div>
    );
  }
  if (open) {
    const entries = entriesOf(open);
    const fresh = tree ? tree.branches(open.id) : [];
    // While a press stays the rows drawn keep their order; one made meanwhile (a card's Branch out links it) joins at the end.
    const kept = stay.until && heldBranches.current?.id === open.id ? heldBranches.current.list : null;
    const branches = kept ? [...kept.map((k) => fresh.find((f) => f.id === k.id) ?? k), ...fresh.filter((f) => !kept.some((k) => k.id === f.id))] : fresh;
    heldBranches.current = { id: open.id, list: branches };
    const movedOut = movedOutOf(fresh);
    const tno = (open as typeof open & { tno?: number }).tno;
    const isSnoozed = !!open.snoozed && !open.closed && Date.parse(open.snoozed.until) > now;
    const hidden = tree?.placedHidden(open.id);
    return (
      <div ref={rootRef} className="org-requests is-page" data-testid="org-requests" data-view="thread" data-thread-id={open.id} data-focused={focused === open.id ? 'true' : undefined}>
        {bar}
        {organizeRun}
        <header className="org-request-page-head" data-thread-id={open.id}>
          <button type="button" className="btn btn-link org-request-link" data-testid="org-request-back" onClick={() => go('')}><span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>All threads</button>
          <h3 className="org-request-page-title" data-testid="org-request-page-title" tabIndex={-1}>{tno ? `T${tno} ` : ''}{open.title}</h3>
          {tree && <RequestParentLine line={tree.parents.get(open.id)} from={startedFrom(open)} nav={tree.nav} />}
          {/* Walnut put it under a parent the screen does not draw now: why it stands alone with no Branch out. */}
          {hidden && <p className="org-request-note" data-testid="org-request-placed-hidden" data-parent-id={hidden.id}>Walnut put this thread under {'\u201c'}{hidden.title}{'\u201d'}. It shows under it only with {'\u201c'}{WALNUT_PLACES}{'\u201d'} on (Settings, Experimental); as a sub-thread it has no Branch out.</p>}
          <p className="org-request-page-counts" data-testid="org-request-page-counts"><Counts text={pageCounts(entries)} /></p>
          {tree && <SubThreads branches={branches} nav={tree.nav} />}
          {isSnoozed && open.snoozed && <SnoozedUntil until={open.snoozed.until} now={now} />}
          <div className="org-request-page-tools">
            {open.closed
              ? <button type="button" className="btn btn-sm" data-testid="org-thread-reopen" onClick={() => void state.update(open.id, { reopen: true })}>Reopen</button>
              : <ThreadTools t={open} snoozed={isSnoozed} state={state} watched={watchedNow(open)} />}
          </div>
          <ThreadWriteFailure t={open} state={state} />
        </header>
        {entries.map((e, i) => (
          <Fragment key={e.key}>
            {/* Where a request stood before his Branch out moved it: a line to the sub-thread it is in. */}
            {tree && movedBefore(movedOut, e, entries[i - 1]).map((m) => <MovedOutLine key={m.to.id} m={m} nav={tree.nav} />)}
            <RequestBlock e={e} name={name} now={now} stay={stay} acts={acts} owner={owner} page />
          </Fragment>
        ))}
        {tree && movedBefore(movedOut, null, entries[entries.length - 1]).map((m) => <MovedOutLine key={m.to.id} m={m} nav={tree.nav} />)}
        {!entries.length && <EmptyState size="row" title="Nothing in this thread yet" />}
      </div>
    );
  }
  const empty = REQUEST_GROUPS.every((g) => !groups[g].length) && !pending && !snoozed.length && !oldCards;
  const oldAt = oldCardsAfter(!!oldCards?.needs);
  // The search box goes beside the bar (not built here).
  if (tree && view === 'tree') {
    return (
      <div ref={rootRef} className="org-requests" data-testid="org-requests" data-view="tree">
        {bar}
        {organizeRun}
        <RequestTree tree={treeRows} nav={tree.nav} node={node} />
      </div>
    );
  }
  return (
    <div ref={rootRef} className="org-requests" data-testid="org-requests" data-view="list" {...(stay.until ? { 'data-stay-until': String(stay.until) } : {})}>
      {/* The list's bar row, its first row: the screen's one Clear all, kept at the top of the pane's scroller as on the Threads list, and after it the Organize key (threads_organize), whose run's panel is drawn under the row. */}
      <ThreadOrganize node={owner?.id} state={state} bar={(key) => <RequestListBar clear={clears.all} cards={!empty} door={DOOR}>{key}</RequestListBar>} />
      {bar}
      {state.error && <p className="org-thread-error" data-testid="org-threads-error">{state.error}</p>}
      {/* Watching first, as on the cards; each watched thread stands in its own groups below too. */}
      {watching?.(go)}
      {pending && <section className="org-request-group is-pending" data-testid="org-request-pending"><ul className="org-request-threads">{pending}</ul></section>}
      {empty && <EmptyState size="section" title="No requests yet" hint={`What you ask ${name} shows here.`} testId="org-requests-empty" />}
      {REQUEST_GROUPS.map((g) => (
        <Fragment key={g}>
          {groups[g].length > 0 && (
          <section className={`org-request-group is-${g}`} data-testid="org-request-group" data-group={g}>
            <h4 className="org-request-group-head">
              {g === 'done'
                ? <DisclosureButton expanded={doneUnfolded} data-testid="org-request-done-toggle" trailing={<span className="org-request-count">{countWords(counts[g])}</span>} onClick={() => setDoneUnfolded((v) => !v)}>{REQUEST_GROUP_LABEL[g]}</DisclosureButton>
                : <>{g === 'needs' && counts.needs > 0 && <span className="org-request-dot" data-tone="error" aria-hidden="true"><span className="wn-dot" /></span>}{REQUEST_GROUP_LABEL[g]} <span className="org-request-count" data-testid="org-request-count">{countWords(counts[g])}</span>{counts[g] === 0 && stay.until && <span className="org-request-count org-request-stay-note" data-testid="org-request-stay-note">{STAY_NOTE}</span>}</>}
            </h4>
            {(g !== 'done' || doneUnfolded) && <GroupThreads groups={groups} g={g} name={name} now={now} stay={stay} acts={acts} owner={owner} onOpen={go} />}
          </section>
          )}
          {/* The old cards come where they belong by what they ask of him (oldCardsAfter): first screen what needs him. */}
          {g === oldAt && oldCards && <OldCardsAtContext.Provider value={oldAtValue}>{oldCards.node}</OldCardsAtContext.Provider>}
        </Fragment>
      ))}
      {snoozed.length > 0 && (
        <section className="org-request-group is-snoozed" data-testid="org-request-group" data-group="snoozed">
          <h4 className="org-request-group-head">
            <DisclosureButton expanded={snoozedUnfolded} data-testid="org-request-snoozed-toggle" trailing={<span className="org-request-count">{snoozed.length} {snoozed.length === 1 ? 'thread' : 'threads'}</span>} onClick={() => setSnoozedUnfolded((v) => !v)}>Snoozed</DisclosureButton>
          </h4>
          {snoozedUnfolded && (
            <ul className="org-request-threads">
              {snoozed.map((t) => (
                <li key={t.id} className="org-request-thread" data-testid="org-request-thread" data-thread-id={t.id} data-group="snoozed" data-snoozed="true">
                  <ThreadHeader t={t} elsewhere={0} onOpen={() => go(t.id)} state={state} />
                  <SnoozedUntil until={t.snoozed!.until} now={now} />
                  <div className="ask-card-answer org-request-keys"><ThreadTools t={t} snoozed state={state} watched={watchedNow(t)} /></div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
  }

  /**
   * The page opened at its header ("All threads" and the title in sight), or at request `no` when he
   * named one: brought to the top of its view (never left scrolled where the list was), the focus on
   * the title or the request's number without a second scroll.
   */
  function showOnPage(root: HTMLElement | null, no: number | null): void {
    const at = no !== null ? root?.querySelector<HTMLElement>(`[data-testid=org-request][data-no="${no}"]`) : null;
    const el = at ?? root?.querySelector<HTMLElement>('.org-request-page-head');
    if (!el) return;
    // A scroll done for him: the list's keeper is told first, so its reading hold never puts the old place back (scroll-jump.ts).
    jumpTo(el, { block: 'start' });
    (at ? at.querySelector<HTMLElement>('[data-testid=org-request-no]') ?? at : root?.querySelector<HTMLElement>('[data-testid=org-request-page-title]') ?? el).focus({ preventScroll: true });
  }

  /**
   * His Undo of the press that greyed `names` of request `e`, by the record the page kept of THAT press
   * (useRequestStay.ts `file`; main's 11502480fb and 57f0e56b20): the server's record of his
   * Acknowledge, taken back as main's Undo does (`unack`); the page's own of a press the server read
   * nothing of, put back with no write; his Snooze, taken back by Unsnooze. Once it went, the grey comes
   * off (`release`). So every greyed card of a press that can be taken back has its Undo, a request
   * from before the numbers too, and never takes back another press of the same boxes. From the press
   * on, before the server answered it too (useRequestStay.ts `waiting`).
   */
  function undoOfPress(state: OrgThreadsState, e: RequestEntry, names: readonly string[], stay: RequestStay): (() => void) | undefined {
    const rec = stay.record(e.key, names);
    if (!rec) return undefined;
    // Pressed before the server answered his press: written on that answer, once (a press that did not go
    // takes its own grey off); the grey comes off when the Undo went, as any Undo's, a refusal said on the card.
    // A refused Undo can be given again, from this record or the filed one that replaced it on the card.
    if ('waiting' in rec) return () => {
      if (UNDONE.has(rec)) return;
      UNDONE.add(rec);
      void rec.waiting.then(async (filed) => {
        if (!filed || UNDONE.has(filed)) return;
        UNDONE.add(filed);
        if (await takeBack(state, e, filed)) stay.release(e.key, names);
        else { UNDONE.delete(filed); UNDONE.delete(rec); }
      });
    };
    return () => {
      if (UNDONE.has(rec)) return;
      UNDONE.add(rec);
      void takeBack(state, e, rec).then((ok) => { if (ok) stay.release(e.key, names); else UNDONE.delete(rec); });
    };
  }

  /** The presses whose Undo is on its way (given before the server answered the press, or a second click): each is written once. */
  const UNDONE = new WeakSet<object>();

  /** The write that takes back one filed press: his Acknowledge on the server (`unack`), his Snooze, or nothing for a press the server read nothing of. */
  function takeBack(state: OrgThreadsState, e: RequestEntry, rec: FiledRecord): Promise<boolean> {
    if ('snooze' in rec) return rec.take();
    if (rec.local) return Promise.resolve(true);
    return state.update(e.t.id, { unack: { at: rec.at, boxes: [...rec.boxes] } });
  }

  function GroupThreads({ groups, g, name, now, stay, acts, owner, onOpen }: { groups: RequestGroups; g: keyof RequestGroups; name: string; now: number; stay: ReturnType<typeof useRequestStay>; acts: RequestActs; owner: Task | undefined; onOpen: (id: string) => void }) {
    return (
      <ul className="org-request-threads">
        {groups[g].map((row) => (
          <li key={row.t.id} className="org-request-thread" data-testid="org-request-thread" data-thread-id={row.t.id} data-group={g}>
            <ThreadHeader t={row.t} elsewhere={row.elsewhere} onOpen={() => onOpen(row.t.id)} state={acts.state} tree={acts.tree} />
            <ThreadWriteFailure t={row.t} state={acts.state} />
            {row.requests.map((e) => <RequestBlock key={e.key} e={e} name={name} now={now} stay={stay} acts={acts} owner={owner} />)}
          </li>
        ))}
      </ul>
  );
}

/**
 * Request `no` on thread `id`'s own page, for an ask that names it. Only there: numbers are per node, so
 * on the list (a thread of a task below drawn as its old card) the same number is another request
 * (2026-12-10 review); anything else is brought up by its card, as every ask.
 */
const requestOnPage = (id: string, no: number): string => `[data-view="thread"][data-thread-id="${CSS.escape(id)}"] [data-testid=org-request][data-no="${no}"]`;

/** What hitPage keeps: the page a hit opened, and what the search's end gives back ('' the list). */
interface HitPageKept { thread: string; from: string }
const isHitPage = (v: unknown): v is HitPageKept | null => v === null || (!!v && typeof v === 'object' && typeof (v as HitPageKept).thread === 'string' && typeof (v as HitPageKept).from === 'string');

/** Beside a group's count of 0 while the stay keeps what he answered drawn in it: why it is still there. */
const STAY_NOTE = '\u00b7 kept here a few minutes';

const countWords = (n: number) => `${n} ${n === 1 ? 'request' : 'requests'}`;
