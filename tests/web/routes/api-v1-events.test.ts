/**
 * GET /api/v1/events — the mobile live feed (SSE) on the PRIMARY box. Real
 * startServer({ port: 0, dev: true }) so the module-level bus subscription is
 * wired exactly as in production. Covers: the per-connection snapshot frame,
 * bus session:status-changed → session-upsert, task create/update/delete →
 * task-upsert/task-delete, multi-subscriber fan-out, that emits after a
 * disconnect don't blow up the feed, and that a hidden task is told gone once.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-apiv1-events'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { createSessionRecord, getSessionByClaudeId, emitSessionStatusChanged } from '../../../src/core/session-tracker.js'
import { settleUserStatusSync } from '../../../src/core/user-status-sync.js'
import { getTask } from '../../../src/core/task-manager.js'
import { FEED_INTEREST } from '../../../src/web/routes/events-v1.js'
import type { Task } from '../../../src/core/types.js'

let server: HttpServer
let port: number

function apiUrl(path: string): string {
  return `http://localhost:${port}${path}`
}

// ── Minimal SSE client over fetch (same shape as api-v1-session-talk.test.ts) ──

interface SseEvt { id?: number; event: string; data: Record<string, unknown> }

interface SseConn {
  events: SseEvt[]
  waitFor: (pred: (e: SseEvt) => boolean, timeoutMs?: number) => Promise<SseEvt>
  close: () => void
}

async function connectSse(url: string, headers: Record<string, string> = {}): Promise<SseConn> {
  const controller = new AbortController()
  const res = await fetch(url, { signal: controller.signal, headers })
  if (res.status !== 200 || !res.body) {
    controller.abort()
    throw new Error(`SSE connect failed: ${res.status}`)
  }
  const events: SseEvt[] = []
  const waiters: Array<{ pred: (e: SseEvt) => boolean; resolve: (e: SseEvt) => void }> = []
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let sep: number
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, sep)
          buffer = buffer.slice(sep + 2)
          let id: number | undefined
          let event = ''
          let data = ''
          for (const line of frame.split('\n')) {
            if (line.startsWith(':')) continue
            if (line.startsWith('id: ')) id = Number(line.slice(4))
            else if (line.startsWith('event: ')) event = line.slice(7)
            else if (line.startsWith('data: ')) data = line.slice(6)
          }
          if (!event) continue
          const evt: SseEvt = { id, event, data: data ? JSON.parse(data) : {} }
          events.push(evt)
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].pred(evt)) {
              waiters[i].resolve(evt)
              waiters.splice(i, 1)
            }
          }
        }
      }
    } catch { /* aborted */ }
  })()

  return {
    events,
    waitFor: (pred, timeoutMs = 10_000) => {
      const existing = events.find(pred)
      if (existing) return Promise.resolve(existing)
      return new Promise<SseEvt>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SSE waitFor timed out')), timeoutMs)
        waiters.push({ pred, resolve: (e) => { clearTimeout(timer); resolve(e) } })
      })
    },
    close: () => controller.abort(),
  }
}

async function createTask(body: Record<string, unknown>): Promise<{ id: string }> {
  const res = await fetch(apiUrl('/api/v1/tasks'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  expect(res.status).toBe(201)
  const { task } = await res.json() as { task: { id: string } }
  return task
}

const SID = 'events-feed-session-01'

const savedMark = process.env.WALNUT_TEST_RUN_MARK

beforeAll(async () => {
  // A test server ignores the test-run header unless marking is on at boot (src/core/test-run.ts):
  // the told-once block below opens a test run's own stream. Requests without the header are untouched.
  process.env.WALNUT_TEST_RUN_MARK = '1'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
  await createSessionRecord(SID, 'task-events-1', 'events-proj', '/tmp', { title: 'events feed test' })
}, 30_000)

afterAll(async () => {
  await stopServer()
  if (savedMark === undefined) delete process.env.WALNUT_TEST_RUN_MARK
  else process.env.WALNUT_TEST_RUN_MARK = savedMark
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('GET /api/v1/events', () => {
  it('sends one snapshot frame on attach with projection-shaped rows', async () => {
    const seeded = await createTask({ title: 'Snapshot seed task' })
    const sse = await connectSse(apiUrl('/api/v1/events'))
    try {
      const snap = await sse.waitFor((e) => e.event === 'snapshot')
      // Snapshot is a per-connection frame — no SSE id, never in replay.
      expect(snap.id).toBeUndefined()
      const sessions = snap.data.sessions as Array<{ id: string; process_status: string }>
      const tasks = snap.data.tasks as Array<{ id: string; title: string; status: string; phase: string }>
      expect(Array.isArray(sessions)).toBe(true)
      expect(Array.isArray(tasks)).toBe(true)
      expect(sessions.some((s) => s.id === SID)).toBe(true)
      const row = tasks.find((t) => t.id === seeded.id)
      expect(row).toBeDefined()
      expect(row!.title).toBe('Snapshot seed task')
      expect(row!.status).toBe('todo')
      expect(row!.phase).toBe('TODO')
    } finally {
      sse.close()
    }
  })

  it('session:status-changed → session-upsert with the authoritative projected row', async () => {
    const sse = await connectSse(apiUrl('/api/v1/events'))
    try {
      await sse.waitFor((e) => e.event === 'snapshot')
      const record = await getSessionByClaudeId(SID)
      expect(record).toBeTruthy()
      emitSessionStatusChanged(record!, {}, ['*'], { source: 'test' })
      const evt = await sse.waitFor((e) => e.event === 'session-upsert' && e.data.id === SID)
      // projectSession() shape — field names match GET /api/v1/sessions rows.
      expect(evt.data.process_status).toBeDefined()
      expect(evt.data.title).toBe('events feed test')
      expect(typeof evt.data.last_active_at).toBe('string')
      expect(typeof evt.data.message_count).toBe('number')
    } finally {
      sse.close()
    }
  })

  it('a node\'s Threads change, an inbox change and a focus change reach the phone as refetch frames', async () => {
    const sse = await connectSse(apiUrl('/api/v1/events'))
    try {
      await sse.waitFor((e) => e.event === 'snapshot')
      bus.emit('org-threads:changed', { taskId: 'node-1' }, ['*'], { source: 'org-threads' })
      const threads = await sse.waitFor((e) => e.event === 'threads-changed')
      expect(threads.data).toEqual({ task_id: 'node-1' })
      bus.emit('human-inbox:state', { letterId: 'l1', field: 'read', value: true }, [], { source: 'human-inbox' })
      const inbox = await sse.waitFor((e) => e.event === 'inbox-changed')
      expect(inbox.data).toEqual({})
      // Entering or leaving a focus space (experiment focus_workspace): the phone reads it again.
      bus.emit('focus-space:changed', { active: null }, ['web-ui'], { source: 'focus-spaces' })
      const focus = await sse.waitFor((e) => e.event === 'focus-changed')
      expect(focus.data).toEqual({})
      // A session's saved messages (Save for later) changed: its phone strip reads them again.
      bus.emit('saved-messages:changed', { sessionId: 'sess-1' }, ['web-ui'], { source: 'saved-messages' })
      const saved = await sse.waitFor((e) => e.event === 'saved-changed')
      expect(saved.data).toEqual({ session_id: 'sess-1' })
      // Pictures of a session on another host that did not load may load now (the host is back,
      // one came): the phone asks again for the ones it could not get. The session alone goes out.
      bus.emit(EventNames.PICTURES_MAY_LOAD, { sessionId: 'sess-1', host: 'remotehost' }, ['web-ui'], { source: 'planned-pictures' })
      const pictures = await sse.waitFor((e) => e.event === 'pictures-may-load')
      expect(pictures.data).toEqual({ session_id: 'sess-1' })
    } finally {
      sse.close()
    }
  })

  // review 1206 livebox r1, M1: the live card's queue list is no thread change: the phone gets no frame for it.
  it('the live card\'s queue list (org-threads:queued) reaches no phone: no threads-changed frame', async () => {
    const sse = await connectSse(apiUrl('/api/v1/events'))
    try {
      await sse.waitFor((e) => e.event === 'snapshot')
      const before = sse.events.length
      bus.emit(EventNames.ORG_THREADS_QUEUED, { taskId: 'node-2', queued: { 'th-0a1b2c3d4e5f': { 'sess-1': ['tm-1'] } } }, ['web-ui'], { source: 'org-turn-queued' })
      // A frame the feed does send, after it: once it arrives, the queue list had its chance.
      bus.emit('org-threads:changed', { taskId: 'node-3' }, ['*'], { source: 'org-threads' })
      await sse.waitFor((e) => e.event === 'threads-changed' && e.data.task_id === 'node-3')
      expect(sse.events.slice(before).filter((e) => e.event === 'threads-changed').map((e) => e.data)).toEqual([{ task_id: 'node-3' }])
    } finally {
      sse.close()
    }
  })

  it('task create / update / delete → task-upsert / task-delete', async () => {
    const sse = await connectSse(apiUrl('/api/v1/events'))
    try {
      await sse.waitFor((e) => e.event === 'snapshot')

      // Create through the real API → TASK_CREATED bus emit → task-upsert.
      const task = await createTask({ title: 'Feed lifecycle task' })
      const created = await sse.waitFor((e) => e.event === 'task-upsert' && e.data.id === task.id)
      expect(created.data.title).toBe('Feed lifecycle task')
      expect(created.data.status).toBe('todo')

      // Update through the v1 PATCH → TASK_UPDATED → task-upsert.
      const patch = await fetch(apiUrl(`/api/v1/tasks/${task.id}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'in_progress' }),
      })
      expect(patch.status).toBe(200)
      await sse.waitFor((e) =>
        e.event === 'task-upsert' && e.data.id === task.id && e.data.status === 'in_progress')

      // Delete through the web API → TASK_DELETED → task-delete { id }.
      const del = await fetch(apiUrl(`/api/tasks/${task.id}`), { method: 'DELETE' })
      expect(del.status).toBe(204)
      const deleted = await sse.waitFor((e) => e.event === 'task-delete' && e.data.id === task.id)
      expect(deleted.data).toEqual({ id: task.id })
    } finally {
      sse.close()
    }
  })

  it('fans out to multiple subscribers independently', async () => {
    const sse1 = await connectSse(apiUrl('/api/v1/events'))
    const sse2 = await connectSse(apiUrl('/api/v1/events'))
    try {
      await sse1.waitFor((e) => e.event === 'snapshot')
      await sse2.waitFor((e) => e.event === 'snapshot')
      const task = await createTask({ title: 'Fan-out task' })
      const [a, b] = await Promise.all([
        sse1.waitFor((e) => e.event === 'task-upsert' && e.data.id === task.id),
        sse2.waitFor((e) => e.event === 'task-upsert' && e.data.id === task.id),
      ])
      expect(a.data.title).toBe('Fan-out task')
      expect(b.data.title).toBe('Fan-out task')
    } finally {
      sse1.close()
      sse2.close()
    }
  })

  it('emits after a disconnect are safe, and a new subscriber still works', async () => {
    const sse = await connectSse(apiUrl('/api/v1/events'))
    await sse.waitFor((e) => e.event === 'snapshot')
    sse.close()
    // Give the server a beat to process the close.
    await new Promise((r) => setTimeout(r, 100))

    // This emit lands on a channel with zero live conns — must not throw.
    const task = await createTask({ title: 'Post-disconnect task' })

    // A fresh subscriber attaches fine and sees subsequent events.
    const sse2 = await connectSse(apiUrl('/api/v1/events'))
    try {
      await sse2.waitFor((e) => e.event === 'snapshot')
      const patch = await fetch(apiUrl(`/api/v1/tasks/${task.id}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ priority: 'important' }),
      })
      expect(patch.status).toBe(200)
      await sse2.waitFor((e) =>
        e.event === 'task-upsert' && e.data.id === task.id && e.data.priority === 'important')
    } finally {
      sse2.close()
    }
  })

  it('a new connection gets ONLY the snapshot — no ring replay of older events (P0-2/P0-3)', async () => {
    // Generate history on the shared channel BEFORE connecting: a task that
    // goes through several states, then a session status flap.
    const task = await createTask({ title: 'Replay pollution task' })
    const patch = await fetch(apiUrl(`/api/v1/tasks/${task.id}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'done' }),
    })
    expect(patch.status).toBe(200)
    const record = await getSessionByClaudeId(SID)
    emitSessionStatusChanged(record!, {}, ['*'], { source: 'test' })
    // Let the emits (and the coalesced session-upsert) fully land, and the user statuses the
    // setup moved be written (a debounced pass): either landing later is a new event, not a replay.
    await new Promise((r) => setTimeout(r, 600))
    await settleUserStatusSync()

    // Fresh connection, no Last-Event-ID: pre-fix this replayed up to 512
    // historical frames AFTER the snapshot, regressing it (done → todo).
    const sse = await connectSse(apiUrl('/api/v1/events'))
    try {
      const snap = await sse.waitFor((e) => e.event === 'snapshot')
      const tasks = snap.data.tasks as Array<{ id: string; status: string }>
      expect(tasks.find((t) => t.id === task.id)?.status).toBe('done')
      // Give any (buggy) replay a beat to arrive, then assert: nothing but
      // the snapshot ever landed on this connection.
      await new Promise((r) => setTimeout(r, 400))
      const nonSnapshot = sse.events.filter((e) => e.event !== 'snapshot')
      expect(nonSnapshot).toEqual([])
    } finally {
      sse.close()
    }
  })

  it('coalesces rapid session:status-changed per session; distinct sids stay independent (P1-1)', async () => {
    const OTHER_SID = 'events-feed-session-02'
    await createSessionRecord(OTHER_SID, 'task-events-2', 'events-proj', '/tmp', { title: 'coalesce other' })
    const sse = await connectSse(apiUrl('/api/v1/events'))
    try {
      await sse.waitFor((e) => e.event === 'snapshot')
      const before = sse.events.length
      const record = await getSessionByClaudeId(SID)
      const other = await getSessionByClaudeId(OTHER_SID)
      // 5 rapid flaps on SID + 1 on OTHER_SID, all inside one 250ms window.
      for (let i = 0; i < 5; i++) emitSessionStatusChanged(record!, {}, ['*'], { source: 'test' })
      emitSessionStatusChanged(other!, {}, ['*'], { source: 'test' })
      // Wait out the coalesce window + projection read, then count frames.
      await sse.waitFor((e) => e.event === 'session-upsert' && e.data.id === OTHER_SID)
      await new Promise((r) => setTimeout(r, 600))
      const frames = sse.events.slice(before)
      const forSid = frames.filter((e) => e.event === 'session-upsert' && e.data.id === SID)
      const forOther = frames.filter((e) => e.event === 'session-upsert' && e.data.id === OTHER_SID)
      // 5 flaps → at most 2 frames (window boundary tolerance), never 5.
      expect(forSid.length).toBeGreaterThanOrEqual(1)
      expect(forSid.length).toBeLessThanOrEqual(2)
      // The other sid is not swallowed by SID's window.
      expect(forOther.length).toBeGreaterThanOrEqual(1)
    } finally {
      sse.close()
    }
  })

  it('does NOT re-emit for high-frequency streaming events (interest set)', async () => {
    const sse = await connectSse(apiUrl('/api/v1/events'))
    try {
      await sse.waitFor((e) => e.event === 'snapshot')
      const before = sse.events.length
      // Streaming deltas are outside the feed's interest set — no frames.
      bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: SID, delta: 'x' }, ['*'], { source: 'test' })
      bus.emit(EventNames.SESSION_THINKING_DELTA, { sessionId: SID, delta: 'y' }, ['*'], { source: 'test' })
      await new Promise((r) => setTimeout(r, 300))
      expect(sse.events.length).toBe(before)
    } finally {
      sse.close()
    }
  })
})

/**
 * A connection hears ONCE that a hidden task is gone, until it is shown it again (events-v1.ts fanOut,
 * sse-channels.ts `once` / `clears`): a plugin's own task is hidden from all, a test task from people.
 *
 * 2026-12-17: one PATCH of a test task is two task:updated (the route's, the user-status pass's), so
 * a person's stream got two deletes and tests/e2e/test-run-objects.test.ts (asserting one) went red.
 *
 * Class guard: every task:* event in FEED_INTEREST (a new one is covered the day it joins), sent twice
 * for a hidden task, gives each stream one delete; shown and hidden again, or a stream opened later,
 * is told again; a real deletion is always told (no ghost row); only fanOut writes the channel.
 */
describe('GET /api/v1/events: a stream is told a hidden task is gone once', () => {
  let template: Task
  // Ids no store holds: nothing else on the bus writes these tasks back while the test counts frames.
  let seq = 0
  const taskWith = (fields: Partial<Task>): Task => ({ ...template, id: `told-once-${++seq}`, ...fields })
  const send = (name: string, task: Task) => bus.emit(name, { task }, ['*'], { source: 'told-once-test' })
  const about = (c: SseConn, id: string) => c.events.filter((e) => e.data.id === id).map((e) => e.event)
  const TASK_EVENTS = FEED_INTEREST.filter((n) => n.startsWith('task:') && n !== EventNames.TASK_DELETED)
  /** A shown marker sent after the events reached every stream: each frame they sent is in by then. */
  const settled = async (...conns: SseConn[]) => {
    const marker = taskWith({ title: 'marker' })
    send(EventNames.TASK_UPDATED, marker)
    await Promise.all(conns.map((c) => c.waitFor((e) => e.event === 'task-upsert' && e.data.id === marker.id)))
  }
  const open = async (headers: Record<string, string> = {}) => {
    const c = await connectSse(apiUrl('/api/v1/events'), headers); await c.waitFor((e) => e.event === 'snapshot'); return c
  }
  /** A person's stream and a test run's own (its header makes it see test tasks unmarked). */
  const streams = async () => ({ person: await open(), phone: await open({ 'x-walnut-test-run': 'told-once' }) })

  beforeAll(async () => {
    template = await getTask((await createTask({ title: 'Told-once template' })).id)
  })

  it('a test task: people hear one delete for all its writes, its test run gets every write unmarked', async () => {
    expect(TASK_EVENTS.length).toBeGreaterThan(0)
    const { person, phone } = await streams()
    try {
      const shown = taskWith({ title: 'Probe' })
      send(EventNames.TASK_CREATED, shown)
      await settled(person, phone)
      const hidden = { ...shown, plugin_only: '@test-run' }
      for (const name of TASK_EVENTS) { send(name, hidden); send(name, hidden) }
      await settled(person, phone)
      expect(about(person, shown.id)).toEqual(['task-upsert', 'task-delete'])
      expect(about(phone, shown.id)).toEqual(Array(1 + 2 * TASK_EVENTS.length).fill('task-upsert'))
      expect(phone.events.filter((e) => e.data.id === shown.id && 'plugin_only' in e.data)).toEqual([])

      // Shown to people again, then hidden again: they are told again, once.
      send(EventNames.TASK_UPDATED, shown)
      send(EventNames.TASK_UPDATED, hidden)
      send(EventNames.TASK_UPDATED, hidden)
      await settled(person, phone)
      expect(about(person, shown.id)).toEqual(['task-upsert', 'task-delete', 'task-upsert', 'task-delete'])
    } finally {
      person.close(); phone.close()
    }
  })

  it('a plugin\'s own task: every stream hears one delete, also a test run that had it as a test task', async () => {
    const { person, phone } = await streams()
    try {
      const own = taskWith({ title: 'Imported', plugin_only: 'acme-sync' })
      for (const name of TASK_EVENTS) { send(name, own); send(name, own) }
      await settled(person, phone)
      expect(about(person, own.id)).toEqual(['task-delete'])
      expect(about(phone, own.id)).toEqual(['task-delete'])

      const probe = taskWith({ title: 'Probe', plugin_only: '@test-run' })
      send(EventNames.TASK_UPDATED, probe)
      send(EventNames.TASK_UPDATED, { ...probe, plugin_only: 'acme-sync' })
      send(EventNames.TASK_UPDATED, { ...probe, plugin_only: 'acme-sync' })
      await settled(person, phone)
      expect(about(person, probe.id)).toEqual(['task-delete'])
      expect(about(phone, probe.id)).toEqual(['task-upsert', 'task-delete'])
    } finally {
      person.close(); phone.close()
    }
  })

  it('a stream that opens later is told on the next write; a real deletion is always told', async () => {
    const first = await open()
    let later: SseConn | undefined
    try {
      const own = taskWith({ title: 'Imported', plugin_only: 'acme-sync' })
      send(EventNames.TASK_UPDATED, own)
      await settled(first)
      later = await open()
      send(EventNames.TASK_UPDATED, own)
      await settled(first, later)
      expect([about(first, own.id), about(later, own.id)]).toEqual([['task-delete'], ['task-delete']])

      const shown = taskWith({ title: 'Shown' })
      send(EventNames.TASK_UPDATED, shown)
      await settled(first, later)
      // A deletion's frame goes out at once, a write's after its imports: settled between them.
      bus.emit(EventNames.TASK_DELETED, { id: own.id }, ['*'], { source: 'told-once-test' })
      bus.emit(EventNames.TASK_DELETED, { id: shown.id }, ['*'], { source: 'told-once-test' })
      await settled(first, later)
      expect([about(first, own.id), about(later, own.id)]).toEqual([['task-delete', 'task-delete'], ['task-delete', 'task-delete']])
      expect(about(first, shown.id)).toEqual(['task-upsert', 'task-delete'])
      // The deletion cleared the mark: a hidden write after it is told again.
      send(EventNames.TASK_UPDATED, own)
      await settled(first)
      expect(about(first, own.id)).toEqual(['task-delete', 'task-delete', 'task-delete'])
    } finally {
      first.close(); later?.close()
    }
  })

  it('the feed\'s channel is written only through fanOut', async () => {
    const root = new URL('../../../src/', import.meta.url)
    const feed = await fs.readFile(new URL('web/routes/events-v1.ts', root), 'utf8')
    const writes = [...feed.matchAll(/emitSse\(\s*EVENTS_CHANNEL\b/g)].map((m) => m.index)
    const body = feed.indexOf('function fanOut(')
    expect(writes.length === 1 && writes[0]! > body && writes[0]! < feed.indexOf('\n}\n', body)).toBe(true)
    // No other module names the channel.
    const others: string[] = []
    for (const file of await fs.readdir(root, { recursive: true }) as string[]) {
      if (!file.endsWith('.ts') || file === 'web/routes/events-v1.ts') continue
      if (/['"`]mobile-events['"`]/.test(await fs.readFile(new URL(file, root), 'utf8'))) others.push(file)
    }
    expect(others).toEqual([])
  })
})
