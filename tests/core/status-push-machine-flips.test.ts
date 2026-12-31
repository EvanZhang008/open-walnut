/**
 * Guard: a task that only goes into a wait on its machine and back is never in a follower's
 * status notice (src/core/sessions/status-push.ts throughMachine). 2026-11-29, the org reflection:
 * one night of a sleeping Mac and an unreachable dev host sent a VP 21 notices, 163 lines, 43 of
 * them "Waiting (machine)" and a batch of "Working." on the way back, while Walnut resumed every
 * task itself and the hourly Team update already listed what the machine stopped.
 *
 * The replay below is that night as the VP received it: the 13 tasks that went through a machine
 * wait, each with the states it was told in order (ids and words neutral). Every machine wait is
 * made by the status rules themselves (deriveUserStatus), one per way user-status.ts writes one,
 * and the count of those ways is pinned to the source: a new kind of machine wait fails here until
 * it is replayed too.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SessionRecord, Task } from '../../src/core/types.js';
import { deriveUserStatus, type UserStatus, type UserStatusInput } from '../../src/core/user-status.js';

const tasks = new Map<string, Task>();
let sessions: SessionRecord[] = [];

vi.mock('../../src/core/task-manager.js', () => ({
  listTasks: async () => [...tasks.values()],
  listTasksByIds: async (ids: string[]) => ids.map((id) => tasks.get(id)).filter(Boolean),
  getTask: async (id: string) => tasks.get(id),
}));
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionsForTask: async (id: string) => sessions.filter((s) => s.taskId === id),
  getSessionByClaudeId: async (sid: string) => sessions.find((s) => s.claudeSessionId === sid) ?? null,
  isListableSession: () => true,
}));
vi.mock('../../src/core/session-requests.js', () => ({ pendingRequestsForTarget: async () => [] }));
vi.mock('../../src/core/org/org-enabled.js', () => ({
  isOrgEnabled: async () => true,
  isOrgNode: (t: { org_role?: string } | null | undefined) => t?.org_role === 'main' || t?.org_role === 'lead',
}));
vi.mock('../../src/core/router/context-sharing.js', () => ({ mayShareTaskContext: async () => true }));

import { dropRidingStoreForTest } from '../../src/core/sessions/status-riding.js';
import { SETTLE_MS, flushStatusPush, pendingLiveStatusNote, pendingStatusNote, startStatusPush, stopStatusPush } from '../../src/core/sessions/status-push.js';
import { bus, EventNames } from '../../src/core/event-bus.js';

const NOW = Date.parse('2026-11-28T04:00:00Z');
const base: UserStatusInput = { phase: 'IN_PROGRESS', hasSession: true, hasLeader: true };

/** Every way the status rules write a wait on the machine (user-status.ts `kind: 'machine'`). */
const MACHINE_WAITS: Record<string, UserStatusInput> = {
  endpoint: { ...base, processStatus: 'idle', endpointWait: { state: 'waiting', url: 'http://127.0.0.1:8402', since: '2026-11-28T03:00:00Z' } as UserStatusInput['endpointWait'] },
  restartLoss: { ...base, processStatus: 'stopped', restartLoss: { state: 'queued', cause: 'server_restart' } },
  infraStop: { ...base, processStatus: 'error', errorKind: 'infra', errorReason: 'server_restart' },
  hostDown: { ...base, processStatus: 'running', hostDown: 'dev-host' },
  podWaking: { ...base, processStatus: 'stopped', podWaking: 'It is starting.' },
  startQueue: { ...base, hasSession: false, startQueue: { host: 'dev-host', reason: 'no free slot' } },
  autoRetry: { ...base, phase: 'NEED_ACTION', processStatus: 'error', errorMessage: 'overloaded', autoRetryAt: '2026-11-28T04:05:00Z' } as UserStatusInput,
};
const machine = (how: string): UserStatus => deriveUserStatus(MACHINE_WAITS[how]!, NOW);

/** The labels of that night, as the statuses that show them. */
const STATUS: Record<string, UserStatus> = {
  W: { state: 'working' },
  WO: { state: 'waiting', kind: 'outside', waitingOn: 'A CI run' },
  WL: { state: 'waiting', kind: 'lead', waitingOn: 'Its lead, to check the result and close it' },
  WT: { state: 'waiting', kind: 'task', waitingOn: 'Its open workers are waiting or snoozed' },
  WTime: { state: 'waiting', kind: 'time', waitingOn: 'The check time tomorrow' },
  WStuck: { state: 'waiting', kind: 'stuck', waitingOn: 'Nothing moved for a day' },
  Wait: { state: 'waiting', waitingOn: 'A watch: the first record on production' },
  // A session's own report that it waits on its machine (one task's words that night: the link to its host).
  Mreport: { state: 'waiting', kind: 'machine', waitingOn: 'The link to its dev host to hold' },
};

/** The night of 2026-11-28 as the VP was told it, per task ("M:<how>" is a machine wait). */
const NIGHT: string[][] = [
  ['W', 'WT', 'W', 'M:hostDown', 'W', 'M:hostDown', 'W'],
  ['W', 'Mreport', 'W'],
  ['WL', 'M:hostDown', 'WL', 'M:endpoint', 'WL', 'M:hostDown', 'WL'],
  ['WO', 'M:hostDown', 'WO', 'M:restartLoss', 'WO', 'WTime', 'M:hostDown', 'WTime'],
  ['WO', 'M:hostDown', 'WO', 'M:infraStop', 'WO', 'WL', 'W', 'WStuck', 'WL', 'M:hostDown', 'WL'],
  ['W', 'M:hostDown', 'W', 'WT', 'W'],
  ['Wait', 'M:hostDown', 'Wait', 'M:startQueue', 'Wait', 'M:hostDown', 'Wait'],
  ['W', 'M:hostDown', 'W', 'M:autoRetry', 'W'],
  ['WO', 'M:hostDown', 'WO', 'M:hostDown', 'WO', 'M:hostDown', 'WO'],
  ['W', 'M:hostDown', 'W', 'M:hostDown', 'W'],
  ['W', 'M:endpoint', 'W', 'M:hostDown', 'W'],
  ['WO', 'M:hostDown', 'W', 'Wait'],
  ['WO', 'M:hostDown', 'W', 'Wait'],
  ['WL', 'M:podWaking', 'W', 'WL'],
];

const statusOf = (step: string): UserStatus => step.startsWith('M:') ? machine(step.slice(2)) : STATUS[step]!;
const isMachine = (s: UserStatus) => s.state === 'waiting' && s.kind === 'machine';

let clock = Date.now();
const flush = async () => { clock = Math.max(clock, Date.now()) + SETTLE_MS + 1; return flushStatusPush(clock); };
const emit = (id: string, user_status: UserStatus) => {
  const t = { ...tasks.get(id)!, user_status } as Task;
  tasks.set(id, t);
  bus.emit(EventNames.TASK_UPDATED, { task: t }, ['*']);
};

beforeEach(async () => {
  await stopStatusPush();
  await dropRidingStoreForTest();
  tasks.clear();
  clock = Date.now();
  tasks.set('vp', { id: 'vp', title: 'VP', org_role: 'lead', phase: 'IN_PROGRESS', status: 'in_progress', project: 'Acme' } as Task);
  sessions = [{ claudeSessionId: 's-vp', taskId: 'vp', process_status: 'idle', lastActiveAt: '2026-11-28T00:00:00Z' } as SessionRecord];
  await startStatusPush({ quietMs: 0 });
});

/** The moves stored for the VP (the delivered note re-reads each line live, without its move). */
let moves: string[] = [];

/** Replays one task's states, flushing after each, and returns the notices the VP read. */
async function replay(steps: readonly string[], id = 't1'): Promise<string[]> {
  moves = [];
  tasks.set(id, { id, title: `Task ${id}`, phase: 'IN_PROGRESS', status: 'in_progress', project: 'Acme', user_status: statusOf(steps[0]!) } as Task);
  emit(id, statusOf(steps[0]!));
  const read: string[] = [];
  for (const step of steps.slice(1)) {
    emit(id, statusOf(step));
    await flush();
    const stored = pendingStatusNote('s-vp', clock);
    const note = await pendingLiveStatusNote('s-vp', clock);
    if (stored) moves.push(...stored.text.split('\n').filter((l) => l.startsWith('- ')));
    if (note) { read.push(note.text); note.markTold(); }
  }
  return read;
}

/** The moves that are news once the machine waits are taken out: the old rule on what is left. */
function expectedMoves(steps: readonly string[]): string[] {
  const label = (s: string) => s.startsWith('M:') || s === 'Mreport' ? null : s;
  const seen = steps.map(label).filter((s): s is string => !!s).filter((s, i, a) => i === 0 || a[i - 1] !== s);
  const out: string[] = [];
  for (let i = 1; i < seen.length; i++) if (seen[i] !== 'W') out.push(`${seen[i - 1]}→${seen[i]}`);
  return out;
}

describe('machine waits are made by the status rules', () => {
  it('every way user-status.ts writes a machine wait is replayed here', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/core/user-status.ts'), 'utf8');
    const writers = src.match(/kind: 'machine'/g)?.length ?? 0;
    // A new kind of machine wait: add its input to MACHINE_WAITS (and a step of it to NIGHT).
    expect(Object.keys(MACHINE_WAITS)).toHaveLength(writers);
    for (const how of Object.keys(MACHINE_WAITS)) {
      expect(isMachine(machine(how)), how).toBe(true);
      expect(NIGHT.flat(), how).toContain(`M:${how}`);
    }
  });
});

describe('the night of 2026-11-28, replayed', () => {
  it.each(NIGHT.map((steps, i) => [i + 1, steps] as const))('task %i: no machine wait and no way back from one is told', async (_n, steps) => {
    const read = await replay(steps);
    for (const text of read) {
      expect(text).not.toMatch(/\(machine\)/);
      expect(text).not.toMatch(/cannot be reached right now|resuming it after|its model endpoint/i);
    }
    // Only the moves that are news with the machine waits taken out, one line each.
    expect(read).toHaveLength(expectedMoves(steps).length);
    expect(moves).toHaveLength(expectedMoves(steps).length);
    for (const m of moves) expect(m).not.toMatch(/\(machine\)/);
  });

  it('the whole night: no machine line, and the real moves still told', async () => {
    let lines = 0;
    let told = 0;
    for (const [i, steps] of NIGHT.entries()) {
      const read = await replay(steps, `t${i + 1}`);
      lines += read.join('\n').split('\n').filter((l) => /\(machine\)/.test(l)).length;
      told += read.length;
    }
    expect(lines).toBe(0);
    expect(told).toBe(NIGHT.reduce((n, s) => n + expectedMoves(s).length, 0));
    expect(told).toBeGreaterThan(0);
  });
});

describe('what is still news', () => {
  it('back from a machine wait somewhere else: told against the status before it', async () => {
    const read = await replay(['W', 'M:hostDown', 'WO']);
    expect(read).toHaveLength(1);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toContain('Working → Waiting (outside)');
  });

  it('a machine wait that ends in an ask of the user (its lead could not restart it) is told', async () => {
    const read = await replay(['WO', 'M:hostDown']);
    expect(read).toEqual([]);
    emit('t1', { state: 'needs', source: 'error', ask: 'Its host has been unreachable for a day. Check the host, or restart it elsewhere.' });
    await flush();
    expect(pendingStatusNote('s-vp', clock)?.text).toContain('Waiting (outside) → Needs you');
    expect((await pendingLiveStatusNote('s-vp', clock))?.text).toContain('Needs you. It asks the user: Its host has been unreachable');
  });

  it('a real move told while the host is down keeps its own line, not the machine wait', async () => {
    await replay(['W']);
    emit('t1', STATUS.WO);
    await flush();
    // The host went down before the VP's next message picked the line up.
    emit('t1', machine('hostDown'));
    const note = await pendingLiveStatusNote('s-vp', clock);
    expect(note?.text).toContain('Working → Waiting (outside)');
    expect(note?.text).not.toMatch(/\(machine\)/);
  });

  it('a stored ask of the user is read live when the host is down (the user may have done it)', async () => {
    await replay(['W']);
    emit('t1', { state: 'needs', source: 'session', ask: 'Pick a name' });
    await flush();
    emit('t1', machine('hostDown'));
    const note = await pendingLiveStatusNote('s-vp', clock);
    expect(note?.text).not.toContain('Pick a name');
    expect(note?.text).toContain('Waiting (machine)');
  });

  it('into a machine wait and back inside one settle window: nothing', async () => {
    await replay(['WO']);
    emit('t1', machine('hostDown'));
    emit('t1', STATUS.WO);
    await flush();
    expect(pendingStatusNote('s-vp', clock)).toBeNull();
  });

  it('into a machine wait by a silent path (a thread-only status) still keeps what was before it', async () => {
    await replay(['WO']);
    emit('t1', { state: 'needs', source: 'thread', ask: 'His thread asks' });
    await flush();
    expect(pendingStatusNote('s-vp', clock)).toBeNull();
    // Out of the thread's Needs you into a machine wait (a silent move), then back to its CI wait.
    emit('t1', machine('hostDown'));
    await flush();
    emit('t1', STATUS.WO);
    await flush();
    expect(pendingStatusNote('s-vp', clock)).toBeNull();
  });

  it('the closing words are one sentence', async () => {
    const read = await replay(['W', 'WO']);
    const close = read[0]!.split('\n').filter((l) => !l.startsWith('<') && !l.startsWith('- ')).pop()!;
    expect(close.split(/(?<=[.!?])\s+/)).toHaveLength(1);
    expect(close).toContain('task_get');
  });
});
