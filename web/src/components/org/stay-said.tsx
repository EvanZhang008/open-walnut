/**
 * A decision's own field while his choice or reply holds the card greyed (useAckStay.tsx hold): the
 * field's own box as he left it. His typed words stay IN it (how many pictures went with them too),
 * greyed and not editable, in the textarea's place and size read at his press (fieldAtPress), so they wrap
 * as he saw them, from his first line on (2026-12-27: longer ones showed their last lines, their start gone,
 * where a Request's Reply shows the same words from their start); where its keys were
 * (the send key) one quiet "Sent", inside the room the keys had, so nothing lies over his words; the
 * stay's word ("Replied") with its Clear all stands in the card's tools row (stay-label.tsx CardStayTools;
 * 2026-12-11 picture review: "Replied" lay over his last line and the result was said twice). After a
 * click on an option the box holds the stay's word ("Chose ..."). The field stays mounted under that box, unseen, holding the height
 * it had at his send (ReplyComposer holdHeight); the box is laid over it (thread-stay-field.css), so the
 * card keeps the height it had at his press to the pixel and nothing in it moves; words longer than it end in "Show all" (sent-whole.tsx) (2026-12-11, his rule:
 * "no change, just grey out"; before, his words in a taller bubble grew the card 42 px, and earlier
 * still the decision turned grey "Replied" over a blank with his words nowhere). After a click on an
 * option the box is empty but for the word. The options above it stay drawn, greyed and inert, the one
 * he clicked marked (ThreadOptions `chosen`).
 *
 * The page knows what he sent (stay-sent.ts), so this does not wait for the thread's record. A send
 * that did not go takes the stay away: the field is back with his words and its error line.
 */
import { useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { StayInRow } from './message-keys';
import { useChoiceHeld } from './useAckStay';
import type { OrgThread } from '@/api/org-threads';
import { CardFieldSlotContext, DecidedPick, DecidedTyped, DecisionAloneContext } from './card-field-slot';
import { answerNow } from './sent-in-place';
import { decisionOf } from './card-field-target';
import { DECISION_BOX, boxGreyed, cardGreyed } from './ack-stay';
import { useAckStaysFor } from './ack-stay-store';
import { DecisionStayLabel, UndoneWord, undoneLive } from './stay-label';
import { ownWords, typedOf, type StaySent } from './stay-sent';
import { NOT_SENT_WORD, SENT_WORD, SENDING_WORD, picturesWord } from './stay-words-sent';
import { LostChoice, LostChoiceContext } from './undelivered-answers';
import { useSentWhole, type Room } from './sent-whole';
import { useLightOptions } from './light-options';
import { useLightCard } from './light-card';
import { useUnsentWords } from './unsent-words';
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
  // The box's whole height: the textarea itself sank to one line once his send emptied it.
  return { position: 'absolute', left: r.left - f.left, top: 0, width: r.width, bottom: 0, paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, lineHeight: cs.lineHeight, fontSize: cs.fontSize };
}

/** His textarea at his press, in the field's own box (its border box): place, size, the room the keys had beside it, and its type. */
interface FieldAtPress { left: number; top: number; width: number; height: number; room: number; type: CSSProperties }

/** The live field's textarea read now, while it holds his words (none when empty or not drawn). `live`: the field's holder. */
function fieldAtPress(live: HTMLElement | null): FieldAtPress | null {
  const ta = live?.querySelector('textarea');
  // The composer's own box, never the holder around it: that one may be laid out as nothing (display: contents), whose
  // corner reads as the page's, and his words were then drawn far outside the held box (2026-12-23, a decision on its own).
  const root = ta?.closest('.reply-composer') ?? live?.firstElementChild?.firstElementChild;
  if (!(root instanceof HTMLElement) || !ta || !ta.value.trim()) return null;
  const f = root.getBoundingClientRect();
  const r = ta.getBoundingClientRect();
  const cs = getComputedStyle(ta);
  return {
    left: r.left + ta.clientLeft - f.left, top: r.top + ta.clientTop - f.top, width: ta.clientWidth, height: ta.clientHeight, room: f.right - r.right,
    type: { paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, font: cs.font, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing, wordSpacing: cs.wordSpacing, overflowWrap: cs.overflowWrap as CSSProperties['overflowWrap'], wordBreak: cs.wordBreak as CSSProperties['wordBreak'], tabSize: cs.tabSize },
  };
}

/** Where his words and "Sent" go in the held box: his textarea's place at his press (`at`), else laid at the box's end (textPlace). */
function heldPlace(box: HTMLElement | null, at: FieldAtPress | null): { said: CSSProperties; foot?: CSSProperties } | null {
  const over = box?.querySelector<HTMLElement>('.thread-stay-over');
  if (!at || !over) { const said = textPlace(box); return said ? { said } : null; }
  // From the box's inner edge (its 1 px border is the field's own); "Sent" no wider than the keys' room, less the box's own edge.
  const edge = over.clientLeft + parseFloat(getComputedStyle(over).paddingRight || '0');
  return {
    said: { position: 'absolute', boxSizing: 'border-box', left: at.left - over.clientLeft, top: at.top - over.clientTop, width: at.width, height: at.height, overflow: 'hidden', whiteSpace: 'pre-wrap', ...at.type },
    foot: { maxWidth: Math.max(0, at.room - edge), overflow: 'hidden' },
  };
}

/** The decision's field, or, while the card is held by his choice, what he sent drawn in its box as he left it.
 * Only a decision's own field, in its box: a card's field at its end is never held.
 * Inside the decision's box, a box that says it in its last row (StayInRow) leaves this one's place empty: said once. */
export function HeldField({ t, field, kept, draft = '' }: { /** Where his words for this question wait until sent. */ draft?: string; /** The thread as the decision is drawn from. */ t: Pick<OrgThread, 'id' | 'messages'>; field: ReactNode; /** Of a question kept open beside another (KeptAnswer.tsx): held by his answer to it alone, never by one to the thread's own decision. */ kept?: { held: boolean; words?: StaySent | undefined } }) {
  const threadId = t.id;
  const inRow = useContext(StayInRow);
  const lost = useContext(LostChoiceContext);
  const m = useAckStaysFor(threadId);
  const choiceHeld = useChoiceHeld(threadId);
  // His words stand where he sent them from while the card stays greyed whole, or its decision alone by those words (another
  // part of the card still unread by him).
  const typed = cardGreyed(m, threadId) || boxGreyed(m, threadId, DECISION_BOX) ? typedOf(m, threadId) : undefined;
  // They stay where he wrote them once the thread is past the question too, and the field stays greyed.
  // In the group of the lighter card his answer is its last row, as a pick is one (light-options.tsx).
  const row = useLightOptions(), alone = useContext(DecisionAloneContext) && !row, decided = useContext(DecidedTyped);
  const pick = useContext(DecidedPick), past = !!pick?.past;
  // An earlier question says what he answered it, never his answer to the one after it (2026-12-26: he answered two on one card, and the older one showed the newer answer).
  const words = (kept ? kept.words : past ? decided ?? (pick?.pick ? undefined : typed) : typed ?? decided) ?? null;
  const held = kept ? kept.held : choiceHeld || past;
  // He began words of his own and picked an option: they wait in their row, and it says they did not go (2026-12-28).
  const unsent = useUnsentWords(draft, useLightCard() && held && !words);
  // The card is told his words stand here, so no other box of it says them again (sent-in-place.ts).
  const slot = useContext(CardFieldSlotContext), told = held && words ? ownWords(words) : '', had = words?.pictures ?? 0;
  const asked = JSON.stringify([decisionOf(t as OrgThread), (t as OrgThread).needsAt ?? null]);
  useLayoutEffect(() => {
    if (!slot || !told) return undefined;
    const s = answerNow(t, told, asked, had > 0);
    slot.sent(s, true);
    return () => slot.sent(s, false);
  }, [slot, told, had, asked]); // eslint-disable-line react-hooks/exhaustive-deps -- `t`: the messages the thread had as he sent them
  const box = useRef<HTMLDivElement>(null);
  // How much taller he made the held box, to read all he wrote; the field is his again: its own height.
  const room = useRef<Room>({}), whole = useSentWhole(held && words ? room.current : null), said = whole.ref;
  if (!held) room.current.more = 0;
  const more = room.current.more ?? 0;
  // His textarea as it stood at his press: read at the press itself (the send empties it before the stay is drawn).
  const atPress = useRef<FieldAtPress | null>(null);
  const read = useLeanCallback((): void => { if (!held) atPress.current = fieldAtPress(box.current) ?? atPress.current; }, [held]);
  const [place, setPlace] = useState<ReturnType<typeof heldPlace>>(null);
  useLayoutEffect(() => { setPlace(held ? heldPlace(box.current, words ? atPress.current : null) : null); if (!held) atPress.current = null; }, [held]);
  // He picked, and the row under it says so (`data-empty`): the field itself stays in sight, greyed, its own word in it, with
  // nothing drawn over it (thread-stay-field.css; 2026-12-24, QA: its word drawn here too stood twice, one over the other).
  // One tree held or not (its wrappers laid out as nothing while live: thread-stay-field.css), so the
  // field is never mounted anew at his send: it keeps the height it had at his press (ReplyComposer holdHeight).
  // Live again after his Undo of the whole card: this field's place is where its label stood (held, below), so it says "Undone" (undoneLive).
  if (!held) return <div ref={box} className="thread-stay-live" onKeyDownCapture={read} onPointerDownCapture={read} onInputCapture={read}><div className="thread-stay-live">{field}</div>{!kept && undoneLive(m, threadId) && <UndoneWord />}</div>;
  return (
    <div ref={box} className="thread-stay-field" data-testid="thread-stay-field" data-held="" data-empty={!words && inRow ? '' : undefined} {...(more ? { style: { paddingBottom: more } } : {})}>
      <div className="thread-stay-under" aria-hidden="true" inert>{field}</div>
      {unsent && <span className="light-not-sent" data-testid="thread-stay-not-sent">{NOT_SENT_WORD}</span>}
      <div className={`thread-stay-over ${alone && words && ownWords(words) ? 'is-bubble' : 'wn-input is-line'}`} data-testid="thread-stay-box">
        <div ref={said} className="thread-stay-said" data-testid={words ? 'thread-stay-said' : undefined} {...whole.attrs} {...(place ? { style: more && typeof place.said.height === 'number' ? { ...place.said, height: place.said.height + more } : place.said, 'data-placed': '' } : {})}>
          {words && ownWords(words) && <span data-testid="thread-stay-said-words">{ownWords(words)}</span>}
          {words && words.pictures > 0 && <span className="thread-stay-said-pictures" data-testid="thread-stay-said-pictures">{picturesWord(words.pictures)}</span>}
        </div>
        {/* One word for the result where the send key was; after a click, the stay's word in the empty box. */}
        <div className="thread-stay-foot" {...(words && place?.foot ? { style: place.foot } : {})}>
          {whole.key}
          {words && !lost ? <span className="thread-stay-sent" data-testid="thread-stay-sent">{words.accepted ? SENT_WORD : SENDING_WORD}</span> : !inRow && (lost ? <LostChoice lost={lost} /> : <DecisionStayLabel threadId={threadId} />)}
        </div>
      </div>
    </div>
  );
}
