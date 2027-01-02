/**
 * One conversation in the Time view of the lighter cards (threads_light_card; ThreadTimeList.tsx draws it): over its Request's title
 * one quiet line with the thread it is in and that thread's latest, "1 to decide" and the thread's menu; under it a foot only
 * where it holds more than one answer, with the card's own keys (thread-light-foot.tsx) for the answers of this one Request.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { plainLine, snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { fullTime, timeAgo } from '@/utils/time';
import { boxGreyed } from './ack-stay';
import { useLastAnswer } from './last-answer';
import { useKeptByPress } from './kept-by-press';
import { useAckStaysOf } from './ack-stay-store';
import { ackEachBox } from './CardAckAll';
import { useCardFieldSlot, type CardFieldSlot } from './card-field-slot';
import { firstWords } from './card-field-target';
import { useCardIds } from './card-ids';
import { useHeadLine } from './ConversationStatus';
import { bringBack, leftIn } from './request-pieces';
import type { BoxReplyTo } from './thread-box-reply';
import type { CardBoxes } from './thread-card-boxes-model';
import type { OnFollowUp } from './thread-follow-up-send';
import { LightAckAll, pressesOn, type LightFootParts } from './thread-light-foot';
import { LightMenu } from './thread-light-head';
import { NewsKey } from './thread-light-news';
import { useItemDetails } from './thread-light-item-details';
import { LightReply } from './thread-light-reply';
import { LightTime } from './thread-light-words';
import { boxesIn, requestOf, type Conversation } from './thread-time-model';
import { drawnOnNodeCard } from './thread-tldr';
import { ThreadTitle } from './thread-words-edit';
import { CardWriteFailure } from './thread-write-failure';
import type { CardLeave } from './useLeaveCard';
import { useMinuteNow } from '@/utils/minute-clock';
import { newsPlaceOf } from './useNewsLater';
import { useParentTool } from './ThreadParentLine';
import type { OrgThreadsState } from './useOrgThreads';
import '@/styles/thread-light-foot.css';

const NO_THREADS: readonly OrgThread[] = [];
/** Its thread and that thread's latest line; `reply` opens the field for the thread where its foot has no key for it. */
export function LightFrom({ c, state, owner, now, leave, greyed, onCard, onFold, reply }: { c: Conversation; state: OrgThreadsState; /** The task that keeps the thread. */ owner: Task | undefined; now: number; leave: CardLeave; greyed: boolean; onCard: (key: Element) => void; /** Makes a read one its line again. */ onFold: (() => void) | null; reply: (() => void) | undefined }) {
  const { t } = c, boxes = boxesIn(c), [rename, setRename] = useState(0);
  // The messages of its Request: what comes under one of them waits for this item, and for no other of the thread.
  const asked = useMemo(() => newsPlaceOf(c), [c]);
  const line = useHeadLine(t, { drawn: drawnOnNodeCard({ boxes: { decision: null, open: boxes } }), answer: useLastAnswer(t) }), says = useCardIds()(line ?? '').trim();
  const details = useItemDetails(c, state, owner, now);
  const parent = useParentTool(t, state.threads ?? NO_THREADS, owner?.id);
  const minute = useMinuteNow(!!t.snoozed), snoozed = snoozedNow(t, minute) ? t.snoozed?.until : undefined;
  return (<>
    <div className="light-from" data-testid="thread-light-from">
      <span className="light-from-main">
        <span className="light-from-name">
          {rename ? <ThreadTitle t={t} state={state} rename={rename} onEnd={() => setRename(0)} />
            : <button type="button" className="btn btn-link btn-link-title light-from-title" data-testid="thread-time-card" title="Go to its card in the list" onClick={(e) => onCard(e.currentTarget)}>{t.title}</button>}
        </span>
      </span>
      {says && <span className="light-from-latest"><span className="light-from-dot">{'\u00a0\u00b7'} </span>{says}</span>}
      <NewsKey thread={t.id} ids={asked} />
      <span className="light-from-keys">
        {onFold && <DisclosureButton expanded className="light-from-fold" data-testid="thread-time-fold" aria-label="Show less" title="Show less" onClick={onFold} />}
        <LightMenu t={t} onRename={t.closed ? null : () => setRename((n) => n + 1)}
          tools={{ snooze: { current: snoozed, to: (until) => void leave.patch({ snooze: until }) }, details: details.tool, watch: { on: !!t.watched, turn: () => void state.update(t.id, { watch: !t.watched }) }, ...(reply ? { reply: () => reply } : {}), parent, unread: () => bringBack(leave, t, { open: boxes, earlier: [] }) }} />
      </span>
    </div>
    {details.shown}
    <CardWriteFailure failure={leave.failure} />
  </>);
}

/** Which conversation of its thread shows the field: a thread has one, with one set of words. */
export interface FieldHere { open: boolean; onOpen: (open: boolean) => void; /** The words he began for the thread show in this one. */ begins: boolean; /** There are some. */ wrote: boolean }

/** `slot`, telling the list of what stands sent in it too. At module level, so it holds no render (useLeanCallback.ts). */
const slotToo = (slot: CardFieldSlot, stands: { readonly current: BoxReplyTo['stood'] }): CardFieldSlot => ({ ...slot, sent: (s, on) => { slot.sent(s, on); stands.current?.(s, on); } });

/** The foot of `c`, and what opens its field from the menu; none on one that is read. */
export function useLightConversation({ c, boxes, owner, leave, now, onFollowUp, reply, field, decides }: {
  c: Conversation; boxes: CardBoxes<OrgThreadMessage>; owner: Task | undefined; leave: CardLeave; now: number; onFollowUp: OnFollowUp | undefined; reply: BoxReplyTo | null; field: FieldHere; /** It holds the decision its thread waits on. */ decides: boolean;
}): { foot: LightFootParts | undefined; openReply: (() => void) | undefined } {
  const { t } = c, own = useCardFieldSlot(), stands = useRef<BoxReplyTo['stood']>(undefined);
  stands.current = reply?.stood;
  // What he sends stands here at once, and is no item of its own beside it (thread-time-model.ts withoutStanding).
  const slot = useMemo(() => slotToo(own.slot, stands), [own.slot]);
  const sent = useRef(own.sent);
  useEffect(() => { sent.current = own.sent; }, [own.sent]);
  useEffect(() => () => { for (const s of sent.current) stands.current?.(s, false); }, []);
  const n = useAckStaysOf((m) => boxes.open.reduce((sum, b) => sum + leftIn(t, b, (a) => boxGreyed(m, t.id, a.id, a.at)), 0));
  // As he came to it: his press on one of two takes no row away.
  const many = useKeptByPress(t.id, `many ${c.id}`, false);
  // His press on several of them from the thread's card has its Undo here too.
  const pressed = useAckStaysOf((m) => pressesOn(m, t, boxes.open).length > 0);
  if (n + (decides ? 1 : 0) > 1 || pressed) many.current = true;
  // Read by his own press while he looks, it keeps its foot, where its Undo is.
  const live = useKeptByPress(t.id, `live ${c.id}`, false);
  // Words he began have their field here, read or not, or they would stand nowhere.
  if (!c.read || pressed || (field.begins && field.wrote)) live.current = true;
  if (!live.current) return { foot: undefined, openReply: undefined };
  return {
    foot: {
      reply: reply && onFollowUp ? <LightReply t={t} owner={owner} leave={leave} boxes={boxes} asks={decides} slot={{ ...own, slot }} now={now} reply={null} post={(text, images, box, press) => onFollowUp(t.id, text, images, box, undefined, undefined, press)} open={field.open} onOpen={field.onOpen} begins={field.begins} one={!many.current} /> : null,
      ack: many.current && !t.closed ? <LightAckAll t={t} boxes={boxes} unread={n} onAck={(p) => ackEachBox(leave, p)} /> : null,
    },
    openReply: reply && onFollowUp && !many.current && !field.open ? () => field.onOpen(true) : undefined,
  };
}

/** One he is through with, as a line: its Request, then its thread. One with words he began is never one (time-handled.tsx wroteIn). */
export function LightLine({ c, behind, now, onOpen }: { c: Conversation; /** The line it is behind says its thread. */ behind?: boolean | undefined; now: number; onOpen: () => void }) {
  const b = boxesIn(c)[0], n = b ? requestOf(c)?.n : undefined, words = firstWords(c.title ?? (b?.messages[0]?.text || plainLine(b?.text ?? '') || c.t.title), 40);
  return (
    <DisclosureButton expanded={false} block className="thread-time-line light-time-line" data-testid="thread-time-line" onClick={onOpen}
      trailing={<span className="thread-time-when" title={fullTime(c.at)}>{timeAgo(c.at, { now })}</span>}>
      <span className="thread-time-line-name">{n ? <span className="light-line-n">Request {n} </span> : null}{words}</span>
      {!behind && words !== firstWords(c.t.title, 40) && <span className="thread-time-line-words">{c.t.title}</span>}
    </DisclosureButton>
  );
}
