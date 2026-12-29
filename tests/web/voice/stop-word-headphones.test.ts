/**
 * With headphones nothing of the answer is in the mic, and that is told from the mic staying at the
 * room's level (web/src/voice/echo-subtract.ts `staysAtRoom`), not only from six looks for a delay
 * that find none. The class this guards: clips are cut from the first second of the first answer on
 * with headphones, and a speaker that is heard, however faint or late, is never taken for them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addSound, follows, gauss, listen, RATE, rng, speechLike, throughRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

describe('the first answer after a silence, with headphones: nothing of it is in the mic', () => {
  // Until six looks for a delay had found none (2.1 s) no clip was cut: a lone "Stop." 1 s in was never read (0 of 9 real-page takes, 2026-12-28).
  const first = (seed: number, gain: number, delayMs = 20 + seed * 7, room = 0.0025) => {
    const r = rng(seed);
    const played = new Float32Array(4.5 * RATE);
    played.set(speechLike(r, 2.5, 0.1), 2 * RATE);
    const mic = throughRoom(r, played, delayMs).map((x) => x * gain);
    for (let i = 0; i < mic.length; i++) mic[i] = mic[i]! + gauss(r) * room;
    return { r, played, mic };
  };

  it.each([11, 12, 13])('nobody talks (take %i): clips are cut from its first second on, and there is none', (seed) => {
    const { played, mic } = first(seed, 0);
    const { clips, readyAtMs, lostReady, lags } = listen(played, mic);
    expect(readyAtMs! - 2000).toBeGreaterThan(700);
    expect(readyAtMs! - 2000).toBeLessThan(900);
    expect(lostReady).toBe(false);
    expect(lags).toEqual([]);
    expect(clips).toHaveLength(0);
  });

  it.each([[11, 1], [12, 1.25], [13, 1.5], [14, 1]])('a word (take %i, %f s into it): one clip that holds it', (seed, into) => {
    const { r, played, mic } = first(seed, 0);
    const word = addSound(r, mic, 2 + into, 250, 0.03);
    const { clips } = listen(played, mic);
    expect(clips).toHaveLength(1);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.9);
  });

  // The speaker is heard, loud or faint, soon or about as late as is looked for: its first words must not be cut as clips.
  it.each([45, 560].flatMap((delayMs) => [1, 0.1, 0.05].map((gain) => [delayMs, gain] as const)))('a speaker that is heard (%i ms, %f of its level) is not taken for headphones: clips are cut only once the delay is known', (delayMs, gain) => {
    const { played, mic } = first(21, gain, delayMs, 0.001);
    const { clips, knownAtMs, readyAtMs } = listen(played, mic);
    expect(knownAtMs).not.toBeNull();
    expect(readyAtMs!).toBeGreaterThanOrEqual(knownAtMs!);
    expect(clips).toHaveLength(0);
  });

  it.each([45, 560])('a speaker so faint that the room hides it (%i ms): whatever it is taken for, no clip of it is cut', (delayMs) => {
    const { played, mic } = first(21, 0.02, delayMs, 0.001);
    expect(listen(played, mic).clips).toHaveLength(0);
  });

  it('someone who talks as the answer begins keeps the looks for a delay in charge', () => {
    const { r, played, mic } = first(16, 0);
    addSound(r, mic, 2.3, 400, 0.03);
    const { readyAtMs } = listen(played, mic);
    expect(readyAtMs! - 2000).toBeGreaterThan(1500);
  });
});
