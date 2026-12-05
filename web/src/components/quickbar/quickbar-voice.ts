/**
 * The quick bar's microphone is a switch that stays as the person left it (2026-12-04, the user:
 * "if I had it on last time it is on this time ... and when I turn it off it remembers"): Cmd-K
 * opens the bar listening when the mic was last turned on by hand, and silent when it was last
 * turned off by hand.
 *
 * Turned on: Cmd-Shift-K (in the bar, or from the page, which opens it listening), or the mic
 * button while it is idle. Turned off: Cmd-Shift-K, or Esc during a take ("stop listening": the
 * words stay, nothing is sent), however that take began. A send is neither (Enter, the count
 * after a take, and the mic button or Control-Option-Command-Space pressed during a take, which
 * both mean "done speaking"): voice stays as it was, so a person who speaks every message never
 * turns it on twice.
 *
 * Opening with Control-Option-Command-Space or the rail's magnifier always listens and writes
 * nothing here.
 *
 * Kept as a page view (utils/view-memory.ts): it survives a reload and an app restart, the Mac
 * app's panel and the page read the same one, and another device takes it on at its next boot.
 * Read at each open, never held in state: the other surface may have switched it since.
 */
import { isBoolean, shownText, storedView, viewKey, writeView } from '@/utils/view-memory';
import { claimPrefKey } from '@/utils/ui-prefs-sync';

const VOICE_KEY = viewKey('quickbar', 'voice');

/** The mic as the person last left it; off until they turn it on once. */
export function voiceLeftOn(): boolean {
  return storedView(shownText(VOICE_KEY), null, isBoolean) ?? false;
}

export function rememberVoice(on: boolean): void {
  // The person's own choice: a server value read late (a slow first read) never puts the old one back.
  claimPrefKey(VOICE_KEY);
  writeView(VOICE_KEY, null, on);
}
