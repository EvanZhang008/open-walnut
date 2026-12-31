/**
 * Derived "Waiting" display state.
 *
 * The CLI is THREE-state (running / idle / requires_action) but ProcessStatus
 * only surfaces two of them: on requires_action (paused on a permission /
 * ExitPlanMode approval prompt) process_status deliberately stays 'running',
 * so a badge based on it alone would show a green "Running" while the CLI is
 * blocked on a human click. A display-only 'waiting' state is derived from
 * process_status + pendingPermission; the /api/v1 ProcessStatus enum stays
 * frozen (iOS parses it).
 */

import { describe, it, expect } from 'vitest';
import { deriveDisplayStatus, waitingBadgeTitle, taskNeedsAction } from '../../web/src/utils/session-status';

describe('deriveDisplayStatus', () => {
  it('running + pendingPermission → waiting (not a fake Running)', () => {
    expect(deriveDisplayStatus('running', { requestId: 'r1' })).toBe('waiting');
  });

  it('idle + pendingPermission → waiting (not a calm Idle)', () => {
    // Turn-lifecycle races can leave the record 'idle' while an
    // AskUserQuestion sits unanswered, and an amber "Idle" badge would hide
    // the pending question. Staleness is cleared at the source
    // (control_cancel_request handler + attach cross-check + startup heal),
    // so a prompt on a live record is trustworthy and must surface.
    expect(deriveDisplayStatus('idle', { requestId: 'r1' })).toBe('waiting');
  });

  it('running/idle without a prompt keep their own state', () => {
    expect(deriveDisplayStatus('running', null)).toBe('running');
    expect(deriveDisplayStatus('running', undefined)).toBe('running');
    expect(deriveDisplayStatus('idle', null)).toBe('idle');
    expect(deriveDisplayStatus('idle', undefined)).toBe('idle');
  });

  it('a prompt on a dead (stopped/error) record does NOT mask that state', () => {
    // A permission prompt cannot outlive its CLI process: on a terminal
    // record it is stale by definition and must not hide the real state.
    expect(deriveDisplayStatus('error', { requestId: 'r1' })).toBe('error');
    expect(deriveDisplayStatus('stopped', { requestId: 'r1' })).toBe('stopped');
  });
});

describe('waitingBadgeTitle', () => {
  it('names the tool and the wait duration', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    const receivedAt = '2026-01-01T01:30:00Z';
    const title = waitingBadgeTitle({ toolName: 'ExitPlanMode', receivedAt }, now);
    expect(title).toContain('ExitPlanMode');
    expect(title).toMatch(/10h \d+m/); // 10.5h between receivedAt and now
  });

  it('degrades gracefully without a timestamp or tool name', () => {
    expect(waitingBadgeTitle({})).toBe('Waiting for approval: a tool');
  });
});

describe('taskNeedsAction (whole-row red tint)', () => {
  // The whole-row red tint is driven by the PHASE, not by task.unread. The
  // unread marker clears the moment the task is OPENED, so a tint based on it
  // would go quiet while the task is still at NEED_ACTION. taskNeedsAction
  // must ignore the unread marker entirely.
  const base = { id: 't1', title: 'x', status: 'in_progress', created_at: '', updated_at: '' } as never;

  it('NEED_ACTION needs action even when already read', () => {
    expect(taskNeedsAction({ ...(base as object), phase: 'NEED_ACTION', unread: false } as never)).toBe(true);
  });

  // NEED_ACTION is the ONE handed-back phase that tints the row; the retired
  // WAIT value must not bring the tint back.
  it('a retired WAIT value no longer needs action', () => {
    expect(taskNeedsAction({ ...(base as object), phase: 'WAIT' } as never)).toBe(false);
  });

  it('working / plain / done phases do not', () => {
    expect(taskNeedsAction({ ...(base as object), phase: 'IN_PROGRESS' } as never)).toBe(false);
    expect(taskNeedsAction({ ...(base as object), phase: 'TODO' } as never)).toBe(false);
    expect(taskNeedsAction({ ...(base as object), phase: 'COMPLETE' } as never)).toBe(false);
  });

  it('done status wins over a stale phase', () => {
    expect(taskNeedsAction({ ...(base as object), status: 'done', phase: 'NEED_ACTION' } as never)).toBe(false);
  });
});
