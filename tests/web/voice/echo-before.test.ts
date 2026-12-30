/**
 * A clip's sound taken out of the microphone again with a filter held still (web/src/voice/echo-before.ts): the
 * one kept from before the sound, and from where the delay moved under it, the one of now; and what is never
 * handed on: more of the answer than the clip as cut held, before the sound, after it, or over six times in it.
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

/** Before the sound's first loud block the filter is held still from this many samples earlier (BEFORE_SOUND), and the clip as cut fades into the sound made again over 5 ms (SEAM). */
const BEFORE_SOUND = 800;
const SEAM = 80;
/** The stretch a clip is cut from: 4800 samples before the word, the word of 4000, and what was heard after it. */
const LEAD = 4800;
const WORD = 4000;

/**
 * Ten seconds of noise played and heard after 40 samples; from `movedAt` on (if given) after 34. A word of 4000
 * samples at 100000. The filter handed over with each block is `filter(the block's start)`: when not given, the
 * right one for that block's start. `silent`: nothing is played, the microphone hears the word alone.
 */
function heard(movedAt: number | null, filter?: (at: number) => Float32Array, silent = false) {
  const r = rng(9);
  const N = 160_000;
  const played = Float32Array.from({ length: N }, () => (silent ? 0 : gauss(r) * 0.1));
  const mic = new Float32Array(N);
  for (let n = 40; n < N; n++) mic[n] = played[n - (movedAt !== null && n >= movedAt ? 34 : 40)]!;
  const word = Float32Array.from({ length: WORD }, () => gauss(r) * 0.03);
  const wordAt = 100_000;
  for (let i = 0; i < word.length; i++) mic[wordAt + i] = mic[wordAt + i]! + word[i]!;
  const before = new FiltersBefore(TAPS, 400, 0);
  // Up to a fifth of a second after the word, as a clip is cut.
  const end = Math.floor((wordAt + word.length + 3200) / BLOCK) * BLOCK;
  for (let i = 0; i < end; i += BLOCK) before.heard(played.subarray(i, i + BLOCK), mic.subarray(i, i + BLOCK), (filter ?? ((at) => room(movedAt !== null && at >= movedAt ? 34 : 40)))(i), AT, 0);
  const length = end - (wordAt - LEAD);
  return { before, word, length, tail: length - LEAD - WORD, at: (n: number) => n - (wordAt - LEAD) };
}

/**
 * The clip as the filter that went on learning cut it: before the sound a quiet noise of its own (so that a
 * sample taken from it is known), the word at `bent` of its level, and after it `after` (nothing when not given).
 */
function asCut(length: number, word: Float32Array, bent: number, after = 0): Float32Array {
  const r = rng(4);
  const cut = new Float32Array(length);
  for (let i = 0; i < LEAD; i++) cut[i] = gauss(r) * 0.001;
  for (let i = 0; i < word.length; i++) cut[LEAD + i] = bent * word[i]!;
  for (let i = LEAD + word.length; i < length; i++) cut[i] = gauss(r) * after;
  return cut;
}
/** `word` where it lies in the clip, nothing elsewhere. */
const wordIn = (length: number, word: Float32Array): Float32Array => {
  const x = new Float32Array(length);
  x.set(word, LEAD);
  return x;
};
const less = (a: Float32Array, b: Float32Array): Float32Array => a.map((v, i) => v - b[i]!);
/** The first place from `from` on where the two differ, or -1. */
const differAt = (a: Float32Array, b: Float32Array, from: number, to = a.length): number => {
  for (let i = from; i < to; i++) if (a[i] !== b[i]) return i;
  return -1;
};

describe('a clip\'s sound made again with the filter held still', () => {
  it('with the filter of before its sound, the word is whole again, though the clip as cut held half of it', () => {
    const { before, word, length, tail } = heard(null);
    const cut = asCut(length, word, 0.5);
    // The filter of now is a wrong one: it is not taken.
    const left = before.left(cut, 0, LEAD, tail, room(50), AT, 0)!;
    expect(rms(less(left, wordIn(length, word)), LEAD - BEFORE_SOUND + SEAM)).toBeLessThan(1e-6);
  });

  it('before its sound the clip is the clip as cut, sample for sample', () => {
    const { before, word, length, tail } = heard(null);
    const cut = asCut(length, word, 0.5);
    const left = before.left(cut, 0, LEAD, tail, null, AT, 0)!;
    expect(differAt(left, cut, 0, LEAD - BEFORE_SOUND)).toBe(-1);
    // And the one fades into the other: no step where they meet.
    for (let i = LEAD - BEFORE_SOUND; i < LEAD - BEFORE_SOUND + SEAM; i++) expect(Math.abs(left[i]!)).toBeLessThanOrEqual(Math.abs(cut[i]!) + 1e-6);
  });

  it('the delay moved under the word: the filter of before it up to there, the filter of now from there on', () => {
    const movedAt = 102_000;
    const { before, word, length, tail, at } = heard(movedAt);
    // (The clip as cut held 0.7 of the word: around the move a little of the answer is left for a few milliseconds.)
    const cut = asCut(length, word, 0.7);
    const beside = less(before.left(cut, 0, LEAD, tail, room(34), AT, 0)!, wordIn(length, word));
    // All but the block the move is in: nothing but the word.
    expect(rms(beside, LEAD - BEFORE_SOUND + SEAM, at(movedAt) - 320)).toBeLessThan(1e-6);
    expect(rms(beside, at(movedAt) + 320 + SEAM)).toBeLessThan(1e-6);
  });

  it('where the filter of now takes over, the one sound fades into the other over 5 ms, with no step in one sample', () => {
    const movedAt = 102_000;
    const { before, word, length, tail, at } = heard(movedAt);
    // (As cut the sound is loud here, so the bound on the sound made again is not what is looked at.)
    const cut = asCut(length, word, 10);
    const both = before.left(cut, 0, LEAD, tail, room(34), AT, 0)!;
    // The same clip with the filter of before all through, and with the filter of now all through.
    const first = heard(movedAt).before.left(cut, 0, LEAD, tail, null, AT, 0)!;
    const second = heard(movedAt, () => room(34)).before.left(cut, 0, LEAD, tail, null, AT, 0)!;
    const pick = differAt(both, first, LEAD - BEFORE_SOUND);
    expect(Math.abs(pick - at(movedAt))).toBeLessThanOrEqual(320);
    for (let i = pick; i < pick + SEAM; i++) {
      const share = (i - pick + 1) / (SEAM + 1);
      expect(Math.abs(both[i]! - ((1 - share) * first[i]! + share * second[i]!)), `sample ${i - pick} of the join`).toBeLessThan(1e-6);
    }
    expect(differAt(both, second, pick + SEAM, LEAD + WORD)).toBe(-1);
  });

  // The guard of the class "a sound made again that holds more of the answer than the clip as cut": a filter held
  // still that does not fit leaves the answer in, and a speech engine reads the answer's words from the clip.
  it('a sound made again that holds over six times the power of the sound as cut is not handed on: the clip stays as cut', () => {
    // The filter of before alone, with a delay that moved under the word, leaves the answer in from the move on.
    const moved = heard(102_000);
    expect(moved.before.left(asCut(moved.length, moved.word, 0.5), 0, LEAD, moved.tail, null, AT, 0)).toBeNull();
    // A filter of before that never fitted leaves the whole answer in.
    const wrong = heard(null, () => room(50));
    expect(wrong.before.left(asCut(wrong.length, wrong.word, 0.5), 0, LEAD, wrong.tail, null, AT, 0)).toBeNull();
    // Up to six times is a word the learning filter took part of: the least seen kept of one was 0.41 of its level.
    const { before, word, length, tail } = heard(null);
    expect(before.left(asCut(length, word, 0.42), 0, LEAD, tail, null, AT, 0)).not.toBeNull();
    expect(before.left(asCut(length, word, 0.39), 0, LEAD, tail, null, AT, 0)).toBeNull();
  });

  it('after its sound the clip is whichever of the two holds less', () => {
    // The delay moves after the word: the filter of before leaves the answer in from there, the clip as cut does not.
    const movedAt = 100_000 + WORD + 1000;
    const late = heard(movedAt);
    const quiet = asCut(late.length, late.word, 0.5);
    const kept = late.before.left(quiet, 0, LEAD, late.tail, null, AT, 0)!;
    expect(differAt(kept, quiet, LEAD + WORD + SEAM)).toBe(-1);
    expect(rms(less(kept, wordIn(late.length, late.word)), LEAD, LEAD + WORD)).toBeLessThan(1e-6);
    // The clip as cut is loud after the word (the learning filter, bent by the word, is still coming back): the one held still is taken.
    const { before, word, length, tail } = heard(null);
    const made = before.left(asCut(length, word, 0.5, 0.05), 0, LEAD, tail, null, AT, 0)!;
    expect(rms(made, LEAD + WORD)).toBeLessThan(1e-6);
  });

  it('nothing was played under the clip: nothing is made, the microphone is what was cut', () => {
    const { before, word, length, tail } = heard(null, undefined, true);
    expect(before.left(asCut(length, word, 1), 0, LEAD, tail, room(40), AT, 0)).toBeNull();
  });

  it('no filter kept from before the sound: nothing is made', () => {
    const before = new FiltersBefore(TAPS, 400, 0);
    const quiet = new Float32Array(BLOCK);
    for (let i = 0; i < 20; i++) before.heard(quiet, quiet, null, AT, 0);
    expect(before.left(new Float32Array(4000), 0, 800, 200, null, AT, 0)).toBeNull();
  });

  it('a filter kept is forgotten when the delay is found anew', () => {
    const { before, word, length, tail } = heard(null);
    before.forget();
    expect(before.left(asCut(length, word, 0.5), 0, LEAD, tail, null, AT, 0)).toBeNull();
  });
});
