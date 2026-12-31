/**
 * The looks the echo subtraction (echo-subtract.ts) takes at its two kept windows, what was played and
 * what the unprocessed mic heard: where the mic follows the played sound best (the delay between playing
 * a sound and hearing it), and whether the mic hears the speaker at all. Pure numbers on the windows as
 * they are laid out, 16 kHz mono; what is done with an answer (a filter put there, the mic taken as it
 * is) is the subtractor's.
 */

export const SUBTRACT_RATE = 16_000;

/** Samples of both signals kept to find the delay in. */
export const LAG_WINDOW = SUBTRACT_RATE * 1.5;
/** The delay is looked for this often until one is found (from the first three quarters of a second on), */
export const LAG_FIRST_EVERY = SUBTRACT_RATE / 4;
export const LAG_FIRST_SAMPLES = SUBTRACT_RATE * 0.75;
/** and this often afterwards. */
export const LAG_EVERY = SUBTRACT_RATE * 2;
/** Looks in a row, with sound played, in which the mic followed it nowhere: the mic does not hear the speaker (headphones). */
export const ABSENT_AFTER = 6;
/**
 * And sooner, where the mic just stays at the room's level under a loud sound (`staysAtRoom`): asked every
 * LAG_EARLY_EVERY, of a sound played longer ago than the longest delay, so it would be in the mic by then
 * at any delay. Six looks take 2.1 s, and until they were over a lone "Stop." 1 s into the first answer got
 * no clip in any of 9 takes with headphones (2026-12-28). It is judged by the level of stretches this long.
 */
export const UNHEARD_BLOCK = SUBTRACT_RATE / 10;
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
 * What the waiting cue taught is not kept for the first answer after it (EchoSubtractor.answerBegins): not the
 * delay, nor the filter put there. The cue is one steady note, like itself every 3 ms (a period of the
 * note), so the place where the mic follows it best is one of many as good, and the filter learns that one
 * note and nothing else. Measured 2026-12-29 on 20 kept takes of the real page with the cue a second before
 * the answer: a delay was read from the cue alone in every one (0.09 to 0.34 s before the answer's first
 * sound), one period late in 3. There the filter, put after the echo, left 0.22 to 0.48 of the mic through
 * the answer's first two seconds (0.02 to 0.15 in the others from half a second on) and was not put right
 * for 6 s or more, while clips were cut all along: the answer's own first words went to the speech engine
 * 0.75 to 0.91 s in, and a lone "Stop." a second in was lost (on the real page it stopped the answer in none
 * of the 5 counted takes that began so, of 25). With nothing kept and the answer's delay looked for as after
 * a silence (LAG_EARLY), it was found 0.35 to 0.47 s after the answer's first sound in all 20 of those takes,
 * the right one in each, and no clip was cut in an answer's first 1.25 s (4 takes before).
 * (Then the answer was told from the cue by its loudness, a stretch four times as loud as every one before
 * it, which told the first answer of a conversation only. The page says it now.)
 */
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
export const LAG_EARLY = SUBTRACT_RATE / 4;
export const LAG_EARLY_SOUND = SUBTRACT_RATE / 10;
export const LAG_EARLY_EVERY = SUBTRACT_RATE / 16;
const LAG_EARLY_LEAD = 0.03;
/** The played sound must be at least this loud (rms over the window) for a delay to be read from it. */
export const LAG_MIN_RMS = 0.005;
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
/** The longest delay the looks through the short delays alone can name (the last LAG_NEAR of them are not taken, see `lookForDelay`). */
export const LAG_EARLY_MOST = LAG_EARLY - LAG_NEAR;
/**
 * Where the speaker starts to sound after not sounding (an answer; one going on after a gap or a hold), the page says
 * so (EchoSubtractor.answerBegins). The subtraction cannot tell it: the waiting cue sounds right before over the same
 * speaker, and the two are one sound to the looks.
 *
 * The page's mark is where its audio source starts, and a speech file begins with silence: 0.18 s to the first sample
 * over LAG_MIN_RMS (the median of the 79 files of a kept set, 0.2 s at most; 2026-12-31). So the sound begins at the
 * first played sample over LAG_MIN_RMS after the mark, waited for this long, and nothing is looked for between the
 * two. From that sample the looks through the short delays judge that sound alone (`from`). Counted from the mark,
 * with 0.3 s of silence they judged no sound at all on a later answer, and the cue alone on a first one.
 * A mark no sound follows in that time (the piece was cut before it sounded) is void: the next sound is one after a
 * silence, as with no mark.
 *  - The first sound of all: nothing known was learned from an answer, and none of it is kept from the mark on (the
 *    delay and the filter there, that the mic does not hear the speaker, a place seen once): the cue is one note
 *    ("What the waiting cue taught", above).
 *  - A later one: the delay in use (one the short delays hold, LAG_EARLY_MOST) is checked by looks through the short
 *    delays, every sixteenth of a second, on as much of the sound as has had time to reach the mic. Found where it
 *    is in use, all stays, and a clip cut meanwhile is handed on then (ClipCutter): it was right all along. Found
 *    twice elsewhere, the filter starts afresh there. Neither within ANSWER_CHECK of sound (someone talks over it):
 *    the looks decide as within an answer, and if much of the answer is left then (READY_LEFT), the filter learns
 *    the room afresh where it is, from the sound kept.
 *    Between two answers the path's delay moves: in 8 of the 10 later answers of 7 kept takes of the real page
 *    (2026-12-29), in 6 of them to a place inside the filter's span (8 to 27 ms later), which the looks within an
 *    answer leave alone (a room's second path): the filter learned its taps over again at its steady step, and the
 *    answer's own first words were cut as clips.
 * (Till 2026-12-30 a stretch four times as loud as all before it was taken for the answer: true of the first only.)
 */
export const ANSWER_WAIT = SUBTRACT_RATE / 2;
export const ANSWER_CHECK = SUBTRACT_RATE;
/** Samples the filter starts before the delay found, so a delay found a little late is still inside it. */
export const LAG_GUARD = 32;

/** The level (rms) of one stretch of UNHEARD_BLOCK samples from `from`. */
function level(x: Float32Array, from: number): number {
  let sum = 0;
  for (let i = from; i < from + UNHEARD_BLOCK; i++) sum += x[i]! * x[i]!;
  return Math.sqrt(sum / UNHEARD_BLOCK);
}

/**
 * How loud a sound the mic stayed at the room's own level under (0: it did not, or nobody can tell yet):
 * one played long enough ago to be in the mic at any delay, with nothing much louder
 * since. A speaker that is heard, someone who talks and a place already seen once by a look for the
 * delay (`seen`) all keep it from being said, and then the looks decide as before. Said once (`unheardAt`),
 * it stands until a louder sound plays (UNHEARD_LOUDER): a word over the answer does not take it back.
 * `ref` and `mic`: the two windows oldest first, `N` samples of each; `sounding`: samples since the
 * sound began; `most`: the longest delay looked for.
 */
export function staysAtRoom(ref: Float32Array, mic: Float32Array, N: number, sounding: number, most: number, seen: boolean, unheardAt: number): number {
  if (N < UNHEARD_BLOCK) return 0;
  let quietest = Infinity;
  let loudest = 0;
  let played = 0;
  let playedSince = 0;
  for (let from = N - UNHEARD_BLOCK; from >= 0; from -= UNHEARD_BLOCK) {
    const heard = level(mic, from);
    quietest = Math.min(quietest, heard);
    if (from < N - sounding) continue;
    loudest = Math.max(loudest, heard);
    if (from + UNHEARD_BLOCK <= N - most) played = Math.max(played, level(ref, from));
    else playedSince = Math.max(playedSince, level(ref, from));
  }
  // (A mic that delivers nothing says nothing: both its stretches are zero.)
  if (!seen && loudest < UNHEARD_OVER_QUIETEST * quietest && loudest < UNHEARD_SHARE * played && playedSince <= UNHEARD_LOUDER * played) return Math.max(unheardAt, played);
  return level(ref, N - UNHEARD_BLOCK) > UNHEARD_LOUDER * unheardAt ? 0 : unheardAt;
}

/**
 * One look for the delay: where the mic follows the played sound best over the two windows (`ref` and
 * `mic` oldest first, `N` samples of each; `micUpTo` is scratch of N + 1). Answers the place (samples),
 * -1 when the mic followed the sound nowhere well enough, and null when no look could be made (nothing
 * played in the stretch judged, a mic that delivers nothing).
 * `maxLag`: the longest delay looked through now; `early`: the sound has only just begun and these are
 * the short delays alone (LAG_EARLY); `most`: the longest delay ever looked for; `from`: where in the
 * windows the sound judged began (an early look judges the sound that has just begun and nothing before
 * it: the waiting cue sounds right up to an answer, and its echo says where the cue was heard).
 */
export function lookForDelay(ref: Float32Array, mic: Float32Array, N: number, micUpTo: Float64Array, maxLag: number, early: boolean, most: number, from = 0): number | null {
  // Every delay is judged on the same stretch of the played sound: the part old enough to have
  // reached the mic at the longest delay looked for. (Judged on all of it, a sound that had
  // only just begun could be compared at short delays alone, and a chance likeness there stood
  // out over all the delays that had nothing to compare.)
  const end = N - maxLag;
  let refPower = 0;
  for (let i = from; i < end; i++) refPower += ref[i]! * ref[i]!;
  // Nothing played in that stretch: no look at all. (Its level is taken over the window up to there, as before
  // `from`: so little of a sound that it is soft over the whole of it is not looked at yet.)
  if (Math.sqrt(refPower / end) < LAG_MIN_RMS) return null;
  micUpTo[0] = 0;
  for (let i = 0; i < N; i++) micUpTo[i + 1] = micUpTo[i]! + mic[i]! * mic[i]!;
  // A mic that delivers nothing: no look either.
  if (micUpTo[N]! / N < 1e-12) return null;
  // How much of the mic follows the played sound at a delay: their correlation over the stretch
  // (0..1). The coarse pass reads every 4th sample.
  const follow = (lag: number, step: number): number => {
    let v = 0;
    for (let i = from; i < end; i += step) v += ref[i]! * mic[i + lag]!;
    const micPower = micUpTo[lag + end]! - micUpTo[lag + from]!;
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
  return bestV >= LAG_MIN_FOLLOW && stands && best < (early ? LAG_EARLY_MOST : most - 4) ? best : -1;
}
