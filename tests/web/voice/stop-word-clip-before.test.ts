/**
 * A clip is made again with the echo subtraction's filter as it was before the clip's sound
 * (web/src/voice/echo-before.ts, `ClipCutter` in web/src/voice/stop-word.ts). The class this guards: the
 * filter goes on learning while a word is said, takes for the answer whatever of the word is like the
 * answer's sound of that moment, and subtracts it; how much depends on what the answer says under the
 * word, so a lone "Stop." was read in one place of an answer and not in another. What the speech engine
 * gets must hold the word whole, wherever in the answer it was said. (A delay that moves under the word:
 * tests/web/voice/echo-before.test.ts.)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { follows, listen, RATE, rms, rng, steadyNoteVoice, throughRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

const ANSWER_AT = 2 * RATE;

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

  it('nobody talks: a clip made again is no louder than the stretch it was cut from', () => {
    const r = rng(77);
    const played = new Float32Array(ANSWER_AT + 9 * RATE);
    played.set(steadyNoteVoice(r, 8.5, 0.1), ANSWER_AT);
    const mic = throughRoom(r, played, 60);
    const heard = listen(played, mic);
    // The filter of before the sound takes the answer out as well as the one that learned on.
    for (const { clip } of heard.clips) expect(rms(clip)).toBeLessThan(0.02);
    expect(heard.clips.length).toBeLessThanOrEqual(2);
  });
});
