/**
 * The strip under a session's title bar (experiment action_needed_everywhere), so what a task needs
 * is seen without leaving its session: its task's Action needed items, the same ones as its row,
 * answered and snoozed in place. This session's own live
 * prompt only points at its card in the chat below (ActionNeeded variant="strip").
 *
 * Experiment top_thread: a task that keeps Threads (Main, a lead, a task with Threads on) shows its
 * first thread there instead (org/TopThread.tsx), under the items that are not threads yet (a live
 * prompt, an approval), which still lead as they do today and are not counted in its "1 / N".
 */
import { memo, useContext, useMemo, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { heldAskThreadOf, type ActionItem } from '@open-walnut/user-status';
import { keepsThreads } from '@open-walnut/keeps-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { useOrgThreads } from '@/components/org/useOrgThreads';
import { ThreadAskCard, useHeldAskThread, type HeldAskShown } from '@/components/org/ThreadAskCard';
import { WaitsKey, waitsWords } from '@/components/org/WaitsKey';
import { TopThread, useTopCursor, useTopThreads, type TopCursor } from '@/components/org/TopThread';
import { useReplyOnShow } from '@/components/org/thread-reply-held';
import { useBring, useKeptOnShow, useOnwardOnceAnswered, useShowUndelivered } from '@/components/org/top-onward';
import { useCardOver } from '@/components/org/card-over-chat';
import { ROWS_HELD_EVENT } from '@/components/sessions/line-anchor';
import { undeliveredNote, withUndelivered, type UndeliveredAnswer } from '@/components/org/undelivered-answers';
import { freeHeld, heightHeld, holdHeight, keepHeld, releaseHeld } from './top-held-height';
import { AgentText } from '@/components/common/AgentText';
import { taskTextSource } from '@/utils/agent-text-source';
import { TOP_HIDDEN_VIEW, awakeAt, stripItems } from '@/components/org/top-thread-model';
import { tryingSizes } from '@/utils/size-try';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { useNow } from '@/components/approvals/ApprovalPrompts';
import { ActionNeeded } from './ActionNeeded';
import { WordsLeft, useThreadAskWords, useWordsLeft } from './ask-words';
import { AskFoldLine, FOLD_WORDS } from './AskFold';
import { overOnCard } from '@/components/org/answered-asks-here';
import { askStanding, questionOf, useAskOver, useAsksStill } from './ask-pages';
import { frameLater } from '@/utils/frame-later';
import { whenRoomGoes } from '@/components/org/leave-handover';
import { motionMode } from '@/utils/motion';
import { CHAT_IN_VIEW, ChatBeside } from '@/components/org/thread-chat-beside';
import { DECISION_WORDS_BLOCK, TOP_WORD_BLOCKS_SELECTOR } from '@/components/org/top-word-blocks';
import { OPTIONS_BLOCK, fillTo, freeFrames, giveWay, holdOne, hasEndField, keepSaid, keepScrolls, lacksOf, markAsked, markMore, readsEarlier, readsWhole, saidHeight, seatAck, caretIntoUnsent, holdsUnsent, withUnsent } from './top-give-way';
import { headerOf, topRooms } from './top-half';
import { writes, writtenOn, type Written } from './top-written';
import { floorBoxes, markOptional, newestBoxShown, optionalRowsHeight } from '@/components/org/top-card-rows';
import { gaveIn } from '@/components/org/ack-stay';
import { useAckStay } from '@/components/org/useAckStay';
import { stillHis } from '@/components/org/answer-held';
import { CAME_MARK } from '@/components/org/just-came';
import { useCameLater, useTopStays, waitsAs } from '@/components/org/top-stays';
import { LeftWords } from '@/components/org/OneCardFoot';
import { useOpenThread } from '@/components/org/open-thread';
import { askThreadFocus } from '@/components/org/thread-focus';
import { ReplyThreadContext } from '@/components/sessions/reply-thread-line';
import { useLeftUnsent } from '@/components/org/words-not-sent';

const NONE_UNDELIVERED: readonly UndeliveredAnswer[] = [];

/**
 * `threadsOpen`: the task's Threads view is open beside this chat. It shows every thread, so the top
 * draws none of them again, neither a card nor its line (until 2026-11-23 the same question card was
 * drawn twice, in the Threads view and above the chat); what no thread holds still shows.
 */
/** `float`: the panel's chat_glass_edges switch (on, never on a phone layer): alone above the
 *  timeline, the top floats on glass over it (useTopFloat). */
/** `undelivered`: his answers on threads that did not reach the agent (undelivered-answers.tsx). */
export const SessionActionStrip = memo(function SessionActionStrip({ task, sessionId, threadsOpen = false, float = false, undelivered = NONE_UNDELIVERED }: { task: Task | null | undefined; sessionId: string; threadsOpen?: boolean; float?: boolean; undelivered?: readonly UndeliveredAnswer[] }) {
  const on = useExperimental('action_needed_everywhere');
  const top = useExperimental('top_thread');
  const everyTask = useExperimental('task_threads');
  // A leader the user turned Threads off for (threads_modes) shows none of its threads here either.
  const modes = useExperimental('threads_modes');
  if (top && task && keepsThreads(task, everyTask, modes)) return <SessionTop task={task} sessionId={sessionId} actions={on} threadsOpen={threadsOpen} float={float} undelivered={undelivered} />;
  // A task that asks nothing now may still have the card he writes an answer on.
  if (!on || !task) return null;
  return <PlainStrip task={task} sessionId={sessionId} />;
});

/**
 * The × of the strip's card and of the top thread folds everything above the chat to one line each,
 * kept in the view memory for every chat (TOP_HIDDEN_VIEW), so a question that comes later stays folded too, its
 * words in the line. A question card can take half of a small screen, so it must be possible to
 * collapse it.
 */
function useTopHidden(): [boolean, (v: boolean) => void] {
  return usePageView(TOP_HIDDEN_VIEW.page, TOP_HIDDEN_VIEW.name, false, isBoolean);
}

/**
 * The strip folded by its ×: one line that names its first item and how many more, and Show (the
 * one fold line, AskFold.tsx); a click elsewhere on the line shows the card too.
 */
function StripLine({ task, items, onShow }: { task: Task; items: readonly ActionItem[]; onShow: () => void }) {
  const first = items[0];
  if (!first) return null;
  const more = items.length - 1;
  return (
    <div className="top-thread is-hidden action-strip-line" data-testid="action-strip-line" data-count={items.length}>
      <AskFoldLine testId="action-strip-fold" showTestId="action-strip-show" onShow={onShow} title="Show what it asks above the chat"
        words={<AgentText compact inline {...taskTextSource(task, 'needs')} className={FOLD_WORDS} text={first.summary} testId="action-strip-line-title" />}
        extra={more > 0 && <><span aria-hidden="true">{' · '}</span><span className="top-thread-line-count">{more} more</span></>} />
    </div>
  );
}

/**
 * Where the half has no room for the strip beside a thread's card (top-thread.css, snug and tighter), the strip
 * goes and the card's bar says how many more wait on him there: a press brings them in the card's place, the card
 * then one line under them with its own Show (2026-12-28, review: at 1280 x 700 a letter waiting beside a tick
 * list was hidden with no sign of it). His turn of it is this chat's, and ends once none of them waits.
 */
function useStripTurn(taskId: string, waiting: number): { on: boolean; take: () => void; back: () => void } {
  const [at, setAt] = useState<string | null>(null);
  if (at && (at !== taskId || !waiting)) setAt(null);
  return { on: at === taskId && waiting > 0, take: () => setAt(taskId), back: () => setAt(null) };
}

/** What the fold line names: what waits, and first the card he writes on once the task asks it no more (ThreadAskCard.tsx `over`), or nothing would bring it back. Pure. */
export const foldedItems = (awake: readonly ActionItem[], held: Pick<HeldAskShown, 'it' | 'over'> | null): readonly ActionItem[] => (held?.over && !awake.some((i) => i.id === held.it.id) ? [held.it, ...awake] : awake);

/** The bar's key to the strip's items while there is no room for them: how many, the first one's words its tooltip. */
function StripKey({ items, onShow }: { items: readonly ActionItem[]; onShow: () => void }) {
  return <WaitsKey words={waitsWords(items.length)} testId="action-strip-key" className="is-strip-key" title={items.length === 1 ? items[0]!.summary : 'Show what else waits on you here'} onShow={onShow} />;
}

/** What the strip has on show, as one name: the ask that stands there, else the first it would draw. */
const stripName = (taskId: string, items: readonly ActionItem[], over: ActionItem | undefined): string | undefined => {
  const first = over ?? items[0];
  return askStanding(taskId, over ? [over, ...items] : items) ?? (first && questionOf(first));
};

/**
 * The strip of a task with no Threads on top: its items, none he snoozed until its time (the clock
 * brings it back). Its ask a thread holds (experiment ask_threads) is that thread's card, once, and
 * the items leave it out; until the thread is read, the item draws as before.
 */
function PlainStrip({ task, sessionId }: { task: Task; sessionId: string }) {
  const now = useNow(30_000);
  const [hidden, setHidden] = useTopHidden();
  const going = useRef<(() => void) | null>(null), at = useRef<HTMLDivElement | null>(null), onTop = () => at.current;
  const held = useHeldAskThread(task, onTop);
  const awake = (task.user_status?.actions ?? []).filter((it) => awakeAt(it, now));
  // Its thread's card is fitted as the first thread of a chat with Threads is; the items alone keep to their third, scrolling.
  const room = useTopRoom(!!held && !hidden, false, false, going);
  useLayoutEffect(() => { at.current = room.current; });
  // Words for a question over since stand under what it asks now, as under the item's own card: with no Threads there is no other place to open them in.
  const all = task.user_status?.actions ?? [];
  useThreadAskWords(task.id, held);
  const words = useWordsLeft(room, task.id, all, held?.it ?? all.find((it) => it.kind === 'ask'));
  const rest = held ? awake.filter((it) => it.id !== held.item) : awake;
  const turn = useStripTurn(task.id, held && !hidden ? rest.length : 0), over = useAskOver(task.id, all);
  // What came while the other stood waits behind a key on it (top-stays.ts). Its own thread's card read later than the ask is none that came.
  const { late, letIn } = useCameLater(hidden || (!rest.length && !over) ? undefined : stripName(task.id, rest, over), hidden ? undefined : held?.id, !heldAskThreadOf(task.user_status) || !!held, onTop);
  const keyed = !!held?.over || late === 'strip';
  // Through with the card, unless words of his stand on it: then it is one line under what waits.
  const onward = () => { if (held?.over && !stillHis(held.t, true)) { letIn(); held.went(); } else turn.take(); };
  if (!awake.length && !held && !words.left.length) return null;
  // The same room as the top of a chat with Threads (top-thread.css .session-top).
  // Above the chat: a thread card's bubble shows its message there (thread-chat-beside.ts).
  return (
    <ChatBeside.Provider value={CHAT_IN_VIEW}>
    <div className="session-top is-strip-only" data-testid="session-top" ref={room}>
      {hidden
        ? <StripLine task={task} items={foldedItems(awake, held)} onShow={() => setHidden(false)} />
        : (<>
          {!turn.on && <>{held && late !== 'card' && <ThreadAskCard task={task} held={held} onClose={() => setHidden(true)} barStays={keyed} {...(rest.length ? { bar: <StripKey items={rest} onShow={onward} /> } : {})} />}</>}
          {/* Beside a card he still writes on, though the task asks something else, that is one key over it: a card of its own took the room from his field. */}
          {(rest.length > 0 || (!!over && late === 'card')) && (!keyed || turn.on) && <ActionNeeded task={task} variant="strip" sessionId={sessionId} accepts={(it) => awakeAt(it, now) && it.id !== held?.item} onHide={() => setHidden(true)} {...(late === 'card' ? { beside: { count: 1, title: held!.it.summary, onShow: letIn } } : {})} />}
          {held && turn.on && <StripLine task={task} items={[held.it]} onShow={turn.back} />}
        </>)}
      {/* The items' own block says them where it is drawn. */}
      {(hidden || !rest.length) && <WordsLeft task={task} sessionId={sessionId} {...words} />}
    </div>
    </ChatBeside.Provider>
  );
}

/**
 * How much of the top still shows, tried in order until it fits: everything in a third of the
 * body, then in what the top may take at most (top-half.ts HALF, at every level that shows more than the title, the question and the
 * box), the card's words (its summary, its unread answers, its open conversation) each keeping a
 * floor of WORDS_FLOOR_LINES lines and scrolling inside it: the text he must read is never the part
 * that folds to nothing while the rest of the card shows (2026-11-20, a 1280 x 800 window read a
 * needs card with no summary at all). Then the strip folds away (its letters still in Needs you and
 * the inbox) and each block keeps two lines (snug: an open conversation beside the summary, at 800 px
 * tall), then the rows a plain card has not go (`plain`, top-card-rows.ts markOptional). Then the card
 * keeps its title line, its question, its options and its box, the decision's own words scrolling in
 * what those leave (lean with `words`, top-give-way.ts). No level so far cuts an option: a decision that
 * stands in the half with all of them drawn stands so. One that does not goes through the same levels
 * with its options scrolling (`options`: how many of them stay whole at least), then `tight`: its frame at
 * its narrowest, and its title gone where the question stands under it (an 800 x 600 window: those rows
 * were the room of its first option). Then its question in two lines and its words in two (`low`), then as much of its
 * first option as is left. The words of what he is asked are never drawn away (2026-12-28): each block of them keeps two
 * lines and scrolls to its last word, and where even that does not fit the card itself is one scroller in the half, its
 * question and its words whole in it, its first option and his field held at its end (`one`). Then the options go behind
 * the bar's "N choices" (min: a phone with its keyboard up), the words in their block, then the card one scroller again;
 * past the half only where his field and two lines have no room in it (`last`). Read by top-thread.css as data-room.
 */
interface RoomLevel { room: 'full' | 'snug' | 'lean' | 'min' | 'box'; share: number; floor: number; options?: number; plain?: true; words?: true; tight?: 1 | 2; low?: true; one?: true; question?: true; last?: true }
const ROOM_LEVELS: readonly RoomLevel[] = [
  { room: 'full', share: 3, floor: 3 }, { room: 'full', share: 2, floor: 3 }, { room: 'snug', share: 2, floor: 2 },
  { room: 'snug', share: 2, floor: 2, plain: true }, { room: 'lean', share: 2, floor: 0, words: true },
  { room: 'snug', share: 2, floor: 2, options: 2 }, { room: 'snug', share: 2, floor: 2, options: 2, plain: true },
  { room: 'lean', share: 2, floor: 0, options: 1, words: true }, { room: 'lean', share: 2, floor: 0, options: 1, words: true, tight: 1 },
  { room: 'lean', share: 2, floor: 0, options: 1, words: true, tight: 2, low: true }, { room: 'lean', share: 2, floor: 0, options: 0, words: true, tight: 2, low: true },
  { room: 'lean', share: 2, floor: 0, options: 0, tight: 2, one: true },
  { room: 'min', share: 2, floor: 0, words: true, low: true, question: true }, { room: 'min', share: 2, floor: 0, one: true },
  { room: 'min', share: 3, floor: 0, one: true, last: true }, { room: 'box', share: 3, floor: 0, one: true, last: true },
];
/** The most the last level but one (`last`: a phone with its keyboard up) takes of the body before the box stands alone: nothing of it can give way. */
const LAST_SHARE = 0.6;
/** The most a card may lack to be worth the rows of the next level: its last row, a finger's keys. */
const LAST_ROW = 48;

/**
 * The card's words that give way, each down to its level's floor of lines (top-thread.css scrolls
 * them): a card's own summary, unread answers and open conversation, and the summary of a card that
 * asks (a thread of a task below, a held ask), which lives in its ask card. With threads_reply_is_card
 * the summary sits in its reply box (org/thread-reply-card.tsx): the box is the block that gives way,
 * and with entries (org/thread-reply-entries.tsx) their list gives way too, each box inside it.
 */
const WORDS = `.top-thread-list :is(${TOP_WORD_BLOCKS_SELECTOR})`;

/** The least of an answer he opened (Show all) while rows beside it can still go: fewer lines are no reading room. */
const OPENED_LINES = 5;

/** How tall the card's head stands. */
const headHeight = (top: HTMLElement) => top.querySelector<HTMLElement>('.top-thread-list > .org-thread > .org-thread-head')?.offsetHeight ?? 0;

const lineOf = (cs: CSSStyleDeclaration) => parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 13) * 1.45;

/**
 * Each block of the card's words keeps `lines` lines, or all of it when shorter (0: no floor, the
 * level hides them). A block holding blocks of its own (the entries list: each question above its
 * answer's box) counts its lines from where the first of them starts, and keeps them clear of its
 * fade (top-thread.css: 2.4em at most): its floor is the question, then that many lines of the
 * answer at full contrast (2026-12-03, review: the list kept three of its own lines, the question
 * took them and the one line of answer left lay under the fade).
 */
function floorWords(top: HTMLElement, lines: number): void {
  const words = [...top.querySelectorAll<HTMLElement>(WORDS)];
  // Every write, then every read: a block written and read in turn lays the page out once a block. A block inside another
  // waits for it: the outer one is measured with the inner at the floor it stands at.
  const depths = words.map(depthOf);
  for (let depth = 0; depth <= Math.max(0, ...depths); depth++) {
    const those = words.filter((_, i) => depths[i] === depth);
    // A summary inside an ask card: the card gives way with it, down to its own floor (below).
    const cardOf = those.map((w) => (w.classList.contains('ask-card-detail') ? w.closest<HTMLElement>('.ask-card') : null));
    those.forEach((w, i) => { w.style.minHeight = ''; cardOf[i]?.style.removeProperty('--ask-card-floor'); });
    if (!lines) continue;
    const floors = those.map((w) => floorOf(w, lines));
    those.forEach((w, i) => { w.style.minHeight = `${floors[i]}px`; });
    // Read with no floor set, the card stands at its whole height: all its rows, and the summary as
    // tall as it now is. The least it may be is that with the summary at its floor (top-thread.css).
    const least = those.map((w, i) => (cardOf[i] && w.offsetHeight > floors[i]! ? `${Math.ceil(cardOf[i]!.offsetHeight - (w.offsetHeight - floors[i]!))}px` : null));
    least.forEach((floor, i) => { if (floor) cardOf[i]!.style.setProperty('--ask-card-floor', floor); });
  }
}

/** How many blocks of words `w` lies inside. */
function depthOf(w: HTMLElement): number {
  const outer = w.parentElement?.closest<HTMLElement>(TOP_WORD_BLOCKS_SELECTOR);
  return outer ? 1 + depthOf(outer) : 0;
}

/** The floor of one block: `lines` of its words, or all of them when shorter. Read with no floor set on it. */
function floorOf(w: HTMLElement, lines: number): number {
  const cs = getComputedStyle(w);
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  // Where its words start: a block of its own below something else it holds (the question).
  // A box that only wraps its words (the reply box around them) starts at its top, as before.
  const inner = w.querySelector<HTMLElement>(TOP_WORD_BLOCKS_SELECTOR);
  const start = inner ? inner.getBoundingClientRect().top - w.getBoundingClientRect().top + w.scrollTop : 0;
  const words = inner && start > 1
    ? start + lines * lineOf(getComputedStyle(inner)) + 2.4 * (parseFloat(cs.fontSize) || 13)
    : lines * lineOf(cs) + pad;
  return Math.ceil(Math.min(w.scrollHeight, words));
}

/** Whether anything inside the top goes by its room (top-thread.css --session-top-room-inside): the strip, a question opened whole, an ask card's summary. */
const readsRoom = (top: HTMLElement): boolean => !!top.querySelector(':scope > .action-needed.is-strip, .thread-ask-card[data-ask-whole]')
  || [...top.querySelectorAll(WORDS)].some((w) => w.classList.contains('ask-card-detail'));

/**
 * All a fit goes by, as it stands now: the room, the card as it is written, how much of its newest box shows where its boxes are
 * scrolled to, whether his focus is in it (cut options count what is below them only while it is not, top-give-way.ts), and the size of
 * every part of it (a font that came in, a style of the page around it: what changes the card with no change of its own). Not the mark
 * of a question that just came, which goes by itself after a moment and changes only what takes a press (just-came.ts).
 */
function fitsBy(el: HTMLElement): string {
  const { above, half } = topRooms(el);
  const sizes = [el, ...el.querySelectorAll('*')].map((part) => { const r = part.getBoundingClientRect(); return `${r.width}x${r.height}`; });
  return [above, half, el.parentElement!.clientWidth, window.innerWidth, window.innerHeight, heightHeld(el), newestBoxShown(el), el.contains(document.activeElement), sizes.join(' '), el.outerHTML.replaceAll(` ${CAME_MARK}=""`, '')].join('|');
}

/** Whether he is typing in a field of the card. */
function typingIn(top: HTMLElement): boolean {
  const at = document.activeElement;
  return at instanceof HTMLTextAreaElement && !!at.closest('.top-thread-list') && top.contains(at);
}

/** Whether a block of the card scrolls: it takes all the room it may. */
const cutShort = (top: HTMLElement) => [...top.querySelectorAll<HTMLElement>(`.top-thread-list :is(${TOP_WORD_BLOCKS_SELECTOR}, ${OPTIONS_BLOCK}, .org-thread-boxes-ground)`)]
  .some((b) => b.scrollHeight > b.clientHeight + 1);

function useTopRoom(shown: boolean, float: boolean, leaves: boolean, going: Going) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const body = el?.parentElement;
    if (!el || !body) return;
    const header = headerOf(body);
    // The card as it was last fitted: which one, whether it had a field of its own at its end, in what room, how tall, whether it was cut there, and how tall its words stood.
    let last: { card: string; ask: string; foot: boolean; room: string; height: number; cut: boolean; said: number; whole: boolean; earlier: boolean; head: number; level: RoomLevel } | null = null;
    // Whether the earlier words of its decision stood open at the last fit.
    let earlierRead = false;
    // What the last fit went by, where one more would change nothing, and whether new words asked for the next one.
    let fitted: string | null = null, reworded = false;
    // Each room is tried on the page: the chat under it stands where it stood.
    const fit = () => {
      // Not read for words: they ask every frame while they stream, and the next one makes it stale. Nor for a card held as it
      // stood for his caret: once that is elsewhere, the same card is fitted at a level of its own.
      const from = reworded || typingIn(el) || fieldTaken() || !last ? null : `${JSON.stringify(last)} ${writes(el)}`;
      reworded = false;
      tryingSizes([el], fitTop);
      fitted = from !== null && `${JSON.stringify(last)} ${writes(el)}` === from ? fitsBy(el) : null;
    };
    // Asked again with the room and the card as a fit that changed nothing left them, a fit would change nothing. A column that
    // changes width asks several times, and for some of them the room he sees is the same: the body runs on under the
    // composer by as much as it grows. The key in the line of the answer field is seated all the same.
    const refit = () => { if (fitted !== null && !typingIn(el) && !fieldTaken() && fitsBy(el) === fitted) seatAck(el); else fit(); };
    const fitTop = () => {
      // Keeps the scroll place in the words and the options: the fit measures them whole, which starts them again at the top.
      const back = keepScrolls(el);
      // And the chat keeps its height: a measure draws the top shorter for a moment, which would give the chat that room, and a chat
      // near its end would stay scrolled up by it (on a page to the next thread, or when the field is emptied).
      const chat = body.querySelector<HTMLElement>('.session-history'), most = chat?.style.maxHeight ?? '';
      if (chat) chat.style.maxHeight = `${chat.getBoundingClientRect().height}px`;
      freeHeld(el);
      freeFrames(el);
      el.style.maxHeight = '';
      el.removeAttribute('data-ask-cut');
      // What the tightest rooms go by (thread-card-boxes.css, top-thread.css): the question drawn under the
      // title, and a decision box with neither a question, words nor a field, which would be an empty frame.
      const asks = !!el.querySelector('.top-thread-list .org-thread-decision-question');
      el.toggleAttribute('data-asks', asks);
      const decision = '.top-thread-list .org-thread-box[data-kind="decision"]', field = !!el.querySelector(`${decision} textarea`);
      el.toggleAttribute('data-bare', !asks && !field && !el.querySelector(`${decision} ${DECISION_WORDS_BLOCK}`));
      el.toggleAttribute('data-field', field);
      const { above: h, half } = topRooms(el);
      const card = el.querySelector<HTMLElement>(':scope > .top-thread')?.dataset.threadId ?? '';
      // What it asks him: a new question on the same card is fitted anew, never at the level the old one was squeezed to.
      const ask = el.querySelector(asks ? '.top-thread-list .org-thread-decision-question' : '.top-thread-list :is(.org-thread-title, .ask-card-question)')?.textContent ?? '';
      const room = `${body.clientWidth}x${h}/${half}`;
      // He opened its long answer, or cut it again: that is another card to fit.
      const whole = readsWhole(el), earlier = readsEarlier(el);
      el.toggleAttribute('data-earlier', earlier);
      const opened = earlier && !earlierRead;
      earlierRead = earlier;
      el.toggleAttribute('data-whole', whole);
      // The line under his field (where his words go, one on its way) stands beside the card's tools, unless a key is there already (top-thread.css).
      el.toggleAttribute('data-note-beside', !el.querySelector('.top-thread-list > .org-thread > .org-thread-actions :is(.org-thread-foot-ack, .org-thread-ack-all, .org-thread-ack-all-room)'));
      // Its own field that stood beside the question is gone: the room it took is the question's, which is read from its start as a new one is.
      const foot = hasEndField(el), anotherOne = !!last && (last.ask !== ask || (last.foot && !foot));
      const same = last && last.card === card && last.room === room && !anotherOne ? last : null, other = last?.card === card && anotherOne;
      const fitted = (level: () => RoomLevel): NonNullable<typeof last> => ({ level: level(), card, ask, foot, room, height: el.getBoundingClientRect().height, cut: cutShort(el), said: saidHeight(el), whole, earlier, head: headHeight(el) });
      // Another question is another card to fit, his caret in its field or not: at the level of the one he answered its field and keys stood past the card's edge, over the chat (2026-12-31).
      if (same && (typingIn(el) || fieldTaken())) {
        keepAsItStood(same, half);
        // His caret went with his words into a row this level has no room for: fitted anew, that row held at the card's end.
        if (el.hasAttribute('data-words-held') && !same.level.one) last = fitted(() => fitCard(h, half));
      }
      // Its options scrolled already: what comes onto the card (an answer, his own pick) leaves it, and every row of it, as it stood.
      else if (same?.level.options !== undefined && same.cut && same.whole === whole && same.earlier === earlier) {
        // A line that came over the lighter card (something else waits on him) may leave its choices no room at that height: then it is fitted anew.
        if (!keepAsItStood(same, half) && el.querySelector('.thread-light')) last = fitted(() => fitCard(h, half));
        else fillTo(el, same.height);
      } else if (same && earlier && same.whole === whole) {
        keepLevel(same.level, half);
        last = { ...same, height: el.getBoundingClientRect().height, cut: true, said: saidHeight(el), earlier };
      } else last = fitted(() => withUnsent(el, () => fitCard(h, half), holdsUnsent));
      keepHeld(el);
      holdOne(el);
      back(opened, other);
      seatAck(el);
      // A strip or a card that asks, coming in before the next fit, reads the room this one ended at.
      el.style.setProperty('--session-top-room-inside', el.style.getPropertyValue('--session-top-room'));
      if (chat) chat.style.maxHeight = most;
      markMore(el);
      // Its question is held to a few lines: the card of a chat with no Threads view opens it whole in its place (org/ThreadAskCard.tsx).
      el.toggleAttribute('data-ask-cut', markAsked(el));
      for (const f of el.querySelectorAll('.top-thread-list textarea')) if (!fields.has(f)) { fields.add(f); grown.observe(f); const row = f.closest('.org-thread-box-choices'); if (row) rowed.observe(row); }
    };
    // The field he typed in went with the question a new one took the place of (its box is drawn anew), and his caret is nowhere else yet.
    let typedIn: Element | null = null;
    const fieldTaken = () => !!typedIn && !typedIn.isConnected && document.activeElement === document.body;
    // He types, or something comes onto a card whose options scroll: it keeps its level, so nothing of it folds under him, and its height once it is cut
    // (a card with room left grows up to the half, as it always did); its options give the lines he adds. Answers whether all of it stands in it.
    const keepAsItStood = (was: NonNullable<typeof last>, half: number) => {
      const cap = was.cut ? was.height : Math.max(was.height, half);
      return withUnsent(el, () => {
        floorWords(el, was.level.floor);
        floorBoxes(el);
        el.style.maxHeight = `${cap}px`;
        // A headline that comes takes its line from the words: nothing under them moves.
        keepSaid(el, was.said && Math.max(1, was.said - Math.max(0, headHeight(el) - was.head)));
        return giveWay(el, cap, { words: false, options: 1, exact: true, low: !!was.level.low && !!el.querySelector('.thread-light'), one: !!was.level.one });
      }, (fits) => fits && holdsUnsent(was.level));
    };
    // He opened what the decision said before: its words alone take it, up to the half, and scroll (data-earlier, top-thread.css). At a level
    // of its own the line he pressed went from under his pointer, or the words with it (2026-12-28, 390 px wide).
    const keepLevel = (level: RoomLevel, half: number) => {
      floorWords(el, level.floor);
      floorBoxes(el);
      el.style.maxHeight = `${half}px`;
      giveWay(el, half, { words: true, options: level.options ?? 1, low: !!level.low, one: !!level.one, framed: true });
    };
    const fitCard = (h: number, half: number): RoomLevel => {
      // With no thread card to make room for, the strip is all the top holds: it scrolls inside half the
      // room and never folds away (snug), or its Show would open nothing (2026-11-27, a 390 px phone:
      // Show on the strip's one line left the top empty, the question nowhere on the page).
      const stripOnly = !el.querySelector(':scope > .top-thread:not(.is-hidden)');
      // The levels from `from` on, each tried until the top holds its card, none past the half of what he
      // sees; `grow`: the boxed card's rows a plain one has not add their height to the level's share
      // (top-card-rows.ts), never past the half; the rows a level hides count nothing. Answers the level
      // it stopped at (the last one holds whatever it shows) and the rows measured at its first step.
      // An answer he opened has the half from the start, never a third.
      const first = readsWhole(el) ? 1 : 0;
      // The passes below come to the same levels again, and each one put on the page restyles the whole card and lays the
      // page out several times. One that starts from what it started from before is not put on the page: `stands` is what
      // it would leave there, `shown` what the page has. A browser that cannot say what was written to the last digit puts them all on.
      const inside = readsRoom(el), written = writtenOn(el);
      const known = new Map<string, { fits: boolean; rows: number; left: Written; extra: number; look: () => void }>();
      let stands: Written = { key: '', css: [], counts: [], scrolls: [], end: '' }, shown = stands, added = -1, look: (() => void) | null = null;
      /** The page as the last level left it: before anything is read off it. */
      const settle = () => { if (look) { look(); look = null; } if (shown !== stands) { written.write(stands, shown); shown = stands; } };
      const levels = (grow: boolean, from = 0): { at: number; rows: number } => {
        let rows0 = -1;
        let at = from;
        for (; at < ROOM_LEVELS.length; at++) {
          const level = ROOM_LEVELS[at]!;
          const most = level.last ? Math.floor(h * LAST_SHARE) : half;
          const room = Math.min(Math.floor(h / level.share), most);
          // Its rows count only where they have room to add.
          const key = `${at} ${grow && most > room} ${added} ${stands.key}`, before = written.exact ? known.get(key) : undefined;
          // Only the first pass answers its rows.
          if (before && (grow || from !== first || rows0 >= 0 || before.rows >= 0)) {
            if (rows0 < 0) rows0 = before.rows;
            ({ extra: added, look } = before);
            // Its own end, or the one a level before it left.
            stands = level.one ? before.left : { ...before.left, end: stands.end };
            if (before.fits || at === ROOM_LEVELS.length - 1 || (stripOnly && at === 1)) break;
            continue;
          }
          settle();
          const show = () => {
            el.style.setProperty('--session-top-room', `${room}px`);
            if (inside) el.style.setProperty('--session-top-room-inside', `${room}px`);
            el.dataset.room = level.room;
            el.toggleAttribute('data-plain', !!level.plain);
            el.toggleAttribute('data-question', !!level.question);
            el.toggleAttribute('data-one', !!level.one);
            if (level.tight) el.dataset.tight = String(level.tight); else delete el.dataset.tight;
          };
          show();
          // Measured while the level shows them (full and snug show every block).
          const opened = first && level.floor > 0;
          floorWords(el, opened ? OPENED_LINES : level.floor);
          // The boxes of a boxed card keep two lines of their newest answer (top-card-rows.ts
          // floorBoxes), measured at this level.
          floorBoxes(el, opened ? OPENED_LINES : 2);
          const counted = grow || rows0 < 0, rows = counted ? optionalRowsHeight(el) : -1;
          if (rows0 < 0) { rows0 = rows; if (from === first && !grow) markOptional(el); }
          const extra = grow ? Math.min(rows, Math.max(0, most - room)) : 0;
          const share = () => { el.style.setProperty('--session-top-extra', `${extra}px`); el.dataset.share = String(level.share); };
          share();
          // full and snug are capped by their share (top-thread.css), the others by what fits in the half.
          const capped = level.room === 'full' || level.room === 'snug';
          const cap = capped ? room + extra : most;
          const fits = giveWay(el, level.last ? Math.min(half, cap) : cap, { most: cap, words: !!level.words, low: !!level.low, one: !!level.one, framed: cap >= half, ...(level.options !== undefined ? { options: level.options } : {}) });
          stands = shown = written.read();
          added = extra;
          known.set(key, { fits, rows, left: stands, extra, look: () => { show(); share(); } });
          if (fits || at === ROOM_LEVELS.length - 1 || (stripOnly && at === 1)) break;
        }
        settle();
        return { at, rows: Math.max(0, rows0) };
      };
      const shares = (): number => {
        // The levels as they always were: the level a card stands at with its rows inside its share.
        const plain = levels(false, first);
        // No optional row (a plain card, or no boxed card): that is all, one pass.
        if (plain.rows === 0) return plain.at;
        // A boxed card with optional rows: that level's share (a half at most, the room a card that
        // spills there gets) grown by its rows, so they never take its newest box's window; unless the
        // level without them shows more of that box. Neither less than a plain card, nor less than before
        // (2026-12-06).
        const before = newestBoxShown(el) ?? 0;
        const grown = levels(true, Math.min(plain.at, 1));
        return (newestBoxShown(el) ?? 0) < before ? levels(false, plain.at).at : grown.at;
      };
      // A third is what a card takes while that holds all of it. One whose words scroll there, and that stands whole in the half, takes
      // what it lacks: cut by a few px, its Acknowledge was half under the fade with the room for it free (2026-12-29, 5 px at 1568 px
      // wide, 19 on a phone). In the half already, it gives up the rows of snug for its last one (never the strip's items).
      const at = shares(), lacks = at > 1 || stripOnly ? 0 : lacksOf(el);
      if (lacks <= 1) return ROOM_LEVELS[at]!;
      const tries = [...(at === 0 && el.getBoundingClientRect().height + lacks <= half + 0.5 ? [1] : []), ...(lacks <= LAST_ROW && !el.querySelector(':scope > .action-needed.is-strip') ? [2] : [])];
      for (const k of tries) if (levels(false, k).at === k && lacksOf(el) <= 1) return ROOM_LEVELS[k]!;
      return ROOM_LEVELS[tries.length ? shares() : at]!;
    };
    // His field grows with his words, which no change of the card's elements says: fitted before that line is painted, on the frame his
    // key asks for (a fit in the observer's own delivery changes the box it watches). Words that come with no key (dictation) wait a frame.
    const fields = new WeakSet<Element>();
    const grown = new ResizeObserver(() => { if (typingIn(el)) anew(); });
    // The row around the field changes its height with the field's own the same (its tools come under it or beside it): the key keeps the field's line.
    const rowed = new ResizeObserver(() => seatAck(el));
    const typed = () => { if (typingIn(el)) anew(); };
    el.addEventListener('input', typed);
    const scrolled = () => markMore(el);
    el.addEventListener('scroll', scrolled, true);
    // From his caret in the field on, the top's box keeps its height: a line he adds makes the card taller over the chat, whose words
    // stand (top-held-height.ts). Held before he types: the chat read even the one layout between his line and its fit as less room.
    const caretIn = () => { typedIn = typingIn(el) ? document.activeElement : null; if (last && typedIn) { holdHeight(el, last.height); fit(); } };
    el.addEventListener('focusin', caretIn);
    // He left the words he had kept on: they give their row back to the question.
    const caretOut = () => { if (el.hasAttribute('data-words-held')) { last = null; later(); } };
    el.addEventListener('focusout', caretOut);
    let frame = 0;
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(refit); };
    // The words of the card or of its field changed, or the height it held is let go: fitted anew, whatever stands.
    const anew = () => { fitted = null; reworded = true; later(); };
    fit();
    const resized = new ResizeObserver(later);
    resized.observe(body);
    const letGo = releaseHeld(el, body, anew);
    // The header's height moves where the top starts (the room he sees) and never the body's size.
    // Fitted two frames on: the top's margin takes the new height on the frame between (useHeightVar).
    // On a frame handle of its own, and only for a new height: a drag resizes the body and the header
    // every frame, and this must neither cancel the fit the body asked for nor start over each frame.
    let headerHeight = header?.getBoundingClientRect().height ?? 0;
    let moving = 0;
    const moved = new ResizeObserver(() => {
      const height = header?.getBoundingClientRect().height ?? 0;
      if (height === headerHeight) return;
      headerHeight = height;
      if (moving) return;
      moving = requestAnimationFrame(() => { moving = requestAnimationFrame(() => { moving = 0; refit(); }); });
    });
    if (header) moved.observe(header);
    // A card that comes in (the first one, or the one paged to) is fitted before it is painted: fitted
    // a frame later, it showed for one frame at the level of what stood there before (a card first
    // mounted at lean drew its full form). Other changes (streamed words) wait for the frame, as before.
    const changed = new MutationObserver((records) => {
      // Before his next key, never a frame later: a key in that frame would go nowhere.
      if (fieldTaken()) caretIntoUnsent(el);
      if (records.some((r) => Array.from(r.addedNodes).some(isCard))) { cancelAnimationFrame(frame); fit(); } else if (records.some((r) => r.type !== 'attributes')) anew(); else later();
    });
    changed.observe(el, { childList: true, subtree: true, characterData: true });
    // The chat column's own states move the top with no change of any box watched above (Tree
    // Mode's path bar on glass lies over the body's first 44 px, session-scroll-glass.css).
    const column = body.closest('.session-panel-chat-col');
    if (column) changed.observe(column, { attributes: true, attributeFilter: ['class'] });
    return () => { letGo(); grown.disconnect(); rowed.disconnect(); el.removeEventListener('scroll', scrolled, true); el.removeEventListener('focusin', caretIn); el.removeEventListener('focusout', caretOut); el.removeEventListener('input', typed); resized.disconnect(); moved.disconnect(); changed.disconnect(); cancelAnimationFrame(frame); cancelAnimationFrame(moving); };
  }, [shown]);
  useTopFloat(ref, shown && float, leaves, going);
  return ref;
}

/** A node that is, or holds, a card of the top (useTopRoom fits it before its first paint). */
function isCard(node: Node): boolean {
  return node instanceof HTMLElement && (node.matches('.top-thread, .org-thread') || node.querySelector('.org-thread') !== null);
}

/**
 * Alone above the timeline (the body's first child) the top floats on glass over the timeline's
 * first rows, which scroll on under it, so the rows show through the glass and the threads line has
 * no empty strip around it: the body learns its height as --sp-top-h, which the
 * timeline pads its top by (session-scroll-glass.css). Measured before the first paint; a later
 * resize is written on the next frame (frame-later.ts): the variable pads the timeline beside the
 * top, a box outside what the observer watches. Under another row it sits in
 * flow as before and the variable is gone. Only with the chat_glass_edges experiment on (`on`):
 * `data-float` is what session-scroll-glass.css and the glass header's offset rules key on.
 */
function useTopFloat(ref: RefObject<HTMLDivElement | null>, on: boolean, leaves: boolean, going: Going) {
  useLayoutEffect(() => {
    const el = ref.current;
    const body = el?.parentElement;
    if (!el || !body || !on) return;
    const drop = () => {
      if (floats.get(body) !== el) return;
      floats.delete(body);
      const write = () => body.style.removeProperty('--sp-top-h');
      // The render that drops this top read the rows already, and puts them back after this commit: read here too, in the middle of
      // it, the page was laid out once more for nothing (2026-12-26: 30 of the 170 ms a click on the Threads chip took).
      if (going.current) write(); else rowsStay(body, write);
    };
    const apply = () => {
      if (body.firstElementChild !== el || el.getClientRects().length === 0) {
        delete el.dataset.float;
        drop();
        return;
      }
      el.dataset.float = '';
      floats.set(body, el);
      // Its exact height: the part of a pixel a whole number leaves out stands in the flow, and the chat's words moved by it as the top went.
      const next = `${el.getBoundingClientRect().height}px`;
      if (body.style.getPropertyValue('--sp-top-h') !== next) rowsStay(body, () => body.style.setProperty('--sp-top-h', next));
    };
    apply();
    const later = frameLater(apply);
    const ro = new ResizeObserver(later);
    ro.observe(el);
    const rows = new MutationObserver(apply);
    rows.observe(body, { childList: true });
    return () => {
      ro.disconnect(); later.cancel(); rows.disconnect();
      // Its card's close (threads_close_motion) puts the top back as it fades: it floats as it did, and
      // the timeline keeps its room under it until it leaves the flow (leave-handover.ts).
      if (leaves && motionMode() !== 'off') { whenRoomGoes(el, drop, () => delete el.dataset.float); return; }
      delete el.dataset.float;
      drop();
    };
  }, [ref, on, leaves, going]);
}

/** Puts the chat's rows back where the render that drops its top, or brings it, read them (useRowsStayAsItGoes): set from that render to the end of its commit. */
type Going = RefObject<(() => void) | null>;

/**
 * Changes the room the timeline keeps under the top (`write`) with its rows where they stood on the
 * screen: without this, a choice on a card in the chat that drops the top's row makes the card jump up by
 * that row's height, and a row that comes pushes the chat down. A chat at its end stays there by itself,
 * and one that shows its first row has nothing above to scroll to.
 */
function rowsStay(body: HTMLElement, write: () => void): void {
  const back = rowPlace(body);
  write();
  back?.();
}

/**
 * Where the first row in sight of the timeline stands now; the answer scrolls it back there. What a chat too near its
 * first row cannot scroll back stays as room above that row (keepRoom). One that shows its first row makes way for a top that comes.
 */
function rowPlace(body: HTMLElement): (() => void) | null {
  const box = body.querySelector<HTMLElement>('.session-history');
  const edge = box?.getBoundingClientRect();
  if (!box || !edge || edge.height <= 0) return null;
  const row = [...box.querySelectorAll<HTMLElement>('[data-msg-index], [data-turn-fold-index]')].find((r) => r.getBoundingClientRect().bottom > edge.top);
  if (!row) return null;
  const atTop = box.scrollTop <= 0;
  const was = row.getBoundingClientRect().top;
  return () => {
    const moved = row.isConnected ? row.getBoundingClientRect().top - was : 0;
    if (Math.abs(moved) < 1 || (atTop && moved > 0)) return;
    const from = box.scrollTop;
    box.scrollTop += moved;
    box.dispatchEvent(new CustomEvent(ROWS_HELD_EVENT, { detail: box.scrollTop - from }));
    const short = was - row.getBoundingClientRect().top;
    if (short >= 1 && !floats.has(body)) keepRoom(body, box, roomOf(body) + short);
  };
}

/** The room kept above a chat's first row (px, exact: in whole pixels the words moved by the part of one left over), and its watch of the scroll. */
const rooms = new WeakMap<HTMLElement, { px: number; end: () => void }>();
/** The px kept there now: none once a floating top, or another chat in the body, wrote the variable. */
const roomOf = (body: HTMLElement): number => {
  const kept = rooms.get(body);
  return kept && !floats.has(body) && body.style.getPropertyValue('--sp-top-h') === `${kept.px}px` ? kept.px : 0;
};
/** How long the chat stands still before the room goes: written during a smooth scroll it would stop that. */
const ROOM_GOES_MS = 150;

/** `px` of the room the top left, kept above the first row until he has scrolled past it: it goes then, and nothing he sees moves. */
function keepRoom(body: HTMLElement, box: HTMLElement, px: number): void {
  rooms.get(body)?.end();
  // A phone's timeline pads for no top (it stands in the flow there): the room has a name of its own for it (phone-session.css).
  const drop = () => { body.style.removeProperty('--sp-top-room'); body.style.removeProperty('--sp-top-h'); };
  if (px < 1) { drop(); return; }
  for (const name of ['--sp-top-h', '--sp-top-room']) body.style.setProperty(name, `${px}px`);
  let still = 0;
  const go = () => {
    if (roomOf(body) !== px) { end(); body.style.removeProperty('--sp-top-room'); return; }
    if (box.scrollTop < px) return;
    end();
    const at = box.scrollTop;
    drop();
    box.scrollTop = at - px;
  };
  const onScroll = () => { window.clearTimeout(still); still = window.setTimeout(go, ROOM_GOES_MS); };
  const end = () => { window.clearTimeout(still); box.removeEventListener('scroll', onScroll); rooms.delete(body); };
  rooms.set(body, { px, end });
  box.addEventListener('scroll', onScroll, { passive: true });
}

/**
 * A top that stands in the flow above the timeline (a phone: it does not float) takes the timeline up with it
 * as it goes: its rows are read while it is still there, in the render that drops it, and put back before the paint.
 * One that comes back pushes them down as it is put in, so they are read in the render that brings it, while it is not
 * there yet (2026-12-24: read once it stood there, they had moved already, 44 px). It takes the room an earlier one left.
 */
function useRowsStayAsItGoes(ref: RefObject<HTMLDivElement | null>, shown: boolean, back: Going): void {
  const home = useRef<HTMLElement | null>(null);
  const body = !shown && ref.current?.isConnected ? ref.current.parentElement : shown && !ref.current && home.current?.isConnected ? home.current : null;
  if (body) back.current = rowPlace(body);
  useLayoutEffect(() => { const put = back.current; back.current = null; put?.(); });
  useLayoutEffect(() => {
    const el = ref.current, parent = el?.parentElement, box = parent?.querySelector<HTMLElement>('.session-history');
    if (parent) home.current = parent;
    const kept = shown && parent ? roomOf(parent) : 0;
    if (!kept || !el || !parent || !box) return;
    const css = getComputedStyle(el);
    keepRoom(parent, box, kept - el.getBoundingClientRect().height - (parseFloat(css.marginTop) || 0) - (parseFloat(css.marginBottom) || 0));
  }, [ref, shown]);
}

/** The top that owns each body's --sp-top-h: a top that goes never drops the variable a new one set. */
const floats = new WeakMap<HTMLElement, HTMLElement>();

/** The top of a chat whose task keeps Threads: the items that are not threads (when the strip is on), then the first thread. */
function SessionTop({ task, sessionId, actions, threadsOpen, float, undelivered }: { task: Task; sessionId: string; actions: boolean; threadsOpen: boolean; float: boolean; undelivered: readonly UndeliveredAnswer[] }) {
  // His Acknowledge of the card above the chat greys it in place for the stay, as in a Threads list
  // (threads_ack_stays, useAckStay.tsx): one rule for every surface that draws thread cards.
  // Under it, the thread on show stays as it stands, whatever comes on it, till he moves on (top-stays.ts).
  const onShow = useRef<OrgThread | undefined>(undefined), [hidden, setHidden] = useTopHidden();
  const topRef = useRef<HTMLElement | null>(null), onTop = () => document.querySelector('[data-testid="top-thread-float"]') ?? topRef.current;
  const gave = useRef((_t: OrgThread): boolean => false), stays = useTopStays(useOrgThreads(task.id, true), onShow, !threadsOpen && !hidden, onTop, gave);
  const { state: threads, provide, greyed, refused } = useAckStay(stays.state, `top:${task.id}`, { node: task.id, writers: { name: task.title, node: task.id }, drawnOnly: true, answersHeld: true });
  useLayoutEffect(() => { gave.current = (t) => gaveIn(greyed, t.id); });
  // One list and one clock for both: what the top shows and what the strip leaves to it.
  const { at, list: forHim } = useTopThreads(threads);
  // The card he greyed on show keeps its place through news of its node (top-onward.tsx useKeptOnShow).
  // So does one he is replying on (thread-reply-held.ts).
  const shownAt = useRef(-1);
  const given = useMemo(() => withUndelivered(forHim, threads.threads, undelivered), [forHim, threads.threads, undelivered]);
  const { list, follow } = useKeptOnShow(useReplyOnShow(topRef, given, threads.threads, shownAt, threads), threads.threads, greyed);
  const paged = useTopCursor(list);
  follow(paged);
  // A decision a listed thread holds is drawn there, once (on another thread, the top's bar points to
  // it). Hidden, it stays its thread's: the one line names it (hiddenAsk), and the strip never draws it
  // again: a hidden top under the same question in the strip would show one question twice.
  const all = task.user_status?.actions ?? [];
  // What he snoozed leaves the top of his chat until its time (stripItems; its row keeps it greyed).
  // One he answered on a card of this page left its thread's list at once, and the task's status drops it later: never asked again here meanwhile.
  const unmarked = useAsksStill(task.id, all), rows = threads.threads, asksStill = (it: ActionItem): boolean => unmarked(it) && !(rows && overOnCard(it, rows));
  // A question that waits on the card on show is that card's already: its bar counts it.
  const held = stays.asIs(list);
  const items = actions && task.phase !== 'COMPLETE' ? stripItems(all, held, at).filter(asksStill) : [];
  const over = useAskOver(task.id, all);
  // Threads being worked on keep the top's one line even with none for him.
  const topShown = list.length > 0 && !threadsOpen;
  // Words he stepped on from, on a card closed since: said under the card that came in its place (words-not-sent.tsx).
  const left = useLeftUnsent(threadsOpen ? null : threads.threads, task.id, paged.t?.id), openThread = useOpenThread(), host = useContext(ReplyThreadContext);
  const shown = items.length > 0 || topShown || left.length > 0;
  // What came while the other stood waits behind a key on it; an ask over by itself stands while something else waits, or the card would take its place.
  const standing = topShown && !!over, strip = items.length > 0 || standing;
  const { late, letIn } = useCameLater(strip && !hidden ? stripName(task.id, items, over) : undefined, topShown && !hidden && paged.t ? `${paged.t.id} ${greyed.stays.has(paged.t.id) ? '' : waitsAs(paged.t)}` : undefined, !!threads.threads, onTop);
  const besideStrip = late === 'card' || standing ? { count: late === 'card' ? list.length : 1, title: paged.t?.title ?? '', onShow: letIn } : undefined;
  const turn = useStripTurn(task.id, topShown && !hidden ? items.length : 0);
  const going = useRef<(() => void) | null>(null);
  const room = useTopRoom(shown, float, useExperimental('threads_close_motion'), going);
  useRowsStayAsItGoes(room, shown, going);
  useLayoutEffect(() => { topRef.current = room.current; shownAt.current = paged.i; onShow.current = topShown && !hidden && late !== 'card' ? paged.t : undefined; });
  // Paging changes the card and nothing under it: the top keeps the height it had (top-held-height.ts).
  const moves: TopCursor = { ...paged, step: (to) => { if (room.current) holdHeight(room.current); paged.step(to); } };
  const bring = useBring(moves, onTop), { note, clear } = useOnwardOnceAnswered(list, moves, greyed, refused, bring);
  const undeliveredHere = useShowUndelivered(undelivered, useCardOver(sessionId), bring);
  const cursor: TopCursor = { ...moves, step: (to) => { clear(); stays.stepOn(); moves.step(to); } };
  // Nothing to show draws nothing: an empty first child would still move the chat under the glass header.
  if (!shown) return null;
  // Above the chat: a thread card's bubble shows its message there (thread-chat-beside.ts).
  return (
    <ChatBeside.Provider value={CHAT_IN_VIEW}>
    <div className="session-top" data-testid="session-top" ref={room}>
      {strip && (late !== 'strip' || turn.on) && (hidden
        ? <StripLine task={task} items={items} onShow={() => setHidden(false)} />
        : <ActionNeeded task={task} variant="strip" sessionId={sessionId} accepts={(it) => asksStill(it) && stripItems([it], held, at).length > 0} onHide={() => setHidden(true)} {...(besideStrip ? { beside: besideStrip } : {})} />)}
      {topShown && late !== 'card' && provide(<TopThread task={task} sessionId={sessionId} threads={threads} note={note?.refused && list.some((x) => x.id === note.id) ? note : undeliveredNote(undelivered, list, moves.t?.id) ?? note} undelivered={undeliveredHere} list={list} at={at} cursor={cursor} later={stays.later} onStepOn={stays.stepOn} stripLate={late === 'strip'} decisions={actions && task.phase !== 'COMPLETE' ? all : []}
        {...(turn.on ? { onUnfold: turn.back } : items.length > 0 ? { stripKey: <StripKey items={items} onShow={turn.take} /> } : {})} />)}
      {left.length > 0 && <LeftWords key={paged.t?.id ?? ''} of={left} onOpen={(t) => { if (host?.chat === task.id) { askThreadFocus(task.id, t.id); host.showOwn(); } else openThread(task.id, t.id); }} />}
    </div>
    </ChatBeside.Provider>
  );
}
