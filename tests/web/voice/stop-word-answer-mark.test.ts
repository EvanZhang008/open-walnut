/**
 * The page's mark of where the speaker starts to sound (web/src/voice/echo-delay.ts ANSWER_WAIT) is where its audio
 * source starts, and a speech file begins with silence (0.18 s to its first sound, the median of a kept set of 79
 * files, 0.2 s at most). The class this guards: the answer begins at its first sound after the mark, wherever in the
 * wait that is, so the looks that follow judge the answer and never the silence or the cue before it; and a mark that
 * came late, twice, or for a sound that never played decides nothing wrong.
 * (A mark right at the sound: stop-word-after-cue.test.ts and stop-word-later-answer.test.ts. What the check of a
 * later answer costs, and a check that cannot settle: stop-word-answer-check.test.ts.)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { answerAfterMark, FIRST_SOUND as FIRST, leftShare, listen, RATE, SECOND_SOUND as SECOND, twoMarkedAnswers } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

const CHUNK = 683;
/** The clips that came after the second answer's sound began. */
const ofAnswer = <C extends { atMs: number }>(clips: C[]): C[] => clips.filter((c) => c.atMs > SECOND / RATE * 1000);

describe('the first answer, its file beginning with silence', () => {
  it.each([[0.18, 0.02], [0.3, 0.02], [0.3, 0.045]])('%f s of silence after the mark, the cue (up to %f) ended half a second before it: nothing is held until the sound, the answer\'s own delay is in use 0.7 s into it, and no clip is cut', (headS, cueLevel) => {
    const { played, mic, mark, sound } = answerAfterMark(71, 101, { headS, cueLevel });
    const { left, clips, states, at } = listen(played, mic, undefined, [mark]);
    // The cue did teach a delay: else this take tests nothing.
    expect(states.some((s) => s.at < mark && s.lagMs !== null)).toBe(true);
    expect(states.filter((s) => s.at > mark + CHUNK && s.at <= sound).every((s) => s.lagMs === null && !s.ready)).toBe(true);
    expect(at(sound + 0.7 * RATE).lagMs).toBe(101);
    expect(at(sound + 0.9 * RATE).ready).toBe(true);
    expect(clips).toHaveLength(0);
    expect(leftShare(left, mic, sound + RATE, sound + 2 * RATE)).toBeLessThan(0.06);
  });

  it('the mark came 0.3 s after the sound began: the delay is looked for from the mark, and is the answer\'s own 0.7 s after it', () => {
    const { played, mic, mark } = answerAfterMark(71, 101, { headS: -0.3 });
    const { clips, at } = listen(played, mic, undefined, [mark]);
    expect(at(mark + 0.7 * RATE).lagMs).toBe(101);
    expect(at(mark + 0.9 * RATE).ready).toBe(true);
    expect(clips).toHaveLength(0);
  });

  it('a file whose silence outlasts the wait (0.8 s): the mark is void, the sound is one after a silence, and its delay is in use 0.7 s in', () => {
    const { played, mic, mark, sound } = answerAfterMark(71, 101, { headS: 0.8 });
    const { clips, at } = listen(played, mic, undefined, [mark]);
    expect(at(sound + 0.7 * RATE).lagMs).toBe(101);
    expect(clips).toHaveLength(0);
  });

  it('a mark no sound followed (a piece cut before it sounded), then the cue and the answer: the answer is still the first, and nothing the cue taught is held a quarter second into it', () => {
    const { played, mic, mark, sound } = answerAfterMark(71, 101, { cueS: 1.6, gapS: 0.3, headS: 0.18 });
    const { clips, states, at } = listen(played, mic, undefined, [0.5 * RATE, mark]);
    // The cue did teach a delay: else this take tests nothing.
    expect(states.some((s) => s.at < mark && s.lagMs !== null)).toBe(true);
    expect(at(sound + 0.25 * RATE).lagMs).toBeNull();
    expect(at(sound + 0.7 * RATE).lagMs).toBe(101);
    expect(clips.filter((c) => c.atMs > sound / RATE * 1000)).toHaveLength(0);
  });
});

describe('a later answer, its file beginning with silence', () => {
  // 17 ms later is inside the filter's span, as the moves seen on the real page are; 5 ms sooner is outside it.
  // (Moves of 10 and 27 ms with the mark at the sound: stop-word-later-answer.test.ts.)
  it.each([[101, 118, 0.3], [101, 118, 0.18], [101, 96, 0.3]])('the delay moved (%i ms, then %i ms), %f s of silence after the mark: the new delay is in use 0.7 s into the sound, none of the answer is cut, and a twentieth of it is left a second in', (delayMs, thenMs, headS) => {
    const { played, mic, mark } = twoMarkedAnswers(40 + thenMs, delayMs, thenMs, headS);
    const { left, clips, at } = listen(played, mic, undefined, [FIRST, mark]);
    expect(at(SECOND - RATE).lagMs).toBe(delayMs);
    expect(at(SECOND + 0.7 * RATE).lagMs).toBe(thenMs);
    expect(at(SECOND + 0.9 * RATE).ready).toBe(true);
    expect(ofAnswer(clips)).toHaveLength(0);
    expect(leftShare(left, mic, SECOND + RATE, SECOND + 2 * RATE)).toBeLessThan(0.06);
  });

  it.each([[0.18], [0.3]])('the delay did not move, %f s of silence after the mark: the filter is kept and clips are cut through the silence, none of the answer is cut, and the check is over within 0.62 s of sound', (headS) => {
    const { played, mic, mark } = twoMarkedAnswers(151, 101, 101, headS);
    const { left, clips, states, at } = listen(played, mic, undefined, [FIRST, mark]);
    expect(states.filter((s) => s.at > FIRST + RATE).every((s) => s.lagMs === 101)).toBe(true);
    expect(states.filter((s) => s.at > mark && s.at <= SECOND).every((s) => s.ready)).toBe(true);
    // The check runs on the sound: nothing is handed on in its first third of a second.
    expect(states.filter((s) => s.at > SECOND + CHUNK && s.at <= SECOND + 0.35 * RATE).every((s) => !s.ready)).toBe(true);
    expect(at(SECOND + 0.62 * RATE).ready).toBe(true);
    // A filter that started afresh takes nothing out until its delay is found, about half a second in.
    expect(leftShare(left, mic, SECOND + 0.1 * RATE, SECOND + 0.5 * RATE)).toBeLessThan(0.1);
    expect(clips).toHaveLength(0);
  });

  // (0.3 s into this answer nothing sounds: the answer begins for the listener at its next sound, 0.4 s in.)
  it('the mark came 0.3 s after the sound began: the moved delay is in use 0.8 s after the mark, and none of the answer is cut', () => {
    const { played, mic } = twoMarkedAnswers(158, 101, 118, 0.18);
    const late = SECOND + 0.3 * RATE;
    const { left, clips, at } = listen(played, mic, undefined, [FIRST, late]);
    expect(at(late + 0.8 * RATE).lagMs).toBe(118);
    expect(ofAnswer(clips)).toHaveLength(0);
    expect(leftShare(left, mic, SECOND + 1.5 * RATE, SECOND + 2.5 * RATE)).toBeLessThan(0.06);
  });

  it.each([[0.05], [1.18]])('the same sound told twice (the second mark %f s after the first): the moved delay is found once and kept, and none of the answer is cut', (againS) => {
    const { played, mic, mark } = twoMarkedAnswers(158, 101, 118, 0.18);
    const again = mark + againS * RATE;
    const { left, clips, states, at } = listen(played, mic, undefined, [FIRST, mark, again]);
    expect(at(SECOND + 0.7 * RATE).lagMs).toBe(118);
    expect(states.filter((s) => s.at > SECOND + 0.7 * RATE).every((s) => s.lagMs === 118)).toBe(true);
    expect(at(Math.max(SECOND + 0.9 * RATE, again + 0.7 * RATE)).ready).toBe(true);
    expect(ofAnswer(clips)).toHaveLength(0);
    expect(leftShare(left, mic, SECOND + 2 * RATE, SECOND + 3 * RATE)).toBeLessThan(0.06);
  });
});
