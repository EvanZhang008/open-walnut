/**
 * The end of a light card's one row (chat-thread-card.tsx; which part is light: chat-thread-card-model.ts
 * lightPartOf): a finished part that only says the work goes on draws as one compact line in the card's
 * own frame (2026-12-13, the user, paraphrased: a standard, super light, one-line card, quick to scan, its
 * title a quiet link). The row is the card's own head (its state badge and title); after them come the
 * part's words in the foot line's quiet small text, wrapping whole in a narrow column, then at the row's
 * end "Latest reply" when newer words of the thread exist (the foot line's own link,
 * chat-thread-card-foot.tsx LatestLink) and the card's Reply key. No Acknowledge: nothing is asked of him.
 */
import type { ReactNode } from 'react';
import { LatestLink } from './chat-thread-card-foot';

export function LightRowTail({ words, latest, replyKey }: {
  /** The part's words, Walnut's own lines out. */
  words: string;
  /** Newer words of the thread exist: the thread it is now, and the title's own action for no later card here. */
  latest: { threadId: string; onOpen: () => void } | null;
  /** The card's Reply key (chat-card-reply.tsx), or null. */
  replyKey: ReactNode;
}) {
  const said = words.replace(/\s+/gu, ' ').trim();
  return (
    <>
      {said && <span className="org-thread-entry-by chat-thread-card-light-words" data-testid="chat-thread-card-words">{said}</span>}
      {(latest || replyKey) && (
        <span className="org-thread-box-end chat-thread-card-light-end">
          {latest && <LatestLink threadId={latest.threadId} onOpen={latest.onOpen} />}
          {replyKey}
        </span>
      )}
    </>
  );
}
