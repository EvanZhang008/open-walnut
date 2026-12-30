/**
 * The reader's own ways down a scroll box that it hears of by its scrolls alone: its scrollbar in his hand, and
 * a scroll key with the focus on the page, which goes to the box pressed last. A wheel, a finger and a key
 * inside the box tell of themselves (SessionChatHistory `readerMovesDown`). Without these, a chat read 50 px over
 * its end and loaded anew was taken to its end and did not follow it (2026-12-30).
 */
import { pointerHeld } from '@/utils/still-watch';
import { READER_DOWN_MS } from './follow-resume';

const DOWN_KEYS = new Set(['End', 'PageDown', 'ArrowDown', ' ']);
const FIELD = 'textarea, input, select, [contenteditable="true"], [contenteditable=""]';

export interface DownByHand {
  /** Whether a scroll down the box is told of now is his. */
  his: () => boolean;
  end: () => void;
}

export function watchDownByHand(box: HTMLElement): DownByHand {
  // It hears presses from the first time it is asked.
  pointerHeld();
  let pressAt = -Infinity, keyAt = -Infinity;
  // Aimed at the box itself, not at a row in it: its scrollbar, drawn over its padding or beside it (an overlay
  // scrollbar cannot be told from the padding under it, utils/scrollbar-press.ts). A button he presses is no way down.
  const onPress = (e: Event) => { pressAt = e.target === box ? Date.now() : -Infinity; };
  const onKey = (e: KeyboardEvent) => {
    if (!DOWN_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) return;
    if (e.target instanceof Element && (box.contains(e.target) || e.target.closest(FIELD))) return;
    keyAt = Date.now();
  };
  const page = box.ownerDocument;
  box.addEventListener('pointerdown', onPress, { passive: true });
  page.addEventListener('keydown', onKey, { passive: true });
  // A press on the track is over before its scroll is.
  const lately = (at: number) => Date.now() - at < READER_DOWN_MS;
  return {
    his: () => lately(keyAt) || lately(pressAt) || (pressAt > 0 && pointerHeld()),
    end: () => { box.removeEventListener('pointerdown', onPress); page.removeEventListener('keydown', onKey); },
  };
}
