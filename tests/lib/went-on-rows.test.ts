/**
 * lib/went-on-rows.ts: a message a switch took on unanswered is shown in the session that answered it, not twice.
 */
import { describe, expect, it } from 'vitest';
import { withoutWentOnRows } from '../../src/lib/went-on-rows.js';

const user = (text: string, msgId: string, more: object = {}) => ({ role: 'user', text, msgId, ...more });
const said = (text: string) => ({ role: 'assistant', text });
const CUT = { role: 'user', text: '[Request interrupted by user]', msgId: 'c' };
const words = (rows: ReadonlyArray<{ text?: string }>) => rows.map((r) => r.text);

describe('withoutWentOnRows', () => {
  const before = [user('Name a boat.', 'u1'), said('Heron.')];

  it('leaves out the message and the mark of its cut, by any id its row carries', () => {
    const rows = [...before, user('Name a lake.', 'u2', { walnutMessageId: 'qm-2' }), CUT];
    expect(words(withoutWentOnRows(rows, ['u2']))).toEqual(['Name a boat.', 'Heron.']);
    expect(words(withoutWentOnRows(rows, ['qm-2']))).toEqual(['Name a boat.', 'Heron.']);
    // An ACP engine's transcript marks a stopped turn as the system's line.
    expect(words(withoutWentOnRows([...before, user('Name a lake.', 'u2'), { role: 'system', text: 'Turn interrupted by user.' }], ['u2']))).toEqual(['Name a boat.', 'Heron.']);
  });

  it('keeps what came after it when the session was taken up again', () => {
    const rows = [...before, user('Name a lake.', 'u2'), CUT, user('Name a hill.', 'u3'), said('Alder.')];
    expect(words(withoutWentOnRows(rows, ['u2']))).toEqual(['Name a boat.', 'Heron.', 'Name a hill.', 'Alder.']);
  });

  it('keeps the steps the cut turn had taken, with the mark of the cut, and no thinking that led to nothing', () => {
    const step = { role: 'assistant', text: '', tools: [{ name: 'Bash' }] };
    const thought = { role: 'assistant', text: '', thinking: 'The lake is...' };
    expect(withoutWentOnRows([...before, user('Name a lake.', 'u2'), thought, step, CUT], ['u2'])).toEqual([...before, step, CUT]);
    expect(withoutWentOnRows([...before, user('Name a lake.', 'u2'), thought, CUT], ['u2'])).toEqual(before);
  });

  // Claude Code, started again on a cut turn, puts a reply of its own under it: the message stood twice because of it.
  it('takes the reply the CLI makes up under a cut turn for no answer', () => {
    const madeUp = { role: 'assistant', text: 'No response requested.', model: '<synthetic>' };
    const rows = [...before, user('Name a lake.', 'u2'), CUT, madeUp, user('Name a hill.', 'u3'), said('Alder.')];
    expect(words(withoutWentOnRows(rows, ['u2']))).toEqual(['Name a boat.', 'Heron.', 'Name a hill.', 'Alder.']);
  });

  it('keeps one whose turn failed: its error is read with it', () => {
    const failed = [...before, user('Name a lake.', 'u2'), { role: 'system', systemVariant: 'error', text: 'The endpoint is away.' }];
    expect(withoutWentOnRows(failed, ['u2'])).toEqual(failed);
  });

  it('leaves out each of two messages one cut took, and keeps one the session began to answer', () => {
    expect(words(withoutWentOnRows([...before, user('One.', 'u2'), user('Two.', 'u3'), CUT], ['u2', 'u3']))).toEqual(['Name a boat.', 'Heron.']);
    const begun = [...before, user('Name a lake.', 'u2'), said('The lake'), CUT];
    expect(withoutWentOnRows(begun, ['u2'])).toEqual(begun);
  });

  it('is the same list when nothing of it went on', () => {
    expect(withoutWentOnRows(before, undefined)).toBe(before);
    expect(withoutWentOnRows(before, ['u9'])).toBe(before);
  });
});
