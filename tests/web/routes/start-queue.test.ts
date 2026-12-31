/**
 * Each host's slots (core/sessions/host-admission.ts) for an automatic start (a worker
 * session's), and what is left of the start queue (core/sessions/start-queue.ts). Since
 * 2026-11-05 the limit applies only to automatic starts, not to those a person makes by hand.
 * Since 2026-11-06 a start is a sync call that either starts or returns an error: a worker's
 * start that no host has room for is a 409 hosts_full to it, never
 * queued; a person's start and a start that quotes the user's words never wait; the starts an
 * older Walnut queued are each started for real or failed loudly.
 *
 * Real startServer({ port: 0, dev: true }) with an isolated home, real task and session
 * records, the real start path and the real host view (hostLoads); this Mac's numbers come
 * from the load prober seam (full = load 4 per CPU). Only the Claude CLI spawn is replaced
 * (sessionRunner.startSession). The loop runs (WALNUT_START_QUEUE=1), so nudges are real.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
// The words a Mac server writes ("this Mac"), on any machine the test runs on (src/core/own-machine.ts).
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin' })
import fs from 'node:fs/promises'
import os from 'node:os'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-start-queue'))
// `lagoon` is a machine nobody reaches: the server's own rounds dial each host of its settings over ssh about 90 s in.
vi.mock('../../../src/providers/daemon-connection.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/providers/daemon-connection.js')>()
  return { ...real, getDaemonConnection: async (host: string, target: never) => {
    if (host === 'lagoon') throw new Error('lagoon is not reachable in this test')
    return real.getDaemonConnection(host, target)
  } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { addTask, getTask, listTasks, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { startSessionForTask } from '../../../src/core/sessions/task-start.js'
import { clearStartQueue, drainStartQueue, startQueuedNow } from '../../../src/core/sessions/start-queue.js'
import * as startPlacement from '../../../src/core/sessions/start-placement.js'
import { __resetHostAdmissionForTesting, __setHostViewForTesting, slotHoldersOn, startsAdmittedOn } from '../../../src/core/sessions/host-admission.js'
import { __setHostLoadProberForTesting } from '../../../src/core/hosts/host-loads.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { taskExecution } from '../../../src/ops/task-execution.js'
import * as sendCore from '../../../src/core/sessions/session-send-core.js'

const DO_IT_YOURSELF = /own tools|do (it|this part|that part|the work) yourself/i

let server: HttpServer
let port: number
const api = (p: string): string => `http://localhost:${port}${p}`
const failFor = new Set<string>()
/** Spawns whose answer is lost (the daemon's reply timed out): the outcome is unknown. */
const lostFor = new Set<string>()
const spawned: string[] = []
/** What each spawn was given, by task. */
const launchedAs = new Map<string, { host?: string; cwd: string; mode?: string; model?: string }>()

/**
 * This Mac's numbers: 14 CPUs and 36 GB (7 slots). Full: load 100, past twice the cap of 3 per
 * CPU; busy: load 56, over the cap (placement looks elsewhere) but not full.
 */
function mac(state: boolean | 'busy', load1?: number): void {
  __setHostLoadProberForTesting(async () => ({
    cpus: 14, load: [load1 ?? (state === 'busy' ? 56 : state ? 100 : 1), 1, 1], cpuBusy: 0.1, memTotalBytes: 36 * 1024 ** 3, memAvailBytes: 20 * 1024 ** 3,
    diskPath: '/', diskFreeBytes: 500 * 1024 ** 3, diskTotalBytes: 1000 * 1024 ** 3, at: new Date().toISOString(),
  }))
}

let seq = 0
async function sessionFor(taskId: string): Promise<string> {
  seq += 1
  const sid = `33333333-4444-5555-6666-${String(seq).padStart(12, '0')}`
  // Idle, not in a turn: a caller's own session takes no slot.
  await createSessionRecord(sid, taskId, 'queue', '/repo/queue', { title: `Session ${seq}`, initialProcessStatus: 'idle' })
  return sid
}

async function children(parentId: string, phases: string[], extra: Record<string, unknown> = {}): Promise<string[]> {
  const ids: string[] = []
  for (const [i, phase] of phases.entries()) {
    const { task } = await addTask({ title: `Child ${i} of ${parentId}`, project: 'queue', parent_task_id: parentId, ...extra } as never)
    if (phase !== 'TODO') await updateTaskRaw(task.id, { phase: phase as never })
    ids.push(task.id)
  }
  return ids
}

async function startAs(sid: string | undefined, taskId: string, body: Record<string, unknown>) {
  const res = await fetch(api(`/api/v1/tasks/${taskId}/start`), {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) },
    body: JSON.stringify({ cwd: os.tmpdir(), expect_reply: false, ...body }),
  })
  return { status: res.status, json: await res.json() as Record<string, any> }
}

/** A worker task with a session of its own (an automatic starter). */
async function worker(title: string, running = 0) {
  const { task: parent } = await addTask({ title, project: 'queue' })
  const runningIds = await children(parent.id, Array(running).fill('IN_PROGRESS'))
  const sid = await sessionFor(parent.id)
  return { parent, running: runningIds, sid }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  process.env.WALNUT_START_QUEUE = '1'
  mac(true)
  // The CLI spawn only: the runner marks the task running the way the real one does.
  vi.spyOn(sessionRunner, 'startSession').mockImplementation(async (data: any) => {
    const sid = data.preassignedSessionId as string
    if (failFor.has(data.taskId)) throw new Error('spawn refused for the test')
    if (lostFor.has(data.taskId)) throw new Error('daemon command timeout: spawn answer lost for the test')
    spawned.push(data.taskId)
    launchedAs.set(data.taskId, data)
    await updateTaskRaw(data.taskId, { phase: 'IN_PROGRESS' as never })
    return { claudeSessionId: sid, title: 'x' } as never
  })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
}, 30_000)

afterEach(async () => {
  // One queue for every host: what a test left queued would start in the next.
  mac(true)
  // A started session holds its slot a minute (host-admission.ts): each test starts on a free Mac.
  __resetHostAdmissionForTesting()
  for (const t of await listTasks()) if (t.start_queue) await clearStartQueue(t.id, 'test cleanup')
})

afterAll(async () => {
  delete process.env.WALNUT_START_QUEUE
  __setHostLoadProberForTesting(null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** What Walnut delivered to a session (session-send-core.ts deliverToSession), spied. */
const delivered = vi.spyOn(sendCore, 'deliverToSession')
const toldTo = (sid: string) => delivered.mock.calls.filter(([rec]) => rec.claudeSessionId === sid).map(([, o]) => o.busText).join('\n')

/** An entry an older Walnut queued (the start queue is no longer written). */
async function oldEntry(taskId: string, parentId: string, callerSid: string, params: Record<string, unknown> = {}) {
  await updateTaskRaw(taskId, { start_queue: {
    at: new Date(Date.now() - 60_000).toISOString(), parent_id: parentId, caller_sid: callerSid, host: '__local__', reason: 'all 7 slots taken',
    params: { cwd: os.tmpdir(), message: `queued ${taskId}`, expectReply: false, ...params },
  } } as never)
}

/** A routine of the server's, for a queued fire that names one. */
async function routine(name: string): Promise<string> {
  const res = await fetch(api('/api/routines'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    name, enabled: true, schedule: { kind: 'every', everyMs: 3_600_000 }, executor: { type: 'claude-code', config: { instructions: 'Look.', cwd: os.tmpdir() } } }) })
  return (await res.json() as { job: { id: string } }).job.id
}

async function queuedFire(taskId: string, jobId: string, message: string): Promise<void> {
  await updateTaskRaw(taskId, { start_queue: { at: new Date(Date.now() - 60_000).toISOString(), parent_id: taskId, caller_sid: '', host: '__local__', wait_for_slot: true,
    routine: { message, cwd: os.tmpdir(), source: 'routine-trigger', jobId, sessionTitle: 'Trigger: Pier watch' }, params: { message } } } as never)
}

/** The task's session, held one conversation: a message can go into it. */
async function usedSession(taskId: string): Promise<string> {
  const sid = await sessionFor(taskId)
  await (await import('../../../src/core/session-tracker.js')).updateSessionRecord(sid, { messageCount: 2 } as never)
  return sid
}

describe('a worker\'s start on each host\'s slots', () => {
  it('no host with room: a 409 hosts_full to the worker, naming the host and why; nothing is queued', async () => {
    const { parent, sid } = await worker('Busy lead')
    const [next] = await children(parent.id, ['TODO'])
    const res = await startAs(sid, next, { message: 'go' })
    expect(res.status).toBe(409)
    expect(res.json.error).toMatchObject({ code: 'hosts_full' })
    expect(res.json.error.message).toMatch(new RegExp(`^Task ${next} did not start: this Mac has no room \\(load past 6 per CPU\\)\\. `))
    expect(res.json.error.message).not.toMatch(DO_IT_YOURSELF)
    expect(res.json.detail).toMatchObject({ host: '__local__', label: 'this Mac', reason: 'load past 6 per CPU' })
    // On the task too, where task_get, the Board and its lead read it (review round 6).
    const after = await getTask(next)
    expect(after.start_queue ?? undefined).toBeUndefined()
    expect(taskExecution(after as never)).toMatchObject({ state: 'error', error: 'Did not start: this Mac has no room (load past 6 per CPU).' })
    // The status the Board and the lead read, as its sync derives it from the record.
    const { syncUserStatuses } = await import('../../../src/core/user-status-sync.js')
    await syncUserStatuses(new Set([next]))
    expect((await getTask(next)).user_status)
      .toMatchObject({ state: 'waiting', kind: 'not-started', waitingOn: 'Did not start: this Mac has no room (load past 6 per CPU).' })
    expect(spawned).not.toContain(next)
    expect(startsAdmittedOn('__local__')).toBe(0)
  })

  it('a lead and the main agent start on a full host, asked by a worker too', async () => {
    const { parent, sid } = await worker('Asks two leads')
    for (const role of ['lead', 'main'] as const) {
      const [node] = await children(parent.id, ['TODO'])
      await updateTaskRaw(node, { org_role: role } as never)
      const res = await startAs(sid, node, { message: 'go' })
      expect({ role, status: res.status, started: res.json.started }).toEqual({ role, status: 202, started: true })
      expect(spawned).toContain(node)
    }
  })

  it('the start answers once the session is up (a sync call, 2026-11-06)', async () => {
    mac(false)
    const { parent, sid } = await worker('Lead on a free Mac')
    const [next] = await children(parent.id, ['TODO'])
    const res = await startAs(sid, next, { message: 'go' })
    expect(res.status).toBe(202)
    expect(res.json).toMatchObject({ taskId: next, started: true })
    expect(spawned).toContain(next)
  })

  it('a start whose session does not confirm is an error to the worker, never a 202 it reads as started', async () => {
    mac(false)
    const { parent, sid } = await worker('Lead whose start is not confirmed')
    const [next] = await children(parent.id, ['TODO'])
    lostFor.add(next)
    const res = await startAs(sid, next, { message: 'go' })
    expect(res.status).toBe(504)
    expect(res.json.error).toMatchObject({ code: 'start_unconfirmed' })
    expect(res.json.error.message).toMatch(new RegExp(`^Task ${next} did not confirm it started within 110 seconds\\. Do not start it again`))
    expect(res.json.detail).toMatchObject({ taskId: next })
  })

  it('a worker\'s message to a task whose conversation has no live session resumes it only when its host has room', async () => {
    const { parent, sid } = await worker('Lead resuming a stopped child')
    const [stopped] = await children(parent.id, ['IN_PROGRESS'])
    seq += 1
    const old = `33333333-4444-5555-6666-${String(seq).padStart(12, '0')}`
    await createSessionRecord(old, stopped, 'queue', os.tmpdir(), { title: 'Stopped child', initialProcessStatus: 'stopped' })
    await updateTaskRaw(stopped, { session_ids: [old], session_id: old } as never)
    const res = await startAs(sid, stopped, { message: 'go on' })
    expect(res.status).toBe(409)
    expect(res.json.error).toMatchObject({ code: 'hosts_full' })
    expect(res.json.detail).toMatchObject({ taskId: stopped, host: '__local__' })
    expect(startsAdmittedOn('__local__')).toBe(0)
  })

  it('a host over its load cap but not full still takes an automatic start (the load caps only steer placement)', async () => {
    mac('busy')
    const { parent, sid } = await worker('Lead on a busy Mac')
    const [next] = await children(parent.id, ['TODO'])
    const res = await startAs(sid, next, { message: 'go' })
    expect(res.status).toBe(202)
    expect(spawned).toContain(next)
  })

  it('no lead cap: a worker with 20 subtasks running starts the next at once when its host has room', async () => {
    mac(false)
    const { parent, sid } = await worker('Lead with twenty running', 20)
    const [next] = await children(parent.id, ['TODO'])
    const res = await startAs(sid, next, { message: 'go' })
    expect(res.status).toBe(202)
    expect(spawned).toContain(next)
  })

  it("a person's start and a start quoting the user's words start at once on a full host; a token is refused", async () => {
    const { parent, sid } = await worker('Lead the person overrides')
    const [byPerson, asked, token] = await children(parent.id, ['TODO', 'TODO', 'TODO'])
    const person = await startAs(undefined, byPerson, { message: 'now, from the board' })
    expect(person.status).toBe(202)
    expect((await getTask(byPerson)).last_start?.state).toBe('started')
    const userAsked = await startAs(sid, asked, { message: 'now', user_request: 'please start this one now, I am waiting' })
    expect(userAsked.status).toBe(202)
    expect(spawned).toContain(asked)
    // A too-short quote is a 400 and records nothing.
    const refused = await startAs(sid, token, { message: 'go', user_request: 'now' })
    expect(refused.status).toBe(400)
    expect((await getTask(token)).last_start).toBeUndefined()
  })
})

describe('a retry by id of a start that did not run', () => {
  const PLACE = { host: 'lagoon', cwd: '/srv/pier' }
  /** This Mac has room; lagoon is as said. */
  const lagoon = (full: boolean) => __setHostViewForTesting(async (host) => {
    const isFull = host === 'lagoon' && full
    return { host, label: host === 'lagoon' ? 'Lagoon' : 'this Mac', known: true, running: isFull ? 2 : 0, runningLimit: 2, full: isFull,
      fullReasons: isFull ? ['all 2 slots taken'] : [], busy: isFull, reasons: [], score: isFull ? 0 : 1 } as never
  })
  beforeAll(async () => {
    await updateConfig({ hosts: { lagoon: { hostname: 'lagoon.example.test', enabled: true, label: 'Lagoon' } } } as never)
  })
  afterEach(() => { __setHostViewForTesting(null); failFor.clear() })
  afterAll(async () => {
    await updateConfig({ hosts: {} } as never)
  })
  const refusedOnLagoon = async (title: string, extra: Record<string, unknown> = {}) => {
    lagoon(true)
    const { parent, sid } = await worker(title)
    const [next] = await children(parent.id, ['TODO'])
    const res = await startAs(sid, next, { ...PLACE, message: 'Survey the pier', mode: 'plan', workspace: false, ...extra })
    expect(res.json.error, JSON.stringify(res.json)).toMatchObject({ code: 'hosts_full' })
    return { sid, next }
  }
  const bare = { cwd: undefined, message: undefined }

  it('runs on the host, in the folder and in the mode the refused start named, never on the default host', async () => {
    const { sid, next } = await refusedOnLagoon('Pier lead')
    lagoon(false)
    const res = await startAs(sid, next, bare)
    expect(res.json, JSON.stringify(res.json)).toMatchObject({ started: true, keptPlace: PLACE })
    expect(launchedAs.get(next)).toMatchObject({ ...PLACE, mode: 'plan' })
    const after = await getTask(next)
    expect([after.start_host ?? null, after.start_choices ?? null]).toEqual([null, null])
  })

  it('with that host still full, waits for it, and starts there once it has room', async () => {
    const { sid, next } = await refusedOnLagoon('Pier lead who waits')
    const res = await startAs(sid, next, bare)
    expect(res.json, JSON.stringify(res.json)).toMatchObject({ started: false, queued: { host: 'lagoon' } })
    expect(spawned).not.toContain(next)
    lagoon(false)
    expect((await drainStartQueue()).started).toContain(next)
    expect(launchedAs.get(next)).toMatchObject({ ...PLACE, mode: 'plan' })
  })

  it('a host named with no folder is kept too: not the host its folder is on', async () => {
    // This Mac is full; the task's own folder is recorded on lagoon, which has room.
    __setHostViewForTesting(async (host) => ({ host, label: host, known: true, running: 0, runningLimit: 2, full: host !== 'lagoon',
      fullReasons: host !== 'lagoon' ? ['all 2 slots taken'] : [], busy: false, reasons: [], score: 1 } as never))
    const { parent, sid } = await worker('Pier lead, host only')
    const [next] = await children(parent.id, ['TODO'])
    await updateTaskRaw(next, { cwd: '/srv/pier', cwd_place: { host: 'lagoon', cwd: '/srv/pier' } })
    expect((await startAs(sid, next, { host: '__local__', cwd: undefined, workspace: false })).json.error).toMatchObject({ code: 'hosts_full' })
    expect((await startAs(sid, next, bare)).json).toMatchObject({ started: false, queued: { host: '__local__' } })
    expect(spawned).not.toContain(next)
  })

  it('a start whose spawn failed is retried in its place too; one that names another place goes there', async () => {
    lagoon(false)
    const { parent, sid } = await worker('Pier lead whose spawn fails')
    const [again, elsewhere] = await children(parent.id, ['TODO', 'TODO'])
    for (const id of [again, elsewhere]) {
      failFor.add(id)
      expect((await startAs(sid, id, { ...PLACE, message: 'Survey', workspace: false })).status).toBe(502)
      failFor.delete(id)
    }
    expect((await startAs(sid, again, bare)).json).toMatchObject({ started: true })
    expect(launchedAs.get(again)).toMatchObject(PLACE)
    expect((await startAs(sid, elsewhere, { host: '__local__', workspace: false })).json).toMatchObject({ started: true })
    expect(launchedAs.get(elsewhere)).toMatchObject({ cwd: os.tmpdir() })
    expect(launchedAs.get(elsewhere)!.host || '__local__').toBe('__local__')
  })

  it('a kept mode looser than the retrying session may start comes down to its own, never a refusal', async () => {
    lagoon(false)
    const { parent, sid } = await worker('Pier lead in default mode')
    const [next] = await children(parent.id, ['TODO'])
    failFor.add(next)
    expect((await startAs(undefined, next, { ...PLACE, message: 'Survey', mode: 'bypass', workspace: false })).status).toBe(502)
    failFor.delete(next)
    const res = await startAs(sid, next, bare)
    expect(res.json, JSON.stringify(res.json)).toMatchObject({ started: true })
    expect(launchedAs.get(next)).toMatchObject({ ...PLACE, mode: 'default' })
  })
})

describe('an unpinned automatic start waits for capacity', () => {
  it('explicit host and request folder constraints still refuse without a wait entry', async () => {
    const { parent, sid } = await worker('Pinned lead');
    const [host, folder] = await children(parent.id, ['TODO', 'TODO']);
    await updateTaskRaw(folder, { cwd: os.tmpdir() });
    for (const [id, body] of [[host, { cwd: undefined, host: '__local__' }], [folder, { cwd: os.tmpdir() }]] as const) {
      const res = await startAs(sid, id, body);
      expect(res.status).toBe(409);
      expect(res.json.error.code).toBe('hosts_full');
      expect((await getTask(id)).start_queue).toBeUndefined();
    }
  });

  it('keeps a stored wait, pauses with the team, cancels without spawning, and drops completed work', async () => {
    const { parent, sid } = await worker('Paused lead');
    const [held, cancel, done] = await children(parent.id, ['TODO', 'TODO', 'TODO']);
    for (const id of [held, cancel, done]) expect((await startAs(sid, id, { cwd: undefined })).status).toBe(202);
    await updateTaskRaw(parent.id, { team_stop: { at: new Date().toISOString(), by: 'human', when: 'now', members: [] } as never });
    mac(false);
    expect((await drainStartQueue()).held).toEqual(expect.arrayContaining([held, cancel, done]));
    const cancelled = await fetch(api(`/api/v1/tasks/${cancel}/start-queue`), { method: 'DELETE' });
    expect(cancelled.ok).toBe(true);
    await updateTaskRaw(done, { phase: 'COMPLETE' });
    await updateTaskRaw(parent.id, { team_stop: null });
    const out = await drainStartQueue();
    expect(out.started).toContain(held);
    expect(out.dropped).toContain(done);
    expect(spawned).not.toContain(cancel);
    expect(spawned).not.toContain(done);
  });

  it('concurrent automatic retries keep one persistent wait and one eventual start', async () => {
    const { parent, sid } = await worker('Concurrent lead');
    const [next] = await children(parent.id, ['TODO']);
    const results = await Promise.all(Array.from({ length: 5 }, () => startAs(sid, next, { cwd: undefined, message: 'One original ask.' })));
    expect(results.map((r) => r.status)).toEqual([202, 202, 202, 202, 202]);
    for (const r of results) expect(r.json).toMatchObject({ started: false, queued: { host: '__local__' } });
    expect((await getTask(next)).start_queue?.params.message).toBe('One original ask.');
    mac(false);
    await Promise.all([drainStartQueue(), drainStartQueue(), drainStartQueue()]);
    expect(spawned.filter((id) => id === next)).toHaveLength(1);
  });

  it('a saved capacity wait survives stopping and starting the queue loop', async () => {
    const { parent, sid } = await worker('Restarted queue lead');
    const [next] = await children(parent.id, ['TODO']);
    expect((await startAs(sid, next, { cwd: undefined })).status).toBe(202);
    const saved = (await getTask(next)).start_queue;
    const { stopStartQueue, startStartQueue } = await import('../../../src/core/sessions/start-queue.js');
    stopStartQueue();
    expect((await getTask(next)).start_queue).toEqual(saved);
    await startStartQueue({ ephemeral: true });
    expect((await drainStartQueue()).held).toContain(next);
    mac(false);
    expect((await drainStartQueue()).started).toContain(next);
    expect(spawned.filter((id) => id === next)).toHaveLength(1);
  });

  it('a failed spawn after a capacity wait is recorded and reported, not claimed still waiting', async () => {
    const { parent, sid } = await worker('Failed wait lead');
    const [next] = await children(parent.id, ['TODO']);
    expect((await startAs(sid, next, { cwd: undefined })).status).toBe(202);
    failFor.add(next);
    mac(false);
    expect((await drainStartQueue()).failed).toContain(next);
    expect((await getTask(next)).start_queue).toBeUndefined();
    expect((await getTask(next)).last_start?.state).toBe('failed');
    expect(toldTo(sid)).toContain('Its capacity wait ended with this failure');
    expect(toldTo(sid)).not.toContain('Walnut no longer queues');
  });

  it('a drain racing Start now leaves its claim intact and the task starts exactly once', async () => {
    const { parent, sid } = await worker('Start now race');
    const [next] = await children(parent.id, ['TODO']);
    expect((await startAs(sid, next, { cwd: undefined })).status).toBe(202);
    let release!: () => void;
    let entered!: () => void;
    const inPlacement = new Promise<void>((r) => { entered = r; });
    const blocked = new Promise<void>((r) => { release = r; });
    const original = startPlacement.placeStartByLoad;
    const spy = vi.spyOn(startPlacement, 'placeStartByLoad').mockImplementation(async (...args) => {
      entered(); await blocked; return original(...args);
    });
    try {
      const now = startQueuedNow(next);
      await inPlacement;
      expect((await drainStartQueue()).held).toContain(next);
      expect((await getTask(next)).start_queue).toBeDefined();
      release();
      expect((await now)?.started).toBe(true);
      expect(spawned.filter((id) => id === next)).toHaveLength(1);
    } finally { release(); spy.mockRestore(); }
  });

  it('an automatic org start without a caller joins the same waiting list instead of taking an earlier slot', async () => {
    const { parent, sid } = await worker('Org start lead');
    const [waiting, org] = await children(parent.id, ['TODO', 'TODO']);
    expect((await startAs(sid, waiting, { cwd: undefined })).status).toBe(202);
    mac(false);
    const { ORG_START_SOURCE } = await import('../../../src/core/org/org-autostart.js');
    expect(await startSessionForTask({ taskIdPrefix: org, source: ORG_START_SOURCE, expectReply: false })).toMatchObject({ started: false, queued: {} });
    expect((await getTask(org)).start_queue?.source).toBe(ORG_START_SOURCE);
  });

  it('a new automatic start does not take a freed slot ahead of the waiting starts', async () => {
    const { parent, sid } = await worker('Ordered lead');
    const [first, second] = await children(parent.id, ['TODO', 'TODO']);
    expect((await startAs(sid, first, { cwd: undefined })).status).toBe(202);
    mac(false);
    const later = await startAs(sid, second, { cwd: undefined });
    expect(later.json).toMatchObject({ started: false, queued: {} });
    expect(spawned).not.toContain(second);
    const out = await drainStartQueue();
    expect(out.started).toEqual([first, second]);
  });

  it('a wait created from the real task_create route keeps its inherited folder and waits without a retry', async () => {
    const { sid } = await worker('Create route lead');
    const created = await fetch(api('/api/v1/tasks'), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid },
      body: JSON.stringify({ title: 'Review the garden release package', confirm_new: true, new_reason: 'Independent release validation work' }),
    });
    expect(created.status).toBe(201);
    const body = await created.json() as { task: { id: string; cwd?: string } };
    expect((await getTask(body.task.id)).cwd).toBe('/repo/queue');
    const started = await startAs(sid, body.task.id, { cwd: undefined });
    expect(started.status).toBe(202);
    expect(started.json).toMatchObject({ started: false, queued: {} });
    expect((await getTask(body.task.id)).start_queue?.wait_for_slot).toBe(true);
  });

  it('keeps the original start through full passes, then starts once without a retry', async () => {
    const { parent, sid } = await worker('Waiting lead');
    const [next] = await children(parent.id, ['TODO']);
    const res = await startAs(sid, next, { cwd: undefined, message: 'Read the release notes.' });
    expect(res.status, JSON.stringify(res.json)).toBe(202);
    expect(res.json).toMatchObject({ started: false, queued: { host: '__local__' } });
    const entry = (await getTask(next)).start_queue!;
    expect(entry).toMatchObject({ wait_for_slot: true, params: { message: 'Read the release notes.' } });
    expect(spawned).not.toContain(next);
    const again = await startAs(sid, next, { cwd: undefined, message: 'Different retry text.' });
    expect(again.status).toBe(202);
    expect((await getTask(next)).start_queue).toEqual(entry);
    expect((await drainStartQueue()).held).toContain(next);
    expect((await getTask(next)).start_queue).toEqual(entry);
    mac(false);
    expect((await drainStartQueue()).started).toContain(next);
    expect((await getTask(next)).start_queue ?? null).toBeNull();
    expect(spawned.filter((id) => id === next)).toHaveLength(1);
    expect((await drainStartQueue()).started).not.toContain(next);
  });
});

describe('the starts an older Walnut queued', () => {
  it('start for real once there is room, highest priority first', async () => {
    const { parent, sid } = await worker('Lead with old entries')
    const [plain, urgent] = await children(parent.id, ['TODO', 'TODO'])
    await updateTaskRaw(urgent, { priority: 'immediate' as never })
    for (const id of [plain, urgent]) await oldEntry(id, parent.id, sid)
    expect(taskExecution(await getTask(plain) as never)).toMatchObject({ state: 'queued' })
    mac(false)
    const out = await drainStartQueue()
    expect(out.started).toEqual([urgent, plain])
    for (const id of [urgent, plain]) {
      const t = await getTask(id)
      expect(t.start_queue ?? undefined).toBeUndefined()
      expect(t.last_start?.state).toBe('started')
    }
  })

  it('fail loudly on a full host: the entry goes, the failure is on the task, and the asker is told now', async () => {
    const { parent, sid } = await worker('Lead whose old entry cannot start')
    const [stuck] = await children(parent.id, ['TODO'])
    await oldEntry(stuck, parent.id, sid)
    const out = await drainStartQueue()
    expect(out.failed).toEqual([stuck])
    const after = await getTask(stuck)
    expect(after.start_queue ?? undefined).toBeUndefined()
    expect(taskExecution(after as never)).toMatchObject({ state: 'error', error: expect.stringMatching(/did not start: this Mac has no room/i) })
    const told = toldTo(sid)
    expect(told).toContain(`(${stuck}), which you started and Walnut had queued since`)
    expect(told).toContain('This older queued start was tried once and failed')
    expect(spawned).not.toContain(stuck)
  })

  it("one that quotes the user's words starts at once on a full host", async () => {
    const { parent, sid } = await worker('Lead with an old user-asked entry')
    const [asked] = await children(parent.id, ['TODO'])
    await oldEntry(asked, parent.id, sid, { userRequest: 'please start this one now, I am waiting' })
    expect((await drainStartQueue()).started).toEqual([asked])
  })

  it('drops a COMPLETE task, one whose asker finished, and holds a team-stopped team until it resumes', async () => {
    const { parent, sid } = await worker('Lead with a stopped team')
    const [done, held] = await children(parent.id, ['TODO', 'TODO'])
    for (const id of [done, held]) await oldEntry(id, parent.id, sid)
    await updateTaskRaw(done, { phase: 'COMPLETE' as never })
    await updateTaskRaw(parent.id, { team_stop: { at: new Date().toISOString(), by: 'human', when: 'now', members: [] } as never })
    mac(false)
    const whileStopped = await drainStartQueue()
    expect(whileStopped.dropped).toContain(done)
    expect(whileStopped.held).toEqual([held])
    expect(spawned).not.toContain(held)
    await updateTaskRaw(parent.id, { team_stop: null as never })
    expect((await drainStartQueue()).started).toEqual([held])

    const { parent: finished, sid: finishedSid } = await worker('Lead that finished')
    const [orphan] = await children(finished.id, ['TODO'])
    await oldEntry(orphan, finished.id, finishedSid)
    await updateTaskRaw(finished.id, { phase: 'COMPLETE' as never })
    expect((await drainStartQueue()).dropped).toContain(orphan)
    expect(spawned).not.toContain(orphan)
  })

  /** The words each message put into this task's sessions, however it was sent. */
  async function wordsIn(sid: string, words: string): Promise<number> {
    const { getStore } = await import('../../../src/core/session-queue-store.js')
    return ((await getStore()).queues[sid] ?? []).filter((r) => r.message.includes(words)).length
  }

  it('a task that got a session another way: the queued words go into that session, once, and no start is made', async () => {
    const { parent, sid } = await worker('Lead overtaken by a start')
    const [asked, fired] = await children(parent.id, ['TODO', 'TODO'])
    await oldEntry(asked, parent.id, sid)
    await queuedFire(fired, await routine('Pier watch'), 'the pier alarm rang')
    const [askedSid, firedSid] = [await usedSession(asked), await usedSession(fired)]
    mac(false)
    const out = await drainStartQueue()
    expect(out.dropped.sort()).toEqual([asked, fired].sort())
    await drainStartQueue()
    expect(await wordsIn(askedSid, `queued ${asked}`)).toBe(1)
    expect(await wordsIn(firedSid, 'the pier alarm rang')).toBe(1)
    for (const id of [asked, fired]) {
      expect(spawned).not.toContain(id)
      expect((await getTask(id)).start_queue ?? undefined).toBeUndefined()
    }
  })

  it('a start that waits for its workspace keeps its words: the queued one waits for its session, and then only adds its own', async () => {
    const { parent, sid } = await worker('Lead beside a person')
    const [prepared, own] = await children(parent.id, ['TODO', 'TODO'])
    for (const id of [prepared, own]) await oldEntry(id, parent.id, sid)
    const making = (message: string) => ({ workspace: { provider: 'git-worktree', state: 'creating', pending_start: { via: 'task-start', message, at: new Date().toISOString() } } }) as never
    await updateTaskRaw(prepared, making('what the person asked'))
    await updateTaskRaw(own, making(`queued ${own}`))
    mac(false)
    const out = await drainStartQueue()
    expect(out.held).toContain(prepared)
    expect((await getTask(prepared)).workspace?.pending_start?.message).toBe('what the person asked')
    // The queued start itself is what waits for its workspace: its entry is over.
    expect(out.dropped).toContain(own)
    expect((await getTask(own)).start_queue ?? undefined).toBeUndefined()
    await updateTaskRaw(prepared, (cur) => ({ workspace: { ...cur.workspace!, state: 'ready', pending_start: undefined } }) as never)
    const s = await usedSession(prepared)
    expect((await drainStartQueue()).dropped).toContain(prepared)
    expect(await wordsIn(s, `queued ${prepared}`)).toBe(1)
    for (const id of [prepared, own]) expect(spawned).not.toContain(id)
  })

  it('a start cancelled while an earlier one of the pass was starting says nothing any more', async () => {
    const { parent, sid } = await worker('Lead of a slow pass')
    const [slow, cancelled] = await children(parent.id, ['TODO', 'TODO'])
    await oldEntry(slow, parent.id, sid)
    await oldEntry(cancelled, parent.id, sid)
    await updateTaskRaw(slow, { priority: 'immediate' } as never)
    const s = await usedSession(cancelled)
    mac(false)
    const { cancelQueuedStartByPerson } = await import('../../../src/core/sessions/start-queue.js')
    const real = vi.mocked(sessionRunner.startSession).getMockImplementation()!
    vi.mocked(sessionRunner.startSession).mockImplementationOnce(async (...args) => { await cancelQueuedStartByPerson(cancelled); return real(...args) })
    const out = await drainStartQueue()
    expect(out.started).toContain(slow)
    expect(out.dropped).not.toContain(cancelled)
    expect(await wordsIn(s, `queued ${cancelled}`)).toBe(0)
  })

  it('a trigger switched off, or a stopped team: its queued words are not sent on', async () => {
    const { parent } = await worker('Lead of a quiet team')
    const [off, stopped] = await children(parent.id, ['TODO', 'TODO'])
    const [offJob, onJob] = [await routine('Switched off'), await routine('Team stopped')]
    await queuedFire(off, offJob, 'nobody wants this any more')
    await queuedFire(stopped, onJob, 'for when the team goes on')
    await fetch(api(`/api/routines/${offJob}`), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }) })
    await updateTaskRaw(stopped, { team_stop: { at: new Date().toISOString() } } as never)
    const sids = [await usedSession(off), await usedSession(stopped)]
    mac(false)
    const out = await drainStartQueue()
    expect(out.dropped).toContain(off)
    expect(out.held).toContain(stopped)
    expect(await wordsIn(sids[0]!, 'nobody wants this')).toBe(0)
    expect(await wordsIn(sids[1]!, 'for when the team')).toBe(0)
    await updateTaskRaw(stopped, { team_stop: null as never })
    await drainStartQueue()
    expect(await wordsIn(sids[1]!, 'for when the team')).toBe(1)
  })

  it('the same asker\'s newer start takes the queued one\'s place; another\'s leaves its words to be read', async () => {
    const { queuedStartOvertaken } = await import('../../../src/core/sessions/start-queue.js')
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js')
    const { parent, sid } = await worker('Lead that starts it again')
    const [again, other] = await children(parent.id, ['TODO', 'TODO'])
    const sids: string[] = []
    for (const id of [again, other]) {
      await oldEntry(id, parent.id, sid)
      const s = await sessionFor(id)
      await updateSessionRecord(s, { messageCount: 2 } as never)
      sids.push(s)
    }
    await queuedStartOvertaken(again, { callerSid: sid, message: 'the newer words' })
    await queuedStartOvertaken(other, { message: 'a person pressed Start' })
    expect(await wordsIn(sids[0]!, `queued ${again}`)).toBe(0)
    expect(await wordsIn(sids[1]!, `queued ${other}`)).toBe(1)
    for (const id of [again, other]) expect((await getTask(id)).start_queue ?? undefined).toBeUndefined()
  })

  it('Start now preserves the automation name rather than becoming the clicking person', async () => {
    const { task } = await addTask({ title: 'Queued imported alert', project: 'queue' })
    await updateTaskRaw(task.id, { start_queue: {
      at: new Date().toISOString(), parent_id: task.id, caller_sid: '', source: 'automation:ticket-import',
      params: { message: 'Investigate this ticket.', expectReply: false },
    } } as never)
    expect((await startQueuedNow(task.id))?.started).toBe(true)
    const call = vi.mocked(sessionRunner.startSession).mock.calls.find(([data]) => data.taskId === task.id)![0]
    const { transcriptSentBy } = await import('../../../src/core/sessions/transcript-sent-by.js')
    expect(transcriptSentBy({ role: 'user', text: call.message })).toBe('agent')
    expect(call.message).toContain('automation: ticket-import')
  })

  it("Start now runs one as the user's own on a full host; the user's Cancel says so on the task; a run after a cancel starts nothing", async () => {
    const { parent, sid } = await worker('Lead the user overrides from the page')
    const [now, cancelled] = await children(parent.id, ['TODO', 'TODO'])
    for (const id of [now, cancelled]) await oldEntry(id, parent.id, sid)
    const res = await fetch(api(`/api/v1/tasks/${now}/start-queue/start`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(res.status).toBe(202)
    expect(await res.json()).toMatchObject({ taskId: now })
    expect(spawned).toContain(now)
    expect((await getTask(now)).start_queue ?? undefined).toBeUndefined()
    expect((await fetch(api(`/api/v1/tasks/${now}/start-queue/start`), { method: 'POST' })).status).toBe(404)

    const entry = (await getTask(cancelled)).start_queue!
    const del = await fetch(api(`/api/v1/tasks/${cancelled}/start-queue?by=person`), { method: 'DELETE' })
    expect(await del.json()).toMatchObject({ cleared: true })
    expect(taskExecution(await getTask(cancelled) as never)).toMatchObject({ state: 'error', error: 'The user cancelled this queued start; it did not run.' })
    // A pass that read the entry before the cancel runs it after: nothing starts.
    mac(false)
    const late = await startSessionForTask({ ...entry.params, taskIdPrefix: cancelled, callerSid: sid, source: 'start-queue', queuedAt: entry.at } as never)
      .catch((e: unknown) => e) as Error
    expect(late.name).toBe('QueuedStartGoneError')
    expect(spawned).not.toContain(cancelled)
    expect(slotHoldersOn('__local__')).toEqual([now])
  })

  it('a run that fails for another reason is dropped, with the failure on the task, and gives its slot back', async () => {
    const { parent, sid } = await worker('Lead whose old entry fails')
    const [broken] = await children(parent.id, ['TODO'])
    await oldEntry(broken, parent.id, sid)
    failFor.add(broken)
    mac(false)
    const out = await drainStartQueue()
    expect(out.failed).toEqual([broken])
    const after = await getTask(broken)
    expect(after.start_queue ?? undefined).toBeUndefined()
    expect(after.last_start?.state).toBe('failed')
    expect(taskExecution(after as never).state).toBe('error')
    expect(startsAdmittedOn('__local__')).toBe(0)
  })
})

// A task with no update for a while must send the VP a notification, so that
// the VP checks on it (decided 2026-11-06).
describe('a task asked to start or sent work that shows nothing for 10 minutes tells its asker', () => {
  it('once, waking it; never for a task whose session runs or ran since the ask', async () => {
    const { remindSilent, SILENT_AFTER_MS } = await import('../../../src/core/sessions/session-request-notify.js')
    const { createSessionRequest } = await import('../../../src/core/session-requests.js')
    const { parent, sid } = await worker('Lead that asked and heard nothing')
    const [silent, busy] = await children(parent.id, ['TODO', 'TODO'])
    const ask = await createSessionRequest({ fromSessionId: sid, fromTaskId: parent.id, toTaskId: silent, text: 'Do the silent part.' })
    seq += 1
    const busySid = `33333333-4444-5555-6666-${String(seq).padStart(12, '0')}`
    await createSessionRecord(busySid, busy, 'queue', '/repo/queue', { title: 'Busy child', initialProcessStatus: 'running' })
    await createSessionRequest({ fromSessionId: sid, fromTaskId: parent.id, toTaskId: busy, toSessionId: busySid, text: 'Do the busy part.' })
    // 2026-11-07: idle between turns, but it messaged its lead after the ask: at work, never told silent.
    const [talked] = await children(parent.id, ['TODO'])
    seq += 1
    const talkedSid = `33333333-4444-5555-6666-${String(seq).padStart(12, '0')}`
    await createSessionRecord(talkedSid, talked, 'queue', '/repo/queue', { title: 'Child that wrote back', initialProcessStatus: 'idle' })
    await createSessionRequest({ fromSessionId: sid, fromTaskId: parent.id, toTaskId: talked, toSessionId: talkedSid, text: 'Do the third part.' })
    await createSessionRequest({ fromSessionId: talkedSid, fromTaskId: talked, toSessionId: sid, text: 'Which file holds it?' })

    // Not yet ten minutes: nothing.
    expect(await remindSilent(Date.now() + SILENT_AFTER_MS - 60_000)).toBe(0)
    const later = Date.now() + SILENT_AFTER_MS + 60_000
    expect(await remindSilent(later)).toBe(1)
    const told = toldTo(sid)
    expect(told).toContain(`(${silent}) has shown nothing for 11 minutes since you asked (${ask.id}): no session of it ever started.`)
    expect(told).not.toContain(busy)
    expect(told).not.toContain(talked)
    // Only once.
    expect(await remindSilent(later + 60_000)).toBe(0)
  })
})
