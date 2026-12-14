/**
 * His words on a thread of a task below reach the leader in batches (experiment threads_below,
 * src/core/org/thread-below-notice.ts; held-notices-store.ts quietDueAt; held-notices-sweep.ts
 * deliverDueQuietNotes). Pinned here:
 *  - the rule: 4 hours and 20 messages by default (one such notice keeps 20), config.yaml's org.below_notice_minutes and
 *    org.below_notice_messages when sane, a count never above what one notice keeps;
 *  - one notice per leader session holds every message, quoted, each once (a replay holds nothing);
 *  - an idle leader gets it on its own once its count of messages wait, or once the oldest waited its minutes,
 *    not a minute before, through the real cold-hold lap and send path; other quiet notes keep the
 *    cold hold's max.
 * Real held-notices file, session store, queue and bus; only the runner's "is a turn running" answer
 * is scripted. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>();
  return { ...actual, ...createMockConstants('walnut-below-notice') };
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
import { _clearHeldNotices, heldNoteState } from '../../../src/core/sessions/held-notices.js';
import { _resetHeldStoreForTesting, FOLD_PARTS_MAX, foldCapOf, held, quietDueAt } from '../../../src/core/sessions/held-notices-store.js';
import { _resetQuietDelivery, startHeldNotices, stopHeldNotices } from '../../../src/core/sessions/held-notices-sweep.js';
import { BELOW_NOTICE_KEY, BELOW_WORDS_MAX, belowRuleOf, holdBelowNotice, renderBelow } from '../../../src/core/org/thread-below-notice.js';
import { hisNewWords } from '../../../src/core/org/thread-below-heard.js';
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js';

const LEADER = 'aaaaaaaa-1111-4222-8333-555555555555';
const MIN = 60_000;
const RULE = belowRuleOf(undefined);

let sends: string[] = [];
const alive = new Set<string>();

const hold = (i: number, at: number, words = `Move the rhubarb crown ${i}?`) => holdBelowNotice(LEADER, {
  messageId: `tm-garden-${i}`, at, taskId: 'task-beds', taskTitle: 'Raised beds', threadId: 'th-rhubarb', threadTitle: 'Rhubarb  bed', words, rule: RULE,
});
const partsHeld = () => (held.get(LEADER)?.get(BELOW_NOTICE_KEY)?.parts ?? []) as Array<{ text: string; mid: string; title: string }>;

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
  bus.subscribe('below-notice-test', (e) => {
    if (e.name === EventNames.SESSION_SEND) sends.push((e.data as { sessionId: string }).sessionId);
  }, { global: true, interest: [EventNames.SESSION_SEND] });
});

afterEach(async () => {
  stopColdHold();
  resetQuietTurnsForTest();
  _resetOrgEnabledForTesting();
  bus.unsubscribe('below-notice-test');
  vi.restoreAllMocks();
  await stopHeldNotices();
  await _resetHeldStoreForTesting();
  resetCache();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('the batch\'s words', () => {
  // 2026-12-11 (the org reflection): a VP answered each batch by telling him his words had reached their task.
  it('ask for the agent-ack line, never a note to him that his words arrived', () => {
    const text = renderBelow([{ at: Date.now(), mid: 'm@s', task: 't', text: 'hi', title: 'T (t) · thread th-1 "x"' }]);
    expect(text).toContain('answer with the agent-ack line alone');
    expect(text).toContain('never tell him his words reached their task');
  });
});

describe('the batch rule', () => {
  it('4 hours and 20 messages by default, the count capped by what a notice keeps; the configured values when sane', () => {
    expect(RULE).toEqual({ afterMs: 240 * MIN, count: 20 });
    expect(belowRuleOf({ below_notice_minutes: 2.5, below_notice_messages: 3 })).toEqual({ afterMs: 150_000, count: 3 });
    expect(belowRuleOf({ below_notice_minutes: -1, below_notice_messages: 0 })).toEqual(RULE);
    expect(belowRuleOf({ below_notice_minutes: 'soon', below_notice_messages: 2.5 })).toEqual(RULE);
    expect(belowRuleOf({ below_notice_messages: 500 }).count).toBe(foldCapOf(BELOW_NOTICE_KEY));
    // Its own cap, above the one every other folded notice keeps.
    expect(foldCapOf(BELOW_NOTICE_KEY)).toBe(20);
    expect(foldCapOf('quiet-note:someone')).toBe(FOLD_PARTS_MAX);
  });
});

describe('his new words a write filed', () => {
  const T0 = Date.parse('2026-12-08T09:00:00.000Z')
  const at = (m: number) => new Date(T0 + m * MIN).toISOString()
  const f = (messages: OrgThread['messages']): ThreadsFile => ({ version: 1, taskId: 'task-beds', threads: [{ id: 'th-rhubarb', title: 'Rhubarb bed', state: 'working', createdAt: at(0), updatedAt: at(0), messages } as OrgThread] })
  const m = (id: string, via: string, extra: Record<string, unknown> = {}) => ({ id, at: at(1), text: `Words of ${id}`, via, ...extra }) as OrgThread['messages'][number]

  it('his chat, follow-up and letter words, and a post he made now; never an agent\'s reply, a split, an import or what was there', () => {
    const before = f([m('tm-0', 'chat')])
    const after = f([m('tm-0', 'chat'), m('tm-1', 'chat'), m('tm-2', 'follow-up'), m('tm-3', 'letter'), m('tm-4', 'import'), m('tm-5', 'split'),
      m('tm-6', 'chat', { delivery: { state: 'pending', by: 'task:task-plan' } }), m('tm-7', 'chat', { mergedFrom: 'th-other' }), m('tm-8', 'chat', { delivery: { state: 'pending' } })])
    expect(hisNewWords(before, after).map((x) => x.messageId)).toEqual(['tm-1', 'tm-2', 'tm-3', 'tm-8'])
    expect(hisNewWords(before, after, true).map((x) => x.messageId)).toEqual(['tm-1', 'tm-2', 'tm-3', 'tm-4', 'tm-8'])
  })
})

describe('one notice per leader session', () => {
  it('holds each message once, quoted with its task and thread, words capped', async () => {
    const t0 = Date.now() - MIN;
    expect(await hold(1, t0)).toBe(true);
    expect(await hold(1, t0)).toBe(false);
    await hold(2, t0 + 1000, 'line one\n\nline two')
    await hold(3, t0 + 2000, '\u5408'.repeat(BELOW_WORDS_MAX + 10));
    const parts = partsHeld();
    expect(parts.map((p) => p.mid)).toEqual([`tm-garden-1@${LEADER}`, `tm-garden-2@${LEADER}`, `tm-garden-3@${LEADER}`]);
    expect(parts[0]!.title).toBe('Raised beds (task-beds) · thread th-rhubarb "Rhubarb bed"');
    expect([...parts[2]!.text]).toHaveLength(BELOW_WORDS_MAX + 1);
    const text = held.get(LEADER)!.get(BELOW_NOTICE_KEY)!.text;
    expect(text).toContain('3 messages of his on threads of tasks below you');
    expect(text).toContain('> Move the rhubarb crown 1?');
    expect(text).toContain('> line one\n>\n> line two');
    expect(text).toContain('nothing waits on an answer');
  });
});

describe('never lost to the cap', () => {
  it('more of his messages than a notice keeps, while the batch waits: none is pushed out, none ages out', async () => {
    // 2026-12-12, the Reflection VP's audit: 12 of his thread messages copied to a project lead were
    // pushed out by the cap while the batch waited for the lead.
    const t0 = Date.now() - 10 * MIN;
    const n = foldCapOf(BELOW_NOTICE_KEY) + 5;
    for (let i = 0; i < n; i++) await hold(i, t0 + i * 1000);
    expect(partsHeld().map((p) => p.mid)).toEqual(Array.from({ length: n }, (_, i) => `tm-garden-${i}@${LEADER}`));
    for (const i of [0, 4]) expect((await heldNoteState(`tm-garden-${i}@${LEADER}`)).state).toBe('waiting');
    const { expiredByAge, HOLD_MAX_MS } = await import('../../../src/core/sessions/held-notices-store.js');
    expect(expiredByAge(held.get(LEADER)!.get(BELOW_NOTICE_KEY)!, Date.now() + HOLD_MAX_MS + MIN)).toBe(false);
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

describe('his words held for a stopped leader, far past what one message holds', () => {
  // 2026-12-13: a stopped Main's batch read "3 older ones could not be kept" (pushed out on 12-12,
  // before the count cap was lifted), and 38 copied to another leader on 12-09 were lost the same way.
  it('none is ever dropped: each keeps its place, and the oldest name their task, thread and message', async () => {
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    const { WHOLE_HELD_MAX_BYTES } = await import('../../../src/core/sessions/held-notices-store.js');
    await updateSessionRecord(LEADER, { process_status: 'stopped' });
    alive.delete(LEADER);
    const words = '\u6211'.repeat(BELOW_WORDS_MAX);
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
    expect(parts[0]!.text).toContain('task-beds');
    expect(parts.at(-1)!.text).toBe(words);
    for (let i = 0; i < n; i++) expect((await heldNoteState(`tm-garden-${i}@${LEADER}`)).state).not.toBe('dropped');
    // The notice it reads says nothing was lost.
    expect(held.get(LEADER)?.get(BELOW_NOTICE_KEY)?.text).not.toContain('could not be kept');
  });

  it('the cut lines are kept on disk: a restart reads them back cut, never dropped', async () => {
    const { WHOLE_HELD_MAX_BYTES, openStore } = await import('../../../src/core/sessions/held-notices-store.js');
    const words = 'x'.repeat(BELOW_WORDS_MAX);
    const n = Math.ceil(WHOLE_HELD_MAX_BYTES / BELOW_WORDS_MAX) + 10;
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
    expect(held.get(LEADER)?.get(BELOW_NOTICE_KEY)?.text).toContain('each is still on its own thread');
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

describe('late filings', () => {
  it('words he wrote over an hour before they were filed are no news: no leader is told', async () => {
    const { tellBelow } = await import('../../../src/core/org/thread-below-notice.js')
    const old = new Date(Date.now() - 72 * 3_600_000).toISOString()
    expect(await tellBelow('task-beds', [{ messageId: 'tm-old', at: old, threadId: 'th-rhubarb', threadTitle: 'Rhubarb bed', words: 'Move the rhubarb?' }])).toBe(0)
    expect(held.get(LEADER)?.get(BELOW_NOTICE_KEY)).toBeUndefined()
  })

  it('each message says its day as well as its time', async () => {
    await hold(1, Date.parse('2026-12-05T14:03:00.000Z'))
    expect(held.get(LEADER)!.get(BELOW_NOTICE_KEY)!.text).toContain('12-05 14:03 UTC')
  })
})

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
    expect(rows[0]!.message).toContain(`${RULE.count - 1} messages of his`);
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
    expect((await getQueue(LEADER))[0]!.message).toContain(`${RULE.count} messages of his`);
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
