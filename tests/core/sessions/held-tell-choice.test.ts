/**
 * Every tell to a sender that its words did not reach their reader asks it to choose (2026-12-10:
 * a Slack watcher's wake=false "tomorrow 9am offsite" waited for an idle task; its sender read the
 * tell, marked "automated Walnut status notice: not a request", as nothing to do, and the user heard
 * an hour before the meeting). Each kind of tell held-notices.ts renderTell writes (a note dropped,
 * a note still waiting, a message set aside, a message voided) carries the two choices and an
 * envelope that asks; a new kind is a new TellKind or subject, rendered here.
 */
import { describe, it, expect } from 'vitest';
import { TELL_CHOICE, TELL_NOTE, TELL_OUTCOME, renderTell, stillWaitingWords } from '../../../src/core/sessions/held-notices.js';

const KINDS = Object.keys(TELL_OUTCOME) as Array<keyof typeof TELL_OUTCOME>;
const SUBJECTS = [undefined, 'message'] as const;

describe('a sender told its words did not reach their reader is asked to choose', () => {
  for (const kind of KINDS) {
    for (const subject of SUBJECTS) {
      it(`${kind}${subject ? ` ${subject}` : ' note'}: the two choices, and no "not a request"`, () => {
        const text = renderTell([{
          kind, callerSid: 'eeeeeeee-0000-4000-8000-000000000001', op: 'task_send', taskId: 't-target',
          reason: '"tomorrow 9am offsite": not delivered yet', mid: 'qm-x', ...(subject ? { subject } : {}),
        } as never], 60);
        expect(text).not.toBe('');
        expect(text).not.toContain('not a request');
        expect(text).toContain(`note="${TELL_NOTE}"`);
        expect(text).toContain(TELL_CHOICE);
        expect(TELL_CHOICE).toMatch(/wake=true/);
        expect(TELL_CHOICE).toMatch(/your own lead/);
      });
    }
  }

  it('the per-note line says nobody reads it until then, and offers no other way out', () => {
    const line = stillWaitingWords('its target is idle, and Walnut starts no turn for a note that asked for no reply', 'task t-target');
    expect(line).toContain('nobody reads it until then');
    expect(line).not.toMatch(/without wake=false|task_start/);
  });
});
