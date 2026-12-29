/**
 * What is left of an unprocessed microphone once the answer the page plays is taken out of it.
 *
 * Why the page does this itself, beside the browser's own echo cancelling (which the
 * conversation's mic keeps, voice-mic.ts): the browser's canceller also takes most of a person
 * out while the answer sounds. Measured 2026-12-22 on a silent sound card (Chrome 159, macOS): a
 * lone "Stop." said over an answer came out of the cancelled mic as 1 to 4 loud samples of 50 ms,
 * and a speech engine read it as "a." and "Stunt."; the same word out of this subtraction it read
 * as "Stop.". The page knows exactly what it plays, so it can subtract that and nothing else.
 *
 * How. The delay between playing a sound and hearing it (the sound devices, a few tens of ms) is
 * found first, by where the mic follows the played sound best, so the filter only has to span
 * the room. Then a normalised LMS filter learns how the played sound arrives at the mic and
 * subtracts its estimate, all the time something is played. It learns first from the sound kept
 * while the delay was looked for, several times over (KEPT_PASSES), so the room is known when the
 * delay is and not seconds later. No rule stops it learning while a
 * person talks: its step is small enough that a word moves it little (MU below). A delay that
 * creeps (two devices on two clocks) is followed sample by sample (FOLLOW_STEP below).
 * (Tried first and dropped, 2026-12-22, on simulated rooms with reverberation: a filter that
 * stops learning while something louder than the echo sounds, and a learner whose copy
 * subtracts. Both left more of the answer than the mic held.)
 *
 * Both signals are pre-emphasised before the filter (PRE_EMPHASIS) and what is left is put back:
 * speech is mostly low notes, and a filter that learns from it as it is learns those and little
 * else, so a word said over the answer bent it and came out blurred by the answer.
 *
 * Pure numbers, 16 kHz mono in and out: it runs in a worker (stop-word.worker.ts), off the
 * page's thread and off the audio thread (finding the delay takes a few million products), and
 * in tests on recorded and simulated rooms alike.
 */

export const SUBTRACT_RATE = 16_000;

export interface EchoSubtractOptions {
  /** The filter's length in samples: how much of the room it can learn (512 = 32 ms). */
  taps: number;
  /** The longest delay between playing a sound and hearing it in the mic that is looked for. */
  maxLagMs: number;
}

/** 600 ms of delay covers a wireless speaker; the built-in ones are under 100 ms. */
export const ECHO_SUBTRACT_OPTIONS: EchoSubtractOptions = { taps: 512, maxLagMs: 600 };

/** Samples of both signals kept to find the delay in. */
const LAG_WINDOW = SUBTRACT_RATE * 1.5;
/** The delay is looked for this often until one is found (from the first three quarters of a second on), */
const LAG_FIRST_EVERY = SUBTRACT_RATE / 4;
const LAG_FIRST_SAMPLES = SUBTRACT_RATE * 0.75;
/** and this often afterwards. */
const LAG_EVERY = SUBTRACT_RATE * 2;
/** Looks in a row, with sound played, in which the mic followed it nowhere: the mic does not hear the speaker (headphones). */
const ABSENT_AFTER = 6;
/**
 * And sooner, where the mic just stays at the room's level under a loud sound (`staysAtRoom`): asked every
 * LAG_EARLY_EVERY, of a sound played longer ago than the longest delay, so it would be in the mic by then
 * at any delay. Six looks take 2.1 s, and until they were over a lone "Stop." 1 s into the first answer got
 * no clip in any of 9 takes with headphones (2026-12-28). It is judged by the level of stretches this long.
 */
const UNHEARD_BLOCK = SUBTRACT_RATE / 10;
/**
 * The mic stays at the room's level when its loudest stretch since the sound began is under this many times its
 * quietest one, and under this share of the sound's. An echo can hide under the first at 1.7 times the
 * room at most; a minute of a room's low rumble never came over 1.75. The second keeps out a sound still
 * too soft to tell.
 */
const UNHEARD_OVER_QUIETEST = 2;
const UNHEARD_SHARE = 0.1;
/**
 * That holds for a sound as loud as the one it was judged on, not for a louder one: the waiting cue is a soft note
 * (0.014 rms), its echo is lost in a quiet room, and the answer that follows it over the same speaker is not.
 * So it is taken back, and asked afresh of the louder sound, once more than this many times as loud a stretch
 * plays. Within an answer that hardly happens: in 35 pieces of a made-up voice no later stretch was, and each
 * was judged 0.7 to 0.81 s after its first sound (2026-12-29).
 */
const UNHEARD_LOUDER = 2;
/**
 * A sound that has only just begun, after a silence as long as the window: the long delays cannot be
 * judged yet (their echo has not reached the mic), and waiting for them kept the first answer of a
 * conversation in the mic for its first second. So until the sound has lasted as long as the longest
 * delay, the short ones are looked through alone, every sixteenth of a second from when a tenth of a
 * second of the sound has had time to reach the mic at the longest of them. 250 ms covers every
 * built-in sound device and the real page's 90 to 230 ms; a wireless speaker is found as before.
 *
 * So little sound is often one note, like itself a period of the note away, and a filter put a
 * period late does not reach the echo: a place is taken from it only when most of the mic follows
 * the played sound there (LAG_SURE_FOLLOW) and no other place comes within LAG_EARLY_LEAD of it;
 * what is not taken waits for the looks through all the delays, as before.
 * Measured 2026-12-28. The real page's voice, 12 dumped takes: the best place 0.998 or more, the next
 * 0.85 to 0.88 once a quarter second of sound was compared (0.976 after a tenth); 12 simulated rooms
 * with reverberation 0.97 to 1.0 and 0.90 to 0.94. A made-up voice of steady notes, its plain echo
 * with a rumble or a talker beside it, 60 takes of each of two voices: of 288 such looks 34 named a
 * wrong place, each within 0.01 of the next one, so none of them was taken and 134 right ones were.
 * The delay was then known 0.51 to 0.56 s after the answer's first sound on the real page (0.88 to
 * 1.16 s before) and 0.64 to 0.77 s in the simulated rooms (1.15 s), the same delay as before in
 * every take; with headphones and someone talking in the same kind of voice a delay was read in 6
 * of 80 takes (9 before).
 */
const LAG_EARLY = SUBTRACT_RATE / 4;
const LAG_EARLY_SOUND = SUBTRACT_RATE / 10;
const LAG_EARLY_EVERY = SUBTRACT_RATE / 16;
const LAG_EARLY_LEAD = 0.03;
/** The played sound must be at least this loud (rms over the window) for a delay to be read from it. */
const LAG_MIN_RMS = 0.005;
/** How much of the mic must follow the played sound at the delay found (a correlation, 0..1). */
const LAG_MIN_FOLLOW = 0.1;
/**
 * So much of the mic follows the played sound at one delay that it is the echo whatever the other
 * delays say, once the stretch compared is as long as a full window gives (it may hold pauses).
 * A voice that holds one note follows itself at many delays: its plain echo, the mic an exact
 * copy, stood only three or four times over the rest (LAG_MIN_OVER_REST asks six), and was found
 * in 5 of 40 simulated answers within 8 s (2026-12-23, a made-up voice). A mic that hears none of
 * the answer was given a delay in none of 30 takes of noise and in 2 of 30 of other speech in the
 * same made-up voice (1 of 30 without this rule).
 */
const LAG_SURE_FOLLOW = 0.6;
const LAG_SURE_SAMPLES = SUBTRACT_RATE * 0.9;
/** A coarse peak this near the best one is looked at sample by sample too. */
const LAG_PEAK_NEAR_BEST = 0.8;
/**
 * Short of that, the place found must stand this far over what the mic follows at every other
 * delay (the root mean square of the coarse pass, the place's own neighbourhood left out). A mic that hears
 * none of the answer (headphones) still follows it a little somewhere by chance: over the 2400
 * delays looked through, the best of such chances is about four times their usual size, and a
 * filter put there would add the answer to the mic instead of taking it out.
 */
const LAG_MIN_OVER_REST = 6;
/** Samples on each side of the place found that count as its neighbourhood (a room's early reflections, the voice's own pitch). */
const LAG_NEAR = 160;
/** Samples the filter starts before the delay found, so a delay found a little late is still inside it. */
const LAG_GUARD = 32;
/**
 * The filter's step (of the normalised LMS): large while it first learns a room, then steady.
 * The steady step was chosen by trying four on the same 18 takes (2026-12-22: 6 recorded on a
 * silent sound card, 12 in two simulated rooms with reverberation), counting how many lone
 * "Stop."s a speech engine then read as one: 0.02 read 5 of 18, 0.1 read 12, 0.2 read 11, 0.35
 * read 9. A small step has not learned the room by the time the word comes; a large one follows
 * the answer's sound of the moment and the person's voice with it.
 */
const MU_START = 0.2;
const MU = 0.1;
/**
 * Added to the power in the filter's window (per sample) where the step is divided by it. Without
 * it a word said in a gap of the answer, where almost nothing is played, moves the filter as far
 * as a whole loud second does: seen on a simulated room, where a "stop" in a gap left the answer
 * after it nine tenths as loud as before the subtraction.
 */
const STEADY_POWER = 1e-3;
/**
 * And never more than this many times the played sound's usual power, as the filter gets it
 * (STEADY_SECONDS): against a quiet answer the fixed number is so large that the filter hardly
 * learns. Measured 2026-12-23 on 12 takes in simulated rooms, a "Stop." a third as loud as the
 * answer, by how far the word stands over what is left beside it in its own window (median dB),
 * with the answer at its usual level, a quarter and a twelfth of it: the fixed number alone gave
 * 11.5, 7.1 and -2.8; with this limit 11.5, 9.2 and 2.2 (at a twelfth the room's own noise is as
 * loud as the word). Limits of 2.5 and 10 gave the same within a dB.
 * (Tried and dropped the same day: the share alone, with no fixed number. The word stood 3 dB
 * further out over a loud answer, but the filter learned so slowly that three times as much of
 * the answer was left with nobody talking, and a word right over a syllable was no longer cut.)
 */
const STEADY_SHARE = 5;
/** The played sound's usual power is its mean over this long, while something is played. */
const STEADY_SECONDS = 2;
/** The filter learns fast for this long on a new delay; after it, what is left is worth listening to whatever was left of it. */
const SETTLE_SAMPLES = SUBTRACT_RATE * 1.5;
/**
 * When a delay is found, the window it was looked for in still holds the sound of the last second
 * and a half, played and heard. The filter goes over it this many times at once, and over the
 * window again after each of the next two quarter seconds of sound: each sound of the answer
 * teaches it several times instead of once. A filter that started from nothing and heard
 * each sound once still left 0.14 to 0.25 of the mic two seconds into the first answer of a
 * conversation, so a "Stop." said then was never heard (0 of 9 takes on the real page, 2026-12-27).
 * Measured 2026-12-28, what was left of the mic 1 to 1.5 s, 1.5 to 2 s and 2 to 3 s after the answer's
 * first sound (medians): 12 dumped takes of the real page 0.144, 0.246, 0.145 before and 0.013, 0.028,
 * 0.022 with this (0.059 at 5 to 6 s before); 12 simulated rooms with reverberation 0.39, 0.16, 0.13
 * before and 0.050, 0.060, 0.070 with this (0.087 at 5 to 6 s before), and with their delay creeping
 * 0.1 ms a second 0.059, 0.065 and 0.072.
 * The passes were chosen on the same takes by a "Stop." from a metre (0.17 of the answer's level at
 * the mic) mixed in 1.0 s after the answer's first sound: with 2, 4 and 8 passes at the start it got
 * a clip in 7, 8 and 12 of the real page's 12; with 0, 1, 2, 3 and 4 passes again in 7, 8, 11, 12
 * and 12, what was left 1.5 to 2 s in was 0.071, 0.050, 0.039, 0.033 and 0.028 of the mic, and a
 * word from a metre 3 s into the simulated rooms got a clip in 5, 5, 8, 9 and 9 of 12.
 *
 * The passes again end when the delay follower starts (FOLLOW_AFTER): they fit the filter to the
 * whole window at one delay, and with the follower moving the delay meanwhile the two pull apart,
 * for long after. Going on for a second and a half (as this first did, two passes each time), a
 * delay creeping 0.3 ms a second left 0.216 of the mic 3 to 5 s in and 0.040 from 8 s on in the
 * made-up room of the tests, against 0.171 and 0.024 before any of this; ending there, 0.094 and
 * 0.021 (at 0.1 ms a second 0.072 and 0.028, then 0.036 and 0.020, against 0.155 and 0.023).
 * Reading the kept sound between its samples, where the follower has the delay, changed nothing
 * (0.209 in five such rooms, as without): it is the delay moving inside the window that the passes
 * cannot follow. And in the kept simulation (hear-check.ts, a "Stop." a
 * third as loud as the answer in its second answer, 16 takes) the reader's first cut of the word's
 * clip was as long as before the passes in 14 takes with them going on, in all 16 with them ended.
 */
const KEPT_PASSES = 8;
const KEPT_AGAIN_PASSES = 4;
const KEPT_AGAIN_EVERY = SUBTRACT_RATE / 4;
/**
 * What is left is worth listening to as soon as it has fallen: its power under a tenth of the
 * mic's, each a running mean over a tenth of a second of sound on this delay. A filter put at a
 * wrong delay takes nothing out and never passes, so it waits the full SETTLE_SAMPLES as before.
 * Both are the sound itself, not the emphasised form the filter gets: emphasised, what was left
 * read as 0.011 of the mic where the sound's own share was 0.07, and the finder started from that
 * (ShortSoundFinder.reset) cut a clip of the answer's own next syllable in 1 of 6 made-up rooms.
 * (A mean over half as long was passed 0.05 to 0.13 s sooner and cut a clip of the answer's first
 * sounds in 3 of 12 simulated rooms; a fifth or a twentieth of the mic changed nothing on any take.)
 */
const READY_LEFT = 0.1;
const READY_OVER = SUBTRACT_RATE / 10;
/**
 * Each sample less this much of the one before it, on the played sound and the mic alike, before
 * the filter; what is left gets it back, so the room the filter is after is the same one and what
 * comes out is a sound again, not its emphasised form. It evens out speech's notes, so the filter
 * follows the room and not the answer's sound of the moment. Measured 2026-12-23 with a local
 * speech engine on a lone "Stop." a third as loud as the answer (a metre from the mic), 16 takes
 * each way: in two simulated rooms with reverberation read as a stop phrase in 7 without it and 13
 * with it, said slowly 9 and 14, and on a plain delay (a sound card that loops) 7 and 10. Part of
 * that came from the step: the emphasised sound is weaker, so what is added to its power
 * (STEADY_POWER) counts for more. With that addition made as much larger and no emphasis the word
 * stood 9 dB over what was left beside it, with the emphasis 11.5 (6.7 before either).
 */
const PRE_EMPHASIS = 0.9;
/** The power per sample, of the played sound as the filter gets it, under which nothing is being played: nothing is learned. */
const SILENT_POWER = 1e-6;
/**
 * The delay follower. The delay between playing and hearing does not stand still where the speaker
 * and the microphone run on two clocks (a wireless speaker beside a laptop's microphone): it creeps,
 * a sample every second or so, and a filter that has to move its taps after it is always a little
 * behind. Measured 2026-12-27 on six simulated rooms, a "Stop." a third as loud as the answer, with
 * the filter alone: with the delay still, 0.075 of the mic was left and the word stood 15.6 dB over
 * what was left beside it; creeping 0.03 ms a second (30 parts in a million) 0.12 and 10.1 dB; 0.1 ms
 * a second 0.17 and 7.3 dB; 1 ms a second 0.31 and 3.0 dB.
 *
 * So the delay itself is followed, sample by sample, and the played sound is handed to the filter as
 * it is at that delay (read between two samples: SINC_*). What says which way to move: what is left,
 * against the slope of what the filter took out. Echo that arrives later than the filter expects
 * leaves the slope's opposite, echo that arrives earlier the slope itself. Two numbers are moved by
 * it: the delay (FOLLOW_STEP) and how fast it creeps (FOLLOW_RATE_STEP), so a steady creep is
 * followed with nothing left over. With the follower the same takes gave 0.076 and 15.5 dB at
 * 0.03, 0.1 and 0.3 ms a second, and at 1 ms a second in one direction 0.083 and 13.5 dB (0.20 and
 * 9.1 dB where it turns round every ten seconds). It follows the delay out of the filter's span
 * too (55 ms in 20 s), where the filter alone had to start afresh.
 *
 * The two steps were chosen among four pairs on four of those takes (before FOLLOW_TRUSTED): with
 * half of them 0.31 of the mic was left at 1 ms a second turning round (0.17 with these); with two
 * and a half times them 8.8 clips a take were cut with nobody talking and the delay still (5.0 with these).
 */
const FOLLOW_STEP = 1.6e-3;
const FOLLOW_RATE_STEP = 6e-7;
/** The creep is never taken to be faster than this (samples per sample: 5 ms a second, fifty times what two clocks differ by). */
const FOLLOW_MAX_RATE = 5e-3;
/** One sample's say is limited to this many samples of delay: a click is no news of the delay. */
const FOLLOW_MAX_SAY = 4;
/** The slope's usual power is its mean over about this many samples, what is left over this many. */
const FOLLOW_SLOPE_OVER = 2048;
const FOLLOW_LEFT_OVER = 256;
/**
 * What is left says where the delay went only while it is about what a delay a sample or two off
 * leaves. Over this many times the slope's power it is someone talking, or a room not learned yet,
 * and its say is cut down by as much: a "Stop." three times as loud as the answer moved the delay
 * 2 ms without this (the answer after it was no longer taken out, and the word got no clip in 3 of 6
 * takes), and not at all with it (5 of 6, as with no follower). Only a real voice shows it: the
 * made-up sounds of the tests move the delay a tenth of a sample either way.
 */
const FOLLOW_TRUSTED = 4;
/**
 * In a gap of the answer nothing says where the delay went, and two clocks go on drifting apart: the
 * delay is moved on at its usual creep, the mean of the creep learned over about this many samples
 * of sound (the creep of the moment is too unsteady to go by). Without it, after each gap of a
 * made-up voice that is silent half the time, a creep of 0.1 ms a second left 0.048 of the mic
 * where a still delay left 0.017 (0.023 with it).
 */
const FOLLOW_USUAL_OVER = SUBTRACT_RATE * 5;
/**
 * And only for this long into a gap (the pause between two sentences). In a long one (the session
 * works for a minute) the delay stays where it was, as it did before there was a follower: the
 * creep of the last seconds says little of the next minute. Carried on through a pause of 70 s, a
 * delay that wandered to and fro over 3 ms was 107 samples off when the answer came back (23 when
 * left alone), and nothing was taken out of the answer's first seconds. What a long pause moved
 * is learned again by the filter, or found again by the delay search, as before.
 */
const FOLLOW_GAP_MOST = SUBTRACT_RATE * 2;
/** The follower starts once the filter has learned for this long on a new delay. */
const FOLLOW_AFTER = SUBTRACT_RATE / 2;
/** The played sound at a delay that is no whole number of samples: a windowed sinc of this many points on each side, */
const SINC_HALF = 8;
// (So the delay in use is never under SINC_HALF samples, half a millisecond: an echo sooner than that is not
// taken out, and the delay search starts the filter afresh again and again. No page has one: its sound
// devices alone take several milliseconds.)
/** read from a table of this many places between two samples. */
const SINC_PLACES = 128;
const SINC = (() => {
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

export class EchoSubtractor {
  private readonly taps: number;
  private readonly maxLag: number;
  private readonly w: Float32Array;
  /** The played sound, each sample written twice (at i and i + size), so any stretch of it is one run. */
  private readonly hist: Float32Array;
  private readonly size: number;
  private pos = 0;
  /** The sample before this one of the played sound, of the mic and of what was left (see PRE_EMPHASIS). */
  private lastRef = 0;
  private lastMic = 0;
  private lastLeft = 0;
  /** The last LAG_WINDOW samples of both, for the delay. */
  private readonly refRing = new Float32Array(LAG_WINDOW);
  private readonly micRing = new Float32Array(LAG_WINDOW);
  /** The same two windows oldest first, filled for each look. */
  private readonly refFlat = new Float32Array(LAG_WINDOW);
  private readonly micFlat = new Float32Array(LAG_WINDOW);
  /** The mic's power up to each sample of its window, filled for each look. */
  private readonly micUpTo = new Float64Array(LAG_WINDOW + 1);
  private ringPos = 0;
  private ringFilled = 0;
  private sinceLag = 0;
  /** Samples in a row with nothing played, and samples since a sound began after a window's length of that (LAG_EARLY); both stop counting at the window's length. */
  private silent = LAG_WINDOW;
  private sounding = LAG_WINDOW;
  /** Samples the filter looks back before its first tap; null until a delay was found. */
  private back: number | null = null;
  /** The same as it is followed from sample to sample, a fraction of a sample too (FOLLOW_STEP). */
  private at = 0;
  /** How fast the delay moves (samples per sample), as the follower has learned it. */
  private rate = 0;
  /** Its mean over the last seconds of sound: how the delay is moved on while nothing is played. */
  private usualRate = 0;
  /** Samples of the gap now through which the delay was moved on. */
  private gap = 0;
  /** The played sound as the filter gets it: delayed by `at`, each sample written twice (at i and i + taps). */
  private readonly fed: Float32Array;
  private fedPos = 0;
  /** For the follower: the filter's output one and two samples ago, what was left one sample ago, and the usual power of the output's slope and of what is left. */
  private y1 = 0;
  private y2 = 0;
  private e1 = 0;
  private slopePower = 0;
  private leftPower = 0;
  /** The mic does not hear what is played (headphones): nothing to subtract, the mic is what is left. */
  private absent = false;
  /** The same, told from the mic's level alone (`staysAtRoom`): how loud the played sound was that it was judged on, 0 where it is not so. The looks for a delay go on. */
  private unheardAt = 0;
  private missed = 0;
  /** A delay found where no filter is, waiting to be found a second time before a filter is put there. */
  private candidate: number | null = null;
  /** Samples run on this delay with something played. */
  private settled = 0;
  /** Samples of sound since the filter last went over the kept sound, until the delay follower starts. */
  private sinceKept = 0;
  /** The power of the mic and of what is left of it: running means over READY_OVER samples of sound on this delay. */
  private heardNow = 0;
  private leftNow = 0;
  /** What is left has fallen under READY_LEFT of the mic on this delay. */
  private fell = false;
  /** The power of the played sound, as the filter gets it, over the filter's window (a running sum). */
  private power = 0;
  /** Its usual power per sample (a running mean over STEADY_SECONDS of what was played) and the samples in it. */
  private usual = 0;
  private usualOf = 0;

  constructor(options: EchoSubtractOptions = ECHO_SUBTRACT_OPTIONS) {
    this.taps = options.taps;
    this.maxLag = Math.round(options.maxLagMs / 1000 * SUBTRACT_RATE);
    this.w = new Float32Array(this.taps);
    this.size = this.maxLag + this.taps + LAG_GUARD;
    this.hist = new Float32Array(this.size * 2);
    this.fed = new Float32Array(this.taps * 2);
  }

  /**
   * What is left is worth listening to: the delay is known and what is left has fallen (READY_LEFT)
   * or the room has been learned for a while, or the mic does not hear the speaker at all.
   */
  get ready(): boolean {
    return this.back === null ? this.absent || this.unheardAt > 0 : this.fell || this.settled >= SETTLE_SAMPLES;
  }

  /** How much of the mic is left now (0..1, over the last tenth of a second of sound); null while nothing is taken out. */
  get leftNowShare(): number | null {
    return this.back !== null && this.heardNow > 0 ? Math.min(1, Math.sqrt(this.leftNow / this.heardNow)) : null;
  }

  /** The delay in use (ms), for the log; null before one was found. */
  get lagMs(): number | null {
    return this.back === null ? null : Math.round((this.at + LAG_GUARD) / SUBTRACT_RATE * 1000);
  }

  /**
   * One block: `ref` is what was played, `mic` what the unprocessed mic heard, both 16 kHz and
   * the same length. Writes what is left into `left` and the echo it took out into `echo`.
   * With no delay known (not found yet, or the mic does not hear the speaker) nothing is taken
   * out: `left` is the mic, `echo` is zero.
   */
  process(ref: Float32Array, mic: Float32Array, left: Float32Array, echo: Float32Array): void {
    const { taps, w, hist, size, fed } = this;
    for (let n = 0; n < mic.length; n++) {
      // The delay is looked for in the sounds as they are; the filter gets them pre-emphasised.
      // (Both read first: `left` may be the very array `mic` is.)
      const played = ref[n]!;
      const heard = mic[n]!;
      this.refRing[this.ringPos] = played;
      this.micRing[this.ringPos] = heard;
      const x = played - PRE_EMPHASIS * this.lastRef;
      const m = heard - PRE_EMPHASIS * this.lastMic;
      this.lastRef = played;
      this.lastMic = heard;
      hist[this.pos] = x;
      hist[this.pos + size] = x;
      this.ringPos = (this.ringPos + 1) % LAG_WINDOW;
      if (this.ringFilled < LAG_WINDOW) this.ringFilled++;
      if (played > LAG_MIN_RMS || played < -LAG_MIN_RMS) {
        if (this.silent >= LAG_WINDOW) {
          this.sounding = 0;
          this.unheardAt = 0;
        }
        this.silent = 0;
      } else if (this.silent < LAG_WINDOW) this.silent++;
      if (this.sounding < LAG_WINDOW) this.sounding++;

      if (this.back === null) {
        left[n] = heard;
        echo[n] = 0;
        this.lastLeft = heard;
      } else {
        // The newest sample the filter reads is `at` samples old (a fraction of a sample too: read between the
        // samples); its taps go further back from there.
        const whole = Math.floor(this.at);
        const row = Math.round((this.at - whole) * SINC_PLACES) * SINC_HALF * 2;
        let xin = 0;
        for (let j = 0, from = this.pos + size - whole + SINC_HALF - 1; j < SINC_HALF * 2; j++) xin += SINC[row + j]! * hist[from - j]!;
        const xout = fed[this.fedPos]!;
        fed[this.fedPos] = xin;
        fed[this.fedPos + taps] = xin;
        const top = this.fedPos + taps;
        this.fedPos = (this.fedPos + 1) % taps;
        this.power += xin * xin - xout * xout;
        if (this.power < 0) this.power = 0;
        let y = 0;
        for (let k = 0, i = top; k < taps; k++, i--) y += w[k]! * fed[i]!;
        const e = m - y;
        // The emphasis is taken back off what is left; the echo is what that took out of the mic.
        const out = e + PRE_EMPHASIS * this.lastLeft;
        this.lastLeft = out;
        left[n] = out;
        echo[n] = heard - out;
        // Nothing is played: nothing to learn.
        if (this.power > taps * SILENT_POWER) {
          if (this.usualOf < SUBTRACT_RATE * STEADY_SECONDS) this.usualOf++;
          this.usual += (xin * xin - this.usual) / this.usualOf;
          const mu = (this.settled < SETTLE_SAMPLES ? MU_START : MU) * e / (this.power + taps * Math.min(STEADY_POWER, STEADY_SHARE * this.usual));
          for (let k = 0, i = top; k < taps; k++, i--) w[k] = w[k]! + mu * fed[i]!;
          if (++this.settled <= FOLLOW_AFTER) this.sinceKept++;
          this.heardNow += (heard * heard - this.heardNow) / READY_OVER;
          this.leftNow += (out * out - this.leftNow) / READY_OVER;
          if (!this.fell && this.settled >= READY_OVER && this.leftNow < READY_LEFT * this.heardNow) this.fell = true;
          // The delay follower (FOLLOW_STEP): what was left a sample ago, against the slope of what the filter took out there.
          const slope = (y - this.y2) / 2;
          this.slopePower += (slope * slope - this.slopePower) / FOLLOW_SLOPE_OVER;
          this.leftPower += (this.e1 * this.e1 - this.leftPower) / FOLLOW_LEFT_OVER;
          if (this.settled > FOLLOW_AFTER) {
            let say = -this.e1 * slope / (this.slopePower + 1e-12);
            if (say > FOLLOW_MAX_SAY) say = FOLLOW_MAX_SAY; else if (say < -FOLLOW_MAX_SAY) say = -FOLLOW_MAX_SAY;
            const trusted = FOLLOW_TRUSTED * this.slopePower / (this.leftPower + 1e-12);
            if (trusted < 1) say *= trusted;
            this.rate += FOLLOW_RATE_STEP * say;
            if (this.rate > FOLLOW_MAX_RATE) this.rate = FOLLOW_MAX_RATE; else if (this.rate < -FOLLOW_MAX_RATE) this.rate = -FOLLOW_MAX_RATE;
            this.usualRate += (this.rate - this.usualRate) / FOLLOW_USUAL_OVER;
            this.at += this.rate + FOLLOW_STEP * say;
            this.gap = 0;
          }
        } else if (this.settled > FOLLOW_AFTER && this.gap < FOLLOW_GAP_MOST) {
          // Nothing is played, so nothing says where the delay went: it goes on creeping as it usually did, for a while.
          this.at += this.usualRate;
          this.gap++;
        }
        if (this.at < SINC_HALF) this.at = SINC_HALF; else if (this.at > size - SINC_HALF - 2) this.at = size - SINC_HALF - 2;
        this.y2 = this.y1;
        this.y1 = y;
        this.e1 = e;
      }
      this.pos = (this.pos + 1) % size;
      // Until the delay follower starts the filter goes over the kept sound again (KEPT_AGAIN_PASSES).
      if (this.sinceKept >= KEPT_AGAIN_EVERY) {
        this.sinceKept = 0;
        this.learnKept(this.layOut(), KEPT_AGAIN_PASSES);
      }
      const searching = this.back === null && !this.absent;
      if (++this.sinceLag >= (searching ? (this.sounding < this.maxLag + LAG_EARLY_EVERY ? LAG_EARLY_EVERY : LAG_FIRST_EVERY) : LAG_EVERY) && this.ringFilled >= (searching ? LAG_FIRST_SAMPLES : LAG_WINDOW)) {
        this.sinceLag = 0;
        this.findLag();
      }
      if (searching && this.ringPos % LAG_EARLY_EVERY === 0) this.unheardAt = this.staysAtRoom();
    }
  }

  /**
   * How loud a sound the mic stayed at the room's own level under (0: it did not, or nobody can tell yet):
   * one played long enough ago to be in the mic at any delay, with nothing much louder
   * since. A speaker that is heard, someone who talks and a place already seen once by a look for the
   * delay all keep it from being said, and then the looks decide as before. Said once, it stands until a
   * louder sound plays (UNHEARD_LOUDER): a word over the answer does not take it back.
   */
  private staysAtRoom(): number {
    const N = this.layOut();
    const level = (x: Float32Array, from: number): number => {
      let sum = 0;
      for (let i = from; i < from + UNHEARD_BLOCK; i++) sum += x[i]! * x[i]!;
      return Math.sqrt(sum / UNHEARD_BLOCK);
    };
    if (N < UNHEARD_BLOCK) return 0;
    let quietest = Infinity;
    let loudest = 0;
    let played = 0;
    let playedSince = 0;
    for (let from = N - UNHEARD_BLOCK; from >= 0; from -= UNHEARD_BLOCK) {
      const heard = level(this.micFlat, from);
      quietest = Math.min(quietest, heard);
      if (from < N - this.sounding) continue;
      loudest = Math.max(loudest, heard);
      if (from + UNHEARD_BLOCK <= N - this.maxLag) played = Math.max(played, level(this.refFlat, from));
      else playedSince = Math.max(playedSince, level(this.refFlat, from));
    }
    // (A mic that delivers nothing says nothing: both its stretches are zero.)
    if (this.candidate === null && loudest < UNHEARD_OVER_QUIETEST * quietest && loudest < UNHEARD_SHARE * played && playedSince <= UNHEARD_LOUDER * played) return Math.max(this.unheardAt, played);
    return level(this.refFlat, N - UNHEARD_BLOCK) > UNHEARD_LOUDER * this.unheardAt ? 0 : this.unheardAt;
  }

  /**
   * Where the mic follows the played sound best over the last window.
   *  - Nowhere, look after look, with no delay known: the mic does not hear the speaker.
   *  - Inside the filter's span, counted from the delay as it is followed now: the filter already
   *    covers it and stays as it is (a room's second path).
   *  - Elsewhere: the filter starts afresh there, once the same place was found twice in a row
   *    (one window can match a person's voice or the answer's own pitch by chance). The first
   *    delay of all waits for its second look too: taken from one, it was a few ms in 4 of 21
   *    takes on a real page (2026-12-23) where the true one was 90 to 230, and the filter put
   *    there subtracted nothing.
   */
  private findLag(): void {
    const N = this.layOut();
    const ref = this.refFlat;
    const mic = this.micFlat;
    // Every delay is judged on the same stretch of the played sound: the part old enough to have
    // reached the mic at the longest delay looked for. (Judged on all of it, a sound that had
    // only just begun could be compared at short delays alone, and a chance likeness there stood
    // out over all the delays that had nothing to compare.)
    let maxLag = Math.min(this.maxLag, N - SUBTRACT_RATE / 4);
    // A sound that has only just begun: the short delays alone, once enough of it has reached the mic at those (LAG_EARLY).
    const early = this.back === null && !this.absent && maxLag > LAG_EARLY && this.sounding < maxLag;
    if (early) {
      if (this.sounding < LAG_EARLY + LAG_EARLY_SOUND) return;
      maxLag = LAG_EARLY;
    }
    const end = N - maxLag;
    let refPower = 0;
    for (let i = 0; i < end; i++) refPower += ref[i]! * ref[i]!;
    // Nothing played in that stretch: no look at all.
    if (Math.sqrt(refPower / end) < LAG_MIN_RMS) return;
    const micUpTo = this.micUpTo;
    micUpTo[0] = 0;
    for (let i = 0; i < N; i++) micUpTo[i + 1] = micUpTo[i]! + mic[i]! * mic[i]!;
    // A mic that delivers nothing: no look either.
    if (micUpTo[N]! / N < 1e-12) return;
    // How much of the mic follows the played sound at a delay: their correlation over the stretch
    // (0..1). The coarse pass reads every 4th sample.
    const follow = (lag: number, step: number): number => {
      let v = 0;
      for (let i = 0; i < end; i += step) v += ref[i]! * mic[i + lag]!;
      const micPower = micUpTo[lag + end]! - micUpTo[lag]!;
      return micPower <= 0 ? 0 : Math.abs(v) * step / Math.sqrt(refPower * micPower);
    };
    const coarse = new Float32Array(Math.floor(maxLag / 4) + 1);
    let coarseBest = 0;
    for (let lag = 0; lag <= maxLag; lag += 4) {
      const v = follow(lag, 4);
      coarse[lag / 4] = v;
      if (v > coarseBest) coarseBest = v;
    }
    // Sample by sample around every coarse peak near the best, and the highest of those wins: a
    // voice's echo is nearly as like it one period of its note later, and every 4th sample cannot
    // tell the two apart. A filter put a period late does not reach the echo at all.
    let best = 0;
    let bestV = -Infinity;
    // And the highest of the peaks that are not the winner's own (more than LAG_GUARD from it): how like itself the sound is at another delay.
    let rival = 0;
    for (let at = 0; coarseBest > 0 && at < coarse.length; at++) {
      const v = coarse[at]!;
      if (v < LAG_PEAK_NEAR_BEST * coarseBest || v < (coarse[at - 1] ?? 0) || v < (coarse[at + 1] ?? 0)) continue;
      for (let lag = Math.max(0, at * 4 - 3); lag <= Math.min(maxLag, at * 4 + 3); lag++) {
        const fine = follow(lag, 1);
        if (fine > bestV) {
          if (lag - best > LAG_GUARD && bestV > rival) rival = bestV;
          bestV = fine;
          best = lag;
        } else if (lag - best > LAG_GUARD && fine > rival) rival = fine;
      }
    }
    // What the mic follows elsewhere, by chance or because the answer repeats itself.
    let rest = 0;
    let others = 0;
    for (let lag = 0; lag <= maxLag; lag += 4) {
      if (Math.abs(lag - best) <= LAG_NEAR) continue;
      rest += coarse[lag / 4]! * coarse[lag / 4]!;
      others++;
    }
    rest = Math.sqrt(rest / Math.max(1, others));
    // The mic must really carry the played sound there (a correlation of noise says nothing):
    // well over what it follows anywhere else, or most of it once the whole window is compared
    // (a sound that has only just begun is all there is to compare: most of the mic must follow it).
    // And not at the very end of what was looked through (the real place may lie beyond it: a
    // voice's echo is like it a period of its note sooner too, so of the short delays alone the
    // last LAG_NEAR are not taken).
    const stands = early ? bestV >= LAG_SURE_FOLLOW && bestV - rival >= LAG_EARLY_LEAD : bestV >= LAG_MIN_OVER_REST * rest || (bestV >= LAG_SURE_FOLLOW && end >= LAG_SURE_SAMPLES);
    const found = bestV >= LAG_MIN_FOLLOW && stands && best < (early ? maxLag - LAG_NEAR : this.maxLag - 4);
    if (!found) {
      this.candidate = null;
      // The short delays alone say nothing of a mic that hears the speaker late.
      if (this.back === null && !early && ++this.missed >= ABSENT_AFTER) this.absent = true;
      return;
    }
    this.missed = 0;
    if (this.back !== null && best >= this.at && best <= this.at + this.taps - LAG_GUARD) { this.candidate = null; return; }
    // A filter is put only where the same place was found twice in a row.
    if (this.candidate === null || Math.abs(best - this.candidate) > 8) { this.candidate = best; return; }
    this.candidate = null;
    this.absent = false;
    this.back = Math.max(SINC_HALF, best - LAG_GUARD);
    this.at = this.back;
    this.rate = 0;
    this.usualRate = 0;
    this.gap = 0;
    this.y1 = this.y2 = this.e1 = this.slopePower = this.leftPower = 0;
    this.w.fill(0);
    this.settled = 0;
    this.sinceKept = 0;
    this.heardNow = this.leftNow = 0;
    this.fell = false;
    // The filter's window as it stands now at that delay, and its power.
    let p = 0;
    for (let k = 0; k < this.taps; k++) {
      const x = this.hist[this.pos + this.size - 1 - this.back - k]!;
      const i = (this.fedPos - 1 - k + this.taps * 2) % this.taps;
      this.fed[i] = x;
      this.fed[i + this.taps] = x;
      p += x * x;
    }
    this.power = p;
    // The room, from the sound the delay was just found in (already laid out).
    this.learnKept(N, KEPT_PASSES);
  }

  /** Both windows laid out oldest first (the passes over them read them a few million times); answers how many samples they hold. */
  private layOut(): number {
    const N = this.ringFilled;
    const start = (this.ringPos - N + LAG_WINDOW) % LAG_WINDOW;
    for (let i = 0; i < N; i++) {
      const from = (start + i) % LAG_WINDOW;
      this.refFlat[i] = this.refRing[from]!;
      this.micFlat[i] = this.micRing[from]!;
    }
    return N;
  }

  /**
   * The filter goes `passes` times over the kept sound (the two windows as laid out, `N` samples of
   * each; they are pre-emphasised in place), at the whole sample nearest the delay in use, with
   * the step it has on a new delay. The same rule as sample by sample, at one delay for the whole
   * window: so only until the follower starts to move the delay (KEPT_PASSES).
   */
  private learnKept(N: number, passes: number): void {
    const { taps, w } = this;
    const x = this.refFlat;
    const m = this.micFlat;
    const back = Math.round(this.at);
    for (let i = N - 1; i > 0; i--) {
      x[i] = x[i]! - PRE_EMPHASIS * x[i - 1]!;
      m[i] = m[i]! - PRE_EMPHASIS * m[i - 1]!;
    }
    // The first sample the filter's whole window lies inside what is kept.
    const from = back + taps - 1;
    if (from >= N) return;
    // The played sound's usual power, where no filter has run yet: its mean over what is kept.
    if (this.usualOf === 0) {
      let sum = 0;
      for (let i = 0; i < N - back; i++) {
        const power = x[i]! * x[i]!;
        if (power <= SILENT_POWER) continue;
        sum += power;
        this.usualOf++;
      }
      if (this.usualOf) this.usual = sum / this.usualOf;
      this.usualOf = Math.min(this.usualOf, SUBTRACT_RATE * STEADY_SECONDS);
    }
    const add = taps * Math.min(STEADY_POWER, STEADY_SHARE * this.usual);
    for (let pass = 0; pass < passes; pass++) {
      let power = 0;
      for (let k = 0; k < taps; k++) power += x[from - back - k]! * x[from - back - k]!;
      for (let n = from; n < N; n++) {
        const top = n - back;
        if (n > from) power += x[top]! * x[top]! - x[top - taps]! * x[top - taps]!;
        // Nothing is played: nothing to learn.
        if (power <= taps * SILENT_POWER) continue;
        let y = 0;
        for (let k = 0; k < taps; k++) y += w[k]! * x[top - k]!;
        const mu = MU_START * (m[n]! - y) / (power + add);
        for (let k = 0; k < taps; k++) w[k] = w[k]! + mu * x[top - k]!;
      }
    }
  }
}
