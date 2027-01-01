/**
 * Whether a running take holds something the person said, asked while it runs and answered at once: a view that opens the
 * mic by itself (the Card view, components/org/card-voice.ts) has to tell "he said something" from "he only pressed a key".
 *
 * What was shown as words was said. Sound over the room's own level that no preview has come back for yet counts as said
 * too: taken for silence, his words would be lost, while the other mistake only sends a clip nobody spoke in. A preview
 * that came back with no words says what the sound it was made of is: no voice, and where that sound went on without a
 * pause, how loud the room is. What was said after that sound ended is not judged by it.
 */

/** Sound under this is nobody's voice (0..1, the frame's own level). */
const VOICE_RMS = 0.012;
/** So many samples of it are more than a key's click. */
const VOICED_TICKS = 3;
/** A voice stands over the room by this much. */
const OVER_ROOM = 1.6;
/** No room is louder than this: a voice the engine made nothing of is not the room. */
const LOUDEST_ROOM = 0.05;
/** A room sounds all the time: so much of a stretch is over VOICE_RMS, and it is at least so many samples long. */
const STEADY = 0.8, STRETCH_TICKS = 10;
/** A word the recorder cut in half at the end of what a preview heard (ms). */
export const CUT_WORD_MS = 300;
/** How loud the room is, as far as this page knows: the next take starts with it. */
let room = 0;

export class HeardYet {
  private words = false;
  private long = false;
  private ticks: { at: number; rms: number }[] = [];
  private loud = 0;

  /** One sample of the level. */
  sample(at: number, rms: number): void {
    if (rms >= VOICE_RMS) this.loud += 1;
    this.ticks.push({ at, rms });
    // No preview for minutes: what was said by now stays said.
    if (this.ticks.length > 3000) { this.long ||= this.heard(); this.ticks.splice(0, 1000); }
  }

  /** A preview of all that was recorded till `upTo` came back: `words`, or none. */
  preview(upTo: number, words: boolean): void {
    if (words) { this.words = true; return; }
    if (this.words) return;
    const before = this.ticks.filter((t) => t.at <= upTo).map((t) => t.rms).sort((a, b) => a - b);
    if (before.length >= STRETCH_TICKS && before[Math.ceil(before.length * (1 - STEADY))]! >= VOICE_RMS) room = Math.min(LOUDEST_ROOM, before[Math.floor(before.length * 0.9)]!);
    this.ticks = this.ticks.filter((t) => t.at > upTo);
  }

  heard(): boolean {
    return this.words || this.long || this.ticks.filter((t) => t.rms >= VOICE_RMS && t.rms > room * OVER_ROOM).length >= VOICED_TICKS;
  }

  /** Words of it were shown: heard by more than its loudness. */
  sure(): boolean { return this.words; }

  /** No sound loud enough for a voice in all of it: there is nothing to keep. */
  silent(): boolean { return !this.words && !this.long && this.loud < VOICED_TICKS; }
}

/** Tests: a page that knows nothing of its room. */
export function forgetRoomForTest(): void { room = 0; }
