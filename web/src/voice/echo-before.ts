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
 * was every 40 ms, and the clip's sound is made again from the microphone with the filter of just
 * before it: one that never heard the word. With it the same word was left whole (1.00 to 1.01) in
 * all three places and stood 7 to 13 times over the rest.
 * The filter that goes on learning is not touched, so what is cut, and when, stays as it was.
 *
 * Only the sound is made again. A filter held still leaves more of the answer than the one that goes
 * on learning, which follows the answer's sound of each moment (the same thing that bends a word):
 * with nobody talking, 32 clips of 20 kept takes made again whole held 1.8 times the power of the clip
 * as cut (median; 8.4 times at most), and before their sound 1.1 times (8.7 at most). What such a clip
 * holds is the answer, and the more of it there is, the more of its words a speech engine reads. So
 * before the sound the clip is the clip as cut, sample for sample; after the sound it is whichever of
 * the two leaves less; and where the sound made again holds over SOUND_OVER times the power of the
 * sound as cut, the filter held still did not fit the room and the clip as cut is read. Inside the
 * sound nothing tells a word from the answer better than that: the learning filter takes the one out
 * as readily as the other, which is why this file is here.
 *
 * Where the delay moved under the sound (the machine's audio skipped a block: 3 of those 12 takes) the
 * filter of before it fits only what came before the move: alone it left the answer's next words in the
 * clip, and the engine read "Stop. Sorry.". A filter held still takes out only what the played sound
 * explains, so of two such filters the one that leaves far less of a stretch is the one that fits the
 * room there. From where on the filter of now (a fifth of a second after the sound) leaves far less
 * than the one of before, to the clip's end, the sound is made with that one (PICK_OVER), the one
 * fading into the other over 5 ms (SEAM).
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

/** The filter is kept this often (samples heard), before the block that reaches it: the one taken for a sound is then the filter of right before it. */
const KEEP_EVERY = 640;
/** So many of them: the longest clip (1.9 s, stop-word.ts) began before the oldest still kept. */
const KEPT_FILTERS = 80;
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
/** Where two of these sounds meet (the clip as cut and the sound made again, the filter of before and the filter of now), the one fades into the other over this many samples (5 ms). */
const SEAM = 80;
/**
 * The sound made again may hold this many times the power of the sound as cut, and no more: one that holds more
 * goes out as it was cut. The learning filter took at most 0.59 of a word's level out (0.41 kept, a word said
 * close by 1.1 s into an answer; 2026-12-29, 113 clips of words mixed into kept takes), which is 5.9 times in
 * power, so no word measured needs more. That is all the bound says: a word bent further is read as cut (missed
 * as before this file), and under six times the sound made again is handed on whatever it holds.
 */
const SOUND_OVER = 6;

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
   * The clip `cut` (what the learning filter left of the samples that ended `ago` samples before the last one
   * heard) with its sound made again: `lead` samples of it lie before the sound's first loud block and `tail`
   * after its last. The sound is taken out of the microphone with the filter as it was before it, held still;
   * and from where the delay moved under it, if it did, with the filter as it is now (`w`, at delay `at`, moving
   * `rate` a sample), held still too. Before the sound the clip is as it was cut, after it whichever leaves less.
   * Null, and the clip stays as it was cut: no filter is kept from before the sound, the stretch is longer ago
   * than what is kept, nothing was played under it, or the sound made again holds over SOUND_OVER times the
   * power of the sound as cut.
   */
  left(cut: Float32Array, ago: number, lead: number, tail: number, w: Float32Array | null, at: number, rate: number): Float32Array | null {
    const length = cut.length;
    const to = this.heardOf - ago;
    const from = to - length;
    // The sound: from where the filter is held still, a little before its first loud block, to its last loud block.
    const s0 = Math.max(0, lead - BEFORE_SOUND);
    const s1 = Math.max(s0, length - Math.max(0, tail));
    if (s1 === s0) return null;
    let one: Kept | null = null;
    for (const k of this.kept) if (k.n >= 0 && k.n <= from + lead - BEFORE_SOUND && (one === null || k.n > one.n)) one = k;
    const made = one && this.with(one, from + s0, to);
    if (!made) return null;
    const now = w && this.with({ n: this.heardOf, at, rate, w }, from + s0, to);
    if (now) {
      // From where on the filter of now is taken: where, to the stretch's end, it leaves the most less (PICK_OVER).
      let pick = made.length;
      let most = 0;
      let sum = 0;
      for (let b = Math.floor((made.length - 1) / PICK_BLOCK) * PICK_BLOCK; b >= 0; b -= PICK_BLOCK) {
        for (let i = b; i < Math.min(made.length, b + PICK_BLOCK); i++) sum += made[i]! * made[i]! - PICK_OVER * now[i]! * now[i]!;
        if (sum > most) {
          most = sum;
          pick = b;
        }
      }
      // The filter of before fades into the filter of now there, like every other join: a switch in one sample is a click.
      for (let i = pick; i < made.length; i++) {
        const share = Math.min(1, (i - pick + 1) / (SEAM + 1));
        made[i] = (1 - share) * made[i]! + share * now[i]!;
      }
    }
    const out = cut.slice();
    let madeSound = 0;
    let cutSound = 0;
    for (let i = s0; i < s1; i++) {
      // The clip as cut fades into the sound made again.
      const share = Math.min(1, (i - s0 + 1) / (SEAM + 1));
      out[i] = (1 - share) * cut[i]! + share * made[i - s0]!;
      madeSound += out[i]! * out[i]!;
      cutSound += cut[i]! * cut[i]!;
    }
    if (madeSound > SOUND_OVER * cutSound) return null;
    // After the sound: whichever leaves less. The one that learned on was bent by a word and is still coming back; the one held still may no longer fit.
    let madeTail = 0;
    let cutTail = 0;
    for (let i = s1; i < length; i++) {
      madeTail += made[i - s0]! * made[i - s0]!;
      cutTail += cut[i]! * cut[i]!;
    }
    for (let i = s1; i < length; i++) {
      const share = madeTail <= cutTail ? 1 : Math.max(0, 1 - (i - s1 + 1) / (SEAM + 1));
      out[i] = share * made[i - s0]! + (1 - share) * cut[i]!;
    }
    return out;
  }

  /** The stretch `from`..`to` (samples heard) with `one` held still, its delay moving on as it usually did; null where the sound it reads is no longer kept, or nothing was played in it (what is left is then the microphone, as it was cut). */
  private with(one: Kept, from: number, to: number): Float32Array | null {
    const { taps, emphasis, size } = this;
    const delay = (n: number): number => Math.max(SINC_HALF, one.at + one.rate * (n - one.n));
    const first = from - RUN_IN - taps + 1;
    const back = Math.ceil(Math.max(delay(first), delay(to))) + SINC_HALF + 1;
    if (first - back < Math.max(0, this.heardOf - size)) return null;
    // The played sound as the filter gets it (emphasised, read at the delay), from the first sample its window reaches.
    const sample = (x: Float32Array, n: number): number => x[n % size]! - emphasis * x[(n - 1 + size) % size]!;
    const fed = new Float32Array(to - first);
    let played = false;
    for (let n = first; n < to; n++) {
      const at = delay(n);
      const whole = Math.floor(at);
      const row = Math.round((at - whole) * SINC_PLACES) * SINC_HALF * 2;
      let x = 0;
      for (let j = 0, i = n - whole + SINC_HALF - 1; j < SINC_HALF * 2; j++, i--) x += SINC[row + j]! * sample(this.played, i);
      fed[n - first] = x;
      if (x !== 0) played = true;
    }
    if (!played) return null;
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
