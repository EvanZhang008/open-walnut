/**
 * Which takes of the real-page tool count (scripts/voice/real-page/heard-runs.mjs). The class these guard: a rule
 * that leaves takes out of a count can hide what the count is for. A take whose speech engine was stuck is no test
 * of the page, on any code; a take whose waiting cue was not the one asked for is another test; and a control take
 * left out for any reason is still counted when its answer stopped or was held, as a false stop or a false hold
 * must never go unseen.
 */
import { describe, expect, it } from 'vitest';
import { CUE_BEFORE_MS, cueWrong, ENGINE_SLOW_MS, heardRuns, spoiledWhy, summary } from '../../../scripts/voice/real-page/heard-runs.mjs';

/** A take of the page that went as it should: its answer read to the end, the audio clock read and not behind. */
const take = (more: Record<string, unknown> = {}) => ({
  scenario: 'a', set: 'off', rep: 1, outcome: 'read to the end', pieces: 6, readToEnd: true, holds: 0, cuts: 0,
  audioLostMs: 0, audioClock: { capture: { droppedMs: 0 } }, stopClips: [], spoiled: null as string | null, ...more,
});
const RUN = { commit: 'abc', date: '2026-12-29', stopWord: true, muted: false, gain: 1, bed: false, cue: true, endedEarly: false };

describe('a take is no test of the rules', () => {
  it('when the speech engine sat on one clip for over six seconds, and is one when every reading came sooner', () => {
    expect(ENGINE_SLOW_MS).toBe(6000);
    expect(spoiledWhy(take({ stopClips: [{ ms: 2100 }, { ms: 6000 }] }), { stopWord: true })).toBeNull();
    expect(spoiledWhy(take({ stopClips: [{ ms: 2100 }, { ms: 6100 }] }), { stopWord: true })).toBe('the speech engine took 6.1 s over one clip');
    // The rule knows nothing of how the take ended: a stop word read late and one never read are left out alike.
    expect(spoiledWhy(take({ stopClips: [{ ms: 7200 }], cuts: 1, lastEvent: 'stop-word', readToEnd: false }), { stopWord: true })).toBe('the speech engine took 7.2 s over one clip');
  });

  it('when a clip was never read, or the audio fell behind the clock', () => {
    expect(spoiledWhy(take({ unreadClips: 1 }), { stopWord: true })).toBe('the speech engine did not read every clip');
    expect(spoiledWhy(take({ audioLostMs: undefined }), { stopWord: true })).toBe('the audio clock was not read');
  });
});

describe('the waiting cue of a take', () => {
  it('with the cue, a note began about a second before the answer', () => {
    expect(cueWrong(true, [1000])).toBeNull();
    expect(cueWrong(true, [CUE_BEFORE_MS[0]!, 100])).toBeNull();
    expect(cueWrong(true, [])).toBe('the waiting cue did not sound before the answer');
    expect(cueWrong(true, [CUE_BEFORE_MS[0]! - 1])).toMatch(/^the waiting cue began 699 ms before the answer/);
    expect(cueWrong(true, [CUE_BEFORE_MS[1]! + 1])).toMatch(/not about a second$/);
  });

  it('with no cue asked for, none sounded', () => {
    expect(cueWrong(false, [])).toBeNull();
    expect(cueWrong(false, [400])).toBe('a waiting cue sounded before the answer, in a take made with --no-cue');
  });
});

describe('a control take that was left out', () => {
  const why = 'the speech engine took 7 s over one clip';
  const takes = [
    take({ rep: 1 }), take({ rep: 2 }), take({ rep: 3 }),
    // Left out, and nothing happened in it: it stays out.
    take({ rep: 4, spoiled: why }),
    // Left out, but a talk-over hold held its answer, which then read on: a false hold.
    take({ rep: 5, spoiled: why, holds: 1, outcome: 'held, then read on' }),
    // Left out, but its answer stopped: a false stop.
    take({ rep: 6, spoiled: why, readToEnd: false, outcome: 'stopped' }),
  ];

  it('is counted all the same when its answer stopped or was held', () => {
    const { runs, notTested } = heardRuns(takes, RUN);
    expect(runs).toHaveLength(1);
    // Five takes count: the three clean ones, the held one and the stopped one. A stop is what the record's count is of.
    expect(runs[0]).toMatchObject({ takes: 5, heard: 1, said: false });
    expect(notTested).toContain(`1 take left out of "${runs[0]!.what}": ${why}`);
    expect(notTested).toContain(`2 takes of "${runs[0]!.what}" stopped or held the answer and so are counted, though: ${why}`);
  });

  it('and the lines a person reads say how many stopped and how many were held', () => {
    const lines: string[] = summary(takes);
    expect(lines[0]).toMatch(/^off a: 5 of 6 takes count; the answer stopped in 1 of them and was held in 1;/);
    expect(lines.filter((l) => l.includes('counted, as its answer stopped or was held'))).toHaveLength(2);
    expect(lines.filter((l) => l.trim().startsWith('left out'))).toHaveLength(1);
  });
});

describe('the answer a run had read aloud', () => {
  it('is in what the run says it tried, and a run with another answer is a run of its own', () => {
    const { runs } = heardRuns([
      ...[1, 2, 3].map((rep) => take({ rep })),
      ...[1, 2, 3].map((rep) => take({ rep, answer: 'halt' })),
      ...[1, 2, 3].map((rep) => take({ rep, answer: 'zh' })),
    ], RUN);
    expect(runs.map((r: { what: string }) => r.what)).toEqual([
      'the answer with nobody talking (voice_answer_dip off, voice_stop_word on, the waiting cue a second before the answer)',
      'the answer with nobody talking (voice_answer_dip off, voice_stop_word on, an answer that says stop, wait and start read aloud ("halt"), the waiting cue a second before the answer)',
      'the answer with nobody talking (voice_answer_dip off, voice_stop_word on, a Chinese answer that says its words for stop and wait read aloud ("zh"), the waiting cue a second before the answer)',
    ]);
    expect(runs.every((r: { takes: number; heard: number }) => r.takes === 3 && r.heard === 0)).toBe(true);
  });
});
