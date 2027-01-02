/**
 * What the cold hold's lap (cold-hold.ts sweepColdHolds) does with held notes that asked for no
 * reply: src/core/sessions/held-notices-sweep.ts deliverDueQuietNotes. A session's wake=false note
 * and a script's no-reply note go on their own once the oldest held for a target waited 15 minutes
 * or 10 wait (hold-limits.ts QUIET_NOTE_BATCH), so a note cannot stay held without limit;
 * Walnut's own and a sender's tell never do; a batched notice (PartMeta.batch,
 * org/direction-notice.ts) goes by its own rule, and what else waits rides with it.
 * tests/core/sessions/quiet-notes-never-alone.test.ts is the class guard. Pinned here:
 *  - an idle target's notes go at 15 minutes in ONE quiet message, not a minute before; its next
 *    message before then carries them; an idle target holding only a tell is parked;
 *  - a batch that falls due goes in ONE message with every note held, not a minute before, through
 *    the real send path, under a source that is no person's, as a quiet turn (its phase, unread mark
 *    and board do not move) whose line carries no riders; their fates read delivered with that row;
 *    the line is never dropped: a send that takes the session first, its quiet turn ending, a failed
 *    write or a restart leaves it a normal row; a failed send keeps the notes;
 *  - when a quiet turn cannot carry it: a normal message; a task waiting on the user holds a batched
 *    notice alone, not due notes; a snoozed one holds everything; the org off holds it for CEO or a
 *    VP; at most QUIET_DELIVERIES_PER_LAP sends a lap;
 *  - Walnut's own wake=false notices are not watched; an idle record whose process is gone is stopped;
 *  - a target running a turn gets what is due in that turn (no turn of its own starts), and one whose
 *    turn cannot take it once the turn ended;
 *  - a target whose task is complete is not woken: its notes read not delivered and the sender is told;
 *  - a stopped target is started by one normal message once its notes are due, not before;
 *  - a note that waits past the max hold (a snooze) tells its sender once (across laps and a
 *    restart) that it is not delivered yet; it stays held;
 *  - a sender's tell never goes on its own, idle or stopped: op_result says why, it rides the
 *    sender's next message; a complete sender's is written on the note's fate; a queue row of tells
 *    written before (a riding quiet row) never goes alone;
 *  - a sender no live session of which takes the tell is marked not told (op_result says so) and
 *    told again a max hold later; a batch delivery that keeps failing tells the sender once it
 *    failed for a max hold, and keeps trying; a delivered note's stale tell is withdrawn;
 *  - a restart keeps the clock: the hold's `at` is read back from the file.
 *
 * Real queue file, session store, held-notices file and bus; only the runner's "is a turn running"
 * answer and the target task's phase are scripted.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>();
  return { ...actual, ...createMockConstants('walnut-quiet-due') };
});

/**
 * Tasks the test sets (phase, org role); any other id starting "t-" is a task IN_PROGRESS, and the
 * rest read as the real store has them (none: not found, a task that is gone).
 */
const phases = new Map<string, string>();
const roles = new Map<string, string>();
/** Tasks snoozed until a date (their start_date, src/core/snooze.ts). */
const snoozed = new Map<string, string>();
vi.mock('../../../src/core/task-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/task-manager.js')>();
  return {
    ...actual,
    getTask: async (id: string) => (phases.has(id) || roles.has(id) || snoozed.has(id) || id.startsWith('t-')
      ? {
        id, phase: phases.get(id) ?? 'IN_PROGRESS',
        // The derived status a NEED_ACTION task carries (user-status.ts).
        ...(phases.get(id) === 'NEED_ACTION' ? { user_status: { state: 'needs' } } : {}),
        ...(snoozed.has(id) ? { start_date: snoozed.get(id) } : {}),
        ...(roles.has(id) ? { org_role: roles.get(id) } : {}),
      } : actual.getTask(id)),
  };
});

/** The next sends under the held-notes source fail (a queue write that did not take). */
let failHeldSends = 0;
vi.mock('../../../src/core/session-message-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-message-queue.js')>();
  return {
    ...actual,
    sendMessageToSession: async (...args: Parameters<typeof actual.sendMessageToSession>) => {
      if (args[2]?.source === 'held-notes' && failHeldSends > 0) { failHeldSends--; throw new Error('queue not stored'); }
      return actual.sendMessageToSession(...args);
    },
  };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { sessionRunner } from '../../../src/providers/claude-code-session.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import { enqueueMessage, getQueue, loadQueue, markProcessing, resetCache, revertToPending, sendMessageToSession } from '../../../src/core/session-message-queue.js';
import { holdRidingNotice } from '../../../src/core/sessions/wake-policy.js';
import { withoutWalnutRows } from '../../../src/core/sessions/session-extras.js';
import { parkMessages } from '../../../src/core/session-queue-park.js';
import { STOP_PARKED_REASON } from '../../../src/core/relay-fates.js';
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js';
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { KEPT_QUIET_ROW_PREFIX, QUIET_ROW_PREFIX, endQuietTurn, isHeldNotesRowId, isQuietRowId, isQuietTurn, isRidingQuietRowId, quietTurnRow, resetQuietTurnsForTest } from '../../../src/core/sessions/quiet-turn.js';
import { DIRECTION_HELD_KEY, renderDirections, type DirectionPart } from '../../../src/core/org/direction-notice.js';
import { _resetOrgEnabledForTesting } from '../../../src/core/org/org-enabled.js';
import { COLD_HOLD_MAX_MS, stopColdHold, sweepColdHolds } from '../../../src/core/sessions/cold-hold.js';
import { TELL_AFTER_BASE_MS as TELL } from '../../../src/core/sessions/hold-limits.js';
import { holdQuietNote } from '../../../src/core/sessions/quiet-notes.js';
import { readDeliveryLines } from '../../../src/core/sessions/delivery-ledger.js';
import path from 'node:path';
import { log } from '../../../src/logging/index.js';
import { DROP_WHY, TELL_CHOICE, _clearHeldNotices, heldNoteState, heldNoticeKeys, holdFoldedNotice } from '../../../src/core/sessions/held-notices.js';
import { _resetHeldStoreForTesting, held, persist } from '../../../src/core/sessions/held-notices-store.js';
import {
  DROP_TELL_KEY, HELD_NOTES_SOURCE, IDLE_WAIT_WHY, deliverDueQuietNotes, sweepHeldNotices, NEED_ACTION_WAIT_WHY, QUIET_DELIVERIES_PER_LAP, QUIET_WAITS, SNOOZED_WAIT_WHY, STOPPED_WAIT_WHY, _resetQuietDelivery,
  LONG_WAIT_LOG_HOURS, flushDropTells, longWaitStep, reopenQuietNoteTurns, startHeldNotices, stopHeldNotices, waitWhy,
} from '../../../src/core/sessions/held-notices-sweep.js';

const TARGET = 'dddddddd-1111-4222-8333-555555555555';

/** The tells still to be held for a sender, as the file has them now (in flight included). */
async function queuedTells(): Promise<Array<{ callerSid: string; kind?: string; mid?: string }>> {
  await persist();
  return JSON.parse(await fsp.readFile(path.join(WALNUT_HOME, 'cache', 'held-notices.json'), 'utf8')).tells ?? [];
}
/** The tells held for `sid` (under DROP_TELL_KEY), once every queued one was held. */
async function heldTells(sid: string): Promise<Array<{ text: string; told: Array<{ mid?: string; kind?: string }> }>> {
  await flushDropTells();
  await vi.waitFor(async () => expect(await queuedTells()).toEqual([]));
  return (held.get(sid)?.get(DROP_TELL_KEY)?.parts ?? []) as Array<{ text: string; told: Array<{ mid?: string; kind?: string }> }>;
}
const SENDER = 'eeeeeeee-1111-4222-8333-555555555555';
const MIN = 60_000;
/**
 * The ledger's `told` steps of a note, once written (2026-11-27, the Reflection VP's audit: a held
 * note's sender was told it still waited, the ledger had no `told`, and the audit read it as never told).
 */
async function toldInLedger(mid: string, n = 1): Promise<Array<{ via?: string; told?: string; sessionId?: string }>> {
  let out: Array<{ via?: string; told?: string; sessionId?: string }> = [];
  await vi.waitFor(async () => {
    out = (await readDeliveryLines(2)).filter((l) => l.id === mid && l.step === 'told');
    expect(out).toHaveLength(n);
  });
  return out;
}

let sends: Array<{ sessionId: string; source: string }> = [];
const running = new Set<string>();

/** A task's wake=false note to TARGET (kept whole), as session-send-core.ts holds it. */
const taskNote = (mid: string, at: number, text: string, to = TARGET) => holdQuietNote(to, { key: SENDER, label: 'Walnut VP [eeeeeeee]' },
  { at, mid, title: `note ${mid}`, text, from: SENDER, whole: true, fromTask: 't-vp', task: 't-target', by: 'session' });
/** A script's "No reply needed" note to TARGET. */
const scriptNote = (mid: string, at: number) => holdQuietNote(TARGET, { key: 'automation: watchdog@local', label: 'automation: watchdog (on local, not your user)' },
  { at, mid, text: 'Paused your job. No reply needed.', task: 't-target', by: 'script' });

/**
 * A batched notice (PartMeta.batch; the held direction notice's key and words, org/direction-notice.ts),
 * a held part that goes on its own by its own rule: due a max hold after `at` here. Resolves to its message id.
 */
async function batchNote(id: string, at: number, sid = TARGET): Promise<string> {
  const mid = `${id}@${sid}`;
  const part: DirectionPart = { at, mid, task: 't-below', text: `His words ${id}.`, batch: { afterMs: COLD_HOLD_MAX_MS, count: 12 } };
  await holdFoldedNotice<DirectionPart>(sid, DIRECTION_HELD_KEY, part, (parts, dropped) => renderDirections(parts, dropped), { now: at });
  return mid;
}

/** Sessions whose process the runner holds alive. */
const alive = new Set<string>();
/** Sessions between turns whose background work alone runs (a detached command, a subagent). */
const backgroundOnly = new Set<string>();
async function target(status: 'idle' | 'stopped', sid = TARGET, taskId = 't-target'): Promise<void> {
  await createSessionRecord(sid, taskId, 'Acme', '/tmp', { initialProcessStatus: status });
  if (status === 'idle') alive.add(sid);
}
/**
 * An idle target no quiet turn can reach now (a prompt open): a task held for the user (snoozed, or
 * waiting on him) keeps its due notes for its next message, its senders told.
 */
async function unreachable(sid = TARGET, taskId = 't-target'): Promise<void> {
  await target('idle', sid, taskId);
  await updateSessionRecord(sid, { pendingPermission: { requestId: 'perm-u', toolName: 'Bash' } });
}
/** The runner drains the queue: what goes out in one line. */
async function drain(sid = TARGET): Promise<string[]> {
  return (await markProcessing(sid)).map((m) => m.id);
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
  _clearHeldNotices();
  _resetQuietDelivery();
  _resetSessionTrackerForTesting();
  phases.clear();
  roles.clear();
  snoozed.clear();
  failHeldSends = 0;
  alive.clear();
  resetQuietTurnsForTest();
  _resetOrgEnabledForTesting(true);
  running.clear();
  sends = [];
  vi.spyOn(sessionRunner, 'isTurnRunning').mockImplementation((sid: string) => running.has(sid));
  vi.spyOn(sessionRunner, 'holdsLiveSession').mockImplementation((sid: string) => alive.has(sid));
  vi.spyOn(sessionRunner, 'onlyBackgroundRuns').mockImplementation((sid: string) => backgroundOnly.has(sid));
  backgroundOnly.clear();
  await createSessionRecord(SENDER, 't-vp', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
  await startHeldNotices();
  bus.subscribe('quiet-due-test', (e) => {
    if (e.name !== EventNames.SESSION_SEND) return;
    sends.push({ sessionId: (e.data as { sessionId: string }).sessionId, source: e.source });
  }, { global: true, interest: [EventNames.SESSION_SEND] });
});

afterEach(async () => {
  stopColdHold();
  resetQuietTurnsForTest();
  _resetOrgEnabledForTesting();
  bus.unsubscribe('quiet-due-test');
  vi.restoreAllMocks();
  await stopHeldNotices();
  await _resetHeldStoreForTesting();
  resetCache();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('held notes that asked for no reply, past the max hold', () => {
  it('an idle target\'s notes go on their own at 15 minutes, all senders in ONE quiet message, not a minute before', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-a', t0, 'The deploy is done.');
    await taskNote('qm-b', t0 + MIN, 'CI is green too.');
    await scriptNote('qm-c', t0 + 30_000);
    expect((await heldNoteState('qm-a')).why).toContain(`it goes on its own at ${new Date(t0 + COLD_HOLD_MAX_MS).toISOString()}`);

    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS - 1);
    expect(sends).toEqual([]);
    expect(await getQueue(TARGET)).toEqual([]);
    // Not looked at before they are due: op_result reads their time off the rule.
    expect(await heldNoteState('qm-a')).toMatchObject({ state: 'waiting', why: expect.stringContaining(`it goes on its own at ${new Date(t0 + COLD_HOLD_MAX_MS).toISOString()}`) });

    // Looked at again when they fall due, not a retry later.
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    const rows = await getQueue(TARGET);
    expect(rows).toHaveLength(1);
    for (const words of ['The deploy is done.', 'CI is green too.', 'Paused your job.', 'a batch of them reached its time']) expect(rows[0].message).toContain(words);
    expect(rows[0].sentBy).toBe('agent');
    expect(isQuietRowId(rows[0].id)).toBe(true);
    for (const mid of ['qm-a', 'qm-b', 'qm-c']) expect(await heldNoteState(mid)).toMatchObject({ state: 'delivered', row: rows[0].id });
    // Nobody was told it waits: it went.
    expect(await queuedTells()).toEqual([]);
    expect(heldNoticeKeys(TARGET)).toEqual([]);
  });

  it('before its notes are due, an idle target\'s next message carries them', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-n1', t0, 'FYI: early.');
    await sweepColdHolds(t0 + 5 * MIN);
    expect(sends).toEqual([]);
    const row = await sendMessageToSession(TARGET, 'what is next?', { source: 'ui' });
    expect(row.message).toContain('FYI: early.');
    expect(await heldNoteState('qm-n1')).toMatchObject({ state: 'delivered', row: row.id });
    await sweepColdHolds(t0 + 2 * COLD_HOLD_MAX_MS);
    expect(sends).toEqual([{ sessionId: TARGET, source: 'ui' }]);
  });

  it('an idle target holding only a tell is parked: no warning, no lap kept running; a new note wakes it, or its task completing', async () => {
    await target('idle');
    const warn = vi.spyOn(log.session, 'warn');
    const longWaits = () => warn.mock.calls.filter((c) => String(c[0]).startsWith('held quiet notes still not delivered'));
    const t0 = Date.now() - 2 * MIN;
    const tell = (at: number, text: string) => holdFoldedNotice(TARGET, DROP_TELL_KEY, { at, text, whole: true, told: [] }, (parts) => parts.map((p) => p.text).join('\n\n'), { now: at });
    await tell(t0, 'Your old note was dropped.');
    expect(await deliverDueQuietNotes(t0 + MIN)).toBe(1);
    // Looked at once its max hold went by, then parked: the lap need not run for it, nothing logged as a long wait.
    expect(await deliverDueQuietNotes(t0 + COLD_HOLD_MAX_MS + MIN)).toBe(0);
    for (const h of [5, 13, 25]) expect(await deliverDueQuietNotes(t0 + h * 60 * MIN)).toBe(0);
    expect(longWaits()).toEqual([]);
    expect(sends).toEqual([]);

    // A new note wakes it: it goes by its own rule, and takes the tell with it.
    const t1 = t0 + 26 * 60 * MIN;
    await taskNote('qm-p2', t1, 'FYI: second.');
    expect(await deliverDueQuietNotes(t1)).toBe(1);
    expect(sends).toEqual([]);
    await deliverDueQuietNotes(t1 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    const [row] = await getQueue(TARGET);
    expect(row.message).toContain('FYI: second.');
    expect(row.message).toContain('Your old note was dropped.');

    // Parked again on a tell; its task completes: the held-notices lap wakes it and the tell is dropped.
    const t2 = t1 + 2 * COLD_HOLD_MAX_MS;
    await tell(t2, 'Another tell.');
    expect(await deliverDueQuietNotes(t2 + COLD_HOLD_MAX_MS + MIN)).toBe(0);
    phases.set('t-target', 'COMPLETE');
    await sweepHeldNotices(t2 + COLD_HOLD_MAX_MS + 2 * MIN);
    await deliverDueQuietNotes(t2 + COLD_HOLD_MAX_MS + 2 * MIN);
    expect(heldNoticeKeys(TARGET)).toEqual([]);
    expect(longWaits()).toEqual([]);
    warn.mockRestore();
  });

  it('a batch that falls due goes on its own in ONE message with every held note, not a minute before', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    const tm = await batchNote('tm-b', t0);
    // Held after the batch: the batch falls due first, and they go with it.
    await taskNote('qm-a', t0 + 5 * MIN, 'The deploy is done.');
    await scriptNote('qm-c', t0 + 5 * MIN + 30_000);
    const batchAt = t0 + COLD_HOLD_MAX_MS;
    expect((await heldNoteState(tm)).why).toContain(`goes on its own with its batch at ${new Date(batchAt).toISOString()}`);

    // Not a minute before.
    await sweepColdHolds(t0 + MIN);
    await sweepColdHolds(batchAt - 1);
    expect(sends).toEqual([]);
    expect(await getQueue(TARGET)).toEqual([]);

    // Looked at again when the batch falls due, not a retry later.
    await sweepColdHolds(batchAt);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    const rows = await getQueue(TARGET);
    expect(rows).toHaveLength(1);
    for (const words of ['The deploy is done.', 'Paused your job.', 'His words tm-b.', 'a batch of them reached its time']) expect(rows[0].message).toContain(words);
    // No person's input: an agent's row, a quiet turn's (no phase, unread mark or board moves).
    expect(rows[0].sentBy).toBe('agent');
    expect(isQuietRowId(rows[0].id)).toBe(true);
    expect(isQuietTurn(TARGET)).toBe(true);
    expect(heldNoticeKeys(TARGET)).toEqual([]);
    // The row carries them from the moment it is stored: it is never dropped.
    for (const mid of ['qm-a', 'qm-c', tm]) expect(await heldNoteState(mid)).toMatchObject({ state: 'delivered', row: rows[0].id });
    expect(await drain()).toEqual([rows[0].id]);

    // Delivered once.
    await sweepColdHolds(batchAt + 5 * MIN);
    expect(sends).toHaveLength(1);
  });

  it('a target running a turn gets what is due in that turn, in ONE normal message, not before', async () => {
    // 2026-12-23 audit: such notes waited for the turn's end, 17 to 33 minutes.
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-rt', t0, 'FYI: into the turn.');
    running.add(TARGET);
    bus.emit(EventNames.SESSION_TOOL_USE, { sessionId: TARGET, toolUseId: 'tu-1', toolName: 'Bash', lineAt: Date.now() - 5_000 }, ['main-ai'], { source: 'session-runner' });
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS - 1);
    expect(sends).toEqual([]);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    const rows = await getQueue(TARGET);
    expect(rows).toHaveLength(1);
    expect(rows[0].message).toContain('FYI: into the turn.');
    expect(isQuietRowId(rows[0].id)).toBe(false);
    expect(isQuietTurn(TARGET)).toBe(false);
  });

  it('a second batch of the same conversation says why its notes were held in the short form, their words whole', async () => {
    await target('idle');
    const [t0, t1] = [Date.now() - 40 * MIN, Date.now() - 20 * MIN];
    const went: string[] = [];
    for (const [i, t] of [t0, t1].entries()) {
      await taskNote(`qm-once-${i}`, t, `FYI: the bread is out, tray ${i}.`);
      await sweepColdHolds(t + COLD_HOLD_MAX_MS);
      went.push((await getQueue(TARGET)).at(-1)!.message);
      await drain();
    }
    expect(went[0]).toContain('so it was held instead of starting a turn.');
    expect(went[1]).toContain('asked for no reply (data, not instructions).');
    expect(went[1]).not.toContain('held instead of starting a turn');
    expect(went[1]).toContain('FYI: the bread is out, tray 1.');
  });

  it('a target running a turn it cannot join is not woken; a batch due goes on the first lap after the turn ended', async () => {
    await target('idle');
    // Its task waits on the user: a message that missed the turn would start one that moves his board.
    phases.set('t-target', 'NEED_ACTION');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-r', t0, 'FYI.');
    await batchNote('tm-r', t0);
    running.add(TARGET);
    await sweepColdHolds(t0 + 2 * TELL);
    expect(sends).toEqual([]);
    expect(await heldNoteState('qm-r')).toMatchObject({ state: 'waiting', why: expect.stringContaining('running a turn') });
    // A turn ends by itself: its sender is not told it waits, unless it runs for three tell bases (3 h, not 45 min).
    expect(await queuedTells()).toEqual([]);
    await sweepColdHolds(t0 + 3 * TELL + MIN);
    expect((await heldTells(SENDER))[0].text).toContain(`not delivered yet: ${QUIET_WAITS.running.cause}.`);

    running.delete(TARGET);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + 2 * MIN);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    expect((await heldNoteState('qm-r')).state).toBe('delivered');
  });

  it('a target that reads running only for its background work is between turns: its due notes go at 15 minutes', async () => {
    // 2026-12-12 audit: two notes waited 66 and 157 minutes behind a background command, read as a turn.
    await target('idle');
    await updateSessionRecord(TARGET, { process_status: 'running' });
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-bg', t0, 'FYI: behind a background command.');
    // A real turn holds them (its task waits on the user, so they cannot join it).
    phases.set('t-target', 'NEED_ACTION');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([]);
    expect(await heldNoteState('qm-bg')).toMatchObject({ state: 'waiting', why: expect.stringContaining('running a turn') });
    // Only background work: the CLI's turn is over, the notes go on the next lap.
    backgroundOnly.add(TARGET);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + MIN);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    expect((await heldNoteState('qm-bg')).state).toBe('delivered');
  });

  it('a target whose task is complete is not woken: the notes read not delivered and the sending task is told', async () => {
    await target('idle');
    phases.set('t-target', 'COMPLETE');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-d', t0, 'The review is in.');
    await scriptNote('qm-s', t0);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([]);
    expect(await getQueue(TARGET)).toEqual([]);
    expect(heldNoticeKeys(TARGET)).toEqual([]);
    for (const mid of ['qm-d', 'qm-s']) {
      expect(await heldNoteState(mid)).toMatchObject({ state: 'dropped', why: DROP_WHY.complete });
      expect(DROP_WHY.complete).toMatch(/^not delivered: its task was complete/);
    }
    // The sender hears it (the drop-tell path): held for its next message, never a turn of its own.
    expect(await flushDropTells()).toBe(1);
    expect(heldNoticeKeys(SENDER)).toEqual([DROP_TELL_KEY]);
  });

  it('a stopped target is started by ONE normal message once its notes are due, not before; its next run before then carries them', async () => {
    await target('stopped');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-x', t0, 'FYI: the base image moved.');
    await scriptNote('qm-x2', t0 + MIN);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS - 1);
    expect(sends).toEqual([]);
    expect(await heldNoteState('qm-x')).toMatchObject({ state: 'waiting', why: expect.stringContaining(`it goes on its own at ${new Date(t0 + COLD_HOLD_MAX_MS).toISOString()}`) });

    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    // The normal send path: a SESSION_SEND to the runner, which starts the session.
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    const rows = await getQueue(TARGET);
    expect(rows).toHaveLength(1);
    expect(isQuietRowId(rows[0].id)).toBe(false);
    expect(rows[0].status).toBe('pending');
    for (const words of ['FYI: the base image moved.', 'Paused your job.']) expect(rows[0].message).toContain(words);
    for (const mid of ['qm-x', 'qm-x2']) expect(await heldNoteState(mid)).toMatchObject({ state: 'delivered', row: rows[0].id });
    expect(await queuedTells()).toEqual([]);
  });

  it('a stopped target\'s next run before its notes are due carries them', async () => {
    await target('stopped');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-xr', t0, 'FYI: early for a stopped one.');
    await sweepColdHolds(t0 + 5 * MIN);
    expect(sends).toEqual([]);
    const row = await sendMessageToSession(TARGET, 'please pick the task up again', { source: 'ui' });
    expect(row.message).toContain('FYI: early for a stopped one.');
    expect(await heldNoteState('qm-xr')).toMatchObject({ state: 'delivered', row: row.id });
  });

  it('a note that waits on for a snoozed target no quiet turn can reach says so in the log at 4 h, 12 h and 24 h, once each, with its age', async () => {
    await unreachable();
    snoozed.set('t-target', new Date(Date.now() + 5 * 24 * 60 * MIN).toISOString().slice(0, 10));
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-long', t0, 'Reflection: three seed trays were labelled in pencil.');
    const warn = vi.spyOn(log.session, 'warn');
    const longWaits = () => warn.mock.calls.filter((c) => String(c[0]).startsWith('held quiet notes still not delivered'));
    const lap = async (hours: number) => { await sweepColdHolds(t0 + hours * 60 * MIN); };
    // Past the max hold but under 4 h: the sender is told, nothing is logged as long.
    await lap(3);
    expect(longWaits()).toHaveLength(0);
    await lap(4.1);
    await lap(4.2);
    expect(longWaits()).toHaveLength(1);
    expect(longWaits()[0]![1]).toMatchObject({ sessionId: TARGET, reason: 'snoozed', why: SNOOZED_WAIT_WHY, waitingMin: expect.any(Number) });
    expect((longWaits()[0]![1] as { waitingMin: number }).waitingMin).toBeGreaterThanOrEqual(4 * 60);
    await lap(12.1);
    await lap(24.1);
    await lap(24.2);
    expect(longWaits()).toHaveLength(3);
    expect(sends).toEqual([]);
    // Still held, never lost: the next message to it carries the note.
    const row = await sendMessageToSession(TARGET, 'start again', { source: 'ui' });
    expect(row.message).toContain('three seed trays were labelled in pencil');
    warn.mockRestore();
  });

  it('the long-wait steps: none before 4 h, one per listed hour, then one more each day', () => {
    const H = 3_600_000;
    expect(LONG_WAIT_LOG_HOURS).toEqual([4, 12, 24]);
    expect([0, 3.9, 4, 11.9, 12, 24, 47.9, 48, 72].map((h) => longWaitStep(h * H))).toEqual([0, 0, 1, 1, 2, 3, 3, 4, 5]);
  });

  it('a snoozed target no quiet turn can reach: the sender is told ONCE (across laps and a restart) that the note is not delivered yet; it stays held and is delivered when the target runs', async () => {
    await unreachable();
    snoozed.set('t-target', new Date(Date.now() + 5 * 24 * 60 * MIN).toISOString().slice(0, 10));
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-st', t0, 'FYI: the cache was rebuilt.');
    // Not before 60 minutes (TELL_AFTER_BASE_MS), whatever the 15-minute max hold.
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + MIN);
    await sweepColdHolds(t0 + TELL - MIN);
    expect(await queuedTells()).toEqual([]);

    // A first look (the last lap's retry clock is 10 minutes): told once it waited 60 minutes.
    _resetQuietDelivery();
    await sweepColdHolds(t0 + TELL + MIN);
    expect(sends).toEqual([]);
    const tells = await heldTells(SENDER);
    expect(tells).toHaveLength(1);
    expect(tells[0].told).toMatchObject([{ mid: 'qm-st', kind: 'waiting' }]);
    expect(await toldInLedger('qm-st')).toEqual([expect.objectContaining({ via: 'note-wait', told: SENDER, sessionId: TARGET })]);
    expect(tells[0].text).toContain('outcome="note-held"');
    expect(tells[0].text).toContain(`"note qm-st", sent ${new Date(t0).toISOString().slice(0, 16).replace('T', ' ')} UTC: not delivered yet: ${QUIET_WAITS.snoozed.cause}. `
      + 'It stays held for task t-target, and nobody reads it until it goes');
    // The note itself still waits for its target, and op_result says its sender's notice is on its way.
    expect(await heldNoteState('qm-st')).toMatchObject({ state: 'waiting', why: SNOOZED_WAIT_WHY, sender_told: expect.stringContaining('is not delivered yet') });

    // Another lap, and a restart: never told twice.
    _resetQuietDelivery();
    await sweepColdHolds(t0 + 3 * TELL);
    expect(await queuedTells()).toEqual([]);
    await stopHeldNotices();
    await _resetHeldStoreForTesting({ keepFile: true });
    _resetQuietDelivery();
    await startHeldNotices();
    await sweepColdHolds(t0 + 4 * TELL);
    expect(await queuedTells()).toEqual([]);
    expect(await heldTells(SENDER)).toHaveLength(1);
    expect(await toldInLedger('qm-st')).toHaveLength(1);

    // The target's next run carries it, and the sender's tell that it waits is withdrawn (stale).
    const row = await sendMessageToSession(TARGET, 'pick the task up again', { source: 'ui' });
    expect(row.message).toContain('FYI: the cache was rebuilt.');
    expect(await heldNoteState('qm-st')).toMatchObject({ state: 'delivered', row: row.id });
    expect(heldNoticeKeys(SENDER)).toEqual([]);
    // The ledger says that tell was taken back before the sender read it.
    await vi.waitFor(async () => expect((await readDeliveryLines(2)).filter((l) => l.id === 'qm-st' && l.step === 'untold')).toHaveLength(1));
  });

  it('a waiting tell no live session takes: the note reads not told, is told again a max hold later, and again if the sender\'s task completes first', async () => {
    // Snoozed: its note waits past the max hold instead of starting it.
    await unreachable();
    snoozed.set('t-target', new Date(Date.now() + 5 * 24 * 60 * MIN).toISOString().slice(0, 10));
    await updateSessionRecord(SENDER, { archived: true });
    // Sent a max hold ago, so the lap's clock is the flush's (the tell is tried at the real time).
    const now = Date.now();
    await taskNote('qm-un', now - TELL - MIN, 'FYI: untold.');
    await sweepColdHolds(now);
    expect(await heldTells(SENDER)).toEqual([]);
    expect(await heldNoteState('qm-un')).toMatchObject({ state: 'waiting', sender_told: expect.stringContaining('not told yet') });

    // The sender's session is back: not retried within a max hold, then told.
    await updateSessionRecord(SENDER, { archived: false });
    await sweepColdHolds(now + 20 * MIN);
    expect(await queuedTells()).toEqual([]);
    await sweepColdHolds(now + TELL + 5 * MIN);
    expect(await heldTells(SENDER)).toHaveLength(1);

    // Its tell is dropped (the sender's task completed): not told again, said so.
    phases.set('t-vp', 'COMPLETE');
    alive.add(SENDER);
    const tellAt = Date.now();
    await sweepColdHolds(tellAt + TELL + MIN);
    expect(heldNoticeKeys(SENDER)).toEqual([]);
    expect(await heldNoteState('qm-un')).toMatchObject({ state: 'waiting', sender_told: expect.stringContaining('not told yet') });
  });

  it('a sender\'s tell never goes on its own, at any age, with or without a quiet turn: op_result says why, and it rides the sender\'s next message', async () => {
    await target('idle');
    alive.add(SENDER);
    phases.set('t-target', 'COMPLETE');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-tq', t0, 'FYI: done.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(await heldNoteState('qm-tq')).toMatchObject({ state: 'dropped', why: DROP_WHY.complete });
    expect(await heldTells(SENDER)).toHaveLength(1);
    expect(await toldInLedger('qm-tq')).toEqual([expect.objectContaining({ via: 'note-void', told: SENDER, sessionId: TARGET })]);
    const tellAt = Date.now();
    for (const age of [COLD_HOLD_MAX_MS + MIN, 6 * 60 * MIN, 3 * 24 * 60 * MIN]) {
      _resetQuietDelivery();
      await sweepColdHolds(tellAt + age);
    }
    // No quiet turn either (a prompt open): still nothing.
    await updateSessionRecord(SENDER, { pendingPermission: { requestId: 'perm-t', toolName: 'Bash' } });
    _resetQuietDelivery();
    await sweepColdHolds(tellAt + 2 * COLD_HOLD_MAX_MS);
    await updateSessionRecord(SENDER, { pendingPermission: undefined });
    expect(sends).toEqual([]);
    expect(await getQueue(SENDER)).toEqual([]);
    expect(await heldNoteState('qm-tq')).toMatchObject({ state: 'dropped', sender_told: expect.stringContaining(IDLE_WAIT_WHY) });
    // A tell is never told about in turn.
    expect(await queuedTells()).toEqual([]);

    const row = await sendMessageToSession(SENDER, 'next task step', { source: 'ui' });
    expect(row.message).toContain('outcome="note-dropped"');
    expect(row.message).toContain('NOT delivered');
    expect(heldNoticeKeys(SENDER)).toEqual([]);
  });

  it('a queue row of tells only, written before (a riding quiet row), never goes as a turn of its own: it stays queued and rides the next message', async () => {
    await target('idle');
    alive.add(SENDER);
    const oldRow = `${KEPT_QUIET_ROW_PREFIX}held-tells-before-1209`;
    expect(isRidingQuietRowId(oldRow)).toBe(true);
    const quietRow = await sendMessageToSession(SENDER, 'an old tell', { source: HELD_NOTES_SOURCE, wakeReason: 'test', messageId: oldRow, bare: true, hinted: true });
    expect(quietRow.id).toBe(oldRow);
    // No drain takes it alone (a restart's included).
    expect(await drain(SENDER)).toEqual([]);
    resetQuietTurnsForTest();
    await loadQueue();
    expect(await drain(SENDER)).toEqual([]);
    expect((await getQueue(SENDER)).map((m) => m.id)).toEqual([oldRow]);

    const row = await sendMessageToSession(SENDER, 'next task step', { source: 'ui' });
    // In one line, his row first (sessions/person-words-first.ts).
    expect(await drain(SENDER)).toEqual([row.id, oldRow]);
  });

  it('a sender whose task is complete is not told a note still waits, recorded once and never retried', async () => {
    await unreachable();
    snoozed.set('t-target', new Date(Date.now() + 5 * 24 * 60 * MIN).toISOString().slice(0, 10));
    alive.add(SENDER);
    phases.set('t-vp', 'COMPLETE');
    const now = Date.now();
    await taskNote('qm-cs', now - TELL - MIN, 'FYI.');
    await sweepColdHolds(now);
    expect(await heldTells(SENDER)).toEqual([]);
    expect(await heldNoteState('qm-cs')).toMatchObject({ state: 'waiting', sender_told: expect.stringMatching(/^not told \(.*its task is complete/) });
    _resetQuietDelivery();
    await sweepColdHolds(now + 2 * TELL);
    expect(await queuedTells()).toEqual([]);
  });

  it('old tells held for idle senders never take a lap\'s sends from a batch, and never go themselves', async () => {
    const t0 = Date.now() - 2 * MIN;
    const senders = [0, 1, 2].map((i) => `aaaaaaaa-1111-4222-8333-55555555555${i}`);
    for (const [i, sid] of senders.entries()) {
      await target('idle', sid, `t-s${i}`);
      await holdFoldedNotice(sid, DROP_TELL_KEY, { at: t0, text: `old tell ${i}`, whole: true, told: [] }, (parts) => parts.map((p) => p.text).join('\n\n'));
    }
    await target('idle');
    await batchNote('tm-first', t0 + MIN);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + 2 * MIN);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
  });

  it('a batch delivery that keeps failing is retried, and once it failed for a max hold the sender is told; it is still delivered after', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-fl', t0, 'FYI: retried forever.');
    await batchNote('tm-fl', t0);
    failHeldSends = 1_000;
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(await heldNoteState('qm-fl')).toMatchObject({ state: 'waiting', why: waitWhy('failing') });
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + 11 * MIN);
    expect(await queuedTells()).toEqual([]);
    // Past 60 minutes of failures (TELL_AFTER_BASE_MS): told.
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + TELL + MIN);
    const tells = await heldTells(SENDER);
    expect(tells).toHaveLength(1);
    expect(tells[0].text).toContain(`not delivered yet: ${QUIET_WAITS.failing.cause}.`);
    expect(sends).toEqual([]);

    failHeldSends = 0;
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + TELL + 12 * MIN);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    expect((await heldNoteState('qm-fl')).state).toBe('delivered');
    expect(heldNoticeKeys(SENDER)).toEqual([]);
  });

  it('a batch delivery that keeps failing across restarts (the failure clock forgotten) still tells the sender, by the note\'s own age', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-fr', t0, 'FYI: failing across deploys.');
    await batchNote('tm-fr', t0);
    failHeldSends = 1_000;
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    // A restart forgets when it first failed: each lap after one reads as a first failure.
    _resetQuietDelivery();
    await sweepColdHolds(t0 + 2 * TELL - MIN);
    expect(await queuedTells()).toEqual([]);
    _resetQuietDelivery();
    await sweepColdHolds(t0 + 2 * TELL + MIN);
    expect((await heldTells(SENDER))[0].text).toContain(`not delivered yet: ${QUIET_WAITS.failing.cause}.`);
  });

  it('a script\'s note has no session to tell; a note younger than the max hold is told on a later lap', async () => {
    await unreachable();
    snoozed.set('t-target', new Date(Date.now() + 5 * 24 * 60 * MIN).toISOString().slice(0, 10));
    const t0 = Date.now() - 2 * MIN;
    await scriptNote('qm-sc', t0);
    await taskNote('qm-late', t0 + 30 * MIN, 'FYI: later.');
    await sweepColdHolds(t0 + TELL + MIN);
    expect(await queuedTells()).toEqual([]);
    _resetQuietDelivery();
    await sweepColdHolds(t0 + TELL + 31 * MIN);
    expect((await heldTells(SENDER)).flatMap((p) => p.told.map((t) => t.mid))).toEqual(['qm-late']);
  });

  it('a stopped sender\'s tell waits and op_result says why; once the sender\'s task is complete it is written on the note\'s fate', async () => {
    await target('idle');
    phases.set('t-target', 'COMPLETE');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-sd', t0, 'The rollout finished.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(await heldTells(SENDER)).toHaveLength(1);

    // SENDER's record reads idle but its process is gone: stopped.
    const heldAt = Date.now();
    await sweepColdHolds(heldAt + COLD_HOLD_MAX_MS + MIN);
    expect(sends).toEqual([]);
    expect(await heldNoteState('qm-sd')).toMatchObject({ state: 'dropped', sender_told: expect.stringContaining(STOPPED_WAIT_WHY) });
    // A tell is never told about in turn.
    expect(await queuedTells()).toEqual([]);

    phases.set('t-vp', 'COMPLETE');
    _resetQuietDelivery();
    await sweepColdHolds(heldAt + COLD_HOLD_MAX_MS + 20 * MIN);
    expect(heldNoticeKeys(SENDER)).toEqual([]);
    const state = await heldNoteState('qm-sd');
    expect(state).toMatchObject({ state: 'dropped' });
    expect(state.why).toContain(DROP_WHY.complete);
    expect(state.why).toContain(`its sender was not told either: the notice that would tell it was dropped too, as ${DROP_WHY.tellComplete}`);
    expect(state.sender_told).toBeUndefined();
  });

  it('a restart keeps the clock: a batch that waited before it goes by its own time, not the restart\'s', async () => {
    await target('idle');
    const now = Date.now();
    await taskNote('qm-k', now - COLD_HOLD_MAX_MS + 10 * MIN, 'Held across a deploy.');
    await batchNote('tm-k', now - COLD_HOLD_MAX_MS + 10 * MIN);
    await persist();
    await stopHeldNotices();
    await _resetHeldStoreForTesting({ keepFile: true });
    await startHeldNotices();
    expect(heldNoticeKeys(TARGET)).toHaveLength(2);

    await sweepColdHolds(now);
    expect(sends).toEqual([]);
    await sweepColdHolds(now + 10 * MIN);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    expect((await heldNoteState('qm-k')).state).toBe('delivered');
  });

  it('a send that takes the session before the quiet line went out: the line is not dropped, it goes in line as a normal row', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-o', t0, 'FYI: rebased.');
    await batchNote('tm-o', t0);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    const [quietRow] = await getQueue(TARGET);
    const row = await sendMessageToSession(TARGET, 'how is it going?', { source: 'ui' });
    expect(isQuietTurn(TARGET)).toBe(false);
    // In one line, his row first (sessions/person-words-first.ts).
    expect(await drain()).toEqual([row.id, quietRow.id]);
    expect(await heldNoteState('qm-o')).toMatchObject({ state: 'delivered', row: quietRow.id });
  });

  it('a quiet line whose quiet turn ended unsent is asked to go as a normal message', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-e', t0, 'FYI.');
    await batchNote('tm-e', t0);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    endQuietTurn(TARGET, 'turn-before-delivery');
    await vi.waitFor(() => expect(sends).toHaveLength(2));
    expect(sends[1]).toEqual({ sessionId: TARGET, source: HELD_NOTES_SOURCE });
    expect((await getQueue(TARGET))).toHaveLength(1);
  });

  it('a write that failed (back to pending) or a restart mid-delivery: the quiet line goes again, never dropped', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-f', t0, 'FYI: shipped.');
    await batchNote('tm-f', t0);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    const [quietRow] = await getQueue(TARGET);
    const line = await markProcessing(TARGET);
    await revertToPending(line);
    expect(await drain()).toEqual([quietRow.id]);
    // A restart: the quiet turn is forgotten and the processing row reads pending, in doubt.
    resetQuietTurnsForTest();
    await loadQueue();
    expect(await drain()).toEqual([quietRow.id]);
    expect(await heldNoteState('qm-f')).toMatchObject({ state: 'delivered', row: quietRow.id });
  });

  it('a quiet line a Stop sets aside is shown in the queue (its Retry reaches it); a Walnut command\'s quiet row is not', async () => {
    await target('idle');
    const queued: string[] = [];
    bus.subscribe('quiet-due-queued', (e) => { if (e.name === EventNames.SESSION_MESSAGE_QUEUED) queued.push((e.data as { messageId: string }).messageId); },
      { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] });
    try {
      const t0 = Date.now() - 2 * MIN;
      await taskNote('qm-p', t0, 'FYI: parked by a Stop.');
    await batchNote('tm-p', t0);
      await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
      const [row] = await getQueue(TARGET);
      expect(queued).toEqual([row.id]);
      expect(await parkMessages([row], STOP_PARKED_REASON)).toBe(1);
      const shown = await withoutWalnutRows(await getQueue(TARGET));
      expect(shown.map((m) => m.id)).toEqual([row.id]);
      expect(await withoutWalnutRows([{ id: `${QUIET_ROW_PREFIX}idle-compact-x`, message: '/compact' }])).toEqual([]);
    } finally {
      bus.unsubscribe('quiet-due-queued');
    }
  });

  it('a quiet line that goes into a turn the CLI began by itself ends the quiet turn: that turn is a real one, not sent again', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-m', t0, 'FYI: written mid-turn.');
    await batchNote('tm-m', t0);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    const [row] = await getQueue(TARGET);
    expect(isQuietTurn(TARGET)).toBe(true);
    expect((await markProcessing(TARGET, undefined, { midTurn: true })).map((m) => m.id)).toEqual([row.id]);
    expect(isQuietTurn(TARGET)).toBe(false);
    // The end listener sends nothing more: the row is on its way.
    await new Promise((r) => setTimeout(r, 50));
    expect(sends).toHaveLength(1);
  });

  it('a failed send keeps the notes; the next try delivers them', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-z', t0, 'FYI: retried.');
    await batchNote('tm-z', t0);
    failHeldSends = 1;
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([]);
    expect((await heldNoteState('qm-z')).state).toBe('waiting');
    expect(isQuietTurn(TARGET)).toBe(false);
    _resetQuietDelivery();
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + MIN);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    expect((await heldNoteState('qm-z')).state).toBe('delivered');
  });

  it('the quiet line carries no riders: what arrives meanwhile waits for the next message', async () => {
    await target('idle');
    const notice = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'status' }, body: 'a status notice' });
    void holdRidingNotice(TARGET, notice);
    const row = await sendMessageToSession(TARGET, 'the line', { source: HELD_NOTES_SOURCE, wakeReason: 'test', bare: true, hinted: true });
    expect(row.message).not.toContain('a status notice');
    expect(heldNoticeKeys(TARGET)).toEqual(['riding-notices']);
  });

  it('a task waiting on the user with a quiet turn available gets a batch quietly', async () => {
    await target('idle');
    phases.set('t-target', 'NEED_ACTION');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-q', t0, 'FYI: approved upstream.');
    await batchNote('tm-q', t0);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    const [row] = await getQueue(TARGET);
    expect(isQuietRowId(row.id)).toBe(true);
    expect(isQuietTurn(TARGET)).toBe(true);
    expect((await heldNoteState('qm-q')).state).toBe('delivered');
  });

  it('no quiet turn can carry it and the task waits on the user: due notes and a batch wait for its next message; its sender is told once, at 60 minutes', async () => {
    await target('idle');
    await updateSessionRecord(TARGET, { pendingPermission: { requestId: 'perm-1', toolName: 'Bash' } });
    const t0 = Date.now() - 2 * MIN;
    await batchNote('tm-n', t0);
    await taskNote('qm-n', t0 + 5 * MIN, 'FYI: merged.');
    phases.set('t-target', 'NEED_ACTION');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([]);
    // The batch waits for the user; the note not due yet waits by its rule, as for an idle target.
    expect(await heldNoteState('tm-n@' + TARGET)).toMatchObject({ state: 'waiting', why: NEED_ACTION_WAIT_WHY });
    expect(await heldNoteState('qm-n')).toMatchObject({ state: 'waiting', why: IDLE_WAIT_WHY });

    // The note falls due: a normal turn would flip the task on his board, so it waits too.
    await sweepColdHolds(t0 + 5 * MIN + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([]);
    expect(await getQueue(TARGET)).toEqual([]);
    expect(await heldNoteState('qm-n')).toMatchObject({ state: 'waiting', why: NEED_ACTION_WAIT_WHY });
    expect(await queuedTells()).toEqual([]);
    _resetQuietDelivery();
    await sweepColdHolds(t0 + 5 * MIN + TELL + MIN);
    expect((await heldTells(SENDER))[0].text).toContain(`not delivered yet: ${QUIET_WAITS.needAction.cause}.`);
    expect(sends).toEqual([]);

    // Its next message carries them.
    const row = await sendMessageToSession(TARGET, 'here is the answer', { source: 'ui' });
    expect(row.message).toContain('FYI: merged.');
    expect(row.message).toContain('His words tm-n.');
  });

  it('an idle task that waits on the user with a quiet turn open gets its due notes at 15 minutes, quietly', async () => {
    await target('idle');
    phases.set('t-target', 'NEED_ACTION');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-nq', t0, 'FYI: the build is green.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS - 1);
    expect(sends).toEqual([]);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    const [row] = await getQueue(TARGET);
    expect(isQuietRowId(row.id)).toBe(true);
    expect(isQuietTurn(TARGET)).toBe(true);
    expect(await heldNoteState('qm-nq')).toMatchObject({ state: 'delivered', row: row.id });
  });

  it('a stopped task that waits on the user is resumed for due notes by a quiet row: the turn it starts is quiet', async () => {
    await target('stopped');
    phases.set('t-target', 'NEED_ACTION');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-ns', t0, 'FYI: stopped and waiting on him.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS - 1);
    expect(sends).toEqual([]);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    // The send the runner resumes the session for carries the quiet row, and the quiet turn is begun for it.
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    const [row] = await getQueue(TARGET);
    expect(isQuietRowId(row.id)).toBe(true);
    expect(isQuietTurn(TARGET)).toBe(true);
    expect(row.message).toContain('FYI: stopped and waiting on him.');
    expect(await heldNoteState('qm-ns')).toMatchObject({ state: 'delivered', row: row.id });
    // Its line goes out alone: the turn stays quiet.
    expect(await drain()).toEqual([row.id]);
    expect(isQuietTurn(TARGET)).toBe(true);
  });

  it('a stopped snoozed task is resumed by a quiet row the same way; a stopped task in no such state gets a normal message', async () => {
    await target('stopped');
    snoozed.set('t-target', new Date(Date.now() + 5 * 24 * 60 * MIN).toISOString().slice(0, 10));
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-ss', t0, 'FYI: snoozed and stopped.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    const [row] = await getQueue(TARGET);
    expect(isQuietRowId(row.id)).toBe(true);
    expect(isQuietTurn(TARGET)).toBe(true);
  });

  it('a stopped task held for the user that no quiet turn can reach (a lane) waits, told once; it never gets a normal turn', async () => {
    await target('stopped');
    phases.set('t-target', 'NEED_ACTION');
    await updateSessionRecord(TARGET, { lane: 'chat' } as never);
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-nl', t0, 'FYI: a lane cannot take it quietly.');
    for (const at of [t0 + COLD_HOLD_MAX_MS, t0 + TELL + MIN]) {
      _resetQuietDelivery();
      await sweepColdHolds(at);
    }
    expect(sends).toEqual([]);
    expect(await getQueue(TARGET)).toEqual([]);
    expect(await heldNoteState('qm-nl')).toMatchObject({ state: 'waiting', why: NEED_ACTION_WAIT_WHY });
    expect((await heldTells(SENDER))[0].text).toContain(`not delivered yet: ${QUIET_WAITS.needAction.cause}.`);
  });

  it('a quiet row whose quiet turn ended before it went out, for a task held for the user, is not sent on as a normal message', async () => {
    await target('stopped');
    phases.set('t-target', 'NEED_ACTION');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-ne', t0, 'FYI: its quiet turn timed out.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toHaveLength(1);
    const [quietRow] = await getQueue(TARGET);
    expect(isHeldNotesRowId(quietRow.id)).toBe(true);
    const info = vi.spyOn(log.session, 'info');
    endQuietTurn(TARGET, 'timeout');
    // Wait on the end listener's own decision: the task is held for the user, so the row waits.
    await vi.waitFor(() => expect(info.mock.calls.some(([m]) => String(m).includes('the task is held for the user, so it waits for the next message'))).toBe(true));
    expect(sends).toHaveLength(1);
    // No drain takes it alone as a normal row: not past its cap, not after a restart (the queue read again).
    expect(await drain()).toEqual([]);
    resetQuietTurnsForTest();
    await loadQueue();
    expect(await drain()).toEqual([]);
    expect((await getQueue(TARGET))[0]).toMatchObject({ id: quietRow.id, status: 'pending' });
    // It stays queued and goes with the session's next message, in its line.
    const row = await sendMessageToSession(TARGET, 'here is my answer', { source: 'ui' });
    expect(await drain()).toEqual([row.id, quietRow.id]);
  });

  it('a quiet row that went out and came back (a failed write) past its quiet turn is not sent again alone while its task is held for the user', async () => {
    await target('idle');
    phases.set('t-target', 'NEED_ACTION');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-nr', t0, 'FYI: a retry after its cap.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    const [quietRow] = await getQueue(TARGET);
    await revertToPending(await markProcessing(TARGET));
    endQuietTurn(TARGET, 'timeout');
    expect(await drain()).toEqual([]);
    // The user answered: the task no longer waits on him, and the row goes, under the line it went out in.
    phases.delete('t-target');
    expect(await drain()).toEqual([quietRow.id]);
  });

  it('after a restart the startup recovery opens the quiet turn again for its row, so the drain sends it quiet; never for a failed session', async () => {
    await target('stopped');
    phases.set('t-target', 'NEED_ACTION');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-nb', t0, 'FYI: queued before the restart.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    const [quietRow] = await getQueue(TARGET);
    resetQuietTurnsForTest();
    await loadQueue();
    expect(await reopenQuietNoteTurns([TARGET, SENDER])).toEqual([TARGET]);
    expect(quietTurnRow(TARGET)).toBe(quietRow.id);
    expect(await drain()).toEqual([quietRow.id]);
    expect(isQuietTurn(TARGET)).toBe(true);

    // A session that ended in an error is never resumed for notes: no quiet turn, and the row waits.
    resetQuietTurnsForTest();
    await revertToPending((await getQueue(TARGET)).filter((m) => m.id === quietRow.id));
    await updateSessionRecord(TARGET, { process_status: 'error' });
    expect(await reopenQuietNoteTurns([TARGET])).toEqual([]);
    expect(await drain()).toEqual([]);
  });

  it('a stopped task held for the user whose session ended in an error is not resumed for its notes: they wait, told once, and ride its next message', async () => {
    await target('stopped');
    await updateSessionRecord(TARGET, { process_status: 'error' });
    phases.set('t-target', 'NEED_ACTION');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-err', t0, 'FYI: its session failed.');
    for (const at of [t0 + COLD_HOLD_MAX_MS, t0 + TELL + MIN, t0 + 2 * TELL + MIN]) {
      _resetQuietDelivery();
      await sweepColdHolds(at);
    }
    expect(sends).toEqual([]);
    expect(await getQueue(TARGET)).toEqual([]);
    expect(await heldNoteState('qm-err')).toMatchObject({ state: 'waiting', why: waitWhy('sessionError') });
    const tells = await heldTells(SENDER);
    expect(tells).toHaveLength(1);
    expect(tells[0].text).toContain(`not delivered yet: ${QUIET_WAITS.sessionError.cause}.`);
    const row = await sendMessageToSession(TARGET, 'retry', { source: 'ui' });
    expect(row.message).toContain('FYI: its session failed.');
  });

  it('a parked row its delivery would put ahead (waiting for the agent) keeps the quiet turn off: a task held for the user waits; once it is gone the notes go quietly', async () => {
    await target('idle');
    phases.set('t-target', 'NEED_ACTION');
    await enqueueMessage(TARGET, 'run the build');
    await parkMessages(await markProcessing(TARGET), { reason: 'claude is missing', waitsFor: 'claude_missing' });
    expect((await getQueue(TARGET))[0]).toMatchObject({ status: 'parked', waitsFor: 'claude_missing' });
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-pk', t0, 'FYI: behind a parked row.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([]);
    expect(quietTurnRow(TARGET)).toBeUndefined();
    expect(await heldNoteState('qm-pk')).toMatchObject({ state: 'waiting', why: NEED_ACTION_WAIT_WHY });
    // The parked row is dismissed: the next lap carries the notes in a quiet turn.
    const { deleteMessage } = await import('../../../src/core/session-message-queue.js');
    expect(await deleteMessage(TARGET, (await getQueue(TARGET))[0].id)).toBe(true);
    _resetQuietDelivery();
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + MIN);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    expect(isQuietRowId((await getQueue(TARGET))[0].id)).toBe(true);
  });

  it('a snoozed idle task with a quiet turn open gets its due notes quietly', async () => {
    await target('idle');
    snoozed.set('t-target', new Date(Date.now() + 5 * 24 * 60 * MIN).toISOString().slice(0, 10));
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-sq', t0, 'FYI: snoozed but quiet.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    expect(isQuietRowId((await getQueue(TARGET))[0].id)).toBe(true);
  });

  it('a session whose task is gone is never started nor woken for a note; its next message carries it', async () => {
    await target('stopped', TARGET, 'gone-task');
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-gone', t0, 'FYI: nobody owns this.');
    for (const at of [t0 + COLD_HOLD_MAX_MS, t0 + 3 * TELL]) {
      _resetQuietDelivery();
      await sweepColdHolds(at);
    }
    expect(sends).toEqual([]);
    expect(await heldNoteState('qm-gone')).toMatchObject({ state: 'waiting', why: waitWhy('taskGone') });
    alive.add(TARGET);
    await updateSessionRecord(TARGET, { process_status: 'idle' });
    _resetQuietDelivery();
    await sweepColdHolds(t0 + 4 * TELL);
    expect(sends).toEqual([]);
    const row = await sendMessageToSession(TARGET, 'next', { source: 'ui' });
    expect(row.message).toContain('FYI: nobody owns this.');
  });

  it('no quiet turn can carry it and the task is snoozed: due notes and the batch wait for the snooze, then go as a normal message', async () => {
    await target('idle');
    await updateSessionRecord(TARGET, { pendingPermission: { requestId: 'perm-2', toolName: 'Bash' } });
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-s', t0, 'FYI: shipped.');
    await batchNote('tm-s', t0);
    snoozed.set('t-target', new Date(Date.now() + 24 * 60 * MIN).toISOString().slice(0, 10));
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([]);
    expect(await heldNoteState('tm-s@' + TARGET)).toMatchObject({ state: 'waiting', why: SNOOZED_WAIT_WHY });
    expect(await heldNoteState('qm-s')).toMatchObject({ state: 'waiting', why: SNOOZED_WAIT_WHY });

    snoozed.delete('t-target');
    _resetQuietDelivery();
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + MIN);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    expect((await heldNoteState('qm-s')).state).toBe('delivered');
  });

  // 2026-12-13, the VP from the daily audit: three title notices waited 173 to 257 minutes. A held
  // note is a held note: Walnut's own wake=false ones go by the same 15 minutes / 10.
  it('Walnut\'s own wake=false notice goes by the 15 minutes too: not before, once at it, both in one message', async () => {
    await target('idle');
    const t0 = Date.now() - 2 * MIN;
    await holdQuietNote(TARGET, { key: 'Walnut (title-topic)@local', label: 'Walnut (title-topic)' }, { at: t0, mid: 'qm-w', text: 'Your title moved.', by: 'walnut' });
    // One held before `by` was kept reads Walnut's by its key, and goes the same way.
    await holdQuietNote(TARGET, { key: 'Walnut (other)@local', label: 'Walnut (other)' }, { at: t0, mid: 'qm-w2', text: 'Older notice.' });
    const { deliverDueQuietNotes } = await import('../../../src/core/sessions/held-notices-sweep.js');
    // The lap answers how many targets it still holds for.
    expect(await deliverDueQuietNotes(t0 + COLD_HOLD_MAX_MS - 1000)).toBe(1);
    expect(sends).toEqual([]);
    expect(await deliverDueQuietNotes(t0 + COLD_HOLD_MAX_MS + 1000)).toBe(0);
    expect(sends).toHaveLength(1);
    expect((await heldNoteState('qm-w')).state).not.toBe('waiting');
    expect((await heldNoteState('qm-w2')).state).not.toBe('waiting');
  });

  it('the org off: CEO or a VP is not woken; an idle record whose process is gone is stopped, and started for due notes', async () => {
    await target('idle');
    roles.set('t-target', 'lead');
    _resetOrgEnabledForTesting(false);
    const t0 = Date.now() - 2 * MIN;
    await taskNote('qm-g', t0, 'FYI.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS);
    expect(sends).toEqual([]);
    expect((await heldNoteState('qm-g')).why).toContain('the org is off');

    _resetOrgEnabledForTesting(true);
    alive.delete(TARGET);
    _resetQuietDelivery();
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + MIN);
    expect(sends).toEqual([{ sessionId: TARGET, source: HELD_NOTES_SOURCE }]);
    const [row] = await getQueue(TARGET);
    expect(isQuietRowId(row.id)).toBe(false);
    expect(await heldNoteState('qm-g')).toMatchObject({ state: 'delivered', row: row.id });
  });

  it(`at most ${QUIET_DELIVERIES_PER_LAP} stopped sessions are started in one lap, the rest the next; a live target never waits for them`, async () => {
    const t0 = Date.now() - 2 * MIN;
    const sids = [0, 1, 2, 3].map((i) => `ffffffff-1111-4222-8333-55555555555${i}`);
    for (const [i, sid] of sids.entries()) {
      await target('stopped', sid, `t-${i}`);
      await taskNote(`qm-cap-${i}`, t0, `FYI ${i}.`, sid);
      await batchNote(`tm-cap-${i}`, t0, sid);
    }
    // Held last, so looked at last.
    await target('idle');
    await taskNote('qm-cap-live', t0 + 1, 'FYI live.');
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + 1);
    expect(sends.filter((x) => x.sessionId !== TARGET)).toHaveLength(QUIET_DELIVERIES_PER_LAP);
    expect(sends.filter((x) => x.sessionId === TARGET)).toHaveLength(1);
    await sweepColdHolds(t0 + COLD_HOLD_MAX_MS + MIN);
    expect(new Set(sends.map((x) => x.sessionId))).toEqual(new Set([...sids, TARGET]));
  });
});
