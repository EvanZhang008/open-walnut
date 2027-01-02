/**
 * One Response of a Request as a message of its own (request-each.ts): its words, then one row with when it was said, its
 * status, and, while he has not read it, its own Acknowledge, which reads that one and nothing beside it; read, its menu, which
 * marks it unread again. What he had read
 * as the card was drawn stands behind one row in its place (request-folds.tsx AckLine), and opens there; his press folds nothing under his eyes.
 */
import { useContext, useRef, type ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { boxGreyed, cardGreyed, readBefore, readByAnswer } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { EACH_ROWS } from './leave-motion-names';
import { CardAside, MESSAGE_KEYS } from './message-keys';
import { DecisionAckPlace, DecisionSeat, useAckSeat } from './decision-ack-key';
import { needsHimBy } from './conversation-status';
import { eachWord, type Each } from './request-each';
import { useHadOnScreen, type Drawn } from './had-on-screen';
import { messageOf } from './long-answer';
import { BoxAloneContext, useBoxStay } from './stay-label';
import { StayRing } from './stay-ring';
import { CardBoxMenu } from './thread-card-box-menu';
import { ackAnswersPatch } from './thread-card-ack';
import { CardWriteFailure } from './thread-write-failure';
import { seenFrom } from '@open-walnut/thread-view';
import { markUnread, type CardLeave } from './useLeaveCard';

interface EachProps {
  t: OrgThread; each: Each; leave: CardLeave;
  /** His Acknowledge of the whole Request read it in this visit. */
  read: boolean;
  /** It has a menu of its own once he is through with it: the Request has more messages than this. */
  menu: boolean;
  /** The Request's one key, where this is the only Response he has not read: it stands here (and what his press on it left). */
  only: ReactNode;
  /** The Request holds others he has not read: what one press on several left stands in the row of the last of them, not at the Request's end. */
  apart: boolean;
  when: ReactNode;
  children: ReactNode;
}

/** What a Response says of itself now, his presses of this visit counted: the one judge of it, for each way to draw one (thread-light-answer.tsx). `read`: a press on the whole Request read it. */
export function useEach(t: OrgThread, each: Each, read: boolean) {
  // The name his press was made by: once the server says it is read, nothing is left to name.
  const pressed = useRef(each.acks);
  if (each.acks.length) pressed.current = each.acks;
  const own = pressed.current[0] ?? each.own;
  // Only what a press on this one greyed: a press on the whole card has its label at the card's. With no card around it (Time by
  // conversation) the last of its presses greys the thread whole, and each still says its own, with its own Undo (2026-12-26: both lost theirs);
  // in a card, each he read before that last press does.
  const alone = useContext(BoxAloneContext);
  const mine = useAckStaysOf((m) => !!own && (boxGreyed(m, t.id, own.id, own.at) || readBefore(m, t.id, own.id) || (alone && cardGreyed(m, t.id) && !!m.stays.get(t.id)?.boxes.has(own.id))));
  const stay = useBoxStay(t.id, mine ? own!.id : undefined, own?.at, EACH_ROWS);
  // Taken by another's write, the card was read by no press: what it holds unread says nothing of itself, and has no key.
  const aside = useContext(CardAside), gone = aside === 'gone';
  // One he had put aside is read by its own key alone: a press on the whole card, or on its decision, leaves its time (request-replied.ts hadBefore).
  const done = stay.on || (read && !gone && each.status !== 'wait');
  const now = done && each.status === 'read' ? 'acknowledged' : each.status;
  const status = !aside || !now || !needsHimBy(now) ? now : gone ? undefined : 'wait';
  // His answer to a question of the card read it, and the card is drawn as it stood then: the server's word may be over it already and the act
  // that says how is not, so it said "Acknowledged" till he left (2027-01-01).
  const answered = useAckStaysOf((m) => readByAnswer(m, t.id, own?.id, each.reply?.id)) && !each.unread && !each.ended;
  const replied = stay.followed || !!each.replied || (answered && (each.status === 'acknowledged' || (done && each.status === 'read')));
  return { own, names: pressed.current, stay, done, status, replied, gone, needs: status === 'read' || status === 'decide' };
}

/**
 * An answer his to read, or a question he is asked, as had-on-screen.ts watches it; null: neither. A newer answer that says an older one
 * whole is drawn alone and its key reads both (request-each.ts eachOf), so with it he has had both.
 */
export const watchedAs = (t: OrgThread, each: Each, needs: boolean): Drawn | null =>
  (!needs ? null : each.status === 'decide' ? asked(t, each.stands ?? askOf(t)) : { thread: t.id, ids: [messageOf(each)], ...(each.holds ? { also: each.holds } : {}), at: each.reply?.at ?? each.own?.at });
/** The question the box of `t` asks him, as the same. */
export const asksAs = (t: OrgThread): Drawn => asked(t, askOf(t));
/** The newest asking of what `t` waits on. */
const askOf = (t: OrgThread): { id?: string; at?: string | undefined } =>
  [t.opener, ...t.messages].flatMap((m) => (m as { replies?: ThreadReply[] } | undefined)?.replies ?? []).filter((r) => r.kind === 'ask' && (t.askId ? r.askId === t.askId : r.at === t.needsAt)).sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? { at: t.needsAt };
/** Each question of a card by its own name, for a card may ask several. */
const asked = (t: OrgThread, r: { id?: string; at?: string | undefined }): Drawn => ({ thread: t.id, ids: [r.id ?? `asks ${r.at ?? ''}`], at: r.at, decides: true });

export function EachResponse({ t, each, leave, read, menu, only, apart, when, children }: EachProps) {
  const { own, names, stay, done, status: said, replied, gone, needs: waits } = useEach(t, each, read);
  const root = useRef<HTMLDivElement>(null);
  useHadOnScreen(root, watchedAs(t, each, waits));
  // The question it asks, closed without choosing: in the seat every message has its Acknowledge in (decision-ack-key.tsx).
  const [seat, placeSeat] = useAckSeat(), status = seat?.acked ? 'acknowledged' : said, needs = waits && !seat?.acked;
  // Its own press, his last one: Undo and Clear all stand here. Read by an earlier one, or with others by one key, it says its word in its row.
  const ends = apart && !!stay.end && (stay.end === own?.id || names.some((a) => a.id === stay.end));
  const label = stay.on && stay.last > 0 && (ends || stay.last <= Math.max(1, names.length)) ? stay.label : null;
  const end = only ?? (stay.on ? label : each.acks.length > 0 && !done && !gone ? (
    <button type="button" className={MESSAGE_KEYS.ack} data-testid="org-response-ack" onClick={() => void leave.patch(ackAnswersPatch(each.acks), own!.id)}>Acknowledge</button>
  ) : null);
  // Read, whenever that was: brought back from its menu. In the row his Undo stands in, that does it.
  const more = menu && each.unread && !end && !gone ? <CardBoxMenu live label="More for this message" onShow={null} onUnread={() => markUnread(leave, each.unread!, own!.id)} /> : null;
  // When it was said, a question's too, which has no Acknowledge to name it: words with no time are taken for ones never shown (had-on-screen.ts newsUnseen).
  const from = each.own ?? each.stands ?? each.reply;
  const says = !!status && !each.untouched && !label && !(only && done);
  return (
    <div ref={root} className="org-request-response" data-testid="org-request-response" data-each={status} data-needs-him={needs ? '' : undefined} data-reply={own?.id} data-said-at={from && seenFrom(from)} {...(status === 'acknowledged' ? { 'data-read': '' } : {})}>
      <DecisionAckPlace.Provider value={placeSeat}>{children}</DecisionAckPlace.Provider>
      <div className="org-request-foot">
        <span className="org-request-when">{when}{says && <> <span className="org-request-dot">{'\u00b7'}</span> <span className="org-request-says" data-needs={needs ? '' : undefined}>{eachWord(status, each.ended, replied, each.later)}</span></>}</span>
        {/* Read by his press on the whole card too: the ring knows which of its messages that press read. */}
        {says && !needs && <StayRing threadId={t.id} names={names.map((a) => a.id)} row />}
        {own && !only && <CardWriteFailure failure={leave.failure} box={own.id} />}
        <span className="org-request-foot-end">{seat && !gone && <DecisionSeat seat={seat} />}{end ?? more}</span>
      </div>
    </div>
  );
}
