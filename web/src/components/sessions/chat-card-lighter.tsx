/**
 * A thread's part of a reply in the chat, drawn as the card that reads like a chat (experiment threads_light_card,
 * org/light-card.ts). chat-thread-card.tsx says all of what the card is and what each press does; here is only what stands where:
 *
 *   Find where it sticks   Fix the garden gate          the Request in bold, its thread in grey: a press opens it
 *                             ( Why does it stick... )  the words it answers, where the chat has them not right over it
 * * what was said, whole                                a dot while it is his to read
 *   [ a decision's question, its options, his own answer ]
 *   3:31 PM  ...                          ( Acknowledge )
 *                                 ( what he wrote here )
 *   [ the field                                       ]
 *
 * His press greys the card where it stands. Once he is through with it and it is out of sight, it is one row, "Acknowledged"
 * (chat-card-handled.tsx). The thread's line, Description, tasks and parent are on its own page; Rename is in the menu.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { ContextMenuItem } from '@/components/common/ContextMenu';
import { ICON_COPY, ICON_PENCIL } from '@/components/common/Icons';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMinuteNow } from '@/utils/minute-clock';
import { copyTextRobust } from '@/utils/clipboard';
import { STAY_LIVE } from '@/utils/stay-live';
import { THREAD_GONE_HINT } from '@/utils/thread-link-facts';
import { fullTime } from '@/utils/time';
import { CardBoxMenu, CardMenuRows } from '@/components/org/thread-card-box-menu';
import { clock } from '@/components/org/thread-card-text';
import { boxWord } from '@/components/org/ConversationStatus';
import { type ServedStatus5, type boxStatusOf } from '@/components/org/conversation-status';
import type { ReplyRef } from '@/components/org/drawn-keys';
import { ACK_STAY_MS } from '@/components/org/ack-stay';
import { StandsRing } from '@/components/org/stay-ring';
import { ACK_WORD } from '@/components/org/stay-words';
import { showsMenu } from '@/components/org/light-menu-on';
import { useReadySeat } from '@/components/org/light-ready-seat';
import { answerSnooze } from '@/components/org/thread-light-snooze';
import { LightSaid } from '@/components/org/thread-light-words';
import { LightSeat } from '@/components/org/thread-light-seat';
import { CardWriteFailure } from '@/components/org/thread-write-failure';
import { useLeaveCard } from '@/components/org/useLeaveCard';
import { useWordsEdit, WordsField } from '@/components/org/thread-words-edit';
import type { OrgThreadsState } from '@/components/org/useOrgThreads';
import { requestOfCard, requestTitle, type CardWords } from './chat-card-request';
import '@/styles/thread-requests.css';
import '@/styles/thread-light-card.css';
import '@/styles/thread-light-chat.css';

/** What the card says and does, as chat-thread-card.tsx has it. */
export interface LighterCard {
  /** The thread as this chat reads it, or as the task that holds it does; none: not read yet, moved or gone. */
  t: OrgThread | undefined;
  /** Where a rename and a Snooze go; none: a thread of another task, which its own card changes. */
  state: OrgThreadsState | null;
  title: string;
  /** The thread's name opens it; none: nothing opens it. */
  onOpen: (() => void) | null;
  /** Where its Request is read from. */
  of: CardWords & { /** Its words, and its row's time. */ words: string; at: string; replies?: readonly ReplyRef[] | undefined };
  /** His words it answers, by their id in the thread, where the chat says them nowhere right over it. */
  asked: string | undefined;
  /** Its words are still being written. */
  writing: boolean;
  merged: boolean;
  body: ReactNode;
  /** The decision it asks, whose own last row is the card's; none: the foot below. */
  decision: ReactNode;
  foot: LighterFoot;
  /** What he wrote from it, and the field under that; none: a decision that waits has its own. */
  sent: ReactNode; field: ReactNode;
  /** It stands ready in the line under his answer (useFieldWaits). */
  fieldWaits: boolean;
}
export interface LighterFoot {
  /** His to act on: a red dot before its first line, and no word. */
  needs: boolean;
  /** Its quiet line: until when he put it aside, whose thread it is, that its turn goes on. */
  says: ReactNode;
  /** He put it aside: it says until when, in the place of its time. */
  aside?: true;
  /** He is through with it: its row says so, in `word` where it ended with no act of his; `at`: since when, here on this page, for the ring of its minute. */
  done: { at: number | undefined; fold: () => void; word?: string | undefined } | null;
  standing: ReactNode; failure: ReactNode;
  ask: (() => void) | undefined; mark: boolean; undo: (() => void) | undefined; waiting: boolean;
  /** Words with nothing to press beside them ("Still working on this reply..."): they may take two lines. */
  alone: boolean;
}

type Said = NonNullable<ReturnType<typeof boxStatusOf>>;
/** What is his to act on. */
const HIS: ReadonlySet<Said['status']> = new Set(['read', 'decide']);

/** What the card says of itself, one thing: nothing once he is through with it (its row does), else that it is his to act on, else its quiet line. Pure but for the clock. */
export function lighterSaysOf(c: { greyed: boolean; said: Said | null; line: string | null | undefined; asks: boolean; now: number }): Pick<LighterFoot, 'needs' | 'says' | 'aside'> {
  if (c.greyed) return { needs: false, says: null };
  if (c.asks && (!c.said || HIS.has(c.said.status))) return { needs: true, says: null };
  return { needs: false, says: (c.said?.until ? boxWord(c.said, c.now, true) : c.line) || (c.said && !HIS.has(c.said.status) && boxWord(c.said, c.now)) || null, ...(c.said?.until ? { aside: true as const } : {}) };
}

/**
 * After words of his own in the decision's field, the card's field for his next sentence has no row yet: one coming in there moved the card below it
 * down. It stands in the line under his answer till he writes in it (light-ready-seat.ts). `answered`: he answered the decision; `used`: he writes in the field.
 */
export function useFieldWaits(answered: boolean, used: boolean): boolean {
  const [seen, setSeen] = useState(answered), waits = answered && !seen && !used;
  if (seen !== (answered && !waits)) setSeen(answered && !waits);
  return waits;
}

export function LighterChatCard({ t, state, title, onOpen, of, asked, writing, merged, body, decision, foot, sent, field, fieldWaits }: LighterCard) {
  const rename = useWordsEdit<HTMLButtonElement>(), now = useMinuteNow(), write = useRef<HTMLDivElement>(null);
  useReadySeat(write, !!field && fieldWaits);
  const { words, at, replies, reply, box, asks } = of;
  const request = useMemo(() => (t ? requestOfCard(t, { reply, box, asks }) : undefined), [t, reply, box, asks]);
  const name = request && requestTitle(request, title), over = asked && t?.messages.find((m) => m.id === asked);
  const rows = useLeanCallback((): ContextMenuItem[] => [
    ...(words.trim() ? [{ key: 'copy', label: 'Copy', icon: ICON_COPY, title: 'Copy the words of this message', onSelect: () => { void copyTextRobust(words); } }] : []),
    ...(t && state && !t.closed ? [{ key: 'rename', label: 'Rename thread', icon: ICON_PENCIL, title: 'Give this thread another name', onSelect: rename.start }] : []),
  ], [words, t, state]);
  return (
    <CardMenuRows.Provider value={rows}>
      <div className="chat-lighter">
        <div className="chat-lighter-head" data-testid="chat-thread-card-head">
          {name && <span className="chat-lighter-request" data-testid="chat-thread-card-request">{name}</span>}{' '}
          <span className="chat-lighter-name" data-alone={name ? undefined : ''}>
            {rename.editing && t && state
              ? <WordsField t={t} state={state} what="title" onDone={rename.done}>{title}</WordsField>
              : <button ref={rename.opener} type="button" className={`btn btn-link btn-link-title${name ? ' btn-link-quiet' : ''}`} data-testid="chat-thread-card-title" {...STAY_LIVE} disabled={!onOpen} title={onOpen ? 'Open this thread' : THREAD_GONE_HINT} onClick={(e) => { e.stopPropagation(); onOpen?.(); }}>{title}</button>}
          </span>
        </div>
        {merged && <p className="chat-lighter-note" data-testid="chat-thread-card-merged">Merged into this thread</p>}
        {over && t && <div data-testid="chat-thread-card-asked" {...STAY_LIVE}><LightSaid m={over} t={t} now={now} onShow={null} short /></div>}
        {/* A decision shows its own menu (thread-decision-box.tsx). */}
        <div className="chat-lighter-answer" onClick={decision ? undefined : showsMenu}>
          {foot.needs && <span className="chat-lighter-dot" role="img" aria-label="Not read" data-testid="chat-thread-card-dot" />}
          {body}
          {decision ?? <Foot t={t} state={state} at={writing ? '' : at} foot={foot} answer={replies?.[0]} now={now} />}
        </div>
        {sent}
        {field ? <div ref={write} className="org-request-foot is-own chat-lighter-write" data-ready={fieldWaits ? '' : undefined}><span className="org-request-foot-end">{field}</span></div> : !t && onOpen && <div className="org-request-foot is-own chat-lighter-write" aria-hidden="true" />}
      </div>
    </CardMenuRows.Provider>
  );
}

function Foot({ t, state, at, foot, answer: ref, now }: { t: OrgThread | undefined; state: OrgThreadsState | null; at: string; foot: LighterFoot; answer: ReplyRef | undefined; now: number }) {
  const { says, aside, done, standing, failure, ask, mark, undo, waiting, alone } = foot;
  return (
    <div className="org-request-foot chat-lighter-foot" data-testid="chat-thread-card-foot">
      {at && !aside && <span className="org-request-when" title={fullTime(at)}>{clock(at, now)}</span>}
      {says && <span className="chat-lighter-says" data-testid="chat-thread-card-says" aria-live="polite">{says}</span>}
      {t && !alone && (state && ref ? <SnoozeMenu t={t} state={state} id={ref.id} /> : <CardBoxMenu live label={MORE} onShow={null} />)}
      {standing}
      {failure}
      {!alone && <span className="org-request-foot-end">
        <LightSeat ask={ask} undo={undo} waiting={waiting} keep={false} testId="chat-thread-card-ack" mark={mark} />
        {done && <DoneKey {...done} />}
      </span>}
    </div>
  );
}

/** "Acknowledged" (`word`: how it ended with no act of his), with the minute it still stands greyed as a ring; a press folds it now. */
export function DoneKey({ at, fold, word = ACK_WORD }: { at: number | undefined; fold: () => void; word?: string | undefined }) {
  const until = at === undefined ? null : at + ACK_STAY_MS;
  return (
    // The second of two quick presses on Acknowledge lands here: it is none of this key's.
    <button type="button" className="btn btn-link btn-link-quiet org-request-did" data-testid="chat-thread-card-says" title="Hide now" {...STAY_LIVE} onClick={(e) => { e.stopPropagation(); if (e.detail < 2) fold(); }}>
      <span className="org-request-did-word">{word}</span>
      {until !== null && Date.now() < until && <StandsRing until={until} />}
    </button>
  );
}

/** A card he is through with: one row, which a press opens and shuts. */
export function HandledRow({ open, onToggle, word = ACK_WORD }: { open: boolean; onToggle: () => void; word?: string | undefined }) {
  return <div className="chat-lighter-handled"><DisclosureButton expanded={open} inline data-testid="chat-thread-card-fold-key" {...STAY_LIVE} onClick={(e) => { e.stopPropagation(); onToggle(); }}>{word}</DisclosureButton></div>;
}

const MORE = 'More for this answer';
/** The menu of an answer the thread keeps by its own id: it can be put aside for a while, and brought back, as from its place in the list. */
function SnoozeMenu({ t, state, id }: { t: OrgThread; state: OrgThreadsState; id: string }) {
  const leave = useLeaveCard(state, t.id);
  return <><CardBoxMenu live label={MORE} onShow={null} snooze={answerSnooze(t, leave, id, (t as OrgThread & ServedStatus5).status5?.messages?.[id])} /><CardWriteFailure failure={leave.failure?.how === 'snooze' ? leave.failure : null} box={id} /></>;
}
