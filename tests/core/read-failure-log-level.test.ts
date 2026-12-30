/**
 * A transcript read that fails because the host has no link now is not a warn
 * on every read (2026-11-13 health alarm "JSONL read via daemon failed": 2,500
 * to 4,000 warns a day, more than half of them a host whose SSH dial was refused
 * or cached as failed). The byte-ceiling half of that alarm is guarded by
 * tests/core/byte-ceiling-log-ratchet.test.ts.
 *
 * The guard covers the class by kind: every LinkFailureKind is listed below, so
 * a new kind fails here until someone decides whether it is host-level news.
 * A host Walnut refuses to dial is covered by reason (HostRefusal), through the
 * real reader and the real link: the transcript sweep used to read a sleeping
 * pod's session again every minute, and each of those reads was a warn.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';

const state = vi.hoisted(() => ({ hosts: {} as Record<string, unknown> }));
vi.mock('../../src/core/config-manager.js', async (original) => ({
  ...(await original<typeof import('../../src/core/config-manager.js')>()),
  getConfig: async () => ({ hosts: state.hosts }),
}));

import { log } from '../../src/logging/index.js';
import { HOST_REFUSALS, resetLinkTargetsForTest, type HostRefusal } from '../../src/core/hosts/link.js';
import { readFailureLogLevel, readSessionJsonlContent } from '../../src/core/session-file-reader.js';
import { markLinkFailure, type LinkFailureKind } from '../../src/providers/link-failure.js';
import { assertDaemonDialsOpen, closeDaemonDials, reopenDaemonDials } from '../../src/providers/daemon-dial-gate.js';

afterEach(() => reopenDaemonDials());

describe('readFailureLogLevel', () => {
  // Every kind, with the level a failed read of that kind logs at.
  const expected: Record<LinkFailureKind, 'debug' | 'warn'> = {
    'no-link': 'debug', // never reached the host; the pool logged the dial
    lost: 'warn', // the link went away mid-read: may have run, a real failure
    'no-answer': 'warn', // the host did not answer in time
  };

  for (const [kind, level] of Object.entries(expected) as [LinkFailureKind, 'debug' | 'warn'][]) {
    it(`a ${kind} failure logs at ${level}`, () => {
      expect(readFailureLogLevel(markLinkFailure(new Error(`read failed (${kind})`), kind))).toBe(level);
    });
  }

  it('the pool tags exactly the kinds listed above', async () => {
    // The kinds the pool declares (LINK_FAILURE_KINDS, the type is derived from it since a4ba56817).
    const { LINK_FAILURE_KINDS } = await import('../../src/providers/link-failure.js');
    expect([...LINK_FAILURE_KINDS].sort()).toEqual(Object.keys(expected).sort());
  });

  it('this server shutting down is no-link, so debug', () => {
    closeDaemonDials();
    let gate: unknown;
    try { assertDaemonDialsOpen('h'); } catch (err) { gate = err; }
    expect(gate).toBeInstanceOf(Error);
    expect(readFailureLogLevel(gate)).toBe('debug');
  });

  it('an untagged error (a timeout, a daemon error) stays warn', () => {
    expect(readFailureLogLevel(new Error('Session file read timeout (no data for 120s)'))).toBe('warn');
    expect(readFailureLogLevel(new Error('fs.readRange transport failure: EIO'))).toBe('warn');
    expect(readFailureLogLevel('plain string')).toBe('warn');
  });

  // Every reason Walnut does not dial a host, with a config row that gives it.
  const refusals: Record<HostRefusal, { row?: Record<string, unknown>; words: RegExp }> = {
    unknown: { words: /Unknown host/ },
    off: { row: { hostname: 'box.example', enabled: false }, words: /turned off/ },
    waiting: { row: { hostname: 'box.example', discovered: true, connect: 'ask' }, words: /waits for a yes/ },
  };

  it('every reason the link refuses a host for is listed above', () => {
    // At run time too: no type check covers this file, so the Record alone would let a new reason pass.
    expect([...HOST_REFUSALS].sort()).toEqual(Object.keys(refusals).sort());
  });

  for (const [why, { row, words }] of Object.entries(refusals)) {
    it(`a read of a host Walnut does not dial (${why}) fails with no warn`, async () => {
      state.hosts = row ? { box: row } : {};
      resetLinkTargetsForTest();
      const warn = vi.spyOn(log.session, 'warn');
      const debug = vi.spyOn(log.session, 'debug');
      try {
        await expect(readSessionJsonlContent('00000000-0000-4000-8000-000000000001', '/w', 'box')).rejects.toThrow(words);
        const told = (spy: typeof warn) => spy.mock.calls.filter(([m]) => m === 'JSONL read via daemon failed');
        expect(told(warn)).toHaveLength(0);
        expect(told(debug as typeof warn)).toHaveLength(1);
        expect(told(debug as typeof warn)[0][1]).toMatchObject({ host: 'box' });
      } finally {
        warn.mockRestore();
        debug.mockRestore();
      }
    });
  }
});
