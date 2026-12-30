/**
 * The quiet foot line of a chat thread card with nothing to press and nothing read (chat-thread-card.tsx;
 * its look per standing: chat-thread-card-model.ts PART_FOOTS). One line in the box foot's own look
 * (org-thread-entry-meta, its words in the time line's quiet class), its link a plain inline link, as
 * the card's title is: "Updated · Latest reply" when newer words replaced these, the thread's state
 * word when its box is on the card with no key, "Not on the card · Open thread" when no box holds them.
 * While the card is white, its Acknowledge (the card's seen mark: chat-thread-card-grey.ts SEEN_BY)
 * stands after the Reply key, as in the Threads list; once greyed, the label stands there instead, one key
 * tall. The keys' seat keeps from the start the room its widest label takes ("Acknowledged" with its Undo:
 * SeatRoom), so a press moves nothing at any width of the chat (at 337 px the label once wrapped the
 * line and moved every card below by 22 px), and the line's words and link stay where they were.
 *
 * "Latest reply" goes to the newest card of the same thread drawn after this one in the same chat
 * history (by the thread it is now, `data-now-id`, so a merged thread's cards count): scrolled to and
 * its title focused. No such card in this chat: the thread opens where the title opens it.
 */
import type { MouseEvent, ReactNode } from 'react';
import { log } from '@/utils/log';
import { jumpTo } from '@/hooks/scroll-jump';
import { jumpBlock } from '@/utils/chat-room';
import { LATEST_WORDS, NEWER_WORDS, OPEN_WORDS, type FootLook } from './chat-thread-card-model';
import { STAY_LIVE } from '@/utils/stay-live';
import { ICON_ARROW_DOWN, ICON_CHECK } from '@/components/common/Icons';
import { ACK_WORD, UNDO_WORD } from '@/components/org/stay-words';
import { MESSAGE_KEYS } from '@/components/org/message-keys';
import { REPLY_WORDS } from './chat-card-reply-model';

/** Every chat thread card, as the card marks its frame. */
export const CHAT_CARD_ROWS = '[data-testid="chat-thread-card"]';
/** The chat history a card is drawn in: the session's own list, else the page. */
const HISTORY = '.session-history';

/** The newest card of thread `threadId` drawn after `own` in its chat history, or null. */
export function latestCardAfter(own: Element, threadId: string): HTMLElement | null {
  const scope: ParentNode = own.closest(HISTORY) ?? own.ownerDocument;
  const cards = Array.from(scope.querySelectorAll<HTMLElement>(CHAT_CARD_ROWS)).filter((el) => el.dataset.nowId === threadId);
  const last = cards[cards.length - 1];
  return last && last !== own && !!(own.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING) ? last : null;
}

/**
 * How his words sent from the card stand, in the room its foot has left: over the room of the status it takes the
 * place of (`over`), as wide as the row allows and cut there, so it neither wraps the keys nor grows the card.
 */
export function FootStanding({ over = null, children }: { over?: ReactNode; children: ReactNode }) {
  return <span className={`chat-thread-card-standing${over ? ' is-over' : ''}`}>{over}{children}</span>;
}

/**
 * The "Latest reply" link (a quiet foot line's, a light card's: chat-thread-card-light.tsx): scrolls the
 * chat to the newest card of thread `threadId` drawn after its own card, its title focused; none such in
 * this chat: the thread opens where the title opens it (`onOpen`). `quiet`: the family's quiet link, as
 * the light card's title beside it (buttons.css .btn-link-quiet). `newer`: "Newer reply" with an arrow, at the end of the
 * lighter card's head (chat-card-lighter.tsx), a key by itself and no link in a sentence.
 */
export function LatestLink({ threadId, onOpen, quiet, newer }: { threadId: string; onOpen: () => void; quiet?: boolean; newer?: boolean }) {
  const onLatest = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const own = e.currentTarget.closest(CHAT_CARD_ROWS);
    const to = own ? latestCardAfter(own, threadId) : null;
    if (!to) { onOpen(); return; }
    log.info('chat-thread-card', 'went to the latest reply of the thread', { threadId });
    // His own act, done for him: the chat's keeper is told first, so it never puts the list back (scroll-jump.ts).
    jumpTo(to, { block: jumpBlock(to) });
    to.querySelector<HTMLElement>('[data-testid="chat-thread-card-title"]')?.focus({ preventScroll: true });
  };
  return <button type="button" className={newer ? 'btn btn-link btn-link-title btn-link-quiet' : `btn btn-link btn-link-inline${quiet ? ' btn-link-quiet' : ''}`} data-testid="chat-thread-card-line-link" onClick={onLatest} {...STAY_LIVE}>{newer ? <span>{NEWER_WORDS} <span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_DOWN}</span></span> : LATEST_WORDS}</button>;
}

/**
 * The card's last row: its quiet line (`line`), else what stands before its keys (`lead`), then the keys. One row for both, so the
 * Reply keeps its place in it as news change what the card asks: its field, with his caret, a composition or a recording in it, is
 * never drawn anew under his hands (open-reply.tsx).
 */
export function CardFoot({ line, lead, status, standing, state, threadId, onOpen, stay, ack, seat = false, failure, children }: {
  line: Extract<FootLook, { kind: 'line' }> | null;
  /** Before the keys of a row that is no quiet line: the message's own status, how his words stand. */
  lead?: ReactNode;
  /** The thread's state word as the card's head says it (the `kept` line). */
  state: string | null;
  /** The thread the card is of now (followed through a merge). */
  threadId: string;
  /** The title's own action: open the thread. */
  onOpen: () => void;
  /** The greyed card's label (chat-thread-card-grey.ts), before the keys; the line's words and link stay. */
  stay?: ReactNode;
  /** The card's Acknowledge, where the label stands once it is greyed. */
  ack?: ReactNode;
  /** The card can be marked seen here: its Acknowledge and its label share one seat that keeps the label's room (SeatRoom). */
  seat?: boolean;
  /** A write of his here that did not go, and why, before its keys (thread-write-failure.tsx). */
  failure?: ReactNode;
  /** The message's own status, first on the line, where the card's head does not say it. */
  status?: ReactNode;
  /** How his words sent from the card stand (chat-card-reply.tsx standingWords), after the line's own words. */
  standing?: ReactNode;
  /** The card's Reply, before its Acknowledge. */
  children?: ReactNode;
}) {
  const words = line && (line.words ?? state);
  const onOpenClick = (e: MouseEvent<HTMLButtonElement>) => { e.stopPropagation(); onOpen(); };
  // The label in the keys' own slot, right before them, never alone in the middle of the line.
  const keys = line ? (stay ? <StaySeat>{stay}</StaySeat> : ack) : <>{stay}{ack}</>;
  const [around, inner] = seat ? ['chat-thread-card-seat', 'chat-thread-card-seat-keys'] : ['chat-thread-card-loose', 'chat-thread-card-loose'];
  return (
    <div className="org-thread-entry-meta chat-thread-card-foot" data-testid={line ? 'chat-thread-card-foot-line' : undefined} data-replies={!line && children ? '' : undefined}>
      {!line ? lead : <>
        {status}
        <span className="org-thread-entry-by chat-thread-card-foot-words">
          {words && <span data-testid="chat-thread-card-line">{words}</span>}
          {line.link && (
            <>
              {words ? ' · ' : null}
              {line.link === 'latest'
                ? <LatestLink threadId={threadId} onOpen={onOpen} />
                : <button type="button" className="btn btn-link btn-link-inline" data-testid="chat-thread-card-line-link" onClick={onOpenClick} {...STAY_LIVE}>{OPEN_WORDS}</button>}
            </>
          )}
        </span>
        {standing && <FootStanding>{standing}</FootStanding>}
      </>}
      {(!line || stay || ack || seat || failure || children) && (
        <span className="org-thread-box-end">
          {failure}
          {/* Reply first, then its Acknowledge or the label in its place, as a Threads card's message has them (message-keys.ts MESSAGE_KEYS). */}
          {seat || children
            ? <span className={around} data-testid={seat ? 'chat-thread-card-seat' : undefined}>{seat && <SeatRoom reply={!!children} />}<span className={inner} data-with-ack={ack && !stay ? '' : undefined}>{children}{keys}</span></span>
            : keys}
        </span>
      )}
    </div>
  );
}

/**
 * The room the seat of a line's keys keeps: its Reply and the widest label that stands beside it ("Acknowledged"
 * with its Undo, as stay-label.tsx draws it at a row's end), drawn hidden under the key or the label
 * (chat-thread-card.css .chat-thread-card-seat), never read or pressed.
 */
function SeatRoom({ reply }: { reply: boolean }) {
  return <span className="chat-thread-card-seat-room" aria-hidden="true">{reply && <span className={MESSAGE_KEYS.reply}>{REPLY_WORDS}</span>}<span className="btn btn-sm">{UNDO_WORD}</span><span className="chat-thread-card-seat-word">{ICON_CHECK}{ACK_WORD}</span></span>;
}

/**
 * The foot as it stood before his Acknowledge, its status, Reply and Acknowledge, kept hidden under the keys drawn since: Undo
 * and "Acknowledged" are wider than the key he pressed, and beside the status's room they went to a second row (2026-12-26: at
 * 390 px the card grew 21 px, and a chat at its end moved up by that). So the foot wraps as it did, at every width
 * (chat-thread-card.css .chat-thread-card-foot-room), never read or pressed.
 */
export function FootRoom({ status, reply }: { status: ReactNode; reply: boolean }) {
  return <span className="chat-thread-card-foot-room" aria-hidden="true">{status}<span className="org-thread-box-end">{reply && <span className={MESSAGE_KEYS.reply}>{REPLY_WORDS}</span>}<span className={MESSAGE_KEYS.ack}>Acknowledge</span></span></span>;
}

/**
 * Where a greyed card's label stands in the flow of a row that has no Acknowledge's room to stand over
 * (a quiet foot line, the light card's row: chat-thread-card-grey.ts REPLIED_SEATS): one key tall, so
 * the row keeps its height (chat-thread-card.css .chat-thread-card-stay).
 */
export function StaySeat({ children }: { children: ReactNode }) {
  return <span className="chat-thread-card-stay" data-testid="chat-thread-card-stay">{children}</span>;
}
