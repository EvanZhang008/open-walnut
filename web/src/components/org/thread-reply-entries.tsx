/**
 * The card is the conversation (experiment threads_reply_is_card, phase 2; core/org/thread-card-entries.ts):
 * the card's body is every question of his whose answer he has not reacted to, with its own answer
 * whole, oldest first (2026-12-03, the user: each of q1, q2, q3 asked apart shows its own a1, a2, a3,
 * each to acknowledge or act on; the description is the answer itself, never a short version over it).
 *
 *   an exchange entry   his words as the conversation draws them (number, the Follow up mark, Split
 *                       out), then the answer in the reply box (thread-reply-card.tsx: about 12
 *                       lines, Show all), then one quiet line: when, and its own Acknowledge (the
 *                       node is named once, by the card, never in each entry: U4), then what the
 *                       card said before it folded under "Previous summary" (U3)
 *   a node entry        the node's first post or a summary it wrote with no message of his: the same
 *                       box under a quiet head ("<node> opened this", "<node>'s update", and
 *                       "<node> asks" over the question of a decision waiting on him)
 *   a holding row       his message whose answer is only holding words (a part from a line still at
 *                       work: thread-view.ts isInterim): his words, the holding words in the box,
 *                       "Still waiting for its answer · working on it" while it still waits
 *                       (toldWaits: the server's mark, else its time alone); no Acknowledge of its own
 *                       and not counted in "Acknowledge all · N". A reply that handed his request
 *                       on (handedTo, core/org/thread-handed-on.ts) shows who has it in place of
 *                       that line, never both: "Waiting for the result from" and the chips of the
 *                       tasks that have it (HandedTo)
 *
 * Each entry has its own quiet Acknowledge whenever the card is open and the card's own key does not
 * already read it alone (`ackEach`, thread-card-actions.ts entryAcks): with more than one drawn,
 * while the card waits on his decision, beside a question on holding words, and on a card still
 * at work, whose card has no Acknowledge (U1). It reads that one answer (the thread's
 * `ack_answer`) through the card's one leave path (useLeaveCard.ts), and the entry goes to the
 * conversation's Earlier fold in place; the card's own Acknowledge reads "Acknowledge all" then. A
 * node entry has no message to name, so the card's Acknowledge takes it. Each row carries the id its
 * Acknowledge sends (`data-ack-id`): with the close motion on, the answer he read alone leaves the
 * card as a card leaves its list (leave-motion-parts.ts ENTRY_ROWS). Mounted by OrgThreads.tsx
 * only with the switch in force; the message row is the conversation's own (ThreadMessageRow).
 *
 * Compact (the card above a chat, `compact`): only the newest entry, under one quiet line for the
 * others ("N earlier answers") that opens the card whole, where they are in asking order (U2). It
 * carries the chevron of the card's other opening lines, and the card's Earlier fold gives way to it
 * (OrgThreads.tsx), the room going to the answer's lines (2026-12-03 review).
 *
 * Live (ThreadReplyLive, experiment threads_card_stream, card-stream.ts): the words a session is
 * writing for the thread, drawn as the last row of this same list, in the form and the place the
 * stored answer takes (it is the newest entry): his message they answer as a numbered row (unless a
 * row draws it already), the words in the same reply box, its footer line with "Writing" while the
 * thread's end line has not come, and the room of the Acknowledge the stored entry will draw. Compact,
 * it is the newest entry alone, the others counted. When the stored card holds the words
 * (storedTookOver) the stored entry takes their place, so nothing moves.
 */
import type { LiHTMLAttributes, ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import type { CardEntry, ThreadExchange } from '@open-walnut/thread-view';
import { toldWaits } from '@open-walnut/thread-view';
import { ackAnswersPatch, ackSeenOfEntry, entryAckDrawn, holdAckDrawn } from './thread-card-ack';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { fullTime } from '@/utils/time';
import { HandedTo } from './thread-handed-to';
import type { CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import { PreviousSummary, ThreadReplyDescription } from './thread-reply-card';
import { Words, clock } from './thread-card-text';
import { threadAnswerSource, threadOpenerSource, threadSummarySource } from './thread-text-source';
import { answeredByLive } from './card-stream-model';
import { entryAcks } from './thread-card-actions';
import { useLiveWords } from './card-stream';
import { BoxStayLabelContext, BoxStaySlot, useBoxStay } from './stay-label';
import { CardWriteFailure } from './thread-write-failure';
import { useOpenerFrom } from './thread-opener-from';
import { STILL_WAITING } from '../../../../src/core/org/thread-card-words';
import '@/styles/thread-reply-entries.css';

/**
 * What he saw of an entry, for ack_answers: his message it answers (or the node entry's kind) and the
 * time the card drew, so an answer filed in its place since is refused, never read unseen
 * (core/org/thread-answer-ack.ts ackAnswersOn).
 */
// An entry as an Acknowledge sends it: one helper for the card and each entry (thread-card-ack.ts).
export { ackSeenOfEntry };

/** One message of his as the conversation numbers it: its number, the Follow up mark, his words, Split out. */
export function ThreadMessageRow({ m, n, t, state }: { m: OrgThreadMessage; n: number; t: OrgThread; state: OrgThreadsState }) {
  return (
    <div className="org-thread-message" data-testid="org-thread-message" data-message-id={m.id}>
      <span className="org-thread-n" aria-hidden="true">{n}</span>
      <div className="org-thread-said">
        {(m.via === 'follow-up' || m.via === 'letter') && (
          <div className="org-thread-via">{m.via === 'follow-up' ? 'Follow up' : `Answering “${m.about ?? 'a letter'}”`}</div>
        )}
        <Words m={m} t={t} />
      </div>
      {(t.messages.length > 1 || !!t.opener) && !t.closed && (
        <button type="button" className="org-thread-link org-thread-split" data-testid="org-thread-split" title="This message is about something else: make it its own thread" onClick={() => void state.split(t.id, m.id)}>
          Split out
        </button>
      )}
    </div>
  );
}

const when = clock;

/** A node entry's quiet head: its first post, the question of a decision waiting on him, or an update. */
function headOf(e: CardEntry<OrgThreadMessage>, t: OrgThread, name: string, decision: boolean, from: string | null): string {
  if (e.kind === 'opener' && from) return `${name} opened this · ${from}`;
  return decision ? `${name} asks` : `${name}'s update`;
}

/** The words of an entry, read from the machine of whoever wrote them (./thread-text-source.ts); the boxed card reads it too. */
export function sourceOf(e: CardEntry<OrgThreadMessage>, t: OrgThread) {
  if (e.kind === 'opener' && t.opener) return threadOpenerSource(t.opener);
  if (e.described || !e.exchange?.answer) return threadSummarySource(t);
  return threadAnswerSource(e.exchange.answer);
}

/** One row of the body: an entry, or his message on holding words. */
type Row = { entry: CardEntry<OrgThreadMessage>; at: string } | { holding: ThreadExchange<OrgThreadMessage>; at: string };

/** Entries and holding rows in one list, oldest first (an entry by its answer, a holding row by its holding words). */
function rowsOf(entries: readonly CardEntry<OrgThreadMessage>[], holding: readonly ThreadExchange<OrgThreadMessage>[]): Row[] {
  const rows: Row[] = [...entries.map((entry) => ({ entry, at: entry.at })), ...holding.map((h) => ({ holding: h, at: h.answer?.at ?? h.messages[0]?.at ?? '' }))];
  return rows.map((r, i) => ({ r, i })).sort((a, b) => (a.r.at && b.r.at && a.r.at !== b.r.at ? a.r.at.localeCompare(b.r.at) : a.i - b.i)).map(({ r }) => r);
}

export function ThreadReplyEntries({ t, entries, holding = [], name, now, state, leave, ackEach, cardAck = false, decision, compact, tasks = [], live = null }: {
  t: OrgThread; entries: readonly CardEntry<OrgThreadMessage>[]; name: string; now: number; state: OrgThreadsState; leave: CardLeave;
  /** His messages whose answer is only holding words (card view `waiting`, thread-view.ts isInterim). */
  holding?: readonly ThreadExchange<OrgThreadMessage>[];
  /** Each entry with a message to name has its own Acknowledge. */
  ackEach: boolean;
  /** The card draws its own Acknowledge: a row's key is then the quiet one. */
  cardAck?: boolean;
  /** The card waits on his decision: the entry holding its question is answered by its choices, not acknowledged. */
  decision: boolean;
  /** Drawn compact (the card above a chat): the newest entry alone, and a line that opens the card whole. */
  compact?: { onShowAll: () => void };
  /** The tasks loaded here, for the chips of who has a question handed on. */
  tasks?: readonly Task[];
  /** Words a session writes for the thread now (threads_card_stream): drawn as the newest row (see the header's "Live"). */
  live?: { sid?: string } | null;
}) {
  const from = useOpenerFrom(t.opener);
  // The live words count as the newest entry they become.
  const count = entries.length + (live ? 1 : 0);
  const newestOnly = !!compact && count > 1;
  const rows = newestOnly ? (live ? [] : rowsOf(entries.slice(-1), [])) : rowsOf(entries, holding);
  const others = count - 1;
  // One rule with the boxes and the guard (thread-card-ack.ts): an entry's own, and holding words for him he has not read (unreadReplyOf).
  const entryAckOf = (e: CardEntry<OrgThreadMessage>) => entryAckDrawn(t, e, { ackEach, decision });
  const holdAckOf = (h: ThreadExchange<OrgThreadMessage>) => holdAckDrawn(t, h, ackEach);
  // A holding row's key that is the card's one way to say "read" (a card at work or waiting has no
  // Acknowledge of its own) is drawn as the card's Acknowledge is, primary; one beside others is quiet.
  const keys = rows.filter((r) => ('holding' in r ? holdAckOf(r.holding) : entryAckOf(r.entry))).length;
  const holdPrimary = !cardAck && keys === 1;
  return (<>
    {newestOnly && (
      <DisclosureButton expanded={false} className="org-thread-toggle" data-testid="org-thread-earlier-answers" title="Open the card whole, every answer in asking order" onClick={compact!.onShowAll}>
        {others} earlier {others === 1 ? 'answer' : 'answers'}
      </DisclosureButton>
    )}
    <ol className="org-thread-entries" data-testid="org-thread-entries">
      {rows.map((row) => {
        if ('holding' in row) {
          const h = row.holding;
          const handed = h.answer!.handedTo;
          // Its Acknowledge reads those words and nothing else: the question still waits for its answer,
          // and its row stays. On its own line, so the footer's time never wraps beside it.
          const holdAck = holdAckOf(h);
          const ackId = h.messages[h.messages.length - 1]?.id;
          const waits = !handed && h.messages.some((m) => toldWaits(t, m));
          return (
            <BoxStayRow key={h.messages[0]?.id ?? `n${h.n}`} threadId={t.id} ackId={ackId} className="org-thread-entry is-holding" data-testid="org-thread-entry-holding" data-entry={h.messages[0]?.id} data-ack-id={ackId} {...(handed ? { 'data-handed': '' } : {})}>
              {h.messages.map((m, i) => <ThreadMessageRow key={m.id} m={m} n={h.n + i} t={t} state={state} />)}
              {/* Holding words replace no result he read: no previous summary goes with them (the card's goes with an entry). */}
              <ThreadReplyDescription text={h.answer!.text.trim()} source={threadAnswerSource(h.answer!)} />
              <div className="org-thread-entry-meta">
                {/* One footer line for every held row: who has it (handed on) or that it still waits (toldWaits),
                    "working on it" only on a card at work (a waiting card's word says who has it: U1), then the
                    time; a row the node's later result answered shows its time alone. */}
                <span className="org-thread-entry-by" title={fullTime(h.answer!.at)}>{handed ? <HandedTo ids={handed} tasks={tasks} /> : waits ? <><span className="org-thread-entry-waits" data-testid="org-thread-entry-waits">{STILL_WAITING} for its answer</span>{t.state === 'working' ? ' · working on it' : ''}</> : null}{handed || waits ? ' · ' : ''}{when(h.answer!.at, now)}</span>
              </div>
              {holdAck && ackId && (
                <div className="org-thread-entry-ackline">
                  <CardWriteFailure failure={leave.failure} box={ackId} />
                  <BoxStaySlot />
                  {holdAck && ackId && <button type="button" className={holdPrimary ? 'btn btn-sm btn-primary org-thread-entry-ack' : 'btn btn-sm org-thread-entry-ack'} {...(holdPrimary ? { 'data-primary': '' } : {})} data-testid="org-thread-entry-ack" title="Mark this reply as read. The question stays open until its answer comes." onClick={() => void leave.patch(ackAnswersPatch([{ id: ackId, at: h.answer!.at }]), ackId)}>Acknowledge</button>}
                </div>
              )}
            </BoxStayRow>
          );
        }
        const e = row.entry;
        const entryAck = entryAckOf(e);
        return (
          <BoxStayRow key={e.key} threadId={t.id} ackId={ackSeenOfEntry(e).id} className={`org-thread-entry is-${e.kind}`} data-testid="org-thread-entry" data-kind={e.kind} data-entry={e.key} data-ack-id={ackSeenOfEntry(e).id}>
            {e.kind === 'exchange'
              ? e.exchange!.messages.map((m, i) => <ThreadMessageRow key={m.id} m={m} n={e.exchange!.n + i} t={t} state={state} />)
              : <div className="org-thread-entry-head" data-testid="org-thread-entry-head">{headOf(e, t, name, decision, from)}</div>}
            <ThreadReplyDescription text={e.text} source={sourceOf(e, t)} />
            <div className="org-thread-entry-meta">
              {e.at && <span className="org-thread-entry-by" title={fullTime(e.at)}>{when(e.at, now)}</span>}
              {/* An unread answer reads on its own whatever the card's state (U1): its Acknowledge reads it and changes nothing else. */}
              {entryAck && <CardWriteFailure failure={leave.failure} box={ackSeenOfEntry(e).id} />}
              {entryAck && <button type="button" className="btn btn-sm org-thread-entry-ack" data-testid="org-thread-entry-ack" onClick={() => void leave.patch(ackAnswersPatch([ackSeenOfEntry(e)]), ackSeenOfEntry(e).id)}>Acknowledge</button>}
              <BoxStaySlot />
            </div>
            {/* What the card said before this answer: after its footer, folded (U3). */}
            <PreviousSummary main={e.text} {...(e.previous ? { previous: e.previous } : {})} {...(e.earlier ? { earlier: e.earlier } : {})} source={sourceOf(e, t)} now={now} />
          </BoxStayRow>
        );
      })}
      {live && <ThreadReplyLive t={t} {...(live.sid ? { sid: live.sid } : {})} drawn={new Set(rows.flatMap((r) => ('holding' in r ? r.holding.messages : r.entry.exchange?.messages ?? []).map((m) => m.id)))} state={state}
        ack={entryAcks({ closed: t.closed, state: 'answered' }, { entries: count, holding: holding.length, needs: decision })} />}
    </ol>
  </>);
}

/**
 * An entry's row: acknowledged while the card stays for him (threads_ack_stays, useAckStay.tsx
 * useBoxStay), it stands greyed in place until the list's timer, "Acknowledged" on its Acknowledge.
 */
function BoxStayRow({ threadId, ackId, children, ...rest }: { threadId: string; ackId: string | undefined; children: ReactNode } & LiHTMLAttributes<HTMLLIElement> & Record<`data-${string}`, string | undefined>) {
  const stay = useBoxStay(threadId, ackId);
  return <li {...rest} {...stay.attrs}><BoxStayLabelContext.Provider value={stay.label}>{children}</BoxStayLabelContext.Provider></li>;
}

/**
 * The words being written for this thread, the last row of ThreadReplyEntries (see the header's
 * "Live"); `drawn`: his messages a row draws already; `ack`: the stored entry will draw its own
 * Acknowledge, whose room the footer keeps (hidden, as a greyed card keeps its controls' room). It
 * reads the words itself (card-stream.ts useLiveWords): a delta redraws this row only, never the card.
 */
function ThreadReplyLive({ t, sid, drawn, state, ack }: { t: OrgThread; sid?: string; drawn: ReadonlySet<string>; state: OrgThreadsState; ack: boolean }) {
  const live = useLiveWords(t);
  const his = answeredByLive(t, sid);
  if (!live) return null;
  return (
    <li className="org-thread-entry is-exchange is-live" data-testid="org-thread-live" data-kind="exchange" {...(live.writing ? { 'data-writing': '' } : {})}>
      {his && !drawn.has(his.m.id) && <ThreadMessageRow m={his.m} n={his.n} t={t} state={state} />}
      {/* Words still being written replace no result he read: no previous summary goes with them. */}
      <ThreadReplyDescription text={live.words} source={threadAnswerSource({ text: live.words, at: '', ...(sid ? { sid } : {}) })} />
      <div className="org-thread-entry-meta">
        <span className="org-thread-entry-by">{live.writing && <span className="session-working-label" data-testid="org-thread-live-writing">Writing</span>}</span>
        {ack && <button type="button" className="btn btn-sm org-thread-entry-ack" disabled tabIndex={-1} aria-hidden="true" style={{ visibility: 'hidden' }}>Acknowledge</button>}
      </div>
    </li>
  );
}
