/**
 * The class guard (2026-12-08, the CEO node: "seven turns tonight, 01:59Z to 04:46Z, each a batch
 * of notes that asked for no reply, each answerable only with agent-ack"; the VP's rule: a batch
 * holding only notes that ask for no reply that wakes a session on its own fails). The task's root
 * rule: notices carry only news and wake nothing.
 *
 * src/core/sessions/held-notices-sweep.ts deliverDueQuietNotes (the cold hold's lap) makes no send
 * for a target that holds only such parts, whatever they are, however old (1 h, 6 h, 3 days), for an
 * idle target (with a quiet turn open to it or not), a stopped one and one whose task waits on the
 * user, nor for their senders (each time point also holds the tells and runs the cold hold's whole
 * lap). They ride its next message. The one held part that may go alone is a batched notice
 * (PartMeta.batch), by its own clock only, each listed below by name and owner, so a new one fails
 * here until it is.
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
vi.mock('../../../src/core/task-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/task-manager.js')>();
  return {
    ...actual,
    getTask: async (id: string) => (phases.has(id)
      ? { id, phase: phases.get(id), ...(phases.get(id) === 'NEED_ACTION' ? { user_status: { state: 'needs' } } : {}) }
      : actual.getTask(id)),
  };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { sessionRunner } from '../../../src/providers/claude-code-session.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import { getQueue, resetCache, sendMessageToSession } from '../../../src/core/session-message-queue.js';
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { resetQuietTurnsForTest } from '../../../src/core/sessions/quiet-turn.js';
import { _resetOrgEnabledForTesting } from '../../../src/core/org/org-enabled.js';
import { stopColdHold, sweepColdHolds } from '../../../src/core/sessions/cold-hold.js';
import { holdQuietNote } from '../../../src/core/sessions/quiet-notes.js';
import { holdRidingNotice } from '../../../src/core/sessions/wake-policy.js';
import { _clearHeldNotices, heldNoticeKeys, holdFoldedNotice, holdNotice } from '../../../src/core/sessions/held-notices.js';
import { QUIET_NOTE_KEY, _resetHeldStoreForTesting, goesAlone, held } from '../../../src/core/sessions/held-notices-store.js';
import { DROP_TELL_KEY, _resetQuietDelivery, deliverDueQuietNotes, flushDropTells, startHeldNotices, stopHeldNotices } from '../../../src/core/sessions/held-notices-sweep.js';
import { BELOW_NOTICE_KEY, holdBelowNotice } from '../../../src/core/org/thread-below-notice.js';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const TARGET = 'dddddddd-2222-4222-8333-555555555555';
const SENDER = 'eeeeeeee-2222-4222-8333-555555555555';
const MIN = 60_000;
const HOUR = 60 * MIN;

/** Every kind of held part that asks for no reply, as its source holds it; `words` is what the next message must carry. */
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
const EACH_KIND = Object.values(KINDS);
KINDS['all of them at once'] = {
  words: 'FYI from the VP.',
  hold: async (sid, at) => { for (const k of EACH_KIND) await k.hold(sid, at); },
};

/**
 * Every place in src that holds a notice (how many hold calls it makes), and the KINDS entries that
 * prove what it holds never goes alone. A new place, or a new call, fails the source check below:
 * add its kind to KINDS (or, if it is a batch, to BATCHED).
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
};

/**
 * The batched notices: the only held parts that may go on their own (held-notices-store.ts goesAlone),
 * with their owner. The one exception to "a notice wakes nothing", by the user's own words (12-08,
 * passed on in request rq-924af4a49517): "leader also get a notification, but can batch them only
 * sned after x min or x messagef ... so far I think it make sense to be 15min and 5message. we can
 * adjust later". 12-10, the VP: 60 minutes or 10 messages (the 15 and 5 woke leaders 27 times in 12
 * hours, each turn answered only with agent-ack); 12-11: 4 hours or 20 messages (capped at the 12 one notice
 * keeps). A new member fails here until it is listed.
 */
const BATCHED: Record<string, { key: string; owner: string; rule: string }> = {
  'src/core/org/thread-below-notice.ts': {
    key: 'BELOW_NOTICE_KEY',
    owner: 'threads_below, lead task e7d47ac7 (commit acfe00b298)',
    rule: 'his words on threads below a leader, sent once 20 messages (capped at 12) or 4 hours are held (org.below_notice_messages, org.below_notice_minutes)',
  },
};

/** The targets a no-reply note must never wake on its own. */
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

describe('a slot holding only parts that ask for no reply never wakes a session on its own', () => {
  const cases = Object.keys(KINDS).flatMap((kind) => Object.keys(TARGETS).map((t) => [kind, t] as const));
  it.each(cases)('%s, for a target %s: no send at 1 h, 6 h or 3 days; its next message carries it', async (kind, targetKind) => {
    await TARGETS[targetKind]!();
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

describe('the only held part that goes on its own is a listed batch', () => {
  it('goesAlone is true only for a part with a sane batch rule under a quiet note key, whatever else the part says', () => {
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
          expect(goesAlone(key, part), `${key} ${JSON.stringify(part)}`).toBe(sane && key.startsWith(QUIET_NOTE_KEY));
        }
      }
    }
  });

  it('a batch held with every no-reply kind goes by its own clock only: nothing at 1 h, 6 h or 3 days, then ONE message with all of them', async () => {
    await TARGETS['idle, a quiet turn open to it']!();
    const t0 = Date.now();
    await KINDS['all of them at once']!.hold(TARGET, t0);
    await holdBelowNotice(TARGET, {
      messageId: 'tm-own-clock', at: t0, taskId: 't-below', taskTitle: 'Bed', threadId: 'th-1', threadTitle: 'Beds', words: 'His words.',
      rule: { afterMs: 5 * 24 * HOUR, count: 12 },
    });
    for (const [age, ms] of Object.entries(AGES)) {
      await lap(t0 + ms);
      expect(sends, `a batch not due yet, at ${age}`).toEqual([]);
    }
    await lap(t0 + 5 * 24 * HOUR);
    expect(sends).toEqual([TARGET]);
    const rows = await getQueue(TARGET);
    expect(rows).toHaveLength(1);
    for (const k of EACH_KIND) expect(rows[0]!.message).toContain(k.words);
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
