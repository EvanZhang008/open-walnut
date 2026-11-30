/**
 * Threads only (experiment threads_modes, Task.threads_only; 2026-11-30, the user: "thread only
 * mode ... don't track the normal chat any more, talk straight to the thread ... the main page is a
 * thread, there is a main one, and its reply goes straight into that thread"). The session page is
 * the task's threads, in the layout he picked (design B, "B 名单加打开的那条": the list plus the
 * open one):
 *
 *   left    one row per thread, its name and a red dot only when it waits on him; below, the
 *           folded In progress, Snoozed and Closed groups, as the Threads view has them. A row
 *           keeps its place while he is here; the next visit orders them by state again
 *   right   the open thread ("the main one": the one he opened, at first the top one waiting on
 *           him) as the Threads view's own card (ThreadItem): state, title, the summary, the
 *           conversation, the decision, Acknowledge, Snooze, Watch, × and its Follow up box
 *   narrow  the list, then the open thread with a back key to the list
 *
 * The box under it (the panel's own) files each message by subject, as the chat's box does; a
 * message flies into the row of its thread, a new subject grows into a new row (threads-only-motion.ts).
 * The chat itself is the session's raw record: the ⋮ menu's Show chat opens it (SessionPanel).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import { forHimInList, listedForHim, orderedForHim, sharedAnswers, snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import type { ImageAttachment } from '@/api/chat';
import { useTasksContext } from '@/contexts/TasksContext';
import { useSessionSend } from '@/hooks/useSessionSend';
import { useMinuteNow } from '@/utils/minute-clock';
import { ICON_CHEVRON_LEFT } from '@/components/common/Icons';
import { DisclosureButton } from '@/components/controls';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { OrgListRow } from '@/components/org/OrgListRow';
import { useWaitingApprovals } from '@/components/approvals/ThreadApprovals';
import { waitingOn, waitingWords } from '@/components/approvals/thread-approvals';
import { ThreadItem } from '@/components/org/OrgThreads';
import { ThreadsEmpty } from '@/components/org/OrgThreadsByState';
import { Words } from '@/components/org/thread-card-text';
import type { OrgThreadsState } from '@/components/org/useOrgThreads';
import { dropOnlySend, filedUnder, setOnlyOpenThread, useOnlySends } from './threads-only-sends';
import { flyInto, flyMerged, sentBubble } from './threads-only-motion';
import '@/styles/org-threads.css';
import '@/styles/org-page.css';
import '@/styles/threads-only.css';

/** Below this width the list and the open thread take turns (the design's narrow column). 560, not 640: a
 *  leader's chat column on the Org page at 1440 px is about 610 wide, room for both (2026-11-30 proof). */
const NARROW_PX = 560;
/** A bubble whose message no thread shows by then fades where it is. */
const BUBBLE_GIVE_UP_MS = 20_000;

type Fold = 'hidden' | 'snoozed' | 'closed';

/** His first words on the thread, shown above its card as what he asked: none on a thread the task
 *  opened (the card shows its post), nor while the title is still his words. */
function askedMessage(t: OrgThread): OrgThread['messages'][number] | null {
  const m = t.opener ? undefined : t.messages[0];
  if (!m?.text.trim()) return null;
  return m.text.replace(/\s+/g, ' ').trim() === t.title.replace(/\s+/g, ' ').trim() ? null : m;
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
  // The rows of this visit, in the order they first showed: a row never jumps group under him.
  const [order, setOrder] = useState<string[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [detail, setDetail] = useState(false);
  const [folds, setFolds] = useState<ReadonlySet<Fold>>(new Set());
  const { main, hidden, snoozed, closed, byId } = useMemo(() => {
    const at = now;
    const list = all ?? [];
    const byId = new Map(list.map((t) => [t.id, t]));
    const forHim = orderedForHim(forHimInList(listedForHim(list, at), at), { needsFirst: true });
    const kept = new Set(order ?? []);
    const main = [
      ...forHim.filter((t) => !kept.has(t.id)),
      ...(order ?? []).map((id) => byId.get(id)).filter((t): t is OrgThread => !!t && !t.closed),
    ];
    const inMain = new Set(main.map((t) => t.id));
    return {
      main, byId,
      hidden: orderedForHim(list.filter((t) => !t.closed && !inMain.has(t.id) && !snoozedNow(t, at))),
      snoozed: list.filter((t) => !t.closed && !inMain.has(t.id) && snoozedNow(t, at)),
      closed: list.filter((t) => t.closed && !inMain.has(t.id)),
    };
  }, [all, now, order]);
  // Keep this visit's order: the new ones on top, the rest where they were.
  const mainIds = main.map((t) => t.id).join(' ');
  useEffect(() => {
    if (all === null) return;
    const ids = mainIds ? mainIds.split(' ') : [];
    if (!order || ids.join(' ') !== order.join(' ')) setOrder(ids);
  }, [mainIds, all, order]);
  // The open one: his pick, else the top one waiting on him, else the top row.
  const open = (picked ? byId.get(picked) : undefined) ?? main.find((t) => t.state === 'needs') ?? main[0] ?? null;
  // A short remark answers the open card only while he sees it (the narrow list, or the chat in
  // its place, shows no card): written only then (threads-only-sends.ts onlySendTarget).
  const cardShown = !!open && (!narrow || (detail && !chatShown));
  useEffect(() => {
    setOnlyOpenThread(sessionId, cardShown && open ? { id: open.id, needs: open.state === 'needs' } : null);
    return () => setOnlyOpenThread(sessionId, null);
  }, [sessionId, cardShown, open?.id, open?.state]);
  const pick = (id: string) => { setPicked(id); setDetail(true); };

  // A sent message flies into its thread's row (or the open card, or the narrow column's back key).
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
  // Filed: its thread joins this visit's rows (a new subject on top, opened), then the bubble flies
  // once that row is drawn.
  const landing = useRef(new Map<number, { threadId: string; fresh: boolean }>());
  useLayoutEffect(() => {
    if (!all) return;
    for (const s of sends) {
      if (s.sessionId !== sessionId || !flying.current.has(s.id) || landing.current.has(s.id)) continue;
      const t = filedUnder(s, all);
      if (!t) continue;
      const fresh = !s.known.has(t.id);
      landing.current.set(s.id, { threadId: t.id, fresh });
      dropOnlySend(s.id);
      if (!main.some((x) => x.id === t.id)) setOrder((was) => [t.id, ...(was ?? []).filter((x) => x !== t.id)]);
      if (fresh) setPicked(t.id);
    }
  }, [all, sends, sessionId, main]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    for (const [id, land] of landing.current) {
      const bubble = flying.current.get(id);
      if (!bubble) { landing.current.delete(id); continue; }
      const row = root?.querySelector(`[data-thread-row="${CSS.escape(land.threadId)}"]`) ?? null;
      const card = root?.querySelector('.threads-only-detail') ?? null;
      const back = root?.querySelector('.threads-only-back') ?? null;
      const isOpen = open?.id === land.threadId;
      const target = narrow && detail ? (isOpen ? card : back) : land.fresh ? row : isOpen ? (card ?? row) : row;
      if (!target) continue;
      landing.current.delete(id);
      flying.current.delete(id);
      void flyInto(bubble, target, land.fresh && target === row);
    }
  }, [all, sends, main, narrow, detail, open?.id]);

  // A thread merged into another (the target lists it in `was`): its old row flies into that one.
  const rects = useRef(new Map<string, { rect: DOMRect; title: string }>());
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !all) return;
    const ids = new Set(all.filter((t) => !t.closed).map((t) => t.id));
    for (const [id, was] of rects.current) {
      if (ids.has(id)) continue;
      const into = all.find((t) => t.was?.includes(id) && !t.closed);
      const row = into && root.querySelector(`[data-thread-row="${CSS.escape(into.id)}"]`);
      if (row) flyMerged(root, was.title, was.rect, row);
      if (picked === id && into) setPicked(into.id);
    }
    // Only rows of open threads: a closed one shown in its fold has nothing left to merge.
    rects.current = new Map();
    for (const el of root.querySelectorAll<HTMLElement>('[data-thread-row]')) {
      const id = el.dataset.threadRow!;
      if (ids.has(id)) rects.current.set(id, { rect: el.getBoundingClientRect(), title: el.textContent ?? '' });
    }
  }, [all]);
  // Gone (another session, Threads only turned off): its bubbles go, and their sends with them, so
  // a view mounted again never flies the same message twice.
  useEffect(() => () => {
    for (const [id, b] of flying.current) { b.remove(); dropOnlySend(id); }
    flying.current.clear();
    landing.current.clear();
  }, []);

  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const followUp = (threadId: string, text: string, images?: ImageAttachment[]) => send(sessionId, text, images, { threadId });
  const toggle = (f: Fold) => setFolds((was) => { const n = new Set(was); if (n.has(f)) n.delete(f); else n.add(f); return n; });
  const onListKey = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [...(rootRef.current?.querySelectorAll<HTMLElement>('[data-thread-row]') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = rows[event.key === 'ArrowDown' ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
    setPicked(next.dataset.threadRow!);
  };
  // The Org list's own row (OrgListRow): its name and one red dot when it waits on him.
  const row = (t: OrgThread) => (
    <OrgListRow key={t.id} avatar={null} name={t.title} dot={t.state === 'needs' ? 'Waits on you' : null}
      selected={open?.id === t.id} className="threads-only-row" title={t.title}
      data-thread-row={t.id} data-testid="threads-only-row" onClick={() => pick(t.id)} />
  );
  // A line that would say nothing below is for him says so only while no approval waits there.
  const waiting = useWaitingApprovals(all, tasks);
  const waitingHidden = waitingOn(hidden, waiting);
  const group = (f: Fold, list: readonly OrgThread[], label: string) => list.length > 0 && (
    <>
      <DisclosureButton expanded={folds.has(f)} className="org-threads-closed-toggle" data-testid={`threads-only-${f}`} onClick={() => toggle(f)}>{label}</DisclosureButton>
      {folds.has(f) && list.map(row)}
    </>
  );

  if (chatShown && narrow) {
    return (
      <div ref={rootRef} className="threads-only-view is-bar-only" data-testid="threads-only-view">
        <button type="button" className="btn btn-ghost btn-sm threads-only-back" onClick={() => onShowChat(false)}>{ICON_CHEVRON_LEFT}<span>Threads</span></button>
      </div>
    );
  }
  const showList = !narrow || !detail || !open;
  const showDetail = !narrow || (detail && !!open);
  return (
    <div ref={rootRef} className={`threads-only-view${narrow ? ' is-narrow' : ''}`} data-testid="threads-only-view">
      {all === null && !threads.error && <LoadingState size="section" title="Loading threads…" />}
      {threads.error && <p className="org-thread-error" data-testid="org-threads-error">{threads.error}</p>}
      {all !== null && !main.length && !hidden.length && !snoozed.length && !closed.length && <ThreadsEmpty />}
      {all !== null && (main.length > 0 || hidden.length > 0 || snoozed.length > 0 || closed.length > 0) && (<>
        {showList && (
          <div className="threads-only-list" role="listbox" aria-label="Threads" onKeyDown={onListKey} data-testid="threads-only-list">
            {main.map(row)}
            {group('hidden', hidden, `${hidden.length} in progress, ${waitingHidden ? waitingWords(waitingHidden) : 'nothing for you'}`)}
            {group('snoozed', snoozed, `${snoozed.length} snoozed`)}
            {group('closed', closed, `${closed.length} closed this week`)}
          </div>
        )}
        {showDetail && (
          <div className="threads-only-open">
            {narrow && (
              <button type="button" className="btn btn-ghost btn-sm threads-only-back" onClick={() => setDetail(false)}>{ICON_CHEVRON_LEFT}<span>Threads</span></button>
            )}
            {open ? (<>
              {/* What he asked (the thread's description, never written over), or the task's own post
                  for a thread it opened; the card's summary under it is the latest. */}
              {askedMessage(open) && (
                <div className="threads-only-asked" data-testid="threads-only-asked">
                  <span className="threads-only-asked-label">Asked</span>
                  <Words m={askedMessage(open)!} />
                </div>
              )}
              <ul className="org-thread-list threads-only-detail" data-testid="threads-only-detail">
                <ThreadItem t={open} all={all} shared={shared} tasks={tasks} state={threads} onFollowUp={followUp} name={task.title} now={now}
                  snoozed={snoozedNow(open, now)} owner={task} listed />
              </ul>
            </>) : <EmptyState size="section" title="Nothing waits on you" hint="Pick a thread on the left." testId="threads-only-none" />}
          </div>
        )}
      </>)}
    </div>
  );
}
