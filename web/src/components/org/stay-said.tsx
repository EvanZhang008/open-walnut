/**
 * A decision's own field while his choice or reply holds the card greyed (useAckStay.tsx hold): the
 * field's own box as he left it. His typed words stay IN it (how many pictures went with them too),
 * greyed and not editable, and where its keys were (the send key) the stay's word ("Replied",
 * "Chose ...") and one quiet "Sent". The field stays mounted under that box, unseen, holding the height
 * it had at his send (ReplyComposer holdHeight); the box is laid over it (thread-stay-field.css), so the
 * card keeps the height it had at his press to the pixel and nothing in it moves (2026-12-11, his rule:
 * "no change, just grey out"; before, his words in a taller bubble grew the card 42 px, and earlier
 * still the decision turned grey "Replied" over a blank with his words nowhere). After a click on an
 * option the box is empty but for the word. The options above it stay drawn, greyed and inert, the one
 * he clicked marked (ThreadOptions `chosen`).
 *
 * The page knows what he sent (stay-sent.ts), so this does not wait for the thread's record. A send
 * that did not go takes the stay away: the field is back with his words and its error line.
 */
import { useContext, type ReactNode } from 'react';
import { AckStayContext, useChoiceHeld } from './useAckStay';
import { DecisionStayLabel } from './stay-label';
import { sentOf } from './stay-sent';
import { SENT_WORD, SENDING_WORD, picturesWord } from './stay-words-sent';
import '@/styles/thread-stay-field.css';

/** The decision's field, or, while the card is held by his choice, what he sent drawn over its kept room. */
export function HeldField({ threadId, field }: { threadId: string; field: ReactNode }) {
  const held = useChoiceHeld(threadId);
  const sent = sentOf(useContext(AckStayContext), threadId);
  if (!held) return <>{field}</>;
  const words = sent && !sent.pick ? sent : null;
  return (
    <div className="thread-stay-field" data-testid="thread-stay-field" data-held="">
      <div className="thread-stay-under" aria-hidden="true" inert>{field}</div>
      <div className="thread-stay-over wn-input is-line" data-testid="thread-stay-box">
        <div className="thread-stay-said" data-testid={words ? 'thread-stay-said' : undefined}>
          {words?.text && <span data-testid="thread-stay-said-words">{words.text}</span>}
          {words && words.pictures > 0 && <span className="thread-stay-said-pictures" data-testid="thread-stay-said-pictures">{picturesWord(words.pictures)}</span>}
        </div>
        <div className="thread-stay-foot">
          <DecisionStayLabel threadId={threadId} />
          {words && <span className="thread-stay-sent" data-testid="thread-stay-sent">{words.accepted ? SENT_WORD : SENDING_WORD}</span>}
        </div>
      </div>
    </div>
  );
}
