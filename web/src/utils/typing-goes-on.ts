/**
 * Words typed on after the box is gone are words, never the page's shortcuts.
 *
 * 2026-12-24, Quick sort: a reply is sent, its box closes with the card, the focus falls to the page
 * and the next card moves up. "and dig 1", typed on without a pause, then marked two other tasks done
 * and put a third in a tier.
 *
 * So a key that lands outside every box within GOES_ON_MS of the last key he typed, in a box or after
 * it, or of his press on a Send, is typing that goes on: a stop to think in the middle of a sentence is
 * no end of it (2026-12-25, the retest: 1.3 s between two words was). It counts from what he did, not
 * from when the box went: a slow send he waits for is a pause, and a box that is still "Sending" hears
 * what he types meanwhile. A handler of bare keys asks `typingGoesOn(e)` (pageShortcutBlocked does it
 * for the page's shortcuts; a prompt card's number keys and the sweep of the Threads list ask it
 * themselves) and leaves such a key alone.
 *
 * His own leaving ends it at once: Escape, Tab, an arrow or another key that types nothing outside the
 * box, a press anywhere but on a Send. The next key is then a shortcut as ever. So is the third press in
 * a row of one key with no other since the box went ("d", "d", "d"): he asks for it again and again, and
 * no word goes on like that ("add" cut after its "a" goes on with two).
 */
import { isSendKey } from './composer-caret-keep';
import { isTypingPlace } from './focus-unless-typing';
import { inputPressedAt } from './input-time';

export const GOES_ON_MS = 3_000;

/** Until when a key outside every box is still typing. */
let until = 0;
/** The keys taken as words since he last typed in a box: the one key while all were the same, and how many. */
let only: string | null = null;
let count = 0;
const read = new WeakMap<Event, boolean>();

const typed = (at: number) => { until = at + GOES_ON_MS; count = 0; };
const over = () => { until = 0; };

/** Keys that are pressed on the way to another one, and say nothing by themselves. */
const HELD = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']);

/** What a page's bare key can be: Backspace three times, or "...", asks for nothing. */
const SHORTCUT = /^[a-z0-9/]$/i;

function judge(e: KeyboardEvent): boolean {
  if (HELD.has(e.key)) return false;
  const at = inputPressedAt(e);
  const target = e.target as Element | null;
  if (isTypingPlace(target) || isTypingPlace(document.activeElement)) {
    if (e.key === 'Escape' || e.key === 'Tab') over();
    // Cmd+Enter sends too; another chord types nothing and leaves him where he was.
    else if (e.key === 'Enter' || !(e.metaKey || e.ctrlKey)) typed(at);
    return false;
  }
  // Send, reached by Tab and pressed by the keyboard.
  if ((e.key === 'Enter' || e.key === ' ') && isSendKey(target)) { typed(at); return false; }
  if (e.metaKey || e.ctrlKey) return false;
  const types = e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Process' || e.key === 'Dead';
  if (!types || at > until) { over(); return false; }
  only = SHORTCUT.test(e.key) && (count === 0 || only === e.key) ? e.key : null;
  // A held key repeats by itself: that is not him asking again.
  if (!e.repeat) count++;
  if (only !== null && count >= 3) { over(); return false; }
  until = at + GOES_ON_MS;
  return true;
}

/** Is this key, pressed outside every box, a word he is still typing? Judged once per key, whoever asks first. */
export function typingGoesOn(e: KeyboardEvent): boolean {
  let goesOn = read.get(e);
  if (goesOn === undefined) read.set(e, goesOn = judge(e));
  return goesOn;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', typingGoesOn, true);
  window.addEventListener('pointerdown', (e) => { if (isSendKey(e.target as Element | null)) typed(inputPressedAt(e)); else over(); }, true);
}
