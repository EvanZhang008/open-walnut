/**
 * Whether a task move continues the old transcript itself (the second tier, src/core/sessions/engine-switch-records.ts
 * resumeTranscriptOn): only with its experiment on, through a start path that forks, and on a checked Claude Code
 * version; every other case says why, and the move goes as text.
 */
import { describe, it, expect } from 'vitest';
import { MOVE_RESUME_VERSIONS, resumeTranscriptOn } from '../../../src/core/sessions/engine-switch-records.js';

const on = async () => true;
const forks = async () => null;

describe('resumeTranscriptOn', () => {
  it('a checked version, the experiment on, a start path that forks: the second tier', async () => {
    const r = await resumeTranscriptOn('cloud', { enabled: on, forkPath: forks, version: async () => '2.1.322 (Claude Code)' });
    expect(r).toEqual({ ok: true, why: 'Claude Code 2.1.322 is checked' });
    expect(MOVE_RESUME_VERSIONS).toContain('2.1.322');
  });

  it('the experiment off, another version, no version known, or a start path that does not fork: the first tier, with why', async () => {
    expect((await resumeTranscriptOn('cloud', { enabled: async () => false, forkPath: forks, version: async () => '2.1.322' })).why).toContain('experiment is off');
    expect((await resumeTranscriptOn('cloud', { enabled: on, forkPath: forks, version: async () => '2.1.400 (Claude Code)' })).why).toContain('not a version checked');
    expect((await resumeTranscriptOn('cloud', { enabled: on, forkPath: forks, version: async () => null })).why).toContain('not known');
    expect((await resumeTranscriptOn('cloud', { enabled: on, forkPath: forks, version: async () => { throw new Error('no link'); } })).ok).toBe(false);
    const judged = await resumeTranscriptOn('cloud', { enabled: on, forkPath: async () => 'cloud starts its sessions itself, which does not fork', version: async () => '2.1.322' });
    expect(judged).toEqual({ ok: false, why: 'cloud starts its sessions itself, which does not fork' });
  });
});

// Walnut VP, 2026-11-29: both move experiments had never moved a real session on a deployed build, so "Every
// experiment on" must not turn them on; only their own switch does.
describe('the two move experiments keep their own switch', () => {
  it('"Every experiment on" turns neither on; its own switch turns each on', async () => {
    const { experimentalEnabled } = await import('../../../src/core/experimental.js');
    for (const id of ['move_carries_engine_data', 'move_resumes_transcript'] as const) {
      expect(experimentalEnabled({ every_experiment: true }, id), id).toBe(false);
      expect(experimentalEnabled({ every_experiment: true, [id]: true }, id), id).toBe(true);
    }
  });
});
