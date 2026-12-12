/**
 * The class guard (2026-12-08, the CEO node: "seven turns tonight, 01:59Z to 04:46Z, each a batch
 * of notes that asked for no reply, each answerable only with agent-ack"; the VP's rule: a batch
 * holding only notes that ask for no reply that wakes a session on its own fails). The task's root
 * rule then: notices carry only news and wake nothing.
 *
 * 2026-12-11, the user, after eight wake=false notes from a watcher session to an idle task waited up
 * to 21 hours (one said "offsite tomorrow 9am"): "can we make it fifteen minutes ... or ten messages".
 * The rule now, by class (src/core/sessions/held-notices-sweep.ts deliverDueQuietNotes, the cold
 * hold's lap; held-notices-store.ts goesAlone / batchDue; hold-limits.ts QUIET_NOTE_BATCH):
 *  - a quiet note a session or a script sent (QUIET) never goes before its rule (under 15 minutes
 *    and under 10 held for the target, every sender together) and always goes once it is due (15
 *    minutes, or the 10th), in ONE message with everything held for the target: to an idle target
 *    (with a quiet turn open to it or not) and a stopped one (that message starts it). A task that
 *    waits on the user or is snoozed always gets it too, and only ever in a quiet turn (a normal turn
 *    would flip it on his board; 2026-12-11, the lead: its stopped session is resumed, then the quiet
 *    turn, the board does not move, nothing unread, no push); a session no quiet turn can reach (a
 *    prompt open, a chat lane) waits for its next message (WAITS), as does a session whose task is
 *    gone, never started; the senders' tells keep their 60-minute base (TELL_AFTER_BASE_MS);
 *  - every send Walnut's own code makes with wake=false is marked Walnut's own (no caller, a source
 *    that is no person's, no callerLabel), so it never becomes a note that goes alone;
 *  - every other held part (RIDERS: Walnut's own notices, a sender's tells, a subtask's completion, a
 *    request's notices, a status notice, a topic's posts) never goes on its own, however old (1 h,
 *    6 h, 3 days), for any target, nor wakes its sender: it rides the next message;
 *  - a batched notice (PartMeta.batch, BATCHED below, each by name and owner) goes by its own rule only.
 * Each time point also holds the tells and runs the cold hold's whole lap.
 *
 * Real queue file, session store, held-notices file and bus; only the runner's "is a turn running"
 * and "is it alive" answers and the target task's phase are scripted.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>();
  return { ...actual, ...createMockConstants('walnut-quiet-never-alone') };
});

const phases = new Map<string, string>();
/** Tasks snoozed until a date (their start_date, src/core/snooze.ts). */
const snoozed = new Map<string, string>();
vi.mock('../../../src/core/task-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/task-manager.js')>();
  return {
    ...actual,
    // Any "t-" id is a task that exists; any other is gone.
    getTask: async (id: string) => (phases.has(id) || snoozed.has(id) || id.startsWith('t-')
      ? {
        id, phase: phases.get(id) ?? 'IN_PROGRESS', ...(phases.get(id) === 'NEED_ACTION' ? { user_status: { state: 'needs' } } : {}),
        ...(snoozed.has(id) ? { start_date: snoozed.get(id) } : {}),
      }
      : actual.getTask(id)),
  };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { sessionRunner } from '../../../src/providers/claude-code-session.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import { getQueue, resetCache, sendMessageToSession } from '../../../src/core/session-message-queue.js';
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { isQuietRowId, resetQuietTurnsForTest } from '../../../src/core/sessions/quiet-turn.js';
import { _resetOrgEnabledForTesting } from '../../../src/core/org/org-enabled.js';
import { stopColdHold, sweepColdHolds } from '../../../src/core/sessions/cold-hold.js';
import { holdQuietNote } from '../../../src/core/sessions/quiet-notes.js';
import { holdRidingNotice } from '../../../src/core/sessions/wake-policy.js';
import { _clearHeldNotices, heldNoticeKeys, holdFoldedNotice, holdNotice } from '../../../src/core/sessions/held-notices.js';
import { QUIET_NOTE_KEY, _resetHeldStoreForTesting, batchDue, goesAlone, held } from '../../../src/core/sessions/held-notices-store.js';
import { COLD_HOLD_MAX_COUNT, COLD_HOLD_MAX_MS, QUIET_NOTE_BATCH, RIDER_DROP_AFTER_MS, TELL_AFTER_BASE_MS } from '../../../src/core/sessions/hold-limits.js';
import { DROP_TELL_KEY, _resetQuietDelivery, deliverDueQuietNotes, flushDropTells, startHeldNotices, stopHeldNotices } from '../../../src/core/sessions/held-notices-sweep.js';
import { BELOW_NOTICE_KEY, holdBelowNotice } from '../../../src/core/org/thread-below-notice.js';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const TARGET = 'dddddddd-2222-4222-8333-555555555555';
const SENDER = 'eeeeeeee-2222-4222-8333-555555555555';
const MIN = 60_000;
const HOUR = 60 * MIN;

/** Every kind of held part that asks for no reply, as its source holds it; `words` is what the message that carries it must hold. */
const KINDS: Record<string, { words: string; hold: (sid: string, at: number) => Promise<unknown> }> = {
  'a session\'s wake=false note': {
    words: 'FYI from the VP.',
    hold: (sid, at) => holdQuietNote(sid, { key: SENDER, label: 'Walnut VP [eeeeeeee]' },
      { at, mid: 'qm-session', title: 'vp note', text: 'FYI from the VP.', from: SENDER, whole: true, fromTask: 't-vp', task: 't-target', by: 'session' }),
  },
  'a script\'s no-reply note': {
    words: 'Paused your job. No reply needed.',
    hold: (sid, at) => holdQuietNote(sid, { key: 'automation: watchdog@local', label: 'automation: watchdog (on local, not your user)' },
      { at, mid: 'qm-script', text: 'Paused your job. No reply needed.', task: 't-target', by: 'script' }),
  },
  'Walnut\'s own wake=false notice': {
    words: 'Your title moved.',
    hold: (sid, at) => holdQuietNote(sid, { key: 'Walnut (title-topic)@local', label: 'Walnut (title-topic)' }, { at, mid: 'qm-walnut', text: 'Your title moved.', by: 'walnut' }),
  },
  'Walnut\'s own, held before `by` was kept': {
    words: 'An older notice.',
    hold: (sid, at) => holdQuietNote(sid, { key: 'Walnut (other)@local', label: 'Walnut (other)' }, { at, mid: 'qm-walnut-old', text: 'An older notice.' }),
  },
  'a tell that a note was dropped': {
    words: 'Your note was dropped.',
    hold: (sid, at) => holdFoldedNotice(sid, DROP_TELL_KEY, {
      at, text: 'Your note was dropped.', whole: true, told: [{ callerSid: sid, op: 'task_send', reason: 'r', taskId: 't-x', kind: 'dropped', mid: 'qm-d' }],
    }, (parts) => parts.map((p) => p.text).join('\n\n'), { now: at }),
  },
  'a tell that a note still waits': {
    words: 'Your note is not delivered yet.',
    hold: (sid, at) => holdFoldedNotice(sid, DROP_TELL_KEY, {
      at, text: 'Your note is not delivered yet.', whole: true, told: [{ callerSid: sid, op: 'task_send', reason: 'r', taskId: 't-x', kind: 'waiting', mid: 'qm-w' }],
    }, (parts) => parts.map((p) => p.text).join('\n\n'), { now: at }),
  },
  'a subtask\'s completion its reply told': {
    words: 'Subtask t-sub completed.',
    hold: (sid, at) => holdNotice(sid, 'subtask-completed:t-sub', 'Subtask t-sub completed.', { now: at }),
  },
  'a request\'s timeout notice': {
    words: 'Your request timed out.',
    hold: (sid, at) => holdNotice(sid, 'request-timeout:rq-1', 'Your request timed out.', { now: at }),
  },
  'a request\'s overdue reminder': {
    words: 'A request to you is overdue.',
    hold: (sid, at) => holdNotice(sid, 'overdue:rq-2', 'A request to you is overdue.', { now: at }),
  },
  'a riding status notice': {
    words: 'A status notice.',
    hold: (sid, at) => holdRidingNotice(sid, 'A status notice.', at),
  },
  'a topic\'s folded posts': {
    words: 'A post on the topic.',
    hold: (sid, at) => holdFoldedNotice(sid, 'topic:tp-1', { at, topic: 'tp-1', text: 'A post on the topic.' }, (parts) => parts.map((p) => p.text).join('\n\n'), { now: at }),
  },
  'a topic not taken': {
    words: 'The topic was not taken.',
    hold: (sid, at) => holdNotice(sid, 'topic-not-taken:tp-2', 'The topic was not taken.', { now: at }),
  },
};
/** The kinds that go on their own by QUIET_NOTE_BATCH: a quiet note a session or a script sent. */
const QUIET = ['a session\'s wake=false note', 'a script\'s no-reply note'];
/** Every other kind: it never goes on its own, it rides. */
const RIDERS = Object.keys(KINDS).filter((k) => !QUIET.includes(k));
const EACH_RIDER = RIDERS.map((k) => KINDS[k]!);
KINDS['every rider at once'] = {
  words: 'Your title moved.',
  hold: async (sid, at) => { for (const k of EACH_RIDER) await k.hold(sid, at); },
};
RIDERS.push('every rider at once');

/**
 * Every place in src that holds a notice (how many hold calls it makes), and the KINDS entries that
 * prove what it holds goes by its class (QUIET by its rule, RIDERS never alone). A new place, or a new
 * call, fails the source check below: add its kind to KINDS (or, if it is a batch, to BATCHED).
 */
const HOLD_SITES: Record<string, { calls: number; kinds: string[] }> = {
  'src/core/sessions/quiet-notes.ts': { calls: 1, kinds: ['a session\'s wake=false note', 'a script\'s no-reply note', 'Walnut\'s own wake=false notice', 'Walnut\'s own, held before `by` was kept'] },
  'src/core/sessions/session-send-core.ts': { calls: 1, kinds: ['a session\'s wake=false note', 'a script\'s no-reply note', 'Walnut\'s own wake=false notice'] },
  'src/core/sessions/held-notices-sweep.ts': { calls: 1, kinds: ['a tell that a note was dropped', 'a tell that a note still waits'] },
  'src/core/sessions/subtask-notices.ts': { calls: 1, kinds: ['a subtask\'s completion its reply told'] },
  'src/core/sessions/session-request-notify.ts': { calls: 3, kinds: ['a request\'s timeout notice', 'a request\'s overdue reminder'] },
  'src/core/sessions/wake-policy.ts': { calls: 1, kinds: ['a riding status notice'] },
  'src/core/session-message-queue.ts': { calls: 1, kinds: ['a riding status notice'] },
  'src/core/topics/topic-delivery.ts': { calls: 1, kinds: ['a topic\'s folded posts'] },
  'src/core/topics/topic-replies.ts': { calls: 1, kinds: ['a topic not taken'] },
  // A batch: the one held part that goes alone, by its owner's design (BATCHED).
  'src/core/org/thread-below-notice.ts': { calls: 1, kinds: ['BATCHED'] },
  'src/core/org/direction-notice.ts': { calls: 1, kinds: ['BATCHED'] },
};

/**
 * The batched notices: held parts that go on their own by their OWN rule (held-notices-store.ts
 * goesAlone, PartMeta.batch), with their owner. The one exception to "a notice wakes nothing", by the user's own words (12-08,
 * passed on in request rq-924af4a49517): "leader also get a notification, but can batch them only
 * sned after x min or x messagef ... so far I think it make sense to be 15min and 5message. we can
 * adjust later". 12-10, the VP: 60 minutes or 10 messages (the 15 and 5 woke leaders 27 times in 12
 * hours, each turn answered only with agent-ack); 12-11: 4 hours or 20 messages (one such notice keeps
 * 20). 12-11, the user, for the quiet notes: 15 minutes or 10 (QUIET_NOTE_BATCH, not a batch rule
 * of a part: it is tested by class above). A new member fails here until it is listed.
 */
const BATCHED: Record<string, { key: string; owner: string; rule: string }> = {
  'src/core/org/thread-below-notice.ts': {
    key: 'BELOW_NOTICE_KEY',
    owner: 'threads_below, lead task e7d47ac7 (commit acfe00b298)',
    rule: 'his words on threads below a leader, sent once 20 messages or 4 hours are held (org.below_notice_messages, org.below_notice_minutes)',
  },
  // 12-12, the VP (rq of the org reflection mxklp916-9df3): hold them like the quiet notes, batched.
  'src/core/org/direction-notice.ts': {
    key: 'DIRECTION_HELD_KEY',
    owner: 'message no-loss, task 6d91aca7 (commit e4f07f93b2)',
    rule: 'direction a leader outside its line gave its workers, to a leader between turns, sent once 10 are held or the oldest waited 15 minutes (DIRECTION_BATCH)',
  },
};

const snoozeDay = () => new Date(Date.now() + 5 * 24 * HOUR).toISOString().slice(0, 10);

/** The targets a quiet note goes to once due, and a rider never wakes. */
const TARGETS: Record<string, () => Promise<void>> = {
  'idle, a quiet turn open to it': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
    alive.add(TARGET);
  },
  'idle, no quiet turn (a prompt open)': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
    await updateSessionRecord(TARGET, { pendingPermission: { requestId: 'perm-1', toolName: 'Bash' } });
    alive.add(TARGET);
  },
  'stopped': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'stopped' });
  },
  'NEED_ACTION (waits on the user)': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
    alive.add(TARGET);
    phases.set('t-target', 'NEED_ACTION');
  },
  'snoozed, a quiet turn open to it': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
    alive.add(TARGET);
    snoozed.set('t-target', snoozeDay());
  },
  'NEED_ACTION, stopped (resumed by the quiet row)': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'stopped' });
    phases.set('t-target', 'NEED_ACTION');
  },
  'snoozed, stopped (resumed by the quiet row)': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'stopped' });
    snoozed.set('t-target', snoozeDay());
  },
};

/** A target whose task is held for the user: what it gets is only ever a quiet turn's row. */
const heldForUser = () => phases.get('t-target') === 'NEED_ACTION' || snoozed.has('t-target');

/** Targets a due quiet note never goes to on its own: no quiet turn for a task held for the user, or a task that is gone. */
const WAITS: Record<string, () => Promise<void>> = {
  'NEED_ACTION, no quiet turn': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
    await updateSessionRecord(TARGET, { pendingPermission: { requestId: 'perm-2', toolName: 'Bash' } });
    alive.add(TARGET);
    phases.set('t-target', 'NEED_ACTION');
  },
  'NEED_ACTION, a chat lane (never a quiet turn)': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'stopped' });
    await updateSessionRecord(TARGET, { lane: 'chat' } as never);
    phases.set('t-target', 'NEED_ACTION');
  },
  'NEED_ACTION, stopped after an error (never resumed for notes)': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'stopped' });
    await updateSessionRecord(TARGET, { process_status: 'error' });
    phases.set('t-target', 'NEED_ACTION');
  },
  'snoozed, stopped after an error (never resumed for notes)': async () => {
    await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'stopped' });
    await updateSessionRecord(TARGET, { process_status: 'error' });
    snoozed.set('t-target', snoozeDay());
  },
  'its task gone, idle': async () => {
    await createSessionRecord(TARGET, 'gone-task', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
    alive.add(TARGET);
  },
  'its task gone, stopped': async () => {
    await createSessionRecord(TARGET, 'gone-task', 'Acme', '/tmp', { initialProcessStatus: 'stopped' });
  },
  'snoozed, idle, no quiet turn': async () => {
    await TARGETS['idle, no quiet turn (a prompt open)']!();
    snoozed.set('t-target', snoozeDay());
  },
};

const AGES: Record<string, number> = { '1 h': HOUR, '6 h': 6 * HOUR, '3 days': 3 * 24 * HOUR };

const alive = new Set<string>();
let sends: string[] = [];

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
  _clearHeldNotices();
  _resetQuietDelivery();
  _resetSessionTrackerForTesting();
  phases.clear();
  snoozed.clear();
  alive.clear();
  resetQuietTurnsForTest();
  _resetOrgEnabledForTesting(true);
  sends = [];
  vi.spyOn(sessionRunner, 'isTurnRunning').mockReturnValue(false);
  vi.spyOn(sessionRunner, 'holdsLiveSession').mockImplementation((sid: string) => alive.has(sid));
  // The sender is idle and alive too: what is told to it must not wake it either.
  await createSessionRecord(SENDER, 't-vp', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
  alive.add(SENDER);
  await startHeldNotices();
  bus.subscribe('quiet-never-alone', (e) => {
    if (e.name === EventNames.SESSION_SEND) sends.push((e.data as { sessionId: string }).sessionId);
  }, { global: true, interest: [EventNames.SESSION_SEND] });
});

afterEach(async () => {
  stopColdHold();
  resetQuietTurnsForTest();
  _resetOrgEnabledForTesting();
  bus.unsubscribe('quiet-never-alone');
  vi.restoreAllMocks();
  await stopHeldNotices();
  await _resetHeldStoreForTesting();
  resetCache();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

/** One time point: the quiet lap as a first look, the tells it queued held for their senders, then the cold hold's whole lap. */
async function lap(at: number): Promise<void> {
  _resetQuietDelivery();
  await deliverDueQuietNotes(at);
  await flushDropTells();
  _resetQuietDelivery();
  await sweepColdHolds(at);
  await flushDropTells();
}

/** Only TARGET was sent to, once, under the held notes' source: never the sender. */
function sentOnce(): void {
  expect(sends, 'one wake, of the target only').toEqual([TARGET]);
}

describe('a rider never goes on its own, for any target', () => {
  const cases = RIDERS.flatMap((kind) => [...Object.keys(TARGETS), ...Object.keys(WAITS)].map((t) => [kind, t] as const));
  it.each(cases)('%s, for a target %s: no send at 1 h, 6 h or 3 days; its next message carries it', async (kind, targetKind) => {
    await (TARGETS[targetKind] ?? WAITS[targetKind])!();
    const t0 = Date.now();
    await KINDS[kind]!.hold(TARGET, t0);
    for (const [key, v] of held.get(TARGET) ?? []) {
      for (const p of v.parts ?? []) expect(goesAlone(key, p), `${key} goes alone`).toBe(false);
    }
    const keys = heldNoticeKeys(TARGET);
    expect(keys.length).toBeGreaterThan(0);

    for (const [age, ms] of Object.entries(AGES)) {
      // Every lap a first look (no retry clock or park hides a send), the senders' tells held, and the whole cold hold lap.
      await lap(t0 + ms);
      expect(sends, `${kind}, ${targetKind}, at ${age}: no session woken, the sender neither`).toEqual([]);
      expect(await getQueue(TARGET), `${kind}, ${targetKind}, at ${age}`).toEqual([]);
      expect(await getQueue(SENDER), `${kind}: its sender, at ${age}`).toEqual([]);
      expect(heldNoticeKeys(TARGET), `${kind}: still held at ${age}`).toEqual(keys);
    }

    // Never lost: the target's next message carries it.
    const row = await sendMessageToSession(TARGET, 'next step', { source: 'ui' });
    expect(row.message).toContain(KINDS[kind]!.words);
    expect(heldNoticeKeys(TARGET)).toEqual([]);
  });
});

describe('a quiet note goes by its rule: never before 15 minutes or the 10th, always once due', () => {
  it('the rule is one named pair, the cold hold\'s numbers: 15 minutes or 10 notes', () => {
    expect(QUIET_NOTE_BATCH).toEqual({ afterMs: COLD_HOLD_MAX_MS, count: COLD_HOLD_MAX_COUNT });
    expect(QUIET_NOTE_BATCH).toEqual({ afterMs: 15 * MIN, count: 10 });
    // What a wait sets off keeps its old base: only when things go moved to 15 minutes.
    expect(TELL_AFTER_BASE_MS).toBe(HOUR);
    expect(RIDER_DROP_AFTER_MS).toBe(HOUR);
  });

  const cases = QUIET.flatMap((kind) => Object.keys(TARGETS).map((t) => [kind, t] as const));
  it.each(cases)('%s, for a target %s: nothing a moment before 15 minutes, then ONE message with everything held', async (kind, targetKind) => {
    await TARGETS[targetKind]!();
    const t0 = Date.now() - MIN;
    await KINDS[kind]!.hold(TARGET, t0);
    // A rider held with it goes with it.
    await KINDS['a request\'s timeout notice']!.hold(TARGET, t0);
    for (const [key, v] of held.get(TARGET) ?? []) {
      for (const p of v.parts ?? []) expect(goesAlone(key, p), key).toBe(key.startsWith(QUIET_NOTE_KEY));
    }
    for (const at of [t0, t0 + 5 * MIN, t0 + QUIET_NOTE_BATCH.afterMs - 1000]) {
      await lap(at);
      expect(sends, `${kind}, ${targetKind}: not before its rule`).toEqual([]);
    }
    await lap(t0 + QUIET_NOTE_BATCH.afterMs);
    sentOnce();
    const rows = await getQueue(TARGET);
    expect(rows).toHaveLength(1);
    for (const words of [KINDS[kind]!.words, 'Your request timed out.']) expect(rows[0]!.message).toContain(words);
    if (heldForUser()) expect(isQuietRowId(rows[0]!.id), `${targetKind}: only ever a quiet turn`).toBe(true);
    expect(heldNoticeKeys(TARGET)).toEqual([]);
    expect(await getQueue(SENDER)).toEqual([]);
    // Delivered once.
    await lap(t0 + 2 * QUIET_NOTE_BATCH.afterMs);
    sentOnce();
  });

  it.each(Object.keys(TARGETS))('10 notes from 3 senders go at the 10th, for a target %s; 9 wait', async (targetKind) => {
    await TARGETS[targetKind]!();
    const t0 = Date.now() - MIN;
    const senders = [
      { key: SENDER, label: 'Walnut VP [eeeeeeee]', by: 'session' as const, from: SENDER },
      { key: 'ffffffff-2222-4222-8333-555555555555', label: 'Other task [ffffffff]', by: 'session' as const, from: 'ffffffff-2222-4222-8333-555555555555' },
      { key: 'automation: watchdog@local', label: 'automation: watchdog (on local, not your user)', by: 'script' as const },
    ];
    for (let i = 0; i < QUIET_NOTE_BATCH.count; i++) {
      const s = senders[i % senders.length]!;
      await holdQuietNote(TARGET, { key: s.key, label: s.label }, {
        at: t0 + i * 1000, mid: `qm-count-${i}`, text: `Count note ${i}.`, task: 't-target', by: s.by,
        ...(s.from ? { from: s.from, whole: true } : {}),
      });
      if (i === QUIET_NOTE_BATCH.count - 2) {
        await lap(t0 + 30_000);
        expect(sends, `${QUIET_NOTE_BATCH.count - 1} held: none goes`).toEqual([]);
      }
    }
    expect(batchDue(TARGET, 'notes')).toMatchObject({ at: -Infinity, why: 'batch-count', parts: QUIET_NOTE_BATCH.count, notes: true });
    await lap(t0 + 40_000);
    sentOnce();
    const rows = await getQueue(TARGET);
    expect(rows).toHaveLength(1);
    for (let i = 0; i < QUIET_NOTE_BATCH.count; i++) expect(rows[0]!.message).toContain(`Count note ${i}.`);
    if (heldForUser()) expect(isQuietRowId(rows[0]!.id), `${targetKind}: only ever a quiet turn`).toBe(true);
    expect(rows[0]!.message).toContain('reached its number of messages');
  });

  it('a stopped target is started with them: one normal message (no quiet row) on the normal send path', async () => {
    await TARGETS['stopped']!();
    const t0 = Date.now() - MIN;
    await KINDS['a session\'s wake=false note']!.hold(TARGET, t0);
    await lap(t0 + QUIET_NOTE_BATCH.afterMs);
    sentOnce();
    const [row] = await getQueue(TARGET);
    expect(isQuietRowId(row!.id)).toBe(false);
    expect(row!.status).toBe('pending');
    expect(row!.message).toContain('FYI from the VP.');
  });

  const waitCases = QUIET.flatMap((kind) => Object.keys(WAITS).map((t) => [kind, t] as const));
  it.each(waitCases)('%s, for a target %s: no send at 15 minutes, 1 h, 6 h or 3 days; its next message carries it', async (kind, targetKind) => {
    await WAITS[targetKind]!();
    const t0 = Date.now() - MIN;
    await KINDS[kind]!.hold(TARGET, t0);
    for (const at of [t0 + QUIET_NOTE_BATCH.afterMs, ...Object.values(AGES).map((ms) => t0 + ms)]) {
      await lap(at);
      expect(sends, `${kind}, ${targetKind}: waits`).toEqual([]);
      expect(await getQueue(TARGET)).toEqual([]);
    }
    if (phases.has('t-target')) expect(phases.get('t-target')).toBe('NEED_ACTION');
    const row = await sendMessageToSession(TARGET, 'next step', { source: 'ui' });
    expect(row.message).toContain(KINDS[kind]!.words);
  });
});

describe('Walnut\'s own wake=false sends are marked its own, so none becomes a note that goes alone', () => {
  it('every performSessionSend in src with wake: false and no caller names a source that is no person\'s, and no callerLabel', async () => {
    const { isPersonSource } = await import('../../../src/core/sessions/send-sent-by.js');
    const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((d) => {
      const rel = `${dir}/${d.name}`;
      return d.isDirectory() ? walk(rel) : rel.endsWith('.ts') ? [rel] : [];
    });
    /** The argument text of each call, by balanced parentheses. */
    const callsIn = (src: string): string[] => {
      const out: string[] = [];
      for (const m of src.matchAll(/\bperformSessionSend\(/g)) {
        let depth = 1;
        let i = m.index! + m[0].length;
        for (; i < src.length && depth > 0; i++) { if (src[i] === '(') depth++; else if (src[i] === ')') depth--; }
        out.push(src.slice(m.index! + m[0].length, i - 1));
      }
      return out;
    };
    const found: string[] = [];
    for (const rel of walk('src')) {
      const src = read(rel);
      for (const args of callsIn(src)) {
        if (!/\bwake: false\b/.test(args) || /\bcallerSid\b/.test(args)) continue;
        found.push(rel);
        expect(args, `${rel}: an internal wake=false send names no callerLabel (it would read as a script's note, which goes alone)`).not.toMatch(/\bcallerLabel\b|\bcallerJob\b/);
        const lit = args.match(/\bsource: '([^']+)'/)?.[1];
        const ident = args.match(/\bsource: ([A-Z][A-Z0-9_]*)\b/)?.[1];
        const value = lit ?? (ident ? src.match(new RegExp(`\\b${ident} = '([^']+)'`))?.[1] : undefined);
        expect(value, `${rel}: an internal wake=false send names its source as a string or a const of this file, so it reads as Walnut's own`).toBeTruthy();
        expect(isPersonSource(value), `${rel}: source '${value}' is a person's: the note would not be Walnut's own`).toBe(false);
      }
    }
    // Today's: the follow-up answer's two notes and the title-topic notice.
    expect(found.sort()).toEqual(['src/core/org/follow-up-answer.ts', 'src/core/org/follow-up-answer.ts', 'src/core/sessions/title-topic-notice.ts']);
  });
});

describe('the held parts that go on their own are the quiet notes and the listed batches', () => {
  it('goesAlone: a quiet note a session or a script sent, or a part with a sane batch rule, under a quiet note key; nothing else', () => {
    const keys = [`${QUIET_NOTE_KEY}${SENDER}`, `${QUIET_NOTE_KEY}automation: x@local`, `${QUIET_NOTE_KEY}Walnut (t)@local`, BELOW_NOTICE_KEY,
      DROP_TELL_KEY, 'riding-notices', 'topic:tp', 'topic-not-taken:tp', 'subtask-completed:t', 'request-timeout:r', 'overdue:r'];
    const metas: Array<Record<string, unknown>> = [
      {}, { by: 'session', from: SENDER, whole: true, mid: 'm' }, { by: 'script', mid: 'm' }, { by: 'walnut' }, { topic: 'tp' },
      { told: [{ callerSid: SENDER, mid: 'm', reason: 'r', kind: 'waiting' }], whole: true }, { waitTold: 1 }, { waitUntold: { at: 1, why: 'w' } },
    ];
    const batches: Array<[unknown, boolean]> = [
      [undefined, false], [{ afterMs: 15 * MIN, count: 5 }, true], [{ afterMs: 0, count: 1 }, true],
      [{ afterMs: -1, count: 5 }, false], [{ afterMs: 1, count: 0 }, false], [{ afterMs: Number.NaN, count: 5 }, false], ['yes', false],
    ];
    for (const key of keys) {
      for (const meta of metas) {
        for (const [batch, sane] of batches) {
          const part = { at: 1, text: 't', ...meta, ...(batch === undefined ? {} : { batch }) };
          const by = meta.by;
          const fromSomeone = by === undefined ? !key.startsWith(`${QUIET_NOTE_KEY}Walnut (`) : by !== 'walnut';
          expect(goesAlone(key, part), `${key} ${JSON.stringify(part)}`).toBe(key.startsWith(QUIET_NOTE_KEY) && (sane || fromSomeone));
        }
      }
    }
  });

  it('a batch held with every rider goes by its own clock only: nothing at 15 minutes, 1 h, 6 h or 3 days, then ONE message with all of them', async () => {
    await TARGETS['idle, a quiet turn open to it']!();
    const t0 = Date.now();
    await KINDS['every rider at once']!.hold(TARGET, t0);
    await holdBelowNotice(TARGET, {
      messageId: 'tm-own-clock', at: t0, taskId: 't-below', taskTitle: 'Bed', threadId: 'th-1', threadTitle: 'Beds', words: 'His words.',
      rule: { afterMs: 5 * 24 * HOUR, count: 12 },
    });
    for (const [age, ms] of Object.entries({ '15 min': QUIET_NOTE_BATCH.afterMs, ...AGES })) {
      await lap(t0 + ms);
      expect(sends, `a batch not due yet, at ${age}`).toEqual([]);
    }
    await lap(t0 + 5 * 24 * HOUR);
    sentOnce();
    const rows = await getQueue(TARGET);
    expect(rows).toHaveLength(1);
    for (const k of EACH_RIDER) expect(rows[0]!.message).toContain(k.words);
    expect(rows[0]!.message).toContain('His words.');
  });

  it('every place that holds a notice is in the matrix; a part with a batch rule comes only from a listed owner', () => {
    const found: Record<string, number> = {};
    const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((d) => {
      const rel = `${dir}/${d.name}`;
      return d.isDirectory() ? walk(rel) : rel.endsWith('.ts') ? [rel] : [];
    });
    const call = /\b(?:holdNotice|holdFoldedNotice|holdQuietNote|holdRidingNotice)(?:<[^>()]*>)?\(/g;
    for (const rel of walk('src')) {
      const lines = read(rel).split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l) && !/\bfunction (holdNotice|holdFoldedNotice|holdQuietNote|holdRidingNotice)\b/.test(l));
      const n = lines.join('\n').match(call)?.length ?? 0;
      if (n) found[rel] = n;
    }
    const listed = Object.fromEntries(Object.entries(HOLD_SITES).map(([f, site]) => [f, site.calls]));
    expect(found, 'a new place holds a notice: add its kind to KINDS (or, a batch, to BATCHED) and HOLD_SITES').toEqual(listed);
    for (const site of Object.values(HOLD_SITES)) for (const k of site.kinds) if (k !== 'BATCHED') expect(Object.keys(KINDS)).toContain(k);

    // A part with a batch rule: only from the listed owners, under their key.
    for (const rel of walk('src')) {
      const src = read(rel);
      if (!call.test(src)) continue;
      call.lastIndex = 0;
      // A `batch` property (a field or an object literal's, not a parameter) in a file that names a batch rule's `afterMs`.
      const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
      const sets = /(^|[{,])\s*batch\??: /m.test(code) && /\bafterMs\b/.test(code);
      if (!sets) continue;
      expect(Object.keys(BATCHED), `${rel} holds a part with a batch rule: list it in BATCHED with its owner`).toContain(rel);
      expect(src).toContain(BATCHED[rel]!.key);
    }
    expect(Object.keys(BATCHED).every((f) => HOLD_SITES[f]?.kinds.includes('BATCHED'))).toBe(true);
  });
});
