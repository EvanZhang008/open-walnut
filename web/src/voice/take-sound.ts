/**
 * Whether a take may hold words, from the mic's loudness: something in it was over the room.
 *
 * Voice mode never drops what the person said (2026-12-20, the user: "my voice was lost too").
 * A take ends without becoming a message in several ways (an answer begins, a sound over an
 * answer is taken for a noise, a tap pauses, a quiet minute, the conversation closes), and each
 * of them used to drop its recording unless voice activity had called something in it speech,
 * or near it. That level is far over what a speech engine can read: a sentence turned down to
 * -56 dBFS on average (0.002 to 0.004 as the mic reads it here) came back word for word
 * (2026-12-26, made-up speech, two voices), where the level for speech is 0.012 and more.
 *
 * So a take is dropped only when nothing in it was 8 dB over the room's floor (and nothing over
 * -56 dBFS: under that there is no voice to read) for two samples in a row. One sample alone is
 * a key press or a click. Everything else is kept and heard (useVoiceConversation `hearAside`).
 *
 * This says nothing about when an answer is stopped or a take begins or ends: those are the
 * rules of voice-activity.ts, which this does not touch. Fed one RMS sample about every 50 ms
 * while a take is open and nothing plays.
 */

/** A sample this many times the room's floor (8 dB over it) is a sound. */
export const SOUND_OVER_ROOM = 2.5;
/** Never one under this (-56 dBFS). */
export const SOUND_MIN_RMS = 0.0016;
/** That many sounds in a row (100 ms) anywhere in a take, and it may hold words. */
const SOUND_MIN_SAMPLES = 2;
/** The floor starts no higher than this, so a voice already going when the mic opens is not taken for the room. */
const FLOOR_START = 0.004;

export class TakeSound {
  /** The room's quiet level: it drops fast to the quiet between words and climbs slowly under a steady sound (as voice-activity.ts tracks its own). */
  private floor: number | null = null;
  private run = 0;
  private found = false;
  private soundAt: number | null = null;

  /** One sample of the mic while the take is open, taken at `now`. */
  push(rms: number, now = performance.now()): void {
    const floor = this.floor ?? Math.min(rms, FLOOR_START);
    if (rms <= Math.max(SOUND_MIN_RMS, floor * SOUND_OVER_ROOM)) this.run = 0;
    else {
      this.soundAt = now;
      if (++this.run >= SOUND_MIN_SAMPLES) this.found = true;
    }
    this.floor = rms < floor ? floor * 0.7 + rms * 0.3 : floor * 0.997 + rms * 0.003;
  }

  /** Something in the take was over the room: it may hold words. */
  get sound(): boolean {
    return this.found;
  }

  /** How long nothing was over the room; null when nothing was yet. */
  stillMs(now = performance.now()): number | null {
    return this.soundAt === null ? null : now - this.soundAt;
  }

  /**
   * A new take: what the last one held is forgotten, the room's floor is kept. `room`: another measure of
   * the same microphone, whose floor is taken when it knows one (a recording that begins beside a take
   * starts with the room that take learned, not with whatever sounds first).
   */
  begin(room?: TakeSound): void {
    this.run = 0;
    this.found = false;
    this.soundAt = null;
    if (room && room.floor !== null) this.floor = room.floor;
  }
}
