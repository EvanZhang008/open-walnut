/**
 * A settings row that listens for its new key (Settings > Keyboard shortcuts, the dictation key
 * in Settings > Voice): while `listening`, the next key press is the new key and nothing else on
 * the page sees it. Escape alone cancels; a modifier pressed alone waits for its key; the window
 * losing focus cancels. `onChord` gets the chord (null for a key no chord ends in) and the event,
 * for a caller that needs the physical key too.
 */
import { useEffect } from 'react';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { chordOf } from './chords';

export function useChordRecorder(
  listening: boolean,
  onChord: (chord: string | null, e: KeyboardEvent) => void,
  onCancel: () => void,
): void {
  const chordRef = useCommittedRef(onChord);
  const cancelRef = useCommittedRef(onCancel);
  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) { cancelRef.current(); return; }
      // A modifier on its own: wait for the key that goes with it.
      if (e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Shift') return;
      chordRef.current(chordOf(e), e);
    };
    const onUp = (e: KeyboardEvent) => { e.stopImmediatePropagation(); };
    const stop = () => cancelRef.current();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onUp, true);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onUp, true);
      window.removeEventListener('blur', stop);
    };
  }, [listening, chordRef, cancelRef]);
}
