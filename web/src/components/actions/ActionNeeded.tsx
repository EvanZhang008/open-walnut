/**
 * Action needed on a task's row: the user answers, decides or snoozes right there, without opening
 * the task. One block under the row, one line per thing the task
 * asks of the user (user_status.actions, core/action-needed.ts): what it asks, a line of why, a box
 * to type the answer in (always shown), its buttons and its own Snooze.
 *
 * Every answer is the one that thing already has, never a new one: an approval's Approve / Deny
 * (ApprovalButtons), a session prompt's own controls
 * (KanbanCardPrompt), a letter's actions, a Board choice, or the ask's form sent to its session
 * (OrgInlineAnswer, the Org page's). ANSWERS below names the surface of each kind;
 * tests/core/action-needed-ratchet.test.ts fails on a kind with none.
 *
 * One ask at a time (ask-pages.ts): each ask is its own page, with its own words, options and box, and "‹ 1/3 ›" pages
 * through them. An answered page stays, marked with what was said, and opens again with the reason
 * when the server says no; a snoozed page greys out with its time and an Unsnooze, and comes back
 * by itself then. Its × never answers: on a row it folds the ask on show to one line that says it
 * waits, with Show, kept per item (AskFold.tsx); in the strip it folds the strip (onHide).
 *
 * The same block is drawn in two places, from the one list, so an item answered or snoozed in one
 * goes from both: a task's row, and the strip under a session's
 * title bar (`variant="strip"`, experiment action_needed_everywhere), so an opened session still
 * shows what it needs.
 */
import { memo, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMinuteValue } from '@/utils/minute-clock';
import type { Task } from '@open-walnut/core';
import { ACTION_KIND_LABELS, withoutLeftToo, type ActionItem, type ActionKind } from '@open-walnut/user-status';
import { apiPut } from '@/api/client';
import { ApprovalButtons, settledWord } from '@/components/approvals/ApprovalPrompts';
import { openApproval, useApproval, useApprovals } from '@/components/approvals/approvals-store';
import { approvalAskWords } from '@/components/approvals/approval-context';
import type { Approval } from '@/api/approvals';
import { ApprovalReply, OrgInlineAnswer, type AnswerFailure, type AnswerSettle } from '@/components/org/OrgInlineAnswer';
import { endsInWords } from '@/components/org/org-ask-form';
import { resolveTaskSessionId } from '@/utils/session-status';
import { AgentText } from '@/components/common/AgentText';
import { taskTextSource } from '@/utils/agent-text-source';
import { keepKeysInside } from '@/utils/keep-keys-inside';
import type { OrgAlertView } from '@/components/org/org-channels-model';
import { SnoozeDateFlyout, SnoozeFlyout } from '@/components/tasks/SnoozeChoices';
import { snoozeUntilText } from '@/components/tasks/quick-sort-model';
import { log } from '@/utils/log';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { AskCardFrame, LeftToo } from './AskCard';
import { AskFoldLine, FOLD_WORDS, asksNothingNew, foldIds, useAskFold } from './AskFold';
import { AskPager, usePageGestures } from './AskPager';
import { WaitsKey, waitsWords } from '@/components/org/WaitsKey';
import { AckedWord } from '@/components/org/decision-ack-key';
import { NO_LONGER_ASKED } from '@/components/org/decision-ended';
import { isDecisionAck } from '../../../../src/core/org/decision-ack';
import { questionOf, anyOpen, openPageFrom, movesOn, standOn, standsNoMore, useAskPages, type AnsweredAsk } from './ask-pages';
import { WordsLeft, useAskedOf, useWordsLeft } from './ask-words';
import { isOnCard, useLeftCard } from '@/components/org/on-card';
import { AskedContext, AskedNoMore } from '@/components/org/card-field-slot';
import { useJustCame } from '@/components/org/just-came';
import './action-needed.css';
import { MenuCaret } from '@/components/controls';
import { ICON_ARROW_DOWN, ICON_CHECK } from '@/components/common/Icons';

/** How each kind is answered on a row: the surface it reuses (the ratchet reads this). */
export const ANSWERS: Record<ActionKind, 'approval' | 'prompt' | 'letter' | 'choice' | 'ask'> = {
  approval: 'approval', question: 'prompt', permission: 'prompt', letter: 'letter', choice: 'choice', ask: 'ask',
};

/** The Org page's alert shape for one item, so OrgInlineAnswer answers that item and no other. */
export function alertOfItem(task: Pick<Task, 'id' | 'title' | 'user_status'>, item: ActionItem): OrgAlertView {
  const base = { taskId: task.id, title: task.title, itemId: item.id, ask: item.summary };
  if (item.kind === 'question' || item.kind === 'permission') return { ...base, kind: item.kind, tool: item.kind === 'question' ? 'AskUserQuestion' : undefined };
  const source = item.kind === 'letter' ? 'letter' : item.kind === 'choice' ? 'choice' : 'session';
  return { ...base, kind: 'needs', source, ...(item.form ? { form: item.form } : {}), ...(item.hold ? { hold: item.hold } : {}) };
}

function snoozeItem(taskId: string, itemId: string, until: string | null): Promise<unknown> {
  return apiPut(`/api/v1/tasks/${encodeURIComponent(taskId)}/actions/${encodeURIComponent(itemId)}/snooze`, { until });
}

/** Snooze (a menu key): the presets ("In 1 hour" first), then a date and time of the user's own. */
function SnoozeButton({ label, onPick }: { label: string; onPick: (until: string) => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<null | 'presets' | 'date'>(null);
  // One open menu at a time: a press outside it or Escape closes it (web/src/AGENTS.md, Menus & overlays).
  useOverlayLayer({
    open: menu !== null, refs: [btn], exemptSelectors: ['.task-kebab-project-flyout'], trapFocus: false,
    onClose: (reason) => { setMenu(null); if (reason === 'escape') btn.current?.focus({ preventScroll: true }); },
  });
  // The flyouts hang from the button and follow it as the page moves (no point read off its box).
  return (
    <>
      <button ref={btn} type="button" className="btn btn-sm action-needed-snooze" data-testid="action-snooze"
        aria-haspopup="dialog" aria-expanded={menu !== null} aria-label={`Snooze this ${label.toLowerCase()}`}
        onClick={() => setMenu(menu ? null : 'presets')}>Snooze <MenuCaret /></button>
      {menu === 'presets' && (
        <SnoozeFlyout soon anchorRef={btn} onSnooze={onPick} onPickDate={() => setMenu('date')} onClose={() => setMenu((m) => (m === 'presets' ? null : m))} />
      )}
      {menu === 'date' && (
        <SnoozeDateFlyout anchorRef={btn} onPick={(d) => { if (d) onPick(d.includes('T') ? new Date(d).toISOString() : new Date(`${d}T09:00:00`).toISOString()); }} onClose={() => setMenu(null)} />
      )}
    </>
  );
}

function ApprovalAnswer({ item, task, onDone }: { item: ActionItem; task: Task; onDone?: (said: string) => void }) {
  const s = useApprovals();
  // A decided approval leaves `items` for `done` (approvals-store.ts settle): read both, or the
  // decision is never seen here and its page goes unmarked with the next status push.
  const a = s.items.get(item.id) ?? s.done[item.id];
  // Approved or denied while shown here: its page stays, marked with that word.
  const was = useRef(a?.status);
  useEffect(() => {
    const now = a?.status;
    if (was.current === 'pending' && (now === 'approved' || now === 'denied')) onDone?.(settledWord(a!));
    was.current = now;
  }, [a, onDone]);
  const words = <ApprovalReply sessionId={item.sessionId ?? resolveTaskSessionId(task)} summary={item.summary} />;
  // The store has not read it yet (or it just ended): its dialog has it.
  if (!a || a.status !== 'pending') {
    return (<>
      <button type="button" className="btn btn-sm" data-testid="action-approval-open" onClick={() => openApproval(item.id)}>Open</button>
      {words}
    </>);
  }
  return (
    <div className="action-needed-approval" data-testid="action-approval">
      <ApprovalButtons a={a} s={s} />
      <button type="button" className="btn btn-sm action-needed-details" data-testid="action-approval-details" onClick={() => openApproval(item.id)}>Details</button>
      {words}
    </div>
  );
}

/** Scroll this session's own prompt card into view: the strip points at it, never answers it twice.
 *  False when the chat has not drawn that card (still loading, or out of its window). */
function showPromptBelow(from: HTMLElement | null): boolean {
  const card = from?.closest('.session-panel')?.querySelector<HTMLElement>('[data-prompt-pending="true"]');
  card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  return !!card;
}

const settled: AnswerSettle = () => {};

/** An ask card's parts, for a place that draws them in its own frame (a thread card's decision box: org/thread-card-decision.tsx). */
export interface AskCardParts {
  question?: ReactNode; detail?: ReactNode; status: ReactNode; controls: ReactNode; tools?: ReactNode;
  /** Said after the status, only while it waits for him: a place that keeps an answered one drawn (org/thread-decided.ts) leaves it out. */
  whileWaits?: ReactNode;
  data: Record<`data-${string}`, string | undefined>;
  /** Its answer ends in a field, which says the stay's word once he answered (org/stay-said.tsx HeldField). */
  stayInField?: boolean;
  /** Snoozed now (its page greys out with its time and an Unsnooze). */
  snoozed: boolean;
}

export interface AskCardProps {
  task: Task; item: ActionItem; onAnswer?: (id: string, said?: string, drewTo?: string, pressed?: boolean) => AnswerSettle; failure?: AnswerFailure;
  /** Answered from here: its words stay, its answer is the line that says what was said. */
  answered?: AnsweredAsk;
  /** The block's "‹ 1/3 ›", beside Snooze. */
  pager?: ReactNode;
  /** The list's own tools, left of the pager and Snooze (the lead's Tasks page: Quote). */
  tools?: ReactNode;
  /** The card's × (AskCardFrame): it folds the card to one line where it is, never answers it. */
  onClose?: () => void;
  closeLabel?: string;
  closeTestId?: string;
  /** Its own card is in the chat below (a session's strip, its own live prompt): point at it. */
  below?: boolean;
  /** Drawn on the card of the thread that holds this ask (core/org/thread-report-ask.ts): the answer is filed under it, and says how far that card went for him (words-begun.ts hadTo). */
  thread?: Parameters<typeof OrgInlineAnswer>[0]['thread'];
  /** The card around it greys at his answer and has the Undo of his Acknowledge (CardLeave.greys). */
  greys?: boolean;
  /** The card around it says the question already (its thread's title): only its detail here. */
  questionAbove?: boolean;
  /**
   * The decision's background in place of the item's own detail, said once (a thread card holding
   * the ask: org/thread-decision-words.ts). `null`: the card says it elsewhere, so none here.
   */
  background?: string | null;
}

/**
 * The parts of an ask card and the state they keep (its snooze, its note, its approval's words), for
 * AskCard and for a place that draws them in its own frame. `null` asks nothing: the hooks still run
 * and nothing is drawn, so a place that holds an ask only at times (a thread card: org/thread-card-decision.tsx)
 * draws the same tree with it and without it (2026-12-17: the card drew its boxes inside AskCard while
 * the task's ask was in and beside it once the ask was a step behind, so a change of the task's state
 * mounted every box field anew and the field he typed in lost his focus).
 */
export function useAskCardParts(props: AskCardProps | null): AskCardParts | null {
  // A snooze written here reads at once, until the server's value moves (here, or from another
  // place showing the same item): then the server's wins.
  const [snoozing, setSnoozing] = useState<{ until: string | null; from: string | null } | null>(null);
  const [note, setNote] = useState('');
  // Its card is not in the chat: the strip answers it after all (one answer still, the card's twin).
  const [answerHere, setAnswerHere] = useState(false);
  // An answered page keeps the words it showed once the store lets its approval go.
  const [seen, setSeen] = useState<{ id: string; a: Approval } | null>(null);
  const on = !!props;
  // Nothing asked here now: what was kept for the last ask goes, so the next one starts clean.
  useEffect(() => { if (!on) { setSnoozing(null); setNote(''); setAnswerHere(false); setSeen(null); } }, [on]);
  const server = props?.item.snoozedUntil ?? null;
  // Once the server's value moved, it holds from then on (a later move back, an unsnooze made in
  // another place, must not bring this place's own write back).
  useEffect(() => { setSnoozing((s) => (s && s.from !== server ? null : s)); }, [server]);
  const own = snoozing && snoozing.from === server ? snoozing.until : server;
  // On the minute clock: a snooze ends by itself, with no new read of the item.
  const until = useMinuteValue((now) => (own && Date.parse(own) > now ? own : null), on);
  // An approval says what its dialog leads with, whole, beside its Approve, with no need to open
  // its details: Walnut's summary, from the store's live copy, the moment it is written.
  // Read, and subscribed to, only while it asks an approval: an ask of another kind, or no ask (a
  // thread card's boxes alone), is never redrawn by the approvals store.
  const live = useApproval(props?.item.kind === 'approval' ? props.item.id : null);
  const itemId = props?.item.id;
  useEffect(() => { if (live && itemId) setSeen((s) => (s?.a === live ? s : { id: itemId, a: live })); }, [live, itemId]);
  if (!props) return null;
  const { task, item: given, onAnswer = () => settled, failure, below, thread, greys, questionAbove, background, answered: mark, pager, tools } = props;
  // Asked no more, and still before him (ask-pages.ts): its words name it, or they would be read as his answer to the one the task asks now (sessions/hold-box.ts).
  const over = !!mark?.over, answered = over ? undefined : mark, item = over && !given.hold ? { ...given, hold: questionOf(given) } : given;
  const label = ACTION_KIND_LABELS[item.kind];
  const words = item.kind === 'approval'
    ? approvalAskWords(live ?? (seen?.id === item.id ? seen.a : undefined), item)
    : { question: item.summary, detail: withoutLeftToo(background === undefined ? item.detail : background ?? undefined) };
  const write = (next: string | null) => {
    setSnoozing({ until: next, from: server });
    setNote('');
    snoozeItem(task.id, item.id, next).then(() => {
      log.info('action-needed', next ? 'item snoozed' : 'item unsnoozed', { taskId: task.id, itemId: item.id, kind: item.kind, until: next ?? '' });
    }, (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      log.warn('action-needed', 'item snooze failed', { taskId: task.id, itemId: item.id, error: message });
      setSnoozing(null);
      setNote(`${next ? 'Snooze' : 'Unsnooze'} failed: ${message}`);
    });
  };
  let answer: ReactNode = null;
  const snooze = answered ? null : over ? <span inert><SnoozeButton label={label} onPick={write} /></span> : until
    ? <button type="button" className="btn btn-sm action-needed-snooze" data-testid="action-unsnooze" onClick={() => write(null)}>Unsnooze</button>
    : <SnoozeButton label={label} onPick={write} />;
  if (answered) {
    answer = (
      <div className="ask-card-answered" role="status" tabIndex={-1} data-testid="action-answered">
        <span className="ask-card-answered-mark wn-text-icon" aria-hidden="true">{ICON_CHECK}</span>
        {isDecisionAck(answered.said) ? <AckedWord id={item.id} /> : answered.said ? <>Answered: <span className="ask-card-answered-said">{answered.said}</span></> : 'Answered'}
      </div>
    );
  } else if (!until && below && !answerHere) {
    answer = (
      <button type="button" className="btn btn-sm action-needed-below" data-testid="action-answer-below"
        onClick={(e) => { if (!showPromptBelow(e.currentTarget)) setAnswerHere(true); }}>Answer below <span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_DOWN}</span></button>
    );
  } else if (!until) {
    answer = ANSWERS[item.kind] === 'approval' ? <ApprovalAnswer item={item} task={task} onDone={(said) => { onAnswer(item.id, said); }} /> : (
      <OrgInlineAnswer alert={alertOfItem(task, item)} task={task} summary={item.summary} onAnswer={(_task, said, drewTo, pressed) => onAnswer(item.id, said, drewTo, pressed)} failure={failure} {...(item.sessionId ? { sessionId: item.sessionId } : {})} {...(thread ? { thread } : {})} {...(greys ? { greys } : {})} />
    );
  }
  // One tree, over or not: his field, his caret and a recording in it live through it.
  if (!answered) answer = <NoMore on={over}>{ANSWERS[item.kind] === 'prompt' || ANSWERS[item.kind] === 'approval' ? <div className="ask-card-keys" inert={over}>{answer}</div> : answer}</NoMore>;
  // A live prompt's own card says its question: the card would say it twice.
  const says = !!answered || !!until || (below && !answerHere) || ANSWERS[item.kind] !== 'prompt';
  const source = taskTextSource(task, 'needs');
  const p: AskCardParts = {
    data: { 'data-kind': item.kind, 'data-item-id': item.id, 'data-answered': answered ? 'true' : undefined },
    question: says && !questionAbove ? <AgentText compact inline {...source} text={words.question} shortLinks testId="action-summary" /> : undefined,
    // The decision's own description from its thread is the node's reply, drawn whole as a chat message and a box's answer draw it.
    detail: says && words.detail ? (background ? <AgentText compact pictures {...source} text={words.detail} shortLinks testId="action-detail" /> : <AgentText compact inline {...source} text={words.detail} shortLinks testId="action-detail" />) : undefined,
    status: <>
      {until ? (
        <div className="ask-card-status" data-testid="action-snoozed-until">
          Snoozed until {snoozeUntilText(until)}{item.blocking ? ' · its session waits on it' : ''}
        </div>
      ) : null}
      {note ? <div className="org-answer-error" role="alert" data-testid="action-snooze-note">{note}</div> : null}
    </>,
    ...(item.also?.length && !answered ? { whileWaits: <LeftToo also={item.also} /> } : {}),
    controls: answer,
    stayInField: ANSWERS[item.kind] !== 'approval' && endsInWords(alertOfItem(task, item)),
    tools: snooze || pager || tools ? <>{tools}{pager}{snooze}</> : undefined,
    snoozed: !!until,
  };
  return p;
}

/** What is in it answers nothing while `on`, or while the card around it says so (a thread's decision, thread-decision-box.tsx). */
function NoMore({ on, children }: { on: boolean; children: ReactNode }) {
  const around = useContext(AskedNoMore);
  return <AskedNoMore.Provider value={on || around}>{children}</AskedNoMore.Provider>;
}

/** One thing a task asks of the user, as the one ask card (AskCard.tsx): what it asks, a line of
 *  why, the box to type in and its buttons, Snooze last. `onAnswer` marks it answered the moment an
 *  answer goes (the block's own pages); alone it waits for the status to drop it. */
export const AskCard = memo(function AskCard(props: AskCardProps) {
  const p = useAskCardParts(props)!;
  const { answered, onClose, closeLabel, closeTestId } = props;
  return (
    <AskCardFrame
      testId="action-item"
      className={`action-needed-item${answered?.over ? ' is-over' : answered ? ' is-answered' : p.snoozed ? ' is-snoozed' : ''}`}
      data={p.data} question={p.question} detail={p.detail} status={<>{p.status}{p.whileWaits}</>} answer={p.controls} tools={p.tools}
      {...(onClose ? { onClose, closeLabel, closeTestId } : {})}
    />
  );
});

/** The block under a row; nothing when the task asks nothing. `variant`: 'row' (a task row, whose
 *  click opens the task: a click inside never reaches it), 'card' (a Threads card) or 'strip' (under
 *  a session's title bar, where that session's own live prompt points at its card below). Every
 *  variant shows one ask at a time, the same pages. */
export const ActionNeeded = memo(function ActionNeeded({ task, variant = 'row', sessionId, accepts, onHide, beside }: {
  task: Task; variant?: 'row' | 'strip' | 'card'; sessionId?: string;
  /** The strip only: its card's ×, which folds it to one line above the chat, because a tall
   *  question card can cover much of a small screen. */
  onHide?: () => void;
  /** Only the task's items this place shows (the strip above a top thread leaves out the ones that
   *  are threads); answered pages kept from another place obey it too. */
  accepts?: (item: ActionItem) => boolean;
  /** What else waits on him in the place around it, which is not in sight while this card stands: how many, and his press to it. */
  beside?: { count: number; title: string; onShow: () => void };
}) {
  const block = useRef({}).current, all = task.user_status?.actions ?? [], book = useAskPages(task.id, all, accepts, block);
  const [failures, setFailures] = useState<Record<string, AnswerFailure>>({});
  // The focus never falls out of the block with a card that goes (a page turned, an answer that
  // turns its button into the "Answered" line, a page the status dropped): it lands on an arrow,
  // the one that was pressed when there is one.
  const refocus = useRef<'prev' | 'next' | null>(null);
  const focusInside = useRef(false);
  const holder = useRef<HTMLDivElement>(null);
  const onAnswer = useLeanCallback((id: string, said?: string): AnswerSettle => {
    const item = book.pages.find((p) => p.id === id);
    // Its button or box goes with the answer: the focus moves on to an arrow, if it was here.
    if (holder.current?.contains(document.activeElement)) refocus.current = 'next';
    if (item) book.answer(item, said);
    setFailures((f) => { const { [id]: _gone, ...rest } = f; return rest; });
    return (failure) => {
      if (!failure) return;
      book.reopen(id);
      if (!failure.undone) setFailures((f) => ({ ...f, [id]: failure }));
    };
  }, []);
  const { pages, index } = book;
  const count = pages.length;
  const shown = pages[index];
  const words = useWordsLeft(holder, task.id, task.user_status?.actions ?? [], shown), asked = useAskedOf(task.id, shown);
  const go = (delta: number, from?: 'prev' | 'next') => { if (book.go(delta) && from) refocus.current = from; };
  const gestures = usePageGestures(count, (delta) => go(delta, delta < 0 ? 'prev' : 'next'));
  useLayoutEffect(() => {
    const from = refocus.current;
    refocus.current = null;
    const el = holder.current;
    if (!el) return;
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected;
    if (!from && !(focusInside.current && lost)) return;
    const want = (from ? el.querySelector<HTMLElement>(`[data-testid="action-page-${from}"]:not(:disabled)`) : null)
      ?? el.querySelector<HTMLElement>('.ask-pager-btn:not(:disabled)')
      ?? el.querySelector<HTMLElement>('[data-testid="action-answered"]')
      ?? el.querySelector<HTMLElement>('button:not(:disabled), textarea');
    want?.focus({ preventScroll: true });
  });
  const strip = variant === 'strip';
  // On a row the × folds the task's asks to one line, kept per task while it asks nothing new
  // (AskFold.tsx): paging from the line stays folded, a new ask opens it. The strip's × folds the
  // whole strip instead (onHide, SessionActionStrip.tsx).
  const fold = useAskFold('action-asks', strip ? '' : task.id, foldIds(pages.filter((p) => !book.answered[p.id]).map((p) => p.id)), asksNothingNew);
  const card = () => holder.current?.closest('.session-top') ?? holder.current?.parentElement, onIt = useLeanCallback((since?: number) => isOnCard(card(), since), []);
  const overNow = !!shown && !!book.answered[shown.id]?.over, open = anyOpen(pages, book.answered);
  const drawn = task.phase !== 'COMPLETE' && (open || overNow);
  // What he looks at stays till he moves on (ask-pages.ts).
  const stands = drawn && !fold.folded && !!shown && !shown.snoozedUntil && !book.answered[shown.id];
  useLayoutEffect(() => { if (stands) standOn(task.id, block, shown!, all, onIt); else if (!drawn || fold.folded) standsNoMore(task.id, block); });
  useLayoutEffect(() => () => standsNoMore(task.id, block), [task.id, block]);
  useJustCame(`${strip ? 'top' : 'row'}:${task.id}`, stands ? `${questionOf(shown!)} ${(shown!.options ?? []).map((o) => o.label).join(' ')}` : '', () => holder.current);
  // He left the card: what waits comes forward.
  const before = overNow || (stands && index > 0 && !book.chose), heldBack = drawn && !fold.folded && (before || (!!beside && !book.answered[shown!.id]));
  useLeftCard(before, card, (since) => movesOn(task.id, questionOf(shown!), since));
  // While it holds something back its rows stay as they stood: what came is said at its edge (below), never by a line or a key in it.
  const paged = useRef(false);
  useLayoutEffect(() => { if (!heldBack) paged.current = count > 1; });
  if (!drawn) return null;
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const item = shown!;
  // A send that failed on a page he left: the place says so until he goes back to it.
  const unsent = pages.filter((p) => p.id !== item.id && failures[p.id] && !book.answered[p.id]).length;
  // On a page answered here the others that wait on him are said in words, one press away.
  const awake = (p: ActionItem): boolean => !p.snoozedUntil;
  const onward = book.answered[item.id] && !overNow ? pages[openPageFrom(pages, book.answered, index, awake)] : undefined;
  const waiting = onward ? {
    count: pages.filter((p) => !book.answered[p.id] && awake(p)).length + (beside?.count ?? 0), title: onward.summary,
    onShow: () => { refocus.current = 'next'; book.show(onward.id); },
  } : undefined;
  const others = heldBack ? pages.filter((p) => p.id !== item.id && !book.answered[p.id] && awake(p)) : [], more = others.length + (beside?.count ?? 0);
  const edge = heldBack && (overNow || more > 0) ? (
    <div className="top-thread-came"><div className="top-came-line">
      {overNow && <span role="status" data-testid="action-over">{NO_LONGER_ASKED}</span>}
      {more > 0 && <WaitsKey words={waitsWords(more)} title={others[0]?.summary ?? beside!.title} testId="action-page-waits"
        onShow={() => { refocus.current = 'next'; if (before) movesOn(task.id, questionOf(item)); if (!before || !others.length) beside?.onShow(); }} />}
    </div></div>
  ) : null, top = strip ? holder.current?.closest('.session-top:not(:has(> .top-thread))') : null;
  const pager = (heldBack ? paged.current : count > 1) || waiting ? <AskPager index={index} count={count} unsent={unsent} {...(waiting ? { waiting } : {})} onGo={go} /> : undefined;
  return (
    // On a row a click, a key or a drag inside answers here: it never opens or drags the row.
    // Escape still goes on, to the file viewer a path in its words opened (keepKeysInside).
    <div className={`action-needed${strip ? ' is-strip' : ''}${count > 1 ? ' is-paged' : ''}`} data-testid={strip ? 'session-action-needed' : 'action-needed'} data-action-task={task.id}
      data-pages={count} data-page={index + 1}
      {...(variant === 'row' ? { onClick: stop, onKeyDown: keepKeysInside, onPointerDown: stop } : {})}>
      {/* Its card says what it is; the words stay for a screen reader, with the page it is on. */}
      <div className="action-needed-title" aria-live="polite" data-testid="action-needed-place">
        {count > 1 ? `Decision ${index + 1} of ${count}${unsent ? `, ${unsent} not sent` : ''}` : 'Action needed'}
      </div>
      <div ref={holder} className="ask-pages" data-testid="action-pages" {...gestures}
        onFocus={() => { focusInside.current = true; }}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) focusInside.current = false; }}>
        {fold.folded ? (
          // The page it is on: one answered here reads so, never "Waits on you".
          <AskFoldLine testId="action-fold-line" showTestId="action-fold-show" onShow={fold.show} extra={pager}
            {...(book.answered[item.id] ? { lead: 'Answered', mark: <i className="top-thread-dot" aria-hidden="true" /> } : { lead: 'Waits on you' })}
            words={<AgentText compact inline {...taskTextSource(task, 'needs')} className={FOLD_WORDS} text={item.summary} shortLinks testId="action-fold-title" />} />
        ) : (
          <AskedContext.Provider value={asked}><AskCard key={questionOf(item)} task={task} item={item} onAnswer={onAnswer} failure={failures[item.id]} pager={pager}
            {...(strip
              ? onHide ? { onClose: onHide, closeLabel: 'Fold it to one line above the chat', closeTestId: 'action-strip-hide' } : {}
              : { onClose: fold.fold, closeLabel: 'Fold it to one line: it still waits on you', closeTestId: 'action-item-close' })}
            {...(book.answered[item.id] ? { answered: book.answered[item.id] } : {})}
            below={strip && !!sessionId && item.sessionId === sessionId && ANSWERS[item.kind] === 'prompt'} /></AskedContext.Provider>
        )}
        {!fold.folded && <WordsLeft task={task} sessionId={sessionId} {...words} />}
      </div>
      {/* The strip above a chat scrolls inside itself: there it hangs on the room around it, in sight wherever that is scrolled to. Over a thread's card it stays in its own end. */}
      {edge && (top ? createPortal(edge, top) : edge)}
    </div>
  );
});
