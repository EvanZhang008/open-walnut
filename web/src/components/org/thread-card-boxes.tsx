/**
 * A thread card's body as a stack of boxes (experiment threads_card_boxes; 2026-12-05, the user's
 * pick of option 1: "different parts must be different cards, boxed, inside the same thread"; "every
 * follow-up has a question I asked and its answer, that is all"). The one body every surface draws
 * with the switch on: the node's own cards (OrgThreads.tsx ThreadCard: the Threads pane, Threads
 * only, a lead's Threads, a task row's card, the card above a chat) and a thread of a task below
 * (PoppedThreadCard.tsx). Which boxes is thread-card-boxes-model.ts.
 *
 * On a light grey ground, oldest first, one box per follow-up of his: his words as the chat's own
 * grey bubble on the right (a click shows that message in the chat, thread-chat-jump.ts), the answer
 * whole under it in the reply box (rich text as the chat draws it), its time, and at the bottom right
 * its own Acknowledge (a real answer he has not acknowledged) and its "..." menu (Show in chat, Split
 * out). No number, no "You asked", no "Follow up" tag, no "Still waiting" row, nothing folded and
 * nothing scrolling inside. Under the boxes one "Earlier · N" row opens the boxes he acknowledged,
 * white, with their menu and no Acknowledge; opening it marks nothing read.
 *
 * Each box carries what the close motion reads (leave-motion-parts.ts ENTRY_ROWS: `data-entry` and
 * `data-ack-id`, the id its Acknowledge sends), so a box he acknowledges leaves as a card does.
 * Holding words for him are marked seen once the box was on his screen long enough to read them
 * (useSeenOnScreen): the same write as their Acknowledge, which they no longer have.
 * The words being written (threads_card_stream, `live`) go in the answer slot of the box of the
 * message they answer, else in a box of their own at the end.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import { readMsFor, type CardView } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { AgentText } from '@/components/common/AgentText';
import { fullTime } from '@/utils/time';
import type { CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import { ThreadReplyDescription } from './thread-reply-card';
import { Words, clock } from './thread-card-text';
import { fromLabel, sourceOf } from './thread-reply-entries';
import { HandedTo } from './thread-handed-to';
import { threadAnswerSource, threadOpenerSource, threadSummarySource } from './thread-text-source';
import { CardBoxMenu } from './thread-card-box-menu';
import { showInChat } from './thread-chat-jump';
import { installHoverTip } from '@/components/common/hover-tip';
import { boxesOfCard, liveBoxOf, type CardBox } from './thread-card-boxes-model';
import '@/styles/thread-card-boxes.css';

type Box = CardBox<OrgThreadMessage>;

/** The words a session writes for the thread now (threads_card_stream): `answers`, his message they answer when known. */
export interface BoxLive { words: string; writing: boolean; sid?: string; answers?: string | null }

/** Writes already sent this page, so two surfaces of one card (the pane and the top) write once. */
const seenSent = new Set<string>();

/**
 * Once `ref` has been at least half on screen (or filled half the window), with the tab visible and
 * the window focused, for `ms` without a break, `onSeen` runs, once per mount. A break restarts the clock.
 */
export function useSeenOnScreen(ref: RefObject<HTMLElement | null>, enabled: boolean, ms: number, onSeen: () => void): void {
  const fn = useRef(onSeen);
  fn.current = onSeen;
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof IntersectionObserver === 'undefined') return;
    let inView = false;
    let timer = 0;
    let done = false;
    const ready = () => inView && document.visibilityState === 'visible' && (typeof document.hasFocus !== 'function' || document.hasFocus());
    const check = () => {
      if (done) return;
      if (!ready()) { if (timer) { window.clearTimeout(timer); timer = 0; } return; }
      if (timer) return;
      timer = window.setTimeout(() => { timer = 0; if (!ready()) return; done = true; fn.current(); }, ms);
    };
    const io = new IntersectionObserver((es) => {
      const e = es[es.length - 1];
      inView = !!e && e.isIntersecting && (e.intersectionRatio >= 0.5 || e.intersectionRect.height >= window.innerHeight / 2);
      check();
    }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
    io.observe(el);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('blur', check);
    return () => {
      io.disconnect();
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('blur', check);
    };
  }, [ref, enabled, ms]);
}

/** His words, as the chat's own bubble; a click shows that message in the chat. */
function Bubble({ m, onShow }: { m: OrgThreadMessage; onShow: (m: OrgThreadMessage) => void }) {
  const show = () => {
    // A selection made in the bubble is his, not a click on it.
    if ((window.getSelection?.()?.toString() ?? '').trim()) return;
    onShow(m);
  };
  return (
    <div className="org-thread-q">
      <div className="session-msg session-msg-user org-thread-bubble" role="button" tabIndex={0} data-hover-tip="Show this message in the chat" data-hover-tip-side="below" data-testid="org-thread-bubble" data-message-id={m.id}
        onClick={show} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onShow(m); } }}>
        <Words m={m} />
      </div>
    </div>
  );
}

function sourceOfBox(b: Box, t: OrgThread) {
  if (b.entry) return sourceOf(b.entry, t);
  if (b.kind === 'opener' && t.opener) return threadOpenerSource(t.opener);
  if (b.exchange?.answer) return threadAnswerSource(b.exchange.answer);
  return threadSummarySource(t);
}

/** The quiet head of a box of the node's own words. */
function labelOf(b: Box, t: OrgThread, name: string): string | null {
  if (b.kind === 'update') return `${name}'s update`;
  if (b.kind === 'opener' && t.opener) return `${name} opened this · ${fromLabel(t.opener)}`;
  if (b.kind === 'decision' && !b.messages.length) return `${name} asks`;
  return null;
}

interface BoxProps {
  b: Box; t: OrgThread; name: string; now: number; state: OrgThreadsState; leave: CardLeave; tasks: readonly Task[];
  earlier: boolean; chatSid: string | null; choices?: ReactNode; live?: BoxLive | null;
}

function CardBoxRow({ b, t, name, now, state, leave, tasks, earlier, chatSid, choices, live }: BoxProps) {
  const ref = useRef<HTMLLIElement>(null);
  const label = labelOf(b, t, name);
  const ack = !earlier ? b.ack : null;
  // Holding words for him: seen once on his screen for as long as reading them takes (thread-view.ts readMsFor).
  const seen = !earlier && !live ? b.seen : undefined;
  useSeenOnScreen(ref, !!seen, readMsFor(seen?.text), () => {
    if (!seen) return;
    const key = `${t.id}\n${seen.id}\n${seen.at}`;
    if (seenSent.has(key)) return;
    seenSent.add(key);
    void state.update(t.id, { ack_answers: [{ id: seen.id, at: seen.at }] });
  });
  const show = (m: OrgThreadMessage | undefined) => {
    const sid = m?.answer?.sid ?? chatSid;
    if (m && showInChat(sid, m)) return;
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const his = b.messages[b.messages.length - 1];
  const split = his && (t.messages.length > 1 || !!t.opener) && !t.closed ? () => void state.split(t.id, his.id) : null;
  const noAnswer = b.kind === 'waiting' || b.kind === 'holding';
  const foot = live ? null : noAnswer ? `No answer yet · ${clock(b.asked ?? b.at, now)}` : b.at ? clock(b.at, now) : ''; // empty-state-ok: a box's own line (his message waits for its answer), not an empty list
  return (
    <li ref={ref} className={`org-thread-box is-${b.kind}${earlier ? ' is-earlier' : ''}`} data-testid="org-thread-entry" data-kind={b.kind} data-entry={b.key} data-ack-id={b.ackId} {...(b.seen ? { 'data-seen-pending': '' } : {})}>
      {label && <div className="org-thread-box-label" data-testid="org-thread-entry-head">{label}</div>}
      {b.messages.map((m) => <Bubble key={m.id} m={m} onShow={show} />)}
      {live ? (
        <div className="org-thread-box-live" data-testid="org-thread-live" {...(live.writing ? { 'data-writing': '' } : {})}>
          <ThreadReplyDescription text={live.words} source={threadAnswerSource({ text: live.words, at: '', ...(live.sid ? { sid: live.sid } : {}) })} />
        </div>
      ) : b.text ? <ThreadReplyDescription text={b.text} source={sourceOfBox(b, t)} /> : null}
      {choices}
      {b.handedTo && <div className="org-thread-box-handed"><HandedTo ids={b.handedTo} tasks={tasks} /></div>}
      {b.earlierSummary && (
        <div className="org-thread-box-earlier" data-testid="org-thread-previous">
          <div className="org-thread-box-label">Earlier summary{b.earlierSummary.at ? ` · ${clock(b.earlierSummary.at, now)}` : ''}</div>
          <div className="org-thread-earlier" data-testid="org-thread-previous-text"><AgentText text={b.earlierSummary.text} compact shortLinks {...threadSummarySource(t)} /></div>
        </div>
      )}
      {b.kind !== 'decision' && (
        <div className="org-thread-entry-meta">
          <span className="org-thread-entry-by" title={b.at ? fullTime(b.at) : undefined}>
            {live?.writing ? <span className="session-working-label" data-testid="org-thread-live-writing">Writing</span> : foot}
            {b.shared ? ' · one reply to this and another thread' : ''}
          </span>
          <span className="org-thread-box-end">
            {ack && <button type="button" className="btn btn-sm org-thread-entry-ack" data-testid="org-thread-entry-ack" onClick={() => void leave.patch({ ack_answers: [ack] })}>Acknowledge</button>}
            <CardBoxMenu label={his ? 'More for this message' : 'More for this update'} onShow={() => show(his)} onSplit={split} />
          </span>
        </div>
      )}
    </li>
  );
}

export function ThreadCardBoxes({ t, card, shared, name, now, state, leave, tasks = [], decision = false, choices, compact, live, chatSid = null }: {
  t: OrgThread; card: CardView<OrgThreadMessage>; shared: ReadonlySet<string>; name: string; now: number; state: OrgThreadsState; leave: CardLeave;
  tasks?: readonly Task[];
  /** The card waits on his decision: its question is the first box. */
  decision?: boolean;
  /** The decision's choices, drawn in its box (a card whose answer row draws them passes none). */
  choices?: ReactNode;
  /** Drawn compact (the card above a chat): the newest box alone, and a line that opens the card whole. */
  compact?: { onShowAll: () => void };
  live?: BoxLive | null;
  /** The session his messages went to, where Show in chat looks first. */
  chatSid?: string | null;
}) {
  const boxes = useMemo(() => boxesOfCard(t, card, shared, decision, now), [t, card, shared, decision, now]);
  // The bubble's "Show this message in the chat" is the app's own hover tip (data-hover-tip).
  useEffect(installHoverTip, []);
  // Opened for one look: a card drawn again starts with them folded (as the conversation's fold).
  const [earlierOpen, setEarlierOpen] = useState(false);
  const liveBox = live ? liveBoxOf(boxes.open, live.answers) : null;
  const newestOnly = !!compact && boxes.open.length > 1;
  const open = newestOnly ? boxes.open.slice(-1) : boxes.open;
  const others = boxes.open.length - open.length;
  const row = (b: Box, earlier = false, extra: Partial<BoxProps> = {}) => (
    <CardBoxRow key={b.key} b={b} t={t} name={name} now={now} state={state} leave={leave} tasks={tasks} earlier={earlier} chatSid={chatSid} live={b === liveBox ? live : null} {...extra} />
  );
  // Words being written for a message no box draws: a box of their own, no bubble.
  const ownLive: Box | null = live && !liveBox ? { key: 'live', ackId: 'live', kind: 'answer', messages: [], at: '', ack: null } : null;
  if (!boxes.decision && !open.length && !boxes.earlier.length && !ownLive) return null;
  return (
    <div className="org-thread-boxes-ground" data-testid="org-thread-boxes">
      {newestOnly && (
        <DisclosureButton expanded={false} className="org-thread-toggle" data-testid="org-thread-earlier-answers" title="Open the card whole, every answer in asking order" onClick={compact!.onShowAll}>
          {others} earlier {others === 1 ? 'answer' : 'answers'}
        </DisclosureButton>
      )}
      <ol className="org-thread-boxes">
        {boxes.decision && row(boxes.decision, false, { choices })}
        {open.map((b) => row(b))}
        {ownLive && <CardBoxRow key="live" b={ownLive} t={t} name={name} now={now} state={state} leave={leave} tasks={tasks} earlier={false} chatSid={chatSid} live={live} />}
      </ol>
      {boxes.earlier.length > 0 && !compact && (<>
        <div className="org-thread-boxes-earlier-row">
          <DisclosureButton expanded={earlierOpen} className="org-thread-toggle" data-testid="org-thread-history" onClick={() => setEarlierOpen(!earlierOpen)}>
            Earlier {'·'} <span data-testid="org-thread-count">{boxes.earlier.length}</span>
          </DisclosureButton>
        </div>
        {earlierOpen && <ol className="org-thread-boxes is-earlier" data-testid="org-thread-earlier-boxes">{boxes.earlier.map((b) => row(b, true))}</ol>}
      </>)}
    </div>
  );
}
