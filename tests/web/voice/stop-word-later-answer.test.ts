/**
 * The answers after the first one of a conversation (web/src/voice/echo-subtract.ts `answerBegins`). Between
 * two answers the delay between playing and hearing can move (the sound path is set up anew, a device's
 * buffer changes): the page says where each answer begins, and the delay in use is checked on the answer's
 * own first sound. The class this guards: a delay that moved between two answers is in use within the new
 * answer's first second, wherever it moved to, and one that did not move keeps its filter; nothing of the
 * answer is cut meanwhile, and what the waiting cue before it sounded like decides nothing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addSound, follows, listen, RATE, rms, rng, speechLike, throughRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

const FIRST = 2 * RATE;
const SECOND = 9.5 * RATE;

/**
 * Two answers of 4 s, the first 2 s in at `delayMs`, the second 9.5 s in at `thenMs`: in the same room when the
 * delay is the same, else each in its own (the path was set up anew). `cue`: the waiting cue sounds for the
 * 1.3 s before the second answer, as the page plays it (waiting-cue.ts ONE_NOTE), heard as the second answer is.
 */
function twoAnswers(seed: number, delayMs: number, thenMs: number, cue = true) {
  const r = rng(seed);
  const one = new Float32Array(SECOND + 4 * RATE);
  const two = new Float32Array(one.length);
  one.set(speechLike(r, 4, 0.1), FIRST);
  two.set(speechLike(r, 4, 0.1), SECOND);
  for (let i = 0, from = SECOND - 1.3 * RATE; cue && i < 1.3 * RATE; i++) {
    const t = i / RATE;
    two[from + i] = 0.02 * (t < 0.3 ? t / 0.3 : Math.exp(-(t - 0.3) / 0.5)) * Math.sin(2 * Math.PI * 329.63 * t);
  }
  const played = one.map((x, i) => x + two[i]!);
  if (thenMs === delayMs) return { r, played, mic: throughRoom(r, played, delayMs) };
  const mic = throughRoom(r, one, delayMs);
  const later = throughRoom(r, two, thenMs);
  for (let i = 0; i < mic.length; i++) mic[i] = mic[i]! + later[i]!;
  return { r, played, mic };
}

/** The clips that came after the second answer began. (A cue heard at a delay that moved is not taken out, and its swell can be cut as a clip: nothing says where a single note is heard.) */
const ofAnswer = <C extends { atMs: number }>(clips: C[]): C[] => clips.filter((c) => c.atMs > SECOND / RATE * 1000);

describe('an answer after the first, over a speaker the mic hears', () => {
  // 10 and 27 ms later are the two moves seen on the real page (2026-12-29), both inside the filter's span; 5 ms
  // sooner and 60 ms later lie outside it.
  it.each([[101, 111], [105, 132], [101, 96], [60, 120], [101, 103]])('the delay moved between the two (%i ms, then %i ms): the new one is in use 0.7 s into the second answer, none of the answer is cut, and a twentieth of it is left a second in', (delayMs, thenMs) => {
    const { played, mic } = twoAnswers(40 + thenMs, delayMs, thenMs);
    const { left, clips, at } = listen(played, mic, undefined, [FIRST, SECOND]);
    expect(at(SECOND - RATE).lagMs).toBe(delayMs);
    expect(at(SECOND + 0.7 * RATE).lagMs).toBe(thenMs);
    expect(at(SECOND + 0.9 * RATE).ready).toBe(true);
    expect(ofAnswer(clips)).toHaveLength(0);
    expect(rms(left, SECOND + RATE, SECOND + 2 * RATE)).toBeLessThan(0.06 * rms(mic, SECOND + RATE, SECOND + 2 * RATE));
  });

  it.each([[101, 111], [105, 132]])('the same move (%i ms, then %i ms) with the page saying nothing of the second answer: the filter keeps its place and learns the room over again, and more of the answer is left a second in', (delayMs, thenMs) => {
    const { played, mic } = twoAnswers(40 + thenMs, delayMs, thenMs);
    const told = listen(played, mic, undefined, [FIRST, SECOND]);
    const untold = listen(played, mic, undefined, [FIRST]);
    expect(untold.at(SECOND + 0.7 * RATE).lagMs).toBe(delayMs);
    const share = (left: Float32Array) => rms(left, SECOND + RATE, SECOND + 2 * RATE) / rms(mic, SECOND + RATE, SECOND + 2 * RATE);
    expect(share(untold.left)).toBeGreaterThan(2 * share(told.left));
  });

  it.each([[45, true], [101, true], [101, false], [200, true]])('the delay did not move (%i ms, the cue before the second answer: %s): the filter is kept, so the answer is taken out from its first sound on, and clips are cut again within 0.6 s', (delayMs, cue) => {
    const { played, mic } = twoAnswers(50 + delayMs, delayMs, delayMs, cue);
    const { left, clips, states: all, at } = listen(played, mic, undefined, [FIRST, SECOND]);
    expect(all.filter((s) => s.at > FIRST + RATE).every((s) => s.lagMs === delayMs)).toBe(true);
    // A filter that started afresh takes nothing out until its delay is found, about half a second in.
    expect(rms(left, SECOND + 0.1 * RATE, SECOND + 0.5 * RATE)).toBeLessThan(0.1 * rms(mic, SECOND + 0.1 * RATE, SECOND + 0.5 * RATE));
    expect(at(SECOND + 0.62 * RATE).ready).toBe(true);
    expect(clips).toHaveLength(0);
  });

  it('a delay longer than the short delays hold (a wireless speaker, 400 ms) is not checked: clips are cut all through the second answer\'s first second', () => {
    const { played, mic } = twoAnswers(77, 400, 400);
    const { states: all, clips } = listen(played, mic, undefined, [FIRST, SECOND]);
    expect(all.filter((s) => s.at > SECOND - RATE && s.at < SECOND + RATE).every((s) => s.ready && s.lagMs === 400)).toBe(true);
    expect(clips).toHaveLength(0);
  });

  // 1.0 s in is a gap of this answer, 1.25 s a syllable of it.
  it.each([[101, 111, 1], [105, 132, 1.25], [101, 101, 1]])('a word a third as loud as the answer (%i ms, then %i ms; %f s into the second answer): one clip that holds it', (delayMs, thenMs, into) => {
    const { r, played, mic } = twoAnswers(40 + thenMs, delayMs, thenMs);
    const wordAt = SECOND / RATE + into + thenMs / 1000;
    const word = addSound(r, mic, wordAt, 250, 0.03);
    const clips = ofAnswer(listen(played, mic, undefined, [FIRST, SECOND]).clips);
    expect(clips).toHaveLength(1);
    expect(clips[0]!.atMs / 1000).toBeGreaterThan(wordAt + 0.25);
    expect(clips[0]!.atMs / 1000).toBeLessThan(wordAt + 0.75);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.9);
  });
});
