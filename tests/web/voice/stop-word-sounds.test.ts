/**
 * A short sound under an answer is cut out of what is left of the mic as one clip that holds it
 * whole (ShortSoundFinder in web/src/voice/stop-word.ts, through ClipCutter as the worker runs it).
 *
 * The class this guards: a lone short word always reaches the speech engine whole, and what is
 * not one (nobody, a soft click, unbroken talk) costs no reading or a bounded few.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ClipCutter } from '../../../web/src/voice/stop-word.js';
import { addSound, follows, listen, RATE, rms, rng, speechLike, throughRoom } from './stop-word-room';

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
