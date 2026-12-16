/**
 * A push round builds a host's copy only when something the copy holds changed
 * (src/core/host-slice.ts buildChangedHostSlice).
 *
 * 2026-12-14, the Mac: any task or session event armed a round about every 3 s, every round built
 * every connected host's copy whole (0.37 builds a second, 11 MB allocated for this machine's
 * copy, 18 MB for a dev host's), and ~95% of the builds were thrown away for an unchanged hash
 * (DaemonConnection.pushHostSlice). Now a round reads its inputs' stamps, then, when one moved,
 * the rows the copy would hold from each row's kept copy (src/core/host-slice-pieces.ts), and only
 * a changed row writes and hashes the copy. What a host receives is unchanged: the same bytes and
 * hash a whole build writes.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-slice-unchanged'));

import fs from 'node:fs/promises';
import path from 'node:path';
import { SESSION_QUEUE_FILE, USER_FILE, WALNUT_HOME } from '../../src/constants.js';
import { bus } from '../../src/core/event-bus.js';
import { addTask, deleteTask, updateTask } from '../../src/core/task-manager.js';
import { createSessionRecord, getSessionByClaudeId, importSessionRecord, sessionRowsForReplica, updateSessionRecord } from '../../src/core/session-tracker.js';
import {
  buildChangedHostSlice, buildHostSlice, hostSliceJson, _forgetHostSliceBuildsForTesting, _hostSliceBuildStatsForTesting,
} from '../../src/core/host-slice.js';
import { _forgetHostSlicePiecesForTesting, _hostSlicePiecesMadeForTesting } from '../../src/core/host-slice-pieces.js';
import { generateId, getStore, mutateStore } from '../../src/core/session-queue-store.js';
import { NOTICE_OPENING } from '../../src/core/sessions/instruction-notice-flight.js';
import { NOTICE_GAP_MS, _attachedAtForTesting, noteInstructionNoticeToldByHost } from '../../src/core/sessions/instruction-notice.js';
import { buildSessionContext } from '../../src/core/sessions/session-context.js';
import { TEAM_CHARTER_WORKER } from '../../src/core/team-charter.js';
import { memoryCopyOf } from '../../src/core/artifacts/paths.js';
import { RACY_MS } from '../../src/utils/json-kept.js';

const HOSTS = ['__local__', 'devbox'] as const;
const NOW = Date.now();
const ids = { team: [] as string[], devbox: [] as string[], unrelated: [] as string[], parent: '' };
const sids = { local: [] as string[], devbox: [] as string[], far: '' };

/**
 * Waits until the clock reads a later millisecond, so the next row written is stamped strictly
 * after the last. Bounded: a clock that never moves (a faked Date) is left to the check below.
 */
async function nextMillisecond(): Promise<void> {
  const at = Date.now();
  for (let i = 0; i < 50 && Date.now() <= at; i++) await new Promise((r) => setTimeout(r, 1));
}

/**
 * A session row with no process behind it, as a stopped session's row is. Made 'running' with no
 * pid (createSessionRecord's default), the next liveness read anywhere in the flow (an alive-sessions
 * scan, session-tracker.ts getActiveSessionsByHost, which a prompt build's background fleet read can
 * start) calls it stale and rewrites it unawaited (fixStaleRecords): a new status and lastActiveAt, a
 * real change of the copy, landing whenever it lands (2026-12-16, main CI: the six rows below were
 * repaired during the MEMORY.md case, whose first round then built a copy).
 */
function makeSession(sid: string, taskId: string, project: string, cwd: string, extra: Parameters<typeof createSessionRecord>[4] = {}): ReturnType<typeof createSessionRecord> {
  return createSessionRecord(sid, taskId, project, cwd, { initialProcessStatus: 'stopped', ...extra });
}

/**
 * Rows a liveness read would call stale and repair in the background: any not stopped whose
 * process is not this test's own (session-tracker.ts getAllAliveSessionsByHost, the widest such read).
 * A round that expects to build nothing runs only where there are none.
 */
async function rowsALivenessReadRewrites(): Promise<string[]> {
  return (await sessionRowsForReplica())
    .filter((s) => !s.archived && s.provider !== 'embedded' && s.provider !== 'sdk')
    .filter((s) => s.process_status !== 'stopped' && !(s.process_status === 'error' && s.pid == null))
    .filter((s) => s.pid !== process.pid)
    .map((s) => `${s.claudeSessionId} (${s.process_status}, pid ${s.pid ?? 'none'})`);
}

beforeAll(async () => {
  ids.parent = (await addTask({ title: 'Team lead work', project: 'Acme' })).task.id;
  for (let i = 0; i < 6; i++) ids.team.push((await addTask({ title: `Worker ${i}`, project: 'Acme', parent_task_id: ids.parent, description: `Step ${i} of the plan, with words past Latin-1: \u4e2d\u6587 ${'detail '.repeat(30)}` })).task.id);
  for (let i = 0; i < 3; i++) ids.devbox.push((await addTask({ title: `Box work ${i}`, project: 'Infra' })).task.id);
  for (let i = 0; i < 20; i++) ids.unrelated.push((await addTask({ title: `Someone else's ${i}`, project: 'Home' })).task.id);
  for (const id of ids.team) {
    const sid = randomUUID();
    await makeSession(sid, id, 'Acme', WALNUT_HOME, { title: `Session for ${id}` });
    sids.local.push(sid);
    await nextMillisecond();
  }
  // The rounds below write the last of these and expect its place in the copy to hold: it must be
  // strictly the newest. A copy lists sessions newest first by lastActiveAt (millisecond ISO), so
  // two made in one millisecond tie, keep the store's order, and the write moves the last one to
  // the front, a real change of the copy (2026-12-16, main CI: round 3 built a copy on a fast runner).
  const made = await Promise.all(sids.local.map(async (sid) => (await getSessionByClaudeId(sid))!.lastActiveAt));
  for (let i = 1; i < made.length; i++) expect(made[i]! > made[i - 1]!, `local session ${i} is newer than ${i - 1}: ${made.join(', ')}`).toBe(true);
  for (const id of ids.devbox) {
    const sid = randomUUID();
    await makeSession(sid, id, 'Infra', '/work', { host: 'devbox', title: `Box session ${id}` });
    sids.devbox.push(sid);
  }
  sids.far = randomUUID();
  await makeSession(sids.far, ids.unrelated[0]!, 'Home', '/work', { host: 'farbox', title: 'Far away' });
}, 60_000);

/** Each host's copy, as the push round sends it first (nothing held yet). */
async function pushAll(): Promise<Map<string, string>> {
  expect(await rowsALivenessReadRewrites(), 'rows a background stale repair would rewrite mid-test').toEqual([]);
  const held = new Map<string, string>();
  for (const host of HOSTS) {
    const slice = await buildChangedHostSlice(host, null, NOW);
    expect(slice, `${host}: a first copy is always built`).not.toBeNull();
    held.set(host, slice!.hash);
  }
  return held;
}

describe('a push round over a copy whose rows did not change', () => {
  it('100 rounds of events that change nothing a copy holds build no copy for any host', async () => {
    const held = await pushAll();
    const before = _hostSliceBuildStatsForTesting();
    for (let i = 0; i < 100; i++) {
      // Four kinds of change no copy here holds: an event with no write, a task no copy names, a
      // session of a host not connected, and a field of a listed session the copy does not carry
      // (a write moves its lastActiveAt: the newest session stays first, so its place holds too).
      if (i % 4 === 0) bus.emit('task:updated', { task: { id: ids.team[0] } }, ['web-ui'], { source: 'api' });
      else if (i % 4 === 1) await updateTask(ids.unrelated[i % ids.unrelated.length]!, { summary: `round ${i}` });
      else if (i % 4 === 2) await updateSessionRecord(sids.far, { activity: `far ${i}` });
      else await updateSessionRecord(sids.local[sids.local.length - 1]!, { messageCount: i });
      for (const host of HOSTS) expect(await buildChangedHostSlice(host, held.get(host)!, NOW), `${host}, round ${i}`).toBeNull();
    }
    const after = _hostSliceBuildStatsForTesting();
    expect(after.builds - before.builds, 'copies built').toBe(0);
    // Both ways of finding nothing changed ran: the stamps alone, and the rows read again.
    expect(after.unchangedStamp - before.unchangedStamp).toBeGreaterThan(0);
    expect(after.unchangedRows - before.unchangedRows).toBeGreaterThan(0);
  }, 60_000);

  it('a copy the daemon does not hold is built even when nothing changed (a new link, a failed push)', async () => {
    const held = await pushAll();
    const again = await buildChangedHostSlice('__local__', null, NOW);
    expect(again?.hash).toBe(held.get('__local__'));
    expect(await buildChangedHostSlice('__local__', 'some-other-copy', NOW)).not.toBeNull();
  });
});

describe('a push round after one row a copy holds changed', () => {
  it('builds that host\'s copy alone, writes out only that row, and sends the bytes a whole build writes', async () => {
    const held = await pushAll();
    const made = _hostSlicePiecesMadeForTesting();
    await updateTask(ids.team[2]!, { title: 'Worker 2, renamed' });
    const local = await buildChangedHostSlice('__local__', held.get('__local__')!, NOW);
    expect(local, 'the local copy holds the task').not.toBeNull();
    expect(local!.hash).not.toBe(held.get('__local__'));
    expect(local!.tasks.find((t) => t.id === ids.team[2])?.title).toBe('Worker 2, renamed');
    expect(await buildChangedHostSlice('devbox', held.get('devbox')!, NOW), 'the dev box copy does not').toBeNull();
    const now = _hostSlicePiecesMadeForTesting();
    expect({ tasks: now.tasks - made.tasks, sessions: now.sessions - made.sessions }).toEqual({ tasks: 1, sessions: 0 });

    // A build that keeps nothing writes the very same copy.
    _forgetHostSlicePiecesForTesting();
    _forgetHostSliceBuildsForTesting();
    const whole = await buildHostSlice('__local__', NOW);
    expect(hostSliceJson(whole)).toBe(JSON.stringify(whole));
    expect(local!.hash).toBe(whole.hash);
    expect(hostSliceJson(local!)).toBe(hostSliceJson(whole));
  });

  it('a session that starts on a host is in the round that follows, not held back by a kept copy', async () => {
    const held = await pushAll();
    const sid = randomUUID();
    const { task } = await addTask({ title: 'Started just now', project: 'Infra' });
    await makeSession(sid, task.id, 'Infra', '/work', { host: 'devbox', title: 'A new one' });
    const slice = await buildChangedHostSlice('devbox', held.get('devbox')!, NOW);
    expect(slice?.sessions.map((s) => s.sid)).toContain(sid);
  });

  it('a pending request written with no event reaches the copy of the host its party runs on', async () => {
    const held = await pushAll();
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    const req = await createSessionRequest({ fromSessionId: sids.devbox[0]!, toSessionId: sids.devbox[1]!, toTaskId: ids.devbox[1]!, text: 'status?' });
    const slice = await buildChangedHostSlice('devbox', held.get('devbox')!, NOW);
    expect(slice?.requests.map((r) => r.id)).toContain(req.id);
  });
});

/**
 * A file the copy reads, written with no event, reaches the host in the next round as a change the
 * bus announces does, and so does a change of the clock alone: a round's stamp check stats every
 * such file (src/core/host-slice-inputs.ts), and a copy says when the clock alone changes it.
 */
describe('a change no event announces', () => {
  const FORWARD = TEAM_CHARTER_WORKER.split('\n').find((l) => l.startsWith("- A message of the user's that belongs to another task"))!;
  const prompt = async (taskId: string) => (await buildSessionContext(taskId)).systemPrompt;
  /** A running session on this machine, spawned on today's instructions (`due`: but for one rule, so a notice is due). */
  async function running(due: boolean): Promise<{ sid: string; taskId: string }> {
    const { task } = await addTask({ title: `Notice ${randomUUID().slice(0, 6)}`, project: 'Acme' });
    const sid = randomUUID();
    await createSessionRecord(sid, task.id, 'Acme', WALNUT_HOME, { pid: process.pid });
    const now = await prompt(task.id);
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: due ? now.split('\n').filter((l) => l !== FORWARD).join('\n') : now, process_status: 'running' });
    return { sid, taskId: task.id };
  }
  const local = async () => (await pushAll()).get('__local__')!;

  it('a USER.md edit reaches the next round', async () => {
    const s = await running(false);
    const held = await local();
    const RULE = 'A rule the user wrote into the profile by hand, with no event at all.';
    await fs.mkdir(path.dirname(USER_FILE), { recursive: true });
    await fs.writeFile(USER_FILE, `---\nname: User Profile\n---\n\n## Standing rules\n- ${RULE}\n`);
    const next = await buildChangedHostSlice('__local__', held);
    expect(next, 'the round builds the copy').not.toBeNull();
    expect(next!.sessions.find((r) => r.sid === s.sid)?.taskRoutingPolicy).toContain(RULE);
    await fs.rm(USER_FILE, { force: true });
  });

  it('a lead\'s MEMORY.md made by hand, folder and all, reaches the next round; while none exists a round builds nothing', async () => {
    // Written with no event and not through node-memory.ts: only the file's own stamp sees it.
    const file = memoryCopyOf(ids.parent);
    // A stamp of a file changed within RACY_MS cannot tell (json-kept.ts): the clock moves past it
    // instead of the test waiting on it.
    const realNow = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
    try {
      await fs.rm(path.dirname(file), { recursive: true, force: true });
      ahead += RACY_MS * 2;
      const held = await local();
      expect(await buildChangedHostSlice('__local__', held), 'no memory file yet: nothing changed').toBeNull();
      expect(await buildChangedHostSlice('__local__', held), 'the stamp holds a second round too').toBeNull();
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, `- A note the lead kept by hand, with no event at all: ${'words '.repeat(40)}\n`);
      ahead += RACY_MS * 2;
      const at = Date.now();
      const next = await buildChangedHostSlice('__local__', held, at);
      expect(next, 'the round builds the copy').not.toBeNull();
      expect(next!.tasks.find((t) => t.id === ids.parent)?.memory_chars).toBeGreaterThan(0);
      expect(hostSliceJson(next!), 'the bytes a whole build writes').toBe(hostSliceJson(await buildHostSlice('__local__', at)));
    } finally {
      clock.mockRestore();
      await fs.rm(file, { force: true });
    }
  });

  it('a queue write (a notice on its way into the session) reaches the next round', async () => {
    const s = await running(true);
    await getStore();
    const before = (await buildHostSlice('__local__')).sessions.find((r) => r.sid === s.sid);
    expect(before?.taskRoutingPolicy).toBeTruthy();
    const pushed = await pushAll();
    await mutateStore((q) => {
      q.queues[s.sid] = [{ id: generateId(), sessionId: s.sid, message: `${NOTICE_OPENING}>told</walnut-message>\n\nhello`, status: 'pending', enqueuedAt: new Date().toISOString() }];
    });
    const next = await buildChangedHostSlice('__local__', pushed.get('__local__')!);
    expect(next, 'the round builds the copy').not.toBeNull();
    expect(next!.sessions.find((r) => r.sid === s.sid)).not.toHaveProperty('taskRoutingPolicy');
    await mutateStore((q) => { delete q.queues[s.sid]; });
  });

  it('a notice the gap holds back comes out in the first round after the gap ends', async () => {
    const s = await running(true);
    const t = Date.now();
    const due = (await buildHostSlice('__local__', t)).sessions.find((r) => r.sid === s.sid)!.taskRoutingDue!;
    await noteInstructionNoticeToldByHost(s.sid, due);
    const RULE = 'A rule added just after the last notice, so the gap holds it back.';
    await fs.mkdir(path.dirname(USER_FILE), { recursive: true });
    await fs.writeFile(USER_FILE, `---\nname: User Profile\n---\n\n## Standing rules\n- ${RULE}\n`);
    const held = await buildChangedHostSlice('__local__', null, t);
    expect(held!.sessions.find((r) => r.sid === s.sid)).not.toHaveProperty('taskRoutingPolicy');
    const after = await buildChangedHostSlice('__local__', held!.hash, t + NOTICE_GAP_MS + 5_000);
    expect(after, 'built once the gap is over').not.toBeNull();
    expect(after!.sessions.find((r) => r.sid === s.sid)?.taskRoutingPolicy).toContain(RULE);
    await fs.rm(USER_FILE, { force: true });
  });

  it('a queue write kept in the cache when its disk write failed reaches the next round', async () => {
    const s = await running(true);
    await getStore();
    expect((await buildHostSlice('__local__')).sessions.find((r) => r.sid === s.sid)?.taskRoutingPolicy).toBeTruthy();
    const pushed = await pushAll();
    // The queue file cannot be read (a folder in its place): the write fails, the cache takes the row in place.
    await fs.rm(SESSION_QUEUE_FILE, { force: true });
    await fs.mkdir(SESSION_QUEUE_FILE, { recursive: true });
    try {
      await mutateStore((q) => {
        q.queues[s.sid] = [{ id: generateId(), sessionId: s.sid, message: `${NOTICE_OPENING}>told</walnut-message>\n\nhello`, status: 'pending', enqueuedAt: new Date().toISOString() }];
      });
      expect((await getStore()).queues[s.sid], 'the cache holds the row').toHaveLength(1);
      const next = await buildChangedHostSlice('__local__', pushed.get('__local__')!);
      expect(next, 'the round builds the copy').not.toBeNull();
      expect(next!.sessions.find((r) => r.sid === s.sid)).not.toHaveProperty('taskRoutingPolicy');
    } finally {
      await fs.rm(SESSION_QUEUE_FILE, { recursive: true, force: true });
    }
  });

  it('a round that builds nothing attaches the notices the copy carries again, as a build did', async () => {
    const s = await running(true);
    const slice = await buildHostSlice('__local__');
    const due = slice.sessions.find((r) => r.sid === s.sid)!.taskRoutingDue!;
    const pushed = (await pushAll()).get('__local__')!;
    const t = Date.now();
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(t + 10_000);
      await buildChangedHostSlice('__local__', pushed, t + 10_000);
      const stamped = _hostSliceBuildStatsForTesting().unchangedStamp;
      clock.mockReturnValue(t + 20_000);
      expect(await buildChangedHostSlice('__local__', pushed, t + 20_000)).toBeNull();
      expect(_hostSliceBuildStatsForTesting().unchangedStamp, 'the round built nothing, by its stamp').toBe(stamped + 1);
      expect(_attachedAtForTesting(s.sid, due)).toBe(t + 20_000);
    } finally {
      clock.mockRestore();
    }
  });

  it('a session leaves the copy the moment it turns a week old, with no write', async () => {
    const { task } = await addTask({ title: 'Aging out', project: 'Acme' });
    const sid = randomUUID();
    const t = Date.now();
    const at = new Date(t - 7 * 24 * 3600 * 1000 + 2_000).toISOString();
    // Imported with its own times: a write would make it active now.
    await importSessionRecord({ claudeSessionId: sid, taskId: task.id, project: 'Acme', cwd: '/work', host: 'devbox', title: 'Old soon', startedAt: at, lastActiveAt: at });
    const first = await buildChangedHostSlice('devbox', null, t);
    expect(first!.sessions.map((r) => r.sid)).toContain(sid);
    expect(await buildChangedHostSlice('devbox', first!.hash, t + 1_000), 'still a week less a second').toBeNull();
    const later = await buildChangedHostSlice('devbox', first!.hash, t + 3_000);
    expect(later, 'built at its deadline').not.toBeNull();
    expect(later!.sessions.map((r) => r.sid)).not.toContain(sid);
  });
});

describe('a team Board owner whose chain lost a task', () => {
  it('a deleted parent: the next round writes the bytes a fresh build writes', async () => {
    const parent = (await addTask({ title: 'Parent soon gone', project: 'Infra' })).task;
    const child = (await addTask({ title: 'Child stays', project: 'Infra', parent_task_id: parent.id })).task;
    const sid = randomUUID();
    await makeSession(sid, child.id, 'Infra', '/work', { host: 'devbox', title: 'Child session' });
    const first = await buildChangedHostSlice('devbox', null, NOW);
    expect(first!.boardOf?.[child.id]).toBe(parent.id);
    await deleteTask(parent.id);
    const next = await buildChangedHostSlice('devbox', first!.hash, NOW);
    expect(next).not.toBeNull();
    _forgetHostSlicePiecesForTesting();
    _forgetHostSliceBuildsForTesting();
    const fresh = await buildHostSlice('devbox', NOW);
    expect(fresh.boardOf?.[child.id]).toBe(child.id);
    expect(hostSliceJson(next!)).toBe(hostSliceJson(fresh));
  });
});
