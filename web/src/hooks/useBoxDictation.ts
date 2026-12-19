/**
 * Dictation into a plain text box (a textarea or a one-line input), by the composer's rules for
 * someone typing in the box while the words arrive (utils/dictation-landing.ts, R1 to R4). The
 * same pure functions say where the words go and what becomes of the caret; this hook is their
 * wiring for a box whose text its owner holds in React state:
 *
 *   R1      The owner writes the box, so the caret is placed in the commit that shows the text,
 *           and never in a box that changed since.
 *   R2, R3  landWords and landRefined, by the box's text and selection when the words arrive.
 *   R4      The hook listens on the box itself for an input method. Final words and refined
 *           finals that arrive under one wait, and land in a task after its end. `wordsWait`
 *           and `landed` let the box's send wait for them (BoxMic's handle, the quick bar's take).
 *
 * The box is read only while it shows the text the hook is given. One that shows another text
 * (the quick bar in a search mode shows the query, not the message) is not where the person
 * types these words: they go to the end of the text, and that box's caret is neither read nor
 * moved.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { notifyDictationActivity } from '@/hooks/useSendAfterDictation';
import {
  arrive, composingSaid, compositionEnded, compositionStarted, followEdit, landRefined, landWords, noDictation, takeSettled, waitsForComposition,
  type Arrival, type BoxFocus, type BoxWrite, type ComposerDictation,
} from '@/utils/dictation-landing';

type Box = HTMLTextAreaElement | HTMLInputElement;

/** What a write owes the box once it shows `text`: a selection, the focus, or both. */
interface Owed { text: string; caret: { from: number; to: number } | null; focus: boolean }

/** How many frames a box whose owner writes it outside the hook's commit is waited for. */
const FRAMES_WAITED = 6;

/**
 * The box as words find it. A box that shows the text gives its own selection. One that does not
 * show it yet because the write before this one is still on its way to it (two landings in one
 * task) gives the selection that write owes it. Any other box is not read: the end of the text,
 * and nobody in it.
 */
function boxNow(el: Box | null, text: string, owed: Owed | null): BoxFocus {
  const end = { from: text.length, to: text.length };
  if (!el) return { text, ...end, focused: false };
  const focused = document.activeElement === el;
  if (el.value === text) return { text, from: el.selectionStart ?? text.length, to: el.selectionEnd ?? text.length, focused };
  if (owed && owed.text === text) return { text, ...(owed.caret ?? end), focused: focused || owed.focus };
  return { text, ...end, focused: false };
}

export function useBoxDictation(boxRef: RefObject<Box | null>, text: string, setText: (t: string) => void) {
  // The recorder's callbacks and the box's listeners outlive renders: read through refs.
  const textRef = useRef(text);
  textRef.current = text;
  const setTextRef = useRef(setText);
  setTextRef.current = setText;
  /** The text after its last change the dictation's places have followed (the composer's shownTextRef). */
  const shownRef = useRef(text);
  const dRef = useRef<ComposerDictation>(noDictation());
  /** The live draft's words as they were written: a span that no longer holds them is not written over. */
  const draftWords = useRef('');
  // A recording started here and not yet answered with its final text; and one
  // the box was reset under (a send, another question), whose late words go nowhere.
  const inFlight = useRef(false);
  const dropLate = useRef(false);
  const gone = useRef(false);

  // What the last write owes the box. React writes the box's text in a commit after the write
  // here, and a caret placed on the old text is lost when the new one lands (the engine puts it
  // at the end). So it is placed in the commit that shows the text (the layout effect below):
  // nothing typed can fall between the text and its caret. Before 2026-12-18 it was placed in a
  // later frame, and a letter typed in that frame was left behind the caret.
  const owedRef = useRef<Owed | null>(null);
  const settle = useCallback((el: Box) => {
    const due = owedRef.current;
    owedRef.current = null;
    if (!due) return;
    // The card sits inside the timeline's scroll box: focus must not move it.
    if (due.focus) el.focus({ preventScroll: true });
    // A box that no longer holds what the dictation wrote was typed in since (or its owner
    // changed the words): its caret is where that left it, and stays there.
    if (due.caret && el.value === due.text) el.setSelectionRange(due.caret.from, due.caret.to);
  }, []);

  /** The text changed and no dictation wrote it (the person's edit, or the owner's for them): the dictation's places follow it. */
  const follow = useCallback((next: string) => {
    if (next === shownRef.current) return;
    const el = boxRef.current;
    const caret = el && el.value === next && document.activeElement === el ? el.selectionStart : null;
    dRef.current = followEdit(dRef.current, shownRef.current, next, caret, inFlight.current);
    shownRef.current = next;
  }, [boxRef]);

  useLayoutEffect(() => {
    follow(text);
    const el = boxRef.current;
    if (owedRef.current && el && el.value === text) settle(el);
  }, [text, boxRef, follow, settle]);

  /** The one place a dictation writes: the text to the owner, and what the box is owed once it shows it. */
  const put = useCallback((write: BoxWrite, el: Box | null) => {
    const before = owedRef.current;
    textRef.current = write.text;
    shownRef.current = write.text;
    setTextRef.current(write.text);
    // The focus a write still on its way owes is not lost to the one that follows it.
    const owed: Owed = { text: write.text, caret: write.caret, focus: write.focus || !!before?.focus };
    owedRef.current = el && (owed.caret || owed.focus) ? owed : null;
    if (!el || owedRef.current !== owed) return;
    // A box whose text is written outside the hook's commit does not show it in the layout
    // effect: a few frames are waited for it, then what is owed is settled anyway.
    const wait = (frames: number) => requestAnimationFrame(() => {
      if (owedRef.current !== owed) return;
      if (el.value !== owed.text && frames > 0) wait(frames - 1);
      else settle(el);
    });
    wait(FRAMES_WAITED);
  }, [settle]);

  // Words that wait for an input method (R4), as the box's send sees them.
  const waiting = useRef(false);
  const waiters = useRef<Array<() => void>>([]);
  const waitingChanged = useCallback(() => {
    const now = dRef.current.held.length > 0;
    if (now === waiting.current) return;
    waiting.current = now;
    if (!now) for (const landed of waiters.current.splice(0)) landed();
    // A send button that is off on an empty box hears that words are on their way.
    notifyDictationActivity();
  }, []);

  /** Words land now. Whether they are in the text after it (a refined final may find its words gone). */
  const landArrival = useCallback((arrival: Arrival): boolean => {
    follow(textRef.current);
    const el = boxRef.current;
    const value = textRef.current;
    const box = boxNow(el, value, owedRef.current);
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
  }, [boxRef, follow, put]);

  // An input method composing in the box. Each composition has a number, so what waited for
  // one lands in a task after its end only if no new one began meanwhile.
  const composition = useRef(0);
  const landAfterComposition = useCallback(() => {
    const seq = composition.current;
    setTimeout(() => {
      if (composition.current !== seq || gone.current) return;
      const ended = compositionEnded(dRef.current);
      dRef.current = ended.d;
      for (const arrival of ended.due) landArrival(arrival);
      // The take those words were of is over by now: its typed record was kept for this landing.
      if (ended.due.length > 0 && !inFlight.current) dRef.current = takeSettled(dRef.current);
      waitingChanged();
    }, 0);
  }, [landArrival, waitingChanged]);

  // The box's own events (the hook has no hand in its props). Kept on the last box seen: a
  // MicInput the person left hides its box from the writer, and is still the one composed in.
  const heard = useRef<{ el: Box; off: () => void } | null>(null);
  const listen = useCallback(() => {
    const el = boxRef.current;
    if (!el || heard.current?.el === el) return;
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
  }, [boxRef, landAfterComposition]);
  // After every commit: the box may be mounted, or another element, since the last one.
  useEffect(() => { listen(); });
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      heard.current?.off();
      heard.current = null;
      for (const landed of waiters.current.splice(0)) landed();
    };
  }, []);

  /** Words arrived: they land now, or wait for the input method that is composing in the box. */
  const take = useCallback((arrival: Arrival): boolean => {
    listen();
    follow(textRef.current);
    if (arrival.kind !== 'refine') {
      if (dropLate.current) {
        if (arrival.kind === 'final') dropLate.current = false;
        return false;
      }
      if (arrival.kind === 'final') inFlight.current = false;
    }
    const taken = arrive(dRef.current, arrival, textRef.current);
    dRef.current = taken.d;
    waitingChanged();
    return taken.now ? landArrival(arrival) : taken.taken;
  }, [follow, landArrival, listen, waitingChanged]);

  /** The mic was pressed to start a recording (not the press that stops one). */
  const started = useCallback(() => {
    inFlight.current = true;
    dropLate.current = false;
    listen();
  }, [listen]);

  /** The box was sent or moved to another question: no dictation owns any of it, and neither a
   *  recording still being transcribed nor words that wait for an input method land in it. */
  const reset = useCallback(() => {
    dRef.current = noDictation();
    if (inFlight.current) dropLate.current = true;
    inFlight.current = false;
    waitingChanged();
  }, [waitingChanged]);

  /** The mic is idle again: a recording that ended without words (a failure) leaves nothing in
   *  flight, nothing late is still owed to be dropped, and nothing typed from here on is typed
   *  during the take. */
  const settled = useCallback(() => {
    inFlight.current = false;
    dropLate.current = false;
    dRef.current = takeSettled(dRef.current);
  }, []);

  return {
    onDraft: useCallback((t: string) => { take({ kind: 'draft', words: t }); }, [take]),
    onTranscribe: useCallback((t: string) => { take({ kind: 'final', words: t }); }, [take]),
    /** Whether the text now holds `finalText` where `provisional` was, or will once an input method is done. */
    onRefine: useCallback((finalText: string, provisional: string): boolean => take({ kind: 'refine', words: finalText, provisional }), [take]),
    started,
    reset,
    settled,
    /** Final words wait for an input method to finish composing in the box (R4). */
    wordsWait: useCallback((): boolean => dRef.current.held.length > 0, []),
    /** Resolves once no words wait: at once when none do. */
    landed: useCallback((): Promise<void> => (dRef.current.held.length === 0 ? Promise.resolve() : new Promise<void>((resolve) => { waiters.current.push(resolve); })), []),
  };
}
