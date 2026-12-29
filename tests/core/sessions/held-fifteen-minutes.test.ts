/**
 * The class guard for the hold limit (a held note goes out within 15 minutes, or sooner once 10 are
 * waiting), as the timers really run it. 2026-12-23, the audit: 83 of 222 held messages went out past
 * 15.5 minutes, because
 *  - a lap took only what was already due, so a note went at 15 to 16 minutes, and a restart's first
 *    lap came another minute late;
 *  - a target running a turn when its notes fell due kept them until the turn ended (17 to 33 minutes);
 *  - at most three targets were sent to per lap, so a note to nine teams spread over three laps;
 *  - a target that could not take them once was looked at again 10 minutes later.
 *
 * Every case walks the timers' own laps (HOLD_FIRST_LAP_MS after a start, every HOLD_LAP_MS, the next
 * HOLD_CAPPED_LAP_MS after a capped one) over notes that came at any moment between two laps. Real queue
 * file, session store and held-notices file; the runner's answers and the tasks are scripted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>();
  return { ...actual, ...createMockConstants('walnut-held-fifteen') };
});

const needs = new Set<string>();
/** Handed back to the user while its session still runs: the phase says so, the derived status reads working. */
const handedBack = new Set<string>();
const snoozed = new Set<string>();
const done = new Set<string>();
vi.mock('../../../src/core/task-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/task-manager.js')>();
  return {
    ...actual,
    getTask: async (id: string) => ({
      id, phase: done.has(id) ? 'COMPLETE' : needs.has(id) || handedBack.has(id) ? 'NEED_ACTION' : 'IN_PROGRESS',
      ...(handedBack.has(id) ? { user_status: { state: 'working' } } : {}),
      ...(needs.has(id) ? { user_status: { state: 'needs' } } : {}),
      ...(snoozed.has(id) ? { start_date: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) } : {}),
    }),
  };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import { sessionRunner } from '../../../src/providers/claude-code-session.js';
import { enqueueMessage, getQueue, resetCache } from '../../../src/core/session-message-queue.js';
import { mutateStore } from '../../../src/core/session-queue-store.js';
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { beginQuietTurn, isQuietRowId, resetQuietTurnsForTest } from '../../../src/core/sessions/quiet-turn.js';
import { _resetOrgEnabledForTesting } from '../../../src/core/org/org-enabled.js';
import { COLD_HOLD_REASON, joinsTurn, lapAhead, noteQuietHold, stopColdHold } from '../../../src/core/sessions/cold-hold.js';
import { getSessionByClaudeId } from '../../../src/core/session-tracker.js';
import { COLD_HOLD_MAX_MS, HOLD_CAPPED_LAP_MS, HOLD_EARLY_MS, HOLD_FIRST_LAP_MS, HOLD_LAP_MS } from '../../../src/core/sessions/hold-limits.js';
import { holdQuietNote } from '../../../src/core/sessions/quiet-notes.js';
import { _clearHeldNotices } from '../../../src/core/sessions/held-notices.js';
import { _resetHeldStoreForTesting } from '../../../src/core/sessions/held-notices-store.js';
import { QUIET_DELIVERIES_PER_LAP, _resetQuietDelivery, deliverDueQuietNotes, startHeldNotices, stopHeldNotices } from '../../../src/core/sessions/held-notices-sweep.js';

const MIN = 60_000;
const realTimeout = globalThis.setTimeout;
const sidOf = (n: number) => `dddddddd-${String(n).padStart(4, '0')}-4222-8333-555555555555`;
const alive = new Set<string>();
/** A tool of the session's turn starts (by default 5 s ago, long enough to be joined), or ends. */
const tool = (sid: string, ageMs = 5_000, id = 'tu-1') =>
  bus.emit(EventNames.SESSION_TOOL_USE, { sessionId: sid, toolUseId: id, toolName: 'Bash', lineAt: Date.now() - ageMs }, ['main-ai'], { source: 'session-runner' });
const toolDone = (sid: string, id = 'tu-1') =>
  bus.emit(EventNames.SESSION_TOOL_RESULT, { sessionId: sid, toolUseId: id, result: '' }, ['main-ai'], { source: 'session-runner' });
const running = new Set<string>();

async function target(n: number, kind: 'idle' | 'stopped' | 'running'): Promise<string> {
  const sid = sidOf(n);
  await createSessionRecord(sid, `t-${n}`, 'Acme', '/tmp', { initialProcessStatus: kind === 'stopped' ? 'stopped' : 'idle' });
  if (kind !== 'stopped') alive.add(sid);
  if (kind === 'running') { running.add(sid); tool(sid); }
  return sid;
}
const note = (sid: string, mid: string, at: number) =>
  holdQuietNote(sid, { key: `from-${mid}`, label: 'Walnut VP' }, { at, mid, text: `FYI ${mid}.`, from: 'eeeeeeee-1111-4222-8333-555555555555', whole: true, by: 'session' });

/**
 * Walk the timers' laps from `boot` until every session of `sids` has its row, and say when each got
 * it. `restartAt`: the server stops then and is up again 15 s later, its laps starting over.
 */
async function walk(sids: string[], boot: number, until: number, opts: { restartAt?: number; onLap?: (now: number) => void | Promise<void> } = {}): Promise<Map<string, number>> {
  const went = new Map<string, number>();
  let start = boot;
  let next = boot + HOLD_FIRST_LAP_MS;
  let restartAt = opts.restartAt ?? Infinity;
  for (let now = next; now <= until && went.size < sids.length; now = next) {
    if (now >= restartAt) {
      start = restartAt + 15_000;
      restartAt = Infinity;
      _resetQuietDelivery();
      next = start + HOLD_FIRST_LAP_MS;
      continue;
    }
    await opts.onLap?.(now);
    let capped = false;
    await deliverDueQuietNotes(now, HOLD_EARLY_MS, () => { capped = true; });
    for (const sid of sids) if (!went.has(sid) && (await getQueue(sid)).some((m) => m.status === 'pending')) went.set(sid, now);
    // The interval's next lap, or the capped lap's own timer when something due was left behind.
    next = start + (Math.floor((now - start) / HOLD_LAP_MS) + 1) * HOLD_LAP_MS;
    if (capped) next = Math.min(next, now + HOLD_CAPPED_LAP_MS);
  }
  return went;
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
  _clearHeldNotices();
  _resetQuietDelivery();
  _resetSessionTrackerForTesting();
  resetQuietTurnsForTest();
  _resetOrgEnabledForTesting(true);
  for (const s of [needs, handedBack, snoozed, done, alive, running]) s.clear();
  vi.spyOn(sessionRunner, 'isTurnRunning').mockImplementation((sid: string) => running.has(sid));
  vi.spyOn(sessionRunner, 'holdsLiveSession').mockImplementation((sid: string) => alive.has(sid));
  vi.spyOn(sessionRunner, 'onlyBackgroundRuns').mockReturnValue(false);
  await startHeldNotices();
});

afterEach(async () => {
  stopColdHold();
  resetQuietTurnsForTest();
  _resetOrgEnabledForTesting();
  vi.restoreAllMocks();
  await stopHeldNotices();
  await _resetHeldStoreForTesting();
  resetCache();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

/** Moments between two laps at which the notes come. */
const OFFSETS = [0, 1_000, 29_000, 31_000, 59_000];

describe('a held note goes within 15 minutes, whatever its target is doing', () => {
  const CASES: Array<{ name: string; kind: 'idle' | 'stopped' | 'running'; hold?: Set<string>; quiet: boolean }> = [
    { name: 'an idle target', kind: 'idle', quiet: true },
    { name: 'a stopped target', kind: 'stopped', quiet: false },
    { name: 'a target running a turn (into that turn, as a normal message)', kind: 'running', quiet: false },
    { name: 'an idle target whose task waits on the user', kind: 'idle', hold: needs, quiet: true },
    { name: 'a stopped target whose task is snoozed', kind: 'stopped', hold: snoozed, quiet: true },
  ];
  it.each(CASES)('$name', async ({ kind, hold, quiet }) => {
    for (const [i, off] of OFFSETS.entries()) {
      const sid = await target(i + 1, kind);
      hold?.add(`t-${i + 1}`);
      const boot = Date.now() + i * 60 * MIN;
      const at = boot + 3 * MIN + off;
      await note(sid, `qm-${i}`, at);
      const waited = (await walk([sid], boot, at + 60 * MIN)).get(sid)! - at;
      expect(waited, `came ${off} ms after a lap`).toBeLessThanOrEqual(COLD_HOLD_MAX_MS); // wall-clock-ok: the test drives the clock (walk), no real time passes
      // Still held for the others it could go with: never earlier than the look ahead.
      expect(waited).toBeGreaterThanOrEqual(COLD_HOLD_MAX_MS - HOLD_EARLY_MS);
      expect(isQuietRowId((await getQueue(sid))[0]!.id)).toBe(quiet);
    }
  });

  it.each([
    { name: 'runs no tool at all (only its subagents work, and it still reads as running)', short: false },
    { name: 'runs only tools that end within a second', short: true },
  ])('a target whose turn $name', async ({ short }) => {
    // 2026-12-24, the day after the fix: two notes waited 85 and 22 minutes for a tool that ran long enough.
    for (const [i, off] of OFFSETS.entries()) {
      const sid = await target(i + 1, 'running');
      toolDone(sid);
      const boot = Date.now() + i * 60 * MIN;
      const at = boot + 3 * MIN + off;
      await note(sid, `qm-${i}`, at);
      const onLap = () => { if (short) { tool(sid, 0, `tu-short-${i}`); toolDone(sid, `tu-short-${i}`); } };
      const waited = (await walk([sid], boot, at + 60 * MIN, { onLap })).get(sid)! - at;
      expect(waited, `came ${off} ms after a lap`).toBeLessThanOrEqual(COLD_HOLD_MAX_MS); // wall-clock-ok: the test drives the clock (walk), no real time passes
      // It waited a lap for a tool first.
      expect(waited).toBeGreaterThan(COLD_HOLD_MAX_MS - HOLD_EARLY_MS);
      expect(isQuietRowId((await getQueue(sid))[0]!.id)).toBe(false);
    }
  });

  it('a task handed back while its session still runs keeps its place: no normal turn for its notes', async () => {
    const sid = await target(1, 'running');
    toolDone(sid);
    handedBack.add('t-1');
    const boot = Date.now();
    const at = boot + 3 * MIN;
    await note(sid, 'qm-h', at);
    const ends = at + 16 * MIN;
    const onLap = (now: number) => { if (now >= ends) { running.delete(sid); handedBack.delete('t-1'); needs.add('t-1'); } };
    const went = (await walk([sid], boot, at + 60 * MIN, { onLap })).get(sid)!;
    expect(went - ends).toBeGreaterThanOrEqual(0);
    expect(went - ends).toBeLessThanOrEqual(HOLD_LAP_MS);
    expect(isQuietRowId((await getQueue(sid))[0]!.id)).toBe(true);
  });

  it('ten notes go into a running turn on the next lap, a tool or none', async () => {
    const sid = await target(1, 'running');
    toolDone(sid);
    const at = Date.now();
    for (let i = 0; i < 10; i++) await note(sid, `qm-ten-${i}`, at);
    await deliverDueQuietNotes(at + HOLD_LAP_MS, HOLD_EARLY_MS);
    expect((await getQueue(sid)).length).toBe(1);
  });

  it('a server restart just before the note would go', async () => {
    for (const [i, off] of OFFSETS.entries()) {
      const sid = await target(i + 1, 'idle');
      const boot = Date.now() + i * 60 * MIN;
      const at = boot + 3 * MIN + off;
      await note(sid, `qm-${i}`, at);
      const waited = (await walk([sid], boot, at + 60 * MIN, { restartAt: at + 12 * MIN + 59_000 })).get(sid)! - at;
      expect(waited).toBeLessThanOrEqual(COLD_HOLD_MAX_MS); // wall-clock-ok: the test drives the clock (walk), no real time passes
    }
  });

  it('one note to nine teams at once: the running and idle ones on one lap, the stopped ones a few seconds apart', async () => {
    const boot = Date.now();
    const at = boot + 3 * MIN + 20_000;
    const live = await Promise.all([1, 2, 3, 4, 5].map((n) => target(n, n % 2 ? 'running' : 'idle')));
    const stopped = await Promise.all([6, 7, 8, 9].map((n) => target(n, 'stopped')));
    for (const [i, sid] of [...stopped, ...live].entries()) await note(sid, `qm-f${i}`, at + i);
    const went = await walk([...live, ...stopped], boot, at + 60 * MIN);
    expect(went.size).toBe(9);
    for (const t of went.values()) expect(t - at).toBeLessThanOrEqual(COLD_HOLD_MAX_MS); // wall-clock-ok: the test drives the clock (walk), no real time passes
    expect(new Set(live.map((s) => went.get(s))).size).toBe(1);
    // Starts stay spread: never more than the cap in one lap.
    for (const t of new Set(stopped.map((s) => went.get(s)))) expect(stopped.filter((s) => went.get(s) === t).length).toBeLessThanOrEqual(QUIET_DELIVERIES_PER_LAP);
  });

  it('a target that could not take them when due is looked at every lap, not 10 minutes later', async () => {
    const sid = await target(1, 'idle');
    needs.add('t-1');
    await updateSessionRecord(sid, { pendingPermission: { requestId: 'perm-1', toolName: 'Bash' } });
    const boot = Date.now();
    const at = boot + 3 * MIN;
    await note(sid, 'qm-p', at);
    // The prompt closes just after the first look that found the notes due.
    const closes = at + COLD_HOLD_MAX_MS - HOLD_EARLY_MS + 40_000;
    let open = true;
    const went = await walk([sid], boot, at + 60 * MIN, { onLap: async (now) => {
      if (open && now >= closes) { open = false; await updateSessionRecord(sid, { pendingPermission: undefined }); }
    } });
    expect(went.get(sid)! - closes).toBeLessThanOrEqual(HOLD_LAP_MS);
  });

  it('a cold session\'s held row goes on the timers\' lap before it reaches 15 minutes', async () => {
    const sid = await target(1, 'idle');
    const t0 = Date.now();
    await updateSessionRecord(sid, { promptCache: { expiresAt: new Date(t0 - MIN).toISOString() } } as never);
    const row = await enqueueMessage(sid, 'FYI: done.', {});
    await mutateStore((s) => { const r = s.queues[sid]!.find((m) => m.id === row.id)!; r.status = 'parked'; r.parkedReason = COLD_HOLD_REASON; r.parkedAt = new Date(t0).toISOString(); });
    await lapAhead(t0 + COLD_HOLD_MAX_MS - HOLD_EARLY_MS);
    expect((await getQueue(sid))[0]!.status).toBe('pending');
  });
});

describe('the timers themselves', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('the first lap comes 30 s after a start and looks ahead; one that left stopped sessions behind is followed 15 s later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const sids = await Promise.all([1, 2, 3, 4].map((n) => target(n, 'stopped')));
    stopColdHold();
    // Due only when the lap looks ahead (they reach 15 minutes a minute from now).
    for (const [i, sid] of sids.entries()) await note(sid, `qm-t${i}`, Date.now() - COLD_HOLD_MAX_MS + MIN);
    const went = async () => (await Promise.all(sids.map((s) => getQueue(s)))).filter((q) => q.length).length;
    const real = (ms: number) => new Promise((r) => realTimeout(r, ms));
    const settled = async (n: number) => { for (let i = 0; i < 200 && await went() < n; i++) await real(25); await real(100); return went(); };
    noteQuietHold();
    vi.advanceTimersByTime(HOLD_FIRST_LAP_MS - 1);
    await real(100);
    expect(await went()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(await settled(QUIET_DELIVERIES_PER_LAP)).toBe(QUIET_DELIVERIES_PER_LAP);
    vi.advanceTimersByTime(HOLD_CAPPED_LAP_MS);
    expect(await settled(4)).toBe(4);
  });
});

describe('which running turn a held note may join', () => {
  const joins = async (n: number) => joinsTurn((await getSessionByClaudeId(sidOf(n)))!);
  const rows = async (n: number) => (await getQueue(sidOf(n))).length;
  const script = (sid: string, mid: string) => holdQuietNote(sid, { key: 'automation: load-watchdog@local', label: 'automation: load-watchdog (on local, not your user)' },
    { at: Date.now(), mid, title: 'Load watchdog paused your job (pid 1)', text: 'Paused. No reply needed.', by: 'script' });
  /** A script's note to a fresh target `n` inside a tool, sent now, is in its turn: a note sent before it that would join has had its chance. */
  const joined = async (n: number) => {
    await script(await target(n, 'running'), `qm-joined-${n}`);
    await vi.waitFor(async () => expect(await rows(n)).toBe(1), { timeout: 15_000 });
  };

  it('only one inside a tool: never as the model may be writing its last words', async () => {
    // 2026-12-23, the review: a line that comes after the last tool boundary starts a turn of its own.
    const sid = await target(1, 'running');
    expect(await joins(1)).toBe('now');
    toolDone(sid);
    expect(await joins(1)).toBe('at-next-tool');
    tool(sid, 0, 'tu-2');
    expect(await joins(1)).toBe('at-next-tool');
    tool(sid, 5_000, 'tu-3');
    expect(await joins(1)).toBe('now');
    // The turn's end closes what had no result.
    bus.emit(EventNames.SESSION_RESULT, { sessionId: sid }, ['main-ai'], { source: 'session-runner' });
    expect(await joins(1)).toBe('at-next-tool');
    // A subagent's tool, or one read back from the past, is no boundary of this turn.
    bus.emit(EventNames.SESSION_TOOL_USE, { sessionId: sid, toolUseId: 'tu-4', parentToolUseId: 'tu-0', toolName: 'Bash', lineAt: 1 }, ['main-ai'], { source: 'session-runner' });
    bus.emit(EventNames.SESSION_TOOL_USE, { sessionId: sid, toolUseId: 'tu-5', replayed: true, toolName: 'Bash', lineAt: 1 }, ['main-ai'], { source: 'session-runner' });
    bus.emit(EventNames.SESSION_TOOL_USE, { sessionId: sid, toolUseId: 'tu-6', toolName: 'Bash', lineAt: 1 }, ['main-ai'], { source: 'host-channel', late: true });
    expect(await joins(1)).toBe('at-next-tool');
    // A result read again, or told late after a lost link, still ends the tool that ran.
    for (const [id, how] of [['tu-7', { replayed: true }], ['tu-8', {}]] as const) {
      tool(sid, 5_000, id);
      expect(await joins(1)).toBe('now');
      bus.emit(EventNames.SESSION_TOOL_RESULT, { sessionId: sid, toolUseId: id, result: '', ...how }, ['main-ai'], { source: 'host-channel', late: true });
      expect(await joins(1)).toBe('at-next-tool');
    }
  });

  it('never for a task held for the user, with a prompt open, in a quiet turn, or another engine\'s', async () => {
    await target(2, 'idle');
    expect(await joins(2)).toBe('no');
    await target(3, 'running'); needs.add('t-3');
    expect(await joins(3)).toBe('no');
    await target(4, 'running'); snoozed.add('t-4');
    expect(await joins(4)).toBe('no');
    const p = await target(5, 'running');
    await updateSessionRecord(p, { pendingPermission: { requestId: 'perm-5', toolName: 'Bash' } });
    expect(await joins(5)).toBe('no');
    const q = await target(6, 'running');
    beginQuietTurn(q, 'idle-compact', 'idle-compact', Date.now());
    expect(await joins(6)).toBe('no');
    const c = await target(7, 'running');
    await updateSessionRecord(c, { engine: 'codex' } as never);
    expect(await joins(7)).toBe('no');
  });

  it('notes due between two tools join at the next tool, not at the turn\'s end', async () => {
    const sid = await target(1, 'running');
    toolDone(sid);
    const at = Date.now();
    await note(sid, 'qm-b', at);
    await lapAhead(at + COLD_HOLD_MAX_MS - HOLD_EARLY_MS);
    expect(await rows(1)).toBe(0);
    tool(sid, 5_000, 'tu-2');
    await vi.waitFor(async () => expect(await rows(1)).toBe(1), { timeout: 15_000 });
    expect(isQuietRowId((await getQueue(sid))[0]!.id)).toBe(false);
  });

  it('a script\'s note that comes as a tool has just started joins that tool; one the turn never took waits by the rule', async () => {
    const sid = await target(1, 'running');
    toolDone(sid);
    tool(sid, 1_500, 'tu-2');
    await script(sid, 'qm-j1');
    await vi.waitFor(async () => expect(await rows(1)).toBe(1), { timeout: 15_000 });
    const other = await target(2, 'running');
    toolDone(other);
    await script(other, 'qm-j2');
    await joined(3);
    bus.emit(EventNames.SESSION_RESULT, { sessionId: other }, ['main-ai'], { source: 'session-runner' });
    tool(other, 5_000, 'tu-3');
    await joined(4);
    expect(await rows(2)).toBe(0);
  });

  it('a script\'s note joins the running turn as it comes; between turns, or for a finished task, it waits', async () => {
    await script(await target(1, 'running'), 'qm-s1');
    await vi.waitFor(async () => expect(await rows(1)).toBe(1), { timeout: 15_000 });
    expect((await getQueue(sidOf(1)))[0]!.message).toContain('into the turn you run now');
    await script(await target(2, 'idle'), 'qm-s2');
    done.add('t-3');
    await script(await target(3, 'running'), 'qm-s3');
    // A session's own note keeps the rule.
    await note(await target(4, 'running'), 'qm-s4', Date.now());
    await joined(5);
    expect([await rows(2), await rows(3), await rows(4)]).toEqual([0, 0, 0]);
  });

  it('a task waiting on the user gets its notes in a quiet turn on the first lap after its turn ends', async () => {
    const sid = await target(1, 'running');
    needs.add('t-1');
    const boot = Date.now();
    const at = boot + 3 * MIN;
    await note(sid, 'qm-n', at);
    const ends = at + 22 * MIN + 5_000;
    const went = await walk([sid], boot, at + 60 * MIN, { onLap: (now) => { if (now >= ends) running.delete(sid); } });
    expect(went.get(sid)! - ends).toBeGreaterThanOrEqual(0);
    expect(went.get(sid)! - ends).toBeLessThanOrEqual(HOLD_LAP_MS);
    expect(isQuietRowId((await getQueue(sid))[0]!.id)).toBe(true);
  });
});
