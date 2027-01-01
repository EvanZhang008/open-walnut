/** The composer's part in voice/left-takes.ts: a take it is left with as it goes, and the words of one that an earlier box of the same draft left. */
import { useEffect, useRef, type RefObject } from 'react';
import type { MicControl } from '../common/MicButton';
import { withLeftWords, type BoxWrite, type ComposerDictation } from '@/utils/dictation-landing';
import { keepLeftTake, onLeftWords, resumeLeftTakes } from '@/voice/left-takes';

export function useLeftTake(draftKey: string | undefined, box: { mic: RefObject<MicControl | null>; el: RefObject<HTMLTextAreaElement | null>; dictation: RefObject<ComposerDictation>; /** Its text after the last change of it, typed or written. */ shown: RefObject<string>; put: (write: BoxWrite) => void }): void {
  const now = useRef({ draftKey, ...box });
  now.current = { draftKey, ...box };
  useEffect(() => () => {
    const { draftKey: key, mic, dictation, shown } = now.current, control = mic.current;
    // Nothing said in it: it ends with its box, as it did.
    if (!key || !control?.busy() || !control.heard()) return;
    const { span, last, held } = dictation.current, text = shown.current;
    void control.handOff().then((clip) => {
      if (!clip) return;
      // Held for an input method: it stands in the box as the live draft still.
      if (clip.landed === null || held.length) { void keepLeftTake(key, clip, span ? { words: text.slice(span.start, span.start + span.length), start: span.start } : null); return; }
      // Its preview is in the box as text: one the person changed since is what they mean to say (aroundTake).
      const as = last?.text === clip.landed && text.startsWith(clip.landed, last.start) ? { words: clip.landed, start: last.start } : null;
      void keepLeftTake(as && key, clip, as);
    });
  }, []);
  useEffect(() => {
    resumeLeftTakes();
    if (!draftKey) return undefined;
    return onLeftWords(draftKey, (words, shown) => {
      const { el: ref, mic, dictation, put } = now.current, el = ref.current;
      if (!el || dictation.current.composing || dictation.current.span || mic.current?.busy()) return false;
      const next = withLeftWords(el.value, words, shown);
      put({ text: next.text, caret: document.activeElement === el ? { from: next.caret(el.selectionStart), to: next.caret(el.selectionEnd) } : null, focus: false });
      return true;
    });
  }, [draftKey]);
}
