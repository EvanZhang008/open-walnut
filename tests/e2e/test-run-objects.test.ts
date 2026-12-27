/**
 * A test run on the user's own Walnut makes test objects (src/core/test-run.ts), through a REAL
 * server with marking on (`WALNUT_TEST_RUN_MARK=1`; a test server ignores the marker otherwise).
 *
 * 2026-10-27: an Org chart acceptance run made 9 tasks and 6 projects on the live server, which
 * showed on the user's board and Org page while it ran, and its cleanup left 3 session records
 * with no task. Checked here: what a request carrying `x-walnut-test-run` creates is marked
 * (tasks, projects, a subtask filed later, Org VPs and projects), every general list leaves it
 * out while the test run's own reads see it unmarked, Main and a real project's lead are never
 * marked, the CLI's `WALNUT_TEST_RUN` marks too, deleting a test task takes its session records,
 * and the sweep removes idle test objects and nothing else.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server as HttpServer } from 'node:http'
import fs from 'node:fs/promises'

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'

let server: HttpServer
let port: number
const savedMark = process.env.WALNUT_TEST_RUN_MARK

const TEST = { 'x-walnut-test-run': 'e2e-probe' }

async function api(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`http://localhost:${port}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await r.text()
  return { status: r.status, data: text ? JSON.parse(text) : null }
}

const listIds = async (headers: Record<string, string> = {}) =>
  ((await api('GET', '/api/tasks?fields=list', undefined, headers)).data.tasks as Array<{ id: string }>).map((t) => t.id)
const projectNames = async (headers: Record<string, string> = {}) =>
  ((await api('GET', '/api/projects', undefined, headers)).data.projects as Array<{ name: string }>).map((p) => p.name)
const rawTask = async (id: string) => {
  const { getTask } = await import('../../src/core/task-manager.js')
  return getTask(id)
}

beforeAll(async () => {
  process.env.WALNUT_TEST_RUN_MARK = '1'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
}, 90_000)

afterAll(async () => {
  await stopServer()
  if (savedMark === undefined) delete process.env.WALNUT_TEST_RUN_MARK
  else process.env.WALNUT_TEST_RUN_MARK = savedMark
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('test-run objects stay off the board', () => {
  let probe: string
  let child: string
  let real: string

  it('marks a task a test run creates, and the project it names, local and unpinned', async () => {
    const r = await api('POST', '/api/tasks', { title: 'Probe kiwi-anvil', project: 'Probe Room', pinned: true }, TEST)
    expect(r.status).toBe(201)
    probe = r.data.task.id
    const task = await rawTask(probe)
    expect(task).toMatchObject({ plugin_only: '@test-run', source: 'local', project: 'Probe Room' })
    expect(task.pinned).toBeFalsy()
    const { getProjectRecord } = await import('../../src/core/task-manager.js')
    expect((await getProjectRecord('Probe Room'))?.metadata?.test_run).toMatchObject({ label: 'e2e-probe' })
    real = (await api('POST', '/api/tasks', { title: 'Real kiwi-anvil', project: 'Real Room' })).data.task.id
    expect((await rawTask(real)).plugin_only).toBeUndefined()
  })

  it('marks a subtask of a test task, whoever files it', async () => {
    const r = await api('POST', '/api/tasks', { title: 'Probe child', parent_task_id: probe })
    expect(r.status).toBe(201)
    child = r.data.task.id
    expect((await rawTask(child)).plugin_only).toBe('@test-run')
  })

  it('leaves them out of the user\'s lists, the phone\'s and the Org tree', async () => {
    const ids = await listIds()
    expect(ids).toContain(real)
    expect(ids).not.toContain(probe)
    expect(ids).not.toContain(child)
    expect(await projectNames()).toContain('Real Room')
    expect(await projectNames()).not.toContain('Probe Room')
    const v1 = ((await api('GET', '/api/v1/tasks')).data.tasks as Array<{ id: string }>).map((t) => t.id)
    expect(v1).toContain(real)
    expect(v1).not.toContain(probe)
    expect(((await api('GET', '/api/v1/projects')).data.projects as Array<{ name: string }>).map((p) => p.name)).not.toContain('Probe Room')
  })

  it('shows them, unmarked, to the test run itself', async () => {
    const r = await api('GET', '/api/tasks?fields=list', undefined, TEST)
    const row = (r.data.tasks as Array<{ id: string; plugin_only?: string }>).find((t) => t.id === probe)
    expect(row).toBeDefined()
    expect(row!.plugin_only).toBeUndefined()
    expect(await projectNames(TEST)).toContain('Probe Room')
  })

  it('the phone under automation sees them too: its list, its sessions, its feed', async () => {
    // 2026-11-09: the phone app under automation marks its requests (ios-native/Shared/TestRunMark.swift)
    // and must find the test task it drives; a person's phone never sees one.
    const v1 = async (headers: Record<string, string> = {}) =>
      (await api('GET', '/api/v1/tasks', undefined, headers)).data.tasks as Array<{ id: string; plugin_only?: string }>
    const mine = (await v1(TEST)).find((t) => t.id === probe)
    expect(mine).toBeDefined()
    expect(mine!.plugin_only).toBeUndefined()
    expect((await v1()).map((t) => t.id)).not.toContain(probe)
    const st = await import('../../src/core/session-tracker.js')
    await st.createSessionRecord('test-run-phone-sess-01', probe, '', '/tmp', { title: 'probe phone session', initialProcessStatus: 'stopped' })
    const sessionIds = async (headers: Record<string, string> = {}) =>
      ((await api('GET', '/api/v1/sessions', undefined, headers)).data.sessions as Array<{ id?: string; session_id?: string; claudeSessionId?: string }>)
        .map((r) => r.id ?? r.session_id ?? r.claudeSessionId)
    expect(await sessionIds(TEST)).toContain('test-run-phone-sess-01')
    expect(await sessionIds()).not.toContain('test-run-phone-sess-01')

    // The live feed: a snapshot at attach, then frames. Each connection reads its own.
    const feed = (headers: Record<string, string>) => {
      const ctrl = new AbortController()
      let text = ''
      const ready = fetch(`http://localhost:${port}/api/v1/events`, { headers, signal: ctrl.signal }).then(async (res) => {
        const reader = res.body!.getReader()
        void (async () => {
          for (;;) {
            const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }))
            if (done) return
            text += new TextDecoder().decode(value)
          }
        })()
      })
      const frames = () => [...text.matchAll(/event: (\S+)\ndata: (.*)\n/g)].map((m) => ({ event: m[1], data: JSON.parse(m[2]) }))
      return { ready, frames, close: () => ctrl.abort() }
    }
    const person = feed({})
    const phone = feed(TEST)
    await Promise.all([person.ready, phone.ready])
    const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)) }
    const snapshotOf = (f: typeof person) => f.frames().find((x) => x.event === 'snapshot')?.data as { tasks: Array<{ id: string }>; sessions: Array<Record<string, unknown>> } | undefined
    await until(() => !!snapshotOf(person) && !!snapshotOf(phone))
    expect(snapshotOf(phone)!.tasks.map((t) => t.id)).toContain(probe)
    expect(snapshotOf(person)!.tasks.map((t) => t.id)).not.toContain(probe)
    expect(JSON.stringify(snapshotOf(phone)!.sessions)).toContain('test-run-phone-sess-01')
    expect(JSON.stringify(snapshotOf(person)!.sessions)).not.toContain('test-run-phone-sess-01')

    expect((await api('PATCH', `/api/tasks/${probe}`, { description: 'probe moved' }, TEST)).status).toBe(200)
    expect((await api('PATCH', `/api/tasks/${real}`, { description: 'real moved' })).status).toBe(200)
    const about = (f: typeof person, id: string) => f.frames().filter((x) => (x.data as { id?: string })?.id === id).map((x) => x.event)
    await until(() => about(phone, probe).length > 0 && about(person, probe).length > 0 && about(person, real).length > 0 && about(phone, real).length > 0)
    expect(about(phone, probe)).toEqual(expect.arrayContaining(['task-upsert']))
    expect(about(phone, probe)).not.toContain('task-delete')
    const upsert = phone.frames().find((x) => x.event === 'task-upsert' && (x.data as { id?: string }).id === probe)!.data as { plugin_only?: string }
    expect(upsert.plugin_only).toBeUndefined()
    expect(about(person, probe)).toEqual(['task-delete'])
    expect(about(person, real)).toContain('task-upsert')
    expect(about(phone, real)).toContain('task-upsert')
    person.close(); phone.close()
    await st.deleteSessionRecords(new Set(['test-run-phone-sess-01']), 'test')
  })

  it('makes Org VPs and projects test objects, never Main or a real project\'s lead', async () => {
    const vp = await api('POST', '/api/v1/org/vps', { name: 'Probe VP' }, TEST)
    expect(vp.status).toBe(201)
    expect((await rawTask(vp.data.task.id)).plugin_only).toBe('@test-run')
    const proj = await api('POST', '/api/v1/org/projects', { name: 'Probe Org Room' }, TEST)
    expect(proj.status).toBe(201)
    expect((await rawTask(proj.data.task.id)).plugin_only).toBe('@test-run')
    expect(await projectNames()).not.toContain('Probe Org Room')
    // A VP named "Probe VP" gets the home project "Probe".
    expect(await projectNames()).not.toContain('Probe')
    // A real project's lead, made on its first contact from a test window, is a real lead.
    const lead = await api('POST', '/api/v1/org/projects', { name: 'Real Org Room' })
    expect((await rawTask(lead.data.task.id)).plugin_only).toBeUndefined()
    const main = await api('POST', '/api/v1/org/main', undefined, TEST)
    expect(main.status).toBeLessThan(300)
    const { listTasks } = await import('../../src/core/task-manager.js')
    const mainTask = (await listTasks()).find((t) => t.org_role === 'main')
    expect(mainTask?.plugin_only).toBeUndefined()
    const tree = (await api('GET', '/api/v1/org')).data.tree
    const names = (tree.projects as Array<{ project: string }>).map((p) => p.project)
    expect(names).toContain('Real Org Room')
    expect(names).not.toContain('Probe Org Room')
  })

  it('a test project real work moves into becomes the user\'s project for good', async () => {
    const made = await api('POST', '/api/tasks', { title: 'Probe in shared', project: 'Probe Shared' }, TEST)
    expect(await projectNames()).not.toContain('Probe Shared')
    const r = await api('POST', '/api/tasks', { title: 'Real in shared', project: 'Probe Shared' })
    expect((await rawTask(r.data.task.id)).plugin_only).toBeUndefined()
    const { getProjectRecord } = await import('../../src/core/task-manager.js')
    expect((await getProjectRecord('Probe Shared'))?.metadata?.test_run).toBeUndefined()
    expect(await projectNames()).toContain('Probe Shared')
    // It stays real after the real work leaves.
    expect((await api('DELETE', `/api/tasks/${r.data.task.id}`)).status).toBeLessThan(300)
    expect(await projectNames()).toContain('Probe Shared')
    expect((await api('DELETE', `/api/tasks/${made.data.task.id}`)).status).toBeLessThan(300)
  })

  it('a person\'s contact never reuses a hidden test lead', async () => {
    const vp = await api('POST', '/api/v1/org/projects', { name: 'Probe Lead Room' }, TEST)
    const testLead = vp.data.task.id
    const { ensureProjectLead } = await import('../../src/core/org/org-store.js')
    const lead = await ensureProjectLead('Probe Lead Room')
    expect(lead.id).not.toBe(testLead)
    expect((await rawTask(lead.id)).plugin_only).toBeUndefined()
    // The real lead made the project real; the test lead goes with the sweep.
    expect(await projectNames()).toContain('Probe Lead Room')
  })

  // 2026-12-27: a voice test rig's 1,324 clips were read by the engine the person talks through.
  it('a test run is refused the speech engine and the recorder; a read, and anyone else, goes on', async () => {
    const clip = { audio: 'AAAA', format: 'wav' }
    for (const route of ['/api/stt/draft', '/api/stt/warmup', '/api/audio/start']) {
      const r = await api('POST', route, clip, TEST)
      expect([r.status, r.data?.code], route).toEqual([409, 'test_run'])
    }
    for (const route of ['/api/v1/stt/draft', '/api/v1/stt/transcribe', '/api/v1/stt/recordings/none/transcribe']) {
      const r = await api('POST', route, clip, TEST)
      expect([r.status, r.data?.error?.code], route).toEqual([409, 'test_run'])
    }
    expect((await api('GET', '/api/stt/status', undefined, TEST)).status).toBe(200)
    // The same request with no mark reaches the route (which has no engine here, or finds the clip bad): never this refusal.
    const own = await api('POST', '/api/v1/stt/draft', clip)
    expect(own.data?.error?.code).not.toBe('test_run')
    expect(own.status).not.toBe(409)
  })

  it('the CLI marks its writes with WALNUT_TEST_RUN', async () => {
    const { executeOp } = await import('../../src/ops/executor.js')
    process.env.WALNUT_TEST_RUN = 'cli-probe'
    try {
      const out = await executeOp('task_create', { title: 'CLI probe', project: 'Real Room', record_only: true },
        { apiBase: `http://localhost:${port}/api/v1`, origin: '__local__', callerMode: 'human' })
      expect(out.ok).toBe(true)
      const { listTasks } = await import('../../src/core/task-manager.js')
      const made = (await listTasks()).find((t) => t.title === 'CLI probe')
      expect(made?.plugin_only).toBe('@test-run')
    } finally {
      delete process.env.WALNUT_TEST_RUN
    }
  })

  it('deleting a test task removes its session records; a real task\'s are only unlinked', async () => {
    const st = await import('../../src/core/session-tracker.js')
    const r = await api('POST', '/api/tasks', { title: 'Probe with session' }, TEST)
    const withSession = r.data.task.id
    await st.createSessionRecord('test-run-sess-000001', withSession, '', '/tmp', { title: 'probe session', initialProcessStatus: 'stopped' })
    await st.createSessionRecord('real-run-sess-000001', real, 'Real Room', '/tmp', { title: 'real session', initialProcessStatus: 'stopped' })
    expect((await api('DELETE', `/api/tasks/${withSession}`)).status).toBeLessThan(300)
    expect(await st.getSessionByClaudeId('test-run-sess-000001')).toBeFalsy()
    const realCopy = (await api('POST', '/api/tasks', { title: 'Real to delete' })).data.task.id
    await st.createSessionRecord('real-run-sess-000002', realCopy, '', '/tmp', { title: 'real session 2', initialProcessStatus: 'stopped' })
    expect((await api('DELETE', `/api/tasks/${realCopy}`)).status).toBeLessThan(300)
    expect(await st.getSessionByClaudeId('real-run-sess-000002')).toBeTruthy()
    // A session older than the test task (an existing one a test linked to it) is only unlinked.
    await st.createSessionRecord('older-sess-00000001', 'nobody-yet', '', '/tmp', { title: 'older', initialProcessStatus: 'stopped' })
    await new Promise((r) => setTimeout(r, 15))
    const linked = (await api('POST', '/api/tasks', { title: 'Probe linking an old session' }, TEST)).data.task.id
    await st.updateSessionRecord('older-sess-00000001', { taskId: linked })
    expect((await api('DELETE', `/api/tasks/${linked}`)).status).toBeLessThan(300)
    expect(await st.getSessionByClaudeId('older-sess-00000001')).toBeTruthy()
  })

  it('the sweep removes idle test objects with their sessions, and nothing else', async () => {
    const st = await import('../../src/core/session-tracker.js')
    await st.createSessionRecord('test-run-sess-000002', probe, 'Probe Room', '/tmp', { title: 'probe 2', initialProcessStatus: 'stopped' })
    const { sweepTestRunsOnce } = await import('../../src/core/test-run-sweep.js')
    // Fresh: nothing goes.
    expect(await sweepTestRunsOnce(Date.now(), 6 * 3_600_000)).toEqual({ tasks: [], projects: [] })
    const later = Date.now() + 7 * 3_600_000
    const swept = await sweepTestRunsOnce(later, 6 * 3_600_000)
    expect(swept.tasks).toEqual(expect.arrayContaining([probe, child]))
    expect(swept.projects).toEqual(expect.arrayContaining(['Probe Room', 'Probe Org Room', 'Probe']))
    expect(swept.projects).not.toContain('Probe Shared')
    expect(swept.projects).not.toContain('Probe Lead Room')
    const { listTasks, getProjectRecord } = await import('../../src/core/task-manager.js')
    const left = await listTasks()
    expect(left.filter((t) => t.plugin_only === '@test-run')).toEqual([])
    expect(left.map((t) => t.id)).toContain(real)
    expect(left.some((t) => t.org_role === 'main')).toBe(true)
    expect(await getProjectRecord('Probe Room')).toBeNull()
    expect(await getProjectRecord('Real Room')).not.toBeNull()
    expect(await st.getSessionByClaudeId('test-run-sess-000002')).toBeFalsy()
    expect(await st.getSessionByClaudeId('real-run-sess-000001')).toBeTruthy()
    // A project name a test run used is free for real work afterwards (no tombstone).
    const again = await api('POST', '/api/tasks', { title: 'Real now', project: 'Probe Room' })
    expect(again.data.task.project).toBe('Probe Room')
  })
})
