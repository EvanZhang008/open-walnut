/** `due` in a check's output: what it must have told by a time, and what the leader keeps of it. */
import { describe, expect, it } from 'vitest';
import { parseCheckStdout } from '../../../src/providers/trigger-check-core.js';
import { DUE_MAX } from '../../../src/providers/trigger-due-core.js';
import { DUE_GRACE_MS, missedDue, signInAsked } from '../../../src/core/watch-guard/due.js';

const parse = (due: unknown) => {
  const r = parseCheckStdout(JSON.stringify({ fire: false, due }));
  if (!r.ok) throw new Error(r.error);
  return r.output;
};

describe('the due list a check prints', () => {
  it('keeps what it can read and warns about the rest, never failing the check', () => {
    const out = parse([
      { id: 'a', at: '2026-12-22T17:44:00Z', what: 'the oven timer ends' },
      { id: 'b', at: 'soon', what: 'x' }, { at: '2026-12-22T17:44:00Z' }, 'nonsense',
      { id: 'seconds', at: 1_797_900_000, what: 'x' }, { id: 'nanos', at: '2026-12-22T17:44:00Z', what: 'x', sign_in: { host: 'devbox', expires: 1_797_900_000_000_000_000 } },
      { id: 'c', at: '2026-12-22T17:44:00Z', what: 'sign in', sign_in: { host: 'devbox', expires: '2026-12-22T19:14:00Z' } },
    ]);
    expect(out.due?.map((d) => d.id)).toEqual(['a', 'c']);
    expect(out.due?.[1]!.signIn).toEqual({ host: 'devbox', expiresMs: Date.parse('2026-12-22T19:14:00Z') });
    expect(out.warnings?.length).toBeGreaterThan(0);
    expect(parse(undefined).due).toBeUndefined();
    expect(parse(Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`, at: '2026-12-22T17:44:00Z', what: 'w' }))).due).toHaveLength(DUE_MAX);
  });
});

describe('what counts as told', () => {
  const at = 1_000_000_000;
  const job = (over: object = {}) => ({ schedule: { kind: 'every', everyMs: 300_000 }, state: { due: [{ id: 'a', atMs: at, what: 'w' }], ...over } }) as never;
  it('waits one period and the grace past the time', () => {
    expect(missedDue(job(), [], at + 300_000 + DUE_GRACE_MS - 1)).toEqual([]);
    expect(missedDue(job(), [], at + 300_000 + DUE_GRACE_MS)).toHaveLength(1);
    expect(missedDue(job({ dueFired: { a: at } }), [], at + 9e9)).toEqual([]);
    // The same id fired for an earlier time tells nothing of this one.
    expect(missedDue(job({ dueFired: { a: at - 7 * 86_400_000 } }), [], at + 9e9)).toHaveLength(1);
    // Time this machine slept is not time it stayed quiet.
    expect(missedDue(job(), [], at + 9e6, undefined, () => 9e6)).toEqual([]);
  });

  it('a letter counts only for that machine and that expiry: an unknown expiry is no evidence', () => {
    const due = { host: 'devbox', expiresMs: at };
    const same = (a: string, b: string) => a === b || (a === 'dev' && b === 'devbox');
    const ask = (scope: object) => [{ credentialAsk: { kind: 'ssh-certificate', ...scope } as never }];
    expect(signInAsked(due, ask({ host: 'devbox', expiresAt: at }), same)).toBe(true);
    expect(signInAsked(due, ask({ host: 'dev', expiresAt: at - 60_000 }), same)).toBe(true);
    expect(signInAsked(due, ask({ host: 'devbox' }), same)).toBe(false);
    expect(signInAsked(due, ask({ host: 'devbox', expiresAt: at - 3_600_000 }), same)).toBe(false);
    expect(signInAsked(due, ask({ host: 'other', expiresAt: at }), same)).toBe(false);
  });
});
