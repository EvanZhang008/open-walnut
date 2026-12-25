/**
 * Words typed on after the box is gone are words, never the page's shortcuts.
 *
 * 2026-12-24, Quick sort: a reply is sent, its box closes with the card, the focus falls to the page
 * and the next card moves up. "and dig 1", typed on without a pause, then marked two other tasks done
 * and put a third in a tier.
 *
 * So a key that lands outside every box within GOES_ON_MS of the last key he typed in one, or of his
 * press on a Send, is typing that goes on, and so is each further key within PAUSE_MS of the last. It
 * counts from what he did, not from when the box went: a slow send he waits for is a pause, and a box
 * that is still "Sending" hears what he types meanwhile. A handler of bare keys asks `typingGoesOn(e)`
 * (pageShortcutBlocked does it for the page's shortcuts; a prompt card's number keys and the sweep of
 * the Threads list ask it themselves) and leaves such a key alone.
 *
 * His own leaving ends it at once: Escape, Tab, an arrow or another key that types nothing outside the
 * box, a press anywhere but on a Send. The next key is then a shortcut as ever.
 */
import { isSendKey } from './composer-caret-keep';
import { isTypingPlace } from './focus-unless-typing';
import { inputPressedAt } from './input-time';

export const GOES_ON_MS = 2_000;
/** The longest gap between two keys of one sentence, once keys land outside a box. */
export const PAUSE_MS = 1_000;

/** Until when a key outside every box is still typing. */
let until = 0;
/** The last key taken as a word: the same one again asks for its shortcut, and puts the end off no further. */
let last = '';
const read = new WeakMap<Event, boolean>();

const typed = (at: number) => { until = at + GOES_ON_MS; last = ''; };
const over = () => { until = 0; };

/** Keys that are pressed on the way to another one, and say nothing by themselves. */
const HELD = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']);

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
  if (e.key !== last) until = Math.max(until, at + PAUSE_MS);
  last = e.key;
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
