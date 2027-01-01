/**
 * Paced resumes (src/core/sessions/resume-pace.ts) at real numbers: 60 stopped sessions woken at once on
 * a full host, a restart in the middle, twelve hours of overload, a load that flaps or cannot be read, a
 * person's message among them. Real queue file, session and task stores, bus and runner; the host's load
 * and the clock are the test's, and only the CLI's spawn is a stand-in that notes what it was given.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>();
  return { ...actual, ...createMockConstants('walnut-resume-pace') };
});
vi.mock('../../../src/providers/session-manager.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/providers/session-manager.js')>(), ensureLocalDaemon: async () => {},
}));

import { WALNUT_HOME } from '../../../src/constants.js';
import { ClaudeCodeSession, SessionRunner } from '../../../src/providers/claude-code-session.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import { updateConfig } from '../../../src/core/config-manager.js';
import { getQueue, resetCache, sendMessageToSession } from '../../../src/core/session-message-queue.js';
import { parkStalePending } from '../../../src/core/session-queue-park.js';
import { mutateStore } from '../../../src/core/session-queue-store.js';
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js';
import { __resetHostAdmissionForTesting, __setHostViewForTesting, queuedStartFirst, slotHoldersOn } from '../../../src/core/sessions/host-admission.js';
import {
  idleStartFits,
  _paceStateForTesting, _resetResumePaceForTesting, cancelResumeWait, DRIP_MS, paceLap, recoveryMayGo, RESUME_STAGGER_MS, resumeNow, resumeWaitOf, waitAfterSend, wouldPace,
} from '../../../src/core/sessions/resume-pace.js';
import { sweepDeliveryRetries } from '../../../src/core/sessions/delivery-retry.js';
import { stuckMessages } from '../../../src/core/sessions/delivery-stuck.js';
import { FIX_SEND_SOURCE } from '../../../src/core/health-monitor/fix-task.js';
import { endKeptWork } from '../../helpers/end-kept-work.js';

const HOST = '__local__';
const SLOTS = 7;
const T0 = Date.parse('2026-03-01T08:00:00.000Z');
const sidOf = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

type Inner = { clearActiveProcessing(sid: string): void; activeProcessing: Map<string, unknown> | Set<string>; processNext(sid: string): Promise<void> };
let runner: SessionRunner;
/** What each spawn of the CLI was given: the session and the message numbers in its line, in order. */
let spawns: { sid: string; at: number; marks: string[] }[] = [];
let load: { full: boolean; unreadable?: boolean };
let taskOf: Map<string, string>;
let running: Set<string>;
let spawnFails: Set<string>;

const inner = () => runner as unknown as Inner;
const marksIn = (text: string) => [...text.matchAll(/\bm-\d+-\d+\b/g)].map((m) => m[0]);
const marksOf = (sid: string) => spawns.filter((s) => s.sid === sid).flatMap((s) => s.marks);
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** Waits for work the bus set off; the test's own timeout catches one that never comes. */
async function until(what: () => boolean | Promise<boolean>): Promise<void> {
  while (!await what()) await new Promise((r) => setTimeout(r, 2));
}

async function newRunner(): Promise<void> {
  runner = new SessionRunner();
  runner.init();
  await runner.startupRecoveryDone;
}

/** The server goes away and comes back: memory gone, disk kept. */
async function restart(): Promise<void> {
  runner.destroy();
  await endKeptWork();
  _resetResumePaceForTesting();
  __resetHostAdmissionForTesting();
  resetCache();
  await newRunner();
}

async function session(i: number, extra: Record<string, unknown> = {}): Promise<string> {
  const sid = sidOf(i);
  // A task's id is its time and four random digits: 60 made in one frozen millisecond meet now and then.
  advance(1);
  const { task } = await addTask({ title: `Work item ${i}`, project: 'Acme' });
  await updateTaskRaw(task.id, { phase: 'IN_PROGRESS', ...extra } as never);
  taskOf.set(sid, task.id);
  await createSessionRecord(sid, task.id, 'Acme', '/tmp', { initialProcessStatus: 'stopped' } as never);
  return sid;
}

const send = (sid: string, mark: string, source = 'peer') => sendMessageToSession(sid, `Item ${mark}`, { source, taskId: taskOf.get(sid) });

/** Its turn is over and its process has gone. */
async function ends(sid: string): Promise<void> {
  running.delete(sid);
  inner().clearActiveProcessing(sid);
  await updateSessionRecord(sid, { process_status: 'stopped', pid: undefined } as never);
}

/** One look of the pacer, and what it let go is delivered. */
async function lap(): Promise<string[]> {
  const before = spawns.length;
  const waited = _paceStateForTesting().waiting;
  await paceLap();
  const { waiting } = _paceStateForTesting();
  const went = waited.filter((sid) => !waiting.includes(sid) && !spawnFails.has(sid));
  await until(() => went.every((sid) => running.has(sid) && spawns.slice(before).some((s) => s.sid === sid)));
  return spawns.slice(before).map((s) => s.sid);
}

/** Every send of the wave has been judged: it waits or it went. */
const judged = (sids: string[]) => until(() => sids.every((s) => resumeWaitOf(s) !== null || running.has(s)));

beforeEach(async () => {
  await endKeptWork();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  resetCache();
  _resetSessionTrackerForTesting();
  _resetResumePaceForTesting();
  __resetHostAdmissionForTesting();
  bus.clear();
  spawns = []; load = { full: true }; taskOf = new Map(); running = new Set(); spawnFails = new Set();
  await updateConfig({ experimental: { paced_resumes: true } } as never);
  __setHostViewForTesting(async (host) => {
    if (load.unreadable) return undefined;
    const taken = new Set([...slotHoldersOn(host), ...[...running].map((s) => taskOf.get(s)!)]).size;
    const fullReasons = [...(taken >= SLOTS ? [`all ${SLOTS} slots taken`] : []), ...(load.full ? ['load past 6 per CPU'] : [])];
    return { host, label: 'this computer', known: true, running: taken, runningLimit: SLOTS, busy: fullReasons.length > 0, reasons: [], full: fullReasons.length > 0, fullReasons, score: 0 };
  });
  vi.spyOn(ClaudeCodeSession.prototype, 'send').mockImplementation(function (this: ClaudeCodeSession, ...args: unknown[]) {
    const [text, , sid] = args as [string, unknown, string];
    const settled = args.find((a) => typeof a === 'function') as (ok: boolean, err?: Error) => void;
    if (spawnFails.has(sid)) { settled(false, new Error('spawn failed: too many open files')); return undefined as never; }
    spawns.push({ sid, at: Date.now(), marks: marksIn(text) });
    void updateSessionRecord(sid, { process_status: 'running', pid: 4242 } as never).then(() => { settled(true); running.add(sid); });
    return undefined as never;
  });
  // The process reads its line at once.
  vi.spyOn(ClaudeCodeSession.prototype as unknown as { holdResumeLineUntilRead(): boolean }, 'holdResumeLineUntilRead').mockReturnValue(false);
  await newRunner();
});

afterEach(async () => {
  runner.destroy();
  await endKeptWork();
  _resetResumePaceForTesting();
  __resetHostAdmissionForTesting();
  __setHostViewForTesting(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  bus.clear();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

/** `n` stopped sessions, each sent `each` messages by other tasks, oldest first across the wave. */
async function wave(n: number, each: number): Promise<string[]> {
  const sids: string[] = [];
  for (let i = 1; i <= n; i++) sids.push(await session(i));
  for (let k = 1; k <= each; k++) for (let i = 1; i <= n; i++) { advance(10); await send(sids[i - 1], `m-${i}-${k}`); }
  await judged(sids);
  return sids;
}
const expected = (i: number, each: number) => Array.from({ length: each }, (_, k) => `m-${i}-${k + 1}`);

describe('60 stopped sessions woken at once on a full host', () => {
  it('starts none of them, then lets one go every few minutes, oldest first, each message once and in order', async () => {
    const sids = await wave(60, 3);
    expect(spawns).toEqual([]);
    expect(_paceStateForTesting().waiting).toEqual(sids);
    const started = Date.now();
    const order: string[] = [];
    while (order.length < 60) {
      advance(60_000);
      const went = await lap();
      expect(went.length).toBeLessThanOrEqual(1);
      order.push(...went);
      for (const sid of went) await ends(sid);
    }
    expect(order).toEqual(sids);
    // The bound the drip promises: 60 sessions in about 3 hours.
    expect(Date.now() - started).toBeLessThanOrEqual(61 * DRIP_MS); // wall-clock-ok: the clock is fake, only the test moves it
    for (let i = 1; i <= 60; i++) expect(marksOf(sids[i - 1])).toEqual(expected(i, 3));
    expect(_paceStateForTesting()).toEqual({ waiting: [], flying: expect.any(Array) });
  }, 240_000);

  it('a restart in the middle finds the held ones again, still paced, and loses and repeats nothing', async () => {
    const sids = await wave(60, 3);
    for (let n = 0; n < 5;) { advance(DRIP_MS); const went = await lap(); n += went.length; for (const s of went) await ends(s); }
    expect(spawns).toHaveLength(5);
    await restart();
    await judged(sids.slice(5));
    expect(spawns, 'a boot on a full host starts none of them').toHaveLength(5);
    expect(_paceStateForTesting().waiting).toEqual(sids.slice(5));
    load.full = false;
    while (_paceStateForTesting().waiting.length) { advance(RESUME_STAGGER_MS); for (const s of await lap()) await ends(s); advance(60_000); }
    expect(spawns.map((s) => s.sid)).toEqual(sids);
    for (let i = 1; i <= 60; i++) expect(marksOf(sids[i - 1])).toEqual(expected(i, 3));
  }, 240_000);

  it('with room again they go one at a time, and never past the host\'s slots', async () => {
    const sids = await wave(60, 1);
    load.full = false;
    let most = 0;
    for (let t = 0; t < 40; t++) {
      advance(RESUME_STAGGER_MS);
      expect((await lap()).length).toBeLessThanOrEqual(1);
      most = Math.max(most, running.size);
    }
    expect(most).toBe(SLOTS + Math.floor((40 * RESUME_STAGGER_MS - SLOTS * RESUME_STAGGER_MS) / DRIP_MS));
    expect(spawns.map((s) => s.sid)).toEqual(sids.slice(0, spawns.length));
    const gaps = spawns.slice(1).map((s, i) => s.at - spawns[i].at);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(RESUME_STAGGER_MS);
  }, 240_000);
});

describe('a restart on a host with room', () => {
  it('sends the backlog on one by one, oldest first, though every process is gone and there is room', async () => {
    const sids = await wave(20, 1);
    advance(1_000);
    load.full = false;
    await restart();
    await judged(sids);
    expect(spawns, 'none of them starts with the boot').toEqual([]);
    expect(resumeWaitOf(sids[3])?.reason).toMatch(/restarted/);
    // A message of now to another session joins the line instead of passing it.
    const late = await session(21);
    advance(10);
    await send(late, 'm-21-1');
    await judged([late]);
    expect(spawns).toEqual([]);
    while (_paceStateForTesting().waiting.length) {
      advance(RESUME_STAGGER_MS);
      const went = await lap();
      expect(went.length).toBeLessThanOrEqual(1);
      for (const s of went) await ends(s);
    }
    expect(spawns.map((s) => s.sid)).toEqual([...sids, late]);
  }, 120_000);

  it('a message sent after the restart to a host with room and no line starts at once', async () => {
    await restart();
    load.full = false;
    const sid = await session(1);
    advance(10);
    await send(sid, 'm-1-1');
    await until(() => running.has(sid));
    expect(_paceStateForTesting().waiting).toEqual([]);
  });
});

describe('a session in the line that has nothing to send', () => {
  /** Its rows are being written to a process, as after a Restart. */
  const beingWritten = (sid: string) => mutateStore((store: Record<string, { status: string }[]>) => { for (const r of store[sid] ?? []) r.status = 'processing'; return store; });

  it.each([['it runs', true], ['its batch is on its way back', false]])('takes no turn from the others (%s)', async (_what, runs) => {
    const sids = await wave(4, 1);
    await beingWritten(sids[0]);
    if (runs) await updateSessionRecord(sids[0], { process_status: 'running', pid: 4242 } as never);
    const went: string[] = [];
    // A batch put back meanwhile has its own turn, one at most.
    for (let i = 0; i < 4; i++) { advance(DRIP_MS); const now = await lap(); went.push(...now.filter((s) => s !== sids[0])); }
    expect(went).toEqual(sids.slice(1));
    if (runs) expect(_paceStateForTesting().waiting).toEqual([]);
  });

  it('keeps no recovery of a restart out', async () => {
    const [stuck] = await wave(1, 1);
    await beingWritten(stuck);
    load.full = false;
    const lost = [await session(41), await session(42), await session(43)];
    const went: string[] = [];
    for (let i = 0; i < 12 && went.length < 3; i++) {
      advance(RESUME_STAGGER_MS);
      await beingWritten(stuck);
      const next = lost.find((s) => !went.includes(s))!;
      if (await recoveryMayGo(next)) { went.push(next); running.add(next); await updateSessionRecord(next, { process_status: 'running', pid: 4242 } as never); }
      await paceLap();
    }
    expect(went).toEqual(lost);
  });

  it('archived while it waited: its messages are set aside with their Retry, and it starts nothing', async () => {
    const [a, b] = await wave(2, 2);
    await updateSessionRecord(a, { archived: true } as never);
    await paceLap();
    expect((await getQueue(a)).map((r) => r.status)).toEqual(['parked', 'parked']);
    expect(_paceStateForTesting().waiting).toEqual([b]);
    expect(spawns).toEqual([]);
  });

  it('moved to another host: it joins that host\'s line', async () => {
    const [a] = await wave(2, 1);
    await updateSessionRecord(a, { host: 'spare-box' } as never);
    await paceLap();
    expect(resumeWaitOf(a)?.host).toBe('spare-box');
  });
});

describe('Walnut restarts many sessions itself', () => {
  it('a full host starts no idle one; with room no more than its slots', async () => {
    const sids: string[] = [];
    for (let i = 1; i <= 12; i++) sids.push(await session(i));
    for (const s of sids) expect(await idleStartFits(s)).toBe(false);
    load.full = false;
    const fits: boolean[] = [];
    for (const s of sids) fits.push(await idleStartFits(s));
    expect(fits.filter(Boolean)).toHaveLength(SLOTS);
  });
});

describe('an overload that does not end, flaps or cannot be read', () => {
  it('twelve hours: work keeps going at the drip, no clock parks, retries or calls a held message stuck', async () => {
    const sids = await wave(60, 2);
    const kicks: string[] = [];
    bus.subscribe('pace-kicks', (e) => { if (e.source === 'delivery-retry') kicks.push(String(e.source)); }, { global: true, interest: [EventNames.SESSION_SEND] });
    const told = new Map(sids.map((s, i) => [s, expected(i + 1, 2)]));
    const end = Date.now() + 12 * 3_600_000;
    for (let minute = 0; Date.now() < end; minute++) {
      advance(60_000);
      for (const sid of await lap()) await ends(sid);
      if (minute % 60 === 59) {
        await sweepDeliveryRetries();
        // Later mail to a session that waits, or waited, goes behind what it holds.
        const i = Math.floor(minute / 60) + 1; const mark = `m-${i}-${100 + i}`;
        told.get(sids[i - 1])!.push(mark);
        await send(sids[i - 1], mark);
        await judged([sids[i - 1]]);
      }
    }
    while (_paceStateForTesting().waiting.length) { advance(DRIP_MS); for (const sid of await lap()) await ends(sid); }
    for (const sid of sids) expect(marksOf(sid)).toEqual(told.get(sid));
    expect(kicks).toEqual([]);
    for (const sid of sids) expect((await getQueue(sid)).filter((r) => r.status !== 'processing')).toEqual([]);
  }, 300_000);

  it('a held message is never aged out: not at eight days old on a boot, not by the stuck count', async () => {
    const [a, b] = await wave(2, 1);
    await mutateStore((s) => { for (const r of s.queues[a]) r.enqueuedAt = new Date(T0 - 8 * 86_400_000).toISOString(); });
    expect((await stuckMessages()).map((m) => m.sessionId)).toEqual([]);
    _resetResumePaceForTesting();
    expect(await parkStalePending()).toEqual([]);
    // A row that never waited for room (its host was out of reach) ages out with the switch on too.
    load.full = false;
    await updateTaskRaw(taskOf.get(a)!, { start_queue: null } as never);
    expect(await wouldPace(a)).toBe(false);
    await updateConfig({ experimental: { paced_resumes: false } } as never);
    expect((await parkStalePending()).map((m) => m.sessionId), 'with the switch off it ages out as before').toEqual([a]);
    expect((await getQueue(b))[0].status).toBe('pending');
  });

  it('a load that flaps lets them go only while there is room, one by one', async () => {
    const sids = await wave(20, 2);
    for (let i = 0; spawns.length < 20; i++) {
      load.full = i % 3 !== 0;
      const before = spawns.length;
      const sinceLast = Date.now() + RESUME_STAGGER_MS - (spawns.at(-1)?.at ?? T0);
      advance(RESUME_STAGGER_MS);
      const went = await lap();
      if (load.full && sinceLast < DRIP_MS) expect(spawns.length).toBe(before);
      for (const s of went) await ends(s);
      if (went.length) advance(60_000);
    }
    expect(spawns.map((s) => s.sid)).toEqual(sids);
    for (let i = 1; i <= 20; i++) expect(marksOf(sids[i - 1])).toEqual(expected(i, 2));
  }, 120_000);

  it('a load nobody can read holds nothing, and frees what already waited', async () => {
    const sids = await wave(3, 1);
    load.unreadable = true;
    for (const sid of sids) { advance(RESUME_STAGGER_MS); expect(await lap()).toEqual([sid]); }
    const other = await session(9);
    advance(RESUME_STAGGER_MS);
    await send(other, 'm-9-1');
    await until(() => running.has(other));
  });
});

describe('what never waits', () => {
  it('a person\'s message lets its session go at once with the held ones in front, and only that session', async () => {
    const sids = await wave(10, 3);
    await send(sids[4], 'm-5-4', 'ui');
    await until(() => running.has(sids[4]));
    expect(new Set(marksOf(sids[4]))).toEqual(new Set(expected(5, 4)));
    expect(marksOf(sids[4])).toHaveLength(4);
    expect(marksOf(sids[4]).filter((m) => m !== 'm-5-4')).toEqual(expected(5, 3));
    expect(spawns).toHaveLength(1);
    expect(_paceStateForTesting().waiting).toEqual(sids.filter((_, i) => i !== 4));
  });

  it.each([['main'], ['lead']] as const)('a session of a task with the %s role is never held', async (role) => {
    await wave(2, 1);
    const lead = await session(30, { org_role: role });
    await send(lead, 'm-30-1');
    await until(() => running.has(lead));
    expect(spawns.map((s) => s.sid)).toEqual([lead]);
  });

  it.each([['a health alarm to its owner', FIX_SEND_SOURCE], ['a person\'s Restart', 'restart'], ['a person\'s Retry', 'web-ui-retry'], ['Walnut\'s own move', 'engine-switch']])('%s goes at once', async (_what, source) => {
    const sid = await session(1);
    await send(sid, 'm-1-1', source);
    await until(() => running.has(sid));
  });

  it('work declared to relieve this host goes at once; the same task done, or for another host, waits', async () => {
    const [here, elsewhere, done] = [await session(1, { relief: { host: HOST } }), await session(2, { relief: { host: 'spare-box' } }), await session(3, { relief: { host: HOST }, phase: 'COMPLETE' })];
    for (const [i, sid] of [here, elsewhere, done].entries()) await send(sid, `m-${i + 1}-1`);
    await judged([here, elsewhere, done]);
    expect(spawns.map((s) => s.sid)).toEqual([here]);
  });

  it('a host has one reserve for such work: of twelve, one goes at once and the rest wait like any', async () => {
    const sids: string[] = [];
    for (let i = 1; i <= 12; i++) sids.push(await session(i, { relief: { host: HOST } }));
    for (const [i, sid] of sids.entries()) await send(sid, `m-${i + 1}-1`);
    await judged(sids);
    expect(spawns.map((s) => s.sid)).toEqual([sids[0]]);
    // The next one takes it once the holder's process is gone.
    await until(() => running.has(sids[0]));
    await ends(sids[0]);
    advance(61_000);
    await paceLap();
    await until(() => spawns.length === 2);
    await paceLap();
    expect(spawns.map((s) => s.sid)).toEqual(sids.slice(0, 2));
  });

  it('a start of the task by someone else leaves the line of its waiting message', async () => {
    const [sid] = await wave(1, 1);
    const id = taskOf.get(sid)!;
    await until(async () => !!(await getTask(id)).start_queue);
    const { queuedStartOvertaken } = await import('../../../src/core/sessions/start-queue.js');
    await queuedStartOvertaken(id, { message: 'Water the beds' });
    expect((await getTask(id)).start_queue).toMatchObject({ paced: true, held_session: sid });
  });

  it('a session whose process is live takes its message on the spot', async () => {
    const sid = await session(1);
    await updateSessionRecord(sid, { process_status: 'idle', pid: 4242 } as never);
    expect(await waitAfterSend(sid, 'peer')).toBeNull();
  });

  it.each([['no process of it is known here', false], ['its dead process is still in memory', true]])('a record that looks live is no process (%s): its message waits, then goes once', async (_what, inMemory) => {
    const sid = await session(1);
    if (inMemory) {
      load.full = false;
      await send(sid, 'm-1-1', 'ui');
      await until(async () => running.has(sid) && (await getQueue(sid)).length === 0);
      await ends(sid);
      await paceLap();
      expect(_paceStateForTesting().flying).toEqual([]);
      load.full = true;
    }
    const ran = spawns.length;
    await updateSessionRecord(sid, { process_status: 'idle', pid: 2 ** 30 } as never);
    await send(sid, 'm-1-2');
    await until(() => resumeWaitOf(sid) !== null);
    await until(async () => (await getQueue(sid)).every((r) => r.status === 'pending'));
    await paceLap();
    expect(spawns).toHaveLength(ran);
    expect(resumeWaitOf(sid)).not.toBeNull();
    advance(DRIP_MS);
    expect(await lap()).toEqual([sid]);
    expect(marksOf(sid).filter((m) => m === 'm-1-2')).toHaveLength(1);
  });

  it('a slot taken before its message is stored is kept for it, and given back when none comes', async () => {
    const sid = await session(1);
    await wave(0, 0);
    advance(DRIP_MS);
    expect(await recoveryMayGo(sid)).toBe(false);
    advance(DRIP_MS);
    expect(await recoveryMayGo(sid)).toBe(true);
    await paceLap();
    await send(sid, 'm-1-1', 'auto-recover');
    await until(() => running.has(sid));
    const other = await session(2);
    await ends(sid);
    advance(DRIP_MS);
    expect(await recoveryMayGo(other)).toBe(true);
    advance(31_000);
    await paceLap();
    expect(_paceStateForTesting().flying).toEqual([]);
  });

  it('a task completed while its message waited gets it and stays complete', async () => {
    const [sid] = await wave(1, 1);
    await updateTaskRaw(taskOf.get(sid)!, { phase: 'COMPLETE', completed_at: new Date(Date.now() + 1_000).toISOString() } as never);
    advance(DRIP_MS);
    expect(await lap()).toEqual([sid]);
    expect(marksOf(sid)).toEqual(['m-1-1']);
    await endKeptWork();
    expect((await getTask(taskOf.get(sid)!)).phase).toBe('COMPLETE');
  });

  it('only a queued start that can run goes before the messages', async () => {
    const id = taskOf.get(await session(1))!;
    const waits = (parent: string, host = HOST) => updateTaskRaw(id, { start_queue: { at: new Date(T0).toISOString(), parent_id: parent, caller_sid: '', host, reason: 'x', wait_for_slot: true, params: {} } } as never);
    await waits(id);
    expect(await queuedStartFirst(HOST, () => true)).toBe(true);
    await waits('gone');
    expect(await queuedStartFirst(HOST, () => true)).toBe(false);
    await waits(id, 'spare-box');
    expect(await queuedStartFirst(HOST, () => true)).toBe(false);
  });

  it('Start now sends it, Cancel sets it aside with its Retry', async () => {
    const [a, b] = await wave(2, 2);
    expect(await resumeNow(a)).toBe(true);
    await until(() => running.has(a));
    expect(marksOf(a)).toEqual(expected(1, 2));
    expect(await cancelResumeWait(b)).toBe(2);
    expect((await getQueue(b)).map((r) => r.status)).toEqual(['parked', 'parked']);
    expect(resumeWaitOf(b)).toBeNull();
  });

  it('with the switch off every message starts its session, as before', async () => {
    await updateConfig({ experimental: { paced_resumes: false } } as never);
    const sids: string[] = [];
    for (let i = 1; i <= 12; i++) sids.push(await session(i));
    for (const [i, sid] of sids.entries()) await send(sid, `m-${i + 1}-1`);
    await until(() => sids.every((s) => running.has(s)));
    expect(_paceStateForTesting()).toEqual({ waiting: [], flying: [] });
  });

  it('switched off while some wait, all of them go', async () => {
    const sids = await wave(5, 2);
    await updateConfig({ experimental: { paced_resumes: false } } as never);
    await paceLap();
    await until(() => sids.every((s) => running.has(s)));
    for (let i = 1; i <= 5; i++) expect(marksOf(sids[i - 1])).toEqual(expected(i, 2));
  });
});

describe('one room for everyone', () => {
  it('a restart\'s recovery and the waiting messages share the host\'s turns', async () => {
    const waiting = await wave(4, 1);
    const lost = [await session(41), await session(42)];
    load.full = false;
    const went: string[] = [];
    for (let i = 0; i < 6; i++) {
      advance(RESUME_STAGGER_MS);
      const next = lost.find((s) => !went.includes(s));
      if (next && await recoveryMayGo(next)) { went.push(next); running.add(next); await updateSessionRecord(next, { process_status: 'running', pid: 4242 } as never); }
      went.push(...await lap());
    }
    // Never two on one turn, and neither side waits for the whole of the other.
    expect(went).toHaveLength(6);
    expect(went.slice(0, 4).filter((s) => lost.includes(s))).toHaveLength(2);
    expect(went.filter((s) => waiting.includes(s))).toEqual(waiting);
  });

  it('recovery waits on a full host without spending an attempt, and gets the drip too', async () => {
    const lost = await session(1);
    await wave(0, 0);
    expect(await recoveryMayGo(lost)).toBe(false);
    advance(DRIP_MS);
    expect(await recoveryMayGo(lost)).toBe(true);
    expect(slotHoldersOn(HOST)).toEqual([taskOf.get(lost)]);
  });

  it('a session whose start keeps failing goes behind the others instead of taking every turn', async () => {
    const [bad, good] = await wave(2, 1);
    spawnFails.add(bad);
    const went: string[] = [];
    for (let i = 0; i < 8 && !went.includes(good); i++) { advance(DRIP_MS); went.push(...await lap()); }
    expect(went).toContain(good);
    expect(await getQueue(bad)).toHaveLength(1);
  });
});

describe('what is said', () => {
  it('the task says it waits for the overloaded machine and goes on by itself, and stops saying it', async () => {
    const [a] = await wave(2, 1);
    const id = taskOf.get(a)!;
    await until(async () => !!(await getTask(id)).start_queue);
    expect((await getTask(id)).start_queue).toMatchObject({ paced: true, held_session: a, host: HOST, reason: 'load past 6 per CPU' });
    const { queuedWaitingOn } = await import('../../../src/core/user-status.js');
    expect(queuedWaitingOn((await getTask(id)).start_queue!, 'this Mac')).toBe('Its message waits because this Mac is overloaded (load past 6 per CPU): it goes on by itself as there is room');
    expect(runner.deliveryWait(a)?.reason).toMatch(/^Waiting for room on .*overloaded.*goes on by itself/);
    advance(DRIP_MS);
    await lap();
    await until(async () => !(await getTask(id)).start_queue);
    expect(runner.deliveryWait(a)).toBeNull();
  });

  it('the sender reads at once since when, why and how many go first', async () => {
    const sids = await wave(3, 1);
    expect(await waitAfterSend(sids[2], 'peer')).toEqual({ since: expect.any(String), host: HOST, reason: 'load past 6 per CPU', ahead: 2 });
    expect(await waitAfterSend(sids[2], 'ui')).toBeNull();
  });
});
