/**
 * A room that rings on for a third of a second and more, far longer than the subtraction's filter:
 * its tail is left in every pause of the answer, and the finder expects it there (TAIL_LEAK).
 * The class this guards: that rule, and the floor under what the echo leaves, cost no quiet word
 * said well into an answer, in the room they were made for. (A file of its own for its time: each
 * case is twelve seconds of sound through the whole path.)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SOUND_VIEWS, soundOnly } from '../../../web/src/voice/stop-word.js';
import { addSound, follows, listen, RATE, rms, rng, speechLike, throughRingingRoom } from './stop-word-room';

// These cases run seconds of sound through the filter and are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

describe('a quiet word well into an answer, in a room that rings on', () => {
  // Takes 2 and 13 were cut before the finder expected the room's tail (2026-12-28), take 7 was not.
  it.each([2, 7, 13])('a word a third as loud as the answer is one clip that holds it, and the reader\'s first cut of it holds little else (take %i)', (take) => {
    const r = rng(7000 + take);
    const played = speechLike(r, 12, 0.1);
    const mic = throughRingingRoom(r, played, 20 + r() * 60, 0.35 + r() * 0.2, 15);
    const at = 6 + r() * 4;
    const word = addSound(r, mic, at, 250, 0.33 * rms(mic));
    const { clips } = listen(played, mic);
    expect(clips).toHaveLength(1);
    expect(clips[0]!.atMs).toBeGreaterThan((at + 0.25) * 1000);
    expect(clips[0]!.atMs).toBeLessThan((at + 0.25) * 1000 + 500);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.85);
    // The cut the engine reads first: the word's quarter second, what is kept around a sound (150 ms each side, in 0.3 s of silence), and under 200 ms more.
    expect(soundOnly(clips[0]!.clip, SOUND_VIEWS[0]!).length / RATE - 0.6).toBeLessThan(0.25 + 0.3 + 0.2);
  });
});
