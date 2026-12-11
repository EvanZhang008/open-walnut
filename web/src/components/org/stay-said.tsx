/**
 * A decision's own field while his choice or reply holds the card greyed (useAckStay.tsx hold): where
 * the field was, his own words as a message of his (the chat's grey bubble on the right, as every box
 * draws his words), how many pictures went with them, one quiet word that they went, and the stay's
 * word ("Replied", "Chose ...") with its Undo where it has one (the word is the one status a reader
 * hears; "Sent" beside it is plain text). After a click on an option, the word
 * alone. The field itself stays mounted under it, unseen, holding the height it had at his send
 * (ReplyComposer holdHeight), so the card never gets shorter; longer words make it grow (2026-12-11:
 * the decision turned grey "Replied" over a blank where the options and the field were, his words
 * nowhere on the card). The options above it stay drawn, greyed and inert (thread-stay-field.css), the
 * one he clicked marked (ThreadOptions `chosen`).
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
      <div className="thread-stay-over">
        {words && (words.text || words.pictures > 0) && (
          <div className="org-thread-q thread-stay-said" data-testid="thread-stay-said">
            <div className="session-msg session-msg-user org-thread-bubble is-static" data-testid="thread-stay-said-words">
              {words.text}
              {words.pictures > 0 && <span className="thread-stay-said-pictures" data-testid="thread-stay-said-pictures">{picturesWord(words.pictures)}</span>}
            </div>
          </div>
        )}
        <div className="thread-stay-foot">
          <DecisionStayLabel threadId={threadId} />
          {words && <span className="thread-stay-sent" data-testid="thread-stay-sent">{words.accepted ? SENT_WORD : SENDING_WORD}</span>}
        </div>
      </div>
    </div>
  );
}
