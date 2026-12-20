/**
 * The echo bench: how the voice activity rules do on made-up rooms (echo-sim.ts),
 * with no speaker and no mic. It is where the numbers in voice-activity.ts are
 * tuned, and each room's row is a limit: a change that makes the answer interrupt
 * itself more, or hears fewer talk-overs, fails here before anyone has to listen
 * for it.
 *
 * To tune: change the rules, print the table (ECHO_BENCH_PRINT=1), compare, and
 * only then move a limit. A limit moves with the reason in the commit.
 */
import { describe, expect, it } from 'vitest';
import { BARGE_IN_OPTIONS, LISTEN_OPTIONS } from '../../../web/src/voice/voice-activity';
import { HEADER, measure, type Room } from './echo-sim';

const RUNS = 120;
interface Limits {
  /** Of 20 s answers nobody talks over, at most this share is cut by any one of the noises (echo-sim.ts NOISES). */
  noise: number;
  /** Of answers still loading while someone else talks in the room, at most this share is stopped. */
  beforeSound: number;
  /** Of talk-overs in a normal voice, at most this share goes unheard for 2 s. */
  missedNormal: number;
  /** The same in a raised voice. */
  missedRaised: number;
  /** Of raised voices already talking as the answer starts to sound (or from 200 ms in), at most this share goes unheard for 2 s. */
  startMissed: number;
  /** Of answers after the speaker was turned up twice as loud, and of the answer after one three times as loud, at most this share cuts itself. */
  louderCut: number;
}

// Measured on these rules, plus a few points: the made-up rooms are the same on every run.
const ROOMS: Array<[Room, Limits]> = [
  [{ name: 'headphones', gain: 0, delayMs: 0, noise: 0.004 }, { noise: 0.03, beforeSound: 0.02, missedNormal: 0.08, missedRaised: 0.03, startMissed: 0.32, louderCut: 0.02 }],
  [{ name: 'headphones that bleed', gain: 0.05, delayMs: 100, noise: 0.004 }, { noise: 0.03, beforeSound: 0.02, missedNormal: 0.13, missedRaised: 0.03, startMissed: 0.25, louderCut: 0.02 }],
  [{ name: 'a soft speaker', gain: 0.15, delayMs: 100, noise: 0.004 }, { noise: 0.04, beforeSound: 0.02, missedNormal: 0.5, missedRaised: 0.07, startMissed: 0.25, louderCut: 0.04 }],
  [{ name: 'a laptop speaker', gain: 0.3, delayMs: 100, noise: 0.004 }, { noise: 0.08, beforeSound: 0.02, missedNormal: 0.93, missedRaised: 0.37, startMissed: 0.97, louderCut: 0.04 }],
  [{ name: 'a loud speaker', gain: 0.6, delayMs: 100, noise: 0.004 }, { noise: 0.06, beforeSound: 0.02, missedNormal: 1, missedRaised: 0.92, startMissed: 1, louderCut: 1 }],
  [{ name: 'a loud speaker beside the mic', gain: 1, delayMs: 200, noise: 0.004 }, { noise: 0.16, beforeSound: 0.02, missedNormal: 1, missedRaised: 0.88, startMissed: 0.93, louderCut: 1 }],
  [{ name: 'a noisy room', gain: 0.15, delayMs: 100, noise: 0.015 }, { noise: 0.03, beforeSound: 0.02, missedNormal: 0.9, missedRaised: 0.12, startMissed: 0.52, louderCut: 0.02 }],
  [{ name: 'the device voice', gain: 0.15, delayMs: 100, noise: 0.004, blind: true }, { noise: 0.03, beforeSound: 0.02, missedNormal: 1, missedRaised: 0.93, startMissed: 0.93, louderCut: 0.13 }],
];

const RULES = { listen: LISTEN_OPTIONS, bargeIn: BARGE_IN_OPTIONS };

describe('echo bench: the voice activity rules on made-up rooms', () => {
  const measured = ROOMS.map(([room], i) => measure(room, RULES, RUNS, i + 1));

  it.each(ROOMS.map(([room, limits], i) => [room.name, limits, measured[i]!] as const))('%s: the answer does not interrupt itself, and a talk-over is heard', (_name, limits, got) => {
    expect(got.noise, 'answers cut by a noise').toBeLessThanOrEqual(limits.noise);
    expect(got.beforeSound, 'answers stopped before they sound').toBeLessThanOrEqual(limits.beforeSound);
    expect(got.missedNormal, 'normal voice not heard').toBeLessThanOrEqual(limits.missedNormal);
    expect(got.missedRaised, 'raised voice not heard').toBeLessThanOrEqual(limits.missedRaised);
    expect(got.startMissed, 'raised voice at the start of an answer not heard').toBeLessThanOrEqual(limits.startMissed);
    expect(got.louderCut, 'answers cut after the speaker was turned up').toBeLessThanOrEqual(limits.louderCut);
    // The take that follows a talk-over hears the rest of it and ends on the pause after the last word.
    expect(got.takeMissed, 'takes after a talk-over that reported no speech').toBe(0);
    for (const ms of got.ended) expect(ms).toBeLessThanOrEqual(LISTEN_OPTIONS.endSilenceMs + 400); // wall-clock-ok: simulated time, 50 ms a made-up sample; no clock is read
  });

  it('prints the table on request', () => {
    if (!process.env.ECHO_BENCH_PRINT) return;
    process.stdout.write(['', ...HEADER, ...measured.map((m) => m.row), ''].join('\n'));
  });
});
