/**
 * The strip under a session's title bar (experiment action_needed_everywhere; 2026-11-19, the user:
 * asking that a task's needs-you show right in its title bar or under it): its task's Action
 * needed items, the same ones as its row, answered and snoozed in place. This session's own live
 * prompt only points at its card in the chat below (ActionNeeded variant="strip").
 *
 * Experiment top_thread: a task that keeps Threads (Main, a lead, a task with Threads on) shows its
 * first thread there instead (org/TopThread.tsx), under the items that are not threads yet (a live
 * prompt, an approval), which still lead as they do today and are not counted in its "1 / N".
 */
import { memo, useMemo, useLayoutEffect, useRef, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import type { ActionItem } from '@open-walnut/user-status';
import { keepsThreads } from '@open-walnut/keeps-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { useOrgThreads } from '@/components/org/useOrgThreads';
import { ThreadAskCard, useHeldAskThread } from '@/components/org/ThreadAskCard';
import { TopThread, useTopCursor, useTopThreads, type TopCursor } from '@/components/org/TopThread';
import { useReplyOnShow } from '@/components/org/thread-reply-held';
import { useKeptOnShow, useOnwardOnceAnswered, useShowUndelivered } from '@/components/org/top-onward';
import { useCardOver } from '@/components/org/card-over-chat';
import { ROWS_HELD_EVENT } from '@/components/sessions/line-anchor';
import { undeliveredNote, withUndelivered, type UndeliveredAnswer } from '@/components/org/undelivered-answers';
import { freeHeld, holdHeight, keepHeld, releaseHeld } from './top-held-height';
import { AgentText } from '@/components/common/AgentText';
import { taskTextSource } from '@/utils/agent-text-source';
import { TOP_HIDDEN_VIEW, awakeAt, stripItems } from '@/components/org/top-thread-model';
import { tryingSizes } from '@/utils/size-try';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { useNow } from '@/components/approvals/ApprovalPrompts';
import { ActionNeeded } from './ActionNeeded';
import { AskFoldLine, FOLD_WORDS } from './AskFold';
import { frameLater } from '@/utils/frame-later';
import { whenRoomGoes } from '@/components/org/leave-handover';
import { motionMode } from '@/utils/motion';
import { CHAT_IN_VIEW, ChatBeside } from '@/components/org/thread-chat-beside';
import { DECISION_WORDS_BLOCK, TOP_WORD_BLOCKS_SELECTOR } from '@/components/org/top-word-blocks';
import { floorBoxes, newestBoxShown, optionalRowsHeight } from '@/components/org/top-card-rows';
import { useAckStay } from '@/components/org/useAckStay';

const NONE_UNDELIVERED: readonly UndeliveredAnswer[] = [];

/**
 * `threadsOpen`: the task's Threads view is open beside this chat. It shows every thread, so the top
 * draws none of them again, neither a card nor its line (2026-11-23, the user, on the same question in
 * the Threads view and above the chat: the same question card drawn twice); what no thread holds still shows.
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
  if (!on || !task?.user_status?.actions?.length) return null;
  return <PlainStrip task={task} sessionId={sessionId} />;
});

/**
 * The × of the strip's card and of the top thread folds everything above the chat to one line each,
 * kept in the view memory for every chat (TOP_HIDDEN_VIEW), so a question that comes later stays folded too, its
 * words in the line (2026-11-23, the user, on a question card that took half his small screen:
 * asking for a way to collapse it).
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
 * The strip of a task with no Threads on top: its items, none he snoozed until its time (the clock
 * brings it back). Its ask a thread holds (experiment ask_threads) is that thread's card, once, and
 * the items leave it out; until the thread is read, the item draws as before.
 */
function PlainStrip({ task, sessionId }: { task: Task; sessionId: string }) {
  const now = useNow(30_000);
  const [hidden, setHidden] = useTopHidden();
  const held = useHeldAskThread(task);
  const awake = (task.user_status?.actions ?? []).filter((it) => awakeAt(it, now));
  if (!awake.length) return null;
  const rest = held ? awake.filter((it) => it.id !== held.item) : awake;
  // The same room as the top of a chat with Threads (top-thread.css .session-top): at most a third of
  // the body, its card scrolling inside it, never half the window.
  // Above the chat: a thread card's bubble shows its message there (thread-chat-beside.ts).
  return (
    <ChatBeside.Provider value={CHAT_IN_VIEW}>
    <div className="session-top is-strip-only" data-testid="session-top">
      {hidden
        ? <StripLine task={task} items={awake} onShow={() => setHidden(false)} />
        : (<>
          {held && <ThreadAskCard task={task} onClose={() => setHidden(true)} />}
          {rest.length > 0 && <ActionNeeded task={task} variant="strip" sessionId={sessionId} accepts={(it) => awakeAt(it, now) && it.id !== held?.item} onHide={() => setHidden(true)} />}
        </>)}
    </div>
    </ChatBeside.Provider>
  );
}

/**
 * How much of the top still shows, tried in order until it fits: everything in a third of the
 * body, then in a half (2026-11-20, the user: "at most a third or a half"), the card's words (its
 * summary, its unread answers, its open conversation) each keeping a floor of WORDS_FLOOR_LINES
 * lines and scrolling inside it: the text he must read is never the part that folds to nothing
 * while the rest of the card shows (2026-11-20, a 1280 x 800 window read a needs card with no
 * summary at all). Then, in a half, the strip folds away (its letters still in Needs you and the
inbox) and each block keeps two lines (snug: an open conversation beside the summary, at 800 px
tall). Then the card keeps its title line, its question, its choices and its box, and the decision's own
 * words scroll in the room those leave (lean with `words`, decisionWordsRoom), then without them (lean); then
 * the title line, the question and the box, the choices behind the bar's "N choices" (min): the
 * question in up to three lines while that is within half the body (`question`), else on one; then the box alone (a phone with its keyboard up leaves a
 * body of a few lines: the box he is typing in stays in sight, the chat keeps the rest). Read by
 * top-thread.css as data-room.
 */
const ROOM_LEVELS = [
  { room: 'full', share: 3, floor: 3 }, { room: 'full', share: 2, floor: 3 }, { room: 'snug', share: 2, floor: 2 },
  { room: 'lean', share: 2, floor: 0, words: true }, { room: 'lean', share: 2, floor: 0 }, { room: 'min', share: 2, floor: 0, question: true }, { room: 'min', share: 3, floor: 0 }, { room: 'box', share: 3, floor: 0 },
] as const satisfies ReadonlyArray<{ room: string; share: number; floor: number; words?: true; question?: true }>;
/** The most a level with no cap (lean, min) may take of the body before the next one is tried. */
const MIN_SHARE = 0.6;
/**
 * The levels with no cap of their own (top-thread.css): nothing of the card gives way there, so a
 * share smaller than its rows would only cut them. Lean takes what it needs up to MIN_SHARE, as min
 * does, before it folds to min: a decision's choices are its rows, and with lean held to a half they
 * were cut (2026-12-15, a 1280 x 720 window) or went to min, which hides them for the same 60%.
 */
const UNCAPPED: ReadonlySet<string> = new Set(['lean', 'min']);
/** The last level that shows every part of the top: the last `full` one. */
const LAST_WHOLE_LEVEL = ROOM_LEVELS.map((level) => level.room as string).lastIndexOf('full');
/**
 * The card's words that give way, each down to its level's floor of lines (top-thread.css scrolls
 * them): a card's own summary, unread answers and open conversation, and the summary of a card that
 * asks (a thread of a task below, a held ask), which lives in its ask card. With threads_reply_is_card
 * the summary sits in its reply box (org/thread-reply-card.tsx): the box is the block that gives way,
 * and with entries (org/thread-reply-entries.tsx) their list gives way too, each box inside it.
 */
const WORDS = `.top-thread-list :is(${TOP_WORD_BLOCKS_SELECTOR})`;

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
  for (const w of top.querySelectorAll<HTMLElement>(WORDS)) {
    w.style.minHeight = '';
    // A summary inside an ask card: the card gives way with it, down to its own floor (below).
    const card = w.classList.contains('ask-card-detail') ? w.closest<HTMLElement>('.ask-card') : null;
    card?.style.removeProperty('--ask-card-floor');
    if (!lines) continue;
    const cs = getComputedStyle(w);
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    // Where its words start: a block of its own below something else it holds (the question).
    // A box that only wraps its words (the reply box around them) starts at its top, as before.
    const inner = w.querySelector<HTMLElement>(TOP_WORD_BLOCKS_SELECTOR);
    const start = inner ? inner.getBoundingClientRect().top - w.getBoundingClientRect().top + w.scrollTop : 0;
    const words = inner && start > 1
      ? start + lines * lineOf(getComputedStyle(inner)) + 2.4 * (parseFloat(cs.fontSize) || 13)
      : lines * lineOf(cs) + pad;
    const floor = Math.ceil(Math.min(w.scrollHeight, words));
    w.style.minHeight = `${floor}px`;
    // Read with no floor set, the card stands at its whole height: all its rows, and the summary as
    // tall as it now is. The least it may be is that with the summary at its floor (top-thread.css).
    if (card && w.offsetHeight > floor) card.style.setProperty('--ask-card-floor', `${Math.ceil(card.offsetHeight - (w.offsetHeight - floor))}px`);
  }
}

/**
 * The part of the panel's body a person sees, from where the top starts to where the composer
 * starts. The body is taller than that at both ends: the panel's header lies over its first rows
 * (globals.css, the header overlay), and with the glass edges on it runs on under the composer.
 * The start is the lower of the top's own edge and the header's: the top's margin follows the
 * header's measured height a frame late (useHeightVar), the header's box never. Where the header
 * does not reach the body (the Files split, a banner between them, a phone layer) nothing covers
 * it: he sees the whole of it, the top's own small margin included.
 */
function seenRoom(top: HTMLElement, body: HTMLElement, header: Element | null, aboveComposer: number): number {
  const from = body.getBoundingClientRect().top;
  const cover = header?.getBoundingClientRect().bottom ?? from;
  if (cover <= from + 1) return aboveComposer;
  return Math.max(0, aboveComposer - (Math.max(top.getBoundingClientRect().top, cover) - from));
}

/** The least of a decision's words worth a block of their own: about three lines. */
const DECISION_WORDS_MIN = 64;

/**
 * The room a decision's own words take at the lean level: what its other rows leave of `cap`, scrolling
 * inside it, never under DECISION_WORDS_MIN (the level then does not fit, and the next one hides them). A null `cap`: no room set (every other level).
 */
function decisionWordsRoom(top: HTMLElement, cap: number | null): void {
  const w = top.querySelector<HTMLElement>(`.top-thread-list ${DECISION_WORDS_BLOCK}`);
  if (!w) return;
  w.style.maxHeight = '';
  if (cap === null) return;
  const over = top.offsetHeight - cap;
  if (over > 0) w.style.maxHeight = `${Math.max(DECISION_WORDS_MIN, w.offsetHeight - over)}px`;
}

function useTopRoom(shown: boolean, float: boolean, leaves: boolean, going: Going) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const body = el?.parentElement;
    if (!el || !body) return;
    const header = body.closest('.session-panel')?.querySelector(':scope > .session-panel-header') ?? null;
    // Each room is tried on the page: the chat under it stands where it stood.
    const fit = () => tryingSizes([el], fitTop);
    const fitTop = () => {
      // Where he was in the decision's words: the fit measures them whole, which starts them again at the top.
      const read = el.querySelector<HTMLElement>(`.top-thread-list ${DECISION_WORDS_BLOCK}`)?.scrollTop ?? 0;
      freeHeld(el);
      // What the tightest rooms go by (thread-card-boxes.css, top-thread.css): the question drawn under the
      // title, and a decision box with neither a question nor a field, which would be an empty frame.
      const asks = !!el.querySelector('.top-thread-list .org-thread-decision-question');
      el.toggleAttribute('data-asks', asks);
      el.toggleAttribute('data-bare', !asks && !el.querySelector('.top-thread-list .org-thread-box[data-kind="decision"] textarea'));
      fitCard();
      keepHeld(el);
      const words = read ? el.querySelector<HTMLElement>(`.top-thread-list ${DECISION_WORDS_BLOCK}`) : null;
      if (words) words.scrollTop = read;
    };
    const fitCard = () => {
      // The body runs on under the composer's glass (a negative bottom margin, session-scroll-glass.css):
      // its share is of the part above the composer.
      const h = body.clientHeight + Math.min(0, parseFloat(getComputedStyle(body).marginBottom) || 0);
      // With no thread card to make room for, the strip is all the top holds: it scrolls inside half the
      // body and never folds away (snug), or its Show would open nothing (2026-11-27, a 390 px phone:
      // Show on the strip's one line left the top empty, the question nowhere on the page).
      const stripOnly = !el.querySelector(':scope > .top-thread:not(.is-hidden)');
      // Two bounds on what the top takes. `loose`: MIN_SHARE of the body, the most it ever takes.
      // `seen`: MIN_SHARE of the room he sees. The levels' shares are of the body, header included, so
      // in a short window a half of it left the chat little of what he sees (2026-12-13, his
      // 1256 x 775 window: a 132 px header, the top 399 px, 134 px of chat).
      const loose = Math.floor(h * MIN_SHARE);
      const seen = Math.min(loose, Math.floor(seenRoom(el, body, header, h) * MIN_SHARE));
      // What the last level tried lacked, in px: its words at their floors and still past its room.
      let spill = 0;
      // The levels from `from` to `upTo`, each tried until the top holds its card, none taking more
      // than `most`; `grow`: the boxed card's rows a plain one has not add their height to the level's
      // share (top-card-rows.ts), never past `most`; the rows a level hides count nothing. Answers the
      // level it stopped at (one past `upTo` when none held it; the last level holds whatever it
      // shows) and the rows measured at its first step.
      const levels = (most: number, grow: boolean, from = 0, upTo = ROOM_LEVELS.length - 1): { at: number; rows: number } => {
        let rows0 = -1;
        let at = from;
        for (; at <= upTo; at++) {
          const level = ROOM_LEVELS[at]!;
          const room = Math.min(Math.floor(h / level.share), most);
          el.style.setProperty('--session-top-room', `${room}px`);
          el.dataset.room = level.room;
          // Measured while the level shows them (full and snug show every block).
          floorWords(el, level.floor);
          // The boxes of a boxed card keep two lines of their newest answer (top-card-rows.ts
          // floorBoxes), measured at this level.
          floorBoxes(el);
          const rows = grow || rows0 < 0 ? optionalRowsHeight(el) : 0;
          if (rows0 < 0) rows0 = rows;
          el.style.setProperty('--session-top-extra', `${grow ? Math.min(rows, Math.max(0, most - room)) : 0}px`);
          el.dataset.share = String(level.share);
          const words = 'words' in level, question = 'question' in level;
          el.toggleAttribute('data-question', question);
          el.toggleAttribute('data-words', words);
          decisionWordsRoom(el, words ? Math.floor(Math.min(most, h * MIN_SHARE)) : null);
          if (at === ROOM_LEVELS.length - 1 || (stripOnly && level.room === 'full' && level.share === 2)) break;
          if (UNCAPPED.has(level.room) ? el.offsetHeight <= Math.min(most, h * (question ? 1 / level.share : MIN_SHARE)) : el.scrollHeight <= el.clientHeight + 1) break;
          spill = el.scrollHeight - el.clientHeight;
        }
        return { at, rows: Math.max(0, rows0) };
      };
      // Where the card stands with `most` as the most it takes, trying the levels from `from` up to
      // `upTo`; answers its level and its optional rows' height.
      const stand = (most: number, upTo = ROOM_LEVELS.length - 1, from = 0): { at: number; rows: number } => {
        // The levels as they always were: the level a card stands at with its rows inside its share.
        const plain = levels(most, false, from, upTo);
        // No optional row (a plain card, or no boxed card): that is all, one pass.
        if (plain.rows === 0) return plain;
        // A boxed card with optional rows: that level's share (a half at most, the room a card that
        // spills there gets) grown by its rows, so they never take its newest box's window; unless the
        // level without them shows more of that box. Neither less than a plain card, nor less than before
        // (2026-12-06).
        const before = newestBoxShown(el) ?? 0;
        const grown = levels(most, true, Math.min(plain.at, 1), upTo);
        // No level held it without the growth: there is no state of that pass to go back to.
        if (plain.at > upTo) return { at: grown.at, rows: plain.rows };
        return { at: (newestBoxShown(el) ?? 0) < before ? levels(most, false, plain.at, upTo).at : grown.at, rows: plain.rows };
      };
      // Nothing lies over the body (a phone layer, the Files split): one bound, as it always was.
      if (seen >= loose) { stand(loose); return; }
      // Within the room he sees while the top shows every part there: the chat takes that room back
      // from the card's words and boxes, which scroll inside themselves.
      const whole = stand(seen, LAST_WHOLE_LEVEL);
      if (whole.at <= LAST_WHOLE_LEVEL) return;
      // A top with no optional row takes a level's own share at most: a whole level whose share is
      // within `seen` stood there as it would under any larger bound, and is not tried again; nor is
      // a need past the last whole level's share, which no such level can give it.
      const same = whole.rows > 0 ? 0 : ROOM_LEVELS.findIndex((level, i) => i > LAST_WHOLE_LEVEL || Math.floor(h / level.share) > seen);
      const reach = whole.rows > 0 ? loose : Math.min(loose, Math.floor(h / ROOM_LEVELS[LAST_WHOLE_LEVEL]!.share) + 1);
      // It cannot stand whole there: it takes what it lacked (its words at their floors), within the
      // body's bound, so no part he must read folds for the chat's sake and none takes more than it
      // needs. A top that cannot stand whole even so stands as it always did, folding as it did.
      const need = seen + Math.ceil(spill) + 1;
      if (need < reach && stand(need, LAST_WHOLE_LEVEL, same).at <= LAST_WHOLE_LEVEL) return;
      stand(loose, ROOM_LEVELS.length - 1, same);
    };
    fit();
    let frame = 0;
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); };
    const resized = new ResizeObserver(later);
    resized.observe(body);
    const letGo = releaseHeld(el, body, later);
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
      moving = requestAnimationFrame(() => { moving = requestAnimationFrame(() => { moving = 0; fit(); }); });
    });
    if (header) moved.observe(header);
    // A card that comes in (the first one, or the one paged to) is fitted before it is painted: fitted
    // a frame later, it showed for one frame at the level of what stood there before (a card first
    // mounted at lean drew its full form). Other changes (streamed words) wait for the frame, as before.
    const changed = new MutationObserver((records) => {
      if (records.some((r) => Array.from(r.addedNodes).some(isCard))) { cancelAnimationFrame(frame); fit(); } else later();
    });
    changed.observe(el, { childList: true, subtree: true, characterData: true });
    // The chat column's own states move the top with no change of any box watched above (Tree
    // Mode's path bar on glass lies over the body's first 44 px, session-scroll-glass.css).
    const column = body.closest('.session-panel-chat-col');
    if (column) changed.observe(column, { attributes: true, attributeFilter: ['class'] });
    return () => { letGo(); resized.disconnect(); moved.disconnect(); changed.disconnect(); cancelAnimationFrame(frame); cancelAnimationFrame(moving); };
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
 * first rows, which scroll on under it (2026-11-23, the user: the text should pass behind the glass,
 * never a blank band around the threads line): the body learns its height as --sp-top-h, which the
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
 * screen (2026-12-23, QA: he chose on a card in the chat, the top's row went, and the card jumped up by
 * its 44 px under his eyes; one that comes pushed the chat down). A chat at its end stays there by itself,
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
  const { state: threads, provide, greyed, refused } = useAckStay(useOrgThreads(task.id, true), `top:${task.id}`, { node: task.id, writers: { name: task.title, node: task.id }, drawnOnly: true });
  // One list and one clock for both: what the top shows and what the strip leaves to it.
  const { at, list: forHim } = useTopThreads(threads);
  // The card he greyed on show keeps its place through news of its node (top-onward.tsx useKeptOnShow).
  // So does one he is replying on (thread-reply-held.ts).
  const topRef = useRef<HTMLElement | null>(null);
  const shownAt = useRef(-1);
  const given = useMemo(() => withUndelivered(forHim, threads.threads, undelivered), [forHim, threads.threads, undelivered]);
  const { list, follow } = useKeptOnShow(useReplyOnShow(topRef, given, threads.threads, shownAt, threads), threads.threads, greyed);
  const paged = useTopCursor(list);
  follow(paged);
  // A decision a listed thread holds is drawn there, once (on another thread, the top's bar points to
  // it). Hidden, it stays its thread's: the one line names it (hiddenAsk), and the strip never draws it
  // again (2026-11-23, the user, on a hidden top under the same question in the strip, asking to merge
  // the two into one).
  const all = task.user_status?.actions ?? [];
  // What he snoozed leaves the top of his chat until its time (stripItems; its row keeps it greyed).
  const items = actions && task.phase !== 'COMPLETE' ? stripItems(all, list, at) : [];
  // Threads being worked on keep the top's one line even with none for him.
  const topShown = list.length > 0 && !threadsOpen;
  const shown = items.length > 0 || topShown;
  const [hidden, setHidden] = useTopHidden();
  const going = useRef<(() => void) | null>(null);
  const room = useTopRoom(shown, float, useExperimental('threads_close_motion'), going);
  useRowsStayAsItGoes(room, shown, going);
  useLayoutEffect(() => { topRef.current = room.current; shownAt.current = paged.i; });
  // Paging changes the card and nothing under it: the top keeps the height it had (top-held-height.ts).
  const moves: TopCursor = { ...paged, step: (to) => { if (room.current) holdHeight(room.current); paged.step(to); } };
  const { note, clear } = useOnwardOnceAnswered(list, moves, greyed, refused);
  const undeliveredHere = useShowUndelivered(undelivered, moves, useCardOver(sessionId));
  const cursor: TopCursor = { ...moves, step: (to) => { clear(); moves.step(to); } };
  // Nothing to show draws nothing: an empty first child would still move the chat under the glass header.
  if (!shown) return null;
  // Above the chat: a thread card's bubble shows its message there (thread-chat-beside.ts).
  return (
    <ChatBeside.Provider value={CHAT_IN_VIEW}>
    <div className="session-top" data-testid="session-top" ref={room}>
      {items.length > 0 && (hidden
        ? <StripLine task={task} items={items} onShow={() => setHidden(false)} />
        : <ActionNeeded task={task} variant="strip" sessionId={sessionId} accepts={(it) => stripItems([it], list, at).length > 0} onHide={() => setHidden(true)} />)}
      {topShown && provide(<TopThread task={task} sessionId={sessionId} threads={threads} note={note?.refused && list.some((x) => x.id === note.id) ? note : undeliveredNote(undelivered, list, moves.t?.id) ?? note} undelivered={undeliveredHere} list={list} at={at} cursor={cursor} decisions={actions && task.phase !== 'COMPLETE' ? all : []} />)}
    </div>
    </ChatBeside.Provider>
  );
}
