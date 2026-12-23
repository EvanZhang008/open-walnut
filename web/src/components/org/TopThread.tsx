/**
 * The first of a task's Threads above its chat (experiment top_thread; 2026-11-20, the user: "Only
 * one type, is just called thread ... top only show one but will show how many left, but thread
 * will show all ... also top can be hide, and when hide people can also have a button show it").
 *
 * Not a card of its own kind: the threads that wait on him (thread-groups.ts threadsForHim, in the
 * Threads view's needs-first order), one thread at a time, through the same card (OrgThreads
 * ThreadItem) with its own reply box. "1 / N" and the arrows step through all of them; N is the
 * count the header and the Threads tab show. A thread that leaves the list gives its place to the
 * next one by itself: his reply makes it the node's or the task's move at once, a card of a task
 * below included while his reply is still on its way there (2026-11-21, the user: "i send it, but
 * the thread don't go away ... I have to manually click next"); the Threads view keeps it in Working
 * with his words. Its × hides it to one line that counts them, with Show; that choice is kept
 * (usePageView), for every chat alike. It counts the threads for him only: the count of those being
 * worked on ("· 2 working") was the experiment threads_each_question, removed with it 2026-12-19.
 *
 * Its height stays bound, so long words scroll inside their own block; a block cut off fades at its
 * end, and the bar offers "Show all", which opens the thread whole in the Threads view (scrolled to
 * it and marked, thread-focus.ts), as a click on its title does (2026-11-21, a review on his data:
 * the words stopped mid-line, and the title only folded the card in a room too small to show it).
 */
import { Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { decidesHere, sharedAnswers, threadCountLabel } from '@open-walnut/thread-view';
import { threadFollowUp } from './thread-follow-up-send';
import { useSessionSend } from '@/hooks/useSessionSend';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { ThreadItem } from './OrgThreads';
import { useNamedTasks } from './useNamedTasks';
import { useLeaveMotion } from './useLeaveMotion';
import { askThreadFocus, setTopThreads, useFocusedThread } from './thread-focus';
import { ReplyThreadContext } from '@/components/sessions/reply-thread-line';
import type { OrgThreadsState } from './useOrgThreads';
import { TOP_HIDDEN_VIEW, decisionsElsewhere, hiddenAsk, hiddenParts, nextToAnswer, topForm, topIndex, topThreads } from './top-thread-model';
import type { AckStays } from './ack-stay';
import { useChatCardsOn } from '@/components/sessions/chat-cards-mode';
import { TopThreadRow } from './TopThreadRow';
import { useOpenThread } from './open-thread';
import type { ActionItem } from '@open-walnut/user-status';
import type { OrgThread } from '@/api/org-threads';
import { ICON_CHEVRON_LEFT, ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import { NoticeClose } from '@/components/common/NoticeClose';
import { TOP_WORD_BLOCKS_SELECTOR } from './top-word-blocks';
import { CardTextFolds } from './thread-card-text';
import { SessionCardStream } from './card-stream-provider';
import '@/styles/top-thread.css';
import { COVER_LIST_PROPS } from './leave-motion-names';

/** The card's blocks of words that scroll inside themselves in the top (top-thread.css): the one list. */
const WORD_BLOCKS = TOP_WORD_BLOCKS_SELECTOR;

/**
 * Is any of the card's words cut off? Each block that has more below its end is marked
 * data-clipped (it fades there, top-thread.css), read again as the room, the words or the scroll
 * change. A block a short room hides whole (lean, SessionActionStrip ROOM_LEVELS) is cut off too:
 * the bar then offers "Show all" for words the card holds and does not show (2026-11-29, his data
 * at 1280 x 800: a decision's summary was hidden with no way named to read it). `key` names the
 * card on show.
 */
function useClippedWords(root: RefObject<HTMLElement | null>, key: string | undefined): boolean {
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !key) { setClipped(false); return; }
    const blocks = () => [...el.querySelectorAll<HTMLElement>(WORD_BLOCKS)];
    const check = () => {
      let any = false;
      for (const b of blocks()) {
        const more = b.scrollHeight - b.clientHeight > 1;
        if (more || (!b.getClientRects().length && !!b.textContent?.trim())) any = true;
        if (more && b.scrollTop + b.clientHeight < b.scrollHeight - 1) b.dataset.clipped = 'true';
        else delete b.dataset.clipped;
      }
      setClipped(any);
    };
    check();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    ro?.observe(el);
    for (const b of blocks()) { ro?.observe(b); for (const c of b.children) ro?.observe(c); }
    el.addEventListener('scroll', check, true);
    return () => { ro?.disconnect(); el.removeEventListener('scroll', check, true); };
  }, [root, key]);
  return clipped;
}

/** The list the top steps through and the clock it was read at, ticking while the chat is open. */
export function useTopThreads(threads: OrgThreadsState): { at: number; list: OrgThread[] } {
  const [now, setNow] = useState(() => Date.now());
  // "3 min ago" stays true, and a thread that comes back by time alone (a snooze's end, an overdue one) shows.
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(id); }, []);
  const all = threads.threads;
  // A re-read at a snooze's end must not wait for the clock's next tick (as OrgThreads).
  return useMemo(() => {
    const at = Math.max(now, Date.now());
    return { at, list: topThreads(all, at) };
  }, [all, now]);
}

/** Where the top stands in `list`: the thread on show, and how to move to another. */
export interface TopCursor { i: number; t: OrgThread | undefined; step(to: number): void; show(id: string): void }

/**
 * The thread on show: a passing cursor, not a view choice. Held by the chat's top (SessionTop), so
 * the strip beside it knows which thread is on screen and draws what the others hold.
 */
export function useTopCursor(list: readonly OrgThread[]): TopCursor {
  const [atId, setAtId] = useState<string | null>(null);
  const lastIndex = useRef(0);
  const i = topIndex(list, atId, lastIndex.current);
  const t = i >= 0 ? list[i] : undefined;
  // The thread on show stays on show while it is listed, wherever a newer one sorts in (his open
  // reply box and an unread fold are never swapped for another thread's under him); once it
  // leaves, the one that took its place is the one on show.
  useEffect(() => {
    if (i >= 0) lastIndex.current = i;
    if (t && t.id !== atId) setAtId(t.id);
  }, [i, t, atId]);
  return {
    i, t,
    step: (to) => { const next = list[to]; if (next) { lastIndex.current = to; setAtId(next.id); } },
    show: setAtId,
  };
}

interface TopThreadProps {
  task: Task; sessionId: string; threads: OrgThreadsState;
  /** useTopThreads: what the top steps through, read at `at`. */
  list: readonly OrgThread[]; at: number;
  /** useTopCursor over `list`. */
  cursor: TopCursor;
  /** The cards his own press holds greyed (useAckStay). */
  greyed: AckStays;
  /** The task's Action needed items the strip leaves to the threads: the bar points to one held elsewhere. */
  decisions?: readonly ActionItem[];
}

/**
 * The words its session writes for the thread on show come onto its card as they are written
 * (threads_card_stream). The stream lives as long as the top, folded or not: a fold and unfold after
 * the turn ended keeps the live words until the stored card takes their place (2026-12-10 review).
 */
export function TopThread(props: TopThreadProps) {
  return <SessionCardStream sessionId={props.sessionId}><TopThreadCard {...props} /></SessionCardStream>;
}

function TopThreadCard({ task, sessionId, threads, list, at, cursor, greyed, decisions = [] }: TopThreadProps) {
  const { send } = useSessionSend(sessionId, { sendOnly: true });
  const [folded, setHidden] = usePageView(TOP_HIDDEN_VIEW.page, TOP_HIDDEN_VIEW.name, false, isBoolean);
  // The chat's cards mode draws the top as one row (topForm), never folded: the row is one line already.
  const form = topForm(useChatCardsOn(), folded);
  const hidden = form === 'line';
  const row = form === 'row';
  // The row's card floating over the chat now (TopThreadRow): a passing popover, never kept.
  const [popoverOpen, setPopoverOpen] = useState(false);
  const all = threads.threads;
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const { i, t } = cursor;
  const { answered, step } = useOnwardOnceAnswered(list, cursor, greyed);
  // No row, or no thread to name: nothing floats, and nothing opens again by itself later.
  useEffect(() => { if (!row || !t) setPopoverOpen(false); }, [row, t]);
  // A thread line in this chat about one of these steps the top to it and marks it (thread-focus.ts);
  // hidden, the top lists none, so the line opens the Threads view as without it.
  useEffect(() => {
    setTopThreads(task.id, hidden ? null : list.map((x) => x.id));
    return () => setTopThreads(task.id, null);
  }, [task.id, hidden, list]);
  const rootRef = useRef<HTMLDivElement>(null);
  // Its card that leaves fades over the next one (threads_close_motion): one root for
  // every form of the top, so the card it shows going to its one line fades too.
  useLeaveMotion(rootRef, task.id, 'early');
  // In the row an ask only names the thread: Show all's own ask (it opens the Threads view) is taken here too.
  const focused = useFocusedThread(hidden ? undefined : task.id, list, rootRef, (x) => cursor.show(x.id));
  const tasks = useNamedTasks(t?.tasks);
  // The chat's host brings its own Threads into view (reply-thread-line.tsx): there the card reads whole.
  const host = useContext(ReplyThreadContext);
  const openThread = useOpenThread();
  const clipped = useClippedWords(rootRef, hidden || row || !t ? undefined : `${t.id}:${t.updatedAt}`);
  // Nothing for him: no top.
  if (!t) return null;
  const readWhole = host && host.chat === task.id ? () => { askThreadFocus(task.id, t.id); host.showOwn(); } : undefined;
  const n = list.length;
  const elsewhere = decisionsElsewhere(list, i, decisions);
  // Each click goes on to the next one after the thread on show, then round to the first.
  const nextDecision = elsewhere.find((k) => k > i) ?? elsewhere[0];
  const followUp = threadFollowUp(send, sessionId);
  // The thread whole in the Threads view: the card's Show all, and the row's.
  const showAll = readWhole ?? (() => openThread(task.id, t.id));
  if (hidden) {
    const asking = hiddenAsk(list, decisions);
    return (
      <div ref={rootRef} className="top-thread is-hidden" data-testid="top-thread" data-hidden="true" data-count={n}>
        <FoldedLine testId="top-thread-show" title="Show the first thread above the chat" needs={!!asking} onShow={() => setHidden(false)}>
          <LineCount list={list} />
          {/* The question it waits on stays in sight in this one line, never redrawn by the strip. */}
          {asking && <><span aria-hidden="true">{' · '}</span><span className="top-thread-line-title" data-testid="top-thread-hidden-title">{asking.title}</span></>}
        </FoldedLine>
      </div>
    );
  }
  const pager = (short = false) => <TopPager i={i} n={n} step={step} short={short} />;
  const counts = <TopLeft left={n - i - 1} />;
  const elsewhereWords = elsewhere.length === 0 ? null
    : elsewhere.length === 1 ? `Decision on ${elsewhere[0]! + 1} / ${n}` : `${elsewhere.length} decisions on other threads`;
  // The key to a decision held on another thread. Short (the row, when its words leave the title no
  // room): the dot and the arrow, its words its name and its tooltip.
  const elsewhereKey = (short: boolean) => elsewhereWords !== null && (
    <button type="button" className="btn btn-link btn-sm top-thread-elsewhere" data-testid="top-thread-elsewhere" onClick={() => { if (nextDecision !== undefined) step(nextDecision); }}
      {...(short ? { 'aria-label': elsewhereWords, 'data-short': 'true', 'data-hover-tip': `${elsewhereWords}: show it` } : { title: 'A decision of this task is on another thread: show it' })}>
      <i className="top-thread-dot is-needs" aria-hidden="true" />
      {/* Short in the row: its words hidden there by its fit (top-thread-row.css), never taken out, so it measures the same. */}
      <span className="top-thread-elsewhere-words">{elsewhereWords}</span><span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
    </button>
  );
  // The one card: compact under the bar, whole when it floats from the row (the Threads view's card).
  const card = (whole: boolean) => (
    <ThreadItem key={t.id} t={t} all={all ?? []} shared={shared} tasks={tasks} state={threads} onFollowUp={followUp}
      name={orgDisplayTitle(task)} now={at} snoozed={false} owner={task} focused={focused === t.id} foldable={false} {...(readWhole ? { onReadWhole: readWhole } : {})}
      {...(whole ? {} : { compact: { onShowAll: showAll } })} />
  );
  if (row) {
    return (
      <div ref={rootRef} className="top-thread is-row" data-testid="top-thread" data-threads-node={task.id} data-form="row" data-count={n} data-thread-id={t.id}>
        <TopThreadRow t={t} pager={pager} counts={n - i - 1 > 0 ? counts : null}
          fit={`${i}/${n}/${elsewhereWords ?? ''}`} {...(elsewhereWords !== null ? { elsewhere: elsewhereKey } : {})}
          onShowAll={showAll} open={popoverOpen} onOpen={setPopoverOpen}
          card={<ul className="org-thread-list top-row-float-list" {...COVER_LIST_PROPS} data-testid="top-thread-float-list">{card(true)}</ul>} />
      </div>
    );
  }
  // Show all: its words are cut off here, and the chat's Threads read it whole. A thread waiting on him
  // offers it too where the room folds the card to its line and its box (min, box: top-thread.css),
  // which hides its choices: the key is how he reaches them there (2026-12-15 review).
  const cut = clipped && !!readWhole;
  const whole = cut ? readWhole : decidesHere(t) ? showAll : undefined;
  const choices = decidesHere(t) ? t.options?.length ?? 0 : 0;
  return (
    <div ref={rootRef} className="top-thread" data-testid="top-thread" data-threads-node={task.id} data-form="card" data-count={n} data-thread-id={t.id} {...(whole ? { 'data-whole': 'true' } : {})}>
      <div className="top-thread-bar">
        {pager()}
        {counts}
        {answered && <button type="button" className="btn btn-link btn-link-inline top-thread-answered" data-testid="top-thread-answered" title="Go back to it" onClick={() => step(answered.at)}>{answered.word}</button>}
        {elsewhereKey(false)}
        {whole && (
          <button type="button" className="top-thread-whole" data-testid="top-thread-whole" onClick={whole} {...(cut ? {} : { 'data-folded-only': 'true' })} {...(choices > 1 ? { 'data-choices': choices } : {})}
            title={cut ? 'Its words are cut off here: open it whole in the Threads view' : 'Its choices do not fit here: open it whole in the Threads view'}><span className="top-thread-whole-all">Show all</span>{choices > 1 && <span className="top-thread-whole-choices">{choices} choices</span>}</button>
        )}
        {/* Its × folds the top to one line that counts the threads (the Show line), never closes one. */}
        <NoticeClose onClose={() => setHidden(true)} label="Fold it to one line that counts the threads" testId="top-thread-hide" className="top-thread-close" />
      </div>
      {/* One compact card by design: its long words fold here, and only here (thread-card-text.tsx CardTextFolds). */}
      <CardTextFolds.Provider value>
      <ul className="org-thread-list top-thread-list" {...COVER_LIST_PROPS} data-testid="top-thread-list">{card(false)}</ul>
      </CardTextFolds.Provider>
    </div>
  );
}

/**
 * One card at a time: his answer to its decision brings the next thread that waits, at once (2026-12-23,
 * the user's own walk: the answered card stood greyed at "1 / 21" and he pressed on by hand, every
 * time). The bar says what he chose and goes back to it, until he pages. A card with something left
 * for him to read stays; an answer the server refused brings its card back. In a list, where the other
 * cards are in sight, the answered one stays where it is (useAckStay).
 */
function useOnwardOnceAnswered(list: readonly OrgThread[], cursor: TopCursor, greyed: AckStays): { answered: { word: string; at: number } | null; step: (to: number) => void } {
  const [from, setFrom] = useState<{ id: string; word: string; updatedAt: string } | null>(null);
  const went = useRef(new Set<string>());
  const wordOf = (id: string | undefined) => { const s = id ? greyed.stays.get(id) : undefined; return s?.whole && s.said ? s.word ?? 'Answered' : null; };
  const { i, t } = cursor;
  const word = wordOf(t?.id);
  // Refused, never news on it since: its record is the one he answered on.
  const back = !!from && wordOf(from.id) === null && list.some((x) => x.id === from.id && x.updatedAt === from.updatedAt);
  useEffect(() => {
    if (!t || word === null || went.current.has(t.id)) return;
    went.current.add(t.id);
    const to = nextToAnswer(list, i, (id) => wordOf(id) !== null);
    if (to < 0) return;
    setFrom({ id: t.id, word, updatedAt: t.updatedAt });
    cursor.step(to);
  }, [t?.id, word]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each answer, on the list as it stood then
  useEffect(() => {
    if (!from || !back) return;
    // It asks him again, and its card says why.
    went.current.delete(from.id);
    setFrom(null);
    cursor.show(from.id);
  }, [back]); // eslint-disable-line react-hooks/exhaustive-deps -- when the answer is taken back only
  const at = from ? list.findIndex((x) => x.id === from.id) : -1;
  return { answered: from && at >= 0 && at !== i ? { word: from.word, at } : null, step: (to) => { setFrom(null); cursor.step(to); } };
}

/**
 * The top's arrows and "1 / N": the bar's and the row's, one. `short` (a row too narrow for "1 / N",
 * top-row-fit.ts no-pos): the row's CSS hides it, never taken out, so the pager measures the same,
 * and each arrow names where it stands in its name and its tooltip. Both arrows stay: he pages back
 * as well as on, however narrow the column.
 */
function TopPager({ i, n, step, short = false }: { i: number; n: number; step: (to: number) => void; short?: boolean }) {
  const at = `${i + 1} / ${n}`;
  const named = (words: string) => (short ? { 'aria-label': `${words} (${at})`, 'data-hover-tip': `${words} (${at})` } : { 'aria-label': words });
  return (
    <>
      <button type="button" className="btn btn-icon btn-sm top-thread-step" data-testid="top-thread-prev" {...named('Previous thread')} disabled={i === 0} onClick={() => step(i - 1)}>{ICON_CHEVRON_LEFT}</button>
      <span className="top-thread-pos" data-testid="top-thread-pos" title={`${i + 1} of ${threadCountLabel(n)} for you`}>{at}</span>
      <button type="button" className="btn btn-icon btn-sm top-thread-step" data-testid="top-thread-next" {...named('Next thread')} disabled={i === n - 1} onClick={() => step(i + 1)}>{ICON_CHEVRON_RIGHT}</button>
    </>
  );
}

/** "N more": the bar's and the row's, one. */
function TopLeft({ left }: { left: number }) {
  return left > 0 ? <span className="top-thread-left" data-testid="top-thread-left">{left} more</span> : null;
}

/** The folded line's count: its parts (hiddenParts) with the line's own separator between them, so every dot of the line has the same room. */
function LineCount({ list }: { list: readonly OrgThread[] }) {
  return (
    <span className="top-thread-line-count" data-testid="top-thread-count">
      {hiddenParts(list).map((words, k) => (
        <Fragment key={words}>{k > 0 && <span aria-hidden="true">{' · '}</span>}<span>{words}</span></Fragment>
      ))}
    </span>
  );
}

/** One folded line above the chat, its dot (red when it waits on him), its words and Show: the top's
 *  hidden line and the strip's (actions/SessionActionStrip.tsx) are the same line. */
export function FoldedLine({ testId, title, needs, onShow, children }: { testId: string; title: string; needs: boolean; onShow: () => void; children: ReactNode }) {
  return (
    <button type="button" className="top-thread-line" data-testid={testId} aria-expanded={false} onClick={onShow} title={title}>
      <i className={`top-thread-dot${needs ? ' is-needs' : ''}`} aria-hidden="true" />
      {children}
      <span aria-hidden="true">{' · '}</span>
      <span className="top-thread-show">Show</span>
    </button>
  );
}
