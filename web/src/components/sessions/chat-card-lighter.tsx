/**
 * A thread's part of a reply in the chat, drawn as the lighter card (experiment threads_light_card, org/light-card.ts;
 * 2026-12-27, the page the user picked). chat-thread-card.tsx says all of what the card is and what each press does; here is
 * only what stands where:
 *
 *   Fix the garden gate   Request 2 Find where it sticks                      Newer reply (down)
 *   what was said, whole
 *   [ a decision's question, its options, his own answer: straight in the card, no box ]
 *   3:31 PM  * Needs you  ...                                        Reply  ( Acknowledge )
 *
 * One line of head, the same before its thread is read and after: the thread's name alone, then the Request beside it (on a
 * narrow card under it, its room kept from the start). The row at the foot is there from the start too, and under a decision
 * it is that decision's own. His press puts Undo in the seat of Acknowledge and greys the card where it stands. The
 * thread's line, Description, tasks and parent are on its own page, which the name opens; Rename is in the menu.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { REPLY_SNOOZE, type OrgThread } from '@/api/org-threads';
import type { ContextMenuItem } from '@/components/common/ContextMenu';
import { ICON_COPY, ICON_PENCIL } from '@/components/common/Icons';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMinuteNow } from '@/utils/minute-clock';
import { copyTextRobust } from '@/utils/clipboard';
import { STAY_LIVE } from '@/utils/stay-live';
import { THREAD_GONE_HINT } from '@/utils/thread-link-facts';
import { fullTime } from '@/utils/time';
import { CardBoxMenu, CardMenuRows, type BoxSnooze } from '@/components/org/thread-card-box-menu';
import { clock } from '@/components/org/thread-card-text';
import { boxWord } from '@/components/org/ConversationStatus';
import { STATUS_LOOK, type ServedStatus5, type boxStatusOf } from '@/components/org/conversation-status';
import type { ReplyRef } from '@/components/org/drawn-keys';
import { REPLY_ROOM } from '@/components/org/card-live-words';
import { ACK_WORD } from '@/components/org/stay-words';
import { LightSeat } from '@/components/org/thread-light-seat';
import { CardWriteFailure } from '@/components/org/thread-write-failure';
import { useLeaveCard, type CardLeave } from '@/components/org/useLeaveCard';
import { useWordsEdit, WordsField } from '@/components/org/thread-words-edit';
import type { OrgThreadsState } from '@/components/org/useOrgThreads';
import { requestOfCard, requestTitle, type CardWords } from './chat-card-request';
import { LatestLink } from './chat-thread-card-foot';
import '@/styles/thread-requests.css';
import '@/styles/thread-light-chat.css';

/** What the card says and does, as chat-thread-card.tsx has it. */
export interface LighterCard {
  /** The thread as this chat reads it, or as the task that holds it does; none: not read yet, moved or gone. */
  t: OrgThread | undefined;
  /** Where a rename and a Snooze go; none: a thread of another task, which its own card changes. */
  state: OrgThreadsState | null;
  title: string; threadId: string;
  /** The name opens the thread; none: nothing opens it. */
  onOpen: (() => void) | null;
  /** A newer card of its thread stands below, or newer words on the thread's card. */
  newer: boolean;
  /** Where its Request is read from. */
  of: CardWords;
  /** Its words are still being written. */
  writing: boolean;
  merged: boolean;
  body: ReactNode;
  /** The decision it asks, whose own last row is the card's; none: the foot below. */
  decision: ReactNode;
  foot: LighterFoot;
  /** The row his Reply opens. */
  field: ReactNode;
}
export interface LighterFoot {
  /** What it says of itself: his to act on (a red dot), or a plain word. */
  needs: boolean; says: ReactNode;
  /** What his press on it left ("Acknowledged"): it and what it said before stand in one room, as wide as the wider of the two, so the menu beside it stays where it is. */
  did: boolean;
  /** How his words sent from it stand ("Waiting for an answer"), where the row has room beside what it says. */
  standing: ReactNode;
  failure: ReactNode; replyKey: ReactNode;
  ask: (() => void) | undefined; mark: boolean; undo: (() => void) | undefined; waiting: boolean;
  /** Words with nothing to press beside them ("Still working on this reply..."): they may take two lines. */
  alone: boolean;
}

type Said = NonNullable<ReturnType<typeof boxStatusOf>>;
/** What is his to act on. */
const HIS: ReadonlySet<Said['status']> = new Set(['read', 'decide']);

/**
 * What the row says of the card, one thing: what he did on it, else that it is his to act on, else its quiet line (newer
 * words, whose thread it is). `greyed`: the word of a card he is through with. Pure but for the clock.
 */
export function lighterSaysOf(c: { greyed: ReactNode; said: Said | null; line: string | null | undefined; asks: boolean; now: number }): Pick<LighterFoot, 'needs' | 'says' | 'did'> {
  if (c.greyed) return { needs: false, says: c.greyed, did: typeof c.greyed === 'string' && c.greyed.length <= ACK_WORD.length };
  if (c.asks && (!c.said || HIS.has(c.said.status))) return { needs: true, says: STATUS_LOOK.read.word, did: false };
  return { needs: false, says: (c.said?.until ? boxWord(c.said, c.now) : c.line) || (c.said && boxWord(c.said, c.now)), did: false };
}

export function LighterChatCard({ t, state, title, threadId, onOpen, newer, of, writing, merged, body, decision, foot, field }: LighterCard) {
  const rename = useWordsEdit<HTMLButtonElement>();
  const { words, at, turnAt, replies, box, ask, asks } = of;
  const request = useMemo(() => (t ? requestOfCard(t, { words, at, turnAt, replies, box, ask, asks }) : undefined), [t, words, at, turnAt, replies, box, ask, asks]);
  // Drawn before its Request could be known: the line it takes on a narrow card is kept for it from here on.
  const [late] = useState(!!onOpen && (!t || writing) && !request);
  const about = request && requestTitle(request, title);
  const rows = useLeanCallback((): ContextMenuItem[] => [
    ...(words.trim() ? [{ key: 'copy', label: 'Copy', icon: ICON_COPY, title: 'Copy the words of this message', onSelect: () => { void copyTextRobust(words); } }] : []),
    ...(t && state && !t.closed ? [{ key: 'rename', label: 'Rename', icon: ICON_PENCIL, title: 'Give this thread another name', onSelect: rename.start }] : []),
  ], [words, t, state]);
  return (
    <CardMenuRows.Provider value={rows}>
      <div className="chat-lighter">
        <div className="chat-lighter-head" data-testid="chat-thread-card-head" data-late={late && !request ? '' : undefined}>
          <span className="chat-lighter-name">
            {rename.editing && t && state
              ? <WordsField t={t} state={state} what="title" onDone={rename.done}>{title}</WordsField>
              : <button ref={rename.opener} type="button" className="btn btn-link btn-link-title" data-testid="chat-thread-card-title" {...STAY_LIVE} disabled={!onOpen} title={onOpen ? 'Open this thread' : THREAD_GONE_HINT} onClick={(e) => { e.stopPropagation(); onOpen?.(); }}>{title}</button>}
          </span>{' '}
          {request && <span className="chat-lighter-request" data-testid="chat-thread-card-request"><span className="chat-lighter-n">Request {request.n}</span>{about ? ` ${about}` : ''}</span>}
          {newer && onOpen && <span className="chat-lighter-newer"><LatestLink newer threadId={threadId} onOpen={onOpen} /></span>}
        </div>
        {merged && <p className="chat-lighter-note" data-testid="chat-thread-card-merged">Merged into this thread</p>}
        {body}
        {decision ?? <Foot t={t} state={state} at={writing ? '' : at} foot={foot} answer={replies?.[0]} />}
        {field}
      </div>
    </CardMenuRows.Provider>
  );
}

function Foot({ t, state, at, foot, answer: ref }: { t: OrgThread | undefined; state: OrgThreadsState | null; at: string; foot: LighterFoot; answer: ReplyRef | undefined }) {
  const now = useMinuteNow();
  const { needs, says, did, standing, failure, replyKey, ask, mark, undo, waiting, alone } = foot;
  // Its keys come with its thread and the end of the reply: their room is there before, so the row wraps from the start as it will.
  const soon = !t || !at;
  return (
    <div className="org-request-foot chat-lighter-foot" data-testid="chat-thread-card-foot">
      <span className="org-request-when">
        {at && <span className="chat-lighter-when" title={fullTime(at)}><When at={at} now={now} /></span>}
        {says && <span className="org-request-says chat-lighter-says" data-testid="chat-thread-card-says" aria-live="polite" data-needs={needs ? '' : undefined}>{needs || did ? <span className="chat-lighter-room" data-room={needs ? ACK_WORD : STATUS_LOOK.read.word}>{says}</span> : says}</span>}
      </span>
      {/* Its room from the start: the keys come with the end of the reply. */}
      {t && !alone && (state && ref ? <SnoozeMenu t={t} state={state} id={ref.id} /> : <CardBoxMenu live label={MORE} onShow={null} />)}
      {standing && <span className="chat-lighter-standing">{standing}</span>}
      {failure}
      {!alone && <span className="org-request-foot-end">
        {replyKey ?? (soon && REPLY_ROOM)}
        <LightSeat ask={ask} undo={undo} waiting={waiting} keep={!!replyKey || soon} testId="chat-thread-card-ack" mark={mark} />
      </span>}
    </div>
  );
}

/** When it was said: of a day before today, the day alone on a narrow card (`org-request-clock`), as in the list. */
function When({ at, now }: { at: string; now: number }) {
  const words = clock(at, now), cut = /^(.*[^\s,])(,? \d{1,2}:\d{2}.*)$/.exec(words);
  return cut ? <>{cut[1]}<span className="org-request-clock">{cut[2]}</span></> : <>{words}</>;
}

const MORE = 'More for this answer';
/** The menu of an answer the thread keeps by its own id: it can be put aside for a while, and brought back, as from its place in the list. */
function SnoozeMenu({ t, state, id }: { t: OrgThread; state: OrgThreadsState; id: string }) {
  const leave = useLeaveCard(state, t.id);
  return <><CardBoxMenu live label={MORE} onShow={null} snooze={snoozeOf(t, leave, id)} /><CardWriteFailure failure={leave.failure?.how === 'snooze' ? leave.failure : null} box={id} /></>;
}

/** None: it is not his to read now. */
function snoozeOf(t: OrgThread, leave: CardLeave, id: string): BoxSnooze | null {
  const status = (t as OrgThread & ServedStatus5).status5?.messages?.[id], waits = status === 'wait';
  type Holds = { replies?: Array<{ id?: string; text: string }> };
  const words = [t.opener, ...t.messages].flatMap((m) => (m as Holds | undefined)?.replies ?? []).find((r) => r.id === id)?.text;
  if (!words || (!waits && status !== 'read')) return null;
  return { waits, onSelect: () => void leave.patch({ snooze_replies: [waits ? { id, for: null } : { id, for: REPLY_SNOOZE, words }] }, id) };
}
