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
import { median, simulate, type Room, type RoomResult } from './echo-sim';

const RUNS = 120;
/** The person's voice at the mic: soft or far, normal, raised. */
const NORMAL = 0.06;
const RAISED = 0.12;

interface Limits {
  /** Of 20 s answers nobody talks over, at most this share is cut by itself (clicks and a cough included). */
  selfInterrupted: number;
  /** The same while the person types. */
  typing: number;
  /** Of talk-overs in a normal voice, at most this share goes unheard for 2 s. */
  missedNormal: number;
  /** The same in a raised voice. */
  missedRaised: number;
}

// Measured on these rules, plus a few points: the made-up rooms are the same on every run.
const ROOMS: Array<[Room, Limits]> = [
  [{ name: 'headphones', gain: 0, delayMs: 0, noise: 0.004 }, { selfInterrupted: 0.01, typing: 0.06, missedNormal: 0.08, missedRaised: 0.03 }],
  [{ name: 'headphones that bleed', gain: 0.05, delayMs: 100, noise: 0.004 }, { selfInterrupted: 0.01, typing: 0.06, missedNormal: 0.08, missedRaised: 0.03 }],
  [{ name: 'a soft speaker', gain: 0.15, delayMs: 100, noise: 0.004 }, { selfInterrupted: 0.02, typing: 0.06, missedNormal: 0.4, missedRaised: 0.05 }],
  [{ name: 'a laptop speaker', gain: 0.3, delayMs: 100, noise: 0.004 }, { selfInterrupted: 0.04, typing: 0.06, missedNormal: 0.85, missedRaised: 0.3 }],
  [{ name: 'a loud speaker', gain: 0.6, delayMs: 100, noise: 0.004 }, { selfInterrupted: 0.1, typing: 0.12, missedNormal: 1, missedRaised: 0.8 }],
  [{ name: 'a loud speaker beside the mic', gain: 1, delayMs: 200, noise: 0.004 }, { selfInterrupted: 0.18, typing: 0.2, missedNormal: 1, missedRaised: 0.9 }],
  [{ name: 'a noisy room', gain: 0.15, delayMs: 100, noise: 0.015 }, { selfInterrupted: 0.02, typing: 0.05, missedNormal: 0.8, missedRaised: 0.12 }],
  [{ name: 'the device voice', gain: 0.15, delayMs: 100, noise: 0.004, blind: true }, { selfInterrupted: 0.02, typing: 0.05, missedNormal: 1, missedRaised: 0.55 }],
];

const RULES = { listen: LISTEN_OPTIONS, bargeIn: BARGE_IN_OPTIONS };
const share = (n: number, r: RoomResult) => n / r.runs;
const pct = (x: number) => `${Math.round(x * 100)}%`;

describe('echo bench: the voice activity rules on made-up rooms', () => {
  const rows: string[] = [];

  it.each(ROOMS)('$name: the answer does not interrupt itself, and a talk-over is heard', (room, limits) => {
    const seed = ROOMS.findIndex(([r]) => r === room) + 1;
    const normal = simulate(room, NORMAL, RULES, RUNS, seed * 10 + 1);
    const raised = simulate(room, RAISED, RULES, RUNS, seed * 10 + 2);
    const self = Math.max(share(normal.selfInterrupted, normal), share(raised.selfInterrupted, raised));
    const typing = Math.max(share(normal.interruptedByTyping, normal), share(raised.interruptedByTyping, raised));
    rows.push(`| ${room.name} | ${pct(self)} | ${pct(typing)} | ${pct(share(normal.missed, normal))} | ${pct(share(raised.missed, raised))} | ${median(normal.heardAfterMs) ?? '-'} | ${median(raised.heardAfterMs) ?? '-'} | ${median([...normal.endedAfterMs, ...raised.endedAfterMs]) ?? '-'} |`);
    expect(self, 'answers cut by themselves').toBeLessThanOrEqual(limits.selfInterrupted);
    expect(typing, 'answers cut by typing').toBeLessThanOrEqual(limits.typing);
    expect(share(normal.missed, normal), 'normal voice not heard').toBeLessThanOrEqual(limits.missedNormal);
    expect(share(raised.missed, raised), 'raised voice not heard').toBeLessThanOrEqual(limits.missedRaised);
    // The take that follows a talk-over hears the rest of it and ends on the pause after the last word.
    expect(normal.takeMissed + raised.takeMissed, 'takes after a talk-over that reported no speech').toBe(0);
    for (const ms of [...normal.endedAfterMs, ...raised.endedAfterMs]) expect(ms).toBeLessThanOrEqual(LISTEN_OPTIONS.endSilenceMs + 400);
  });

  it('prints the table on request', () => {
    if (!process.env.ECHO_BENCH_PRINT) return;
    process.stdout.write([
      '', '| room | cut by itself in 20 s | cut by typing | normal voice missed | raised voice missed | normal heard after ms | raised heard after ms | take ends after ms |',
      '|---|---|---|---|---|---|---|---|', ...rows, '',
    ].join('\n'));
  });
});
