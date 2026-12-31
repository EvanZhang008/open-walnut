/**
 * Whether a take may hold words, from the mic's loudness: something in it was over the room.
 *
 * Voice mode never drops what the person said, however quiet it was.
 * A take ends without becoming a message in several ways (an answer begins, a sound over an
 * answer is taken for a noise, a tap pauses, a quiet minute, the conversation closes). Voice
 * activity calling something in it speech, or near it, is too strict a test for keeping the
 * recording: that level is far over what a speech engine can read. Synthetic speech turned down
 * to -56 dBFS on average (0.002 to 0.004 as the mic reads it here) is still transcribed word
 * for word, where the level for speech is 0.012 and more.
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

/**
 * What the mic read in a take so far, for a log row (hold-numbers.ts): how many samples, how many of them
 * over the room, the loudest, and how long after the first sample the last one over the room came (0 with none).
 */
export interface TakeCounts {
  samples: number;
  sounds: number;
  peak: number;
  lastSoundMs: number;
}

export class TakeSound {
  /** The room's quiet level: it drops fast to the quiet between words and climbs slowly under a steady sound (as voice-activity.ts tracks its own). */
  private floor: number | null = null;
  private run = 0;
  private found = false;
  private soundAt: number | null = null;
  /** Counted for the log only (`counts`): nothing here is decided by them. */
  private firstAt: number | null = null;
  private samples = 0;
  private sounds = 0;
  private peak = 0;

  /** One sample of the mic while the take is open, taken at `now`. */
  push(rms: number, now = performance.now()): void {
    const floor = this.floor ?? Math.min(rms, FLOOR_START);
    this.firstAt ??= now;
    this.samples++;
    if (rms > this.peak) this.peak = rms;
    if (rms <= Math.max(SOUND_MIN_RMS, floor * SOUND_OVER_ROOM)) this.run = 0;
    else {
      this.soundAt = now;
      this.sounds++;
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

  /** What the take read so far, as it stands now (a copy: the next sample does not change it). */
  get counts(): TakeCounts {
    return { samples: this.samples, sounds: this.sounds, peak: this.peak, lastSoundMs: this.soundAt === null || this.firstAt === null ? 0 : this.soundAt - this.firstAt };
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
    this.firstAt = null;
    this.samples = this.sounds = this.peak = 0;
    if (room && room.floor !== null) this.floor = room.floor;
  }
}
