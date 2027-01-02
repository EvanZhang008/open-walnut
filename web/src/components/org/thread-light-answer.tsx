/**
 * One answer of a Request on the lighter card (threads_light_card; light-card.ts): its words, then one row, the same under
 * every answer. At the left when it was said and its ···; at the right its Acknowledge. A red dot before its first line says it is not
 * read (thread-light-card.css). His press puts Undo and "Acknowledged" there and greys the answer where it stands: nothing on the
 * card moves. He writes in the one field of its Request (RequestCard.tsx). What it says of itself, and what a press on it names, are the same as on today's card (EachResponse.tsx useEach).
 */
import { createContext, useContext, useRef, type ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { OPENS_ABOVE } from '@/hooks/scroll-anchor-rows';
import { STAY_LIVE } from '@/utils/stay-live';
import { fullTime, pointInTimeBrief } from '@/utils/time';
import { cardGreyed, undoOf } from './ack-stay';
import { useAckStaysFor, useAckStaysOf } from './ack-stay-store';
import { AckUndoContext } from './useAckStay';
import { useKeptByPress } from './kept-by-press';
import { LiveWhen } from './card-live-words';
import { useEach, watchedAs } from './EachResponse';
import { useHadOnScreen } from './had-on-screen';
import { DecisionAckPlace, DecisionSeat, useAckSeat } from './decision-ack-key';
import { Seat } from './message-seat';
import { eachWord, type Each } from './request-each';
import { noActOfHis } from './decision-ended';
import { ACK_WORD } from './stay-words';
import { showsMenu } from './light-menu-on';
import { StandsRing, StayRing } from './stay-ring';
import { ackAnswersPatch } from './thread-card-ack';
import { CardBoxMenu, type BoxSnooze } from './thread-card-box-menu';
import type { CardBox } from './thread-card-boxes-model';
import { answerSnooze } from './thread-light-snooze';
import { keptReply } from './request-pieces';
import { LightTime } from './thread-light-words';
import { CardWriteFailure } from './thread-write-failure';
import { seenFrom } from '@open-walnut/thread-view';
import { markUnread, type CardLeave } from './useLeaveCard';

type Box = CardBox<OrgThreadMessage>;

/** The one answer of a Request he has not read: its press reads the Request's box whole, under the box's own name. */
export interface LoneAck { acks: Each['acks']; id: string; stay: ReturnType<typeof useEach>['stay'] }

/**
 * The answers one press on "Acknowledge all" read, by name, on a card whose foot has that key (thread-light-foot.tsx): its one Undo
 * is there, so none of them has a second one for the same press.
 */
export const ReadTogether = createContext<{ current: ReadonlySet<string> } | null>(null);

interface Props {
  t: OrgThread; each: Each; leave: CardLeave; now: number;
  /** The box the card draws it in, and the answer itself. */
  b: Box; p: Box;
  read: boolean;
  lone: LoneAck | null;
  /** It asks him to choose: his own answer is the last of its options, so it has no Reply. */
  asks: boolean;
  /** It asked, and he answered it here: its options stand with his pick marked, so its foot says "Replied" alone, in the one row it had. */
  gave: boolean;
  /** When the minute it stands for after that answer is over. */
  until: number | null;
  /** Puts it in the line of what is handled now, by a press on "Acknowledged"; null: it stands for no minute. */
  fold: (() => void) | null;
  /** He opened the line it is in: its time alone stands under it, and its menu brings it back. */
  past: boolean;
  /** It is still being written. */
  live: boolean;
  /** An answer stands right over it: a line between the two. */
  follows: boolean;
  onShow: (() => void) | null;
  /** The Snooze of the Request, where this is all there is in it and the answer has no name of its own. */
  snooze: BoxSnooze | null;
  children: ReactNode;
}

export function LightAnswer({ t, each, leave, now, b, p, read, lone, asks, gave, until: ends, fold, past, live, follows, onShow, snooze, children }: Props) {
  const { own, names, stay: mine, done: pressed, status, replied, gone, needs } = useEach(t, each, read);
  const foot = useContext(ReadTogether), root = useRef<HTMLDivElement>(null);
  useHadOnScreen(root, watchedAs(t, each, needs));
  // The press on a lone answer names the box too, so its Undo is the Request's.
  const was = useKeptByPress<readonly string[]>(t.id, own && `answer ${own.id}`, []);
  if ((each.acks.length || lone?.acks.length) && !pressed && !lone?.stay.on) was.current = [...names, ...(lone?.acks ?? [])].map((a) => a.id);
  // Of a card his press greyed whole: once the server has the press its answer asks nothing and no row is the card's own, and the press that read this one is still his to take back.
  const takeBack = useContext(AckUndoContext), all = useAckStaysOf((m) => !!own && cardGreyed(m, t.id)), held = useAckStaysFor(all ? t.id : ''), wide = all ? undoOf(held, t.id, own!.id, true) : undefined;
  const near = lone && !mine.undo ? lone.stay : mine, stay = near.undo || !wide || !takeBack ? near : { ...near, undo: { run: () => takeBack(t.id, own!.id), boxes: wide.boxes } };
  const done = pressed || (!!lone && (lone.stay.on || !!lone.stay.whole));
  // The question it asks, closed without choosing: in the same seat (decision-ack-key.tsx).
  const [seat, placeSeat] = useAckSeat();
  const together = !!foot && [...was.current, ...(own ? [own.id] : [])].some((x) => foot.current.has(x));
  // One press that read several has one Undo, at the foot that has them all; with none here that has, in each row it read. The card's own press is the foot's.
  const reads = stay.undo?.boxes ?? [], undo = stay.undo && ((reads.length > 0 && reads.every((x) => was.current.includes(x))) || (stay.last > 0 && !(reads.length ? together : foot)) ? stay.undo.run : undefined);
  const filing = useAckStaysOf((m) => !!m.stays.get(t.id)?.pending), waiting = done && filing;
  // Read with others by the foot's press it has a way back of its own beside the foot's: that one brings all of them back, this one it alone, once the server has the press.
  const alone = together && !filing && (done || status === 'acknowledged') && !replied && !each.ended && own ? () => markUnread(leave, [own.id], own.id) : undefined;
  const back = !gone && !done && !replied && !each.ended && each.unread && own ? () => markUnread(leave, each.unread!, own.id) : undefined;
  // An older server says no status of an answer: his press alone does.
  const says = seat?.acked || done && (each.status === 'read' || each.status === 'wait' || (!each.status && read)) ? 'acknowledged' : status;
  // Put aside, it says until when in the place of its time, and is grey as one he is through with: it alone, never its Request.
  const kept = says === 'wait' ? each.reply?.id ?? each.own?.id : undefined, until = kept && keptReply(t, kept)?.snoozed?.until;
  // One he put aside asks nothing of him, and has its key all the same, as on today's card: he may be through with it now.
  const acks = each.status === 'wait' && !each.acks.length && own ? [own] : each.acks;
  // What he did with it, at the end of its row. One that waits for him says so by its dot alone, and one in the line of what is handled is under
  // that line's word, but for one he did nothing with (decision-ended.ts noActOfHis).
  const handled = past && says === 'acknowledged' && !each.ended?.lost;
  const word = says && (!handled || noActOfHis(each)) && !each.untouched && !until && (done || !needs || seat?.acked) ? (says === 'acknowledged' && !each.later && (!each.ended || (each.ended.how === 'replied' && !each.ended.lost)) ? ACK_WORD : eachWord(says, each.ended, false, each.later)) : null;
  const ask = acks.length > 0 && !done && !gone ? () => void leave.patch(ackAnswersPatch(lone?.acks ?? acks), lone?.id ?? own!.id) : undefined;
  return (
      <div ref={root} className="org-request-response" data-testid="org-request-response" onClick={showsMenu} data-each={says} data-until={until ? '' : undefined} data-needs-him={needs && !done && !seat?.acked ? '' : undefined} data-reply={own?.id} data-said-at={own ? seenFrom(own) : p.at || undefined} data-follows={follows ? '' : undefined} data-asks={asks || gave ? '' : undefined} {...(says === 'acknowledged' || says === 'wait' ? { 'data-read': '' } : {})} {...(done ? mine.attrs : {})}>
        <DecisionAckPlace.Provider value={placeSeat}>{children}</DecisionAckPlace.Provider>
        <div className="org-request-foot">
          <span className="org-request-when">
            {!until && <span title={p.at ? fullTime(p.at) : undefined}><LiveWhen t={t} live={live}>{p.at ? <LightTime at={p.at} now={now} /> : ''}</LiveWhen></span>}
            {until && <span className="org-request-says" {...(until ? { title: `Said ${fullTime(p.at)}` } : {})}>{`${eachWord('wait')} until ${pointInTimeBrief(until, { now })}`}</span>}
          </span>
          {!live && <CardBoxMenu live label="More for this answer" onShow={onShow} onUnread={handled && !gone ? undo ?? back ?? (stay.undo && own ? () => markUnread(leave, [own.id], own.id) : null) : null} snooze={gone ? null : each.reply ? answerSnooze(t, leave, each.reply.id, each.status, each.own?.id) : snooze} copy={p.text?.trim() ? p.text : null} />}
          {own && <CardWriteFailure failure={leave.failure} box={lone?.id ?? own.id} />}
          <span className="org-request-foot-end">
            {gone || (handled && !seat?.undo) ? null : seat?.press || seat?.undo ? <DecisionSeat seat={seat} /> : <Seat ask={ask} undo={(together ? alone : undo) ?? back} waiting={waiting && !undo} keep={false} />}
            {word && <Did fold={fold}><span className="org-request-did-word">{word}</span>{gave && ends ? <StandsRing until={ends} /> : <StayRing threadId={t.id} names={was.current} row />}</Did>}
          </span>
        </div>
      </div>
  );
}

/** "Acknowledged" at the end of a row, with the time it has left: a key that folds it now, while it stands for that time alone. */
export function Did({ fold, children }: { fold: (() => void) | null; children: ReactNode }) {
  return fold
    ? <button type="button" className="btn btn-link btn-link-quiet org-request-did" data-testid="org-response-fold" title="Hide now" {...{ [OPENS_ABOVE]: '' }} {...STAY_LIVE} onClick={fold}>{children}</button>
    : <span className="org-request-did" aria-live="polite" {...{ [OPENS_ABOVE]: '' }}>{children}</span>;
}
