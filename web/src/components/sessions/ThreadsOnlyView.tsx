/**
 * Threads only (experiment threads_modes, Task.threads_only; 2026-11-30, the user: "thread only
 * mode ... don't track the normal chat any more, talk straight to the thread"). The session page is
 * the task's Threads view itself, filling the column, with the panel's own box under it: the design
 * he picked on 2026-12-01 ("用方案 1：一列线程，底部聊天", after "thread only 的话 ... 显示正常的
 * thread，然后我只是在下面聊天 ... 它不就是 thread 吗？"). The same view and cards as On's Threads
 * beside the chat (OrgThreads): its groups, its folds, every card's own actions. No second pane.
 *
 * The box files each message by subject, as the chat's box does. A message he sends is a card at
 * once, first in Pending triage (2026-12-01, the user: "it shoud immediately show up ... a new
 * category, Pending triage", "put it first in pending triage not in working"): its words fly from the
 * box into it, above Pending triage's folded line (2026-12-02: "this need ot auto collpes also"),
 * the group standing after the cards for him and before In progress (2026-12-03: "should be after the
 * need before inprogress"), the card brought into view. With every group folding (experiment
 * threads_fold_by_state) Pending triage is the last group, folded, and a message he sends opens it for
 * this visit so the card is in view all the same (useThreadListFolds.ts).
 * Once Walnut filed it, the thread it opened goes into that fold (its line lights up) and waits there
 * until the agent places it (thread-triage.ts): joined to an open thread, it flies into that one; its
 * own subject, it goes to its state's group. Words filed into a thread he already had light that card up
 * where it is (threads-only-motion.ts). The chat itself is the session's raw record: the ⋮ menu's Show chat
 * opens it (SessionPanel).
 *
 * Its search (experiment threads_search, org/ThreadsViewSearch.tsx) as in every Threads view: the
 * field above the list, always there off a phone; on a phone its key in the top bar before its menu
 * (`searchKeySlot`, the panel's slot for it) opens it; the hits over the list, the box under it
 * untouched.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Task } from '@open-walnut/core';
import { threadFollowUp } from '@/components/org/thread-follow-up-send';
import { useSessionSend } from '@/hooks/useSessionSend';
import { jumpTo } from '@/hooks/scroll-jump';
import { useMinuteNow } from '@/utils/minute-clock';
import { SessionCardStream } from '@/components/org/card-stream-provider';
import { ICON_CHEVRON_LEFT } from '@/components/common/Icons';
import { OrgThreads } from '@/components/org/OrgThreads';
import { useFoldMemory } from '@/components/org/thread-group-folds';
import { TRIAGE_LABEL } from '@/components/org/thread-triage';
import { ThreadState } from '@/components/org/ThreadState';
import type { ThreadBadge } from '@/components/org/thread-badge';
import { useOrgThreads } from '@/components/org/useOrgThreads';
import { ThreadsSearchHost, ThreadsSearchKey, ThreadsSearchRow } from '@/components/org/ThreadsViewSearch';
import { useThreadsViewSearch } from '@/components/org/useThreadsViewSearch';
import { dropOnlySend, filedUnder, onlySendsNow, useOnlySends } from './threads-only-sends';
import { flyInto, flyMerged, markLanded, sentBubble } from './threads-only-motion';
import '@/styles/org-threads.css';
import { ChatBeside } from '@/components/org/thread-chat-beside';
import '@/styles/threads-only.css';

/** Below this width the shown chat takes the column and this view is only its way back. */
const NARROW_PX = 560;
/** An unfiled message's card goes after this long (the message itself is in the chat, Show chat). */
const PENDING_MAX_MS = 60_000;
/** How many of these views show each session now. */
const mounted = new Map<string, number>();

/** A thread's own card, never its copy in Watching (drawn first). */
const cardOf = (root: HTMLElement | null, id: string): HTMLElement | null =>
  // Never a card's stand-in before it draws (cards-soon.tsx): the card replaces it, and its mark with it.
  root?.querySelector<HTMLElement>(`.org-thread[data-thread-id="${CSS.escape(id)}"]:not([data-copy]):not(.is-soon)`) ?? null;

/** His message in Pending triage before Walnut filed it: the card's own head (its group's word, who asked, when), his words as its title, and what happens next. */
const PENDING_BADGE: ThreadBadge = { group: 'working', label: TRIAGE_LABEL, dot: 'var(--fg-muted, #86868B)' };
function PendingCard({ id, text }: { id: number; text: string }) {
  return (
    <li className="org-thread threads-only-pending" data-testid="threads-only-pending" data-pending-send={id}>
      <div className="org-thread-head">
        <ThreadState badge={PENDING_BADGE} />
        <span className="org-thread-meta"><span className="org-thread-from">You asked this task</span>{' \u00b7 '}<span className="org-thread-time">just now</span></span>
        <span className="org-thread-title threads-only-pending-words">{text}</span>
      </div>
      <p className="threads-only-pending-note">Filing it by subject</p>
    </li>
  );
}

interface ThreadsOnlyProps {
  task: Task;
  sessionId: string;
  /** The ⋮ menu's Show chat is on: in a narrow column the chat takes the place and this is only its way back. */
  chatShown: boolean;
  onShowChat: (shown: boolean) => void;
  /** Says when the column turns narrow or wide (the panel lays the shown chat out by it). */
  onNarrow: (narrow: boolean) => void;
  /** The place for this view's search key: the header's tool row, or the phone's top bar (none: no key). */
  searchKeySlot?: HTMLElement | null;
}

/**
 * The words its session writes for a thread come onto that card as they are written
 * (threads_card_stream). The stream lives as long as the view, the bar-only form included: going
 * narrow, Show chat, then back to Threads after the turn ended keeps the live words until the stored
 * card takes their place (2026-12-10 review).
 */
export function ThreadsOnlyView(props: ThreadsOnlyProps) {
  return <SessionCardStream sessionId={props.sessionId}><ThreadsOnlyList {...props} /></SessionCardStream>;
}

function ThreadsOnlyList({ task, sessionId, chatShown, onShowChat, onNarrow, searchKeySlot }: ThreadsOnlyProps) {
  // Read here, not by the panel: a read of the threads draws this view, never the whole panel and its chat.
  const threads = useOrgThreads(task.id, true);
  // Search inside these threads (threads_search): its field above the list (on a phone, behind the top bar's key).
  const search = useThreadsViewSearch(task.id, threads.threads);
  const { send } = useSessionSend(sessionId);
  const now = useMinuteNow(true);
  // The folds he chose here, kept for this task alone (OrgThreads foldMemory, thread-group-folds.ts).
  const foldMemory = useFoldMemory('threads-only', 'folds', task.id);
  const rootRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    // The chat column's width; where the column draws no box of its own (`display: contents`, a board
    // card's detail: board-kanban.css), the panel's. The search's host around this view
    // (ThreadsSearchHost) is not the column: its parent is.
    let col = rootRef.current?.parentElement;
    if (col?.classList.contains('threads-search-host')) col = col.parentElement;
    const el = col && getComputedStyle(col).display !== 'contents' ? col : rootRef.current?.closest('.session-panel');
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth > 0 && el.clientWidth < NARROW_PX));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { onNarrow(narrow); }, [narrow, onNarrow]);

  const all = threads.threads;

  // A sent message is a card in Pending triage at once (2026-12-01, the user: "when i type a chat, it
  // shoud immediately show up"): its words fly from the box into it, and it stays until Walnut has
  // filed them. Then the thread takes its place there (a new subject, waiting for the agent to place
  // it: thread-triage.ts), or the thread it joined lights up where it is.
  const sends = useOnlySends();
  // Kept while the sends are the same: the Pending cards drawn from it go to the Threads list, which is memo.
  const mine = useMemo(() => sends.filter((s) => s.sessionId === sessionId), [sends, sessionId]);
  const flown = useRef(new Set<number>());
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    for (const s of mine) {
      if (flown.current.has(s.id)) continue;
      flown.current.add(s.id);
      // Pending triage stands below the cards for him (OrgThreads): its card is brought into view, so
      // it is where his eye goes, the list moving only as far as it must.
      const card = root.querySelector(`[data-pending-send="${s.id}"]`);
      if (card) jumpTo(card, { block: 'nearest' });
      if (s.from && card) void flyInto(sentBubble(root, s.text, s.from), card);
      // Never filed where this view can see it (another view filed it, the list never came): the card goes.
      window.setTimeout(() => dropOnlySend(s.id), PENDING_MAX_MS);
    }
  }, [mine]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!all) return;
    for (const s of mine) {
      const t = filedUnder(s, all);
      if (!t) continue;
      dropOnlySend(s.id);
      // Joined a thread he already had: that card lights up where it is (nothing scrolls under him).
      // A new subject goes into Pending triage: its card when that fold is open, else its line (the count).
      if (s.known.has(t.id)) markLanded(cardOf(root, t.id));
      else markLanded(cardOf(root, t.id) ?? root?.querySelector('[data-group="triage"] [data-testid="org-thread-group-head"]') ?? null);
    }
  }, [all, mine]);
  const pending = useMemo(() => (mine.length ? mine.slice().reverse().map((s) => <PendingCard key={s.id} id={s.id} text={s.text} />) : undefined), [mine]);

  // A thread merged into another (the target lists it in `was`): a copy of its old card flies into that one.
  const rects = useRef(new Map<string, { rect: DOMRect; title: string }>());
  const snapshot = useRef<() => void>(() => undefined);
  snapshot.current = () => {
    const root = rootRef.current;
    if (!root || !all) return;
    // Only the cards of open threads on screen: a closed one has nothing left to merge.
    const ids = new Set(all.filter((t) => !t.closed).map((t) => t.id));
    const titles = new Map(all.map((t) => [t.id, t.title]));
    rects.current = new Map();
    for (const el of root.querySelectorAll<HTMLElement>('.org-thread[data-thread-id]:not([data-copy])')) {
      const id = el.dataset.threadId!;
      if (ids.has(id) && !el.closest('[data-show="closed"]')) rects.current.set(id, { rect: el.getBoundingClientRect(), title: titles.get(id) ?? '' });
    }
  };
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !all) return;
    const ids = new Set(all.filter((t) => !t.closed).map((t) => t.id));
    for (const [id, was] of rects.current) {
      if (ids.has(id)) continue;
      const into = all.find((t) => t.was?.includes(id) && !t.closed);
      const card = into && cardOf(root, into.id);
      if (card) flyMerged(root, was.title, was.rect, card);
    }
    snapshot.current();
  }, [all]);
  // Where the cards are now, after he scrolls or a fold opens (a click), so a merge starts from there.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let frame = 0;
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => snapshot.current()); };
    root.addEventListener('scroll', soon, { passive: true });
    root.addEventListener('click', soon);
    return () => { cancelAnimationFrame(frame); root.removeEventListener('scroll', soon); root.removeEventListener('click', soon); };
    // The root is another element while the shown chat takes a narrow column (the bar alone).
  }, [chatShown, narrow]);
  // Gone (another session, Threads only turned off): its unfiled sends go with it, so a view mounted
  // again never shows the same message twice.
  // Two surfaces may show one session (Home's two): only the last one to go drops them.
  useEffect(() => {
    mounted.set(sessionId, (mounted.get(sessionId) ?? 0) + 1);
    return () => {
      const left = (mounted.get(sessionId) ?? 1) - 1;
      if (left > 0) { mounted.set(sessionId, left); return; }
      mounted.delete(sessionId);
      for (const s of onlySendsNow()) if (s.sessionId === sessionId) dropOnlySend(s.id);
    };
  }, [sessionId]);

  const followUp = useMemo(() => threadFollowUp(send, sessionId), [send, sessionId]);

  if (chatShown && narrow) {
    return (
      <div ref={rootRef} className="threads-only-view is-bar-only" data-testid="threads-only-view">
        <button type="button" className="btn btn-ghost btn-sm threads-only-back" onClick={() => onShowChat(false)}><span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>Threads</button>
      </div>
    );
  }
  return (<>
    {searchKeySlot && createPortal(<ThreadsSearchKey search={search} className="btn-ghost task-action-btn" />, searchKeySlot)}
    <ThreadsSearchRow search={search} />
    <ThreadsSearchHost search={search}>
      <div ref={rootRef} className={`threads-only-view${narrow ? ' is-narrow' : ''}`} data-testid="threads-only-view">
        {/* Its chat is on screen only while the menu's Show chat lays it beside (thread-chat-beside.ts). */}
        <ChatBeside.Provider value={chatShown}><OrgThreads name={task.title} owner={task} state={threads} onFollowUp={followUp} now={now} place="threads-only" pending={pending} foldMemory={foldMemory} /></ChatBeside.Provider>
      </div>
    </ThreadsSearchHost>
  </>);
}
