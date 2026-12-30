/**
 * A stretch of the microphone taken out again with a filter held still (web/src/voice/echo-before.ts): the one
 * kept from before the stretch's sound, and from where the delay moved under it, the one of now.
 * The rooms here are plain delays and the filters are the exact ones, so what is left is the word or it is not.
 */
import { describe, expect, it } from 'vitest';
import { FiltersBefore } from '../../../web/src/voice/echo-before.js';
import { gauss, rms, rng } from './stop-word-room';

const TAPS = 64;
/** The filter reads the played sound 30 samples back; a room of 40 samples is its tap 10, one of 34 its tap 4. */
const AT = 30;
const room = (delay: number): Float32Array => {
  const w = new Float32Array(TAPS);
  w[delay - AT] = 1;
  return w;
};
const BLOCK = 512;

/**
 * Ten seconds of noise played and heard after 40 samples; from `movedAt` on (if given) after 34. A word of 4000
 * samples at 100000. The filter handed over with each block is the right one for that block's start.
 */
function heard(movedAt: number | null) {
  const r = rng(9);
  const N = 160_000;
  const played = Float32Array.from({ length: N }, () => gauss(r) * 0.1);
  const mic = new Float32Array(N);
  for (let n = 40; n < N; n++) mic[n] = played[n - (movedAt !== null && n >= movedAt ? 34 : 40)]!;
  const word = Float32Array.from({ length: 4000 }, () => gauss(r) * 0.03);
  const wordAt = 100_000;
  for (let i = 0; i < word.length; i++) mic[wordAt + i] = mic[wordAt + i]! + word[i]!;
  const before = new FiltersBefore(TAPS, 400, 0);
  // Up to a fifth of a second after the word, as a clip is cut.
  const end = Math.floor((wordAt + word.length + 3200) / BLOCK) * BLOCK;
  for (let i = 0; i < end; i += BLOCK) before.heard(played.subarray(i, i + BLOCK), mic.subarray(i, i + BLOCK), room(movedAt !== null && i >= movedAt ? 34 : 40), AT, 0);
  return { before, word, wordAt, end };
}

describe('a stretch taken out again with the filter held still', () => {
  it('with the filter of before its sound, the word is all that is left', () => {
    const { before, word, wordAt, end } = heard(null);
    // The stretch: from 4800 samples before the word to the end of what was heard. The filter of now is a wrong one: it is not taken.
    const length = end - (wordAt - 4800);
    const left = before.left(length, 0, 4800, room(50), AT, 0)!;
    expect(rms(left, 0, 4800)).toBeLessThan(1e-6);
    expect(rms(left.map((v, i) => v - (word[i - 4800] ?? 0)))).toBeLessThan(1e-6);
  });

  it('the delay moved under the word: the filter of before it up to there, the filter of now from there on', () => {
    const movedAt = 102_000;
    const { before, word, wordAt, end } = heard(movedAt);
    const length = end - (wordAt - 4800);
    const left = before.left(length, 0, 4800, room(34), AT, 0)!;
    const beside = left.map((v, i) => v - (word[i - 4800] ?? 0));
    // All but the block the move is in: nothing but the word.
    const at = movedAt - (wordAt - 4800);
    expect(rms(beside, 0, at - 320)).toBeLessThan(1e-6);
    expect(rms(beside, at + 320)).toBeLessThan(1e-6);
    // The filter of before alone leaves the answer in from the move on.
    const alone = before.left(length, 0, 4800, null, AT, 0)!;
    expect(rms(alone, at + 320)).toBeGreaterThan(0.1);
  });

  it('no filter kept from before the sound and none now: nothing is made', () => {
    const before = new FiltersBefore(TAPS, 400, 0);
    const quiet = new Float32Array(BLOCK);
    for (let i = 0; i < 20; i++) before.heard(quiet, quiet, null, AT, 0);
    expect(before.left(4000, 0, 800, null, AT, 0)).toBeNull();
  });

  it('a filter kept is forgotten when the delay is found anew', () => {
    const { before, end, wordAt } = heard(null);
    before.forget();
    expect(before.left(end - (wordAt - 4800), 0, 4800, null, AT, 0)).toBeNull();
  });
});
