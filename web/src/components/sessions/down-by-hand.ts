/**
 * The reader's own ways down a scroll box that it hears of by its scrolls alone: its scrollbar in his hand, and a
 * scroll key with nothing on the page focused, which goes to the box pressed last. A wheel, a finger and a key
 * inside the box tell of themselves (SessionChatHistory `readerMovesDown`). Without these, a chat read 50 px over
 * its end and loaded anew was taken to its end and did not follow it (2026-12-30).
 *
 * A page shows many chats, and each is scrolled by the app too (a divider he drags narrows it, and his line is put
 * back): a press or a key that went anywhere else is no hand on this one.
 */
import { pointerHeld } from '@/utils/still-watch';
import { READER_DOWN_MS } from './follow-resume';

const DOWN_KEYS = new Set(['End', 'PageDown', 'ArrowDown', ' ']);

export interface DownByHand {
  /** Whether a scroll down the box is told of now is his. */
  his: () => boolean;
  end: () => void;
}

export function watchDownByHand(box: HTMLElement): DownByHand {
  // It hears presses from the first time it is asked.
  pointerHeld();
  const page = box.ownerDocument;
  // The last press on the page: `barAt`, when it was on the box itself; `pressedHere`, on the box or in it.
  let barAt = -Infinity, keyAt = -Infinity, pressedHere = false;
  const onPress = (e: Event) => {
    // The box itself, not a row in it: its scrollbar, drawn over its padding or beside it (an overlay scrollbar
    // cannot be told from the padding under it, utils/scrollbar-press.ts).
    barAt = e.target === box ? Date.now() : -Infinity;
    pressedHere = box.contains(e.target as Node | null);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!DOWN_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey) || e.defaultPrevented) return;
    if (pressedHere && (e.target === page.body || e.target === page.documentElement)) keyAt = Date.now();
  };
  page.addEventListener('pointerdown', onPress, { capture: true, passive: true });
  page.addEventListener('keydown', onKey, { passive: true });
  // A press on the track is over before its scroll is.
  const lately = (at: number) => Date.now() - at < READER_DOWN_MS;
  return {
    his: () => lately(keyAt) || lately(barAt) || (barAt > 0 && pointerHeld()),
    end: () => { page.removeEventListener('pointerdown', onPress, { capture: true }); page.removeEventListener('keydown', onKey); },
  };
}
