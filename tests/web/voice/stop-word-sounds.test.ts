/**
 * A short sound under an answer is cut out of what is left of the mic as one clip that holds it
 * whole (ShortSoundFinder in web/src/voice/stop-word.ts, through ClipCutter as the worker runs it).
 *
 * The class this guards: a lone short word always reaches the speech engine whole, and what is
 * not one (nobody, a soft click, unbroken talk) costs no reading or a bounded few.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ClipCutter, ShortSoundFinder } from '../../../web/src/voice/stop-word.js';
import { addSound, follows, gauss, listen, RATE, rms, rng, speechLike, throughRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

describe('a short sound under an answer', () => {
  const room = (seed: number) => {
    const r = rng(seed);
    const played = speechLike(r, 12, 0.1);
    const delayMs = 20 + seed * 7;
    return { r, played, delayS: delayMs / 1000, mic: throughRoom(r, played, delayMs) };
  };

  it.each([11, 12, 13])('nobody talks: no clip (room %i)', (seed) => {
    const { played, mic } = room(seed);
    expect(listen(played, mic).clips).toHaveLength(0);
  });

  // The answer's syllables are 200 ms of sound and 200 ms of gap; at the mic one begins at 6.8 s plus the delay.
  it.each([11, 13])('a word of a quarter second in a gap of the answer, a third as loud as the answer: one clip that holds it whole (room %i)', (seed) => {
    const { r, played, mic, delayS } = room(seed);
    const at = 7 + delayS;
    const word = addSound(r, mic, at, 250, 0.03);
    const { clips } = listen(played, mic);
    expect(clips).toHaveLength(1);
    const { atMs, clip } = clips[0]!;
    // It comes within half a second of the word's end, with the word's soft start inside it.
    expect(atMs).toBeGreaterThan((at + 0.25) * 1000);
    expect(atMs).toBeLessThan((at + 0.25) * 1000 + 500);
    expect(clip.length / RATE).toBeGreaterThan(0.25 + 0.3);
    expect(clip.length / RATE).toBeLessThan(0.25 + 0.3 + 0.2 + 0.1);
    expect(follows(clip, word)).toBeGreaterThan(0.9);
  });

  it.each([11, 13])('the same word right over a syllable of the answer: one clip that holds it (room %i)', (seed) => {
    const { r, played, mic, delayS } = room(seed);
    const word = addSound(r, mic, 6.8 + delayS, 250, 0.03);
    const { clips } = listen(played, mic);
    expect(clips).toHaveLength(1);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.85);
  });

  it.each([11, 13])('a word as loud as the answer over a syllable of it: a clip holds it, and at most one more follows (room %i)', (seed) => {
    const { r, played, mic, delayS } = room(seed);
    const word = addSound(r, mic, 6.8 + delayS, 250, 0.1);
    const { clips } = listen(played, mic);
    // A loud word moves the filter, so the syllable after it may be cut out as a sound of its own: one more reading, no more.
    expect(clips.length).toBeGreaterThanOrEqual(1);
    expect(clips.length).toBeLessThanOrEqual(2);
    expect(Math.max(...clips.map((c) => follows(c.clip, word)))).toBeGreaterThan(0.85);
  });

  it('a click of 20 ms is no clip, at half the answer\'s level, in a gap or over a syllable', () => {
    for (const at of [6.9, 7]) {
      const { r, played, mic } = room(14);
      addSound(r, mic, at, 20, 0.05);
      expect(listen(played, mic).clips).toHaveLength(0);
    }
  });

  it('a click twice as loud as the answer moves the filter and is cut out with what follows: clips to read, which stop nothing', () => {
    const { r, played, mic } = room(14);
    addSound(r, mic, 7, 60, 0.2);
    const { clips } = listen(played, mic);
    // What it costs is bounded: the engine reads them (stop-word reader, below) and only a stop phrase stops the answer.
    expect(clips.length).toBeLessThanOrEqual(2);
    for (const { clip } of clips) expect(clip.length / RATE).toBeLessThan(1.4 + 0.3 + 0.2);
  });

  it('two seconds of unbroken talk are no clip: that is the talk-over rule\'s to hear', () => {
    const { r, played, mic } = room(15);
    addSound(r, mic, 6, 2000, 0.05);
    expect(listen(played, mic).clips).toHaveLength(0);
  });

  it('a sentence talked over the answer teaches the filter nothing: right after it the answer is still taken out', () => {
    const { r, played, mic } = room(16);
    addSound(r, mic, 4, 2000, 0.1);
    const { left } = listen(played, mic);
    expect(rms(left, 6.1 * RATE, 6.6 * RATE)).toBeLessThan(0.2 * rms(mic, 6.1 * RATE, 6.6 * RATE));
  });

  it('at 48 kHz, as the page runs it: the same word is one clip at 16 kHz', () => {
    const { r, played, mic, delayS } = room(11);
    const word = addSound(r, mic, 7 + delayS, 250, 0.03);
    const up = (x: Float32Array) => { const y = new Float32Array(x.length * 3); for (let i = 0; i < y.length; i++) y[i] = x[Math.floor(i / 3)]!; return y; };
    const [played48, mic48] = [up(played), up(mic)];
    const cutter = new ClipCutter(48_000);
    const clips: Float32Array[] = [];
    for (let i = 0; i + 2048 <= mic48.length; i += 2048) {
      const clip = cutter.push(mic48.subarray(i, i + 2048), played48.subarray(i, i + 2048));
      if (clip) clips.push(clip);
    }
    expect(clips).toHaveLength(1);
    expect(follows(clips[0]!, word)).toBeGreaterThan(0.9);
  });
});

/**
 * What the finder expects the echo to leave (ShortSoundFinder alone, on levels made by hand): each case
 * is a sound the subtraction leaves that is no word, and must cost no reading.
 */
describe('what the echo leaves is no sound of its own', () => {
  const BLOCK = RATE / 50;
  /** Noise of the given level (rms) in each 20 ms block. */
  const blocks = (r: () => number, levels: number[]): Float32Array => {
    const x = new Float32Array(levels.length * BLOCK);
    levels.forEach((level, b) => { for (let i = 0; i < BLOCK; i++) x[b * BLOCK + i] = gauss(r) * level; });
    return x;
  };
  /** An answer of `syllables` syllables, 200 ms of sound at 0.1 and 200 ms of pause each; `leaves(block in the syllable's 20, syllable)` is the level left. */
  const answer = (r: () => number, syllables: number, leaves: (block: number, syllable: number) => number) => {
    const echo: number[] = [];
    const left: number[] = [];
    for (let s = 0; s < syllables; s++) for (let b = 0; b < 20; b++) { echo.push(b < 10 ? 0.1 : 0); left.push(leaves(b, s)); }
    return { echo: blocks(r, echo), left: blocks(r, left) };
  };
  const clipsOf = (finder: ShortSoundFinder, left: Float32Array, echo: Float32Array): number => {
    let clips = 0;
    for (let i = 0; i + BLOCK <= left.length; i += BLOCK) if (finder.feed(left.subarray(i, i + BLOCK), echo.subarray(i, i + BLOCK))) clips++;
    return clips;
  };

  it('a room that rings on in every pause of the answer, a fifth as loud as the answer was: no clip; a word in a pause is one', () => {
    const r = rng(61);
    // While the answer sounds 0.04 of it is left; when it stops, the room's own tail, falling to a tenth in 160 ms.
    const rings = (b: number) => (b < 10 ? 0.004 : 0.02 * 0.75 ** (b - 10));
    const quiet = answer(r, 20, rings);
    expect(clipsOf(new ShortSoundFinder(), quiet.left, quiet.echo)).toBe(0);
    // A word of 240 ms, a third as loud as the answer, 60 ms into the twelfth pause.
    const said = answer(r, 20, (b, s) => Math.hypot(rings(b), s === 11 && b >= 13 || s === 12 && b < 5 ? 0.03 : 0));
    expect(clipsOf(new ShortSoundFinder(), said.left, said.echo)).toBe(1);
  });

  it('a filter that leaves next to nothing, bent by a word: what the answer leaves for the next seconds is no clip', () => {
    const r = rng(62);
    // 0.005 of the answer is left; a word a third as loud as the answer over the eleventh syllable; then 0.06 of it for five syllables.
    const { left, echo } = answer(r, 20, (b, s) => (b >= 10 ? 0 : s === 10 ? 0.03 : s > 10 && s <= 15 ? 0.006 : 0.0005));
    expect(clipsOf(new ShortSoundFinder(), left, echo)).toBe(1);
  });

  it('started from what the subtraction says is left, a quiet word 40 ms later is a clip; started from half, it is not heard yet', () => {
    const r = rng(63);
    // 0.04 of the answer is left from the start; a word a third as loud as the answer from 40 ms into the first syllable to its end.
    const { left, echo } = answer(r, 6, (b, s) => (b >= 10 ? 0 : s === 0 && b >= 2 ? 0.03 : 0.004));
    const told = new ShortSoundFinder();
    told.reset(0.04);
    expect(clipsOf(told, left, echo)).toBe(1);
    // With nothing said of what is left it starts from half, and what it has learned in 40 ms is still too much to tell the word from the answer.
    expect(clipsOf(new ShortSoundFinder(), left, echo)).toBe(0);
  });
});
