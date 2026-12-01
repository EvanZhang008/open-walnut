/**
 * Threads only (experiment threads_modes, Task.threads_only; 2026-11-30, the user: "thread only
 * mode ... don't track the normal chat any more, talk straight to the thread"). The session page is
 * the task's Threads view itself, filling the column, with the panel's own box under it: the design
 * he picked on 2026-12-01 ("用方案 1：一列线程，底部聊天", after "thread only 的话 ... 显示正常的
 * thread，然后我只是在下面聊天 ... 它不就是 thread 吗？"). The same view and cards as On's Threads
 * beside the chat (OrgThreads): its groups, its folds, every card's own actions. No second pane.
 *
 * The box files each message by subject, as the chat's box does. Its words fly from the box into the
 * card of the thread they were filed under (that card brought into view first, its fold opened); a
 * new subject's words grow into the new card; a thread merged into another flies into that one
 * (threads-only-motion.ts). The chat itself is the session's raw record: the ⋮ menu's Show chat
 * opens it (SessionPanel).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import { snoozedNow } from '@open-walnut/thread-view';
import type { ImageAttachment } from '@/api/chat';
import { useTasksContext } from '@/contexts/TasksContext';
import { useSessionSend } from '@/hooks/useSessionSend';
import { useMinuteNow } from '@/utils/minute-clock';
import { useExperimental } from '@/hooks/useExperimental';
import { ICON_CHEVRON_LEFT } from '@/components/common/Icons';
import { OrgThreads } from '@/components/org/OrgThreads';
import { askThreadFocus } from '@/components/org/thread-focus';
import type { OrgThreadsState } from '@/components/org/useOrgThreads';
import { dropOnlySend, filedUnder, setOnlyOpenThread, useOnlySends } from './threads-only-sends';
import { flyInto, flyMerged, sentBubble } from './threads-only-motion';
import '@/styles/org-threads.css';
import '@/styles/threads-only.css';

/** Below this width the shown chat takes the column and this view is only its way back. */
const NARROW_PX = 560;
/** A bubble whose message no thread shows by then fades where it is. */
const BUBBLE_GIVE_UP_MS = 20_000;
/** How long a filed message waits for its card to be drawn and still (its fold opening, the scroll to it). */
const CARD_WAIT_MS = 1_500;

/** A thread's own card, never its copy in Watching (drawn first). */
const cardOf = (root: HTMLElement | null, id: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`.org-thread[data-thread-id="${CSS.escape(id)}"]:not([data-copy])`) ?? null;

/** Frames before the first look: the scroll to the card (thread-focus.ts scrollCardToTop) lands on the third. */
const SETTLE_FRAMES = 4;

/** Calls `ready` with the thread's card once it is drawn, brought into view and still (two looks at the same place), or null. */
function whenCardStill(root: HTMLElement, id: string, ready: (card: HTMLElement | null) => void): () => void {
  const until = performance.now() + CARD_WAIT_MS;
  let last = Number.NaN;
  let frames = 0;
  let frame = 0;
  const step = () => {
    frames += 1;
    const card = cardOf(root, id);
    const top = card?.getBoundingClientRect().top ?? Number.NaN;
    if (card && frames > SETTLE_FRAMES && top === last) { ready(card); return; }
    if (performance.now() > until) { ready(card); return; }
    last = top;
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

export function ThreadsOnlyView({ task, sessionId, threads, chatShown, onShowChat, onNarrow }: {
  task: Task;
  sessionId: string;
  threads: OrgThreadsState;
  /** The ⋮ menu's Show chat is on: in a narrow column the chat takes the place and this is only its way back. */
  chatShown: boolean;
  onShowChat: (shown: boolean) => void;
  /** Says when the column turns narrow or wide (the panel lays the shown chat out by it). */
  onNarrow: (narrow: boolean) => void;
}) {
  const { tasks } = useTasksContext();
  const { send } = useSessionSend(sessionId);
  // The same view as his Threads under On: a leader's is its Org rail tab, grouped by state once the
  // Brief is off (OrgTaskRail byState), any other task's the pane beside its chat (SessionThreadsPane).
  const briefOff = useExperimental('brief_off');
  const byState = !!task.org_role && briefOff;
  const now = useMinuteNow(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    // The chat column is often `display: contents` (no box of its own): then the panel's width.
    const col = rootRef.current?.parentElement;
    const el = col && getComputedStyle(col).display !== 'contents' ? col : rootRef.current?.closest('.session-panel');
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth > 0 && el.clientWidth < NARROW_PX));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { onNarrow(narrow); }, [narrow, onNarrow]);

  const all = threads.threads;
  // A short "ok" in the box answers a decision card only when it is the one card waiting on him:
  // with two, nothing says which he means, so the box files it by subject (threads-only-sends.ts).
  const needs = (all ?? []).filter((t) => !t.closed && t.state === 'needs' && !snoozedNow(t, now));
  const lone = needs.length === 1 && !(chatShown && narrow) ? needs[0].id : null;
  useEffect(() => {
    setOnlyOpenThread(sessionId, lone ? { id: lone, needs: true } : null);
    return () => setOnlyOpenThread(sessionId, null);
  }, [sessionId, lone]);

  // A sent message is a bubble over the box until Walnut files it.
  const sends = useOnlySends();
  const flying = useRef(new Map<number, HTMLDivElement>());
  useLayoutEffect(() => {
    for (const s of sends) {
      if (s.sessionId !== sessionId || flying.current.has(s.id) || !s.from) continue;
      if (rootRef.current) flying.current.set(s.id, sentBubble(rootRef.current, s.text, s.from));
      window.setTimeout(() => {
        const b = flying.current.get(s.id);
        if (!b) return;
        b.remove();
        flying.current.delete(s.id);
        dropOnlySend(s.id);
      }, BUBBLE_GIVE_UP_MS);
    }
  }, [sends, sessionId]);
  // Filed: its card is brought into view (its fold opened, as a chat line's thread link does), then
  // the bubble flies into it; a new subject's bubble grows into its new card.
  const waits = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!all || !root) return;
    for (const s of sends) {
      if (s.sessionId !== sessionId || !flying.current.has(s.id)) continue;
      const t = filedUnder(s, all);
      if (!t) continue;
      const bubble = flying.current.get(s.id)!;
      const fresh = !s.known.has(t.id);
      flying.current.delete(s.id);
      dropOnlySend(s.id);
      askThreadFocus(task.id, t.id);
      const stop = whenCardStill(root, t.id, (card) => {
        waits.current.delete(stop);
        if (card) void flyInto(bubble, card, fresh);
        else bubble.remove();
      });
      waits.current.add(stop);
    }
  }, [all, sends, sessionId, task.id]);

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
  // Gone (another session, Threads only turned off): its bubbles go, and their sends with them, so
  // a view mounted again never flies the same message twice.
  useEffect(() => () => {
    for (const stop of waits.current) stop();
    waits.current.clear();
    for (const [id, b] of flying.current) { b.remove(); dropOnlySend(id); }
    flying.current.clear();
  }, []);

  const followUp = (threadId: string, text: string, images?: ImageAttachment[]) => send(sessionId, text, images, { threadId });

  if (chatShown && narrow) {
    return (
      <div ref={rootRef} className="threads-only-view is-bar-only" data-testid="threads-only-view">
        <button type="button" className="btn btn-ghost btn-sm threads-only-back" onClick={() => onShowChat(false)}>{ICON_CHEVRON_LEFT}<span>Threads</span></button>
      </div>
    );
  }
  return (
    <div ref={rootRef} className={`threads-only-view${narrow ? ' is-narrow' : ''}`} data-testid="threads-only-view">
      <OrgThreads name={task.title} owner={task} state={threads} tasks={tasks} onFollowUp={followUp} now={now} byState={byState} />
    </div>
  );
}
