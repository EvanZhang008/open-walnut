/**
 * The box a person replies in, inside a card (an ask, a letter, an approval): the chat's own composer
 * (ChatInput, light), never a box of its own, so every reply box shares one implementation and
 * its @ and / menus behave the same everywhere. So @
 * names a task or a session, / lists the asking session's commands, a pasted or dropped picture goes
 * with the words, and the mic dictates, as in the chat; what the composer learns next, this box has.
 *
 * It never takes the focus by itself (a page shows many of them). A send that fails keeps its words
 * and pictures in the box (onSend resolves false), in front of words typed meanwhile. Used by the ask
 * cards, a thread's Follow up and a letter's reply.
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAnswerField } from '@/components/org/answer-fields';
import { DecidedPick, WordsInRow } from '@/components/org/card-field-slot';
import type { ImageAttachment } from '@/api/chat';
import { ChatInput } from './ChatInput';
import { useSlashCommands } from '@/hooks/useSlashCommands';
import { STAY_LIVE } from '@/utils/stay-live';
import { FINGER_KEEPS } from '@/utils/composer-caret-keep';

export interface ReplyComposerProps {
  placeholder: string;
  /** The card's own box: its words and pictures wait here until sent, and come back after a
   *  failed send (ChatInput keeps them when the send says false). */
  draftKey: string;
  /** Resolves true once taken; false keeps the words and pictures in the box. */
  onSend: (text: string, images?: ImageAttachment[]) => Promise<boolean>;
  /** The session it answers: its commands on /, and where a file goes. */
  sessionId?: string | null;
  /** The task it answers for: not offered to itself on @. */
  taskId?: string;
  testId?: string;
  sendTestId?: string;
  sendTitle?: string;
  /** Its name for a screen reader, when the placeholder does not say what it answers. */
  label?: string;
  /**
   * While true (its card stays greyed in place after his send, useAckStay.tsx), the box keeps the
   * height it had when he sent, so neither the card nor the cards below it move as its words leave it.
   */
  holdHeight?: boolean;
  /**
   * His send here can grey its card or box for a stay that is drawn only after the press (a field of a
   * list that holds his presses: useAckStay.tsx useHoldsPresses): the box keeps its height at his send
   * from the press until `holdHeight` takes it over or the send settles without it, whatever the
   * text's length (2026-12-12: a box's Follow up stay is drawn once the server answers; the pin let go
   * at the next tick, and the field, its two lines emptied, was 20 px shorter for four frames at 390 px).
   */
  holdOnSend?: boolean;
  /**
   * What he sends comes in over the box in the draw his send brings, and the list is held by what stands under it then: the box is back at the
   * height of no words in that draw. Let go a step later, it shrank after the hold, and the list went up by all it had grown (86 px for nine lines).
   */
  letsGoAtSend?: boolean;
  /** A thread card's one reply place: usable while its card stays greyed in place (utils/stay-live.ts STAY_LIVE, styles/thread-ack-stay.css). */
  stayLive?: boolean;
  /** Its words answer an open decision now (org/answer-fields.tsx): an option pressed beside it goes with them. None: never. */
  answers?: () => boolean;
  /** The words the box shows, whenever they change: typed, dictated, restored, come from another window, emptied by a send (ChatInput onValueChange); `here`: his caret is in this very box. */
  onValueChange?: (text: string, here?: boolean) => void;
}

export function ReplyComposer({ placeholder, draftKey: ownKey, onSend, sessionId, taskId, testId = 'org-answer-input', sendTestId = 'org-answer-send', sendTitle = 'Send', label, holdHeight: holds = false, holdOnSend = false, letsGoAtSend = false, stayLive = false, onValueChange, answers }: ReplyComposerProps) {
  // The field of a question he answered stands empty where it was: the words he begins for the next one, under the same key, are in that one's.
  const decided = useContext(DecidedPick), draftKey = decided?.past ? `${ownKey}:past` : ownKey;
  // It keeps the height it had at his send for as long as the answered question stands.
  const holdHeight = holds || !!decided;
  const inRow = useContext(WordsInRow);
  useEffect(() => () => inRow?.(null, false), [inRow]);
  // The session's commands are read once the box is used, never for every card on a page.
  const [used, setUsed] = useState(false);
  const commands = useSlashCommands(undefined, undefined, sessionId ?? undefined, !!sessionId && used);
  // Its height as he pressed send (read at the Enter key or pointer press, before the send empties it), held while `holdHeight`; used once.
  const box = useRef<HTMLDivElement>(null);
  const answerField = useAnswerField(box, sendTestId, answers);
  const pressed = useRef(0);
  const holding = useRef(holdHeight);
  holding.current = holdHeight;
  const [sentHeight, setSentHeight] = useState<number | null>(null);
  useEffect(() => { if (!holdHeight) setSentHeight(null); }, [holdHeight]);
  // Its drawn height, fractions kept (offsetHeight rounds, which would move the card by a pixel).
  const notePress = () => { pressed.current = box.current?.getBoundingClientRect().height ?? 0; };
  // The box's height as React draws it: what a pin of his press gives back to.
  const styled = holdHeight && sentHeight ? sentHeight : null;
  const styledRef = useRef(styled);
  styledRef.current = styled;
  const sentNow = useRef(false);
  const release = () => { if (box.current && styledRef.current === null) box.current.style.minHeight = ''; };
  // A send that settled while the field may still be held (`holdOnSend`): let go only after the render its
  // settle brings (the stay his press made is drawn in that render), never before it.
  const [settles, setSettles] = useState(0);
  useLayoutEffect(() => {
    if (!settles || holding.current) return;
    release();
    setSentHeight(null);
  }, [settles]);
  // His press (the send key's click, Enter) pins the box at its height at once: the composer empties
  // its field and resets the field's height itself (ChatInput resetInput) before any render can hold
  // it, and a layout read in between (the page putting the focus back) met a shorter list, so a list
  // scrolled to its end was scrolled up by the browser (390 px, his Follow up: 63 px). Kept when his
  // card holds the box, else let go before the next frame (no send, or a list that holds no press).
  const pin = () => {
    const el = box.current;
    if (!el) return;
    notePress();
    if (pressed.current) el.style.minHeight = `${pressed.current}px`;
    sentNow.current = false;
    setTimeout(() => { if (!sentNow.current) release(); }, 0);
  };
  const send = async (text: string, images?: ImageAttachment[]): Promise<boolean> => {
    const height = pressed.current;
    pressed.current = 0;
    sentNow.current = true;
    if (height) setSentHeight(height);
    const sent = onSend(text, images);
    // Held for his card, the pin stays until the send settles: the stay that holds his card may be drawn
    // frames after his press on a busy page, and letting go at the next frame shrank the box meanwhile
    // (2026-12-10, the old list at 390 px, late in a long run: 20 px for two frames, the card below with
    // it). A field that holds nothing (a letter, a popped card) lets go before the next frame, as before.
    if (letsGoAtSend && !holding.current) release();
    else if (!holding.current && !holdOnSend) setTimeout(release, 0);
    let ok: boolean;
    try { ok = await sent; } catch (e) { release(); throw e; }
    if (holdOnSend && !holding.current) { setSettles((n) => n + 1); return ok; }
    release();
    // Its card was not held for the send (or no longer is): nothing to keep.
    if (!holding.current) setSentHeight(null);
    return ok;
  };
  const focused = () => { if (!used) setUsed(true); };
  // His press on the Send key leaves the focus in the field he writes in, and his own click on it starts the
  // send from that field, wherever the focus was: the rule of every input box (utils/composer-caret-keep.ts), here under a finger too.
  const onSendKey = (target: EventTarget | null) => target instanceof Element && !!target.closest(`[data-testid="${sendTestId}"]`);
  return (
    <div ref={box} className="org-answer-words reply-composer" data-testid="reply-composer" {...FINGER_KEEPS} {...(answers?.() ? { 'data-answers-ask': '' } : {})} {...(stayLive ? STAY_LIVE : {})} style={styled ? { minHeight: styled } : undefined}
      onKeyDownCapture={(e) => { if (e.key === 'Enter') { answerField.sends(); pin(); } }}
      onInputCapture={answerField.typed}
      onClickCapture={(e) => { if (onSendKey(e.target)) pin(); }}
      onPointerDownCapture={() => { answerField.sends(); notePress(); }} onFocusCapture={focused}>
      <ChatInput
        light
        placeholder={placeholder}
        {...(label ? { label } : {})}
        draftKey={draftKey}
        // A file goes to the asking session's host; with none, to this machine (as the Home composer's).
        fileTarget={sessionId ? { sessionId } : {}}
        onSend={send}
        showCommands={false}
        enableEntityMention
        {...(taskId ? { mentionSelfTaskId: taskId } : {})}
        {...(sessionId ? {
          sessionCommands: commands.items,
          searchSessionCommands: commands.search,
          onRefreshSessionCommands: commands.refresh,
          onSessionCommandsPaletteOpen: commands.onPaletteOpen,
          sessionCommandsStatus: commands.status,
        } : {})}
        inputTestId={testId}
        sendTestId={sendTestId}
        sendTitle={sendTitle}
        // Marked while it holds words, for what is drawn on its outline and for the key drawn in it (styles/one-card-view.css), with no draw of the card for a letter he types.
        onValueChange={(text: string) => { const written = !!text.trim(); box.current?.toggleAttribute('data-written', written); inRow?.(box.current, written); onValueChange?.(text, !!box.current?.contains(document.activeElement)); }}
      />
    </div>
  );
}
