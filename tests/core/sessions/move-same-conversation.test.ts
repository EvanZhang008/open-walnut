/**
 * A move that must continue the same conversation (`same_conversation`, src/core/sessions/engine-switch-records.ts):
 * asked for, it needs no experiment; a host that runs its own sessions forks once its build takes a copy of a
 * session from another machine; and what cannot continue says why.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const goesToHost = vi.hoisted(() => ({ on: true }));
vi.mock('../../../src/providers/host-judged-runner.js', () => ({ startGoesToHost: () => goesToHost.on }));

import { MOVE_RESUME_VERSIONS, notContinuedText, resumeTranscriptOn } from '../../../src/core/sessions/engine-switch-records.js';
import { _resetHostBindsForTesting, noteHostBindsSessions } from '../../../src/core/sessions/session-binding.js';

const checked = async () => `${MOVE_RESUME_VERSIONS.at(-1)} (Claude Code)`;
const off = async () => false;

afterEach(() => { _resetHostBindsForTesting(); goesToHost.on = true; });

describe('a move that must continue the same conversation', () => {
  it('needs no experiment, only the checked CLI', async () => {
    goesToHost.on = false;
    expect((await resumeTranscriptOn('cloud', { asked: true, enabled: off, version: checked })).ok).toBe(true);
    expect((await resumeTranscriptOn('cloud', { enabled: off, version: checked })).ok).toBe(false);
    expect((await resumeTranscriptOn('cloud', { asked: true, version: async () => '1.0.0' })).ok).toBe(false);
  });

  it('a host that runs its own sessions continues it once its build can, and says why before', async () => {
    const older = await resumeTranscriptOn('cloud', { asked: true, version: checked });
    expect(older.ok).toBe(false);
    expect(older.why).toContain('has not said it can take a copy');
    noteHostBindsSessions('cloud', true);
    expect((await resumeTranscriptOn('cloud', { asked: true, version: checked })).ok).toBe(true);
  });

  it('the refusal says the task stayed and what moving as text leaves out', () => {
    expect(notContinuedText('cloud', 'why')).toMatch(/did not happen.*\(why\).*stays where it was.*leaves out the oldest turns/);
  });
});
