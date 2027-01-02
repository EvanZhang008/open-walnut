/**
 * The first of a task's Threads above its chat (experiment top_thread). There is one kind of item,
 * the thread: the top shows one at a time and how many are left, the Threads view shows them all.
 * The top can be hidden, and a button then brings it back.
 *
 * Not a card of its own kind: the threads that wait on the user (thread-groups.ts threadsForHim, in the
 * Threads view's order, newest change first), one thread at a time, through the same card (OrgThreads
 * ThreadItem) with its own reply box. "1 / N" and the arrows step through all of them; N is the
 * count the header and the Threads tab show. A thread that leaves the list gives its place to the
 * next one by itself: a reply makes it the node's or the task's move at once, a card of a task
 * below included while the reply is still on its way there, so an answered thread never stays on show
 * until an arrow is pressed; the Threads view keeps it in Working with the reply's words. Its × hides
 * it to one line that counts them, with Show; that choice is kept (usePageView), for every chat
 * alike. It counts only the threads that wait on the user, not those being worked on.
 *
 * Its height stays bound, so long words scroll inside their own block; a block cut off fades at its
 * end, and the bar offers "Show all", which opens the thread whole in the Threads view (scrolled to
 * it and marked, thread-focus.ts), as a click on its title does: words cut off mid-line need a way to
 * be read whole, and folding the card does not help in a room too small to show it.
 */
import { Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { decidesHere, sharedAnswers, threadCountLabel } from '@open-walnut/thread-view';
import { threadFollowUp } from './thread-follow-up-send';
import { useSessionSend } from '@/hooks/useSessionSend';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { ThreadItem } from './OrgThreads';
import { useJustCame } from './just-came';
import { waitsAs } from './top-stays';
import { useNamedTasks } from './useNamedTasks';
import { useLeaveMotion } from './useLeaveMotion';
import { askThreadFocus, setTopThreads, useFocusedThread } from './thread-focus';
import { ReplyThreadContext } from '@/components/sessions/reply-thread-line';
import type { OrgThreadsState } from './useOrgThreads';
import { TOP_HIDDEN_VIEW, decisionsElsewhere, hiddenAsk, hiddenParts, topForm, topIndex, topThreads } from './top-thread-model';
import { OnwardNoteKey, type OnwardNote } from './top-onward';
import { UndeliveredNotice, type UndeliveredAnswer } from './undelivered-answers';
import { holdCardOver } from './card-over-chat';
import { useChatCardsOn } from '@/components/sessions/chat-cards-mode';
import { TopThreadRow } from './TopThreadRow';
import { useOpenThread } from './open-thread';
import type { ActionItem } from '@open-walnut/user-status';
import type { OrgThread } from '@/api/org-threads';
import { ICON_CHEVRON_LEFT, ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import { NoticeClose } from '@/components/common/NoticeClose';
import { TOP_WORD_BLOCKS_SELECTOR, wordsUnderHeldRow } from './top-word-blocks';
import { asksHim, besideBox, leftWith, overOf } from './kept-question';
import { WaitsKey, waitsWords } from './WaitsKey';
import { CardTextFolds, hisWords } from './thread-card-text';
import { SessionCardStream } from './card-stream-provider';
import '@/styles/top-thread.css';
import { COVER_LIST_PROPS } from './leave-motion-names';
import { useLightAbove } from './light-card';
import '@/styles/top-thread-light.css';

/** The card's blocks of words that scroll inside themselves in the top (top-thread.css): the one list. */
const WORD_BLOCKS = TOP_WORD_BLOCKS_SELECTOR;

/**
 * Is any of the card's words cut off? Each block that has more below its end is marked
 * data-clipped (it fades there, top-thread.css), read again as the room, the words or the scroll
 * change. A block a short room hides whole (lean, SessionActionStrip ROOM_LEVELS) is cut off too:
 * the bar then offers "Show all" for words the card holds and does not show, since a summary hidden
 * in a small window needs a named way to read it. `key` names the card on show.
 */
function useClippedWords(root: RefObject<HTMLElement | null>, key: string | undefined): { clipped: boolean; /** Words he wrote and did not send are on the card, and the room draws none of them. */ unsent: boolean } {
  const [clipped, setClipped] = useState(false), [unsent, setUnsent] = useState(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !key) { setClipped(false); setUnsent(false); return; }
    const blocks = () => [...el.querySelectorAll<HTMLElement>(WORD_BLOCKS)];
    // The fit says on it when it takes the row of those words out, or keeps the one field of it he writes in (actions/top-give-way.ts withUnsent).
    const top = el.closest('.session-top');
    const check = () => {
      let any = wordsUnderHeldRow(el);
      for (const b of blocks()) {
        const more = b.scrollHeight - b.clientHeight > 1;
        if (more || (!b.getClientRects().length && !!b.textContent?.trim())) any = true;
        if (more && b.scrollTop + b.clientHeight < b.scrollHeight - 1) b.dataset.clipped = 'true';
        else delete b.dataset.clipped;
      }
      setClipped(any);
      setUnsent(!!top?.matches('[data-words-out], [data-words-held]') && [...el.querySelectorAll<HTMLTextAreaElement>('.top-thread-list .org-thread-words-left textarea')].some((f) => !!f.value.trim() && !f.getClientRects().length));
    };
    check();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    ro?.observe(el);
    for (const c of el.querySelectorAll('.top-thread-list > .org-thread')) ro?.observe(c);
    for (const b of blocks()) { ro?.observe(b); for (const c of b.children) ro?.observe(c); }
    el.addEventListener('scroll', check, true);
    const out = typeof MutationObserver === 'undefined' ? null : new MutationObserver(check);
    if (top) out?.observe(top, { attributes: true, attributeFilter: ['data-words-out', 'data-words-held'] });
    return () => { ro?.disconnect(); out?.disconnect(); el.removeEventListener('scroll', check, true); };
  }, [root, key]);
  return { clipped, unsent };
}

/** Whether the boxed card above the chat draws none of the decision it asks him (`asks`): it has room for one box, and he has a newer answer to read. */
function useDecisionOut(root: RefObject<HTMLElement | null>, asks: boolean): boolean {
  const [out, setOut] = useState(false);
  useLayoutEffect(() => {
    const card = asks ? root.current?.querySelector('.top-thread-list > .org-thread.is-boxed') : null;
    const next = !!card && !card.querySelector('.org-thread-box[data-kind="decision"]');
    if (out !== next) setOut(next);
  });
  return out;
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
  /** How many things that came on the thread on show since wait on him: it is drawn as it stood till he moves on (top-stays.ts). */
  later?: number;
  /** He goes on to what waits beside the question he answers. */
  onStepOn?: () => void;
  /** What he just answered on another card, or that it was not sent (top-onward.tsx). */
  note?: OnwardNote | null;
  /** His answers that did not reach the agent: said on their thread's card (undelivered-answers.tsx). */
  undelivered?: readonly UndeliveredAnswer[];
  /** The task's Action needed items the strip leaves to the threads: the bar points to one held elsewhere. */
  decisions?: readonly ActionItem[];
  /** The bar's key to the strip's items, drawn where the room has none for the strip itself (SessionActionStrip StripKey). */
  stripKey?: ReactNode;
  /** That key stands at every size: what it names came while this card was on show (top-stays.ts useCameLater). */
  stripLate?: boolean;
  /** The strip's items stand in the card's place by his press on that key: the top is its one line, and Show brings it back. */
  onUnfold?: () => void;
}

/**
 * The words its session writes for the thread on show come onto its card as they are written
 * (threads_card_stream). The stream lives as long as the top, folded or not: a fold and unfold after
 * the turn ended keeps the live words until the stored card takes their place (2026-12-10 review).
 */
export function TopThread(props: TopThreadProps) {
  return <SessionCardStream sessionId={props.sessionId}><TopThreadCard {...props} /></SessionCardStream>;
}

function TopThreadCard({ task, sessionId, threads, list, at, cursor, later = 0, onStepOn, note, undelivered = [], decisions = [], stripKey, stripLate = false, onUnfold }: TopThreadProps) {
  const { send } = useSessionSend(sessionId, { sendOnly: true });
  const [keptFolded, setHidden] = usePageView(TOP_HIDDEN_VIEW.page, TOP_HIDDEN_VIEW.name, false, isBoolean);
  const folded = keptFolded || !!onUnfold;
  // The chat's cards mode draws the top as one row (topForm), never folded: the row is one line already.
  const form = topForm(useChatCardsOn(), folded);
  const hidden = form === 'line';
  const row = form === 'row';
  // The row's card floating over the chat now (TopThreadRow): a passing popover, never kept.
  const [popoverOpen, setPopoverOpen] = useState(false);
  const all = threads.threads;
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const { i, t, step } = cursor;
  // No row, or no thread to name: nothing floats, and nothing opens again by itself later.
  useEffect(() => { if (!row || !t) setPopoverOpen(false); }, [row, t]);
  useEffect(() => (popoverOpen ? holdCardOver(sessionId) : undefined), [sessionId, popoverOpen]);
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
  // In the row an ask names the thread, and a press on the thread in the chat opens its card under the row (2026-12-24,
  // QA: only the name changed there, so the press seemed to do nothing). Show all's own ask, taken here too, opens the Threads view.
  const focused = useFocusedThread(hidden ? undefined : task.id, list, rootRef, (x, where) => { cursor.show(x.id); if (where.open) setPopoverOpen(true); });
  const tasks = useNamedTasks(t?.tasks), light = useLightAbove();
  // The chat's host brings its own Threads into view (reply-thread-line.tsx): there the card reads whole.
  const host = useContext(ReplyThreadContext);
  const openThread = useOpenThread();
  const { clipped, unsent } = useClippedWords(rootRef, hidden || row || !t ? undefined : `${t.id}:${t.updatedAt}`);
  useJustCame(`top:${task.id}`, !hidden && t ? waitsAs(t) : '', () => rootRef.current);
  const undrawn = useDecisionOut(rootRef, form === 'card' && !!t && !t.closed && asksHim(t));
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
        <FoldedLine testId="top-thread-show" title="Show the first thread above the chat" needs={!!asking} onShow={onUnfold ?? (() => setHidden(false))}>
          <LineCount list={list} />
          {/* The question it waits on stays in sight in this one line, never redrawn by the strip. */}
          {asking && <><span aria-hidden="true">{' · '}</span><span className="top-thread-line-title" data-testid="top-thread-hidden-title">{asking.title}</span></>}
        </FoldedLine>
      </div>
    );
  }
  const pager = (short = false) => <TopPager i={i} n={n} step={step} short={short} />;
  const counts = <TopLeft left={n - i - 1} />;
  // The card here draws one decision: any other it keeps open (kept-question.ts besideBox) was said nowhere (2026-12-29: two cards
  // merged, the older question still his to answer). A press opens the card whole, at that question.
  // So does what a close left him beside its question: the card here has no room to say it.
  const beside = besideBox(t, true).length + later, left = leftWith(t, task.user_status?.actions), more = beside + (undrawn ? 1 : 0) + left.length;
  // Beside the key to this card's own, which says what waits, it says only where the rest is: at a phone's width both stand whole.
  const first = (elsewhere[0] ?? 0) + 1, one = elsewhere.length === 1;
  const elsewhereWords = elsewhere.length === 0 ? null
    : more > 0 ? (one ? `Also on ${first}` : `${elsewhere.length} on others`)
    : one ? `Decision on ${first} / ${n}` : `${elsewhere.length} decisions on other threads`;
  // The key to a decision held on another thread. Short (the row, when its words leave the title no
  // room): the dot and the arrow, its words its name and its tooltip.
  const elsewhereKey = (short: boolean) => elsewhereWords !== null && (
    <WaitsKey words={elsewhereWords} testId="top-thread-elsewhere" short={short} title="A decision of this task is on another thread: show it" tip={`${elsewhereWords}: show it`}
      onShow={() => { if (nextDecision !== undefined) step(nextDecision); }} />
  );
  const moreKey = (short: boolean) => more > 0 && (
    <WaitsKey words={waitsWords(more, !!stripKey)} testId="top-thread-more-asked" className="is-asked-key" short={short} title={left.length ? `${left.join('; ')}: open the card whole` : 'Another decision on this card waits on you: open it whole'}
      onShow={() => {
        const where = beside > 0 ? { beside: true as const } : {};
        setPopoverOpen(false);
        onStepOn?.();
        if (host?.chat === task.id) { askThreadFocus(task.id, t.id, where); host.showOwn(); } else openThread(task.id, t.id, undefined, where);
      }} />
  );
  const onward = <OnwardNoteKey note={note} list={list} shown={t.id} onGo={step} />;
  const missed = undelivered.filter((u) => u.threadId === t.id).map((u) => ({ ...u, text: hisWords(u, t) }));
  const notDelivered = <UndeliveredNotice answers={missed} />;
  // The card's "Chose ..." gives way to the notice over it, which says what became of that answer.
  const missedMark = missed.length ? { 'data-undelivered': '' } : {};
  // The one card: compact under the bar, whole when it floats from the row (the Threads view's card).
  const card = (whole: boolean) => (
    <ThreadItem key={t.id} t={t} all={all ?? []} shared={shared} tasks={tasks} state={threads} onFollowUp={followUp}
      name={orgDisplayTitle(task)} now={at} snoozed={false} owner={task} focused={focused === t.id} foldable={false} stands {...(readWhole ? { onReadWhole: readWhole } : {})}
      {...(whole ? {} : { compact: { onShowAll: showAll, ...(light ? { keysBelow: true } : {}) } })} />
  );
  if (row) {
    // The card he was moved on from, said while a card is open; an answer that was not sent, open or not.
    const said = note && (popoverOpen || note.refused) && (note.refused || note.id !== t.id) && list.some((x) => x.id === note.id);
    return (
      <div ref={rootRef} className="top-thread is-row" data-testid="top-thread" data-threads-node={task.id} data-form="row" data-count={n} data-thread-id={t.id}>
        <TopThreadRow t={t} pager={pager} counts={n - i - 1 > 0 ? counts : null}
          fit={`${i}/${n}/${more}/${elsewhereWords ?? ''}`} {...(elsewhereWords !== null || more > 0 ? { elsewhere: (short: boolean) => <>{moreKey(short)}{elsewhereKey(short)}</> } : {})}
          {...(said ? { note: { key: onward, word: note.word, refused: !!note.refused } } : {})} onShowAll={showAll} open={popoverOpen} onOpen={setPopoverOpen}
          card={<>{/* Always there, so the card is fitted again when the notice comes or goes (land-on-decision.ts watches it). */}<div>{notDelivered}</div><ul className="org-thread-list top-row-float-list" {...missedMark} {...COVER_LIST_PROPS} data-testid="top-thread-float-list">{card(true)}</ul></>} />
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
      <div className={`top-thread-bar${stripLate ? ' is-over' : ''}`}>
        {pager()}
        {/* "1 / N" says what "N more" does: beside a decision this card does not show, two counts of "more" would read as one. */}
        {more > 0 ? null : counts}
        {onward}
        {moreKey(false)}
        {elsewhereKey(false)}
        {stripKey}
        {whole && (
          <button type="button" className="top-thread-whole" data-testid="top-thread-whole" onClick={whole} {...(cut ? {} : { 'data-folded-only': 'true' })} {...(choices > 1 ? { 'data-choices': choices } : {})}
            title={cut ? 'Its words are cut off here: open it whole in the Threads view' : 'Its choices do not fit here: open it whole in the Threads view'}><span className="top-thread-whole-all">Show all</span>{choices > 1 && <span className="top-thread-whole-choices">{choices} choices</span>}</button>
        )}
        {/* What he wrote for a question another one took the place of, where the room has no field for it: the card whole does. */}
        {unsent && <button type="button" className="btn btn-link btn-sm top-thread-elsewhere" data-testid="top-thread-unsent" onClick={showAll} title="What you wrote for the question before this one is kept: open the card whole to see it"><span className="top-thread-elsewhere-words">Your unsent words</span></button>}
        {/* Its × folds the top to one line that counts the threads (the Show line), never closes one. */}
        <NoticeClose onClose={() => setHidden(true)} label="Fold it to one line that counts the threads" testId="top-thread-hide" className="top-thread-close" />
      </div>
      {notDelivered}
      {/* One compact card by design: its long words fold here, and only here (thread-card-text.tsx CardTextFolds). */}
      <CardTextFolds.Provider value>
      <ul {...missedMark} className="org-thread-list top-thread-list" {...COVER_LIST_PROPS} data-testid="top-thread-list">{card(false)}</ul>
      </CardTextFolds.Provider>
      <TopOver t={t} />
    </div>
  );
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

/** What the question on show says once it is asked no more, where the room has no line of its own for it on the card (top-thread.css): at the card's edge, so nothing moves. */
export function TopOver({ t }: { t: OrgThread }) {
  const over = overOf(t);
  return over ? <div className="top-thread-came is-over-word"><div className="top-came-line"><span role="status" data-testid="top-thread-over">{over}</span></div></div> : null;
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
