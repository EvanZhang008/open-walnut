/**
 * Permanent vs transient delivery-failure classification
 * (src/providers/delivery-failure.ts).
 *
 * The verdict decides whether a failed batch is reverted to 'pending' (retried on
 * every boot and every daemon reconnect, forever) or PARKED. Both directions have
 * a real cost, so this pins the boundary:
 *   - too narrow → a deleted working folder keeps looping and re-notifying
 *     (12-day-old messages re-firing two error cards per deploy)
 *   - too wide → a plain ssh outage strands a message the user must retry by hand
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BudgetCheckingError, BudgetPausedError, CopyRefusedError, classifyDeliveryFailure, heldByAnotherProcess, holderKindOf, holderPidOf, isPermanentDeliveryFailure, isDaemonCommandOutcomeUnknown, sendMayHaveLanded, SessionHeldElsewhereError } from '../../src/providers/delivery-failure.js';
import { isHeldElsewhereReason } from '../../src/core/sessions/undelivered-requests.js';
import { LINK_FAILURE_KINDS, markLinkFailure, type LinkFailureKind } from '../../src/providers/link-failure.js';
import { codedRefusalOf } from '../../src/lib/coded-refusal.js';
import { CwdMissingError } from '../../src/providers/cwd-check.js';
import { SessionStopSupersededError } from '../../src/core/sessions/session-stop.js';

describe('classifyDeliveryFailure — permanent', () => {
  it('parks a budget refusal rather than automatically resuming it on reconnect', () => {
    expect(classifyDeliveryFailure(new BudgetPausedError())).toMatchObject({ kind: 'permanent', code: 'budget_paused' });
    expect(classifyDeliveryFailure(new Error('Daemon start failed: budget_paused'))).toMatchObject({ kind: 'permanent', code: 'budget_paused' });
  });
  it('never parks a send whose budget is still being checked', () => {
    expect(classifyDeliveryFailure(new BudgetCheckingError())).toMatchObject({ kind: 'transient' });
    expect(classifyDeliveryFailure(new Error('Daemon start failed: budget_checking')).kind).toBe('transient');
  });
  it('parks a superseded send rather than resuming it on reconnect', () => {
    expect(classifyDeliveryFailure(new SessionStopSupersededError('Session stopped')))
      .toEqual({ kind: 'permanent', code: 'session_stopped', reason: 'Session stopped' });
    expect(classifyDeliveryFailure(new Error('Session stopped')).kind).toBe('transient');
  });
  it('recognizes the cwd pre-flight error BY CLASS (no string matching needed)', () => {
    const verdict = classifyDeliveryFailure(new CwdMissingError('Working directory no longer exists: /tmp/gone'));
    expect(verdict.kind).toBe('permanent');
    expect(verdict.code).toBe('cwd_missing');
    // The reason is stored on the parked row and shown to the user, so it must
    // still name the directory.
    expect(verdict.reason).toContain('/tmp/gone');
  });

  it('recognizes the same failure arriving as a plain Error (local and remote wording)', () => {
    for (const message of [
      'Working directory no longer exists: /Users/dev/marina',
      'Working directory no longer exists on build-box: /home/dev/marina',
      'Working directory not set',
    ]) {
      expect(classifyDeliveryFailure(new Error(message)).code).toBe('cwd_missing');
    }
  });

  it('treats a session with no record left to --resume as permanent', () => {
    const verdict = classifyDeliveryFailure(new Error('No active session found for session ID: abc-123'));
    expect(verdict.kind).toBe('permanent');
    expect(verdict.code).toBe('session_missing');
  });
});

describe('classifyDeliveryFailure: a copy that may not be made (an untouched fork forked again)', () => {
  it('parks it by its class, a router\'s conversation and an unread scope under their own codes', () => {
    expect(classifyDeliveryFailure(new CopyRefusedError('scoped'))).toMatchObject({ kind: 'permanent', code: 'area_scoped' });
    expect(classifyDeliveryFailure(new CopyRefusedError('unreadable'))).toMatchObject({ kind: 'permanent', code: 'scope_unreadable' });
  });
  it('reads the same refusal come back as its words alone, never a message that only quotes them', () => {
    expect(classifyDeliveryFailure(new Error(new CopyRefusedError('scoped').message))).toMatchObject({ kind: 'permanent', code: 'area_scoped' });
    expect(classifyDeliveryFailure(new Error(new CopyRefusedError('unreadable').message))).toMatchObject({ kind: 'permanent', code: 'scope_unreadable' });
    expect(classifyDeliveryFailure(new Error(`ssh: connection refused while saying "${new CopyRefusedError('scoped').message}"`)).kind).toBe('transient');
  });
  it('is a refusal by rule at every door: its status, and the code the copy controls answer it under', () => {
    expect(codedRefusalOf(new CopyRefusedError('scoped'))).toMatchObject({ status: 409, code: 'area_scoped' });
    expect(codedRefusalOf(new CopyRefusedError('unreadable'))).toMatchObject({ status: 409, code: 'scope_unreadable' });
    // Never the `why` a host's start route copies from an error into its answer (session-channel/host-routes.ts).
    expect('why' in new CopyRefusedError('scoped')).toBe(false);
  });
  it('the sentence a person reads says what to do, with no code in it', () => {
    expect(new CopyRefusedError('unreadable').message).toMatch(/could not be read here\. Try again in a moment\.$/);
    expect(new CopyRefusedError('scoped').message).toBe('A scoped conversation cannot be copied into another task');
  });
});

describe('classifyDeliveryFailure — transient (keeps the current retry behavior)', () => {
  it('leaves every connectivity/resource failure retryable', () => {
    for (const message of [
      'daemon start failed: publickey denied (simulated host outage)',
      'Local daemon not running',
      'ssh: connect to host build-box port 22: Connection refused',
      'daemon command timed out after 45000ms',
      'spawn EMFILE',
      'WebSocket closed before the response was received',
    ]) {
      const verdict = classifyDeliveryFailure(new Error(message));
      expect(verdict.kind, message).toBe('transient');
      expect(verdict.code).toBeUndefined();
      expect(isPermanentDeliveryFailure(new Error(message))).toBe(false);
    }
  });

  it('never throws on a non-Error, and always produces a usable reason', () => {
    expect(classifyDeliveryFailure(undefined)).toEqual({ kind: 'transient', reason: 'delivery failed' });
    expect(classifyDeliveryFailure('   ').reason).toBe('delivery failed');
    expect(classifyDeliveryFailure({ toString: () => 'weird thing' }).reason).toBe('weird thing');
  });

  it('caps the reason so it cannot bloat the queue row or the UI label', () => {
    const verdict = classifyDeliveryFailure(new Error('x'.repeat(5_000)));
    expect(verdict.reason.length).toBeLessThanOrEqual(300);
  });
});

// ═══════════════════════════════════════════════════════════════════
//  isDaemonCommandOutcomeUnknown — a connection-class failure means the
//  command may STILL execute daemon-side (inc-1787511363340: a `start`
//  that "failed" this way spawned 15s later). Unknown ≠ failed.
// ═══════════════════════════════════════════════════════════════════

describe('isDaemonCommandOutcomeUnknown', () => {
  it('matches the three shapes DaemonConnection.send() produces', () => {
    expect(isDaemonCommandOutcomeUnknown(
      new Error('daemon command timeout: start (30000ms) [traceId=2956aa25]'),
    )).toBe(true);
    expect(isDaemonCommandOutcomeUnknown(
      new Error('DaemonConnection not connected to __local__'),
    )).toBe(true);
    // The socket went with the command pending: the daemon may have run it.
    const lost = new Error('daemon command lost: start: connection closed before devbox answered [traceId=2956aa25]');
    expect(isDaemonCommandOutcomeUnknown(lost)).toBe(true);
    expect(sendMayHaveLanded(lost)).toBe(true);
    expect(classifyDeliveryFailure(lost).kind).toBe('transient');
  });

  it("goes by the link's own tag, whatever the words", () => {
    const failed = (kind: LinkFailureKind) => markLinkFailure(new Error('connection closed'), kind);
    expect(LINK_FAILURE_KINDS.map((k) => [k, isDaemonCommandOutcomeUnknown(failed(k))])).toEqual([['no-link', false], ['lost', true], ['no-answer', true]]);
  });

  it('matches the failure-cache shape a RETRY surfaces after an earlier timeout', () => {
    expect(isDaemonCommandOutcomeUnknown(
      new Error('Connection to __local__ failed 11s ago: Local daemon started (port 65164) but not responding to hello'),
    )).toBe(true);
  });

  it('a definite daemon verdict is NOT unknown — the daemon answered', () => {
    for (const message of [
      'Daemon start failed on host "devbox": cwd missing',
      'Daemon spawn failed on host "devbox": no PID returned (cwd: "/gone")',
      'Session working directory no longer exists',
      'spawn EMFILE',
    ]) {
      expect(isDaemonCommandOutcomeUnknown(new Error(message)), message).toBe(false);
    }
  });

  it('non-Error inputs are never unknown-outcome', () => {
    expect(isDaemonCommandOutcomeUnknown('daemon command timeout: start')).toBe(false);
    expect(isDaemonCommandOutcomeUnknown(undefined)).toBe(false);
  });
});


describe('classifyDeliveryFailure — the host refuses the session (another process holds it)', () => {
  const TERMINAL = 'start: this session already has a running CLI (pid 4087, started by a process no Walnut daemon recorded); not started a second time'
  it('parks it with plain words: the user is in it in a terminal, the task is fine, the message waits', () => {
    const err = new SessionHeldElsewhereError('devbox', 'session_live', holderPidOf(TERMINAL), holderKindOf(TERMINAL));
    const verdict = classifyDeliveryFailure(err);
    expect(verdict).toMatchObject({ kind: 'permanent', code: 'session_live' });
    expect(verdict.reason).toMatch(/^Not delivered yet: the user \(or someone\) has this session open in a terminal right now \(Claude Code pid 4087 on host "devbox"\)\./);
    expect(verdict.reason).toContain('The task is fine, not broken.');
    expect(verdict.reason).toContain('this message waits');
    expect(verdict.reason).toContain('Do not move the work elsewhere or close the task.');
    // Kept whole: people and agents decide what to do from it.
    expect(verdict.reason).toBe(err.message);
    expect(isHeldElsewhereReason(verdict.reason)).toBe(true);
  });
  it('another Walnut holding it is named as that, and this machine plainly', () => {
    const walnut = 'start: this session already has a running CLI (pid 9, started by the Walnut at /data/other); not started a second time';
    expect(holderKindOf(walnut)).toBe('walnut');
    // What an earlier process of the session left running is nobody's terminal (2026-12-29).
    const left = 'start: this session already has a running CLI (pid 20, started by an earlier process of this session that has ended); not started a second time';
    expect(heldByAnotherProcess(left)).toBe(true);
    const leftReason = classifyDeliveryFailure(new SessionHeldElsewhereError('devbox', 'session_live', holderPidOf(left), holderKindOf(left))).reason;
    expect(leftReason).toContain('pid 20');
    expect(leftReason).not.toMatch(/terminal|another Walnut/);
    const reason = classifyDeliveryFailure(new SessionHeldElsewhereError('__local__', 'session_live', 9, holderKindOf(walnut))).reason;
    expect(reason).toMatch(/^Not delivered yet: another Walnut runs this session right now \(Claude Code pid 9 on this machine\)/);
    expect(isHeldElsewhereReason(reason)).toBe(true);
    expect(classifyDeliveryFailure(new SessionHeldElsewhereError('box', 'session_other_walnut')).reason).toContain('belongs to another Walnut');
  });
  it('only a CLI another process started counts as held: not its own daemon, not a start in progress', () => {
    expect(heldByAnotherProcess(TERMINAL)).toBe(true);
    expect(heldByAnotherProcess('start: this session already has a running CLI (pid 5, started by this daemon); not started a second time')).toBe(false);
    expect(heldByAnotherProcess('start: another daemon is starting this session now (another Walnut daemon); not started twice')).toBe(false);
    // The start in progress as a host says it now, and the words a later version may use for the other two.
    expect(heldByAnotherProcess('start: this session already has a running CLI (pid 5, started by this host\'s Walnut server); not started a second time')).toBe(false);
    expect(heldByAnotherProcess('start: this session is being started now (by another Walnut server); not started twice')).toBe(false);
    expect(heldByAnotherProcess('start: this session already has a running CLI (pid 4087, started by a process no Walnut server recorded); not started a second time')).toBe(true);
    expect(holderKindOf('start: this session already has a running CLI (pid 4087, started by a process no Walnut server recorded); not started a second time')).toBe('terminal');
    expect(heldByAnotherProcess('start: this session already has a running CLI (pid 5, started by this Walnut server); not started a second time')).toBe(false);
    expect(heldByAnotherProcess(undefined)).toBe(false);
  });
  it('reads the holder words cli-owner-core.ts writes, taken from its source', () => {
    // The refusal is written on the host and read here, maybe by another version: a reword of "this daemon"
    // that this reader does not know would make a host's own CLI read as held by another process.
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/cli-owner-core.ts'), 'utf8');
    const said = (re: RegExp) => re.exec(src)?.[1].replace(/\\'/g, "'");
    const self = said(/holder\.self \? '((?:[^'\\]|\\.)+)'/);
    const unrecorded = said(/holder\.unrecorded \? '((?:[^'\\]|\\.)+)'/);
    expect(self).toBeTruthy();
    expect(unrecorded).toBeTruthy();
    expect(src).toContain('started by ${who}); not started a second time');
    const refusal = (who: string) => `start: this session already has a running CLI (pid 5, started by ${who}); not started a second time`;
    expect(heldByAnotherProcess(refusal(self!))).toBe(false);
    expect(heldByAnotherProcess(refusal(unrecorded!))).toBe(true);
    expect(holderKindOf(refusal(unrecorded!))).toBe('terminal');
    expect(holderKindOf(refusal('another Walnut server'))).toBe('walnut');
  });
  it('reads the holder pid only from a pid mention', () => {
    expect(holderPidOf('a running CLI (pid 12, started by')).toBe(12);
    expect(holderPidOf('no pid here')).toBeUndefined();
    expect(holderPidOf(undefined)).toBeUndefined();
  });
});
