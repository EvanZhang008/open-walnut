/**
 * The answer is taken out of the unprocessed mic (web/src/voice/echo-subtract.ts, through
 * ClipCutter as the worker runs it): the delay between playing and hearing is found, kept or
 * learned again, and a mic that hears none of the answer is left as it is.
 *
 * The class this guards: the subtraction never adds the answer to the mic (a delay read from a
 * chance match) and never stops listening for a delay it already covers.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addSound, follows, gauss, listen, RATE, rms, rng, speechLike, throughRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

describe('the answer is taken out of the unprocessed mic', () => {
  it('finds the delay of the sound devices and leaves a tenth or less of the answer', () => {
    const r = rng(7);
    const played = speechLike(r, 10, 0.1);
    const mic = throughRoom(r, played, 45);
    const { left, cutter, readyAtMs } = listen(played, mic);
    expect(cutter.ready).toBe(true);
    // Found within the first second, and listened in once the answer sounded for a second and a half more
    // (this one is silent half the time).
    expect(readyAtMs).toBeLessThan(4500);
    expect(Math.abs((cutter.lagMs ?? 0) - 45)).toBeLessThanOrEqual(3);
    expect(rms(left, 5 * RATE)).toBeLessThan(0.1 * rms(mic, 5 * RATE));
  });

  it('takes nothing out before it knows the delay', () => {
    const r = rng(8);
    const played = speechLike(r, 1, 0.1);
    const mic = throughRoom(r, played, 30);
    const { left, cutter } = listen(played, mic);
    expect(cutter.ready).toBe(false);
    // The first look for the delay comes at three quarters of a second.
    expect(Array.from(left.subarray(0, 683 * 17))).toEqual(Array.from(mic.subarray(0, 683 * 17)));
  });

  it.each([200, 450])('finds a delay of %i ms: a wireless speaker', (delayMs) => {
    const r = rng(9);
    const played = speechLike(r, 10, 0.1);
    const mic = throughRoom(r, played, delayMs);
    const { left, cutter } = listen(played, mic);
    expect(Math.abs((cutter.lagMs ?? 0) - delayMs)).toBeLessThanOrEqual(3);
    expect(rms(left, 6 * RATE)).toBeLessThan(0.1 * rms(mic, 6 * RATE));
  });

  it('headphones (the mic hears none of the answer): what is left is the mic itself, and a word in it is a clip', () => {
    const r = rng(10);
    const played = speechLike(r, 10, 0.1);
    const mic = new Float32Array(played.length);
    for (let i = 0; i < mic.length; i++) mic[i] = gauss(r) * 0.0005;
    const word = addSound(r, mic, 7, 250, 0.03);
    const { left, clips, cutter, readyAtMs } = listen(played, mic);
    // No delay is read from what the mic follows by chance: a filter put there would add the answer to the mic.
    expect(cutter.lagMs).toBeNull();
    expect(readyAtMs).toBeLessThan(3000);
    expect(Array.from(left)).toEqual(Array.from(mic.subarray(0, left.length)).map((x, i) => (i < Math.floor(mic.length / 683) * 683 ? x : 0)));
    expect(clips).toHaveLength(1);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.95);
  });

  it('a delay that moves a few milliseconds (two sound devices drifting apart) keeps the filter: it never stops listening', () => {
    const r = rng(17);
    const played = speechLike(r, 14, 0.1);
    const mic = throughRoom(r, played, 45);
    const later = throughRoom(rng(17_000), played, 50);
    mic.set(later.subarray(6 * RATE), 6 * RATE);
    const { left, cutter, lostReady } = listen(played, mic);
    expect(lostReady).toBe(false);
    expect(Math.abs((cutter.lagMs ?? 0) - 45)).toBeLessThanOrEqual(3);
    // Five seconds after the whole room changed under it. The filter relearns a changed room
    // more slowly since it learns from the pre-emphasised sound (0.105 of the mic left before
    // that, 0.150 with it): the price of a word said over the answer bending it less.
    expect(rms(left, 11 * RATE)).toBeLessThan(0.17 * rms(mic, 11 * RATE));
  });

  it('a delay that jumps (another speaker) is learned again, once it was found there twice', () => {
    const r = rng(18);
    const played = speechLike(r, 16, 0.1);
    const mic = throughRoom(r, played, 45);
    const later = throughRoom(rng(18_000), played, 300);
    mic.set(later.subarray(6 * RATE), 6 * RATE);
    const { left, cutter, lostReady } = listen(played, mic);
    expect(lostReady).toBe(true);
    expect(cutter.ready).toBe(true);
    expect(Math.abs((cutter.lagMs ?? 0) - 300)).toBeLessThanOrEqual(3);
    expect(rms(left, 14 * RATE)).toBeLessThan(0.15 * rms(mic, 14 * RATE));
  });
});
