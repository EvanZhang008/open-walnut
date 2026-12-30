/**
 * Transcript builds a session's own calls may run at once (2026-12-21: one routine's script built
 * 2,046 pages in 13 minutes from 8 threads right after a wake, the server at 7,317 MB).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  withTranscriptBuildSlot, transcriptBuildSlotsNow, SlotExpiredError,
  TRANSCRIPT_BUILDS_PER_CALLER, TRANSCRIPT_HOST_BUILDS_PER_CALLER, TRANSCRIPT_BUILDS_AGENTS_TOTAL, TRANSCRIPT_BUILDS_EVERYWHERE, TRANSCRIPT_SLOT_MIN_LEFT_MS, _resetTranscriptBuildSlotsForTesting,
} from '../../src/core/transcript-build-slots.js';

const ROOT = resolve(__dirname, '../..');

function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => { open = r; });
  return { p, open };
}

beforeEach(() => _resetTranscriptBuildSlotsForTesting());

describe('transcript build slots', () => {
  it('one caller runs at most its share at once; the rest wait their turn and then all run', async () => {
    let now = 0, peak = 0, live = 0;
    const gates = Array.from({ length: 8 }, gate);
    const runs = gates.map((g, i) => withTranscriptBuildSlot('agent-a', 60_000, async () => {
      live++; peak = Math.max(peak, live); await g.p; live--; return i;
    }, () => now));
    await Promise.resolve();
    expect(transcriptBuildSlotsNow()).toMatchObject({ running: TRANSCRIPT_BUILDS_PER_CALLER, waiting: 8 - TRANSCRIPT_BUILDS_PER_CALLER });
    for (const g of gates) { g.open(); await new Promise((r) => setTimeout(r, 0)); }
    expect(await Promise.all(runs)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(peak).toBe(TRANSCRIPT_BUILDS_PER_CALLER);
    expect(transcriptBuildSlotsNow()).toMatchObject({ running: 0, waiting: 0 });
  });

  it('all callers together run at most the agents total; a call naming no session never waits', async () => {
    const g = gate();
    let live = 0, peak = 0;
    const body = async () => { live++; peak = Math.max(peak, live); await g.p; live--; };
    const callers = Array.from({ length: TRANSCRIPT_BUILDS_AGENTS_TOTAL + 2 }, (_, i) => `c${i}`);
    const runs = callers.map((c) => withTranscriptBuildSlot(c, Date.now() + 60_000, body));
    // The app's read runs while every slot is taken, alongside them.
    let appRan = false;
    await Promise.resolve();
    await withTranscriptBuildSlot(undefined, 0, async () => { live++; peak = Math.max(peak, live); appRan = true; live--; });
    expect(appRan).toBe(true);
    await Promise.resolve();
    expect(transcriptBuildSlotsNow().running).toBe(TRANSCRIPT_BUILDS_AGENTS_TOTAL);
    g.open();
    await Promise.all(runs);
    expect(peak).toBe(TRANSCRIPT_BUILDS_AGENTS_TOTAL + 1);
  });

  it('a wait that outlives its deadline gives up without building', async () => {
    const g = gate();
    const first = withTranscriptBuildSlot('a', Date.now() + 60_000, () => g.p);
    const second = withTranscriptBuildSlot('a', Date.now() + 60_000, () => g.p);
    let built = false;
    const late = withTranscriptBuildSlot('a', Date.now() + TRANSCRIPT_SLOT_MIN_LEFT_MS + 20, async () => { built = true; });
    await expect(late).rejects.toBeInstanceOf(SlotExpiredError);
    g.open();
    await Promise.all([first, second]);
    expect(built).toBe(false);
    expect(transcriptBuildSlotsNow()).toMatchObject({ running: 0, waiting: 0, expired: 1 });
  });

  it('a read with too little of its deadline left builds nothing', async () => {
    let built = false;
    await expect(withTranscriptBuildSlot('a', Date.now() + TRANSCRIPT_SLOT_MIN_LEFT_MS - 1, async () => { built = true; })).rejects.toBeInstanceOf(SlotExpiredError);
    expect(built).toBe(false);
  });

  it('a freed slot goes to the caller running the fewest builds, not to a long queue', async () => {
    const order: string[] = [];
    const gates: Array<() => void> = [];
    const hold = (tag: string) => async () => { order.push(tag); await new Promise<void>((r) => gates.push(r)); };
    const far = Date.now() + 60_000;
    // Caller "loop" takes its 2 slots and queues 6 more; four other callers fill the rest of the total.
    const runs = [
      ...Array.from({ length: 8 }, (_, i) => withTranscriptBuildSlot('loop', far, hold(`loop${i}`))),
      ...['b', 'c', 'd', 'e'].map((c) => withTranscriptBuildSlot(c, far, hold(c))),
    ];
    // One more caller with a single read arrives last.
    runs.push(withTranscriptBuildSlot('once', far, hold('once')));
    await Promise.resolve();
    expect(order).toEqual(['loop0', 'loop1', 'b', 'c', 'd', 'e']);
    // "b" ends: the slot goes to "once" (0 running), not to "loop" (2 running, at its limit anyway) ...
    gates[2]!(); await new Promise((r) => setTimeout(r, 0));
    expect(order.at(-1)).toBe('once');
    for (let i = 0; i < 40 && gates.length; i++) { gates.splice(0).forEach((g) => g()); await new Promise((r) => setTimeout(r, 0)); }
    await Promise.all(runs);
    expect(order).toHaveLength(13);
  });

  it('a host that stalls holds up only the reads of its own sessions', async () => {
    const g = gate();
    const far = Date.now() + 60_000;
    const at = (where: string | undefined, build: () => Promise<unknown>) => withTranscriptBuildSlot('a', far, build, Date.now, where);
    const stuck = Array.from({ length: TRANSCRIPT_BUILDS_AGENTS_TOTAL + 2 }, () => at('stalled', () => g.p));
    await Promise.resolve();
    expect(transcriptBuildSlotsNow()).toMatchObject({ running: TRANSCRIPT_HOST_BUILDS_PER_CALLER, waiting: stuck.length - TRANSCRIPT_HOST_BUILDS_PER_CALLER });
    // The same caller's reads elsewhere start at once.
    expect(await at('other', async () => 'other')).toBe('other');
    expect(await at(undefined, async () => 'here')).toBe('here');
    // One host still builds at most the total for all callers.
    const more = ['b', 'c', 'd'].map((c) => withTranscriptBuildSlot(c, far, () => g.p, Date.now, 'stalled'));
    await Promise.resolve();
    expect(transcriptBuildSlotsNow().running).toBe(TRANSCRIPT_BUILDS_AGENTS_TOTAL);
    g.open();
    await Promise.all([...stuck, ...more]);
    expect(transcriptBuildSlotsNow()).toMatchObject({ running: 0, waiting: 0 });
  });

  it('all places together stay under one limit', async () => {
    const g = gate();
    const runs = Array.from({ length: 24 }, (_, i) => withTranscriptBuildSlot(`c${i}`, Date.now() + 60_000, () => g.p, Date.now, `host-${i % 4}`));
    await Promise.resolve();
    expect(transcriptBuildSlotsNow().running).toBe(TRANSCRIPT_BUILDS_EVERYWHERE);
    g.open();
    await Promise.all(runs);
    expect(transcriptBuildSlotsNow()).toMatchObject({ running: 0, waiting: 0 });
  });

  it('a build that throws gives its slot back', async () => {
    await expect(withTranscriptBuildSlot('a', Date.now() + 1000, async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(transcriptBuildSlotsNow().running).toBe(0);
  });

  // Every build the transcript route runs for a caller goes through the slots: a new build site
  // without the caller would let one agent's loop build without limit again.
  it('every build of the transcript route names its caller', () => {
    const src = readFileSync(join(ROOT, 'src/web/routes/api-v1.ts'), 'utf8');
    const start = src.indexOf("apiV1Router.get('/sessions/:id/transcript'");
    const end = src.indexOf('apiV1Router.', start + 10);
    const route = src.slice(start, end);
    const calls = route.split('buildTranscriptWithin(').length - 1;
    expect(calls).toBeGreaterThanOrEqual(3);
    // Each call's argument list ends with the caller and what hears why a build threw.
    const named = route.match(/buildTranscriptWithin\([\s\S]*?transcriptCaller,\s*noteFailed,?\s*\)/g) ?? [];
    expect(named.length).toBe(calls);
    expect(route.split('buildSessionTranscript(').length - 1).toBe(calls);
  });
});
