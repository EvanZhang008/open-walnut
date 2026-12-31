/**
 * Which takes of the real-page tool count (scripts/voice/real-page/heard-runs.mjs). The class these guard: a rule
 * that leaves takes out of a count can hide what the count is for. A take whose speech engine was stuck is no test
 * of the page, on any code; a take whose waiting cue was not the one asked for is another test; and a control take
 * left out for any reason is still counted when its answer stopped or was held, as a false stop or a false hold
 * must never go unseen, also in a take that broke off before the harness could say how its answer ended.
 */
import { describe, expect, it } from 'vitest';
import { answerEnd, BUSY_LOAD_PER_CPU, CUE_BEFORE_MS, cueWrong, ENGINE_SLOW_MS, heardRuns, spoiledWhy, summary } from '../../../scripts/voice/real-page/heard-runs.mjs';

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

  it('when other work had the machine as the take began: a 1-minute load of two and a half times its processors', () => {
    expect(BUSY_LOAD_PER_CPU).toBe(2.5);
    expect(spoiledWhy(take({ cpus: 16, load: [39, 30, 20] }), { stopWord: true })).toBeNull();
    expect(spoiledWhy(take({ cpus: 16, load: [40, 30, 20] }), { stopWord: true })).toBe('the machine was busy with other work (a load of 40 on its 16 processors)');
    // The same load on a machine three times as large is no busy machine, and a take that does not say its processors is not judged by it.
    expect(spoiledWhy(take({ cpus: 48, load: [40, 30, 20] }), { stopWord: true })).toBeNull();
    expect(spoiledWhy(take({ load: [90, 30, 20] }), { stopWord: true })).toBeNull();
    // Any other reason is said first: it is what happened in the take.
    expect(spoiledWhy(take({ cpus: 16, load: [60, 30, 20], stopClips: [{ ms: 7000 }] }), { stopWord: true })).toBe('the speech engine took 7 s over one clip');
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
    // The held one adds to the five the stops are counted over though it was no test of them: the record says so.
    expect(notTested).toContain(`2 takes of "${runs[0]!.what}" stopped or held the answer and so are counted, though: ${why} (1 of them only held: among the takes the stops are counted over, and no test of them)`);
  });

  it('and the lines a person reads say how many stopped and how many were held', () => {
    const lines: string[] = summary(takes);
    expect(lines[0]).toMatch(/^off a: 5 of 6 takes count; the answer stopped in 1 of them and was held in 1;/);
    expect(lines.filter((l) => l.includes('counted, as its answer stopped or was held'))).toHaveLength(2);
    expect(lines.filter((l) => l.trim().startsWith('left out'))).toHaveLength(1);
  });
});

describe('a control take that broke off', () => {
  // The harness threw after the page had cut the reading: the take was saved with no word on how its answer ended.
  const broke = (more: Record<string, unknown>) => take({ outcome: 'harness error: Error: the page was closed', spoiled: 'the page was not ready or the take broke off', readToEnd: undefined, holds: undefined, ...more });

  it('is counted as a stop when the page had cut its reading, and stays out when it had not', () => {
    const { runs, notTested } = heardRuns([take({ rep: 1 }), take({ rep: 2 }), take({ rep: 3 }), broke({ rep: 4, cuts: 1 }), broke({ rep: 5, cuts: 0 })], RUN);
    expect(runs[0]).toMatchObject({ takes: 4, heard: 1, said: false });
    expect(notTested).toContain(`1 take left out of "${runs[0]!.what}": the page was not ready or the take broke off`);
    expect(notTested).toContain(`1 take of "${runs[0]!.what}" stopped or held the answer and so is counted, though: the page was not ready or the take broke off`);
  });

  it('and one the harness could still say something of keeps that: a hold seen before it broke is a hold', () => {
    const { runs } = heardRuns([take({ rep: 1 }), take({ rep: 2 }), take({ rep: 3 }), broke({ rep: 4, cuts: 0, holds: 1, readToEnd: true })], RUN);
    expect(runs[0]).toMatchObject({ takes: 4, heard: 0 });
  });

  // What the harness saves of the measured answer when it could not see the take to its end (answerEnd).
  it('that was only held when it broke is a hold and no stop: how its answer ended is not known', () => {
    const end = answerEnd(['barge-in', 'barge-in']);
    expect(end).toEqual({ holds: 2, readToEnd: null, lastEvent: 'barge-in' });
    const lines: string[] = summary([take({ rep: 1 }), take({ rep: 2 }), take({ rep: 3 }), broke({ rep: 4, cuts: 0, ...end })]);
    expect(lines[0]).toMatch(/^off a: 4 of 4 takes count; the answer stopped in 0 of them and was held in 1;/);
  });

  it('whose answer the page had left for good says how: read to its end is no stop, a stop word is one, and nothing seen leaves it to the cuts', () => {
    expect(answerEnd(['barge-in', 'speech-done'])).toEqual({ holds: 1, readToEnd: true, lastEvent: 'speech-done' });
    expect(answerEnd(['stop-word'])).toEqual({ holds: 0, readToEnd: false, lastEvent: 'stop-word' });
    expect(answerEnd([])).toEqual({ holds: 0, readToEnd: null, lastEvent: null });
    const of = (more: Record<string, unknown>) => heardRuns([take({ rep: 1 }), take({ rep: 2 }), take({ rep: 3 }), broke({ rep: 4, ...more })], RUN).runs[0];
    expect(of({ cuts: 1, ...answerEnd(['stop-word']) })).toMatchObject({ takes: 4, heard: 1 });
    expect(of({ cuts: 0, ...answerEnd(['speech-done']) })).toMatchObject({ takes: 3, heard: 0 });
    // A take that ended fatally with nothing seen of its answer: no stop, and left out.
    expect(of({ outcome: 'harness: the take ended fatally (no speech file)', cuts: 0, ...answerEnd([]) })).toMatchObject({ takes: 3, heard: 0 });
  });

  // A take of a later answer: the answers before it are not among the lines the measured one is judged by.
  it('in a later answer of a conversation is judged by that answer alone, and a stop or a hold in an answer before it is the take\'s too', () => {
    const later = (more: Record<string, unknown>) => take({ scenario: 'a-3rd', ...more });
    const clean = [later({ rep: 1 }), later({ rep: 2 }), later({ rep: 3 })];
    // The first answer read to its end, the third was stopped and the harness then threw: only the third's lines are handed to answerEnd.
    const run = heardRuns([...clean, later({ rep: 4, outcome: 'harness error: Error: the page was closed', spoiled: 'the page was not ready or the take broke off', cuts: 1, ...answerEnd(['stop-word']) })], RUN).runs[0];
    expect(run).toMatchObject({ takes: 4, heard: 1, said: false });
    // An earlier answer stopped with nobody talking: the take ends there, and is a stop.
    const before = heardRuns([...clean, later({ rep: 4, outcome: 'setup: answer 1 stopped (stop-word)', spoiled: 'the page was not ready or the take broke off', readToEnd: undefined, stoppedBefore: 1, cuts: 1 })], RUN).runs[0];
    expect(before).toMatchObject({ takes: 4, heard: 1 });
    // An earlier answer was held and read on; the measured one read to its end: a hold of the take.
    const lines: string[] = summary([...clean, later({ rep: 4, holdsBefore: 1 }), later({ rep: 5, spoiled: 'the speech engine took 7 s over one clip', holdsBefore: 1 })]);
    expect(lines[0]).toMatch(/^off a-3rd: 5 of 5 takes count; the answer stopped in 0 of them and was held in 2;/);
  });
});

describe('a take that said the word over each of its answers', () => {
  it('says of each earlier answer in how many takes the word stopped it, over the takes that count', () => {
    const each = (rep: number, first: string, second: string, more: Record<string, unknown> = {}) => take({ scenario: 'r-room-stop-near1-each', phrase: 'stop', rep, cuts: 3, lastEvent: 'stop-word', readToEnd: false, heardAfterMs: 900, endedBy: 'stop-word', stopWordAfterMs: 900,
      answers: [{ n: 1, said: true, event: first, cuts: first === 'speech-done' ? 0 : 1, holds: 0 }, { n: 2, said: true, event: second, cuts: second === 'speech-done' ? 0 : 1, holds: 0 }], ...more });
    const lines: string[] = summary([each(1, 'stop-word', 'stop-word'), each(2, 'speech-done', 'stop-in-hold'), each(3, 'stop-word', 'speech-done'), each(4, 'stop-word', 'stop-word', { spoiled: 'the speech engine took 7 s over one clip' })]);
    expect(lines[0]).toMatch(/^off r-room-stop-near1-each: 3 of 4 takes count; heard in 3 of them/);
    expect(lines).toContain('  answer 1 of the same takes: heard in 2 of 3');
    expect(lines).toContain('  answer 2 of the same takes: heard in 2 of 3');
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
