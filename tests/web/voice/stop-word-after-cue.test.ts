/**
 * The answer after the waiting cue, over a speaker the mic hears well (web/src/voice/echo-subtract.ts
 * `answerBegins`). The cue is one soft steady note: like itself every period of the note, so the place where
 * the mic follows it best is one of many as good, and a filter that learned from it knows that one note.
 * The class this guards: what the cue taught the stop word's listener (a delay and the filter there, that
 * the mic does not hear the speaker, that clips may be cut) is not kept for the first answer after it, which
 * is learned as after a silence; and it is the page that says where an answer begins, not how loud it is.
 * (The answers after the first: stop-word-later-answer.test.ts.)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addSound, follows, gauss, listen, RATE, rms, rng, speechLike, throughRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

/**
 * The cue as the page plays it where the browser cancels its sound (waiting-cue.ts ONE_NOTE: an E4 up to 0.02
 * in 0.3 s, then falling), 2 s into the stream, and the answer `afterS` later (the cue ends there, as the page
 * ends it). `gain`: how much of the speaker the mic hears; `room`: the room's own noise.
 */
function cued(seed: number, delayMs: number, afterS: number, { gain = 1, room = 0.0005, cueLevel = 0.02, answerS = 4, talkOver = 0 } = {}) {
  const r = rng(seed);
  const cueAt = 2 * RATE;
  const answerAt = Math.round(cueAt + afterS * RATE);
  const played = new Float32Array(answerAt + answerS * RATE);
  played.set(speechLike(r, answerS, 0.1), answerAt);
  for (let i = 0; i < 2.8 * RATE && cueAt + i < answerAt; i++) {
    const t = i / RATE;
    played[cueAt + i] = cueLevel * (t < 0.3 ? t / 0.3 : Math.exp(-(t - 0.3) / 0.5)) * Math.sin(2 * Math.PI * 329.63 * t);
  }
  const mic = throughRoom(r, played, delayMs).map((x) => x * gain);
  for (let i = 0; i < mic.length; i++) mic[i] = mic[i]! + gauss(r) * room;
  // Someone talks while the cue sounds, and is done before the answer.
  if (talkOver > 0) mic.set(speechLike(r, afterS - 0.2, talkOver).map((x, i) => x + mic[cueAt + i]!), cueAt);
  return { r, played, mic, answerAt };
}

/** The whole path in the worker's chunks; `answerAt`: the sample the answer begins at, which the page tells the listener (null: it is not told). */
const heard = (played: Float32Array, mic: Float32Array, answerAt: number | null) => listen(played, mic, undefined, answerAt === null ? [] : [answerAt]);

// 1.3 s is the real page's take (the cue a second before the answer is handed over, its sound a little later),
// 4 s a longer wait: the cue is over and a silence has passed.
const TAKES = [[45, 1.3], [101, 1.3], [101, 4], [200, 4]] as const;

describe('the answer after the waiting cue, over a speaker the mic hears well', () => {
  it.each(TAKES)('nobody talks (%i ms, the answer %f s after the cue began): the delay in use is the answer\'s own within 0.7 s, no clip is cut, and a twentieth of it is left', (delayMs, afterS) => {
    const { played, mic, answerAt } = cued(60 + delayMs, delayMs, afterS);
    const { left, clips, at } = heard(played, mic, answerAt);
    expect(at(answerAt + 0.7 * RATE).lagMs).toBe(delayMs);
    expect(at(answerAt + 0.9 * RATE).ready).toBe(true);
    expect(clips).toHaveLength(0);
    expect(rms(left, answerAt + RATE, answerAt + 2 * RATE)).toBeLessThan(0.06 * rms(mic, answerAt + RATE, answerAt + 2 * RATE));
    expect(rms(left, answerAt + 2 * RATE, answerAt + 3.5 * RATE)).toBeLessThan(0.03 * rms(mic, answerAt + 2 * RATE, answerAt + 3.5 * RATE));
  });

  // An answer that comes while the cue is under a second old meets nothing the cue taught (a delay needs more of it).
  it('nobody talks, the answer 0.45 s after the cue began: the delay in use is the answer\'s own within 1.3 s, and no clip is cut', () => {
    const { played, mic, answerAt } = cued(161, 101, 0.45);
    const { clips, states, at } = heard(played, mic, answerAt);
    expect(states.every((s) => s.lagMs === null || s.lagMs === 101)).toBe(true);
    expect(at(answerAt + 1.3 * RATE).lagMs).toBe(101);
    expect(clips).toHaveLength(0);
  });

  // 1.0 s in is a gap of this answer, 1.25 s a syllable of it.
  it.each([[45, 1.3, 1], [101, 1.3, 1.25], [200, 4, 1.25]])('a word a third as loud as the answer (%i ms, the answer %f s after the cue began, %f s into it): one clip that holds it', (delayMs, afterS, into) => {
    const { r, played, mic, answerAt } = cued(60 + delayMs, delayMs, afterS);
    const wordAt = answerAt / RATE + into + delayMs / 1000;
    const word = addSound(r, mic, wordAt, 250, 0.03);
    const { clips } = heard(played, mic, answerAt);
    expect(clips).toHaveLength(1);
    expect(clips[0]!.atMs / 1000).toBeGreaterThan(wordAt + 0.25);
    expect(clips[0]!.atMs / 1000).toBeLessThan(wordAt + 0.75);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.9);
  });
});

describe('what the cue taught is not kept for the first answer after it', () => {
  // Each line is one thing the listener can hold when the answer begins, and a take in which the cue teaches it:
  // the seed, the delay, how long after the cue began the answer comes, and the room.
  const TAUGHT = [
    ['a delay and the filter there (the mic hears the cue well)', 71, 101, 1.6, {}, (s: { lagMs: number | null }) => s.lagMs !== null],
    ['a delay and the filter there (the mic hears the cue well)', 71, 101, 4, {}, (s: { lagMs: number | null }) => s.lagMs !== null],
    ['that the mic does not hear the speaker, by its level (the room hides the cue)', 31, 45, 1.6, { gain: 0.05 }, (s: { lagMs: number | null; ready: boolean }) => s.ready && s.lagMs === null],
    ['that the mic does not hear the speaker, by looks that found no delay (someone talked over a louder cue)', 71, 101, 3, { cueLevel: 0.045, talkOver: 0.05 }, (s: { lagMs: number | null; ready: boolean }) => s.ready && s.lagMs === null],
  ] as const;

  it.each(TAUGHT)('%s (take %i, %i ms, the answer %f s after the cue began): a quarter second into the answer nothing is held, and clips wait for the answer\'s own delay', (_what, seed, delayMs, afterS, room, holds) => {
    const { played, mic, answerAt } = cued(seed, delayMs, afterS, room);
    const { states, clips, at } = heard(played, mic, answerAt);
    // The cue did teach it: else this take tests nothing.
    expect(states.some((s) => s.at < answerAt && holds(s))).toBe(true);
    const early = at(answerAt + 0.25 * RATE);
    expect(early.lagMs).toBeNull();
    expect(early.ready).toBe(false);
    // From there on clips are cut only with the answer's own delay in use.
    for (const s of states) if (s.at > answerAt + 0.25 * RATE && s.ready) expect(s.lagMs).toBe(delayMs);
    expect(at(answerAt + 1.2 * RATE).ready).toBe(true);
    // (Someone who talked over the cue may have been cut before it: none of the answer is.)
    expect(clips.filter((c) => c.atMs > answerAt / RATE * 1000)).toHaveLength(0);
  });

  // How loud a sound is says nothing of where an answer begins: an answer that grows much louder as it goes, and
  // one the page did not tell of at all, keep the delay they were learned with.
  it.each([[2.5, 0.2, true], [1.5, 0.5, true], [6, 0.5, true], [6, 1.5, true], [6, 1.5, false]])('an answer that grows louder as it goes (%f times after %f s; the page told of it: %s) is one sound: its delay is kept', (louder, afterS, told) => {
    const r = rng(81);
    const lead = 2 * RATE;
    const played = new Float32Array(lead + 4 * RATE);
    const speech = speechLike(r, 4, 0.06);
    for (let i = 0; i < speech.length; i++) played[lead + i] = speech[i]! * (i < afterS * RATE ? 1 : louder);
    const mic = throughRoom(r, played, 101);
    const { states } = heard(played, mic, told ? lead : null);
    const known = states.findIndex((s) => s.lagMs !== null);
    expect(known).toBeGreaterThan(-1);
    expect(states[known]!.at - lead).toBeLessThan(0.7 * RATE); // wall-clock-ok: places in the made-up sound, counted in its samples; no clock is read
    expect(states.slice(known).every((s) => s.lagMs === 101)).toBe(true);
  });

  it('with the page saying nothing, the cue and the answer are one sound to the looks: what the cue taught is still held a quarter second into the answer', () => {
    const { played, mic, answerAt } = cued(71, 101, 1.6);
    const { at } = heard(played, mic, null);
    expect(at(answerAt + 0.25 * RATE).lagMs).not.toBeNull();
  });
});
