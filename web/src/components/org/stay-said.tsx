/**
 * A decision's own field while his choice or reply holds the card greyed (useAckStay.tsx hold): the
 * field's own box as he left it. His typed words stay IN it (how many pictures went with them too),
 * greyed and not editable, in the textarea's place and size read at his press (fieldAtPress), so they wrap
 * as they did in the field, from the first line on (longer ones too, as a Request's Reply shows the same
 * words from their start); where its keys were
 * (the send key) one quiet "Sent", inside the room the keys had, so nothing lies over his words; the
 * stay's word ("Replied") with its Clear all stands in the card's tools row (stay-label.tsx CardStayTools),
 * so it never covers the last line and the result is said once. After a
 * click on an option the box holds the stay's word ("Chose ..."). The field stays mounted under that box, unseen, holding the height
 * it had at his send (ReplyComposer holdHeight); the box is laid over it (thread-stay-field.css), so the
 * card keeps the height it had at his press to the pixel and nothing in it moves; words longer than it end in "Show all" (sent-whole.tsx).
 * Greying is the only change to the card: a taller bubble would make it grow, and a blank under
 * "Replied" would hide the words that were sent. After a click on an
 * option the box is empty but for the word. The options above it stay drawn, greyed and inert, the one
 * he clicked marked (ThreadOptions `chosen`).
 *
 * The page knows what he sent (stay-sent.ts), so this does not wait for the thread's record. A send
 * that did not go takes the stay away: the field is back with his words and its error line.
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { markBox } from '@/hooks/useSheetMark';
import { StayInRow } from './message-keys';
import { useChoiceHeld } from './useAckStay';
import type { OrgThread } from '@/api/org-threads';
import { CardFieldSlotContext, DecidedPick, DecidedTyped, DecisionAloneContext, OwnRowContext, WordsInRow } from './card-field-slot';
import { draftHolds, draftNow } from '@/utils/drafts';
import { moveBegunDraft } from './thread-box-draft';
import { asAsked } from './kept-question';
import { answerNow, settle, type SentInPlace } from './sent-in-place';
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
  // corner reads as the page's, and the words would be drawn far outside the held box (a decision on its own).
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

/**
 * How the words he sent sit in a room lower than they are: the space over and under them goes first, so two lines stand whole in a field
 * that was one line tall at his press (2026-12-31, 390 px: the upper half of his second line); more lines than that end with a whole one,
 * and "Show all" opens the rest. None where they fit as they are.
 */
function linesIn(el: HTMLElement | null): CSSProperties | null {
  if (!el || el.scrollHeight <= el.clientHeight + 1) return null;
  const cs = getComputedStyle(el), top = parseFloat(cs.paddingTop) || 0, line = parseFloat(cs.lineHeight) || 20, room = el.clientHeight;
  const words = el.scrollHeight - top - (parseFloat(cs.paddingBottom) || 0), pad = (room - words) / 2;
  return pad >= -0.5 ? { paddingTop: Math.max(0, pad), paddingBottom: Math.max(0, pad) } : { height: top + Math.max(1, Math.floor((room - top) / line)) * line, paddingBottom: 0 };
}

/** On the decision's box while the field for his next sentence, in its last row, holds words not sent (top-thread-light.css). */
const NEXT_WORDS = 'data-next-words';
/** The Request's field in the row of a question he answered: none of that question's own, and its words are marked on the box around it. */
function NextWords({ children }: { children: ReactNode }) {
  const off = useRef<(() => void) | null>(null);
  const tell = useLeanCallback((at: Element | null, written: boolean) => {
    if (written === !!off.current) return;
    const around = written && at?.closest('.org-thread-box');
    off.current?.();
    off.current = around ? markBox(around, NEXT_WORDS) : null;
  }, []);
  return <WordsInRow.Provider value={tell}><DecidedPick.Provider value={undefined}>{children}</DecidedPick.Provider></WordsInRow.Provider>;
}

/** The decision's field, or, while the card is held by his choice, what he sent drawn in its box as he left it.
 * Only a decision's own field, in its box: a card's field at its end is never held.
 * Inside the decision's box, a box that says it in its last row (StayInRow) leaves this one's place empty: said once. */
export function HeldField({ t, field, kept, draft = '', untold = false }: { /** What he answered cannot be told from a choice here: it is never said as his own words. */ untold?: boolean; /** Where his words for this question wait until sent. */ draft?: string; /** The thread as the decision is drawn from. */ t: Pick<OrgThread, 'id' | 'messages'>; field: ReactNode; /** Of a question kept open beside another (KeptAnswer.tsx): held by his answer to it alone, never by one to the thread's own decision. */ kept?: { held: boolean; words?: StaySent | undefined } }) {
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
  // An earlier question shows its own answer, never the answer to the one after it: one card can hold two answered questions.
  const words = untold ? null : (kept ? kept.words : past ? decided ?? (pick?.pick ? undefined : typed) : typed ?? decided) ?? null;
  const held = kept ? kept.held : choiceHeld || past;
  // In a Request of the lighter card that row is the Request's field from then on, the words he had begun in it too; taken back, they are this field's again.
  const ownRow = useContext(OwnRowContext), takes = !!ownRow?.key && held && !words && !untold, typedHere = held && !!words, wasHeld = useRef(held);
  const replies = ownRow?.draft, onTyped = ownRow?.onTyped;
  useLayoutEffect(() => { if (!typedHere || !onTyped) return undefined; onTyped(true); return () => onTyped(false); }, [typedHere, onTyped]);
  // `took`: what went there, as it stood then: that alone is this field's again. What he wrote for the Request since stays there, for Enter in here
  // answers the decision. `left`: what he had begun did not go (no room for its pictures, or on its way), so it stands here and says so.
  const took = useRef<string | null>(null), [left, setLeft] = useState(false);
  useEffect(() => { if (takes && draft && replies && draftHolds(draft)) { if (!draftHolds(replies) && moveBegunDraft(draft, replies)) took.current = draftNow(replies); else setLeft(true); } }, [takes, draft, replies]);
  useEffect(() => { if (!held) { if (wasHeld.current && draft && replies && !draftHolds(draft) && took.current === draftNow(replies)) moveBegunDraft(replies, draft); took.current = null; setLeft(false); } wasHeld.current = held; }, [held, draft, replies]);
  // What he began in the field when an option is picked is not sent: it waits in its row, which says it did not go.
  const unsent = useUnsentWords(draft, useLightCard() && held && !words && !untold && (!takes || left));
  // The card is told his words stand here, so no other box of it says them again (sent-in-place.ts).
  const slot = useContext(CardFieldSlotContext), told = held && words ? ownWords(words) : '', had = words?.pictures ?? 0, taken = !!words?.accepted;
  const asked = JSON.stringify([decisionOf(t as OrgThread), (t as OrgThread).needsAt ?? null]);
  const record = useRef<SentInPlace | null>(null);
  useLayoutEffect(() => {
    if (!slot || !told) return undefined;
    const s = answerNow(t, told, asked, had > 0, asAsked(t as OrgThread).askId);
    record.current = s;
    slot.sent(s, true);
    return () => slot.sent(s, false);
  }, [slot, told, had, asked]); // eslint-disable-line react-hooks/exhaustive-deps -- `t`: the messages the thread had as he sent them
  useLayoutEffect(() => { if (told && taken && record.current) settle(record.current, 'taken'); }, [slot, told, asked, taken]);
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
  const [lines, setLines] = useState<CSSProperties | null>(null), says = words ? `${ownWords(words)} ${words.pictures}` : '';
  useLayoutEffect(() => { setLines(null); }, [place, says]);
  useLayoutEffect(() => { if (place && says && !lines && !more) setLines(linesIn(said.current)); }, [place, says, lines, more, said]);
  // He picked, and the row under it says so (`data-empty`): the field itself stays in sight, greyed, its own word in it, with
  // nothing drawn over it (thread-stay-field.css): its word drawn here too would stand twice, one over the other.
  // One tree held or not (its wrappers laid out as nothing while live: thread-stay-field.css), so the
  // field is never mounted anew at his send: it keeps the height it had at his press (ReplyComposer holdHeight).
  // Live again after his Undo of the whole card: this field's place is where its label stood (held, below), so it says "Undone" (undoneLive).
  if (!held) return <div ref={box} className="thread-stay-live" onKeyDownCapture={read} onPointerDownCapture={read} onInputCapture={read}><div className="thread-stay-live">{field}</div>{!kept && undoneLive(m, threadId) && <UndoneWord />}</div>;
  // The Request's field is none of the question's own: what that one is by now never gives it another key, which emptied it under his words.
  const itsRow = takes && <div ref={unsent ? undefined : box} className="light-own-reply" data-testid="org-decision-own-reply"><NextWords>{ownRow!.key}</NextWords></div>;
  if (itsRow && !unsent) return itsRow;
  const stands = (
    <div ref={box} className="thread-stay-field" data-testid="thread-stay-field" data-held="" data-empty={!words && inRow ? '' : undefined} {...(more ? { style: { paddingBottom: more } } : {})}>
      <div className="thread-stay-under" aria-hidden="true" inert>{field}</div>
      {unsent && <span className="light-not-sent" data-testid="thread-stay-not-sent">{NOT_SENT_WORD}</span>}
      <div className={`thread-stay-over ${alone && words && ownWords(words) ? 'is-bubble' : 'wn-input is-line'}`} data-testid="thread-stay-box">
        <div ref={said} className="thread-stay-said" data-testid={words ? 'thread-stay-said' : undefined} {...whole.attrs} {...(place ? { style: more ? { ...place.said, ...(typeof place.said.height === 'number' ? { height: place.said.height + more } : {}) } : { ...place.said, ...lines }, 'data-placed': '', ...(lines && !more ? { 'data-lines': '' } : {}) } : {})}>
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
  return itsRow ? <>{stands}{itsRow}</> : stands;
}
