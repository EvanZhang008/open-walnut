/**
 * How far the page's audio fell behind the clock, counted from the chunks the audio thread hands
 * over (stop-word.worklet.ts): every chunk is so many milliseconds of sound, and it arrives at a
 * time. Sound that is rendered late or not at all (a busy machine) arrives later than it is long,
 * for good. It sees the playing side only: microphone samples lost while the playing keeps time
 * do not show here.
 *
 * Why it is counted: once the audio has fallen behind, the answer the page plays and the answer
 * the mic hears are no longer in step, so the subtraction leaves the answer's own words in what
 * it hands on and a lone stop word is heard less often (2026-12-23, a Linux machine made busy:
 * 3 of 14 takes heard where the audio had fallen 20 ms or more behind, 40 of 51 where it kept
 * up). It decides nothing: the number goes with each clip and into the voice log, so real use
 * says whether a machine's audio falls behind when it is busy (stop-word-listener.ts).
 *
 * Pure numbers: the worker feeds it, tests run it without a browser.
 */

/** Audio that fell this far behind (ms) within `WINDOW_MS` is no longer in step with the mic: a fall worth telling. */
export const BEHIND_LIMIT_MS = 20;
/** How long a fall counts: the subtraction has learned the new delay well within it. */
const WINDOW_MS = 10_000;
/** The window is kept as the least lateness of each stretch of this length. */
const BLOCK_MS = 500;
/**
 * A chunk that arrives late was held up on its way (this thread was busy) unless the ones after
 * it are late too: the lateness now is the least over this much arrival time. By time, not by
 * count: a thread held up for a second hands over all its waiting chunks at once, the late ones
 * first, and they must not be read without the on-time one behind them.
 */
const LAST_MS = 250;
/**
 * No chunk for this long: the audio stood still (a suspended context), which is not falling
 * behind. A context that stood still for less than this and went on reads as a fall of that length.
 */
const STOPPED_MS = 2_000;

export class AudioBehind {
  private soundMs = 0;
  private lastAt = Number.NEGATIVE_INFINITY;
  private recent: { at: number; late: number }[] = [];
  private blocks: { at: number; least: number }[] = [];

  /** `rate`: the audio context's sample rate. */
  constructor(private readonly rate: number) {}

  /** A chunk of `frames` frames arrived at `now` (ms, any steady clock). */
  push(frames: number, now: number): void {
    if (now - this.lastAt > STOPPED_MS) {
      this.recent = [];
      this.blocks = [];
    }
    this.lastAt = now;
    this.soundMs += (frames / this.rate) * 1000;
    const late = now - this.soundMs;
    this.recent.push({ at: now, late });
    // The oldest goes only once the one after it is old enough to speak for the whole stretch.
    while (this.recent.length > 1 && this.recent[1]!.at <= now - LAST_MS) this.recent.shift();
    const block = this.blocks[this.blocks.length - 1];
    if (!block || now - block.at >= BLOCK_MS) {
      this.blocks.push({ at: now, least: late });
      while (this.blocks[0]!.at < now - WINDOW_MS) this.blocks.shift();
    } else if (late < block.least) {
      block.least = late;
    }
  }

  /** How far (ms) the audio fell behind the clock over the last ten seconds; 0 while it keeps up. */
  get ms(): number {
    if (!this.recent.length) return 0;
    let now = this.recent[0]!.late;
    for (const chunk of this.recent) if (chunk.late < now) now = chunk.late;
    let least = now;
    for (const block of this.blocks) if (block.least < least) least = block.least;
    return Math.round((now - least) * 10) / 10;
  }
}

/** Tells a fall once, then not again until the window that held it has passed. */
export class FallTeller {
  private toldAt = Number.NEGATIVE_INFINITY;

  /** True when `ms` behind at `now` is a fall nobody was told of yet. */
  tell(ms: number, now: number): boolean {
    if (ms < BEHIND_LIMIT_MS || now - this.toldAt < WINDOW_MS) return false;
    this.toldAt = now;
    return true;
  }
}
