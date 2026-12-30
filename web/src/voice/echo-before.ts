/**
 * A short sound taken out of the microphone once more, with the echo subtraction's filter as it was
 * before the sound began (echo-subtract.ts keeps the filter learning all the time, the sound included).
 *
 * Why. The filter cannot know at a word's first sample that someone is talking, so it learns from the
 * word too: for as long as the word lasts it takes for the answer whatever of the word is like the
 * answer's sound of that moment, and subtracts it. How much depends on what the answer says under the
 * word, not on how long the answer has been read. Measured 2026-12-29 on 12 kept takes of the real page
 * with a "Stop." from a metre mixed in (scripts/voice/replay-streams.ts, --level 0.17, medians): with the
 * word 1.1 s into the answer 0.67 of it was left and it stood 1.7 times over everything else in its
 * stretch; 3.1 s in, all of it and 8.3 times; 3.7 s in, 0.68 and 1.7 times again. A speech engine read
 * such clips as a stop phrase in 2 of 12 takes at 1.1 s ("slap" in most), 9 of 9 at 3.1 s and 6 of 9 at
 * 3.7 s; on the real page a lone "Stop." from a metre, 1 s into the answer, stopped it in 10 of 18 takes
 * and 3 s in, in 18 of 18. The filter's step is not what to turn: at half of it 0.79 was left and the
 * word stood 2.8 times over the rest, and a filter that learns that slowly is seconds behind the room.
 *
 * By the time a clip is cut, a fifth of a second after its sound ended, it is known that there was a
 * sound and where it began. So the last seconds of both sounds are kept here beside the filter as it
 * was every tenth of a second, and the clip is made again from the microphone with the filter of just
 * before its sound: one that never heard the word. With it the same word was left whole (1.00 to
 * 1.01) in all three places and stood 7 to 13 times over the rest.
 * The filter that goes on learning is not touched, so what is cut, and when, stays as it was.
 *
 * Where the delay moved under the sound (the machine's audio skipped a block: 3 of those 12 takes) the
 * filter of before it fits only what came before the move: alone it left the answer's next words in the
 * clip, and the engine read "Stop. Sorry.". A filter held still takes out only what the played sound
 * explains, so of two such filters the one that leaves far less of a stretch is the one that fits the
 * room there. From where on the filter of now (a fifth of a second after the sound) leaves far less
 * than the one of before, to the clip's end, the clip is made with that one (PICK_OVER).
 *
 * Pure numbers at 16 kHz, like the subtraction.
 */

/** The played sound at a delay that is no whole number of samples: a windowed sinc of this many points on each side, */
export const SINC_HALF = 8;
// (So the delay in use is never under SINC_HALF samples, half a millisecond: an echo sooner than that is not
// taken out, and the delay search starts the filter afresh again and again. No page has one: its sound
// devices alone take several milliseconds.)
/** read from a table of this many places between two samples. */
export const SINC_PLACES = 128;
export const SINC = (() => {
  const table = new Float32Array((SINC_PLACES + 1) * SINC_HALF * 2);
  for (let p = 0; p <= SINC_PLACES; p++) {
    const frac = p / SINC_PLACES;
    let sum = 0;
    for (let j = 0; j < SINC_HALF * 2; j++) {
      const u = j - SINC_HALF + 1 - frac;
      const c = (u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)) * (0.5 + 0.5 * Math.cos(Math.PI * u / SINC_HALF));
      table[p * SINC_HALF * 2 + j] = c;
      sum += c;
    }
    for (let j = 0; j < SINC_HALF * 2; j++) table[p * SINC_HALF * 2 + j] = table[p * SINC_HALF * 2 + j]! / sum;
  }
  return table;
})();

/** The filter is kept this often (samples heard), before the block that reaches it. */
const KEEP_EVERY = 1600;
/** So many of them: the longest clip (1.9 s, stop-word.ts) began before the oldest still kept. */
const KEPT_FILTERS = 28;
/** Both sounds are kept this long: the longest clip, and before it what the filter reads back from the clip's first sample (the longest delay and its own span). */
const KEPT_SOUND = 16_000 * 3;
/** The filter taken is the last kept this long before the sound's first loud block or earlier: a word's soft first sound is already the word. */
const BEFORE_SOUND = 800;
/** What is left is put together from this many samples before the clip, so its first sample is right (the emphasis is taken back off sample by sample). */
const RUN_IN = 128;
/** Where the filter of now takes over is looked for in steps this long (20 ms, the block a clip's sound is judged by), */
const PICK_BLOCK = 320;
/**
 * and what it leaves counts this many times (in power) against what the filter of before leaves. The filter of
 * now has heard the word: it learned to take some of it for the answer, and held still it takes a little of it
 * out again. A delay that moved leaves the whole answer in, many times the word; a word half taken out is under
 * four times.
 */
const PICK_OVER = 4;

interface Kept {
  /** Samples heard when it was kept; -1: none. */
  n: number;
  /** The delay then, and how fast it usually moved (samples per sample). */
  at: number;
  rate: number;
  w: Float32Array;
}

export class FiltersBefore {
  private readonly kept: Kept[] = [];
  private next = 0;
  /** Samples heard in all, and when a filter was last kept. */
  private heardOf = 0;
  private keptAt = 0;
  private readonly played: Float32Array;
  private readonly mic: Float32Array;
  private readonly size: number;

  /**
   * `taps`: the filter's length; `reach`: the longest delay it may sit at (samples); `emphasis`: each
   * sample less this much of the one before it is what the filter gets, of both sounds.
   */
  constructor(private readonly taps: number, reach: number, private readonly emphasis: number) {
    this.size = KEPT_SOUND + reach + taps + SINC_HALF * 2 + RUN_IN + 2;
    this.played = new Float32Array(this.size);
    this.mic = new Float32Array(this.size);
    for (let i = 0; i < KEPT_FILTERS; i++) this.kept.push({ n: -1, at: 0, rate: 0, w: new Float32Array(taps) });
  }

  /** The filter starts afresh (another delay): none of those kept is this one. */
  forget(): void {
    for (const one of this.kept) one.n = -1;
    this.keptAt = this.heardOf;
  }

  /**
   * One block of both sounds, before the subtraction goes over it. `w`: the filter as it is now (null: none,
   * nothing is taken out), `at` the delay it reads the played sound at and `rate` how fast that usually moves.
   */
  heard(played: Float32Array, mic: Float32Array, w: Float32Array | null, at: number, rate: number): void {
    if (w !== null && this.heardOf - this.keptAt >= KEEP_EVERY) {
      this.keptAt = this.heardOf;
      const one = this.kept[this.next]!;
      this.next = (this.next + 1) % KEPT_FILTERS;
      one.n = this.heardOf;
      one.at = at;
      one.rate = rate;
      one.w.set(w);
    }
    for (let i = 0; i < mic.length; i++) {
      const to = (this.heardOf + i) % this.size;
      this.played[to] = played[i]!;
      this.mic[to] = mic[i]!;
    }
    this.heardOf += mic.length;
  }

  /**
   * What is left of the microphone over the `length` samples that ended `ago` samples before the last one
   * heard, taken out with the filter as it was before the sound in them began (`lead`: the samples of the
   * stretch before that sound's first loud block), held still; and from where the delay moved under the sound,
   * if it did, with the filter as it is now (`w`, at delay `at`, moving `rate` a sample), held still too.
   * Null where neither is there (no delay known now, and none kept from then), or the stretch is longer ago
   * than what is kept: the stretch stays as it was cut.
   */
  left(length: number, ago: number, lead: number, w: Float32Array | null, at: number, rate: number): Float32Array | null {
    const to = this.heardOf - ago;
    const from = to - length;
    let one: Kept | null = null;
    for (const k of this.kept) if (k.n >= 0 && k.n <= from + lead - BEFORE_SOUND && (one === null || k.n > one.n)) one = k;
    const before = one && this.with(one, from, to);
    const now = w && this.with({ n: this.heardOf, at, rate, w }, from, to);
    if (!before || !now) return before ?? now ?? null;
    // From where on the filter of now is taken: where, to the stretch's end, it leaves the most less (PICK_OVER).
    let cut = length;
    let most = 0;
    let sum = 0;
    for (let b = Math.floor((length - 1) / PICK_BLOCK) * PICK_BLOCK; b >= 0; b -= PICK_BLOCK) {
      for (let i = b; i < Math.min(length, b + PICK_BLOCK); i++) sum += before[i]! * before[i]! - PICK_OVER * now[i]! * now[i]!;
      if (sum > most) {
        most = sum;
        cut = b;
      }
    }
    before.set(now.subarray(cut), cut);
    return before;
  }

  /** The stretch `from`..`to` (samples heard) with `one` held still, its delay moving on as it usually did; null where the sound it reads is no longer kept. */
  private with(one: Kept, from: number, to: number): Float32Array | null {
    const { taps, emphasis, size } = this;
    const delay = (n: number): number => Math.max(SINC_HALF, one.at + one.rate * (n - one.n));
    const first = from - RUN_IN - taps + 1;
    const back = Math.ceil(Math.max(delay(first), delay(to))) + SINC_HALF + 1;
    if (first - back < Math.max(0, this.heardOf - size)) return null;
    // The played sound as the filter gets it (emphasised, read at the delay), from the first sample its window reaches.
    const sample = (x: Float32Array, n: number): number => x[n % size]! - emphasis * x[(n - 1 + size) % size]!;
    const fed = new Float32Array(to - first);
    for (let n = first; n < to; n++) {
      const at = delay(n);
      const whole = Math.floor(at);
      const row = Math.round((at - whole) * SINC_PLACES) * SINC_HALF * 2;
      let x = 0;
      for (let j = 0, i = n - whole + SINC_HALF - 1; j < SINC_HALF * 2; j++, i--) x += SINC[row + j]! * sample(this.played, i);
      fed[n - first] = x;
    }
    const out = new Float32Array(to - from);
    const w = one.w;
    let last = 0;
    for (let n = from - RUN_IN; n < to; n++) {
      let y = 0;
      for (let k = 0, i = n - first; k < taps; k++, i--) y += w[k]! * fed[i]!;
      // The emphasis is taken back off what is left, as the subtraction does.
      last = sample(this.mic, n) - y + emphasis * last;
      if (n >= from) out[n - from] = last;
    }
    return out;
  }
}
