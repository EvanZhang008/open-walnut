/**
 * Integration test for the turn-complete summary flow (session self-report).
 *
 * 2026-07-18 redesign: the task NOTE is the single living document (canonical sections:
 * Executive Summary / User Request / Context / Progress / Work Log). The session answers
 * per-section (unchanged | append | content); code assembles + persists the NOTE,
 * derives the short task.summary from Executive Summary, and decides notify via
 * the PHASE_SIGNAL lookup (decideNotify). These tests prove that flow end-to-end
 * (fake live session, real hook code).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-turn-self-report'));

import { WALNUT_HOME } from '../../src/constants.js';
import { bus } from '../../src/core/event-bus.js';
import { sessionRunner } from '../../src/providers/claude-code-session.js';
import {
  addNote,
  addTask,
  compareAndSetNote,
  getTask,
  updateNote,
  updateSummary,
} from '../../src/core/task-manager.js';
import * as taskManager from '../../src/core/task-manager.js';
import * as nodeMemory from '../../src/core/artifacts/node-memory.js';
import { readMemoryFile, listMemoryFiles } from '../../src/core/sessions/memory-folder.js';
import { KEPT_ENTRIES_HEADER, NOTE_LEFT_OUT_FILE, parseNoteSections, splitNote } from '../../src/core/note-sections.js';
import { NOTE_REORG_CAP } from '../../src/core/note-budget.js';
// runTriage is the fire-path of turnCompleteTriageHook (the hook itself only
// trailing-debounces; the summary work lives in runTriage). These tests assert
// that work, so they call runTriage directly — the debounce timing is covered
// separately in session-hooks-triage-debounce.test.ts.
import { runTriage, __resetTriageRateLimiter, __clearTriageCooldown } from '../../src/core/session-hooks/builtins.js';
import type { OnTurnCompletePayload } from '../../src/core/session-hooks/types.js';
import type { Task } from '../../src/core/types.js';

// Distinct SID per scenario: the hook has a 5s per-(sessionId:taskId) cooldown,
// so sharing one SID would make the second test get skipped.
const SID_OK = 'self-report-session-ok';
const SID_FAIL = 'self-report-session-fail';
const SID_NOTIFY = 'self-report-session-notify';
const SID_DEDUP = 'self-report-session-dedup';
const SID_TIP = 'self-report-session-tip';

// Deliberately uses the legacy "## Goal" header: the assemble pass must both
// preserve its content and normalize the header to "## User Request".
const BASE_NOTE = `## Executive Summary
Adding a fallback for fork titles. Implementation done; verify pending.

## Goal
User request: make fork titles never show up blank.
Objective: Fork titles never render blank — normalizeLabel falls back to a heuristic title.

## Context
Forked tasks inherited empty labels when the source task had no explicit title.

## Progress
DONE implement — done
WIP verify — in progress

## Work Log
- Implemented normalizeLabel fallback in src/core/fork-title.ts; unit tests green.`;

const SAMPLE_REPORT = `EXEC_SUMMARY: Adding a fallback for fork titles. Implemented and unit-tested; e2e verify is next.
GOAL: unchanged
CONTEXT: unchanged
PROGRESS: DONE implement — done
WIP e2e verify — in progress
WORK_LOG: append: Ran the unit suite (green); next is /verify on an ephemeral server.
RECAP: Implemented the normalizeLabel fallback; tests green, e2e verify next.
WHAT_I_DID: Edited fork-title.ts to add normalizeLabel and a heuristic fallback.
STATUS: succeeded — build passes and unit tests are green.
PHASE_SIGNAL: implement-done
NEXT_STEPS: Run /verify on an ephemeral server.
BLOCKERS: none
USER_INTENT: workflow-command — user said "continue".
VERIFIED: assumed — have not run e2e yet.`;

const VERIFY_FAIL_REPORT = `EXEC_SUMMARY: Migrating session store to SQLite; cutover blocked on a parity failure.
GOAL: unchanged
CONTEXT: unchanged
PROGRESS: DONE dual-write — done
BLOCKED/WAIT cutover — blocked on timestamp precision
WORK_LOG: append: 48h parity verifier found 3 sessions diverging on last_active_at precision.
WHAT_I_DID: Ran the 48h parity verifier; found 3 sessions diverging on last_active_at precision.
STATUS: blocked — cutover cannot proceed without a decision.
PHASE_SIGNAL: verify-fail
NEXT_STEPS: Decide REAL/ms column vs accepting second precision.
BLOCKERS: timestamp precision decision
USER_INTENT: autonomous
VERIFIED: ran-and-saw-pass`;

function registerFakeSession(sid: string, askImpl: (q: string) => Promise<string>) {
  const fake = {
    sessionId: sid,
    askSideQuestion: vi.fn(askImpl),
    detach: () => {},
    kill: () => {},
    get active() { return false; },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (sessionRunner as any).sessions.set(sid, fake);
  return fake;
}

function unregisterFakeSessions() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const map = (sessionRunner as any).sessions as Map<string, unknown>;
  map.delete(SID_OK);
  map.delete(SID_FAIL);
  map.delete(SID_NOTIFY);
  map.delete(SID_DEDUP);
  map.delete(SID_TIP);
}

/** Capture subagent:result emits (the notify event) via a global bus subscriber. */
function captureNotifyResults(): { payloads: Record<string, unknown>[] } {
  const captured: { payloads: Record<string, unknown>[] } = { payloads: [] };
  bus.subscribe('test-capture-notify-result', (event) => {
    if (event.name === 'subagent:result') {
      captured.payloads.push(event.data as Record<string, unknown>);
    }
  }, { global: true });
  return captured;
}

let taskId: string;
let task: Task;

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  const created = await addTask({ title: 'self report task' });
  taskId = created.task.id;
  task = created.task;
});

afterAll(async () => {
  unregisterFakeSessions();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

beforeEach(() => {
  unregisterFakeSessions();
  __resetTriageRateLimiter(); // cooldown + notify-dedup are per-process state — isolate tests
  try { bus.unsubscribe('test-capture-notify-result'); } catch {}
});
afterEach(() => {
  try { bus.unsubscribe('test-capture-notify-result'); } catch {}
  vi.restoreAllMocks();
});

function makePayload(sid: string): OnTurnCompletePayload {
  return {
    sessionId: sid,
    taskId,
    task, // resolved by PayloadBuilder in production; required for the work to run
    session: { provider: 'claude-code', cwd: '/tmp/x' } as OnTurnCompletePayload['session'],
    result: 'done',
    totalCost: 0,
    duration: 1,
    turnIndex: 1,
  } as OnTurnCompletePayload;
}

describe('turn-complete self-report (success)', () => {
  it('feeds the existing NOTE into the prompt, persists per-section answers, derives summary', async () => {
    await updateNote(taskId, BASE_NOTE);
    await updateSummary(taskId, 'stale short summary');
    const fake = registerFakeSession(SID_OK, async () => SAMPLE_REPORT);

    await runTriage(makePayload(SID_OK));

    // 1. The session was asked ONCE, and the prompt carried the existing NOTE so
    //    the session merges rather than rewriting from (possibly compacted) memory.
    expect(fake.askSideQuestion).toHaveBeenCalledOnce();
    const prompt = fake.askSideQuestion.mock.calls[0][0] as string;
    expect(prompt).toContain('<existing_note>');
    expect(prompt).toContain('normalizeLabel fallback in src/core/fork-title.ts');

    // 2. The NOTE was reassembled: unchanged sections kept, Work Log appended,
    //    Progress and Executive Summary replaced.
    const t = await getTask(taskId);
    expect(t.note).toContain('## User Request'); // legacy "## Goal" header normalized
    expect(t.note).not.toContain('## Goal');
    expect(t.note).toContain('never render blank'); // unchanged section content preserved
    expect(t.note).toContain('- Ran the unit suite (green)'); // Work Log appended
    expect(t.note).toContain('WIP e2e verify — in progress'); // Progress rewritten
    expect(t.note).toContain('Implemented normalizeLabel fallback'); // old log entry kept

    // 3. task.summary derived from the new Executive Summary (not independently authored).
    expect(t.summary).toBe('Adding a fallback for fork titles. Implemented and unit-tested; e2e verify is next.');
  });

  it('implement-done does NOT notify (progress, not a human-decision point)', async () => {
    registerFakeSession(SID_OK, async () => SAMPLE_REPORT);
    const captured = captureNotifyResults();

    await runTriage(makePayload(SID_OK));

    expect(captured.payloads.length).toBe(0);
  });

  it('all-unchanged report leaves note AND summary untouched', async () => {
    await updateNote(taskId, BASE_NOTE);
    await updateSummary(taskId, 'Frozen summary');
    const allUnchanged = 'EXEC_SUMMARY: unchanged\nGOAL: unchanged\nCONTEXT: unchanged\nPROGRESS: unchanged\nWORK_LOG: unchanged\nSTATUS: succeeded\nPHASE_SIGNAL: reconfirmed\nUSER_INTENT: autonomous';
    registerFakeSession(SID_OK, async () => allUnchanged);

    await runTriage(makePayload(SID_OK));

    const t = await getTask(taskId);
    expect(t.note).toBe(BASE_NOTE);
    expect(t.summary).toBe('Frozen summary');
  });
});

describe('turn-complete self-report (notify lookup)', () => {
  it('verify-fail emits a subagent:result notification with the triage agentId', async () => {
    registerFakeSession(SID_NOTIFY, async () => VERIFY_FAIL_REPORT);
    const captured = captureNotifyResults();

    await runTriage(makePayload(SID_NOTIFY));

    expect(captured.payloads.length).toBe(1);
    const p = captured.payloads[0];
    // agentId stays 'turn-complete-triage' so the server's notify_mode gate and UI
    // rendering are unchanged.
    expect(p.agentId).toBe('turn-complete-triage');
    expect(p.taskId).toBe(taskId);
    expect(String(p.notification)).toContain('Verification failed');
    expect(p.result).toBe(p.notification);
    expect(String(p.result)).not.toContain('EXEC_SUMMARY:');
  });

  it('the SAME signal twice is deduped; a DIFFERENT signal notifies again', async () => {
    const { decideNotify } = await import('../../src/core/session-hooks/builtins.js');
    const key = `${SID_DEDUP}:${taskId}`;

    // First verify-fail → notifies.
    expect(decideNotify(VERIFY_FAIL_REPORT, key)).toContain('Verification failed');
    // Same signal again (stuck session re-reporting every quiet period) → suppressed.
    expect(decideNotify(VERIFY_FAIL_REPORT, key)).toBeNull();
    // A DIFFERENT signal on the same key resets the gate → notifies.
    const planReport = VERIFY_FAIL_REPORT.replace('PHASE_SIGNAL: verify-fail', 'PHASE_SIGNAL: plan-written');
    expect(decideNotify(planReport, key)).toContain('Plan ready for review');
    // …and the original signal now notifies again (gate moved to plan-written).
    expect(decideNotify(VERIFY_FAIL_REPORT, key)).toContain('Verification failed');
  });

  it('question-pending suppresses notify even on a notify-worthy signal', async () => {
    const { decideNotify } = await import('../../src/core/session-hooks/builtins.js');
    const engaged = VERIFY_FAIL_REPORT.replace(
      'USER_INTENT: autonomous',
      'USER_INTENT: question-pending — user asked why the parity check failed.',
    );
    expect(decideNotify(engaged, 'k1:t1')).toBeNull();
  });

  it('a blocker that only begins with the word none is a blocker', async () => {
    const { decideNotify } = await import('../../src/core/session-hooks/builtins.js');
    const report = 'PHASE_SIGNAL: implement-done\nSTATUS: succeeded\nWHAT_I_DID: Built it.\nBLOCKERS: None of the tests ran';
    expect(decideNotify(report, 'sid-none-words:task')).toContain('Blocker: None of the tests ran');
    expect(decideNotify(report.replace('None of the tests ran', 'none'), 'sid-none-token:task')).toBeNull();
  });

  it('blocked STATUS/BLOCKERS notifies even without a notify-worthy PHASE_SIGNAL', async () => {
    const { decideNotify } = await import('../../src/core/session-hooks/builtins.js');
    const blocked = SAMPLE_REPORT
      .replace('STATUS: succeeded — build passes and unit tests are green.', 'STATUS: blocked — cannot reach staging.')
      .replace('BLOCKERS: none', 'BLOCKERS: staging VPN access required');
    const msg = decideNotify(blocked, 'k2:t2');
    expect(msg).toContain('Blocked');
    expect(msg).toContain('staging VPN access required');
  });
});

describe('turn-complete self-report (guards)', () => {
  it('CAS note persistence rejects a stale merge base instead of overwriting a concurrent edit', async () => {
    await updateNote(taskId, BASE_NOTE);
    const concurrent = `${BASE_NOTE}\n\nHuman edit that must survive.`;
    await updateNote(taskId, concurrent);

    const staleWrite = await compareAndSetNote(
      taskId,
      BASE_NOTE,
      `${BASE_NOTE}\n\nStale self-report write.`,
    );

    expect(staleWrite.updated).toBe(false);
    expect((await getTask(taskId)).note).toBe(concurrent);
  });

  it('runTriage retries a missed CAS and preserves the concurrent edit', async () => {
    await updateNote(taskId, BASE_NOTE);
    const concurrentLine = 'Human edit: preserve rollout ticket TASK-427.';
    const originalCompareAndSet = taskManager.compareAndSetNote;
    const cas = vi.spyOn(taskManager, 'compareAndSetNote')
      .mockImplementation(async (...args) => {
        if (cas.mock.calls.length === 1) {
          await updateNote(taskId, `${BASE_NOTE}\n${concurrentLine}`);
        }
        return originalCompareAndSet(...args);
      });
    registerFakeSession(SID_OK, async () => SAMPLE_REPORT);

    await runTriage(makePayload(SID_OK));

    expect(cas).toHaveBeenCalledTimes(2);
    const note = (await getTask(taskId)).note ?? '';
    expect(note).toContain(concurrentLine);
    expect(note).toContain('Ran the unit suite (green)');
  });

  it('shrink guard: a rewrite that drops most of a large note is NOT persisted', async () => {
    const bigNote = BASE_NOTE + '\n' + '- Work Log filler entry with important ids.\n'.repeat(40);
    await updateNote(taskId, bigNote);
    const droppy = `EXEC_SUMMARY: tiny.
GOAL: tiny.
CONTEXT: tiny.
PROGRESS: DONE all — done
WORK_LOG: tiny.
STATUS: succeeded
PHASE_SIGNAL: reconfirmed
USER_INTENT: autonomous`;
    registerFakeSession(SID_OK, async () => droppy);

    await runTriage(makePayload(SID_OK));

    const t = await getTask(taskId);
    expect(t.note).toBe(bigNote); // rejected — nothing persisted
  });

  it('single-flight: a second fire while the first ask is pending is skipped', async () => {
    await updateNote(taskId, BASE_NOTE);
    let release!: (v: string) => void;
    const gate = new Promise<string>((r) => { release = r; });
    const fake = registerFakeSession(SID_OK, () => gate);

    const first = runTriage(makePayload(SID_OK));
    await vi.waitFor(() => expect(fake.askSideQuestion).toHaveBeenCalledOnce()); // the first ask has reached askSideQuestion

    __clearTriageCooldown(); // bypass the 5s cooldown so ONLY single-flight gates
    await runTriage(makePayload(SID_OK)); // must skip — previous ask still pending
    expect(fake.askSideQuestion).toHaveBeenCalledOnce();

    release(SAMPLE_REPORT);
    await first;

    __clearTriageCooldown();
    await runTriage(makePayload(SID_OK)); // gate released — asks again
    expect(fake.askSideQuestion).toHaveBeenCalledTimes(2);
  });
});

describe('turn-complete self-report (skip paths)', () => {
  it('a dead session (askSideQuestion throws) is a silent no-op — note untouched', async () => {
    await updateNote(taskId, BASE_NOTE);
    const fake = registerFakeSession(SID_FAIL, async () => { throw new Error('session dead'); });
    const captured = captureNotifyResults();

    await runTriage(makePayload(SID_FAIL));

    expect(fake.askSideQuestion).toHaveBeenCalledOnce();
    expect(captured.payloads.length).toBe(0);
    const t = await getTask(taskId);
    expect(t.note).toBe(BASE_NOTE);
  });

  it('a report the model broke off to reach for a tool still persists the labels it wrote first', async () => {
    // An ACP engine ends a status question at the first tool call (ControlToolRefusedError).
    const { ControlToolRefusedError } = await import('../../src/providers/acp-session.js');
    await updateNote(taskId, BASE_NOTE);
    registerFakeSession(SID_FAIL, async () => { throw new ControlToolRefusedError(SAMPLE_REPORT); });
    await runTriage(makePayload(SID_FAIL));
    expect((await getTask(taskId)).note).toContain('- Ran the unit suite (green)');
  });

  it('a broken-off report with no text is a no-op, like any failed ask', async () => {
    const { ControlToolRefusedError } = await import('../../src/providers/acp-session.js');
    await updateNote(taskId, BASE_NOTE);
    registerFakeSession(SID_FAIL, async () => { throw new ControlToolRefusedError('  '); });
    await runTriage(makePayload(SID_FAIL));
    expect((await getTask(taskId)).note).toBe(BASE_NOTE);
  });

  it('extractField pulls the one-line RECAP out of the report (session tip source)', async () => {
    const { extractField } = await import('../../src/core/session-hooks/builtins.js');
    expect(extractField(SAMPLE_REPORT, 'RECAP'))
      .toBe('Implemented the normalizeLabel fallback; tests green, e2e verify next.');
    // The recap persist path (updateSessionRecord) is best-effort — no session
    // record exists in this unit store; covered by the parse assertion above.
  });

  it('recap tip: follows agent.language, persists OVERVIEW + RECAP on the record, tells the browser', async () => {
    // A REAL session record this time: the tip write and its event are the
    // deliverable, not a best-effort side path.
    const { createSessionRecord, getSessionByClaudeId } = await import('../../src/core/session-tracker.js');
    const { updateConfig } = await import('../../src/core/config-manager.js');
    await createSessionRecord(SID_TIP, taskId, 'Walnut', '/tmp/x', { title: 'tip session' });
    await updateNote(taskId, BASE_NOTE);

    const recapEvents: Record<string, unknown>[] = [];
    bus.subscribe('test-capture-recap', (event) => {
      if (event.name === 'session:recap-updated') recapEvents.push(event.data as Record<string, unknown>);
    }, { global: true });

    try {
      // 1. Default install: no display language → the prompt carries no directive.
      const fakeEn = registerFakeSession(SID_TIP, async () => SAMPLE_REPORT);
      await runTriage(makePayload(SID_TIP));
      const promptEn = fakeEn.askSideQuestion.mock.calls[0][0] as string;
      expect(promptEn).toContain('\nOVERVIEW:');
      expect(promptEn).not.toContain('shown to the user in the UI');
      // The old report shape (RECAP only) still refreshes the recap; no overview yet.
      let rec = await getSessionByClaudeId(SID_TIP);
      expect(rec?.recap).toBe('Implemented the normalizeLabel fallback; tests green, e2e verify next.');
      expect(rec?.overview).toBeUndefined();
      expect(recapEvents).toHaveLength(1);
      expect(recapEvents[0]).toMatchObject({ sessionId: SID_TIP, taskId, recap: rec?.recap });
      expect(recapEvents[0]).not.toHaveProperty('overview');

      // 2. The user's setting (the reported case): agent.language = zh.
      await updateConfig({ agent: { language: 'zh' } } as never);
      __clearTriageCooldown();
      const zhReport = SAMPLE_REPORT.replace(
        /^RECAP: .*$/m,
        'OVERVIEW: 给 fork 标题加回退逻辑；已实现并通过单测，待 e2e 验证。\nRECAP: 实现了 normalizeLabel 回退，测试通过，下一步 e2e 验证。',
      );
      const fakeZh = registerFakeSession(SID_TIP, async () => zhReport);
      await runTriage(makePayload(SID_TIP));
      const promptZh = fakeZh.askSideQuestion.mock.calls[0][0] as string;
      expect(promptZh).toContain('write them in Simplified Chinese (简体中文)');
      expect(promptZh).toContain('Every other field stays English.');

      rec = await getSessionByClaudeId(SID_TIP);
      expect(rec?.overview).toBe('给 fork 标题加回退逻辑；已实现并通过单测，待 e2e 验证。');
      expect(rec?.recap).toBe('实现了 normalizeLabel 回退，测试通过，下一步 e2e 验证。');
      expect(rec?.overviewAt).toBeTruthy();
      expect(rec?.recapAt).toBeTruthy();
      expect(recapEvents).toHaveLength(2);
      expect(recapEvents[1]).toMatchObject({
        sessionId: SID_TIP, overview: rec?.overview, recap: rec?.recap,
      });
      // The note itself stayed on the English contract (the report's note fields).
      const t = await getTask(taskId);
      expect(t.summary).toBe('Adding a fallback for fork titles. Implemented and unit-tested; e2e verify is next.');
    } finally {
      try { bus.unsubscribe('test-capture-recap'); } catch {}
      await updateConfig({ agent: {} } as never);
    }
  });

  it('backfills SessionRecord.summary from the derived summary (gist replacement)', async () => {
    // The updateSessionRecord call is best-effort (session record may not exist in
    // this unit test's store) — assert the task-side summary derived, which is
    // the same code path that triggers the backfill.
    await updateNote(taskId, BASE_NOTE);
    registerFakeSession(SID_OK, async () => SAMPLE_REPORT);
    await runTriage(makePayload(SID_OK));
    const t = await getTask(taskId);
    expect(t.summary).toBeTruthy();
  });
});

/**
 * 2026-12-15, the reported case: an agent appended dated entries to its task note; the next turn-end
 * summaries rewrote the note into its sections and, the note being over the budget, folded it every turn.
 * The entries stopped being entries and details of the sections were gone, with no mark and nothing kept.
 * All text here is made up.
 */
describe('turn-complete self-report (kept entries and left-out lines)', () => {
  const ENTRIES = [
    'Cell readings: north 14 bookings, south 9, east 0. East is the odd one: its feed stopped on the 3rd.',
    'Side finding from the outage: the tide table import skips leap days.\n\n- reproduced twice\n- not yet filed',
    'Evidence index: logs/berth-2-dry-run.txt, logs/berth-3-dry-run.txt',
  ];
  const LONG_SECTIONS = `${BASE_NOTE}\n${Array.from({ length: 160 }, (_, i) => `- Work Log line ${i}: moved booking ${1000 + i} and checked its slot.`).join('\n')}`;
  /** What a mandatory reorganize answers: every large section rewritten shorter. */
  const REORGANIZE = `EXEC_SUMMARY: Fork titles get a fallback; implemented, verify next.
GOAL: unchanged
CONTEXT: unchanged
PROGRESS: - [DONE] implement\n- [WIP] verify
WORK_LOG: rewrite: - Moved bookings 1000 to 1159 and checked each slot.\n${Array.from({ length: 60 }, (_, i) => `- Consolidated batch ${i}: bookings moved and verified, nothing lost.`).join('\n')}
RECAP: Folded the note.
STATUS: succeeded
PHASE_SIGNAL: reconfirmed
USER_INTENT: autonomous`;

  async function seed(): Promise<string> {
    await updateNote(taskId, LONG_SECTIONS);
    for (const e of ENTRIES) await addNote(taskId, e);
    const note = (await getTask(taskId)).note ?? '';
    expect(note.length).toBeGreaterThan(NOTE_REORG_CAP);
    return note;
  }

  it('entries appended to an over-budget note survive every summary word for word, and the folded lines are kept', async () => {
    const before = await seed();
    const kept = splitNote(before).entries;
    for (const e of ENTRIES) expect(kept).toContain(e);
    expect(kept.match(/^### \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/gm)).toHaveLength(ENTRIES.length);

    const fake = registerFakeSession(SID_OK, async () => REORGANIZE);
    await runTriage(makePayload(SID_OK));

    // The summary was told the note is over budget; the entries are no part of the note it may rewrite.
    const prompt = fake.askSideQuestion.mock.calls[0][0] as string;
    expect(prompt).toContain('MANDATORY REORGANIZE');
    expect(prompt.slice(prompt.indexOf('<existing_note>'), prompt.indexOf('</existing_note>'))).not.toContain('tide table import skips leap days');
    expect(prompt).toContain(`entries under "${KEPT_ENTRIES_HEADER}"`);
    expect(prompt.slice(prompt.indexOf('<kept_entries>'), prompt.indexOf('</kept_entries>'))).toContain('tide table import skips leap days');

    const after = (await getTask(taskId)).note ?? '';
    expect(after).not.toBe(before); // the reorganize landed
    expect(after).toContain('Moved bookings 1000 to 1159');
    expect(splitNote(after).entries).toBe(kept);
    expect(after.endsWith(kept)).toBe(true);

    // Every line the reorganize took out is in the memory folder, word for word, and the note says where.
    const left = await readMemoryFile(taskId, NOTE_LEFT_OUT_FILE);
    expect(left.walnut).toBe(true);
    for (let i = 0; i < 160; i++) expect(left.text).toContain(`- Work Log line ${i}: moved booking ${1000 + i} and checked its slot.`);
    expect(left.text).toContain('Adding a fallback for fork titles. Implementation done; verify pending.');
    expect(left.text).not.toContain('tide table import skips leap days'); // an entry was never left out
    expect((await listMemoryFiles(taskId)).some((f) => f.name === NOTE_LEFT_OUT_FILE && f.walnut)).toBe(true);
    expect(await nodeMemory.noteLeftOutOf(taskId)).toEqual({ note_left_out: NOTE_LEFT_OUT_FILE });

    // A second and a third fire: the same entries, one pointer.
    for (const n of [2, 3]) {
      __clearTriageCooldown();
      registerFakeSession(SID_OK, async () => REORGANIZE.replace('verify next', `verify round ${n}`));
      await runTriage(makePayload(SID_OK));
    }
    const last = (await getTask(taskId)).note ?? '';
    expect(last).toContain('verify round 3');
    expect(splitNote(last).entries).toBe(kept);
  });

  it('an entry appended while the session answers is kept too', async () => {
    await seed();
    const late = 'Late entry: written while the summary was being answered.';
    registerFakeSession(SID_OK, async () => {
      await addNote(taskId, late);
      return REORGANIZE;
    });

    await runTriage(makePayload(SID_OK));

    const note = (await getTask(taskId)).note ?? '';
    const entries = splitNote(note).entries;
    for (const e of [...ENTRIES, late]) expect(entries).toContain(e);
    expect(note).toContain('Moved bookings 1000 to 1159');
  });

  it('when the left-out lines cannot be kept (a follower, a full disk), the sections that lose lines stay whole and the rest lands', async () => {
    const before = await seed();
    const keep = vi.spyOn(nodeMemory, 'keepNoteLinesLeftOut').mockRejectedValue(new Error('disk full'));
    // Over the budget every rewritten section loses lines; References is new and loses none.
    registerFakeSession(SID_OK, async () => REORGANIZE.replace('RECAP:', 'REFERENCES: - DOCK-7 — Fork title fallback — the ticket behind this task\nRECAP:'));

    await runTriage(makePayload(SID_OK));

    expect(keep).toHaveBeenCalled();
    const was = parseNoteSections(before).sections;
    const now = parseNoteSections((await getTask(taskId)).note ?? '');
    for (const s of ['Executive Summary', 'Progress', 'Work Log'] as const) expect(now.sections[s]).toBe(was[s]);
    expect(now.sections.References).toBe('- DOCK-7 — Fork title fallback — the ticket behind this task');
    expect(now.entries).toBe(splitNote(before).entries);
  });

  it('under the budget a status flip and a new summary are the summary\'s own: nothing is kept', async () => {
    await updateNote(taskId, BASE_NOTE);
    await addNote(taskId, ENTRIES[0]);
    const keep = vi.spyOn(nodeMemory, 'keepNoteLinesLeftOut');
    registerFakeSession(SID_OK, async () => SAMPLE_REPORT);

    await runTriage(makePayload(SID_OK));

    expect((await getTask(taskId)).note).toContain('WIP e2e verify — in progress');
    expect(keep).not.toHaveBeenCalled();
  });

  it('a summary that only appends keeps nothing', async () => {
    await updateNote(taskId, BASE_NOTE);
    await addNote(taskId, ENTRIES[0]);
    const keep = vi.spyOn(nodeMemory, 'keepNoteLinesLeftOut');
    registerFakeSession(SID_OK, async () => 'WORK_LOG: append: One more step.\nSTATUS: succeeded\nPHASE_SIGNAL: reconfirmed\nUSER_INTENT: autonomous');

    await runTriage(makePayload(SID_OK));

    const note = (await getTask(taskId)).note ?? '';
    expect(note).toContain('- One more step.');
    expect(keep).not.toHaveBeenCalled();
    expect(splitNote(note).entries).toContain(ENTRIES[0]);
  });
});

describe('a replace that is not the person editing the note', () => {
  it('an agent\'s replace keeps the entries; one whose content carries the header sets them, the dropped lines kept first', async () => {
    await updateNote(taskId, BASE_NOTE);
    await addNote(taskId, 'Entry one: berth readings.');
    await addNote(taskId, 'Entry two: the leap day finding.');
    const entries = splitNote((await getTask(taskId)).note ?? '').entries;

    await updateNote(taskId, '## Progress\n- [TODO] a new plan', { keepEntries: true });
    expect(splitNote((await getTask(taskId)).note ?? '')).toEqual({ managed: '## Progress\n- [TODO] a new plan', entries, header: true });

    const keep = vi.spyOn(nodeMemory, 'keepNoteLinesLeftOut');
    await updateNote(taskId, `## Progress\n- [TODO] plan two\n\n${KEPT_ENTRIES_HEADER}\nEntry one: berth readings.`, { keepEntries: true });
    expect(splitNote((await getTask(taskId)).note ?? '').entries).toBe('Entry one: berth readings.');
    expect(keep).toHaveBeenCalledOnce();
    expect(keep.mock.calls[0][1]).toContain('Entry two: the leap day finding.');
    expect((await readMemoryFile(taskId, NOTE_LEFT_OUT_FILE)).text).toContain('Entry two: the leap day finding.');
  });

  it('the person editing the note sets all of it', async () => {
    await updateNote(taskId, BASE_NOTE);
    await addNote(taskId, 'An entry the person then deletes with the rest.');
    await updateNote(taskId, 'just this line');
    expect((await getTask(taskId)).note).toBe('just this line');
  });

  it('an entry with no text writes nothing and answers the task as it is', async () => {
    await updateNote(taskId, BASE_NOTE);
    expect((await addNote(taskId, '  \n ')).task.note).toBe(BASE_NOTE);
    expect((await getTask(taskId)).note).toBe(BASE_NOTE);
  });

  it('a replace that cannot keep the entry lines it drops writes nothing', async () => {
    await updateNote(taskId, BASE_NOTE);
    await addNote(taskId, 'An entry the replace would drop.');
    const before = (await getTask(taskId)).note;
    vi.spyOn(nodeMemory, 'keepNoteLinesLeftOut').mockRejectedValue(new Error('disk full'));
    await expect(updateNote(taskId, `## Progress\n- x\n\n${KEPT_ENTRIES_HEADER}\n`, { keepEntries: true })).rejects.toThrow('disk full');
    expect((await getTask(taskId)).note).toBe(before);
  });

  it('an entry added between the replace\'s read and its write is not lost: the replace reads again', async () => {
    await updateNote(taskId, BASE_NOTE);
    await addNote(taskId, 'Entry one.');
    let raced = false;
    vi.spyOn(nodeMemory, 'keepNoteLinesLeftOut').mockImplementation(async () => {
      // The keep runs between the read and the write: another writer appends just then.
      if (!raced) { raced = true; await addNote(taskId, 'Entry two, added mid-replace.'); }
      return true;
    });
    await updateNote(taskId, `## Progress\n- plan\n\n${KEPT_ENTRIES_HEADER}\n`, { keepEntries: true });
    const keep = vi.mocked(nodeMemory.keepNoteLinesLeftOut);
    // The second look saw the new entry and kept its lines before dropping them.
    expect(keep.mock.calls.at(-1)![1].join('\n')).toContain('Entry two, added mid-replace.');
    expect((await getTask(taskId)).note).toBe('## Progress\n- plan');
  });

  it('a notice Walnut writes itself goes to the end of the sections, never among the entries', async () => {
    await updateNote(taskId, BASE_NOTE);
    await addNote(taskId, 'A kept entry.');
    const entries = splitNote((await getTask(taskId)).note ?? '').entries;
    await addNote(taskId, 'Routine "Nightly" did not run.', { walnutLine: true });
    const note = (await getTask(taskId)).note ?? '';
    expect(splitNote(note).entries).toBe(entries);
    expect(parseNoteSections(note).sections['Work Log']).toMatch(/Routine "Nightly" did not run\.$/);
  });
});
