/**
 * Unit tests for the turn-complete summary TRAILING DEBOUNCE.
 *
 * The summary work (session self-report via side_question) must NOT run on every
 * turn during an interactive burst. Instead turnCompleteTriageHook arms a
 * per-session timer; the work (runTriage → askSideQuestion) fires ONCE only after
 * the session has been quiet for config.agent.triage.debounce_minutes.
 *
 * These tests assert the SCHEDULING — when (and how many times) the session is
 * asked for a self-report. They complement turn-complete-self-report and
 * taskless-session-no-triage, which call runTriage directly to assert the work.
 *
 * We use REAL timers with a short fractional-minute window (not fake timers): the fire
 * path (runTriage) does real fs I/O before it emits, which fake timers can't flush
 * deterministically. A ~250ms window keeps the whole file fast (<3s).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';
import { vi } from 'vitest';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-triage-debounce'));

import { WALNUT_HOME } from '../../src/constants.js';
import { sessionRunner } from '../../src/providers/claude-code-session.js';
import { addTask } from '../../src/core/task-manager.js';
import { updateConfig } from '../../src/core/config-manager.js';
import { turnCompleteTriageHook, messageSendTriageHook, __setTriageTurnWait } from '../../src/core/session-hooks/builtins.js';
import type { OnTurnCompletePayload, OnMessageSendPayload } from '../../src/core/session-hooks/types.js';
import { isReportPending } from '../../src/core/sessions/report-pending.js';
import { STATUS_SETTLE_MS } from '../../src/core/sessions/status-question.js';
import { sentByPerson } from '../../src/core/sessions/send-sent-by.js';
import { sendSourcesInSrc } from '../helpers/send-sources.js';
import type { Task } from '../../src/core/types.js';

// Short real-time window, large enough that the fire path's fs I/O (~tens of ms) is
// negligible against it. 0.01 min = 600ms. Tests wait with wide margins around it.
const DEBOUNCE_MIN = 0.01;
const DEBOUNCE_MS = Math.round(DEBOUNCE_MIN * 60_000); // 600ms

let taskId: string;
let task: Task;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Register a fake live session. runTriage's fire path calls its askSideQuestion —
 *  that call IS the observable "the debounced work ran" signal now (no subagent is
 *  dispatched anymore). Returning a full five-section self-report keeps the fire
 *  path realistic (note assemble + persist), though these tests only count the asks. */
const FAKE_REPORT = `EXEC_SUMMARY: Debounce test task summary.
GOAL: unchanged
CONTEXT: unchanged
PROGRESS: unchanged
WORK_LOG: append: debounce test fire
RECAP: Debounce test fired.
WHAT_I_DID: nothing real.
STATUS: succeeded
PHASE_SIGNAL: reconfirmed
NEXT_STEPS: none
BLOCKERS: none
USER_INTENT: autonomous
VERIFIED: not-applicable`;

const fakeSessions = new Map<string, { askSideQuestion: ReturnType<typeof vi.fn> }>();

function registerFakeSession(sid: string) {
  const fake = {
    sessionId: sid,
    askSideQuestion: vi.fn(async () => FAKE_REPORT),
    detach: () => {},
    kill: () => {},
    get active() { return false; },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (sessionRunner as any).sessions.set(sid, fake);
  fakeSessions.set(sid, fake);
  return fake;
}

/** The per-session fire count = how many times the debounced work asked the session. */
function captureDispatches(): { sessionIds: string[]; firedFor: (sid: string) => number } {
  return {
    get sessionIds() {
      return [...fakeSessions.entries()].flatMap(([sid, f]) =>
        Array(f.askSideQuestion.mock.calls.length).fill(sid) as string[]);
    },
    firedFor: (sid: string) => fakeSessions.get(sid)?.askSideQuestion.mock.calls.length ?? 0,
  };
}

function turnPayload(sid: string): OnTurnCompletePayload {
  return {
    sessionId: sid,
    taskId,
    task,
    session: { provider: 'claude-code', cwd: '/tmp/x' } as OnTurnCompletePayload['session'],
    result: 'done',
    totalCost: 0,
    duration: 1,
    turnIndex: 1,
  } as OnTurnCompletePayload;
}

// A user message-send payload. The message-send hook's ENTIRE job is now
// cancelPendingTriage — it never dispatches a subagent (the per-message triage agent
// was removed) — so this cleanly cancels the pending turn-complete triage.
function messagePayload(sid: string): OnMessageSendPayload {
  return {
    sessionId: sid,
    taskId: undefined,
    task: undefined,
    session: { provider: 'claude-code', cwd: '/tmp/x' } as OnMessageSendPayload['session'],
    message: 'follow-up question',
    isResume: true,
    source: 'ui',
  } as OnMessageSendPayload;
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  const created = await addTask({ title: 'debounce task' });
  taskId = created.task.id;
  task = created.task;
  // Persist a short debounce window so the hook reads it (not the 3-min default).
  await updateConfig({ agent: { triage: { debounce_minutes: DEBOUNCE_MIN, notify_mode: 'off' } } });
});

afterAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

beforeEach(() => {
  fakeSessions.clear();
});

afterEach(() => {
  fakeSessions.clear();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const map = (sessionRunner as any).sessions as Map<string, unknown>;
  for (const k of [...map.keys()]) if (k.startsWith('dbnc-')) map.delete(k);
});

describe('turn-complete triage: trailing debounce', () => {
  it('does NOT dispatch until the quiet window elapses, then fires exactly once', async () => {
    const sid = 'dbnc-single';
    registerFakeSession(sid);
    const cap = captureDispatches();

    await turnCompleteTriageHook.handler!(turnPayload(sid));
    // Armed but not fired — still inside the window.
    await sleep(DEBOUNCE_MS / 2);
    expect(cap.firedFor(sid)).toBe(0);

    // Cross the threshold (+ slack for the async fire path's fs I/O) → fires once.
    await sleep(DEBOUNCE_MS * 2);
    expect(cap.firedFor(sid)).toBe(1);
  });

  it('marks the report pending from the turn end until its status answer settles (the task status waits on it)', async () => {
    const sid = 'dbnc-pending';
    registerFakeSession(sid);
    await turnCompleteTriageHook.handler!(turnPayload(sid));
    expect(isReportPending(sid)).toBe(true);
    // The summary ran, but a native session's status is the status question's (status-question.ts):
    // the summary leaves the mark alone, and the question goes once the turn stays quiet.
    await sleep(DEBOUNCE_MS * 3);
    expect(fakeSessions.get(sid)!.askSideQuestion).toHaveBeenCalledTimes(1);
    expect(isReportPending(sid)).toBe(true);
    await sleep(STATUS_SETTLE_MS - DEBOUNCE_MS * 3 + 1500);
    expect(fakeSessions.get(sid)!.askSideQuestion).toHaveBeenCalledTimes(2);
    expect(isReportPending(sid)).toBe(false);
  });

  it('a user message-send clears the pending report with the timer', async () => {
    const sid = 'dbnc-pending-cancel';
    registerFakeSession(sid);
    await turnCompleteTriageHook.handler!(turnPayload(sid));
    expect(isReportPending(sid)).toBe(true);
    await messageSendTriageHook.handler!(messagePayload(sid));
    expect(isReportPending(sid)).toBe(false);
  });

  it('collapses a burst of turn-completes into a single dispatch', async () => {
    const sid = 'dbnc-burst';
    registerFakeSession(sid);
    const cap = captureDispatches();

    // Three rapid turn-completes, each inside the window — each re-arms the timer.
    await turnCompleteTriageHook.handler!(turnPayload(sid));
    await sleep(DEBOUNCE_MS / 3);
    await turnCompleteTriageHook.handler!(turnPayload(sid));
    await sleep(DEBOUNCE_MS / 3);
    await turnCompleteTriageHook.handler!(turnPayload(sid));

    // Nothing fired yet (the last arm reset the clock; only ~2/3 window elapsed).
    expect(cap.firedFor(sid)).toBe(0);

    // Only after a full quiet window from the LAST turn does it fire — once.
    await sleep(DEBOUNCE_MS * 2);
    expect(cap.firedFor(sid)).toBe(1);
  });

  it('a user message-send cancels the pending triage', async () => {
    const sid = 'dbnc-cancel';
    registerFakeSession(sid);
    const cap = captureDispatches();

    await turnCompleteTriageHook.handler!(turnPayload(sid));
    await sleep(DEBOUNCE_MS / 2); // partway into the window
    // User resumes interaction → must cancel the pending triage. Taskless message
    // payload so the message-send hook only cancels and does not dispatch its own.
    await messageSendTriageHook.handler!(messagePayload(sid));

    // Even well past the original window, the cancelled turn-complete triage never fires.
    await sleep(DEBOUNCE_MS * 3);
    expect(cap.firedFor(sid)).toBe(0);
  });

  it('a send Walnut makes on its own (every automated source in src) never cancels the pending summary', async () => {
    // 2026-12-10: only a person's words end this turn's summary; a Walnut send that started no turn
    // dropped the report of the turn that just ended (the status of an ACP engine rides it).
    const sid = 'dbnc-automated-send';
    registerFakeSession(sid);
    const cap = captureDispatches();
    const automated = sendSourcesInSrc().filter((s) => !sentByPerson(s));
    expect(automated).toContain('nothing-wakes');
    await turnCompleteTriageHook.handler!(turnPayload(sid));
    for (const source of [...automated, undefined]) {
      await messageSendTriageHook.handler!({ ...messagePayload(sid), source } as OnMessageSendPayload);
    }
    await sleep(DEBOUNCE_MS * 3);
    expect(cap.firedFor(sid)).toBe(1);
  });

  /** The summary's window ended and it found the session's turn running (its fire asked). */
  async function windowEndedOnRunningTurn(sid: string): Promise<void> {
    const asked = vi.spyOn(sessionRunner, 'isTurnRunning');
    try {
      await vi.waitFor(() => expect(asked.mock.calls.some(([id]) => id === sid)).toBe(true), { timeout: DEBOUNCE_MS * 6, interval: 20 });
    } finally { asked.mockRestore(); }
  }

  it('a turn running when the window ends is not summarized mid-turn; it is once the turn is over', async () => {
    const sid = 'dbnc-turn-running';
    registerFakeSession(sid);
    const cap = captureDispatches();
    const active = (sessionRunner as unknown as { activeProcessing: Set<string> }).activeProcessing;
    __setTriageTurnWait({ recheckMs: DEBOUNCE_MS });
    try {
      await turnCompleteTriageHook.handler!(turnPayload(sid));
      active.add(sid);
      try {
        await windowEndedOnRunningTurn(sid);
        expect(cap.firedFor(sid)).toBe(0);
      } finally { active.delete(sid); }
      await vi.waitFor(() => expect(cap.firedFor(sid)).toBe(1), { timeout: DEBOUNCE_MS * 6, interval: 20 });
    } finally { __setTriageTurnWait(); }
  });

  it('a turn read as running past the wait limit (a stuck engine activity) is summarized anyway', async () => {
    const sid = 'dbnc-turn-stuck';
    registerFakeSession(sid);
    const cap = captureDispatches();
    const active = (sessionRunner as unknown as { activeProcessing: Set<string> }).activeProcessing;
    __setTriageTurnWait({ recheckMs: DEBOUNCE_MS / 2, maxMs: DEBOUNCE_MS });
    await turnCompleteTriageHook.handler!(turnPayload(sid));
    active.add(sid);
    try {
      await vi.waitFor(() => expect(cap.firedFor(sid)).toBe(1), { timeout: DEBOUNCE_MS * 8, interval: 20 });
    } finally { active.delete(sid); __setTriageTurnWait(); }
  });

  it('a turn end while it waits on a running turn summarizes once', async () => {
    const sid = 'dbnc-turn-end-during-wait';
    registerFakeSession(sid);
    const cap = captureDispatches();
    const active = (sessionRunner as unknown as { activeProcessing: Set<string> }).activeProcessing;
    __setTriageTurnWait({ recheckMs: DEBOUNCE_MS });
    try {
      await turnCompleteTriageHook.handler!(turnPayload(sid));
      active.add(sid);
      await windowEndedOnRunningTurn(sid);
      active.delete(sid);
      await turnCompleteTriageHook.handler!(turnPayload(sid));
      await vi.waitFor(() => expect(cap.firedFor(sid)).toBe(1), { timeout: DEBOUNCE_MS * 6, interval: 20 });
      await sleep(DEBOUNCE_MS * 3);
      expect(cap.firedFor(sid)).toBe(1);
    } finally { active.delete(sid); __setTriageTurnWait(); }
  });

  it('message-send hook dispatches NO subagent (per-message triage removed)', async () => {
    const sid = 'dbnc-no-dispatch';
    registerFakeSession(sid);
    const cap = captureDispatches();

    // A user message-send with a real taskId — historically this would have dispatched
    // the message-send-triage subagent. It must now dispatch nothing.
    await messageSendTriageHook.handler!({
      sessionId: sid,
      taskId,
      task,
      session: { provider: 'claude-code', cwd: '/tmp/x' } as OnMessageSendPayload['session'],
      message: 'switch direction: do X instead',
      isResume: true,
      source: 'ui',
    } as OnMessageSendPayload);

    await sleep(DEBOUNCE_MS * 2);
    expect(cap.firedFor(sid)).toBe(0);
  });

  it('keeps separate timers per session (no cross-talk)', async () => {
    const sidA = 'dbnc-a';
    const sidB = 'dbnc-b';
    registerFakeSession(sidA);
    registerFakeSession(sidB);
    const cap = captureDispatches();

    await turnCompleteTriageHook.handler!(turnPayload(sidA));
    await sleep(DEBOUNCE_MS / 2);
    await turnCompleteTriageHook.handler!(turnPayload(sidB)); // B armed half a window later

    // A's window elapses first → A fires, B still pending.
    await sleep(DEBOUNCE_MS); // A: 1.5 windows (fired), B: 1 window (just firing)
    expect(cap.sessionIds).toContain(sidA);

    // Give B its full window too → B fires.
    await sleep(DEBOUNCE_MS * 2);
    expect(cap.sessionIds).toContain(sidB);
  });
});
