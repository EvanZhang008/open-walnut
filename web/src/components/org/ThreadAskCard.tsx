/**
 * A task's Needs you that is its own thread's (user-status.ts askThreadOf: source thread), drawn as
 * that thread's card wherever the task's asks are listed. Until 2026-11-30 such a row in a node's
 * Needs you list read 'Answer the thread "<title>"' with a box and nothing else, so it was not
 * recognizable as a thread and lacked its description. An ask and its thread are one object,
 * drawn once: the same card the task's own Threads view draws (OrgThreads ThreadItem: its title,
 * summary, choices as buttons, the box that files a reply in the thread, Snooze), with the task
 * named above it as the list names every other row's, and how many more of its threads wait on
 * him, which opens the task's Threads list. The thread is read through the task's shared Threads
 * store (useOrgThreads), so an answer here and in its Threads view is one write.
 *
 *   which      the first of the task's own threads still waiting on him: the one the status names
 *              while it waits, else another that does (the named one merged, closed or answered
 *              in Threads meanwhile); none, or not read yet: one line of the status's words
 *   an answer  counts as given on the click: `onAnswer` (the Org page's answers.start, else the
 *              store's own prediction) makes the task read Working on every surface at once (the
 *              row, its section's count, a node's badge), undone when the send fails. Hiding is
 *              that prediction's, never this card's: it never draws a blank row.
 *   its ×      folds the row to one line, as every other row of the list folds (AskFold, kept
 *              per task until it asks something new); the thread's own × is off here, so the one
 *              control means one thing in the list.
 *
 * A surface with room for only one line says the status's ask (needsLineOf; guard:
 * tests/web/thread-ask-surfaces-guard.test.ts).
 *
 * Experiment ask_threads: a task's own ask a thread holds (heldAskThreadOf: the item names its
 * thread) is that thread's card too, drawn by the same ThreadItem, whose held AskCard answers
 * through the item itself (its buttons, box and Snooze). It draws only once that thread is read and
 * still holds the item (heldThreadOf); until then the row draws the item's own card
 * (useHeldAskThread says which), never nothing and never both.
 */
import { useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { askThreadOf, heldAskThreadOf, type ActionItem, type HeldAskThread } from '@open-walnut/user-status';
import { sharedAnswers, snoozedNow } from '@open-walnut/thread-view';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread } from '@/api/org-threads';
import type { PressRef } from '../../../../src/core/org/box-ref';
import { threadFollowUp, type ThreadBox } from './thread-follow-up-send';
import type { AckSeen } from './thread-left';
import { AskFoldLine, FOLD_WORDS, useAskFold } from '@/components/actions/AskFold';
import { markAskAnswered, questionOf } from '@/components/actions/ask-pages';
import { answerMessage } from './org-ask-form';
import { AgentText } from '@/components/common/AgentText';
import { NoticeClose } from '@/components/common/NoticeClose';
import { DisclosureButton } from '@/components/controls';
import { CardTextFolds } from './thread-card-text';
import { useTaskStoreActions } from '@/contexts/TasksContext';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useSessionSend } from '@/hooks/useSessionSend';
import { taskTextSource } from '@/utils/agent-text-source';
import { useMinuteNow } from '@/utils/minute-clock';
import { resolveTaskSessionId } from '@/utils/session-status';
import type { AnswerSettle } from './OrgInlineAnswer';
import { ThreadItem } from './OrgThreads';
import { answeredHoldOf, predictAnswered } from './org-answered';
import { useNamedTasks } from './useNamedTasks';
import { useLeaveMotion } from './useLeaveMotion';
import { useOrgThreads } from './useOrgThreads';
import { stillHis, useWrittenHeld } from './answer-held';
import { isOnCard, useLeftCard } from './on-card';
import { useOpenThread } from './open-thread';
import { heldThreadOf, threadShown, waitingThreads } from './thread-ask-model';
import { STAY_LIVE } from '@/utils/stay-live';
import { COVER_LIST_PROPS } from './leave-motion-names';
import { NO_LONGER_ASKED } from './decision-ended';
import { useJustCame } from './just-came';
import { TopOver } from './TopThread';
import { waitsAs } from './top-stays';
import { besideBox, leftWith, type AskedRow } from './kept-question';
import { KeysBelowPlace } from './keys-below';
import { useLightAbove } from './light-card';
import { WaitsKey, waitsWords } from './WaitsKey';

/** The fold line's and the ×'s words, as the list's other rows say them. */
const FOLD_LABEL = 'Fold it to one line: it still waits on you';

/** The task's ask a thread holds: its item, and that thread as its card draws it. */
export interface HeldAskShown extends HeldAskThread { t: OrgThread; it: ActionItem; /** The task asks something else since: it stands for the words he writes on it. */ over: boolean; /** He is through with it: what the task asks now may come. */ went: () => void }

/**
 * The thread holding the task's ask item, once it is read and still holds it (heldThreadOf); null
 * otherwise, and the row draws the item's own card. Every surface that draws the item asks this
 * first (tests/web/thread-ask-surfaces-guard.test.ts).
 *
 * The one he writes an answer on stays, as drawn, when the task asks something else meanwhile (answer-held.ts): what it asks now is
 * drawn beside it by its item, and comes as its own thread's card once his words went. `above` a chat (the element it stands in) it stays while he is
 * on it with no words of his too, till he moves on (top-stays.ts): one the task asks no more says so, its options greyed.
 */
export function useHeldAskThread(task: Task | null | undefined, above?: () => Element | null): HeldAskShown | null {
  const ref = heldAskThreadOf(task?.user_status), drawn = useRef<{ task: string; held: HeldAskThread; it: ActionItem; /** The task asks something else since. */ over: boolean } | null>(null), sent = useRef<string | null>(null), [, again] = useReducer((n: number) => n + 1, 0);
  const asks = task?.user_status?.actions ?? [], stays = useRef(false);
  const was = drawn.current && drawn.current.task === task?.id ? drawn.current.held : null;
  const threads = useOrgThreads(ref || was ? task!.id : undefined, !!ref || !!was), now = useMinuteNow(!!ref || !!was);
  const rows = useWrittenHeld(threads, task?.id ?? '', (t) => t.id === was?.id && sent.current !== t.id, true, above && (() => stays.current || isOnCard(above()))).threads;
  const his = was && was.id !== ref?.id ? heldThreadOf(rows, was, now) : undefined;
  const held = his && sent.current !== his.id && ((above && task?.phase !== 'COMPLETE' && (stays.current || isOnCard(above()))) || stillHis(his, drawn.current!.over)) ? was : ref, over = !!held && held !== ref, row = held ? heldThreadOf(rows, held, now) : undefined;
  const it = held && held === was ? drawn.current!.it : asks.find((i) => i.id === held?.item);
  const ended = !!above && over && !!it && !asks.some((i) => questionOf(i) === questionOf(it)), t = useMemo(() => (row && ended ? { ...row, over: NO_LONGER_ASKED } as AskedRow : row), [row, ended]);
  useLayoutEffect(() => { stays.current = over; drawn.current = held && t && it ? { task: task!.id, held, it, over } : null; if (held?.id !== sent.current) sent.current = null; });
  const went = useLeanCallback(() => { sent.current = drawn.current?.held.id ?? null; again(); }, []);
  useLeftCard(over && !!above, () => above?.(), went);
  // By what it says: the object it is read into is a new one at each read.
  const { id, title, item, ask, more } = held ?? {};
  return useMemo(() => (id !== undefined && title !== undefined && item !== undefined && ask !== undefined && more !== undefined && t && it ? { id, title, item, ask, more, t, it, over, went } : null), [id, title, item, ask, more, t, it, over, went]);
}

export function ThreadAskCard({ task, held: shown, head, onAnswer, foldPlace = 'task-thread-ask', tools, onClose, bar, barStays = !!shown?.over }: {
  task: Task;
  /** The ask a thread holds, as the surface that draws this card read it (useHeldAskThread); none: the task's own thread asks. */
  held?: HeldAskShown | null;
  /** The task, named as the list names its other rows (a link that opens it); none under its own row. */
  head?: ReactNode;
  /** The list's own "answered" (the Org page's answers.start); else the store's prediction alone. */
  onAnswer?: (taskId: string) => AnswerSettle;
  /** Where its fold is kept: the list's own place, so the row folds as its neighbours do. */
  foldPlace?: string;
  /** The list's own tools on a held ask's card, left of its Snooze (the lead's Tasks page: Quote). */
  tools?: ReactNode;
  /** Its × where the room around it folds instead (the strip above a chat); else the list's fold. */
  onClose?: () => void;
  /** Above a chat: a key over the card, where the room has it (what else waits on him there, SessionActionStrip StripKey). */
  bar?: ReactNode;
  /** What that key names came while this card was on show: it is in sight at every size, and moves nothing. */
  barStays?: boolean;
}) {
  // One he still writes on, though the task asks something else, goes before what the task asks now.
  const own = shown && heldAskThreadOf(task.user_status)?.id !== shown.id ? null : askThreadOf(task.user_status);
  const held = own ? null : shown ?? null;
  const ref = own ?? held;
  const threads = useOrgThreads(ref ? task.id : undefined, !!ref);
  const now = useMinuteNow(!!ref);
  const sessionId = ref ? resolveTaskSessionId(task) : null;
  const { send } = useSessionSend(sessionId);
  const store = useTaskStoreActions();
  const above = !!onClose;
  const openThread = useOpenThread();
  const all = threads.threads;
  const t = held ? held.t : ref ? threadShown(all, ref, now) : undefined;
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const tasks = useNamedTasks(t?.tasks);
  const over = held?.over ? held.it : undefined, alone = useMemo(() => over && { ...over, hold: over.hold ?? questionOf(over) }, [over]);
  const light = useLightAbove(), fold = useAskFold(foldPlace, ref ? task.id : '', ref ? `${ref.id}|${ref.ask}` : '');
  // Its thread's card that leaves fades (threads_close_motion), in either form of the card.
  const rootRef = useRef<HTMLDivElement>(null);
  // What came while he is on the card takes no line over it, which would push its options from under his hand: its key hangs at the
  // card's lower edge. A line he saw there before stays, and says it.
  const stood = useRef(false);
  useLayoutEffect(() => { if (!barStays) stood.current = !!rootRef.current?.querySelector(':scope > .is-strip-bar')?.getClientRects().length; });
  // Others of its threads waiting: the list of them, the task's Threads (not this card again). The one the task asks now, while he is on this one, is said
  // by that key. Their own line under the card makes it taller, so one that comes while he is on the card is said at its edge too.
  const said = held?.over && bar ? heldAskThreadOf(task.user_status)?.id : undefined;
  const more = !ref ? 0 : all && t ? waitingThreads(all, now).filter((w) => w.id !== t.id && w.id !== said).length : ref.more;
  const rowOf = useRef({ line: false, held: false }), [, again] = useReducer((n: number) => n + 1, 0), onTop = () => rootRef.current?.closest('.session-top');
  const moreLate = above && more > 0 && !rowOf.current.line && (rowOf.current.held || isOnCard(onTop()));
  useLayoutEffect(() => { rowOf.current = { line: more > 0 && !moreLate, held: moreLate }; });
  useLeftCard(moreLate, onTop, () => { rowOf.current.line = true; again(); });
  // The long question he opened whole above a chat: for one look, as every fold; a new question starts cut.
  const [wholeAsk, setWholeAsk] = useState<string | null>(null);
  useLeaveMotion(rootRef, task.id, 'early');
  useJustCame(`${above ? 'top' : 'row'}:${task.id}`, ref && t && !fold.folded ? waitsAs(t, now) : '', () => rootRef.current);
  // A held ask draws only as its thread: not read, or gone, the row draws the item (useHeldAskThread).
  if (!ref) return null;
  const data = { 'data-task-id': task.id, 'data-thread-id': t?.id ?? ref.id } as const;
  const words = t ? t.ask?.trim() || t.title : ref.ask;
  if (fold.folded) {
    return (
      <AskFoldLine testId="thread-ask-folded" showTestId="thread-ask-show" onShow={fold.show} lead="Waits on you" className="org-alert-folded"
        words={<span className={FOLD_WORDS}>{orgDisplayTitle(task)}<span aria-hidden="true">{' · '}</span><AgentText compact inline {...taskTextSource(task, 'needs')} text={words} shortLinks /></span>} />
    );
  }
  const close = <NoticeClose onClose={onClose ?? fold.fold} label={FOLD_LABEL} testId="thread-ask-close" className={`thread-ask-card-close${light && onClose ? ' is-inside' : ''}`} />;
  // One element in both forms (its key): the thread is answered a commit before the status says so, and a head mounted anew beside
  // the card that fades waits unseen (leave-motion.ts holdBeside), its line of room gone under the card.
  const headLine = head ? <div key="head" className="ask-card-title thread-ask-card-head">{head}</div> : null;
  // Not read yet, unreadable, or none of its threads waits now: one line of the thread's words.
  if (!t) {
    // Only its own thread's Needs you (askThreadOf) comes here: a held ask returned above.
    return (
      <div ref={rootRef} className="thread-ask-card is-line has-close" data-testid="thread-ask-card" {...data} data-loading={all ? undefined : 'true'}>
        {close}
        {headLine}
        <AgentText compact inline {...taskTextSource(task, 'needs')} text={ref.ask} shortLinks testId="thread-ask-line" />
      </div>
    );
  }
  // His answer counts as given on the click; a send that did not go brings the row back.
  const answered = onAnswer ?? ((id: string): AnswerSettle => {
    const undo = store ? predictAnswered(store.predictStatus, id, answeredHoldOf(task)) : () => {};
    return (failure) => { if (failure) undo(); };
  });
  // A held ask answered on its thread's card is marked answered in the task's own block too
  // (ask-pages.ts markAskAnswered): the thread stops holding it with his words, and the row would
  // draw the item again, open, until the task's turn moves its status.
  const answeredHeld = (id: string, said?: string): AnswerSettle => {
    const items = task.user_status?.actions ?? [];
    const item = items.find((i) => i.id === id);
    const unmark = item ? markAskAnswered(task.id, item, items, said) : () => {};
    const settle = answered(task.id);
    return (failure) => { if (failure) unmark(); else if (above) held?.went(); settle(failure); };
  };
  // Asked no more: the answer goes by itself to the question it is for (sessions/hold-box.ts), and what the task asks now waits on.
  const wentAlone = (): AnswerSettle => (failure) => { if (!failure) held?.went(); };
  // `seen`: his choice or reply here names every entry the card drew at his press (thread-follow-up-send.ts OnFollowUp).
  const followUp = sessionId ? async (threadId: string, text: string, images?: ImageAttachment[], box?: ThreadBox, _took?: (messageId: string) => void, seen?: readonly AckSeen[], press?: PressRef): Promise<boolean> => {
    // The task asks something else since: his words say which question they are for, and answer no other, as they do under the new one's card (actions/ask-words.tsx).
    if (held && !(task.user_status?.actions ?? []).some((i) => questionOf(i) === questionOf(held.it))) {
      const had: PressRef = { ...press, ask: questionOf(held.it) };
      const ok = await send(sessionId, answerMessage(undefined, held.ask, { words: text }), images, { threadPress: had }).catch(() => false);
      if (ok) held.went();
      return ok;
    }
    const settle = answered(task.id);
    const ok = await threadFollowUp(send, sessionId)(threadId, text, images, box, undefined, seen, press).catch(() => false);
    if (ok && above) held?.went();
    settle(ok ? undefined : { message: 'Not sent. Try again.' });
    return ok;
  } : null;
  // Above a chat (its × folds the strip) it is the top's card: fitted in the same room by the same rule (SessionActionStrip useTopRoom).
  const lightAbove = light && above;
  // What it asks him besides, in the rows a low window leaves out: said by the bar that window draws.
  const left = above ? leftWith(t, task.user_status?.actions) : [], others = above ? besideBox(t, true).length + left.length : 0, hangs = !!bar && barStays && !stood.current, barred = (!!bar && !hangs) || others > 0;
  const asking = `${t.id}|${words}`, whole = above && wholeAsk === asking;
  return (
    <div ref={rootRef} className={`thread-ask-card has-close${above ? ' top-thread' : ''}${barred ? ' has-strip-bar' : ''}`} data-testid="thread-ask-card" {...(above ? { 'data-form': 'card' } : {})} {...(whole ? { 'data-ask-whole': '' } : {})} {...data}>
      {close}
      {/* Drawn where the room holds its question to a few lines (top-thread.css): with Threads off there is no Threads view to read it whole in. */}
      {above && <DisclosureButton expanded={whole} className="thread-ask-card-whole" data-testid="thread-ask-whole" onClick={() => setWholeAsk(whole ? null : asking)}>{whole ? 'Show less' : 'Show all'}</DisclosureButton>}
      {hangs || (moreLate && !barred) ? (
        <div className="top-thread-came"><div className="top-came-line">
          {hangs ? bar : <WaitsKey words={waitsWords(more)} testId="thread-ask-card-more" title="Open its threads" onShow={() => openThread(task.id)} />}
        </div></div>
      ) : null}
      {barred ? <div className="top-thread-bar is-strip-bar">{hangs ? null : bar}{others > 0 && <WaitsKey words={waitsWords(others, !!bar)} testId="top-thread-more-asked" className="is-asked-key" title={left.length ? `${left.join('; ')}: open its thread whole` : 'Another decision on this card waits on you: open its thread whole'} onShow={() => openThread(task.id, t.id, undefined, { beside: true })} />}</div> : null}
      {headLine}
      {/* The same folds as the card of a chat with Threads (a long answer opens in the block of its words), and its form: the list's own, a Request with
          its keys pinned under it, has no room there (2026-12-29: its choices and field were not drawn, or lay over the chat). The lighter one pins none. */}
      <CardTextFolds.Provider value={above}><KeysBelowPlace.Provider value={!above || light}>
      <ul className={`org-thread-list${above ? ' top-thread-list' : ''}`} {...COVER_LIST_PROPS}>
        <ThreadItem t={t} all={all ?? []} shared={shared} tasks={tasks} state={threads} onFollowUp={followUp}
          name={orgDisplayTitle(task)} now={now} snoozed={snoozedNow(t, now)} owner={task} foldable={false} stands={above} {...(lightAbove ? { compact: { onShowAll: () => openThread(task.id, t.id), keysBelow: true } } : {})}
          {...(held ? { askSlot: { onAnswer: alone ? wentAlone : answeredHeld, ...(alone ? { alone } : {}), ...(tools ? { tools } : {}) } } : {})} />
      </ul>
      </KeysBelowPlace.Provider></CardTextFolds.Provider>
      {more > 0 && !moreLate && (
        <button type="button" className="btn btn-link btn-sm thread-ask-card-more" data-testid="thread-ask-card-more" {...STAY_LIVE}
          onClick={() => openThread(task.id)}>
          {more} more {more === 1 ? 'thread waits' : 'threads wait'} on you here
        </button>
      )}
      {above && <TopOver t={t} />}
    </div>
  );
}
