/**
 * What the check of the echo's delay on a later answer costs (web/src/voice/echo-delay.ts ANSWER_CHECK), and a check
 * that cannot settle. The class this guards: where the delay did not move, the check loses nothing against no check
 * at all (a clip cut meanwhile waits and is handed on, the room's tail is not forgotten); where it moved, nothing cut
 * with the old filter is handed on; and where the looks cannot name a place (someone talks over the answer's first
 * sound), the answer is not listened to while much of it is left, and the room is learned afresh.
 * (Where the answer begins for the check: stop-word-answer-mark.test.ts.)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addSound, FIRST_SOUND as FIRST, follows, leftShare, listen, RATE, SECOND_SOUND as SECOND, twoMarkedAnswers } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

/** The clips that came after the second answer's sound began, by when they came (ms into it). */
const ofAnswer = (clips: { atMs: number }[]): number[] => clips.filter((c) => c.atMs > SECOND / RATE * 1000).map((c) => Math.round(c.atMs - SECOND / RATE * 1000));

describe('a later answer whose delay did not move: the check costs nothing', () => {
  it('a word 0.15 s into it gets the clip it gets with no check, as soon, and the clip holds it', () => {
    const { r, played, mic, mark } = twoMarkedAnswers(151, 101, 101, 0.18);
    const word = addSound(r, mic, SECOND / RATE + 0.15 + 0.101, 250, 0.03);
    const told = listen(played, mic, undefined, [FIRST, mark]);
    const untold = listen(played, mic, undefined, [FIRST]);
    expect(ofAnswer(told.clips)).toHaveLength(1);
    expect(ofAnswer(told.clips)).toEqual(ofAnswer(untold.clips));
    expect(follows(told.clips.at(-1)!.clip, word)).toBeGreaterThan(0.9);
  });

  it('someone three times as loud as the answer over its first second: the delay is kept, and their clip comes as with no check', () => {
    const { r, played, mic, mark } = twoMarkedAnswers(163, 101, 101, 0.18);
    addSound(r, mic, SECOND / RATE + 0.05, 1000, 0.3);
    const told = listen(played, mic, undefined, [FIRST, mark]);
    const untold = listen(played, mic, undefined, [FIRST]);
    expect(told.states.filter((s) => s.at > FIRST + RATE).every((s) => s.lagMs === 101)).toBe(true);
    expect(ofAnswer(told.clips)).toHaveLength(1);
    expect(ofAnswer(told.clips)).toEqual(ofAnswer(untold.clips));
  });

  // The check ends about 0.4 s into the sound, in the pause after this voice's first syllable, with the room still ringing.
  it.each([[0.6, 15, 202], [0.8, 15, 204]])('in a room that rings on (60 dB in %f s, %i dB under the direct sound; take %i), the room\'s tail in the pause where the check ends is not cut as a clip', (rt60, drr, seed) => {
    const { played, mic, mark } = twoMarkedAnswers(seed, 101, 101, 0.18, [rt60, drr]);
    const { clips, lags } = listen(played, mic, undefined, [FIRST, mark]);
    expect(lags).toEqual([101]);
    expect(ofAnswer(clips).filter((ms) => ms < 2000)).toHaveLength(0);
  });
});

describe('a later answer whose delay moved', () => {
  it('a short sound in its first tenth of a second: what was cut of it with the old filter is dropped, and none of the answer is cut', () => {
    const { r, played, mic, mark } = twoMarkedAnswers(158, 101, 118, 0.18);
    addSound(r, mic, SECOND / RATE + 0.02 + 0.118, 80, 0.03);
    const { clips, at } = listen(played, mic, undefined, [FIRST, mark]);
    expect(at(SECOND + 0.7 * RATE).lagMs).toBe(118);
    expect(ofAnswer(clips)).toHaveLength(0);
  });

  // Someone talking over the answer's first sound: the mic follows the played sound too little for the looks to name a place twice.
  it.each([[111, 400, 0.15], [118, 300, 0.2]])('to %i ms, with someone talking over its first %i ms (%f against the answer\'s 0.1): the check does not settle, nothing is cut while much of the answer is left, and the room is learned afresh', (thenMs, talkMs, level) => {
    const { r, played, mic, mark } = twoMarkedAnswers(thenMs === 111 ? 171 : 172, 101, thenMs, 0.18);
    addSound(r, mic, SECOND / RATE + 0.05, talkMs, level);
    const told = listen(played, mic, undefined, [FIRST, mark]);
    const untold = listen(played, mic, undefined, [FIRST]);
    expect(told.at(SECOND + 0.9 * RATE).ready).toBe(false);
    // From where what is left is listened to again, the answer has fallen in it (to a tenth of its power, 0.32 of its level: READY_LEFT).
    const again = told.states.find((s) => s.at > SECOND + RATE && s.ready);
    expect(again).toBeDefined();
    expect(leftShare(told.left, mic, again!.at, again!.at + RATE)).toBeLessThan(0.32); // wall-clock-ok: places in the made-up sound, counted in its samples; no clock is read
    expect(ofAnswer(told.clips)).toHaveLength(0);
    expect(leftShare(told.left, mic, SECOND + 2 * RATE, SECOND + 3 * RATE)).toBeLessThan(0.05);
    // With the page saying nothing of this answer the filter keeps its place and its taps: the answer's own words are cut as clips.
    expect(ofAnswer(untold.clips).length).toBeGreaterThan(4);
    expect(leftShare(untold.left, mic, SECOND + 2 * RATE, SECOND + 3 * RATE)).toBeGreaterThan(0.3);
  });
});
