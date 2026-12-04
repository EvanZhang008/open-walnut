import { describe, it, expect, beforeEach } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { _setStreakFileForTesting } from '../../src/core/plugin-sync-streak.js';
import {
  recordSyncSuccess,
  recordSyncFailure,
  getSyncHealth,
  decideSyncFailureNotice,
  decideConnectionNotice,
  REPEATING_THRESHOLD,
  UNREACHABLE_CARD_AFTER_MS,
  UNREACHABLE_GAP_MS,
  reconcileCardWanted,
  _resetSyncHealthForTesting,
} from '../../src/core/plugin-sync-health.js';

class AuthErr extends Error {
  authKind: 'sign-in-required' | 'unreachable' | 'not-configured';
  authCode?: string;
  constructor(kind: AuthErr['authKind'], message: string, code?: string) {
    super(message);
    this.authKind = kind;
    if (code) this.authCode = code;
  }
}

beforeEach(() => {
  _resetSyncHealthForTesting();
  _setStreakFileForTesting(path.join(os.tmpdir(), `plugin-sync-streaks-${process.pid}-${Math.random().toString(36).slice(2)}.json`));
});

describe('sync health record', () => {
  it('counts a streak, remembers the kind, and a success clears both', () => {
    recordSyncFailure('p', new AuthErr('unreachable', 'ETIMEDOUT', 'network_error'));
    recordSyncFailure('p', new Error('plain'));
    let h = getSyncHealth('p')!;
    expect(h.consecutiveFailures).toBe(2);
    // The kind follows the LATEST failure; a plain error clears it.
    expect(h.lastFailureKind).toBeUndefined();
    expect(h.lastError).toBe('plain');
    expect(h.lastFailureAt).toBeTruthy();

    recordSyncFailure('p', new AuthErr('sign-in-required', 'dead\nsecond line', 'invalid_grant'));
    h = getSyncHealth('p')!;
    expect(h.lastFailureKind).toBe('sign-in-required');
    expect(h.lastError).toBe('dead');

    recordSyncSuccess('p');
    h = getSyncHealth('p')!;
    expect(h.consecutiveFailures).toBe(0);
    expect(h.lastFailureKind).toBeUndefined();
    expect(h.lastOkAt).toBeTruthy();
    // The last failure is history worth keeping on the panel.
    expect(h.lastFailureAt).toBeTruthy();
  });

  it('returns a copy, not the live entry', () => {
    recordSyncFailure('p', new Error('x'));
    const a = getSyncHealth('p')!;
    a.consecutiveFailures = 99;
    expect(getSyncHealth('p')!.consecutiveFailures).toBe(1);
  });

  it('is undefined for a plugin that never ticked', () => {
    expect(getSyncHealth('nope')).toBeUndefined();
  });
});

describe('decideSyncFailureNotice', () => {
  it('sign-in-required: a card on the FIRST failure, with a Sign in button and no retry advice', () => {
    const err = new AuthErr('sign-in-required', 'Microsoft To-Do needs you to sign in again', 'invalid_grant');
    const n = decideSyncFailureNotice('Microsoft To-Do', 'ms-todo', err, { consecutiveFailures: 1 });
    expect(n.level).toBe('sign-in');
    expect(n.title).toBe('Microsoft To-Do needs you to sign in again');
    expect(n.body).toContain('invalid_grant');
    expect(n.body).toContain('retrying will not fix this');
    expect(n.action).toEqual({ label: 'Sign in', to: '/apps?plugin=ms-todo' });
    expect(n.code).toBe('invalid_grant');
  });

  it('sign-in-required with an authHint: the card says how to sign in (a command only the person can run)', () => {
    const err = Object.assign(new AuthErr('sign-in-required', 'auth expired (HTTP 302 redirect)', 'sso_lapsed'), {
      authHint: "  Run 'sso-login' in a terminal to sign in again.  ",
    });
    const n = decideSyncFailureNotice('Acme', 'acme', err, { consecutiveFailures: 2 });
    expect(n.level).toBe('sign-in');
    expect(n.needsYou).toBe('sign-in');
    expect(n.body).toBe(
      "Acme could not renew its credential (sso_lapsed). Sync is paused until you sign in; retrying will not fix this. Run 'sso-login' in a terminal to sign in again.",
    );
    // The hint names a step Walnut cannot run, so no Sign in button pretends to.
    expect(n.action).toBeUndefined();
    const multi = Object.assign(new AuthErr('sign-in-required', 'x'), { authHint: "Run\n  'sso-login'\tagain." });
    expect(decideSyncFailureNotice('Acme', 'acme', multi, { consecutiveFailures: 1 }).body).toMatch(/ Run 'sso-login' again\.$/);
    // A non-string hint is ignored, never printed.
    const odd = Object.assign(new AuthErr('sign-in-required', 'x'), { authHint: 42 });
    expect(decideSyncFailureNotice('Acme', 'acme', odd, { consecutiveFailures: 1 }).body)
      .toBe('Acme could not renew its credential. Sync is paused until you sign in; retrying will not fix this.');
  });

  it('unreachable: quiet until the provider has not answered for UNREACHABLE_CARD_AFTER_MS awake, then an outage card', () => {
    const err = new AuthErr('unreachable', 'token endpoint 503', 'service_unavailable');
    const t0 = Date.parse('2026-12-02T01:54:00Z');
    const awake = (from: number, to: number) => to - from;
    const since = new Date(t0).toISOString();
    // A streak of minutes (2026-12-02: socket hang-ups for six minutes) is no card, however many ticks.
    for (const n of [1, REPEATING_THRESHOLD, 12, 200]) {
      expect(decideSyncFailureNotice('Microsoft To-Do', 'ms-todo', err, { consecutiveFailures: n, unreachableSince: since }, t0 + 6 * 60_000, awake).level, `tick ${n}`).toBe('none');
    }
    // Without a known start the length is unknown: no card.
    expect(decideSyncFailureNotice('Microsoft To-Do', 'ms-todo', err, { consecutiveFailures: 50 }, t0, awake).level).toBe('none');
    // Time asleep does not count: eight hours asleep plus ten minutes awake is still quiet.
    const slept = (from: number, to: number) => Math.max(0, to - from - 8 * 60 * 60_000);
    expect(decideSyncFailureNotice('Microsoft To-Do', 'ms-todo', err, { consecutiveFailures: 30, unreachableSince: since }, t0 + 8 * 60 * 60_000 + 10 * 60_000, slept).level).toBe('none');
    // Long enough, awake: the card says how long, and that the sign-in is fine.
    const n = decideSyncFailureNotice('Microsoft To-Do', 'ms-todo', err, { consecutiveFailures: 240, unreachableSince: since }, t0 + UNREACHABLE_CARD_AFTER_MS, awake);
    expect(n.level).toBe('repeating');
    expect(n.title).toBe('Microsoft To-Do sync keeps failing');
    expect(n.body).toBe("Microsoft To-Do has not been reachable for about 2 hours. Check this machine's network or VPN, or the plugin's settings; sync keeps retrying on its own.");
    expect(n.body).not.toMatch(/sign in again|auth/i);
    expect(n.action).toEqual({ label: 'Open Settings', to: '/apps?plugin=ms-todo' });
  });

  it('a streak that mixes kinds counts each on its own clock (four unreachable ticks, then one untagged, is no card)', () => {
    const t0 = Date.parse('2026-12-02T01:00:00Z');
    for (let i = 0; i < 4; i++) recordSyncFailure('p', new AuthErr('unreachable', 'reset'), new Date(t0 + i * 30_000));
    const h = recordSyncFailure('p', new Error('Graph GET returned garbage'), new Date(t0 + 4 * 30_000));
    expect(h.consecutiveFailures).toBe(5);
    expect(h.otherFailures).toBe(1);
    expect(decideSyncFailureNotice('Acme', 'acme', new Error('Graph GET returned garbage'), h, t0 + 5 * 30_000).level).toBe('none');
  });

  it('untagged failures count only in a row: an unreachable tick between them starts the count again', () => {
    const t0 = Date.parse('2026-12-02T01:00:00Z');
    let h = getSyncHealth('p');
    for (let i = 0; i < 4; i++) h = recordSyncFailure('p', new Error('bug'), new Date(t0 + i * 30_000));
    expect(h!.otherFailures).toBe(4);
    h = recordSyncFailure('p', new AuthErr('unreachable', 'reset'), new Date(t0 + 4 * 30_000));
    expect(h.otherFailures).toBe(0);
    h = recordSyncFailure('p', new Error('bug'), new Date(t0 + 5 * 30_000));
    expect(decideSyncFailureNotice('Acme', 'acme', new Error('bug'), h, t0 + 6 * 30_000).level).toBe('none');
  });

  it('an answer ends the outage: a 500 between two resets starts its clock again', () => {
    const awake = (from: number, to: number) => to - from;
    const t0 = Date.parse('2026-12-02T09:00:00Z');
    recordSyncFailure('p', new AuthErr('unreachable', 'reset'), new Date(t0), awake);
    recordSyncFailure('p', new Error('HTTP 500'), new Date(t0 + 60_000), awake);
    expect(getSyncHealth('p')!.unreachableSince).toBeUndefined();
    const h = recordSyncFailure('p', new AuthErr('unreachable', 'reset'), new Date(t0 + 3 * 60 * 60_000), awake);
    expect(h.unreachableSince).toBe(new Date(t0 + 3 * 60 * 60_000).toISOString());
    expect(decideSyncFailureNotice('Acme', 'acme', new AuthErr('unreachable', 'reset'), h, t0 + 3 * 60 * 60_000, awake).level).toBe('none');
  });

  it('a streak not seen for UNREACHABLE_GAP_MS is over: a week switched off is no week-long outage', () => {
    const awake = (from: number, to: number) => to - from;
    const t0 = Date.parse('2026-12-01T17:00:00Z');
    recordSyncFailure('p', new AuthErr('unreachable', 'dns'), new Date(t0), awake);
    const later = t0 + UNREACHABLE_GAP_MS + 60_000;
    const h = recordSyncFailure('p', new AuthErr('unreachable', 'dns'), new Date(later), awake);
    expect(h.unreachableSince).toBe(new Date(later).toISOString());
    // Within the gap the streak goes on.
    const h2 = recordSyncFailure('p', new AuthErr('unreachable', 'dns'), new Date(later + 60_000), awake);
    expect(h2.unreachableSince).toBe(new Date(later).toISOString());
  });

  it('the unreachable start is the first unreachable failure, kept through the streak and cleared by a success', () => {
    recordSyncFailure('p', new AuthErr('unreachable', 'b'), new Date('2026-12-02T01:00:00Z'));
    recordSyncFailure('p', new AuthErr('unreachable', 'c'), new Date('2026-12-02T01:10:00Z'));
    expect(getSyncHealth('p')!.unreachableSince).toBe('2026-12-02T01:00:00.000Z');
    recordSyncSuccess('p', new Date('2026-12-02T02:00:00Z'));
    expect(getSyncHealth('p')!.unreachableSince).toBeUndefined();
    expect(getSyncHealth('p')!.otherFailures).toBe(0);
    recordSyncFailure('p', new AuthErr('unreachable', 'd'), new Date('2026-12-02T03:00:00Z'));
    expect(getSyncHealth('p')!.unreachableSince).toBe('2026-12-02T03:00:00.000Z');
  });

  it('unclassified: same threshold, the error line as the body, no sign-in advice', () => {
    const err = new Error('Graph API GET /me/todo/lists returned 500: boom\n  at x');
    expect(decideSyncFailureNotice('Acme', 'acme', err, { consecutiveFailures: 2 }).level).toBe('none');
    const n = decideSyncFailureNotice('Acme', 'acme', err, { consecutiveFailures: 7 });
    expect(n.level).toBe('repeating');
    expect(n.body).toBe('7 sync attempts in a row have failed: Graph API GET /me/todo/lists returned 500: boom');
    expect(n.action).toBeUndefined();
  });

  it('not-configured: one card pointing at Settings, immediately', () => {
    const err = new AuthErr('not-configured', 'Microsoft To-Do has no client_id yet.');
    const n = decideSyncFailureNotice('Microsoft To-Do', 'ms-todo', err, { consecutiveFailures: 1 });
    expect(n.level).toBe('not-configured');
    expect(n.title).toBe('Microsoft To-Do is not set up yet');
    expect(n.body).toBe('Microsoft To-Do has no client_id yet.');
    expect(n.action?.label).toBe('Open Settings');
  });

  it('a non-Error throw is still classified (as unclassified) and rendered', () => {
    const n = decideSyncFailureNotice('Acme', 'acme', 'stringy', { consecutiveFailures: REPEATING_THRESHOLD });
    expect(n.level).toBe('repeating');
    expect(n.body).toContain('stringy');
  });
});

describe('reconcileCardWanted', () => {
  it('wants the card only for an ESCALATED failure while the delta loop is healthy', () => {
    expect(reconcileCardWanted({ status: 'failed', escalate: true }, { consecutiveFailures: 0 })).toBe(true);
    expect(reconcileCardWanted({ status: 'failed', escalate: true }, undefined)).toBe(true);
    expect(reconcileCardWanted({ status: 'failed', escalate: false }, { consecutiveFailures: 0 })).toBe(false);
    expect(reconcileCardWanted({ status: 'failed' }, { consecutiveFailures: 0 })).toBe(false);
    expect(reconcileCardWanted({ status: 'completed' }, { consecutiveFailures: 0 })).toBe(false);
  });

  it('stays quiet while the delta loop is mid-streak: that card already names the cause', () => {
    // 2026-10-05: an expired sign-in raised "sync keeps failing" AND "full sync
    // keeps failing" under one recovery key, the same cause reported twice.
    recordSyncFailure('p', new AuthErr('sign-in-required', 'expired'));
    expect(reconcileCardWanted({ status: 'failed', escalate: true }, getSyncHealth('p'))).toBe(false);
    recordSyncSuccess('p');
    expect(reconcileCardWanted({ status: 'failed', escalate: true }, getSyncHealth('p'))).toBe(true);
  });
});

describe('decideConnectionNotice', () => {
  it('raises the sign-in card once while the state stays sign-in-required, then recovers when it leaves', () => {
    const watch = { noticed: false };
    const first = decideConnectionNotice('Microsoft To-Do', 'ms-todo', {
      state: 'sign-in-required', detail: 'Microsoft refused to renew the credential (invalid_grant). Sync still works until 14:32; sign in before then.',
    }, watch);
    expect(first.notice?.level).toBe('sign-in');
    expect(first.notice?.title).toBe('Microsoft To-Do needs you to sign in again');
    // The plugin's own sentence is the body: it knows until when sync still works.
    expect(first.notice?.body).toContain('until 14:32');
    expect(first.notice?.action).toEqual({ label: 'Sign in', to: '/apps?plugin=ms-todo' });
    expect(watch.noticed).toBe(true);

    // Same state again: nothing new to say.
    const again = decideConnectionNotice('Microsoft To-Do', 'ms-todo', { state: 'sign-in-required' }, watch);
    expect(again.notice).toBeUndefined();
    expect(again.recovered).toBe(false);

    // The human is mid-flow: the card stays up.
    const mid = decideConnectionNotice('Microsoft To-Do', 'ms-todo', { state: 'signing-in' }, watch);
    expect(mid.notice).toBeUndefined();
    expect(mid.recovered).toBe(false);
    expect(watch.noticed).toBe(true);

    // Signed in: retire the card.
    const done = decideConnectionNotice('Microsoft To-Do', 'ms-todo', { state: 'connected' }, watch);
    expect(done.recovered).toBe(true);
    expect(watch.noticed).toBe(false);

    // Healthy and nothing was up: nothing to recover either.
    expect(decideConnectionNotice('Microsoft To-Do', 'ms-todo', { state: 'connected' }, watch).recovered).toBe(false);
  });

  it('falls back to a generic body when the plugin gave no detail, and ignores a missing status', () => {
    const watch = { noticed: false };
    const n = decideConnectionNotice('Acme', 'acme', { state: 'sign-in-required' }, watch);
    expect(n.notice?.body).toBe('Acme could not renew its credential. Sign in again before sync stops.');
    expect(decideConnectionNotice('Acme', 'acme', null, { noticed: true })).toEqual({ recovered: false });
  });
});
