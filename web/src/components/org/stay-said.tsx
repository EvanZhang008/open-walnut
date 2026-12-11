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
import { useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AckStayContext, useChoiceHeld } from './useAckStay';
import { DecisionStayLabel } from './stay-label';
import { sentOf } from './stay-sent';
import { SENT_WORD, SENDING_WORD, picturesWord } from './stay-words-sent';
import '@/styles/thread-stay-field.css';

/**
 * Where the field's text sat in its box, read off the field kept under it: his words are laid out in
 * the textarea's own place, width and padding, so they wrap as he saw them (the box beside it holds
 * the mic and the send key, so a box-wide line would wrap fewer lines and leave a blank under them).
 * Its top is read off the box: the textarea emptied by the send sits at the box's foot.
 */
function textPlace(field: HTMLElement | null): CSSProperties | null {
  const ta = field?.querySelector('textarea');
  const over = field?.querySelector<HTMLElement>('.thread-stay-over');
  if (!ta || !over) return null;
  // From the box's inner edge (its 1 px border is the field's own).
  const o = over.getBoundingClientRect();
  const f = { left: o.left + over.clientLeft, top: o.top + over.clientTop };
  const r = ta.getBoundingClientRect();
  const cs = getComputedStyle(ta);
  // The box's whole height (the textarea itself sank to one line once his send emptied it), its words
  // at the end as the field showed them, scrolled to his last line.
  return { position: 'absolute', left: r.left - f.left, top: 0, width: r.width, bottom: 0, paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, lineHeight: cs.lineHeight, fontSize: cs.fontSize };
}

/** The decision's field, or, while the card is held by his choice, what he sent drawn in its box as he left it. */
export function HeldField({ threadId, field }: { threadId: string; field: ReactNode }) {
  const held = useChoiceHeld(threadId);
  const sent = sentOf(useContext(AckStayContext), threadId);
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => { setPlace(held ? textPlace(box.current) : null); }, [held]);
  const words = sent && !sent.pick ? sent : null;
  // One tree held or not (its wrappers laid out as nothing while live: thread-stay-field.css), so the
  // field is never mounted anew at his send: it keeps the height it had at his press (ReplyComposer holdHeight).
  if (!held) return <div className="thread-stay-live"><div className="thread-stay-live">{field}</div></div>;
  return (
    <div ref={box} className="thread-stay-field" data-testid="thread-stay-field" data-held="">
      <div className="thread-stay-under" aria-hidden="true" inert>{field}</div>
      <div className="thread-stay-over wn-input is-line" data-testid="thread-stay-box">
        <div className="thread-stay-said" data-testid={words ? 'thread-stay-said' : undefined} {...(place ? { style: place, 'data-placed': '' } : {})}>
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
