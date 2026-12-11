/**
 * Messages stuck on their way (src/core/sessions/delivery-stuck.ts): every message still waiting
 * past STUCK_AFTER_MS is counted for the `delivery.stuck` alarm, logged once, and a held one can be
 * settled by hand (delivered now, or closed with its sender told). 2026-12-11: a note to a stopped
 * task waited 230 hours with nobody looking.
 *
 * The class guard: every waiting state of the delivery ledger (DELIVERY_WAITING_STATES) has a stuck
 * counter, so a new way to wait fails here until it is counted.
 *
 * Real held-notices file, queue file, session store and delivery ledger.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>();
  return { ...actual, ...createMockConstants('walnut-delivery-stuck') };
});

const sent: Array<{ sid: string; text: string; source?: string; wakeReason?: string }> = [];
vi.mock('../../../src/core/session-message-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-message-queue.js')>();
  return {
    ...actual,
    sendMessageToSession: async (sid: string, text: string, opts?: { source?: string; wakeReason?: string }) => {
      sent.push({ sid, text, source: opts?.source, wakeReason: opts?.wakeReason });
      return { id: `qm-row-${sent.length}` };
    },
  };
});

import { SESSION_QUEUE_FILE, WALNUT_HOME } from '../../../src/constants.js';
import { setGaugeSink } from '../../../src/core/health-monitor/gauges.js';
import { builtinAlarm } from '../../../src/core/health-monitor/alarms.js';
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { holdQuietNote } from '../../../src/core/sessions/quiet-notes.js';
import { _clearHeldNotices, heldNoteState } from '../../../src/core/sessions/held-notices.js';
import { _resetHeldStoreForTesting, held, persist } from '../../../src/core/sessions/held-notices-store.js';
import { startHeldNotices, stopHeldNotices, _resetQuietDelivery } from '../../../src/core/sessions/held-notices-sweep.js';
import { readDeliveryLines } from '../../../src/core/sessions/delivery-ledger.js';
import { DELIVERY_WAITING_STATES } from '../../../src/web/routes/delivery.js';
import {
  DELIVERY_STUCK_METRIC, STUCK_AFTER_MS, STUCK_SOURCES, SettleError, _resetStuckWarnings, reportStuckMessages, settleHeldNote, stuckMessages,
} from '../../../src/core/sessions/delivery-stuck.js';
import { log } from '../../../src/logging/index.js';

const TARGET = 'dddddddd-1111-4222-8333-555555555555';
const SENDER = 'eeeeeeee-1111-4222-8333-555555555555';
const HOUR = 3_600_000;

const taskNote = (mid: string, at: number, text = `words of ${mid}`) => holdQuietNote(TARGET, { key: SENDER, label: 'Walnut VP [eeeeeeee]' },
  { at, mid, title: `note ${mid}`, text, from: SENDER, whole: true, fromTask: 't-vp', task: 't-target', by: 'session' });

async function queuedTells(): Promise<Array<{ callerSid: string; mid?: string; kind?: string }>> {
  await persist();
  return JSON.parse(await fsp.readFile(path.join(WALNUT_HOME, 'cache', 'held-notices.json'), 'utf8')).tells ?? [];
}

const gauges = new Map<string, number | null>();

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  _clearHeldNotices();
  _resetQuietDelivery();
  _resetSessionTrackerForTesting();
  _resetStuckWarnings();
  sent.length = 0;
  gauges.clear();
  setGaugeSink((k, v) => gauges.set(k, v));
  await createSessionRecord(SENDER, 't-vp', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
  await createSessionRecord(TARGET, 't-target', 'Acme', '/tmp', { initialProcessStatus: 'stopped' });
  await startHeldNotices();
});

afterEach(async () => {
  setGaugeSink(null);
  vi.restoreAllMocks();
  await stopHeldNotices();
  await _resetHeldStoreForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('stuck messages', () => {
  it('every waiting state of the delivery ledger has a stuck counter (class guard)', () => {
    for (const state of DELIVERY_WAITING_STATES) expect(STUCK_SOURCES, `state "${state}" has no stuck counter`).toHaveProperty(state);
  });

  it('the delivery.stuck alarm reads the gauge and opens a fix task', () => {
    const def = builtinAlarm('delivery.stuck');
    expect(def?.metric).toBe(DELIVERY_STUCK_METRIC);
    expect(def?.action.then).toBe('fix-task');
    expect(def?.description).toContain('/settle');
  });

  it('counts a held note past the stuck limit, not a younger one, and logs each once', async () => {
    const now = Date.now();
    await taskNote('qm-old-1', now - STUCK_AFTER_MS - HOUR);
    await taskNote('qm-new-1', now - HOUR);
    const warn = vi.spyOn(log.session, 'warn');
    expect((await stuckMessages(now)).map((s) => [s.id, s.state, s.sessionId])).toEqual([['qm-old-1', 'held', TARGET]]);
    expect(await reportStuckMessages(now)).toBe(1);
    expect(gauges.get(DELIVERY_STUCK_METRIC)).toBe(1);
    await reportStuckMessages(now + 10 * 60_000);
    expect(warn.mock.calls.filter(([m]) => String(m).startsWith('a message is stuck'))).toHaveLength(1);
  });

  it('counts a queue row past the stuck limit, pending or parked', async () => {
    const now = Date.now();
    const old = new Date(now - STUCK_AFTER_MS - HOUR).toISOString();
    await fsp.writeFile(SESSION_QUEUE_FILE, JSON.stringify({
      version: 1,
      queues: {
        [TARGET]: [
          { id: 'qm-q-old', sessionId: TARGET, message: 'x', status: 'pending', enqueuedAt: old },
          { id: 'qm-p-old', sessionId: TARGET, message: 'y', status: 'parked', enqueuedAt: old, parkedAt: old, parkedReason: 'cwd missing', sentBy: 'agent' },
          { id: 'qm-q-new', sessionId: TARGET, message: 'z', status: 'pending', enqueuedAt: new Date(now).toISOString() },
        ],
      },
    }));
    const stuck = await stuckMessages(now);
    expect(stuck.map((s) => [s.id, s.state]).sort()).toEqual([['qm-p-old', 'parked'], ['qm-q-old', 'queued']]);
    expect(await reportStuckMessages(now)).toBe(2);
  });

  it('counts only notes it can settle: a notice with no message id is not counted', async () => {
    const now = Date.now();
    const { holdFoldedNotice } = await import('../../../src/core/sessions/held-notices.js');
    await holdFoldedNotice(TARGET, 'note-dropped', { at: now - STUCK_AFTER_MS - HOUR, text: 'a tell', whole: true }, (ps) => `${ps.length}`, { now: now - STUCK_AFTER_MS - HOUR });
    expect(await stuckMessages(now)).toEqual([]);
  });

  it('nothing stuck reads 0, so the alarm clears', async () => {
    await taskNote('qm-new-2', Date.now() - HOUR);
    expect(await reportStuckMessages()).toBe(0);
    expect(gauges.get(DELIVERY_STUCK_METRIC)).toBe(0);
  });
});

describe('settling a held note by hand', () => {
  it('close drops it unread, records why, and tells its sender', async () => {
    const now = Date.now();
    await taskNote('qm-close-1', now - STUCK_AFTER_MS - HOUR);
    await taskNote('qm-keep-1', now - HOUR);
    await settleHeldNote('qm-close-1', 'close', 'said in the default instructions since');
    expect((await heldNoteState('qm-close-1'))?.state).toBe('dropped');
    expect((await heldNoteState('qm-keep-1'))?.state).toBe('waiting');
    expect(sent).toEqual([]);
    expect((await queuedTells()).some((t) => t.mid === 'qm-close-1' && t.callerSid === SENDER && t.kind === 'dropped')).toBe(true);
    await vi.waitFor(async () => {
      const line = (await readDeliveryLines(1)).find((l) => l.id === 'qm-close-1' && l.step === 'dropped');
      expect(line?.why).toContain('said in the default instructions since');
    });
    expect(await stuckMessages(now)).toEqual([]);
  });

  it('close leaves the notes folded with it reading without it, after a restart too', async () => {
    const now = Date.now();
    await taskNote('qm-fold-1', now - STUCK_AFTER_MS - HOUR, 'the stale words');
    await taskNote('qm-fold-2', now - 2 * HOUR, 'the words that stay');
    await taskNote('qm-fold-3', now - HOUR, 'more words that stay');
    await settleHeldNote('qm-fold-1', 'close', 'stale');
    const text = () => [...(held.get(TARGET)?.values() ?? [])].map((v) => v.text).join('\n');
    expect(text()).not.toContain('the stale words');
    expect(text()).toContain('the words that stay');
    // A restart: the fold's render is not stored, its text names the sender.
    await persist();
    await stopHeldNotices();
    await _resetHeldStoreForTesting({ keepFile: true });
    await startHeldNotices();
    await settleHeldNote('qm-fold-2', 'close', 'stale too');
    expect(text()).not.toContain('the words that stay');
    expect(text()).toContain('more words that stay');
    expect(text()).toContain('A note from Walnut VP [eeeeeeee]');
  });

  it('deliver sends what is held for its target now, as one message that wakes it', async () => {
    const now = Date.now();
    await taskNote('qm-go-1', now - STUCK_AFTER_MS - HOUR, 'please answer in Chinese');
    await taskNote('qm-go-2', now - HOUR, 'a second note');
    const out = await settleHeldNote('qm-go-1', 'deliver', 'its reader should still get it');
    expect(out).toEqual({ sessionId: TARGET, row: 'qm-row-1', settled: 2 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.sid).toBe(TARGET);
    expect(sent[0]!.text).toContain('please answer in Chinese');
    expect(sent[0]!.text).toContain('a second note');
    expect(sent[0]!.wakeReason).toContain('by hand');
    expect((await heldNoteState('qm-go-1'))?.state).toBe('delivered');
    expect(held.get(TARGET)).toBeUndefined();
  });

  it('refuses a note that is not held, or a settle with no reason', async () => {
    await expect(settleHeldNote('qm-none', 'close', 'x')).rejects.toBeInstanceOf(SettleError);
    await taskNote('qm-why-1', Date.now());
    await expect(settleHeldNote('qm-why-1', 'close', '  ')).rejects.toMatchObject({ code: 'bad_request' });
    expect((await heldNoteState('qm-why-1'))?.state).toBe('waiting');
  });
});
