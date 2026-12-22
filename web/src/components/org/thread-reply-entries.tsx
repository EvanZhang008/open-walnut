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
 *                       box under a quiet head (its first post's source when it is another,
 *                       "Update", "Asks you" over the question of a decision waiting on him:
 *                       thread-box-head.ts, never the card's own task again)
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
 * Live (experiment threads_card_stream): the card hands this list the thread with the answer being
 * written filed as the store files it (card-live-thread.ts), so its row is one of these rows, in its
 * place, built and drawn as the stored one; only its words, its time line's word and the room of its
 * Acknowledge are the live ones (card-live-words.tsx). When the stored card holds the words
 * (storedTookOver) the same row draws them.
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
import { PreviousSummary } from './thread-reply-card';
import { Words, bubblesOf, clock } from './thread-card-text';
import { threadAnswerSource, threadOpenerSource, threadSummarySource } from './thread-text-source';
import { isLive, type LiveMark } from './card-live-thread';
import { LiveRoom, LiveWhen, RowWords } from './card-live-words';
import { AtPressRoot, BoxStayLabelContext, BoxStaySlot, useBoxStay } from './stay-label';
import { ENTRY_ROWS } from './leave-motion-names';
import { CardWriteFailure } from './thread-write-failure';
import { useOpenerFrom } from './thread-opener-from';
import { DECISION_HEAD, UPDATE_HEAD, openerHeadOf } from './thread-box-head';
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

/**
 * His messages of one row, numbered as the conversation numbers them: on an old card (closed or
 * acknowledged) one that is only the title is left out while the row says more, the rule the boxes
 * draw by (bubblesOf); the rest keep their numbers.
 */
function messageRows(messages: readonly OrgThreadMessage[], n: number, t: OrgThread, state: OrgThreadsState, others: boolean) {
  const drawn = new Set(bubblesOf(messages, t, others));
  return messages.map((m, i) => (drawn.has(m) ? <ThreadMessageRow key={m.id} m={m} n={n + i} t={t} state={state} /> : null));
}

/** A node entry's quiet head: its first post's source when it is another, the question of a decision waiting on him, or an update; never the card's own task again (thread-box-head.ts). */
function headOf(e: CardEntry<OrgThreadMessage>, t: OrgThread, decision: boolean, from: string | null, cardTask: string | undefined): string | null {
  if (e.kind === 'opener') return openerHeadOf(t.opener, from, cardTask);
  return decision ? DECISION_HEAD : UPDATE_HEAD;
}

/** The words of an entry, read from the machine of whoever wrote them (./thread-text-source.ts); the boxed card reads it too. */
export function sourceOf(e: CardEntry<OrgThreadMessage>, t: OrgThread) {
  if (e.kind === 'opener' && t.opener) return threadOpenerSource(t.opener);
  if (e.described || !e.exchange?.answer) return threadSummarySource(t);
  return threadAnswerSource(e.exchange.answer);
}

/** One row of the body: an entry, or his message on holding words. */
type Row = { entry: Entry; at: string } | { holding: Held; at: string };
/** An entry or a holding row of the card's models, the answer being written a typed live row (card-live-thread.ts). */
type Entry = CardEntry<OrgThreadMessage> & LiveMark;
type Held = ThreadExchange<OrgThreadMessage> & LiveMark;

/** Entries and holding rows in one list, oldest first (an entry by its answer, a holding row by its holding words). */
function rowsOf(entries: readonly Entry[], holding: readonly Held[]): Row[] {
  const rows: Row[] = [...entries.map((entry) => ({ entry, at: entry.at })), ...holding.map((h) => ({ holding: h, at: h.answer?.at ?? h.messages[0]?.at ?? '' }))];
  return rows.map((r, i) => ({ r, i })).sort((a, b) => (a.r.at && b.r.at && a.r.at !== b.r.at ? a.r.at.localeCompare(b.r.at) : a.i - b.i)).map(({ r }) => r);
}

export function ThreadReplyEntries({ t, entries, holding = [], name, now, state, leave, ackEach, cardAck = false, decision, compact, tasks = [], cardTask }: {
  /** The task the card is of: an entry never names it again (thread-box-head.ts). */
  cardTask?: string | undefined;
  t: OrgThread; entries: readonly Entry[]; name: string; now: number; state: OrgThreadsState; leave: CardLeave;
  /** His messages whose answer is only holding words (card view `waiting`, thread-view.ts isInterim). */
  holding?: readonly Held[];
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
}) {
  const from = useOpenerFrom(t.opener);
  const newestOnly = !!compact && entries.length > 1;
  const rows = newestOnly ? rowsOf(entries.slice(-1), []) : rowsOf(entries, holding);
  const others = entries.length - 1;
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
          const writing = isLive(h);
          return (
            <BoxStayRow key={h.messages[0]?.id ?? `n${h.n}`} threadId={t.id} ackId={ackId} className="org-thread-entry is-holding" data-testid="org-thread-entry-holding" data-entry={h.messages[0]?.id} data-ack-id={ackId} {...(handed ? { 'data-handed': '' } : {})}>
              {messageRows(h.messages, h.n, t, state, !!h.answer!.text.trim())}
              {/* Holding words replace no result he read: no previous summary goes with them (the card's goes with an entry). */}
              <RowWords t={t} text={h.answer!.text.trim()} source={threadAnswerSource(h.answer!)} live={writing} />
              <div className="org-thread-entry-meta">
                {/* One footer line for every held row: who has it (handed on) or that it still waits (toldWaits),
                    "working on it" only on a card at work (a waiting card's word says who has it: U1), then the
                    time; a row the node's later result answered shows its time alone. */}
                <span className="org-thread-entry-by" title={fullTime(h.answer!.at)}>{handed ? <HandedTo ids={handed} tasks={tasks} /> : waits ? <><span className="org-thread-entry-waits" data-testid="org-thread-entry-waits">{STILL_WAITING} for its answer</span>{t.state === 'working' ? ' · working on it' : ''}</> : null}{handed || waits ? ' · ' : ''}<LiveWhen t={t} live={writing}>{when(h.answer!.at, now)}</LiveWhen></span>
              </div>
              {holdAck && ackId && (
                <div className="org-thread-entry-ackline">
                  <CardWriteFailure failure={leave.failure} box={ackId} />
                  <BoxStaySlot />
                  {holdAck && ackId && writing && <LiveRoom primary={holdPrimary} ack>Acknowledge</LiveRoom>}
                  {holdAck && ackId && !writing && <button type="button" className={holdPrimary ? 'btn btn-sm btn-primary org-thread-entry-ack' : 'btn btn-sm org-thread-entry-ack'} {...(holdPrimary ? { 'data-primary': '' } : {})} data-testid="org-thread-entry-ack" title="Mark this reply as read. The question stays open until its answer comes." onClick={() => void leave.patch(ackAnswersPatch([{ id: ackId, at: h.answer!.at }]), ackId)}>Acknowledge</button>}
                </div>
              )}
            </BoxStayRow>
          );
        }
        const e = row.entry;
        const entryAck = entryAckOf(e);
        const writing = isLive(e);
        return (
          <BoxStayRow key={e.key} threadId={t.id} ackId={ackSeenOfEntry(e).id} className={`org-thread-entry is-${e.kind}`} data-testid="org-thread-entry" data-kind={e.kind} data-entry={e.key} data-ack-id={ackSeenOfEntry(e).id}>
            {e.kind === 'exchange'
              ? messageRows(e.exchange!.messages, e.exchange!.n, t, state, !!e.text?.trim())
              : (() => { const head = headOf(e, t, decision, from, cardTask); return head ? <div className="org-thread-entry-head" data-testid="org-thread-entry-head">{head}</div> : null; })()}
            <RowWords t={t} text={e.text} source={sourceOf(e, t)} live={writing} />
            <div className="org-thread-entry-meta">
              {e.at && <span className="org-thread-entry-by" title={fullTime(e.at)}><LiveWhen t={t} live={writing}>{when(e.at, now)}</LiveWhen></span>}
              {/* An unread answer reads on its own whatever the card's state (U1): its Acknowledge reads it and changes nothing else. */}
              {entryAck && <CardWriteFailure failure={leave.failure} box={ackSeenOfEntry(e).id} />}
              {entryAck && writing && <LiveRoom ack>Acknowledge</LiveRoom>}
              {entryAck && !writing && <button type="button" className="btn btn-sm org-thread-entry-ack" data-testid="org-thread-entry-ack" onClick={() => void leave.patch(ackAnswersPatch([ackSeenOfEntry(e)]), ackSeenOfEntry(e).id)}>Acknowledge</button>}
              <BoxStaySlot />
            </div>
            {/* What the card said before this answer: after its footer, folded (U3). */}
            <PreviousSummary main={e.text} {...(e.previous ? { previous: e.previous } : {})} {...(e.earlier ? { earlier: e.earlier } : {})} source={sourceOf(e, t)} now={now} />
          </BoxStayRow>
        );
      })}
    </ol>
  </>);
}

/**
 * An entry's row: acknowledged while the card stays for him (threads_ack_stays, useAckStay.tsx
 * useBoxStay), it stands greyed in place until the list's timer, "Acknowledged" where its Acknowledge was.
 */
function BoxStayRow({ threadId, ackId, children, ...rest }: { threadId: string; ackId: string | undefined; children: ReactNode } & LiHTMLAttributes<HTMLLIElement> & Record<`data-${string}`, string | undefined>) {
  const stay = useBoxStay(threadId, ackId);
  return <li {...rest} {...stay.attrs}><AtPressRoot scope={ENTRY_ROWS}><BoxStayLabelContext.Provider value={stay.label}>{children}</BoxStayLabelContext.Provider></AtPressRoot></li>;
}

/**
 * The answer being written on a card none of whose drawn rows holds it (card-live-thread.ts
 * liveInRows): one live row of its own where the card's words go, its words StreamWords' alone.
 */
export function LiveOwnRow({ t }: { t: OrgThread }) {
  return (
    <ol className="org-thread-entries" data-testid="org-thread-live-entries">
      <li className="org-thread-entry is-live">
        <RowWords t={t} text="" source={threadAnswerSource({ text: '', at: '' })} live />
        <div className="org-thread-entry-meta"><LiveWhen t={t} live>{null}</LiveWhen></div>
      </li>
    </ol>
  );
}
