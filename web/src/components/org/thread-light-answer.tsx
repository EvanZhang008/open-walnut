/**
 * One answer of a Request on the lighter card (threads_light_card; light-card.ts): its words, then one row, the same under
 * every answer. At the left when it was said, its status and its ···; at the right its own Reply and its Acknowledge. His press
 * puts Undo in the seat of Acknowledge and greys the answer where it stands: nothing on the card moves. What he sends from its
 * Reply stands under it, in the room its field had, till the card is drawn anew (sent-in-place.ts). What it says of itself, and
 * what a press on it names, are the same as on today's card (EachResponse.tsx useEach).
 */
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { REPLY_SNOOZE, type OrgThread, type OrgThreadMessage } from '@/api/org-threads';
import { STAY_LIVE } from '@/utils/stay-live';
import { fullTime } from '@/utils/time';
import { useAckStaysOf } from './ack-stay-store';
import { StandReadyContext } from './card-field-slot';
import { LiveWhen } from './card-live-words';
import { useEach } from './EachResponse';
import { MESSAGE_KEYS } from './message-keys';
import { eachWord, type Each } from './request-each';
import { ackAnswersPatch } from './thread-card-ack';
import { CardBoxMenu, type BoxSnooze } from './thread-card-box-menu';
import type { CardBox } from './thread-card-boxes-model';
import { LightTime } from './thread-light-words';
import { answerDraftKey } from './thread-box-draft';
import { useBoxReply, type BoxReplyTo } from './thread-box-reply';
import { CardWriteFailure } from './thread-write-failure';
import { markUnread, type CardLeave } from './useLeaveCard';

type Box = CardBox<OrgThreadMessage>;

/** The one answer of a Request he has not read: its press reads the Request's box whole, under the box's own name. */
export interface LoneAck { acks: Each['acks']; id: string; stay: ReturnType<typeof useEach>['stay'] }

/**
 * The answers one press on "Acknowledge all" read, by name, on a card whose foot has that key (thread-light-foot.tsx): its one Undo
 * is there, so none of them has a second one for the same press.
 */
export const ReadTogether = createContext<{ current: ReadonlySet<string> } | null>(null);

/** The words of the reply `id` of `t` as the thread keeps them: what the server holds a Snooze to. */
function storedWords(t: OrgThread, id: string): string | undefined {
  const opener = t.opener as { id?: string; text?: string; replies?: Array<{ id?: string; text: string }> } | undefined;
  if (opener?.id === id) return opener.text;
  for (const from of [...t.messages, opener]) {
    const r = (from as typeof opener)?.replies?.find((x) => x.id === id);
    if (r) return r.text;
  }
  return undefined;
}

/** Puts this one answer aside for a while, or brings it back. */
function snoozeOf(t: OrgThread, each: Each, leave: CardLeave): BoxSnooze | null {
  const id = each.reply?.id, waits = each.status === 'wait', words = id && storedWords(t, id);
  if (!id || !words || (!waits && each.status !== 'read')) return null;
  return { waits, onSelect: () => void leave.patch({ snooze_replies: [waits ? { id, for: null } : { id, for: REPLY_SNOOZE, words }] }, each.own?.id) };
}

interface Props {
  t: OrgThread; each: Each; leave: CardLeave; now: number;
  /** The box the card draws it in, and the answer itself. */
  b: Box; p: Box;
  /** The Request it is in. */
  request: string;
  to: BoxReplyTo | null;
  read: boolean;
  lone: LoneAck | null;
  /** It asks him to choose: his own answer is the last of its options, so it has no Reply. */
  asks: boolean;
  /** It is still being written. */
  live: boolean;
  /** An answer stands right over it: a line between the two. */
  follows: boolean;
  onShow: (() => void) | null;
  /** The Snooze of the Request, where this is all there is in it and the answer has no name of its own. */
  snooze: BoxSnooze | null;
  children: ReactNode;
}

/** An answer's own Reply: `to`, what he sends from it standing with its time in front. At module level, so it holds no render (useLeanCallback.ts). */
const repliesIn = (to: BoxReplyTo, request: Parameters<typeof LightAnswer>[0]['request'], now: number): BoxReplyTo => ({ ...to, stays: true, request, keyClass: 'btn-message', lead: (s) => <LightTime at={s.at} now={now} you /> });

export function LightAnswer({ t, each, leave, now, b, p, request, to, read, lone, asks, live, follows, onShow, snooze, children }: Props) {
  const { own, names, stay: mine, done: pressed, status, needs } = useEach(t, each, read);
  const foot = useContext(ReadTogether);
  // The press on a lone answer names the box too, so its Undo is the Request's.
  const was = useRef<readonly string[]>([]);
  if ((each.acks.length || lone?.acks.length) && !pressed && !lone?.stay.on) was.current = [...names, ...(lone?.acks ?? [])].map((a) => a.id);
  const stay = lone && !mine.undo ? lone.stay : mine;
  const done = pressed || (!!lone && (lone.stay.on || !!lone.stay.whole));
  // One press that read several has one Undo, in the row of the last of them.
  const undo = stay.undo && (stay.undo.boxes.length > 0 && stay.undo.boxes.every((x) => was.current.includes(x)) ? stay.undo.run : stay.last > 0 && !foot ? stay.undo.run : undefined);
  const together = !!foot && was.current.some((x) => foot.current.has(x));
  const waiting = useAckStaysOf((m) => done && !!m.stays.get(t.id)?.pending);
  const back = !done && !each.replied && !each.ended && each.unread && own ? () => markUnread(leave, each.unread!, own.id) : undefined;
  const replies = useMemo(() => to && repliesIn(to, request, now), [to, request, now]);
  const reply = useBoxReply(t, p, live || asks ? null : replies, [p], undefined, answerDraftKey(t.id, p, each.reply));
  // An older server says no status of an answer: his press alone does.
  const says = done && (each.status === 'read' || each.status === 'wait' || (!each.status && read)) ? 'acknowledged' : status;
  // One he put aside asks nothing of him, and has its key all the same, as on today's card: he may be through with it now.
  const acks = each.status === 'wait' && !each.acks.length && own ? [own] : each.acks;
  const ask = acks.length > 0 && !done ? () => void leave.patch(ackAnswersPatch(lone?.acks ?? acks), lone?.id ?? own!.id) : undefined;
  return (
    <StandReadyContext.Provider value={reply.standReady}>
      <div className="org-request-response" data-testid="org-request-response" data-each={says} data-needs-him={needs && !done ? '' : undefined} data-reply={own?.id} data-follows={follows ? '' : undefined} {...(says === 'acknowledged' ? { 'data-read': '' } : {})} {...(done ? mine.attrs : {})}>
        {children}
        <div className="org-request-foot">
          <span className="org-request-when">
            <span title={p.at ? fullTime(p.at) : undefined}><LiveWhen t={t} live={live}>{p.at ? <LightTime at={p.at} now={now} /> : ''}</LiveWhen></span>
            {says && !each.untouched && <span className="org-request-says" aria-live="polite" data-needs={needs && !done ? '' : undefined}>{eachWord(says, each.ended, stay.followed || each.replied, each.later)}</span>}
          </span>
          {!live && <CardBoxMenu live label="More for this answer" onShow={onShow} snooze={each.reply ? snoozeOf(t, each, leave) : snooze} copy={p.text?.trim() ? p.text : null} />}
          {own && <CardWriteFailure failure={leave.failure} box={lone?.id ?? own.id} />}
          <span className="org-request-foot-end">
            {reply.key}
            <Seat ask={ask} undo={(together ? undefined : undo) ?? back} waiting={waiting && !undo} keep={!!reply.key} />
          </span>
        </div>
        {reply.field}
      </div>
    </StandReadyContext.Provider>
  );
}

const ONE = { press: 'Acknowledge', undo: 'Undo', room: 'Acknowledge' };

/**
 * The seat at the row's end: Acknowledge, then Undo, one key all the while, so the focus stays on it and nothing beside it moves.
 * `waiting`: his press is on its way and has no Undo yet; one he makes now goes as soon as it has. With neither, `keep` holds the
 * room, so Reply is in the same place on every answer. The widest word it says keeps the seat's width (`.btn-reserve`).
 */
export function Seat({ ask, undo, waiting, keep, words = ONE, testId = 'org-response-ack', size = 'btn-message', title }: { /** What its press leaves alone. */ title?: string | undefined; ask: (() => void) | undefined; undo: (() => void) | undefined; waiting: boolean; keep: boolean; /** What it says before his press and after it, and the widest it said while he looks. */ words?: { press: string; undo: string; room: string }; testId?: string; /** Its size: under one message, or at the card's foot. */ size?: 'btn-message' | 'btn-foot' }) {
  const wants = useRef(false);
  useEffect(() => { if (wants.current && undo) { wants.current = false; undo(); } if (!waiting && !undo) wants.current = false; }, [undo, waiting]);
  if (!ask && !undo && !waiting) return keep ? <span className={`btn btn-sm btn-ghost ${size} org-request-seat`} aria-hidden="true"><span className="btn-reserve" data-r1={words.room} /></span> : null;
  return ask
    ? <button key="seat" type="button" className={`${MESSAGE_KEYS.ack} btn-outline ${size} org-request-seat`} data-testid={testId} title={title} onClick={ask}><span className="btn-reserve" data-r1={words.room}><span>{words.press}</span></span></button>
    : <button key="seat" type="button" className={`btn btn-sm btn-outline ${size} thread-ack-stay-key org-request-seat`} data-testid="thread-ack-stay-undo" {...STAY_LIVE} onClick={() => { if (undo) undo(); else wants.current = true; }}><span className="btn-reserve" data-r1={words.room}><span>{words.undo}</span></span></button>;
}
