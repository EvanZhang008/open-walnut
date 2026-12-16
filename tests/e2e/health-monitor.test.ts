/**
 * The health monitor through a real server (src/core/health-monitor/, routes
 * src/web/routes/health-monitor-v1.ts): it starts with the server, lists every
 * built-in alarm, takes no action on a test server, and a person's or an agent's
 * change is validated, recorded with who made it, and kept. Then a real fix task:
 * a monitor on the real task store and the real openFixTask files ONE task in the
 * Walnut project for an alarm, with the evidence as its description. The fix-task
 * switch writes the person's config; a task named as an alarm's owner is resolved
 * and kept; telling a task finds what it can reach; Main's Brief read carries health.
 * Only the Claude CLI is mocked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-health-monitor'))

/** While `on`, a message into a session is recorded and not delivered (no CLI resumes in this file). */
const fakeSend = vi.hoisted(() => ({ on: false, sent: [] as Array<{ sid: string; text: string; source?: string }> }))
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return {
    ...real,
    sendMessageToSession: ((sid: string, text: string, opts?: { source?: string }, ...rest: unknown[]) => {
      if (!fakeSend.on) return (real.sendMessageToSession as (...a: unknown[]) => unknown)(sid, text, opts, ...rest)
      fakeSend.sent.push({ sid, text, source: opts?.source })
      return Promise.resolve({ id: `qm-fake-${fakeSend.sent.length}` })
    }) as typeof real.sendMessageToSession,
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { BUILTIN_ALARMS } from '../../src/core/health-monitor/alarms.js'
import { runningHealthMonitor } from '../../src/core/health-monitor/index.js'
import { MinuteCollector } from '../../src/core/health-monitor/collect.js'
import { HealthMonitor } from '../../src/core/health-monitor/engine.js'
import { HealthStore } from '../../src/core/health-monitor/store.js'
import { openFixTask, isTaskOpen, reopenFixTask, taskState, tellLead, FIX_PROJECT } from '../../src/core/health-monitor/fix-task.js'
import { executeOp } from '../../src/ops/index.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { addTask, completeTask, getTask, updateTask } from '../../src/core/task-manager.js'
import { applySessionPhase } from '../../src/core/phase.js'
import { tellTask } from '../../src/core/health-monitor/fix-task.js'
import { getConfig } from '../../src/core/config-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { getQueue } from '../../src/core/session-message-queue.js'

let base = ''

async function waitRunning(): Promise<void> {
  for (let i = 0; i < 100 && !runningHealthMonitor(); i++) await new Promise((r) => setTimeout(r, 50))
  expect(runningHealthMonitor()).toBeTruthy()
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await waitRunning()
})

afterAll(async () => {
  await stopServer()
})

describe('health monitor API', () => {
  it('lists every built-in alarm before its first minute (No data), and says actions are off on a test server', async () => {
    const before = await (await fetch(`${base}/api/v1/health-monitor`)).json()
    for (const d of BUILTIN_ALARMS) if (!d.metric.includes('=*')) expect(before.alarms.map((a: { id: string }) => a.id)).toContain(d.id)
    expect((await fetch(`${base}/api/v1/health-monitor/alarms/disk.free`)).status).toBe(200)
    await runningHealthMonitor()!.tick()
    const res = await fetch(`${base}/api/v1/health-monitor`)
    expect(res.status).toBe(200)
    const view = await res.json()
    expect(view.actions).toBe(false)
    const ids = view.alarms.map((a: { id: string }) => a.id)
    for (const d of BUILTIN_ALARMS) if (!d.metric.includes('=*')) expect(ids).toContain(d.id)
    const disk = view.alarms.find((a: { id: string }) => a.id === 'disk.free')
    expect(disk.condition).toContain('30')
    expect(disk.spark).toHaveLength(96)
    expect(view.counts.ALARM + view.counts.OK + view.counts.INSUFFICIENT_DATA).toBe(view.alarms.length)
  })

  it('one alarm in full, and a 404 for an unknown one', async () => {
    const one = await (await fetch(`${base}/api/v1/health-monitor/alarms/disk.free`)).json()
    expect(one.id).toBe('disk.free')
    expect(Array.isArray(one.history)).toBe(true)
    expect(one.series.length).toBeGreaterThan(0)
    expect((await fetch(`${base}/api/v1/health-monitor/alarms/nope`)).status).toBe(404)
    expect((await fetch(`${base}/api/v1/health-monitor?alarm=disk.free`)).status).toBe(200)
  })

  it('a change is validated, records who made it, and is kept across a restart of the monitor', async () => {
    const bad = await fetch(`${base}/api/v1/health-monitor/alarms/disk.free`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ muted_for: 'forever' }),
    })
    expect(bad.status).toBe(400)
    const res = await fetch(`${base}/api/v1/health-monitor/alarms/disk.free`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threshold: 12, muted_for: '2h' }),
    })
    expect(res.status).toBe(200)
    const out = await res.json()
    expect(out.override).toMatchObject({ threshold: 12, by: 'human' })
    expect(out.override.mutedUntil).toBeGreaterThan(Date.now() + 3_500_000)
    const view = await (await fetch(`${base}/api/v1/health-monitor`)).json()
    const disk = view.alarms.find((a: { id: string }) => a.id === 'disk.free')
    expect(disk.condition).toContain('12')
    expect(disk.held).toBe(true)
    await runningHealthMonitor()!.flushed()
    const state = JSON.parse(await fs.readFile(path.join(WALNUT_HOME, 'local', 'health-monitor', 'state.json'), 'utf-8'))
    expect(state.overrides['disk.free'].threshold).toBe(12)
    // back to the default
    const reset = await fetch(`${base}/api/v1/health-monitor/alarms/disk.free`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threshold: null, muted_until: null }),
    })
    expect((await reset.json()).override).toBeNull()
  })

  it('the ops read and change it the same way', async () => {
    const read = await executeOp('health_monitor', {}, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' }) as { ok: boolean; result: Record<string, unknown> }
    expect(read.ok).toBe(true)
    expect(String(read.result.outcome)).toMatch(/alarm/)
    const set = await executeOp('health_alarm_set', { id: 'process.fd', enabled: false }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' }) as { ok: boolean; result: Record<string, unknown> }
    expect(set.ok).toBe(true)
    expect(runningHealthMonitor()!.overrides['process.fd']).toMatchObject({ enabled: false })
  })
})

describe('what an alarm does, and who owns it', () => {
  it('the fix-task switch is checked, written to config.yaml and read back by the page', async () => {
    const put = (body: unknown) => fetch(`${base}/api/v1/health-monitor/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await put({ fix_tasks: 'always' })).status).toBe(400)
    const res = await put({ fix_tasks: 'start' })
    expect(res.status).toBe(200)
    expect((await res.json()).fixTasks).toBe('start')
    expect((await getConfig()).health_monitor?.fix_tasks).toBe('start')
    expect((await (await fetch(`${base}/api/v1/health-monitor`)).json()).fixTasks).toBe('start')
    const op = await executeOp('health_monitor_settings', { fix_tasks: 'record' }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' }) as { ok: boolean }
    expect(op.ok).toBe(true)
    expect((await getConfig()).health_monitor?.fix_tasks).toBe('record')
  })

  it('an owner task is named by id or prefix, kept, and cleared with null; an unknown one is refused', async () => {
    const { task } = await addTask({ title: 'Mac disk owner', project: 'Walnut' })
    const patch = (body: unknown) => fetch(`${base}/api/v1/health-monitor/alarms/disk.free`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await patch({ owner_task: 'zzzzzzzz-none' })).status).toBe(404)
    const res = await patch({ owner_task: task.id.slice(0, 8) })
    expect(res.status).toBe(200)
    expect((await res.json()).override).toMatchObject({ ownerTask: task.id, by: 'human' })
    expect(runningHealthMonitor()!.overrides['disk.free'].ownerTask).toBe(task.id)
    expect((await (await patch({ owner_task: null })).json()).override).toBeNull()
  })

  it('telling a task reaches only what it can: a closed task, a task with no session (and none started)', async () => {
    const { task } = await addTask({ title: 'Quiet fix task', project: 'Walnut' })
    expect(await tellTask({ taskId: task.id, text: 'the alarm rang', start: false })).toMatchObject({ delivered: false, started: false })
    await completeTask(task.id)
    expect((await tellTask({ taskId: task.id, text: 'the alarm rang', start: true })).detail).toBe('the task is closed')
  })

  it('a note without start goes only into a session that is live: a stopped one is never resumed for it', async () => {
    const { task } = await addTask({ title: 'Owner with a session', project: 'Walnut' })
    const sid = 'health-tell-0000-4000-8000-000000000001'
    await createSessionRecord(sid, task.id, 'Walnut', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped' } as never)
    const before = (await getQueue(sid)).length
    expect(await tellTask({ taskId: task.id, text: 'the alarm is back to OK', start: false })).toMatchObject({ delivered: false, started: false })
    expect((await getQueue(sid)).length).toBe(before)
  })

  it('a finished fix task is reopened for its alarm coming back: the note on it, its session back in its slot and told', async () => {
    const { task } = await addTask({ title: 'Fix: Host calls wait for a free place (devbox)', project: 'Walnut' })
    const sid = 'health-reopen-0000-4000-8000-000000000002'
    await createSessionRecord(sid, task.id, 'Walnut', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped' } as never)
    await completeTask(task.id)
    expect((await getTask(task.id)).phase).toBe('COMPLETE')
    fakeSend.on = true
    try {
      const r = await reopenFixTask({ taskId: task.id, text: 'Recurred: the alarm "Host calls wait" came back. Reading then: 30. Reading now: 32.', start: true })
      expect(r).toMatchObject({ delivered: true })
      expect(r.detail).toMatch(/^reopened its task /)
      const back = await getTask(task.id)
      expect(back.phase).not.toBe('COMPLETE')
      expect(JSON.stringify(back)).toContain('Reading now: 32')
      expect(fakeSend.sent.map((m) => [m.sid, m.source])).toEqual([[sid, 'health-alarm']])
      expect(fakeSend.sent[0]!.text).toContain('Recurred:')
    } finally {
      fakeSend.on = false
      fakeSend.sent.length = 0
    }
    // a task deleted meanwhile is "gone": the monitor files a new one
    expect(await reopenFixTask({ taskId: 'no-such-task-0000', text: 'x', start: true })).toMatchObject({ gone: true })
  })

  it("an owner task is read as open, closed since its completion, or gone, from the real store", async () => {
    const { task } = await addTask({ title: 'Owns the disk (test)', project: 'Walnut' })
    expect(await taskState(task.id)).toEqual({ state: 'open' })
    const before = Date.now()
    await completeTask(task.id)
    const st = await taskState(task.id)
    expect(st.state).toBe('closed')
    expect(st.state === 'closed' && st.closedAt! >= before - 1000).toBe(true)
    expect(await taskState('no-such-task-0001')).toEqual({ state: 'gone' })
  })

  it("the person's own close is kept on the task and read by the monitor; an agent's close and a reopen clear it; the lead is told", async () => {
    const { task: lead } = await addTask({ title: 'Lead of the disk owner (test)', project: 'Walnut' })
    const { task } = await addTask({ title: 'Owns the disk, closed by the person (test)', project: 'Walnut', parent_task_id: lead.id } as never)
    await completeTask(task.id, { byPerson: true })
    expect((await getTask(task.id)).completed_by_person).toBe(true)
    expect(await taskState(task.id)).toMatchObject({ state: 'closed', byPerson: true })
    await updateTask(task.id, { phase: 'TODO' }, { source: 'agent' })
    expect((await getTask(task.id)).completed_by_person).toBeUndefined()
    await completeTask(task.id, { actorSid: 'agent-session-0001', byPerson: true })
    expect((await getTask(task.id)).completed_by_person).toBeUndefined()
    expect((await taskState(task.id)) as { byPerson?: boolean }).not.toHaveProperty('byPerson')
    // The lead hears it in its own session, never the closed owner.
    const sid = 'health-lead-0000-4000-8000-000000000003'
    await createSessionRecord(sid, lead.id, 'Walnut', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped' } as never)
    fakeSend.on = true
    try {
      // Fix tasks only record: a stopped lead session is not resumed for it (the monitor then cards the person).
      expect(await tellLead({ taskId: task.id, text: 'x', start: false })).toMatchObject({ delivered: false, leadId: lead.id })
      const r = await tellLead({ taskId: task.id, text: 'The alarm "Disk space low" (disk.free) is in ALARM.', start: true })
      expect(r).toMatchObject({ delivered: true, leadId: lead.id })
      expect(fakeSend.sent.map((m) => m.sid)).toEqual([sid])
    } finally {
      fakeSend.on = false
      fakeSend.sent.length = 0
    }
    expect(await tellLead({ taskId: lead.id, text: 'x', start: false })).toMatchObject({ delivered: false, detail: 'its owner task has no lead' })
  })

  it("every way the person closes a task over HTTP marks it his own; a session's close and a session's reopen never keep the mark", async () => {
    const mk = async (title: string) => (await addTask({ title, project: 'Walnut' })).task.id
    const post = (path: string, headers: Record<string, string> = {}, body: unknown = {}) =>
      fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
    const patch = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
    const marked = async (id: string) => (await getTask(id)).completed_by_person === true
    // The web list's checkbox (toggle-complete), the Kanban button (complete), iOS's single tick (PATCH status done), its batch move.
    const a = await mk('Closed by checkbox (test)'); expect((await post(`/api/tasks/${a}/toggle-complete`)).ok).toBe(true); expect(await marked(a)).toBe(true)
    const b = await mk('Closed by button (test)'); expect((await post(`/api/tasks/${b}/complete`)).ok).toBe(true); expect(await marked(b)).toBe(true)
    const c = await mk('Closed by status (test)'); expect((await patch(`/api/tasks/${c}`, { status: 'done' })).ok).toBe(true); expect(await marked(c)).toBe(true)
    const d = await mk('Closed by phase (test)'); expect((await patch(`/api/tasks/${d}`, { phase: 'COMPLETE' })).ok).toBe(true); expect(await marked(d)).toBe(true)
    // A session's own close through the same route: not the person's.
    const e = await mk('Closed by a session (test)')
    expect((await post(`/api/tasks/${e}/toggle-complete`, { 'x-walnut-caller-sid': 'health-caller-0000-4000-8000-000000000004' }, { force: true })).status).toBeLessThan(500)
    expect(await marked(e)).toBe(false)
    // A session's reopen (the raw path) clears the mark with the close.
    await applySessionPhase(a, 'session:input', 'session', { reopenTerminal: true })
    const back = await getTask(a)
    expect(back.phase).not.toBe('COMPLETE')
    expect(back.completed_by_person).toBeFalsy()
  })

  it("Main's Brief read carries Walnut's health beside its lists", async () => {
    const { task: main } = await addTask({ title: 'Main', project: 'Walnut', source: 'local', org_role: 'main' } as never)
    const body = await (await fetch(`${base}/api/v1/tasks/${main.id}/brief`)).json()
    expect(body.health?.line).toMatch(/^Walnut health: /)
    expect(body.rules).toContain('`health`')
    const { task: plain } = await addTask({ title: 'Not an org node', project: 'Walnut' })
    expect((await (await fetch(`${base}/api/v1/tasks/${plain.id}/brief`)).json()).health).toBeUndefined()
  })
})

describe('a fix task on the real task store', () => {
  it('an alarm files ONE task in the Walnut project with its evidence; a later episode reuses it', async () => {
    const dir = path.join(WALNUT_HOME, 'local', 'health-monitor-fix-test')
    let now = Date.parse('2026-11-08T10:00:30Z')
    const collector = new MinuteCollector({
      dataDir: dir,
      statfs: async () => ({ bsize: 1, bavail: 1, bfree: 1, blocks: 2 }),
      fdCount: async () => 10,
      memoryPressure: () => 'normal',
    })
    const m = new HealthMonitor({
      store: new HealthStore(dir), collector, pid: 1, now: () => now, exitTraceFile: null,
      fixMode: async () => 'record', autoFix: async () => ({ ok: true, detail: 'ran' }),
      openFixTask, isTaskOpen, reopenFixTask, tellTask,
    })
    await m.start({ clock: false })
    try {
      collector.setGauge('session.hung', 4)
      for (let i = 0; i < 16; i++) { now += 60_000; await m.tick() }
      const inst = m.alarms['session.hung']
      expect(inst.state).toBe('ALARM')
      expect(inst.fixTaskId).toBeTruthy()
      const task = await getTask(inst.fixTaskId!)
      expect(task.project).toBe(FIX_PROJECT)
      expect(task.title).toBe('Fix: Sessions look hung')
      expect(task.description).toContain('session.hung')
      expect(task.description).toContain('Done means')
      // calm, then hung again: the open task is reused
      collector.setGauge('session.hung', 0)
      for (let i = 0; i < 3; i++) { now += 60_000; await m.tick() }
      expect(m.alarms['session.hung'].state).toBe('OK')
      // again within the hour: one more period's hold (flapping), then the open task is reused
      collector.setGauge('session.hung', 4)
      for (let i = 0; i < 18; i++) { now += 60_000; await m.tick() }
      expect(m.alarms['session.hung'].state).toBe('ALARM')
      expect(m.alarms['session.hung'].fixTaskId).toBe(inst.fixTaskId)
      expect(m.alarms['session.hung'].actions.find((a) => a.kind === 'fix-task')?.detail).toBe('its fix task is still open')
      // its task finished; the alarm clears, then comes back: that task is reopened, told it
      // recurred with both readings, and no second task is filed (one problem, one task)
      await completeTask(inst.fixTaskId!)
      collector.setGauge('session.hung', 0)
      for (let i = 0; i < 70; i++) { now += 60_000; await m.tick() }
      collector.setGauge('session.hung', 6)
      for (let i = 0; i < 16; i++) { now += 60_000; await m.tick() }
      expect(m.alarms['session.hung'].state).toBe('ALARM')
      expect(m.alarms['session.hung'].fixTaskId).toBe(inst.fixTaskId)
      const back = await getTask(inst.fixTaskId!)
      expect(back.phase).toBe('TODO')
      expect(JSON.stringify(back)).toContain('Recurred:')
      expect(JSON.stringify(back)).toMatch(/Reading now \([^)]*\): 6\b/)
      const { listTasks } = await import('../../src/core/task-manager.js')
      expect((await listTasks()).filter((t) => t.title === 'Fix: Sessions look hung')).toHaveLength(1)
    } finally {
      m.stop()
      await m.flushed()
    }
  })
})
