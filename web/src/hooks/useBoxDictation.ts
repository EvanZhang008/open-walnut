/**
 * Dictation into a plain text box (a textarea or a one-line input), with the composer's
 * rules (ChatInput's writeDictation): each live draft replaces the span the last
 * one wrote, the final text replaces it too and only then takes focus and the
 * caret, and a refined final swaps in only while the words are still untouched.
 *
 * Of the rules for someone typing in the box while the words arrive (utils/dictation-landing.ts)
 * this hook follows the first: the caret is placed in the commit that shows the text, and never
 * in a box that changed since. The others (their caret kept through a landing, words kept out
 * of the word being typed, nothing written under an input method) are the composer's so far.
 */
import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { shiftCaret, spliceDictation, type DictationSpan } from '@/utils/dictation-landing';

type Box = HTMLTextAreaElement | HTMLInputElement;
/** A caret owed to the box. `changedSince`: the box no longer holds what the dictation wrote
 *  (someone typed in it, or its owner rewrote the words). Not the composer's "typed during the
 *  take" (noteTyped): this hook keeps no such record. */
type Place = (changedSince: boolean) => void;

/** Place every caret owed. A box that no longer holds what the dictation wrote was typed in
 *  since (or its owner changed the words): its caret is where that left it, and stays there. */
function settle(el: Box, owed: { current: Place[] }, written: { current: string }): void {
  const due = owed.current;
  owed.current = [];
  const changedSince = el.value !== written.current;
  for (const place of due) place(changedSince);
}

/** Owe the box a caret. A box whose text is written outside the hook's commit does not show it
 *  in the hook's layout effect: a few frames are waited for it, then what is owed is settled anyway. */
function owe(el: Box, place: Place, owed: { current: Place[] }, shown: { current: string }, written: { current: string }): void {
  owed.current.push(place);
  const wait = (frames: number) => requestAnimationFrame(() => {
    if (!owed.current.includes(place)) return;
    if (el.value !== shown.current && frames > 0) wait(frames - 1);
    else settle(el, owed, written);
  });
  wait(6);
}

export function useBoxDictation(boxRef: RefObject<Box | null>, text: string, setText: (t: string) => void) {
  // The recorder's callbacks outlive renders: read the box's text through a ref.
  const textRef = useRef(text);
  textRef.current = text;
  // The box's text as a dictation last wrote it (the final words, or their refined ones).
  const writtenRef = useRef(text);
  // Carets owed to the box. React writes the box's text in a commit after the write here, and a
  // caret placed on the old text is lost when the new one lands (the engine puts it at the end).
  // So each is placed in the commit that shows the text (the layout effect below): nothing typed
  // can fall between the text and its caret. Before 2026-12-18 it was placed in a later frame,
  // and a letter typed in that frame was left behind the caret (utils/dictation-landing.ts).
  const owed = useRef<Place[]>([]);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (owed.current.length > 0 && el && el.value === textRef.current) settle(el, owed, writtenRef);
  }, [text, boxRef]);
  const spanRef = useRef<DictationSpan | null>(null);
  const lastRef = useRef<{ start: number; text: string } | null>(null);
  const draftText = useRef('');
  // A recording started here and not yet answered with its final text; and one
  // the box was reset under (a send, another question), whose late words go nowhere.
  const inFlight = useRef(false);
  const dropLate = useRef(false);

  const write = useCallback((words: string, isDraft: boolean) => {
    if (dropLate.current) {
      if (!isDraft) dropLate.current = false;
      return;
    }
    if (!isDraft) inFlight.current = false;
    const el = boxRef.current;
    const value = textRef.current;
    // An edit that moved or touched the draft's words since: its span is gone, the
    // words land at the caret instead of over whatever now sits at those offsets.
    const held = spanRef.current;
    if (held && value.slice(held.start, held.start + held.length) !== draftText.current) spanRef.current = null;
    const { next, start } = spliceDictation(value, el?.selectionStart ?? value.length, spanRef.current, words);
    textRef.current = next;
    setText(next);
    if (isDraft) { spanRef.current = { start, length: words.length }; draftText.current = words; return; }
    spanRef.current = null;
    lastRef.current = { start, text: words };
    writtenRef.current = next;
    // The card sits inside the timeline's scroll box: focus must not move it. The caret goes after
    // the words as they stand then: a refine that landed first has already changed them.
    if (!el) return;
    owe(el, (changedSince) => {
      el.focus({ preventScroll: true });
      if (changedSince) return;
      const at = lastRef.current;
      const caret = at ? at.start + at.text.length : start + words.length;
      el.setSelectionRange(caret, caret);
    }, owed, textRef, writtenRef);
  }, [boxRef, setText]);

  const onRefine = useCallback((finalText: string, provisional: string): boolean => {
    const at = lastRef.current;
    const value = textRef.current;
    if (!at || at.text !== provisional || spanRef.current) return false;
    if (value.slice(at.start, at.start + provisional.length) !== provisional) return false;
    if (finalText === provisional) return true;
    const next = value.slice(0, at.start) + finalText + value.slice(at.start + provisional.length);
    // A new value puts the browser's caret at the end of the box: keep it where the person had it.
    const el = boxRef.current;
    const held = el && document.activeElement === el
      ? { from: el.selectionStart ?? next.length, to: el.selectionEnd ?? next.length }
      : null;
    textRef.current = next;
    setText(next);
    lastRef.current = { start: at.start, text: finalText };
    writtenRef.current = next;
    if (el && held) {
      const from = shiftCaret(held.from, at.start, provisional.length, finalText.length);
      const to = shiftCaret(held.to, at.start, provisional.length, finalText.length);
      owe(el, (changedSince) => { if (document.activeElement === el && !changedSince) el.setSelectionRange(from, to); }, owed, textRef, writtenRef);
    }
    return true;
  }, [boxRef, setText]);

  /** The mic was pressed to start a recording (not the press that stops one). */
  const started = useCallback(() => {
    inFlight.current = true;
    dropLate.current = false;
  }, []);

  /** The box was sent or moved to another question: no dictation owns any of it,
   *  and a recording still being transcribed must not land in it. */
  const reset = useCallback(() => {
    spanRef.current = null;
    lastRef.current = null;
    if (inFlight.current) dropLate.current = true;
    inFlight.current = false;
  }, []);

  /** The mic is idle again: a recording that ended without words (a failure)
   *  leaves nothing in flight, and nothing late is still owed to be dropped. */
  const settled = useCallback(() => {
    inFlight.current = false;
    dropLate.current = false;
  }, []);

  return {
    onDraft: useCallback((t: string) => write(t, true), [write]),
    onTranscribe: useCallback((t: string) => write(t, false), [write]),
    onRefine,
    started,
    reset,
    settled,
  };
}
