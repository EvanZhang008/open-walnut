/**
 * One Request of a thread as one white card (experiment threads_request_response; the design page he picked on
 * 2026-12-23). At the left "Request 2", then the plain line of what he asks, the blackest words of the card; under it
 * how often he asked, or the Request it builds on (a press goes there). His own words stand at the right, unchanged,
 * and under each time he asked is the Response of that time. The earlier times are a step lighter and never folded.
 * One last row for the whole card: its status, one Reply, one Acknowledge (it reads every Response of the card he has
 * not read, in one write, so one Undo gives them back) and its menu.
 *
 * Which boxes it holds is request-runs.ts; each is still a box of the card, its words drawn by the boxes' own renderer
 * (`words`). While he looks nothing joins a card or leaves it (drawn-open.ts firstDrawn).
 */
import { useRef, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { EmptyState } from '@/components/common/EmptyState';
import { fullTime } from '@/utils/time';
import { boxGreyed } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { LiveRoom, LiveWhen } from './card-live-words';
import { ENTRY_ROWS } from './leave-motion-names';
import { MESSAGE_KEYS } from './message-keys';
import { askedWord, headOfBox, type RequestHead } from './request-runs';
import { regroupDrawn } from './drawn-open';
import { besideOwn, ownWords } from './request-more-answers';
import { acksOf } from './request-one-answer';
import { AtPressRoot, useBoxStay } from './stay-label';
import { Bubble } from './thread-bubble';
import { useBoxReply, type BoxReplyTo } from './thread-box-reply';
import { useBoxSeen } from './thread-box-seen';
import { ackAnswersPatch } from './thread-card-ack';
import { CardBoxMenu, type BoxSnooze } from './thread-card-box-menu';
import { opening, splitItemsOf, type CardBox } from './thread-card-boxes-model';
import { clock, hisWords } from './thread-card-text';
import { useChatBeside } from './thread-chat-beside';
import { HandedTo } from './thread-handed-to';
import { CardWriteFailure } from './thread-write-failure';
import type { CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import '@/styles/thread-requests.css';

type Box = CardBox<OrgThreadMessage>;
export type Heads = ReadonlyMap<string, RequestHead>;
type Show = (m: OrgThreadMessage, b?: Box) => void;

/** The stored number of the request a message is in. */
const reqOf = (m: OrgThreadMessage & { req?: number }): number | undefined => m.req;

/** "Request 2", what he asks, and what says how it hangs together with the others. `first`: the Request's first message stands here. */
function RequestLine({ h, first, onGo }: { h: RequestHead; first: boolean; onGo: (id: string) => void }) {
  const asked = askedWord(h, first);
  const { follows } = h;
  return (
    <div className="org-request-line" data-testid="org-request-line">
      <span className="org-request-name">Request {h.n}</span>
      {h.title && <h4 className="org-request-asks" data-testid="org-request-asks">{h.title}</h4>}
      {(asked || follows) && (
        <span className="org-request-meta">
          {follows && <button type="button" className="btn btn-link btn-link-quiet btn-link-inline" data-testid="org-request-follows" onClick={() => onGo(follows.id)}>Follow-up to Request {follows.n}</button>}
          {follows && asked ? ' \u00b7 ' : ''}{asked}
        </span>
      )}
    </div>
  );
}

/** His messages of one box, each with its time beside it; the head line where a Request starts (`shown`: the one the card's head names already). */
export function RequestAsked({ bubbles, heads, shown, t, now, onShow, onGo }: { bubbles: readonly OrgThreadMessage[]; heads: Heads; shown?: string; t: OrgThread; now: number; onShow: Show | null; onGo: (id: string) => void }) {
  let at = shown;
  return <>{bubbles.map((m) => {
    const h = heads.get(m.id);
    const starts = !!h && h.id !== at;
    if (h) at = h.id;
    return (
      <div key={m.id} className="org-request-top">
        {starts && <RequestLine h={h} first={h.id === m.id} onGo={onGo} />}
        <div className="org-request-said">
          <span className="org-request-when" title={fullTime(m.at)}>{clock(m.at, now)}</span>
          <Bubble m={m} t={t} onShow={onShow} />
        </div>
      </div>
    );
  })}</>;
}

interface RequestCardProps {
  run: ReadonlyArray<{ b: Box; earlier: boolean }>;
  heads: Heads; t: OrgThread; now: number; state: OrgThreadsState; leave: CardLeave; tasks: readonly Task[];
  /** Its own status word, in its last row. */
  status: ReactNode;
  /** It asks him nothing and waits for nothing: grey. */
  grey: boolean;
  /** The Acknowledge of the card that shows this one's answer, when that reads this one too. */
  readWith: { id: string; at: string } | null;
  words: (b: Box) => ReactNode;
  /** The Request whose card shows this box's answer whole, when it is not this box (request-one-answer.ts). */
  answeredIn: (b: Box) => RequestHead | undefined;
  onShow: Show;
  onGo: (id: string) => void;
  reply: BoxReplyTo | null;
  /** What its menu puts aside or brings back: every Response its Acknowledge reads; none: no such row. */
  snooze: BoxSnooze | null;
  /** Its way back to one line (thread-box-line.tsx). */
  fold?: ReactNode;
}

export function RequestCard({ run, heads, t, now, state, leave, tasks, status, grey: isGrey, readWith, words, answeredIn, onShow, onGo, reply: to, snooze, fold }: RequestCardProps) {
  const beside = useChatBeside();
  const last = run[run.length - 1]!.b;
  // What its one Acknowledge reads: every Response he has not read, as each is drawn.
  const reads = run.flatMap(({ b, earlier }) => (!earlier && b.ack ? [b] : []));
  // One still being written is no Response to read yet: the newest finished one is what the press reads.
  const lead = [...reads].reverse().find((b) => !b.live) ?? reads[reads.length - 1];
  const stay = useBoxStay(t.id, lead?.ack?.id, lead?.ack?.at);
  // Read in this visit: its own words grey while the card still holds something for him (a time he asked that has no Response yet).
  // Asked as one word, so a press on another card draws nothing here (tests/web/threads-pane-press-draws.test.ts).
  const greys = useAckStaysOf((all) => reads.filter((b) => boxGreyed(all, t.id, b.ack!.id, b.ack!.at)).map((b) => b.key).join('\n')).split('\n');
  const greyed = (b: Box) => greys.includes(b.key);
  const open = last !== lead && (!!last.live || (last.kind === 'waiting' && last.waits !== false));
  const readThere = useAckStaysOf((all) => !!readWith && boxGreyed(all, t.id, readWith.id, readWith.at));
  const grey = isGrey || (readThere && !open);
  const reply = useBoxReply(t, last, to);
  // His words always, the title's own too: they are what the Request is, and its head line stands over them.
  const bubbles = run.map(({ b }) => b.messages);
  const splits = (t.messages.length > 1 || !!t.opener) && !t.closed
    ? splitItemsOf({ messages: bubbles.flat() }).map((x) => ({ key: x.id, label: x.label.replace(/^Split out/, 'Split out to a new thread'), onSelect: () => void state.split(t.id, x.id) }))
    : [];
  const h = headOfBox(heads, run[0]!.b)!;
  // The agent says which of his messages ask one thing; where it was wrong he takes the later one out here, and puts it back.
  const keysWith = (m: OrgThreadMessage) => run.filter(({ b }) => b.messages.some((x) => x.id === m.id || (reqOf(m) !== undefined && reqOf(x) === reqOf(m)))).map(({ b }) => b.key);
  const regroups = t.closed ? [] : run.flatMap(({ b }) => b.messages.flatMap((m) => {
    if (m.sameAs) return [{ key: m.id, label: `Make a separate request: "${opening(hisWords(m, t))}"`, onSelect: () => void state.regroup(t.id, m.id, 'apart', () => keysWith(m).forEach((k) => regroupDrawn(t.id, k))) }];
    const was = m.apartFrom ? heads.get(m.apartFrom) : undefined;
    return was ? [{ key: m.id, label: `Put back into Request ${was.n}`, onSelect: () => void state.regroup(t.id, m.id, 'back', () => keysWith(m).forEach((k) => regroupDrawn(t.id, k, was.id))) }] : [];
  }));
  const live = !!lead?.live || (stay.on && reads.some((b) => b.live));
  // `lead`, the newest of them, is what the press is named by; one he greyed before is read already.
  const acks = reads.filter((b) => b === lead || (!b.live && !greyed(b))).flatMap(acksOf);
  // The newest Response is what he reads; the ones over it are a step lighter.
  const newest = run.reduce((n, { b }, i) => (b.text || b.live ? i : n), 0);
  const { b: his } = run[run.length - 1]!;
  return (
    <li className={`org-thread-box is-request is-${last.kind}`} data-testid="org-thread-entry" data-kind={last.kind} data-request={h.id} data-n={h.n} data-entry={(lead ?? last).key} data-at={last.asked ?? last.at ?? undefined} data-ack-id={lead?.ackId} {...(grey ? { 'data-grey': '' } : {})} {...(open || (last !== lead && last.kind === 'holding' && last.waits !== false) ? { 'data-waits': '' } : {})} {...(open ? {} : { ...stay.attrs })}>
      <AtPressRoot scope={ENTRY_ROWS}>
        {fold}
        {run.map(({ b, earlier }, i) => (
          <Asked key={b.key} b={b} earlier={earlier} t={t} now={now} state={state} old={i < newest} read={open && greyed(b)}>
            <RequestAsked bubbles={bubbles[i]!} heads={heads} {...(i ? { shown: h.id } : {})} t={t} now={now} onShow={beside ? (m) => onShow(m, b) : null} onGo={onGo} />
            <Response b={b} t={t} now={now} tasks={tasks} words={words} within={h} at={answeredIn(b)} onGo={onGo} />
          </Asked>
        ))}
        <i className="org-thread-box-last" aria-hidden="true" />
        <div className="org-thread-entry-meta" data-replies={reply.key ? '' : undefined}>
          {readWith && !open ? null : status}
          {/* Always drawn: narrow, it keeps the status's line as his press takes the status away (thread-keys-below.css). */}
          <span className="org-thread-entry-by">{last.shared ? 'one reply to this and another thread' : ''}</span>
          <span className="org-thread-box-end">
            {lead && !live && <CardWriteFailure failure={leave.failure} box={lead.ack!.id} />}
            {reply.key}
            {stay.label}
            {live && <LiveRoom ack>Acknowledge</LiveRoom>}
            {lead && !live && !(open && stay.on) && <button type="button" className={MESSAGE_KEYS.ack} data-testid="org-thread-entry-ack" onClick={() => void leave.patch(ackAnswersPatch(acks), lead.ack!.id)}>Acknowledge</button>}
            {(beside || splits.length > 0 || regroups.length > 0 || snooze) && <CardBoxMenu label="More for this request" onShow={beside ? () => onShow(his.messages[his.messages.length - 1]!, his) : null} splits={splits} regroups={regroups} snooze={snooze} />}
          </span>
        </div>
        {reply.field}
      </AtPressRoot>
    </li>
  );
}

/** One time he asked, with its Response. */
function Asked({ b, earlier, t, state, old, read, children }: { b: Box; earlier: boolean; t: OrgThread; now: number; state: OrgThreadsState; old: boolean; read: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useBoxSeen(ref, b, t, state, earlier);
  return <div ref={ref} className={`org-request-asked${old ? ' is-old' : ''}${read ? ' is-read' : ''}`} data-testid="org-request-asked" data-part={b.ackId}>{children}</div>;
}

/** What was answered that time: "Response", when, and the words; "No response yet" while it waits for them, and where a later result went past it, that it has none of its own. */
function Response({ b, t, now, tasks, words, within, at, onGo }: { b: Box; t: OrgThread; now: number; tasks: readonly Task[]; words: (b: Box) => ReactNode; within: RequestHead; at: RequestHead | undefined; onGo: (id: string) => void }) {
  const says = !!b.text || !!b.live;
  const own = ownWords(b);
  const { before, after } = besideOwn(b);
  return (<>
    {before.map((x, i) => <MoreResponse key={i} b={x} now={now} words={words} />)}
    {/* The same answer under a later time he asked: it stands there, for both. */}
    {at?.id !== within.id && <div className="org-request-response" data-testid="org-request-response">
      <span className="org-request-name">Response{says && <span className="org-request-when" title={own.at ? fullTime(own.at) : undefined}><LiveWhen t={t} live={!!b.live}>{own.at ? clock(own.at, now) : ''}</LiveWhen></span>}</span>
      <div className="org-request-words">
        {at ? <AnsweredWith h={at} onGo={onGo} /> : says ? words(own) : !b.handedTo && <EmptyState size="row" className="org-request-yet" role="presentation" title={b.waits === false ? 'No response of its own' : 'No response yet'} />}
        {b.handedTo && <div className="org-thread-box-handed"><HandedTo ids={b.handedTo} tasks={tasks} /></div>}
      </div>
    </div>}
    {after.map((x, i) => <MoreResponse key={i} b={x} now={now} words={words} />)}
  </>);
}

/** The Request whose card shows this answer whole. */
export function AnsweredWith({ h, onGo }: { h: RequestHead; onGo: (id: string) => void }) {
  return <button type="button" className="btn btn-link btn-link-quiet btn-link-inline org-request-with" data-testid="org-request-with" onClick={() => onGo(h.id)}>Answered with Request {h.n}</button>;
}

/** Another answer the thread keeps for that time he asked, with its own time (request-more-answers.ts). */
export function MoreResponse({ b, now, words }: { b: Box; now: number; words: (b: Box) => ReactNode }) {
  return (
    <div className="org-request-response" data-testid="org-request-response" data-more="">
      <span className="org-request-name">Response<span className="org-request-when" title={fullTime(b.at)}>{clock(b.at, now)}</span></span>
      <div className="org-request-words">{words(b)}</div>
    </div>
  );
}
