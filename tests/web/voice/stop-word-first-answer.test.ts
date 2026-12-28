/**
 * The first answer after voice opens, which begins after a silence: when people interrupt
 * (web/src/voice/echo-subtract.ts and ShortSoundFinder in web/src/voice/stop-word.ts, through
 * ClipCutter as the worker runs it). The delay is looked for among the short ones alone first and
 * the room is learned from the sound kept meanwhile, so clips are cut from the answer's first second on.
 *
 * The class this guards: a lone short word said in the first seconds of the first answer reaches
 * the speech engine whole, and beginning to listen that soon cuts no clip of the answer itself and
 * reads no delay from a chance match.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addSound, follows, gauss, listen, steadyNoteVoice, RATE, rms, rng, speechLike, throughRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

describe('the first answer after a silence: the answer is taken out of the mic from its first second on', () => {
  // The first answer after voice opens is when people interrupt. Before the room was learned from the kept
  // sound the delay was known a second in, clips were cut from 3.8 s on, and 0.55 to 0.64 of the mic was
  // left in the answer's second second (these five takes, 2026-12-28).
  it.each([[31, 45], [32, 120], [33, 200], [34, 20], [35, 80]])('the first answer after a silence (take %i, %i ms): the delay is known half a second into it, clips are cut within a second, and a twentieth of it is left from then on', (seed, delayMs) => {
    const r = rng(seed);
    const lead = 2 * RATE;
    const played = new Float32Array(lead + 8 * RATE);
    played.set(speechLike(r, 8, 0.1), lead);
    const mic = throughRoom(r, played, delayMs);
    // (The room is the one eight seconds make; the first four are listened to, as far as this looks.)
    const { left, clips, knownAtMs, readyAtMs, lostReady, lags } = listen(played.subarray(0, lead + 4 * RATE), mic.subarray(0, lead + 4 * RATE));
    expect(lags).toEqual([delayMs]);
    expect(knownAtMs! - 2000).toBeLessThan(600);
    expect(readyAtMs! - 2000).toBeLessThan(900);
    expect(lostReady).toBe(false);
    // Nobody talks: nothing is cut, from the first second on.
    expect(clips).toHaveLength(0);
    expect(rms(left, lead + RATE, lead + 2 * RATE)).toBeLessThan(0.06 * rms(mic, lead + RATE, lead + 2 * RATE));
    expect(rms(left, lead + 2 * RATE, lead + 4 * RATE)).toBeLessThan(0.02 * rms(mic, lead + 2 * RATE, lead + 4 * RATE));
  });

  it.each([[41, 300], [42, 450]])('a wireless speaker after a silence (take %i, %i ms): the looks through the short delays alone read nothing, and it is found as before', (seed, delayMs) => {
    const r = rng(seed);
    const lead = 2 * RATE;
    const played = new Float32Array(lead + 10 * RATE);
    played.set(speechLike(r, 10, 0.1), lead);
    const mic = throughRoom(r, played, delayMs);
    const { left, knownAtMs, readyAtMs, lags } = listen(played, mic);
    expect(lags).toEqual([delayMs]);
    // Not before the sound has reached the mic at the longest delay and been looked at twice; and then the room is learned at once.
    expect(knownAtMs! - 2000).toBeGreaterThan(600);
    expect(knownAtMs! - 2000).toBeLessThan(1500);
    expect(readyAtMs! - knownAtMs!).toBeLessThan(400); // wall-clock-ok: places in the made-up sound, counted in its samples; no clock is read
    expect(rms(left, lead + 6 * RATE)).toBeLessThan(0.02 * rms(mic, lead + 6 * RATE));
  });

  // The same with the answer beginning after a silence, when the short delays are looked through alone first.
  // (Of 48 takes of each kind of talker a delay was read in 11 before those looks and in 11 with them, all
  // by the looks through every delay; the takes here are ones in which none is, so a delay read from so
  // little sound shows.)
  it.each([['steady', 2], ['steady', 3], ['steady', 4], ['steady', 5], ['speech', 1], ['speech', 4], ['speech', 5], ['speech', 6]] as const)('headphones, someone talks (%s voice, take %i) and the answer begins after a silence: no delay is read from its first sounds', (kind, take) => {
    const r = rng(5200 + take);
    const lead = 2 * RATE;
    const played = new Float32Array(lead + 6 * RATE);
    played.set(kind === 'steady' ? steadyNoteVoice(r, 6, 0.1) : speechLike(r, 6, 0.1), lead);
    const mic = kind === 'steady' ? steadyNoteVoice(rng(5300 + take), 8, 0.05) : speechLike(rng(5300 + take), 8, 0.05);
    for (let i = 0; i < mic.length; i++) mic[i] = mic[i]! + gauss(r) * 0.0005;
    const { cutter, lags } = listen(played, mic);
    expect(lags).toEqual([]);
    expect(cutter.ready).toBe(true);
  });
});

describe('the first answer after a silence: a short sound under it', () => {
  // The first answer after voice opens is when people interrupt: it begins after a silence, and the room is
  // learned from its first half second (before that, clips were cut from 3.8 s into it on: none of these words was).
  const first = (seed: number) => {
    const r = rng(seed);
    const delayMs = 20 + seed * 7;
    const played = new Float32Array(8 * RATE);
    played.set(speechLike(r, 6, 0.1), 2 * RATE);
    return { r, played, delayS: delayMs / 1000, mic: throughRoom(r, played, delayMs) };
  };

  it.each([11, 12, 13, 14, 15, 16, 17, 18])('nobody talks in the first answer after a silence: no clip, though clips are cut from its first second on (room %i)', (seed) => {
    const { played, mic } = first(seed);
    // Its first four seconds: what comes after is the plain case (stop-word-sounds.test.ts).
    const { clips, readyAtMs } = listen(played.subarray(0, 6 * RATE), mic.subarray(0, 6 * RATE));
    expect(readyAtMs! - 2000).toBeLessThan(900);
    expect(clips).toHaveLength(0);
  });

  // 1.0 and 1.5 s in are gaps of this answer, 1.25 and 1.65 s syllables of it.
  it.each([[11, 1], [11, 1.25], [13, 1.5], [13, 1.65], [14, 1], [14, 1.5]])('a word a third as loud as the answer, in the first answer after a silence (room %i, %f s into it): one clip that holds it', (seed, into) => {
    const { r, played, mic, delayS } = first(seed);
    const at = 2 + into + delayS;
    const word = addSound(r, mic, at, 250, 0.03);
    const { clips } = listen(played, mic);
    expect(clips).toHaveLength(1);
    expect(clips[0]!.atMs).toBeGreaterThan((at + 0.25) * 1000);
    expect(clips[0]!.atMs).toBeLessThan((at + 0.25) * 1000 + 500);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.9);
  });
});
