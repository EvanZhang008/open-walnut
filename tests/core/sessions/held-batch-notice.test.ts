/**
 * A batched notice (a held part with its own batch rule, PartMeta.batch: today the direction notice,
 * src/core/org/direction-notice.ts) in the held-notices store: held-notices-store.ts quietDueAt and
 * capParts; held-notices-sweep.ts deliverDueQuietNotes. Pinned here:
 *  - one notice per session holds every message, each once (a replay holds nothing);
 *  - none of its messages is pushed out by the fold cap or ages out while the batch waits; the byte
 *    bound cuts the oldest to a line naming them, and past the hard bound the oldest go with their fate;
 *  - an idle target gets it on its own once its count of messages wait, or once the oldest waited its
 *    minutes, not a minute before, through the real cold-hold lap and send path; other quiet notes
 *    keep the cold hold's max; a stopped target is never started for a batch alone.
 * Real held-notices file, session store, queue and bus; only the runner's "is a turn running" answer
 * is scripted. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>();
  return { ...actual, ...createMockConstants('walnut-batch-notice') };
});

// The leader's task is there (a session whose task is gone is never woken for a note: held-notices-sweep.ts).
vi.mock('../../../src/core/task-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/task-manager.js')>();
  return { ...actual, getTask: async (id: string) => (id === 't-lead' ? { id, phase: 'IN_PROGRESS' } : actual.getTask(id)) };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { sessionRunner } from '../../../src/providers/claude-code-session.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import { getQueue, resetCache } from '../../../src/core/session-message-queue.js';
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { resetQuietTurnsForTest } from '../../../src/core/sessions/quiet-turn.js';
import { _resetOrgEnabledForTesting } from '../../../src/core/org/org-enabled.js';
import { COLD_HOLD_MAX_MS, stopColdHold, sweepColdHolds } from '../../../src/core/sessions/cold-hold.js';
import { holdQuietNote } from '../../../src/core/sessions/quiet-notes.js';
import { _clearHeldNotices, heldNoteState, holdFoldedNotice, noteKnown } from '../../../src/core/sessions/held-notices.js';
import { _resetHeldStoreForTesting, FOLD_PARTS_MAX, held, quietDueAt } from '../../../src/core/sessions/held-notices-store.js';
import { _resetQuietDelivery, startHeldNotices, stopHeldNotices } from '../../../src/core/sessions/held-notices-sweep.js';
import { DIRECTION_HELD_KEY as KEY, renderDirections, type DirectionPart } from '../../../src/core/org/direction-notice.js';

const LEADER = 'aaaaaaaa-1111-4222-8333-555555555555';
const MIN = 60_000;
const RULE = { afterMs: 240 * MIN, count: 20 };
/** The most of one message a part quotes here (as a notice's writer caps its words). */
const WORDS_MAX = 600;

let sends: string[] = [];
const alive = new Set<string>();

type Part = DirectionPart & { title: string };
const hold = async (i: number, at: number, words = `Move the rhubarb crown ${i}?`) => {
  const mid = `tm-garden-${i}@${LEADER}`;
  if (noteKnown(mid)) return false;
  const chars = [...words];
  const text = chars.length > WORDS_MAX ? `${chars.slice(0, WORDS_MAX).join('')}…` : words;
  const part: Part = { at, mid, task: 'task-beds', title: 'Raised beds (task-beds) · thread th-rhubarb "Rhubarb bed"', text, batch: RULE };
  await holdFoldedNotice<Part>(LEADER, KEY, part, (parts, dropped) => renderDirections(parts, dropped), { now: at });
  return true;
};
const partsHeld = () => (held.get(LEADER)?.get(KEY)?.parts ?? []) as Array<{ text: string; mid: string; title: string }>;

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
  _clearHeldNotices();
  _resetQuietDelivery();
  _resetSessionTrackerForTesting();
  resetQuietTurnsForTest();
  _resetOrgEnabledForTesting(true);
  alive.clear();
  sends = [];
  vi.spyOn(sessionRunner, 'isTurnRunning').mockReturnValue(false);
  vi.spyOn(sessionRunner, 'holdsLiveSession').mockImplementation((sid: string) => alive.has(sid));
  await createSessionRecord(LEADER, 't-lead', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
  alive.add(LEADER);
  await startHeldNotices();
  bus.subscribe('batch-notice-test', (e) => {
    if (e.name === EventNames.SESSION_SEND) sends.push((e.data as { sessionId: string }).sessionId);
  }, { global: true, interest: [EventNames.SESSION_SEND] });
});

afterEach(async () => {
  stopColdHold();
  resetQuietTurnsForTest();
  _resetOrgEnabledForTesting();
  bus.unsubscribe('batch-notice-test');
  vi.restoreAllMocks();
  await stopHeldNotices();
  await _resetHeldStoreForTesting();
  resetCache();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('one notice per session', () => {
  it('holds each message once, words as held', async () => {
    const t0 = Date.now() - MIN;
    expect(await hold(1, t0)).toBe(true);
    expect(await hold(1, t0)).toBe(false);
    await hold(2, t0 + 1000, 'line two');
    const parts = partsHeld();
    expect(parts.map((p) => p.mid)).toEqual([`tm-garden-1@${LEADER}`, `tm-garden-2@${LEADER}`]);
    const text = held.get(LEADER)!.get(KEY)!.text;
    expect(text).toContain('- Move the rhubarb crown 1?');
    expect(text).toContain('- line two');
  });
});

describe('never lost to the cap', () => {
  it('more of his messages than a notice keeps, while the batch waits: none is pushed out, none ages out', async () => {
    // 2026-12-12, the Reflection VP's audit: 12 of his thread messages copied to a project lead were
    // pushed out by the cap while the batch waited for the lead.
    const t0 = Date.now() - 10 * MIN;
    const n = FOLD_PARTS_MAX + 5;
    for (let i = 0; i < n; i++) await hold(i, t0 + i * 1000);
    expect(partsHeld().map((p) => p.mid)).toEqual(Array.from({ length: n }, (_, i) => `tm-garden-${i}@${LEADER}`));
    for (const i of [0, 4]) expect((await heldNoteState(`tm-garden-${i}@${LEADER}`)).state).toBe('waiting');
    const { expiredByAge, HOLD_MAX_MS } = await import('../../../src/core/sessions/held-notices-store.js');
    expect(expiredByAge(held.get(LEADER)!.get(KEY)!, Date.now() + HOLD_MAX_MS + MIN)).toBe(false);
  });

  it('a script\'s notes with their message ids past the cap are all kept; Walnut\'s own are capped', async () => {
    const now = Date.now();
    for (let i = 0; i < FOLD_PARTS_MAX + 3; i++) {
      await holdQuietNote(LEADER, { key: 'automation: digest@host', label: 'automation: digest' }, { at: now + i, mid: `qm-digest-${i}`, text: `digest ${i}. No reply needed.`, by: 'script' });
    }
    const mids = [...(held.get(LEADER)?.values() ?? [])].flatMap((v) => (v.parts ?? []) as Array<{ mid?: string }>).map((p) => p.mid).filter((m) => m?.startsWith('qm-digest-'));
    expect(mids).toHaveLength(FOLD_PARTS_MAX + 3);
    // Walnut's own quiet notes carry an id too, but never go alone: they stay capped.
    for (let i = 0; i < FOLD_PARTS_MAX + 3; i++) {
      await holdQuietNote(LEADER, { key: 'walnut@local', label: 'Walnut (status)' }, { at: now + i, mid: `qm-own-${i}`, text: `status ${i}.`, by: 'walnut' });
    }
    const own = [...(held.get(LEADER)?.values() ?? [])].flatMap((v) => (v.parts ?? []) as Array<{ mid?: string }>).filter((p) => p.mid?.startsWith('qm-own-'));
    expect(own).toHaveLength(FOLD_PARTS_MAX);
  });

  it('bounded in bytes: a script that never stops sending to a target that never takes them loses its oldest, each with its fate', async () => {
    const { WHOLE_HELD_MAX_BYTES } = await import('../../../src/core/sessions/held-notices-store.js');
    const now = Date.now();
    const words = 'x'.repeat(1990) + '. No reply needed.';
    const n = Math.ceil(WHOLE_HELD_MAX_BYTES / Buffer.byteLength(words)) + 4;
    for (let i = 0; i < n; i++) {
      await holdQuietNote(LEADER, { key: 'automation: watch@host', label: 'automation: watch' }, { at: now + i, mid: `qm-watch-${i}`, text: words, by: 'script' });
    }
    const parts = [...(held.get(LEADER)?.values() ?? [])].flatMap((v) => (v.parts ?? []) as Array<{ mid?: string; text?: string }>).filter((p) => p.mid?.startsWith('qm-watch-'));
    expect(parts.filter((p) => !(p as { cut?: true }).cut).reduce((b, p) => b + Buffer.byteLength(p.text ?? ''), 0)).toBeLessThanOrEqual(WHOLE_HELD_MAX_BYTES);
    // A script's words live nowhere else, so none is cut to a line: the oldest go, with their fate.
    expect(parts.length).toBeLessThan(n);
    expect(parts.some((p) => (p as { cut?: true }).cut)).toBe(false);
    expect(parts.at(-1)?.mid).toBe(`qm-watch-${n - 1}`);
    expect((await heldNoteState('qm-watch-0')).state).toBe('dropped');
  });
});

describe('a batch held for a stopped leader, far past what one message holds', () => {
  // 2026-12-13: a stopped Main's batch read "3 older ones could not be kept" (pushed out on 12-12,
  // before the count cap was lifted), and 38 copied to another leader on 12-09 were lost the same way.
  it('none is ever dropped: each keeps its place, and the oldest name their task, thread and message', async () => {
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    const { WHOLE_HELD_MAX_BYTES } = await import('../../../src/core/sessions/held-notices-store.js');
    await updateSessionRecord(LEADER, { process_status: 'stopped' });
    alive.delete(LEADER);
    const words = '\u6211'.repeat(WORDS_MAX);
    const n = Math.ceil(WHOLE_HELD_MAX_BYTES / Buffer.byteLength(words)) * 2;
    const t0 = Date.now() - 10 * MIN;
    for (let i = 0; i < n; i++) await hold(i, t0 + i, words);
    const parts = partsHeld();
    expect(parts).toHaveLength(n);
    // The words kept stay within the bound; each cut one is a short line.
    const cut = parts.filter((p) => (p as { cut?: true }).cut);
    expect(cut.length).toBeGreaterThan(0);
    expect(parts.filter((p) => !(p as { cut?: true }).cut).reduce((b, p) => b + Buffer.byteLength(p.text), 0)).toBeLessThanOrEqual(WHOLE_HELD_MAX_BYTES);
    for (const p of cut) expect(Buffer.byteLength(p.text)).toBeLessThan(400);
    expect(parts[0]!.text).toContain('message tm-garden-0');
    expect(parts[0]!.text).toContain('task task-beds');
    expect(parts.at(-1)!.text).toBe(words);
    for (let i = 0; i < n; i++) expect((await heldNoteState(`tm-garden-${i}@${LEADER}`)).state).not.toBe('dropped');
    // The notice it reads says nothing was lost.
    expect(held.get(LEADER)?.get(KEY)?.text).not.toContain('could not be kept');
  });

  it('the cut lines are kept on disk: a restart reads them back cut, never dropped', async () => {
    const { WHOLE_HELD_MAX_BYTES, openStore } = await import('../../../src/core/sessions/held-notices-store.js');
    const words = 'x'.repeat(WORDS_MAX);
    const n = Math.ceil(WHOLE_HELD_MAX_BYTES / WORDS_MAX) + 10;
    const t0 = Date.now() - 10 * MIN;
    for (let i = 0; i < n; i++) await hold(i, t0 + i, words);
    expect(partsHeld()[0]).toMatchObject({ cut: true });
    await _resetHeldStoreForTesting({ keepFile: true });
    await openStore();
    expect(partsHeld()).toHaveLength(n);
    expect(partsHeld()[0]).toMatchObject({ cut: true, mid: `tm-garden-0@${LEADER}` });
  });

  it('past the hard bound the oldest go, and each reads dropped by its id', async () => {
    const { HELD_ID_HARD_MAX_BYTES } = await import('../../../src/core/sessions/held-notices-store.js');
    const t0 = Date.now() - 10 * MIN;
    // Short words: never cut (no shorter), so only the hard bound holds them.
    const n = Math.ceil(HELD_ID_HARD_MAX_BYTES / 120) + 20;
    for (let i = 0; i < n; i++) await hold(i, t0 + i, `w${i}`);
    expect(partsHeld().length).toBeLessThan(n);
    expect((await heldNoteState(`tm-garden-0@${LEADER}`)).state).toBe('dropped');
    expect((await heldNoteState(`tm-garden-${n - 1}@${LEADER}`)).state).not.toBe('dropped');
    expect(held.get(LEADER)?.get(KEY)?.text).toContain('could not be kept');
  });
});

describe('a stopped leader', () => {
  it('holding only a batch, due: not started, and its notes say they ride the next message (not a 15 minute start)', async () => {
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    await updateSessionRecord(LEADER, { process_status: 'stopped' });
    alive.delete(LEADER);
    const t0 = Date.now() - 10 * MIN;
    for (let i = 0; i < RULE.count; i++) await hold(i, t0 + i);
    await sweepColdHolds(t0 + RULE.afterMs + MIN);
    expect(sends).toEqual([]);
    expect((await heldNoteState(`tm-garden-0@${LEADER}`)).why).toContain('a batched notice alone never starts it');
  });

  // 2026-12-14, the VP: an audit read thread copies up to 17.8 hours late and could not tell one
  // waiting for its stopped leader from one waiting for its own 4 hours / 20: such a wait left no line.
  it('a batch held past its time says so once, with why and when it fell due; not before its time, nor every lap', async () => {
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    const { log } = await import('../../../src/logging/index.js');
    const warn = vi.spyOn(log.session, 'warn');
    const said = () => warn.mock.calls.filter(([m]) => m === 'held batch past its time, not delivered: it waits on');
    await updateSessionRecord(LEADER, { process_status: 'stopped' });
    alive.delete(LEADER);
    const t0 = Date.now() - 10 * MIN;
    await hold(0, t0);
    await sweepColdHolds(t0 + RULE.afterMs - MIN);
    expect(said()).toEqual([]);
    await sweepColdHolds(t0 + RULE.afterMs + MIN);
    await vi.waitFor(() => expect(said()).toHaveLength(1));
    expect(said()[0]![1]).toMatchObject({ sessionId: LEADER, reason: 'stoppedBatch', dueAt: new Date(t0 + RULE.afterMs).toISOString(), dueBy: 'batch-time', pastDueMin: 1 });
    expect(String((said()[0]![1] as { why: string }).why)).toContain('a batched notice alone never starts it');
    for (const m of [3, 30, 90]) await sweepColdHolds(t0 + RULE.afterMs + m * MIN);
    // A sweep waits for the lap before it: the 90-minute look is over before the count is read.
    await sweepColdHolds(t0 + RULE.afterMs + 90 * MIN);
    expect(said()).toHaveLength(1);
    // Past the first long-wait step after its time: said again.
    await sweepColdHolds(t0 + RULE.afterMs + 4 * 60 * MIN + MIN);
    await vi.waitFor(() => expect(said()).toHaveLength(2));
    expect(sends).toEqual([]);
  });
});

describe('when it goes on its own', () => {
  it('one short of the count: due its minutes after the oldest, not a minute before; then one message with all of them', async () => {
    const t0 = Date.now() - 2 * MIN;
    for (let i = 1; i < RULE.count; i++) await hold(i, t0 + i * 1000);
    expect(quietDueAt(LEADER, COLD_HOLD_MAX_MS)).toBe(t0 + 1000 + RULE.afterMs);
    expect((await heldNoteState(`tm-garden-1@${LEADER}`)).why).toContain(new Date(t0 + 1000 + RULE.afterMs).toISOString());

    await sweepColdHolds(t0 + 1000 + RULE.afterMs - 1);
    expect(sends).toEqual([]);
    await sweepColdHolds(t0 + 1000 + RULE.afterMs);
    expect(sends).toEqual([LEADER]);
    const rows = await getQueue(LEADER);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.message).toContain(`${RULE.count - 1} times a leader outside your line`);
    expect(rows[0]!.message).toContain('a batch of them reached its time');
    expect(rows[0]!.message).not.toContain('waited 60 minutes');
    expect(partsHeld()).toEqual([]);
  });

  it('the message that reaches the count makes it due at once', async () => {
    const t0 = Date.now() - MIN;
    for (let i = 1; i < RULE.count; i++) await hold(i, t0 + i * 1000);
    await sweepColdHolds(t0 + 10_000);
    expect(sends).toEqual([]);
    await hold(RULE.count, t0 + RULE.count * 1000);
    expect(quietDueAt(LEADER, COLD_HOLD_MAX_MS)).toBe(-Infinity);
    await sweepColdHolds(t0 + 20_000);
    expect(sends).toEqual([LEADER]);
    expect((await getQueue(LEADER))[0]!.message).toContain(`${RULE.count} times a leader outside your line`);
    expect((await getQueue(LEADER))[0]!.message).toContain('reached its number of messages');
  });

  it('another quiet note alone keeps the cold hold\'s max', async () => {
    const t0 = Date.now() - MIN;
    await holdQuietNote(LEADER, { key: 'automation: hedge@local', label: 'automation: hedge (on local, not your user)' },
      { at: t0, mid: 'qm-hedge', text: 'Trimmed the hedge. No reply needed.', task: 't-lead', by: 'script' });
    expect(quietDueAt(LEADER, COLD_HOLD_MAX_MS)).toBe(t0 + COLD_HOLD_MAX_MS);
    await hold(1, t0 + 1000);
    // Whichever comes first: the note's max hold or the batch's time.
    expect(quietDueAt(LEADER, COLD_HOLD_MAX_MS)).toBe(Math.min(t0 + COLD_HOLD_MAX_MS, t0 + 1000 + RULE.afterMs));
  });
});
