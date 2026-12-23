/**
 * The end of a light card's one row (chat-thread-card.tsx; which part is light: chat-thread-card-model.ts
 * lightPartOf): a finished part that only says the work goes on draws as one compact line in the card's
 * own frame (2026-12-13, the user, paraphrased: a standard, super light, one-line card, quick to scan, its
 * title a quiet link). The row is the card's own head (its state badge and title); after them come the
 * part's words in the foot line's quiet small text, wrapping whole in a narrow column, then at the row's
 * end "Latest reply" when newer words of the thread exist (the foot line's own link,
 * chat-thread-card-foot.tsx LatestLink) and the card's Reply key. No Acknowledge: nothing is asked of him,
 * so it is seen from the start and says so in one quiet word (chat-thread-card-grey.ts NOTHING_WORD),
 * never an empty foot; his Reply puts its label there instead.
 * The title and Latest reply are the family's quiet link (buttons.css .btn-link-quiet), so the link is
 * no darker than the title. The keys come with the part's standing, when the whole reply finished; the
 * seat at the row's end is kept from the part's end line on (chat-thread-card.css), so their arrival
 * changes neither the row's height nor its top. In a card narrower than about 520 px the row is two
 * lines: the badge, the title and the keys, then the words at full width.
 *
 * Left out on purpose, as the row says only that the work goes on: the "Merged into this thread" note,
 * the Parent line, the word "Updated" (only the "Latest reply" link stays) and the "Not on the card"
 * line (the title opens the thread, where its words are).
 *
 * The same row draws a card whose words a newer card of its thread says again (chat-card-fold.ts, `fold`): its words
 * are then "Updated", the family's inline disclosure (DisclosureButton) that opens and closes the card's
 * old words below the row.
 */
import type { ReactNode } from 'react';
import { LatestLink, StaySeat } from './chat-thread-card-foot';
import { STAY_LIVE } from '@/utils/stay-live';
import { DisclosureButton } from '@/components/controls/Disclosure';

export function LightRowTail({ words, latest, replyKey, stay, seenWord, fold }: {
  /** The part's words, Walnut's own lines out. */
  words: string;
  /** Newer words of the thread exist: the thread it is now, and the title's own action for no later card here. */
  latest: { threadId: string; onOpen: () => void } | null;
  /** The card's Reply key (chat-card-reply.tsx), or null. */
  replyKey: ReactNode;
  /** The greyed card's label once his Reply greyed it (chat-thread-card-grey.ts), before the keys. */
  stay?: ReactNode;
  /** Else its quiet word: seen, nothing in it for him (chat-thread-card-grey.ts NOTHING_WORD). */
  seenWord?: string | undefined;
  /** A folded card (chat-card-fold.ts): its words are the key that opens its old words below the row (`open`), and closes them. */
  fold?: { open: boolean; onToggle: () => void } | undefined;
}) {
  const said = words.replace(/\s+/gu, ' ').trim();
  return (
    <>
      {said && (fold
        ? <span className="org-thread-entry-by chat-thread-card-light-words">
            <DisclosureButton expanded={fold.open} inline data-testid="chat-thread-card-fold-key" {...STAY_LIVE}
              onClick={(e) => { e.stopPropagation(); fold.onToggle(); }}>{said}</DisclosureButton>
          </span>
        : <span className="org-thread-entry-by chat-thread-card-light-words" data-testid="chat-thread-card-words">{said}</span>)}
      {/* The keys' seat, there from the end line on, empty while the reply still streams. */}
      <span className="org-thread-box-end chat-thread-card-light-end">
        {stay ? <StaySeat>{stay}</StaySeat> : seenWord && <span className="chat-thread-card-light-seen" data-testid="chat-thread-card-seen-word">{seenWord}</span>}
        {latest && <LatestLink threadId={latest.threadId} onOpen={latest.onOpen} quiet />}
        {replyKey}
      </span>
    </>
  );
}
