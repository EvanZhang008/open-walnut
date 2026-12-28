/**
 * The delay between playing and hearing moves under the answer (web/src/voice/echo-subtract.ts,
 * through ClipCutter as the worker runs it): a few milliseconds at once, a creep, a jump to another
 * speaker. The cases with a delay that stays are in echo-subtract.test.ts; these are long stretches
 * of sound and have a file of their own for its time.
 *
 * The class this guards: the subtraction never stops listening for a delay it already covers, and
 * goes with one that moves.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { creeping, listen, RATE, rms, rng, speechLike, throughRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

describe('the delay moves under the answer', () => {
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

  // 0.1 ms a second is a hundred parts in a million, what two sound devices' clocks differ by; 0.3 is three times that.
  // (Without the follower the filter alone left 0.17 and 0.23 of the mic at these speeds on simulated rooms. This voice is
  // silent half the time: without the delay going on through its gaps, 0.048 was left at 0.1 ms a second.)
  // How much is left depends on where the delay in use comes to lie between two samples of this made-up room, whose
  // echo is one whole sample: on a whole one 0.02, half way 0.04 to 0.09 (2026-12-28: six seeds at these two speeds
  // and two seeds at four more, alike before and after the room was learned from the kept sound; this seed was on a
  // whole one before and is 0.17 and 0.30 of a sample off now: 0.028 and 0.040). The share counted from the first
  // clips on is larger since clips are cut two seconds sooner: the delay creeps a sample or two before the follower starts.
  // A half-minute stretch through the whole path each, and one more with the delay still that both are held against
  // (a case of its own, so the worker's event loop gets a turn after it): long for a unit test, so each has a minute on a busy machine.
  const leftOf = (played: Float32Array, mic: Float32Array) => {
    const { left, cutter, lostReady } = listen(played, mic);
    return { share: rms(left, 8 * RATE) / rms(mic, 8 * RATE), lagMs: cutter.lagMs ?? 0, lostReady, answerLeft: cutter.answerLeft ?? 1 };
  };
  const creepRoom = () => {
    const r = rng(19);
    const played = speechLike(r, 30, 0.1);
    return { played, still: throughRoom(r, played, 45) };
  };
  it('the same room with the delay still: a tenth or less of the answer is left', () => {
    const { played, still } = creepRoom();
    expect(leftOf(played, still).share).toBeLessThan(0.1);
  }, 60_000);

  it.each([0.1, 0.3])('a delay that creeps %f ms a second (a speaker and a microphone on two clocks) is followed: as little of the answer is left as with the delay still, and it never stops listening', (msPerS) => {
    const { played, still } = creepRoom();
    const moved = leftOf(played, creeping(still, msPerS));
    expect(moved.lostReady).toBe(false);
    expect(moved.share).toBeLessThan(0.05);
    // The delay in use went with it: 30 s later it is 3 ms (or 9 ms) longer.
    expect(Math.abs(moved.lagMs - (45 + 30 * msPerS))).toBeLessThanOrEqual(2);
    // The number the closing log line carries says the same.
    expect(moved.answerLeft).toBeLessThan(0.1);
  }, 60_000);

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
