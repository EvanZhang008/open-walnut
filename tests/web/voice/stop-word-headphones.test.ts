/**
 * With headphones nothing of the answer is in the mic, and that is told from the mic staying at the
 * room's level (web/src/voice/echo-delay.ts `staysAtRoom`), not only from six looks for a delay
 * that find none. The class this guards: clips are cut from the first second of the first answer on
 * with headphones, after the waiting cue too, and a speaker whose sound stands out of the room within the
 * 600 ms looked through is not taken for them, nor for them on the word of a softer sound before.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ClipCutter } from '../../../web/src/voice/stop-word.js';
import { addSound, follows, gauss, listen, RATE, rng, speechLike, tellAnswers, throughRoom } from './stop-word-room';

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

  // The speaker is heard, loud or faint, late enough that the verdict is asked for before the delay is known.
  it.each([300, 560].flatMap((delayMs) => [1, 0.1, 0.05].map((gain) => [delayMs, gain] as const)))('a speaker that is heard (%i ms, %f of its level) is not taken for headphones: clips are cut only once the delay is known', (delayMs, gain) => {
    const { played, mic } = first(21, gain, delayMs, 0.001);
    const { clips, knownAtMs, readyAtMs } = listen(played, mic);
    expect(knownAtMs).not.toBeNull();
    expect(readyAtMs!).toBeGreaterThanOrEqual(knownAtMs!);
    expect(clips).toHaveLength(0);
  });

  it('someone who talks as the answer begins keeps the looks for a delay in charge', () => {
    const { r, played, mic } = first(16, 0);
    addSound(r, mic, 2.3, 400, 0.03);
    const { readyAtMs } = listen(played, mic);
    expect(readyAtMs! - 2000).toBeGreaterThan(1500);
  });

  it('a microphone that gives nothing says nothing', () => {
    const { played } = first(11, 0);
    expect(listen(played, new Float32Array(played.length)).readyAtMs).toBeNull();
  });

  it('taken for headphones, then the speaker is heard (they came off): the delay is found and the answer is taken out', () => {
    const { played, mic } = first(17, 0);
    const heard = throughRoom(rng(17), played, 120);
    for (let i = 3.2 * RATE; i < mic.length; i++) mic[i] = mic[i]! + heard[i]!;
    const { cutter, readyAtMs, knownAtMs } = listen(played, mic);
    expect(readyAtMs! - 2000).toBeLessThan(900);
    expect(knownAtMs! - 3200).toBeGreaterThan(0);
    expect(cutter.ready).toBe(true);
  });
});

describe('an answer that begins soon after the waiting cue', () => {
  /** `cueLevel`: the note's peak (waiting-cue.ts: 0.02 where the browser cancels the output, 0.045 where it does not). The answer begins `afterS` after it. */
  const cued = (seed: number, gain: number, delayMs: number, room: number, cueLevel: number, afterS: number, softS = 0) => {
    const r = rng(seed);
    const cueAt = 2 * RATE;
    const answerAt = cueAt + afterS * RATE;
    const played = new Float32Array(answerAt + 2.5 * RATE);
    const speech = speechLike(r, 2.5, 0.1);
    for (let i = 0; i < speech.length; i++) played[answerAt + i] = speech[i]! * (i < softS * RATE ? 0.15 : 1);
    // One soft E4: up in 0.3 s, then falling. It is over, or fades at once, where the answer begins.
    for (let i = 0; cueLevel > 0 && i < 2.8 * RATE && cueAt + i < answerAt; i++) {
      const t = i / RATE;
      played[cueAt + i] = cueLevel * (t < 0.3 ? t / 0.3 : Math.exp(-(t - 0.3) / 0.5)) * Math.sin(2 * Math.PI * 329.63 * t);
    }
    const mic = throughRoom(r, played, delayMs).map((x) => x * gain);
    for (let i = 0; i < mic.length; i++) mic[i] = mic[i]! + gauss(r) * room;
    return { r, played, mic, answerS: answerAt / RATE };
  };
  /** Clips are cut with no delay known: at any moment of the cue, and at any from 0.15 s into the answer on (its first loud stretch has played by then). */
  const unlearned = (played: Float32Array, mic: Float32Array, answerS: number, beginsS = answerS) => {
    const cutter = new ClipCutter(RATE);
    const at = { cue: false, answer: false, clips: 0 };
    for (let i = 0; i + 683 <= mic.length; i += 683) {
      tellAnswers(cutter, [beginsS * RATE], i, 683);
      if (cutter.push(mic.subarray(i, i + 683), played.subarray(i, i + 683))) at.clips++;
      const s = (i + 683) / RATE;
      if (!cutter.ready || cutter.lagMs !== null) continue;
      if (s < answerS) at.cue = true;
      else if (s > answerS + 0.15) at.answer = true;
    }
    return { ...at, lagMs: cutter.lagMs };
  };

  // The room hides the soft note's echo, not the answer's. (Before the verdict was tied to how loud a sound it was
  // judged on, the answer was listened to with nothing taken out of it for its first second.)
  it.each([45, 300, 560].flatMap((delayMs) => [0.9, 1.6, 2.2].map((afterS) => [delayMs, afterS] as const)))('over a speaker (%i ms, %f s after the cue began): what the cue said is taken back, and nothing is cut before the delay is known', (delayMs, afterS) => {
    const { played, mic, answerS } = cued(31, 0.05, delayMs, 0.0005, 0.02, afterS);
    const heard = unlearned(played, mic, answerS);
    expect(heard.cue).toBe(true);
    expect(heard.answer).toBe(false);
    expect(heard.lagMs).not.toBeNull();
    expect(heard.clips).toBe(0);
  });

  it.each([45, 560])('over a speaker (%i ms), the answer itself begins softly: the same', (delayMs) => {
    const { played, mic, answerS } = cued(33, 0.05, delayMs, 0.0005, 0, 0, 0.8);
    const heard = unlearned(played, mic, answerS + 0.8, answerS);
    expect(heard.answer).toBe(false);
    expect(heard.clips).toBe(0);
  });

  it.each([[0.02, 0.0005], [0.02, 0.0025], [0.045, 0.0025]])('with headphones (the cue at %f, the room at %f): a word 1 s into the answer is one clip', (cueLevel, room) => {
    const { r, played, mic, answerS } = cued(32, 0, 45, room, cueLevel, 1.6);
    const word = addSound(r, mic, answerS + 1, 250, 0.03);
    const { clips } = listen(played, mic, undefined, [answerS * RATE]);
    expect(clips).toHaveLength(1);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.9);
  });
});
