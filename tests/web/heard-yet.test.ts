/**
 * Whether a running take holds something he said (web/src/voice/heard-yet.ts): what decides that Enter sends his voice and not
 * that it acknowledges. Taken for silence, his words would be lost, so all that is not known to be the room counts as said.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HeardYet, forgetRoomForTest } from '../../web/src/voice/heard-yet';

const QUIET = 0.002, FAN = 0.02, VOICE = 0.2;
/** Samples every 50 ms from `from` to `to`. */
const sound = (h: HeardYet, from: number, to: number, rms: number) => { for (let at = from; at < to; at += 50) h.sample(at, rms); };
afterEach(forgetRoomForTest);

describe('HeardYet', () => {
  it('a quiet room and one key click are nothing said', () => {
    const h = new HeardYet();
    sound(h, 0, 5_000, QUIET);
    h.sample(5_000, 0.3);
    expect(h.heard()).toBe(false);
  });
  it('a voice is said at once, before any preview of it, and stays said', () => {
    const h = new HeardYet();
    sound(h, 0, 400, VOICE);
    expect(h.heard()).toBe(true);
    h.preview(400, true);
    sound(h, 400, 9_000, QUIET);
    expect(h.heard()).toBe(true);
  });
  it('sound with no words in it is the room, in this take and at the start of the next, and a voice over it is heard', () => {
    const h = new HeardYet();
    sound(h, 0, 2_000, FAN);
    expect(h.heard(), 'not known yet').toBe(true);
    h.preview(2_000, false);
    sound(h, 2_000, 4_000, FAN);
    expect(h.heard()).toBe(false);
    const next = new HeardYet();
    sound(next, 0, 1_000, FAN);
    expect(next.heard()).toBe(false);
    sound(next, 1_000, 1_400, VOICE);
    expect(next.heard()).toBe(true);
  });
  it('what he says after the sound a preview was made of is still said when that comes back with no words', () => {
    const h = new HeardYet();
    sound(h, 0, 3_000, QUIET);
    sound(h, 3_000, 3_400, VOICE);
    h.preview(2_700, false);
    expect(h.heard()).toBe(true);
  });
  it('a word the engine missed is no room: a low voice after it is heard', () => {
    const h = new HeardYet();
    sound(h, 0, 2_000, QUIET);
    sound(h, 2_000, 2_400, VOICE);
    h.preview(2_400, false);
    expect(h.heard()).toBe(false);
    sound(h, 2_400, 2_800, 0.04);
    expect(h.heard()).toBe(true);
  });
  it('a take is silent only where no sound of it was loud enough for a voice', () => {
    const h = new HeardYet();
    sound(h, 0, 3_000, QUIET);
    expect(h.silent()).toBe(true);
    sound(h, 3_000, 3_400, VOICE);
    h.preview(3_400, false);
    expect(h.silent(), 'kept, though no words came').toBe(false);
  });
  it('a voice the engine made nothing of never makes the next voice the room', () => {
    const h = new HeardYet();
    sound(h, 0, 2_000, VOICE);
    h.preview(2_000, false);
    sound(h, 2_000, 2_600, VOICE);
    expect(h.heard()).toBe(true);
  });
  it('a short word right after the mic opened is said, though the mic records its first seconds five times too low', () => {
    const h = new HeardYet();
    sound(h, 0, 600, QUIET / 5);
    sound(h, 600, 900, 0.03 / 5);
    expect(h.heard()).toBe(true);
    expect(h.silent(), 'and its recording is kept').toBe(false);
    // The engine heard that much and made no words of it: nothing said, and still kept.
    h.preview(900, false);
    expect(h.heard()).toBe(false);
    expect(h.silent()).toBe(false);
  });
  it('the sound of the room in those seconds is no word, still or with a fan', () => {
    for (const rms of [QUIET, FAN / 5]) {
      const h = new HeardYet();
      for (let at = 0; at < 3_000; at += 50) h.sample(at, rms * (at % 100 ? 1.25 : 0.85));
      expect([h.heard(), h.silent()]).toEqual([false, true]);
    }
  });
});
