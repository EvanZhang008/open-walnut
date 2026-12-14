/**
 * The quiet foot line of a chat thread card with nothing to press and nothing read (chat-thread-card.tsx;
 * its look per standing: chat-thread-card-model.ts PART_FOOTS). One line in the box foot's own look
 * (org-thread-entry-meta, its words in the time line's quiet class), its link a plain inline link, as
 * the card's title is: "Updated · Latest reply" when newer words replaced these, the thread's state
 * word when its box is on the card with no key, "Not on the card · Open thread" when no box holds them.
 *
 * "Latest reply" goes to the newest card of the same thread drawn after this one in the same chat
 * history (by the thread it is now, `data-now-id`, so a merged thread's cards count): scrolled to and
 * its title focused. No such card in this chat: the thread opens where the title opens it.
 */
import type { MouseEvent, ReactNode } from 'react';
import { log } from '@/utils/log';
import { jumpTo } from '@/hooks/scroll-jump';
import { jumpBlock } from '@/utils/chat-room';
import { LATEST_WORDS, OPEN_WORDS, type FootLook } from './chat-thread-card-model';
import { STAY_LIVE } from '@/utils/stay-live';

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
 * The "Latest reply" link (a quiet foot line's, a light card's: chat-thread-card-light.tsx): scrolls the
 * chat to the newest card of thread `threadId` drawn after its own card, its title focused; none such in
 * this chat: the thread opens where the title opens it (`onOpen`). `quiet`: the family's quiet link, as
 * the light card's title beside it (buttons.css .btn-link-quiet).
 */
export function LatestLink({ threadId, onOpen, quiet }: { threadId: string; onOpen: () => void; quiet?: boolean }) {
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
  return <button type="button" className={`btn btn-link btn-link-inline${quiet ? ' btn-link-quiet' : ''}`} data-testid="chat-thread-card-line-link" onClick={onLatest} {...STAY_LIVE}>{LATEST_WORDS}</button>;
}

export function FootLine({ look, state, threadId, onOpen, stay, children }: {
  look: Extract<FootLook, { kind: 'line' }>;
  /** The thread's state word as the card's head says it (the `kept` line). */
  state: string | null;
  /** The thread the card is of now (followed through a merge). */
  threadId: string;
  /** The title's own action: open the thread. */
  onOpen: () => void;
  /** The greyed card's label (his Reply greyed it: chat-thread-card-grey.ts), before the keys; the line's words and link stay. */
  stay?: ReactNode;
  /** The keys right of the line (the card's Reply). */
  children?: ReactNode;
}) {
  const words = look.words ?? state;
  const onOpenClick = (e: MouseEvent<HTMLButtonElement>) => { e.stopPropagation(); onOpen(); };
  return (
    <div className="org-thread-entry-meta chat-thread-card-foot" data-testid="chat-thread-card-foot-line">
      <span className="org-thread-entry-by chat-thread-card-foot-words">
        {words && <span data-testid="chat-thread-card-line">{words}</span>}
        {look.link && (
          <>
            {words ? ' · ' : null}
            {look.link === 'latest'
              ? <LatestLink threadId={threadId} onOpen={onOpen} />
              : <button type="button" className="btn btn-link btn-link-inline" data-testid="chat-thread-card-line-link" onClick={onOpenClick} {...STAY_LIVE}>{OPEN_WORDS}</button>}
          </>
        )}
      </span>
      {/* The label in the keys' own slot, right before them, never alone in the middle of the line. */}
      {(stay || children) && <span className="org-thread-box-end">{stay && <StaySeat>{stay}</StaySeat>}{children}</span>}
    </div>
  );
}

/**
 * Where a greyed card's label stands in the flow of a row that has no Acknowledge's room to stand over
 * (a quiet foot line, the light card's row: chat-thread-card-grey.ts REPLIED_SEATS): one key tall, so
 * the row keeps its height (chat-thread-card.css .chat-thread-card-stay).
 */
export function StaySeat({ children }: { children: ReactNode }) {
  return <span className="chat-thread-card-stay" data-testid="chat-thread-card-stay">{children}</span>;
}
