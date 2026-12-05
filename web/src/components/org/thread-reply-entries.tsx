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
 *                       "Still waiting for its answer · working on it"; no Acknowledge of its own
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
 * writing for the thread, as an entry of the same look: his message they answer (unless the card
 * draws it already), the words in the same reply box, one quiet "Writing" mark while the thread's end
 * line has not come. When the stored card holds the words (storedHolds) it takes their place.
 */
import { useMemo } from 'react';
import type { Task } from '@open-walnut/core';
import { userStateOf } from '@open-walnut/org-tree';
import { unreadReplyOf, type CardEntry, type ThreadExchange } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { clockTime, fullTime, pointInTime } from '@/utils/time';
import { TaskChip } from './ThreadTaskChips';
import type { CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import { PreviousSummary, ThreadReplyDescription } from './thread-reply-card';
import { Words } from './thread-card-text';
import { threadAnswerSource, threadOpenerSource, threadSummarySource } from './thread-text-source';
import { answeredByLive } from './card-stream-model';
import { useLiveWords } from './card-stream';
import '@/styles/thread-reply-entries.css';

/** Where a thread the node opened came from (core/org/threads-model.ts THREAD_SOURCES). */
const FROM_LABEL: Record<string, string> = { mail: 'Mail', task: 'A task', letter: 'A letter', trigger: 'A trigger', node: 'Its own finding' };
/**
 * What he saw of an entry, for ack_answers: his message it answers (or the node entry's kind) and the
 * time the card drew, so an answer filed in its place since is refused, never read unseen
 * (core/org/thread-answer-ack.ts ackAnswersOn).
 */
export const ackSeenOfEntry = (e: Pick<CardEntry, 'ackId' | 'kind' | 'at'>): { id: string; at: string } => ({ id: e.ackId ?? e.kind, at: e.at });

export const fromLabel = (o: { from: string; ref?: string }): string => `${FROM_LABEL[o.from] ?? FROM_LABEL.node}${o.ref ? `: ${o.ref}` : ''}`;

/** One message of his as the conversation numbers it: its number, the Follow up mark, his words, Split out. */
export function ThreadMessageRow({ m, n, t, state }: { m: OrgThreadMessage; n: number; t: OrgThread; state: OrgThreadsState }) {
  return (
    <div className="org-thread-message" data-testid="org-thread-message" data-message-id={m.id}>
      <span className="org-thread-n" aria-hidden="true">{n}</span>
      <div className="org-thread-said">
        {(m.via === 'follow-up' || m.via === 'letter') && (
          <div className="org-thread-via">{m.via === 'follow-up' ? 'Follow up' : `Answering “${m.about ?? 'a letter'}”`}</div>
        )}
        <Words m={m} />
      </div>
      {(t.messages.length > 1 || !!t.opener) && !t.closed && (
        <button type="button" className="org-thread-link org-thread-split" data-testid="org-thread-split" title="This message is about something else: make it its own thread" onClick={() => void state.split(t.id, m.id)}>
          Split out
        </button>
      )}
    </div>
  );
}

const when = (at: string, now: number): string => {
  const words = pointInTime(at, { now });
  return words.startsWith('today ') ? clockTime(at) : words;
};

/** A node entry's quiet head: its first post, the question of a decision waiting on him, or an update. */
function headOf(e: CardEntry<OrgThreadMessage>, t: OrgThread, name: string, decision: boolean): string {
  if (e.kind === 'opener' && t.opener) return `${name} opened this · ${fromLabel(t.opener)}`;
  return decision ? `${name} asks` : `${name}'s update`;
}

/** The words of an entry, read from the machine of whoever wrote them (./thread-text-source.ts). */
function sourceOf(e: CardEntry<OrgThreadMessage>, t: OrgThread) {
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

/**
 * His message handed on: the row's words, then each task that has it as its own chip, inline (the
 * card's chip row leaves these out, OrgThreads.tsx: each task is named once). A task not loaded
 * here shows its chip by id. While one works, or none is known: "Waiting for the result from";
 * once none works, "Handed to ..., no longer working" (the reply clock runs again then, and the
 * card's overdue line says the node owes the answer: core/org/thread-view.ts threadOverdue).
 */
function HandedTo({ ids, tasks }: { ids: readonly string[]; tasks: readonly Task[] }) {
  const byId = useMemo(() => new Map(tasks.map((x) => [x.id, x] as const)), [tasks]);
  const known = ids.map((id) => byId.get(id)).filter((x): x is Task => !!x);
  const stopped = ids.length > 0 && known.length === ids.length && !known.some((x) => userStateOf(x) === 'working');
  return (
    <span className="org-thread-entry-handed" data-testid="org-thread-entry-handed" data-task-ids={ids.join(' ')} {...(stopped ? { 'data-stopped': '' } : {})}>
      {!ids.length ? 'Waiting for the result' : <>{stopped ? 'Handed to' : 'Waiting for the result from'} {ids.map((id) => <TaskChip key={id} id={id} task={byId.get(id)} />)}{stopped ? ', no longer working' : null}</>}
    </span>
  );
}

export function ThreadReplyEntries({ t, entries, holding = [], name, now, state, leave, ackEach, cardAck = false, decision, compact, tasks = [] }: {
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
}) {
  const newestOnly = !!compact && entries.length > 1;
  const rows = newestOnly ? rowsOf(entries.slice(-1), []) : rowsOf(entries, holding);
  const others = entries.length - 1;
  const entryAckOf = (e: CardEntry<OrgThreadMessage>) => ackEach && !!e.ackId && !(decision && e.described) && !t.closed;
  // Holding words with words for him he has not read have their Acknowledge (unreadReplyOf).
  const holdAckOf = (h: ThreadExchange<OrgThreadMessage>) => ackEach && unreadReplyOf(h) && !t.closed;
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
          return (
            <li key={h.messages[0]?.id ?? `n${h.n}`} className="org-thread-entry is-holding" data-testid="org-thread-entry-holding" data-entry={h.messages[0]?.id} data-ack-id={ackId} {...(handed ? { 'data-handed': '' } : {})}>
              {h.messages.map((m, i) => <ThreadMessageRow key={m.id} m={m} n={h.n + i} t={t} state={state} />)}
              {/* Holding words replace no result he read: no previous summary goes with them (the card's goes with an entry). */}
              <ThreadReplyDescription text={h.answer!.text.trim()} source={threadAnswerSource(h.answer!)} />
              <div className="org-thread-entry-meta">
                {/* One footer line for every held row: who has it (handed on) or that it still waits, "working on
                    it" only on a card at work (a waiting card's word says who has it: U1), then the time. */}
                <span className="org-thread-entry-by" title={fullTime(h.answer!.at)}>{handed ? <HandedTo ids={handed} tasks={tasks} /> : <><span className="org-thread-entry-waits" data-testid="org-thread-entry-waits">Still waiting for its answer</span>{t.state === 'working' ? ' · working on it' : ''}</>} · {when(h.answer!.at, now)}</span>
              </div>
              {holdAck && ackId && (
                <div className="org-thread-entry-ackline">
                  {holdAck && ackId && <button type="button" className={holdPrimary ? 'btn btn-sm btn-primary org-thread-entry-ack' : 'btn btn-sm org-thread-entry-ack'} {...(holdPrimary ? { 'data-primary': '' } : {})} data-testid="org-thread-entry-ack" title="Mark this reply as read. The question stays open until its answer comes." onClick={() => void leave.patch({ ack_answers: [{ id: ackId, at: h.answer!.at }] })}>Acknowledge</button>}
                </div>
              )}
            </li>
          );
        }
        const e = row.entry;
        const entryAck = entryAckOf(e);
        return (
          <li key={e.key} className={`org-thread-entry is-${e.kind}`} data-testid="org-thread-entry" data-kind={e.kind} data-entry={e.key} data-ack-id={ackSeenOfEntry(e).id}>
            {e.kind === 'exchange'
              ? e.exchange!.messages.map((m, i) => <ThreadMessageRow key={m.id} m={m} n={e.exchange!.n + i} t={t} state={state} />)
              : <div className="org-thread-entry-head" data-testid="org-thread-entry-head">{headOf(e, t, name, decision)}</div>}
            <ThreadReplyDescription text={e.text} source={sourceOf(e, t)} />
            <div className="org-thread-entry-meta">
              {e.at && <span className="org-thread-entry-by" title={fullTime(e.at)}>{when(e.at, now)}</span>}
              {/* An unread answer reads on its own whatever the card's state (U1): its Acknowledge reads it and changes nothing else. */}
              {entryAck && <button type="button" className="btn btn-sm org-thread-entry-ack" data-testid="org-thread-entry-ack" onClick={() => void leave.patch({ ack_answers: [ackSeenOfEntry(e)] })}>Acknowledge</button>}
            </div>
            {/* What the card said before this answer: after its footer, folded (U3). */}
            <PreviousSummary main={e.text} {...(e.previous ? { previous: e.previous } : {})} {...(e.earlier ? { earlier: e.earlier } : {})} source={sourceOf(e, t)} now={now} />
          </li>
        );
      })}
    </ol>
  </>);
}

/**
 * The words being written for this thread (see the header's "Live"); `drawn`: his messages the card
 * draws already. It reads the words itself (card-stream.ts useLiveWords): a delta redraws this entry
 * only, never the card around it.
 */
export function ThreadReplyLive({ t, sid, drawn, state }: { t: OrgThread; sid?: string; drawn: ReadonlySet<string>; state: OrgThreadsState }) {
  const live = useLiveWords(t);
  const his = answeredByLive(t);
  if (!live) return null;
  return (
    <ol className="org-thread-entries" data-testid="org-thread-live-entries">
      <li className="org-thread-entry is-live" data-testid="org-thread-live" {...(live.writing ? { 'data-writing': '' } : {})}>
        {his && !drawn.has(his.m.id) && <ThreadMessageRow m={his.m} n={his.n} t={t} state={state} />}
        {/* Words still being written replace no result he read: no previous summary goes with them. */}
        <ThreadReplyDescription text={live.words} source={threadAnswerSource({ text: live.words, at: '', ...(sid ? { sid } : {}) })} />
        {live.writing && (
          <div className="org-thread-entry-meta">
            <span className="session-working-label" data-testid="org-thread-live-writing">Writing</span>
          </div>
        )}
      </li>
    </ol>
  );
}
