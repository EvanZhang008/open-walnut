/**
 * Dictation into a plain text box (a textarea or a one-line input), by the composer's rules for
 * someone typing in the box while the words arrive (utils/dictation-landing.ts, R1 to R4). The
 * same pure functions say where the words go and what becomes of the caret; this hook is their
 * wiring for a box whose text its owner holds in React state:
 *
 *   R1      The hook writes the box itself, as the composer does: the text, the selection and
 *           the focus in the task the words land in, and only then is the text handed to its
 *           owner. A key typed before React's commit is typed into the words. (Until
 *           2026-12-19 the owner's commit was the first to show them: a key typed before it
 *           went into the old text, the owner stored that, and the words were gone.)
 *   R2, R3  landWords and landRefined, by the box's text and selection when the words arrive.
 *           "During a take" is the recorder's own answer (`takeRuns`), as in the composer: a
 *           take begun by Retry is one, a press on the mic that never recorded is none.
 *   R4      The hook listens on the box itself for an input method. Final words and refined
 *           finals that arrive under one wait, and land in a task after its end; a box that
 *           becomes another element has none composing in it. `wordsWait` and `landed` let
 *           the box's send wait for them (BoxMic's handle, the quick bar's take), `landNow`
 *           is the send asked a second time (it waits only once), and a hook that goes hands
 *           the words that still wait to the owner's text.
 *   The send  Words are on their way until the owner's commit shows them, not only until the
 *           hook hands them over: the owner's send reads the text of its last draw, and one
 *           pressed in between went without them (`wordsWait` and `landed` cover that gap).
 *
 * The box is read and written only while it shows the text the hook is given. An owner whose
 * box holds another text for a while hands the hook no box meanwhile (`boxRef.current` null:
 * the quick bar in a search holds the query, not the message): that is not where the person
 * types these words, so they go to the end of the text, and the box's text, caret and focus
 * are left alone. The owner has to say so: reading the box cannot tell two texts apart that
 * are equal (both empty), and the words would be written into the other one. A box that is
 * handed over and shows another text all the same is left alone too.
 */
import { useEffect, useLayoutEffect, useReducer, useRef, type RefObject } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { notifyDictationActivity } from '@/hooks/useSendAfterDictation';
import { aroundTake,
  arrive, composingSaid, compositionEnded, compositionStarted, followEdit, landRefined, landWords, noDictation, takeSettled, waitsForComposition,
  type Arrival, type BoxFocus, type BoxWrite, type ComposerDictation,
} from '@/utils/dictation-landing';
import { caretOf } from '@/utils/caret-put';

type Box = HTMLTextAreaElement | HTMLInputElement;
type Caret = { from: number; to: number };

/** The box as words find it. One that does not show the text, or whose caret nobody put where it is (utils/caret-put.ts), is not read: the end of the text, and nobody in it. */
function boxNow(el: Box | null, text: string): BoxFocus {
  const at = el && el.value === text ? caretOf(el) : null;
  if (!el || el.value !== text || (!at && el.selectionEnd === 0)) return { text, from: text.length, to: text.length, focused: false };
  return { text, from: el.selectionStart ?? text.length, to: el.selectionEnd ?? text.length, focused: document.activeElement === el };
}

/** THE one place a caret is put. A box that has no selection (an input of type email or number)
 *  throws when one is set: its caret stays where the engine has it. */
function placeCaret(el: Box, caret: Caret): void {
  try { el.setSelectionRange(caret.from, caret.to); } catch { /* this kind of box has no selection */ }
}

/**
 * `takeRuns`: the recorder's own answer to "a take records, or its words are on their way"
 * (MicButton's control, useSpeechToText's isBusy).
 */
export function useBoxDictation(boxRef: RefObject<Box | null>, text: string, setText: (t: string) => void, takeRuns: () => boolean) {
  // The recorder's callbacks and the box's listeners outlive renders: read through refs.
  const textRef = useRef(text);
  textRef.current = text;
  const setTextRef = useRef(setText);
  setTextRef.current = setText;
  const takeRunsRef = useRef(takeRuns);
  takeRunsRef.current = takeRuns;
  /** The text after its last change the dictation's places have followed (the composer's shownTextRef). */
  const shownRef = useRef(text);
  const dRef = useRef<ComposerDictation>(noDictation());
  /** The live draft's words as they were written: a span that no longer holds them is not written over. */
  const draftWords = useRef('');
  // The mic was pressed for a recording that has not answered with its final text (its
  // microphone may still be opening); and a take the box was reset under (a send, another
  // question), whose late words go nowhere.
  const pressed = useRef(false);
  const dropLate = useRef(false);
  // The hook's owner is gone: the box is not its to read, write or listen on any more.
  const gone = useRef(false);
  const boxOf = useLeanCallback((): Box | null => (gone.current ? null : boxRef.current), [boxRef]);

  /** The text changed and no dictation wrote it (the person's edit, or the owner's for them): the dictation's places follow it. */
  const follow = useLeanCallback((next: string) => {
    if (next === shownRef.current) return;
    const el = boxOf();
    const caret = el && el.value === next && document.activeElement === el ? el.selectionStart : null;
    dRef.current = followEdit(dRef.current, shownRef.current, next, caret, takeRunsRef.current());
    shownRef.current = next;
  }, [boxOf]);

  // The caret a write placed, until the commit that shows its text. With the words the hook put
  // in the box itself that commit writes nothing, and the caret is where it was placed. Should
  // the owner draw the text from before the words in between (for something else it holds), the
  // box is written twice and the engine leaves the caret at its end: it goes back then (R1).
  const placedRef = useRef<{ text: string; caret: Caret } | null>(null);
  useLayoutEffect(() => {
    follow(text);
    const placed = placedRef.current;
    placedRef.current = null;
    const el = boxRef.current;
    if (!placed || !el || text !== placed.text || el.value !== text) return;
    const end = text.length;
    const thrown = el.selectionStart === end && el.selectionEnd === end && (placed.caret.from !== end || placed.caret.to !== end);
    if (thrown) placeCaret(el, placed.caret);
  }, [text, boxRef, follow]);

  // Words handed to the owner that none of its commits has shown yet. Its send reads the text of
  // its last draw: pressed in between, it went without the words, and what the owner wrote next
  // (the box emptied after the send) dropped them. So does a press that ends a composition: the
  // box loses the focus at the press, the words that waited land in the next task, and the click
  // comes before React draws (2026-12-20, a tier named without its last words). Each write asks
  // for one draw of the hook's own, queued behind the owner's text in the same call: the commit
  // that shows that draw shows the text, whatever the owner's setter made of it.
  const [drawn, draw] = useReducer((n: number) => n + 1, 0);
  const asked = useRef(0);
  const shown = useRef(0);
  const owed = useLeanCallback((): boolean => !gone.current && asked.current !== shown.current, []);

  /**
   * The one place a dictation writes: the box (the text, then the selection, then the focus, in
   * this task), then the text to the owner. `el` null: the words go to the owner's text alone.
   */
  const put = useLeanCallback((write: BoxWrite, el: Box | null) => {
    const box = el && el.value === textRef.current ? el : null;
    textRef.current = write.text;
    shownRef.current = write.text;
    placedRef.current = null;
    if (box) {
      if (box.value !== write.text) box.value = write.text;
      if (write.caret) {
        placeCaret(box, write.caret);
        placedRef.current = { text: write.text, caret: write.caret };
      }
      // The card sits inside the timeline's scroll box: focus must not move it.
      if (write.focus) box.focus({ preventScroll: true });
    }
    setTextRef.current(write.text);
    if (gone.current) return;
    asked.current += 1;
    draw();
  }, []);

  // Words still on their way to the owner's text, as the box's send sees them: those that wait
  // for an input method (R4), and those the owner has not drawn yet.
  const waiting = useRef(false);
  const waiters = useRef<Array<() => void>>([]);
  const waitingChanged = useLeanCallback(() => {
    const held = dRef.current.held.length > 0;
    if (!held && !owed()) for (const landed of waiters.current.splice(0)) landed();
    if (held === waiting.current) return;
    waiting.current = held;
    // A send button that is off on an empty box hears that words are on their way.
    notifyDictationActivity();
  }, [owed]);
  // The commit that shows the last write's draw: nothing is owed any more. A send that asked
  // meanwhile hears, and so does a send button that was told the mic is busy.
  useLayoutEffect(() => {
    if (shown.current === asked.current || drawn !== asked.current) return;
    shown.current = drawn;
    waitingChanged();
    notifyDictationActivity();
  }, [drawn, waitingChanged]);

  /** Words land now, in `el` (null: in the owner's text alone). Whether they are in the text after it (a refined final may find its words gone). */
  const landArrival = useLeanCallback((arrival: Arrival, el: Box | null): boolean => {
    follow(textRef.current);
    const value = textRef.current;
    const box = boxNow(el, value);
    if (arrival.kind === 'refine') {
      const refined = landRefined(dRef.current, box, arrival.words, arrival.provisional);
      if (!refined) return false;
      dRef.current = refined.d;
      if (refined.write) put(refined.write, el);
      return true;
    }
    const isDraft = arrival.kind === 'draft';
    // An edit that touched the draft's words since (or the owner put another text in the box):
    // its span is gone, the words land at the caret instead of over whatever now sits there.
    let d = dRef.current;
    if (d.span && value.slice(d.span.start, d.span.start + d.span.length) !== draftWords.current) d = { ...d, span: null };
    const landed = landWords(d, box, arrival.words, isDraft);
    dRef.current = landed.d;
    draftWords.current = isDraft ? arrival.words : '';
    put(landed.write, el);
    return true;
  }, [follow, put]);

  /** No input method composes in the box any more, or what waited for one can wait no longer: the words that waited land, in the order they came. Whether any did. */
  const landHeld = useLeanCallback((el: Box | null): boolean => {
    const ended = compositionEnded(dRef.current);
    dRef.current = ended.d;
    for (const arrival of ended.due) landArrival(arrival, el);
    // The take those words were of is over by now: its typed record was kept for this landing.
    if (ended.due.length > 0 && !takeRunsRef.current()) dRef.current = takeSettled(dRef.current);
    waitingChanged();
    return ended.due.length > 0;
  }, [landArrival, waitingChanged]);

  // An input method composing in the box. Each composition has a number, so what waited for
  // one lands in a task after its end only if no new one began meanwhile.
  const composition = useRef(0);
  const landAfterComposition = useLeanCallback(() => {
    const seq = composition.current;
    setTimeout(() => { if (composition.current === seq && !gone.current) landHeld(boxOf()); }, 0);
  }, [boxOf, landHeld]);

  // The box's own events (the hook has no hand in its props). Kept on the last box seen: a
  // MicInput the person left hides its box from the writer, and is still the one composed in.
  const heard = useRef<{ el: Box; off: () => void } | null>(null);
  const listen = useLeanCallback(() => {
    const el = boxOf();
    if (!el || heard.current?.el === el) return;
    const replaced = !!heard.current;
    heard.current?.off();
    /** What a key or an input event says of the input method: a start or an end that was never heard is made up for here. */
    const said = (composing: boolean | undefined) => {
      const told = composingSaid(dRef.current, composing);
      if (told.d.composing && !dRef.current.composing) composition.current++;
      dRef.current = told.d;
      if (told.over) landAfterComposition();
    };
    const on: Array<[string, (e: Event) => void]> = [
      ['compositionstart', () => { composition.current++; dRef.current = compositionStarted(dRef.current); }],
      ['compositionend', () => landAfterComposition()],
      // A key no input method is handling says none composes (Safari reports its keys as 229).
      ['keydown', (e) => { const key = e as KeyboardEvent; if (!key.isComposing && key.keyCode !== 229) said(false); }],
      ['input', (e) => said((e as Partial<InputEvent>).isComposing)],
      // The box lost the focus: no input method composes in it any more. Unless the whole
      // window lost it: one may keep its letters open then, and a landing would write under them.
      ['blur', () => {
        const windowLost = typeof document.hasFocus === 'function' && !document.hasFocus();
        if (!windowLost && waitsForComposition(dRef.current)) landAfterComposition();
      }],
    ];
    for (const [type, run] of on) el.addEventListener(type, run);
    heard.current = { el, off: () => { for (const [type, run] of on) el.removeEventListener(type, run); } };
    // The box is another element now. None composes in it, and the old one can no longer say
    // that its composition ended: what waited for that lands in the next task.
    if (replaced && waitsForComposition(dRef.current)) landAfterComposition();
  }, [boxOf, landAfterComposition]);
  const landHeldRef = useRef(landHeld);
  landHeldRef.current = landHeld;
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      shown.current = asked.current;
      heard.current?.off();
      heard.current = null;
      // Words that still wait have no composition left to wait for. They arrived for this text,
      // and its owner may outlive the box: they go into it, by the text alone. Whoever waited
      // for them, or for a draw of this hook's, hears.
      landHeldRef.current(null);
    };
  }, []);
  // After every commit: the box may be mounted, or another element, since the last one.
  useEffect(() => { listen(); });

  /** Words arrived: they land now, or wait for the input method that is composing in the box. */
  const take = useLeanCallback((arrival: Arrival): boolean => {
    listen();
    follow(textRef.current);
    if (arrival.kind !== 'refine') {
      if (dropLate.current) {
        if (arrival.kind === 'final') dropLate.current = false;
        return false;
      }
      if (arrival.kind === 'final') pressed.current = false;
    }
    const taken = arrive(dRef.current, arrival, textRef.current);
    dRef.current = taken.d;
    waitingChanged();
    return taken.now ? landArrival(arrival, boxOf()) : taken.taken;
  }, [boxOf, follow, landArrival, listen, waitingChanged]);

  /** The mic was pressed to start a recording (not the press that stops one). */
  const started = useLeanCallback(() => {
    pressed.current = true;
    dropLate.current = false;
    listen();
  }, [listen]);

  /** The box was sent or moved to another question: no dictation owns any of it, and neither a
   *  take still on its way (pressed for, recording, or being transcribed, a Retry too) nor words
   *  that wait for an input method land in it. */
  const reset = useLeanCallback(() => {
    dRef.current = noDictation();
    if (pressed.current || takeRunsRef.current()) dropLate.current = true;
    pressed.current = false;
    waitingChanged();
  }, [waitingChanged]);

  /** The mic is idle again: a recording that ended without words (a failure) leaves nothing
   *  pressed for, nothing late is still owed to be dropped, and nothing typed from here on is
   *  typed during the take. */
  const settled = useLeanCallback(() => {
    pressed.current = false;
    dropLate.current = false;
    dRef.current = takeSettled(dRef.current);
  }, []);

  return {
    onDraft: useLeanCallback((t: string) => { take({ kind: 'draft', words: t }); }, [take]),
    onTranscribe: useLeanCallback((t: string) => { take({ kind: 'final', words: t }); }, [take]),
    /** Whether the text now holds `finalText` where `provisional` was, or will once an input method is done. */
    onRefine: useLeanCallback((finalText: string, provisional: string): boolean => take({ kind: 'refine', words: finalText, provisional }), [take]),
    started,
    /** The box's text around a take that leaves it before its words are ready (aroundTake). `landed`: the preview a stopped take put in the box; null while it records, or with none. */
    around: useLeanCallback((landed: string | null): { text: string; around: { before: string; after: string } | null } => {
      follow(textRef.current);
      const text = textRef.current, { span, last } = dRef.current;
      const now = boxNow(boxOf(), text);
      const shown = landed !== null ? (last?.text === landed ? { start: last.start, words: landed } : null) : span ? { start: span.start, words: draftWords.current } : null;
      return { text, around: aroundTake(text, now.focused ? now.to : text.length, shown, landed !== null) };
    }, [boxOf, follow]),
    reset,
    settled,
    /** Words are still on their way to the owner's text: final words wait for an input method to
     *  finish composing in the box (R4), or the owner has not drawn the words it was handed. */
    wordsWait: useLeanCallback((): boolean => dRef.current.held.length > 0 || owed(), [owed]),
    /** Resolves once none are, in the commit that shows them: at once when none are. A hook that is gone holds none. */
    landed: useLeanCallback((): Promise<void> => (dRef.current.held.length === 0 && !owed() ? Promise.resolve() : new Promise<void>((resolve) => { waiters.current.push(resolve); })), [owed]),
    /**
     * The box's words were asked to leave a second time while some still wait (R4: a leaving
     * waits only once). They land now, under the composition if one is really still open: its
     * letters go as the person sees them. Whether any did.
     */
    landNow: useLeanCallback((): boolean => (dRef.current.held.length === 0 ? false : landHeld(boxOf())), [boxOf, landHeld]),
  };
}
