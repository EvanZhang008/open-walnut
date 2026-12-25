/**
 * Words typed on after the box is gone are words, never the page's shortcuts.
 *
 * 2026-12-24, Quick sort: a reply is sent, its box closes with the card, the focus falls to the page
 * and the next card moves up. "and dig 1", typed on without a pause, then marked two other tasks done
 * and put a third in a tier.
 *
 * So a key that lands outside every box within GOES_ON_MS of the last key he typed, in a box or after
 * it, or of his press on a Send, is typing that goes on: a stop to think in the middle of a sentence is
 * no end of it (2026-12-25, the retest: 1.3 s between two words was). A slow send counts from the moment
 * it closes its box: he waits on a locked "Sending" box, and goes on when it is gone. A handler of bare keys asks `typingGoesOn(e)` (pageShortcutBlocked does it
 * for the page's shortcuts; a prompt card's number keys and the sweep of the Threads list ask it
 * themselves) and leaves such a key alone.
 *
 * His own leaving ends it at once: Escape, Tab, an arrow or another key that types nothing outside the
 * box, a press anywhere but on a Send. The next key is then a shortcut as ever. So is the third press in
 * a row of one key with no other since the box went ("d", "d", "d"): he asks for it again and again, and
 * no word goes on like that ("add" cut after its "a" goes on with two).
 */
import { boxOfSend, isSendKey } from './composer-caret-keep';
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

/** How often a box on its way is looked at, and how long after his send it may take to lock (a mic's last words come first). */
const LOOK_MS = 100;
const LOCKS_MS = 1_000;
/** The box on its way, while there is one: its next look, and the timer of the looks. */
let following: { look: () => void; timer: ReturnType<typeof setInterval> } | null = null;
const isLocked = (field: HTMLTextAreaElement) => field.readOnly || field.disabled;
const unfollow = () => { if (following) clearInterval(following.timer); following = null; };
const over = () => { until = 0; unfollow(); };

/**
 * He sent the words of `box`: once a send that locked it takes it off the page, the time counts anew.
 * Looked at, for a box taken away need tell nobody (WebKit sends no focusout), and only while it is
 * locked: a composer that stays open is left alone after its first second.
 */
function follow(box: Element | null, at: number): void {
  const field = box as HTMLTextAreaElement;
  // Another Enter in a box on its way sends nothing: it is followed already.
  if (following && field && isLocked(field)) return;
  unfollow();
  if (!isTypingPlace(box)) return;
  let locked = false;
  const look = () => {
    locked ||= field.isConnected && isLocked(field);
    const now = performance.now();
    if (!field.isConnected) { unfollow(); if (locked) typed(now); }
    else if (locked ? !isLocked(field) : now - at > LOCKS_MS) unfollow();
  };
  following = { look, timer: setInterval(look, LOOK_MS) };
}
/** He sends, by a key in the box or on the Send at `key`: from the box that Send stands with, else the one with the caret. */
const sent = (at: number, key: Element | null) => { typed(at); follow(boxOfSend(key) ?? document.activeElement, at); };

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
    else if (e.key === 'Enter') sent(at, target);
    else if (!(e.metaKey || e.ctrlKey)) typed(at);
    return false;
  }
  // Send, reached by Tab and pressed by the keyboard.
  if ((e.key === 'Enter' || e.key === ' ') && isSendKey(target)) { sent(at, target); return false; }
  if (e.metaKey || e.ctrlKey) return false;
  // A key may come before the next look at a box that has just gone, and one pressed while it is still on its way is a word.
  following?.look();
  if (following) until = Math.max(until, at);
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
  window.addEventListener('pointerdown', (e) => { if (isSendKey(e.target as Element | null)) sent(inputPressedAt(e), e.target as Element); else over(); }, true);
}
