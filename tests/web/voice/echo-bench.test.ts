/**
 * The echo bench: how the voice activity rules do on made-up rooms (echo-sim.ts),
 * with no speaker and no mic. It is where the numbers in voice-activity.ts are
 * tuned, and each room's row is a limit: a change that makes the answer interrupt
 * itself more, or hears fewer talk-overs, fails here before anyone has to listen
 * for it.
 *
 * To tune: change the rules, print the table (ECHO_BENCH_PRINT=1), compare, and
 * only then move a limit. A limit moves with the reason in the commit.
 *
 * A row's seed is its place in ROOMS: a new room goes at the end, or every row after
 * it gets other numbers.
 *
 * The two rooms of a mic whose browser cancels the output run on the softer options
 * the hook picks for it (`talkOverOptions(true)`), and their noise columns are high on
 * purpose: typing, two coughs, a cleared throat or a laugh stop the voice in every
 * made-up answer, and so does someone else talking before it sounds. That is the
 * price of hearing a voice the cancelling took most of (see
 * cancelled-mic-recordings.test.ts, which these made-up rooms cannot show), and it
 * is paid by the hold: a sound over the answer no longer loses it. The voice stops,
 * the take that follows holds no words, and the answer goes on
 * (conversation-machine.ts). What these two rows hold is the other side: no
 * talk-over is missed.
 */
import { describe, expect, it } from 'vitest';
import { LISTEN_OPTIONS, talkOverOptions } from '../../../web/src/voice/voice-activity';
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
  /** Of raised voices already talking when the answer starts to sound, at most this share goes unheard for 2 s: on a first answer, a later one, the fourth such answer in a row, and after a short phrase over the start of an earlier one. */
  startMissed: number;
  /** The same for a voice that starts 200 ms after the sound: told from the leak only where next to nothing leaks (headphones). */
  insideMissed: number;
  /** Of answers after the room changed in a way the rules allow for, or after a cough right before the sound (echo-sim.ts roomChangeCut), at most this share cuts itself. */
  roomChangeCut: number;
  /** Of the one answer right after a change nobody announced (three times as loud, headphones swapped for this speaker), at most this share cuts itself. */
  untoldChangeCut: number;
}

// Measured on these rules, plus a few points: the made-up rooms are the same on every run.
const ROOMS: Array<[Room, Limits]> = [
  [{ name: 'headphones', gain: 0, delayMs: 0, noise: 0.004 }, { noise: 0.03, beforeSound: 0.02, missedNormal: 0.08, missedRaised: 0.03, startMissed: 0.38, insideMissed: 0.04, roomChangeCut: 0.02, untoldChangeCut: 0.03 }],
  [{ name: 'headphones that bleed', gain: 0.05, delayMs: 100, noise: 0.004 }, { noise: 0.03, beforeSound: 0.02, missedNormal: 0.13, missedRaised: 0.03, startMissed: 0.29, insideMissed: 0.06, roomChangeCut: 0.03, untoldChangeCut: 0.13 }],
  [{ name: 'a soft speaker', gain: 0.15, delayMs: 100, noise: 0.004 }, { noise: 0.04, beforeSound: 0.02, missedNormal: 0.5, missedRaised: 0.07, startMissed: 0.36, insideMissed: 1, roomChangeCut: 0.03, untoldChangeCut: 0.12 }],
  [{ name: 'a laptop speaker', gain: 0.3, delayMs: 100, noise: 0.004 }, { noise: 0.08, beforeSound: 0.02, missedNormal: 0.93, missedRaised: 0.37, startMissed: 0.68, insideMissed: 1, roomChangeCut: 0.03, untoldChangeCut: 0.96 }],
  [{ name: 'a loud speaker', gain: 0.6, delayMs: 100, noise: 0.004 }, { noise: 0.06, beforeSound: 0.02, missedNormal: 1, missedRaised: 0.92, startMissed: 0.97, insideMissed: 1, roomChangeCut: 0.1, untoldChangeCut: 1 }],
  [{ name: 'a loud speaker beside the mic', gain: 1, delayMs: 200, noise: 0.004 }, { noise: 0.16, beforeSound: 0.02, missedNormal: 1, missedRaised: 0.88, startMissed: 0.9, insideMissed: 0.92, roomChangeCut: 1, untoldChangeCut: 1 }],
  [{ name: 'a noisy room', gain: 0.15, delayMs: 100, noise: 0.015 }, { noise: 0.03, beforeSound: 0.02, missedNormal: 0.9, missedRaised: 0.12, startMissed: 0.53, insideMissed: 1, roomChangeCut: 0.02, untoldChangeCut: 0.03 }],
  [{ name: 'the device voice', gain: 0.15, delayMs: 100, noise: 0.004, blind: true }, { noise: 0.03, beforeSound: 0.02, missedNormal: 1, missedRaised: 0.93, startMissed: 0.9, insideMissed: 0.95, roomChangeCut: 0.02, untoldChangeCut: 0.12 }],
  [{ name: 'a cancelled mic, speaker', gain: 0.012, delayMs: 50, noise: 0.001, cancelled: true }, { noise: 1, beforeSound: 1, missedNormal: 0.03, missedRaised: 0.03, startMissed: 0.03, insideMissed: 0.03, roomChangeCut: 0.03, untoldChangeCut: 0.03 }],
  [{ name: 'a cancelled mic, a room that echoes', gain: 0.04, delayMs: 100, noise: 0.002, cancelled: true }, { noise: 1, beforeSound: 1, missedNormal: 0.03, missedRaised: 0.03, startMissed: 0.03, insideMissed: 0.03, roomChangeCut: 0.03, untoldChangeCut: 0.2 }],
];

/** The rules the hook picks for a room: softer ones where the browser cancels the output from the mic. */
const rulesFor = (room: Room) => ({ listen: LISTEN_OPTIONS, bargeIn: talkOverOptions(!!room.cancelled) });

describe('echo bench: the voice activity rules on made-up rooms', () => {
  const measured = ROOMS.map(([room], i) => measure(room, rulesFor(room), RUNS, i + 1));

  it.each(ROOMS.map(([room, limits], i) => [room.name, limits, measured[i]!] as const))('%s: the answer does not interrupt itself, and a talk-over is heard', (_name, limits, got) => {
    expect(got.noise, 'answers cut by a noise').toBeLessThanOrEqual(limits.noise);
    expect(got.beforeSound, 'answers stopped before they sound').toBeLessThanOrEqual(limits.beforeSound);
    expect(got.missedNormal, 'normal voice not heard').toBeLessThanOrEqual(limits.missedNormal);
    expect(got.missedRaised, 'raised voice not heard').toBeLessThanOrEqual(limits.missedRaised);
    expect(got.startMissed, 'raised voice already talking as the answer starts not heard').toBeLessThanOrEqual(limits.startMissed);
    expect(got.insideMissed, 'raised voice from 200 ms into the answer not heard').toBeLessThanOrEqual(limits.insideMissed);
    expect(got.roomChangeCut, 'answers cut after the room changed').toBeLessThanOrEqual(limits.roomChangeCut);
    expect(got.untoldChangeCut, 'answers cut right after an unannounced change').toBeLessThanOrEqual(limits.untoldChangeCut);
    // The take that follows a talk-over hears the rest of it and ends on the pause after the last word.
    expect(got.takeMissed, 'takes after a talk-over that reported no speech').toBe(0);
    for (const ms of got.ended) expect(ms).toBeLessThanOrEqual(LISTEN_OPTIONS.endSilenceMs + 400); // wall-clock-ok: simulated time, 50 ms a made-up sample; no clock is read
  });

  it('prints the table on request', () => {
    if (!process.env.ECHO_BENCH_PRINT) return;
    process.stdout.write(['', ...HEADER, ...measured.map((m) => m.row), ''].join('\n'));
  });
});
