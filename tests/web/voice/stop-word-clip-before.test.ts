/**
 * A clip is made again with the echo subtraction's filter as it was before the clip's sound
 * (web/src/voice/echo-before.ts, `ClipCutter` in web/src/voice/stop-word.ts). The class this guards: the
 * filter goes on learning while a word is said, takes for the answer whatever of the word is like the
 * answer's sound of that moment, and subtracts it; how much depends on what the answer says under the
 * word, so a lone "Stop." was read in one place of an answer and not in another. What the speech engine
 * gets must hold the word whole, wherever in the answer it was said; and it must not hold more of the
 * answer than the clip as cut, as a filter held still leaves more of it than one that learns on. (Each
 * part of that alone, and a delay that moves under the word: tests/web/voice/echo-before.test.ts.)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addSound, follows, listen, RATE, rms, rng, steadyNoteVoice, throughRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

const ANSWER_AT = 2 * RATE;
/** The filter is held still from this many samples before a sound's first loud block (BEFORE_SOUND, echo-before.ts). */
const BEFORE_SOUND = 800;
/** Where the sound made again meets the clip as cut, the one fades into the other over this many samples (SEAM). */
const SEAM = 80;

/**
 * An answer in a voice of one steady note, after a silence, heard by the mic after 60 ms, and a word in the same
 * kind of voice on the same note (what the filter takes for the answer most readily), half as loud as the answer,
 * `atS` into it. Listened to until a second and a half after the word.
 */
function wordOver(seed: number, atS: number) {
  const r = rng(seed);
  const played = new Float32Array(ANSWER_AT + 7 * RATE);
  played.set(steadyNoteVoice(r, 6.5, 0.1, true), ANSWER_AT);
  const mic = throughRoom(r, played, 60);
  const word = steadyNoteVoice(rng(seed + 1000), 0.25, 0.05, true);
  const at = ANSWER_AT + Math.round(atS * RATE);
  for (let i = 0; i < word.length; i++) mic[at + i] = mic[at + i]! + word[i]!;
  const to = at + 1.5 * RATE;
  return { heard: listen(played.subarray(0, to), mic.subarray(0, to)), word, at };
}

describe('a word said over the answer, in the clip the speech engine gets', () => {
  // Measured 2026-12-29 on these takes: the clip follows the word 0.988 to 0.995, what the learning filter left of
  // the same stretch 0.73 to 0.87 (0.73 at 1.1 s into the answer).
  it.each([[301, 1.1], [302, 2.35], [300, 3.1], [300, 3.85], [302, 4.6]])('is whole wherever in the answer it was said, though the filter that goes on learning took part of it out (take %i, %f s into the answer)', (seed, atS) => {
    const { heard, word, at } = wordOver(seed, atS);
    expect(heard.clips).toHaveLength(1);
    const clip = follows(heard.clips[0]!.clip, word);
    const left = follows(heard.left.subarray(at - RATE / 10, at + word.length + RATE / 10), word);
    expect(clip, `the clip follows the word ${clip.toFixed(3)}, what the learning filter left ${left.toFixed(3)}`).toBeGreaterThan(0.97);
    // The class is real in this made-up voice: learning on, the filter bends the word.
    expect(left, `the clip follows the word ${clip.toFixed(3)}, what the learning filter left ${left.toFixed(3)}`).toBeLessThan(0.92);
  });

  // The guard of the class "a clip made again that holds more of the answer than the clip as cut" (a speech engine
  // reads the answer's words from it, and one of them may be a stop word). Nobody talks; the room changes under the
  // answer (someone moves), the learning filter follows it in a fraction of a second and what it leaves meanwhile is
  // cut as a short sound. The filter of before that sound no longer fits the room: made again whole, the clip would
  // hold the answer from its first sample to its last.
  it.each([[77, 3], [78, 4.2], [79, 5.4]])('nobody talks: a clip made again holds no more of the answer than the stretch it was cut from, before its sound and after it, and inside it never over six times (take %i, the room changes %f s into the answer)', (seed, atS) => {
    const r = rng(seed);
    const played = new Float32Array(ANSWER_AT + 9 * RATE);
    played.set(steadyNoteVoice(r, 8.5, 0.1), ANSWER_AT);
    const mic = throughRoom(r, played, 60);
    const moved = ANSWER_AT + Math.round(atS * RATE);
    mic.set(throughRoom(rng(seed + 500), played, 60).subarray(moved), moved);
    const heard = listen(played, mic);
    const power = (x: Float32Array, from = 0, to = x.length) => rms(x, from, to) ** 2 * (to - from);
    expect(heard.clips.length).toBeGreaterThan(0);
    let madeAgain = 0;
    for (const { clip, cut, lead, tail } of heard.clips) {
      const sound = Math.max(0, lead - BEFORE_SOUND);
      const after = clip.length - tail;
      for (let i = 0; i < sound; i++) expect(clip[i], `sample ${i}, before the sound`).toBe(cut[i]);
      // After the sound: no more than as cut, or the clip as cut itself from where the two have met (5 ms).
      const asCutFrom = clip.findIndex((v, i) => i >= after + SEAM && v !== cut[i]);
      expect(power(clip, after) <= power(cut, after) || asCutFrom === -1, `after the sound the clip holds ${power(clip, after)}, as cut ${power(cut, after)}, and differs from it at ${asCutFrom}`).toBe(true);
      expect(power(clip, sound, after)).toBeLessThanOrEqual(6 * power(cut, sound, after));
      if (clip.some((v, i) => v !== cut[i])) madeAgain += 1;
    }
    // And these are clips whose sound was made again, not ones handed on as cut.
    expect(madeAgain).toBeGreaterThan(0);
  });

  it('after the answer, with nothing played, a sound\'s clip is the clip as cut', () => {
    const r = rng(81);
    const played = new Float32Array(ANSWER_AT + 9 * RATE);
    played.set(steadyNoteVoice(r, 4, 0.1), ANSWER_AT);
    const mic = throughRoom(r, played, 60);
    addSound(r, mic, 2 + 4 + 2, 250, 0.05);
    const heard = listen(played, mic);
    const last = heard.clips.at(-1)!;
    expect(last.atMs).toBeGreaterThan(8000);
    expect(last.clip.findIndex((v, i) => v !== last.cut[i])).toBe(-1);
  });
});
