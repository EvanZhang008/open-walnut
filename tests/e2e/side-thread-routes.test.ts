/**
 * E2E tests for the side-thread web routes through a real server
 * (startServer({port:0, dev:true})) — the same shape as side-question-routes.test.ts.
 *
 * SAFETY: after the server boots, the real 'session-runner' subscriber is
 * DISPLACED by a fake registered under the same name (the documented pattern —
 * see personal-ai-lane.test.ts), so a SESSION_START never spawns a `claude` CLI.
 * The fake only writes back the record state a spawn would leave. `terminateSession`
 * and `markExpectedTeardown` are stubbed, so nothing can signal a process.
 *
 * Everything else is real Walnut: routes → manager → fork → session-tracker →
 * side-questions store → task-manager. The model layer is stubbed so promote's
 * background folder/title labeling stays offline and deterministic.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

const mocks = vi.hoisted(() => ({
  terminateSession: vi.fn(async (sessionId: string) => ({ status: 'terminated' as const, sessionId })),
}))

vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-side-threads'))
vi.mock('../../src/core/sessions/session-lifecycle.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  terminateSession: mocks.terminateSession,
}))
// Deterministic, offline model: promote groups the new task with the parent's,
// and a fresh folder asks the model for a name in the background.
vi.mock('../../src/model/model.js', () => ({
  sendMessage: vi.fn(async () => ({
    content: [{ type: 'text', text: 'Reaper Work' }],
    stopReason: 'end_turn',
  })),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { parseHinted } from '../../src/core/hints/hint-format.js'
import { addTask } from '../../src/core/task-manager.js'
import type { SessionStartEvent } from '../../src/core/event-types.js'

let server: HttpServer
let port: number
let started: SessionStartEvent[] = []

const PARENT = '33333333-3333-4333-8333-333333333333'

function apiUrl(p: string): string {
  return `http://localhost:${port}${p}`
}

/** Displaces the real runner: records the spawn, no process. */
function installFakeRunner(): void {
  bus.subscribe('session-runner', (event: BusEvent) => {
    if (event.name !== EventNames.SESSION_START) return
    const data = event.data as SessionStartEvent
    started.push(data)
    if (!data.preassignedSessionId) return
    void updateSessionRecord(data.preassignedSessionId, {
      process_status: 'idle',
      outputFile: `/tmp/streams/${data.preassignedSessionId}.jsonl`,
    }).catch(() => {})
  })
}

async function post(path: string, body?: unknown): Promise<Response> {
  return fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(async () => {
  started = []
  mocks.terminateSession.mockClear()
  installFakeRunner()
  await createSessionRecord(PARENT, '', 'proj', '/repo/walnut', {
    title: 'Fix the FIFO stall',
    cliModel: 'opus[1m]',
    outputFile: '/tmp/streams/parent.jsonl',
  }).catch(() => {})
})

describe('side-thread routes', () => {
  it('answers the standby prewarm immediately without blocking on the spawn', async () => {
    const res = await post(`/api/sessions/${PARENT}/side-threads/standby`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  // The typing-triggered cache warm-up turn was removed in 0fe2c7d8 (a fork is
  // born warm now). The route stays for older clients and must stay a no-op:
  // it answers at once and never sends a turn, with or without a standby.
  it('the retired standby warm route is a no-op: it answers warmup_retired and sends nothing', async () => {
    const warmParent = '77777777-7777-4777-8777-777777777777'
    await createSessionRecord(warmParent, '', 'proj', '/repo/walnut', {
      outputFile: '/tmp/streams/warm.jsonl',
    })
    // Subscribers are keyed by name: a second 'session-runner' would REPLACE the
    // fake runner above, so observe the send as a global listener instead.
    const sends: Array<{ sessionId: string; message: string }> = []
    bus.subscribe('warm-send-observer', (event: BusEvent) => {
      if (event.name !== EventNames.SESSION_SEND) return
      const d = event.data as { sessionId: string; message: string }
      sends.push({ sessionId: d.sessionId, message: d.message })
    }, { global: true, interest: [EventNames.SESSION_SEND] })

    try {
      let res = await post(`/api/sessions/${warmParent}/side-threads/standby/warm`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ warmed: false, reason: 'warmup_retired' })

      // Same answer once the drawer has prewarmed a standby (fire-and-forget spawn).
      await post(`/api/sessions/${warmParent}/side-threads/standby`)
      let standby: SessionStartEvent | undefined
      for (let i = 0; i < 100 && !standby; i++) {
        standby = started.find((s) => s.lane === `side:${warmParent}:standby`)
        if (!standby) await new Promise((r) => setTimeout(r, 20))
      }
      expect(standby?.preassignedSessionId).toBeTruthy()

      res = await post(`/api/sessions/${warmParent}/side-threads/standby/warm`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ warmed: false, reason: 'warmup_retired' })
      expect(sends).toEqual([])
    } finally {
      bus.unsubscribe('warm-send-observer')
    }
  })

  it('400s an empty question', async () => {
    const res = await post(`/api/sessions/${PARENT}/side-threads`, { question: '   ' })
    expect(res.status).toBe(400)
  })

  it('404s a thread on an unknown parent session', async () => {
    const res = await post('/api/sessions/44444444-4444-4444-8444-444444444444/side-threads', {
      question: 'hi',
    })
    expect(res.status).toBe(404)
  })

  it('creates a hidden, taskless thread and lists it', async () => {
    const res = await post(`/api/sessions/${PARENT}/side-threads`, {
      question: 'why does hasPipe go stale?', title: 'hasPipe',
    })
    expect(res.status).toBe(200)
    const { thread } = await res.json() as {
      thread: { id: string; threadSessionId: string; title?: string; createdAt: string }
    }
    expect(thread.id.startsWith('sth-')).toBe(true)
    expect(thread.title).toBe('hasPipe')

    const record = await getSessionByClaudeId(thread.threadSessionId)
    expect(record?.taskId).toBe('')
    expect(record?.lane).toBe(`side:${PARENT}:${thread.id}`)

    const listRes = await fetch(apiUrl(`/api/sessions/${PARENT}/side-threads`))
    const view = await listRes.json() as {
      threads: Array<{ id: string; archived: boolean }>; legacy: unknown[]
    }
    expect(view.threads.map((t) => t.id)).toContain(thread.id)
    expect(view.threads.find((t) => t.id === thread.id)?.archived).toBe(false)
    expect(view.legacy).toEqual([])

    // A hidden thread must not show up in the ordinary session list.
    const sessionsRes = await fetch(apiUrl('/api/sessions'))
    const body = await sessionsRes.json() as { sessions: Array<{ claudeSessionId: string }> }
    expect(body.sessions.map((s) => s.claudeSessionId)).not.toContain(thread.threadSessionId)
  })

  it('sends attached images with the first turn but stores the plain question', async () => {
    // A real 1x1 PNG — processAndSaveImages decodes every image, so bogus bytes
    // would be dropped and the assertions below would pass for the wrong reason.
    const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DAAAADAAEAAQD3AAAAAElFTkSuQmCC'
    // Its own parent: PARENT may hold a prewarmed standby from the test above, and
    // a CONSUMED standby delivers the question through the send queue instead of
    // the spawn, which would make the message assertion order-dependent.
    const imgParent = '88888888-8888-4888-8888-888888888888'
    await createSessionRecord(imgParent, '', 'proj', '/repo/walnut', {
      outputFile: '/tmp/streams/img.jsonl',
    })
    const question = 'what is wrong with this screenshot?'

    const res = await post(`/api/sessions/${imgParent}/side-threads`, {
      question,
      images: [{ data: PNG_1X1, mediaType: 'image/png' }],
    })
    expect(res.status).toBe(200)
    const { thread } = await res.json() as { thread: { id: string; threadSessionId: string } }

    // The CLI gets the paths to Read, then the user's words. (A message hint, if
    // one is due, lands after both; take it off so this test is about the image
    // preamble, not the reply style.)
    const spawn = started.find((s) => s.preassignedSessionId === thread.threadSessionId)
    expect(spawn?.message).toContain('Read this file')
    expect(parseHinted(spawn!.message).text.endsWith(question)).toBe(true)

    // The stored row does NOT: it is what the chip label and a promoted task read.
    const view = await (await fetch(apiUrl(`/api/sessions/${imgParent}/side-threads`)))
      .json() as { threads: Array<{ id: string; question?: string }> }
    expect(view.threads.find((t) => t.id === thread.id)?.question).toBe(question)
  })

  it('passes the picked model, effort and output mode through to the fork', async () => {
    const pickParent = '99999999-9999-4999-8999-999999999999'
    await createSessionRecord(pickParent, '', 'proj', '/repo/walnut', {
      cliModel: 'opus[1m]', outputFile: '/tmp/streams/pick.jsonl',
    })

    const res = await post(`/api/sessions/${pickParent}/side-threads`, {
      question: 'answer this one cheaply',
      model: 'haiku-5', effort: 'low', outputMode: 'markdown',
    })
    expect(res.status).toBe(200)
    const { thread } = await res.json() as { thread: { id: string; threadSessionId: string } }

    const spawn = started.find((s) => s.preassignedSessionId === thread.threadSessionId)
    expect(spawn?.model).toBe('haiku-5')
    expect(spawn?.effort).toBe('low')
    // markdown is the model's native style, so the question reaches it verbatim.
    expect(spawn?.message).toBe('answer this one cheaply')
    const record = await getSessionByClaudeId(thread.threadSessionId)
    expect(record?.output_mode).toBe('markdown')
    expect(record?.output_mode_injected).toBeUndefined()
  })

  it('starts the thread in the mode the ask picked', async () => {
    const res = await post(`/api/sessions/${PARENT}/side-threads`, { question: 'read it, change nothing', mode: 'plan' })
    expect(res.status).toBe(200)
    const { thread } = await res.json() as { thread: { id: string; threadSessionId: string } }
    const spawn = started.find((s) => s.preassignedSessionId === thread.threadSessionId)
    expect(spawn?.mode).toBe('plan')
    const record = await getSessionByClaudeId(thread.threadSessionId)
    expect(record?.mode).toBe('plan')
    expect(record?.modeChosen).toBe(true)
  })

  it('400s an unknown mode, and makes no thread', async () => {
    for (const mode of ['godmode', 7, '']) {
      const res = await post(`/api/sessions/${PARENT}/side-threads`, { question: 'q', mode })
      expect(res.status, JSON.stringify(mode)).toBe(400)
    }
    expect(started).toHaveLength(0)
  })

  it('refuses a mode looser than the asking session\'s own, before anything is made', async () => {
    // The ceiling of a mode change (delegated-mode.ts): a session sets a mode at most as loose as
    // its own. The caller runs in Accept, so Default passes where an outside caller's would be the
    // most: what is refused here is judged by this session's own mode.
    const caller = '77777777-7777-4777-8777-777777777777'
    await createSessionRecord(caller, '', 'proj', '/repo/walnut', { mode: 'accept', initialProcessStatus: 'stopped' })
    expect((await getSessionByClaudeId(caller))?.mode).toBe('accept')
    const ask = (mode: string) => fetch(apiUrl(`/api/sessions/${PARENT}/side-threads`), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': caller },
      body: JSON.stringify({ question: 'run it all', mode }),
    })

    const refused = await ask('bypass')
    expect(refused.status).toBe(403)
    const body = await refused.json() as { error: string; code: string }
    expect(body.code).toBe('mode_above_caller')
    expect(body.error).toContain('cannot set a session to bypass')
    expect(started).toHaveLength(0)
    const listed = await (await fetch(apiUrl(`/api/sessions/${PARENT}/side-threads`))).json() as { threads: Array<{ question?: string }> }
    expect(listed.threads.some((t) => t.question === 'run it all')).toBe(false)

    // Its own mode, and a stricter one, go through.
    const own = await ask('accept')
    expect(own.status, JSON.stringify(await own.clone().json())).toBe(200)
    expect(started.at(-1)?.mode).toBe('accept')
    const stricter = await ask('plan')
    expect(stricter.status).toBe(200)
    expect(started.at(-1)?.mode).toBe('plan')
  })

  it('400s an unknown effort or output mode, and ignores a blank model', async () => {
    let res = await post(`/api/sessions/${PARENT}/side-threads`, { question: 'q', effort: 'turbo' })
    expect(res.status).toBe(400)
    res = await post(`/api/sessions/${PARENT}/side-threads`, { question: 'q', outputMode: 'html' })
    expect(res.status).toBe(400)
    res = await post(`/api/sessions/${PARENT}/side-threads`, { question: 'q', effort: 7 })
    expect(res.status).toBe(400)
    // A blank model is NOT an error: the thread just inherits the parent's.
    res = await post(`/api/sessions/${PARENT}/side-threads`, { question: 'q', model: '   ' })
    expect(res.status).toBe(200)
  })

  it('409s fork_unsupported for an engine without --fork-session', async () => {
    const codexSid = '55555555-5555-4555-8555-555555555555'
    await createSessionRecord(codexSid, '', 'proj', '/repo/walnut', {
      engine: 'codex', outputFile: '/tmp/streams/codex.jsonl',
    })
    const res = await post(`/api/sessions/${codexSid}/side-threads`, { question: 'q' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'fork_unsupported' })
  })

  it('promotes a thread into a SIBLING task in the parent task folder, and un-hides the session', async () => {
    const parentTask = await addTask({ title: 'parent task', category: 'Inbox' })
    const taskedParent = '66666666-6666-4666-8666-666666666666'
    await createSessionRecord(taskedParent, parentTask.task.id, 'proj', '/repo/walnut', {
      outputFile: '/tmp/streams/tasked.jsonl',
    })

    const { thread } = await (await post(`/api/sessions/${taskedParent}/side-threads`, {
      question: 'should we split the reaper?',
    })).json() as { thread: { id: string; threadSessionId: string } }

    const promoteRes = await post(
      `/api/sessions/${taskedParent}/side-threads/${thread.id}/promote`,
      { title: 'Split the reaper' },
    )
    expect(promoteRes.status).toBe(200)
    const promoted = await promoteRes.json() as {
      taskId: string; siblingOfTaskId?: string; groupId?: string; sessionId: string
      parentTaskId?: string
    }
    expect(promoted.siblingOfTaskId).toBe(parentTask.task.id)
    expect(promoted.groupId).toBeTruthy()
    // parent_task_id semantics are gone from this route entirely.
    expect(promoted.parentTaskId).toBeUndefined()
    expect(promoted.sessionId).toBe(thread.threadSessionId)

    // The fork is now an ordinary session: task linked, lane gone.
    const record = await getSessionByClaudeId(thread.threadSessionId)
    expect(record?.taskId).toBe(promoted.taskId)
    expect(record?.lane).toBeUndefined()

    const taskRes = await fetch(apiUrl(`/api/tasks/${promoted.taskId}`))
    const { task } = await taskRes.json() as {
      task: {
        title: string; parent_task_id?: string; group_id?: string
        session_ids?: string[]; exec_session_id?: string
      }
    }
    // Fork naming: the thread's own label, then the origin it split off from.
    expect(task.title.startsWith('Split the reaper')).toBe(true)
    expect(task.title).toContain(' - fork of ')
    // A sibling, NOT a subtask: the two tasks have independent lifecycles.
    expect(task.parent_task_id).toBeUndefined()
    const sourceRes = await fetch(apiUrl(`/api/tasks/${parentTask.task.id}`))
    const { task: sourceTask } = await sourceRes.json() as { task: { group_id?: string } }
    expect(task.group_id).toBeTruthy()
    expect(sourceTask.group_id).toBe(task.group_id)
    expect(task.group_id).toBe(promoted.groupId)
    expect(task.session_ids ?? []).toContain(thread.threadSessionId)
    expect(task.exec_session_id).toBe(thread.threadSessionId)
    // The session's own title follows the task it now belongs to.
    expect(record?.title).toBe(task.title)

    // Promoted → the store entry records the task.
    const view = await (await fetch(apiUrl(`/api/sessions/${taskedParent}/side-threads`)))
      .json() as { threads: Array<{ id: string; promotedTaskId?: string }> }
    expect(view.threads.find((t) => t.id === thread.id)?.promotedTaskId).toBe(promoted.taskId)
  })

  it('promotes a thread on a TASKLESS parent into a top-level task with no folder', async () => {
    const adHocParent = '88888888-8888-4888-8888-888888888888'
    await createSessionRecord(adHocParent, '', 'proj', '/repo/walnut', {
      outputFile: '/tmp/streams/adhoc.jsonl',
    })

    const { thread } = await (await post(`/api/sessions/${adHocParent}/side-threads`, {
      question: 'is the pipe ever reopened?',
    })).json() as { thread: { id: string; threadSessionId: string } }

    const promoteRes = await post(
      `/api/sessions/${adHocParent}/side-threads/${thread.id}/promote`,
      { title: 'Pipe reopen check' },
    )
    expect(promoteRes.status).toBe(200)
    const promoted = await promoteRes.json() as {
      taskId: string; siblingOfTaskId?: string; groupId?: string
    }
    // Nothing to be a sibling of, so no fork decoration and no folder.
    expect(promoted.siblingOfTaskId).toBeUndefined()
    expect(promoted.groupId).toBeUndefined()

    const { task } = await (await fetch(apiUrl(`/api/tasks/${promoted.taskId}`)))
      .json() as { task: { title: string; parent_task_id?: string; group_id?: string } }
    expect(task.title).toBe('Pipe reopen check')
    expect(task.parent_task_id).toBeUndefined()
    expect(task.group_id).toBeUndefined()
  })

  it('409s a SECOND promote of the same thread (one task, ever)', async () => {
    const doubleParent = '77777777-7777-4777-8777-777777777777'
    await createSessionRecord(doubleParent, '', 'proj', '/repo/walnut', {
      outputFile: '/tmp/streams/double.jsonl',
    })
    const { thread } = await (await post(`/api/sessions/${doubleParent}/side-threads`, {
      question: 'promote me twice?',
    })).json() as { thread: { id: string } }

    const first = await post(`/api/sessions/${doubleParent}/side-threads/${thread.id}/promote`, {})
    expect(first.status).toBe(200)
    const { taskId } = await first.json() as { taskId: string }

    const second = await post(`/api/sessions/${doubleParent}/side-threads/${thread.id}/promote`, {})
    expect(second.status).toBe(409)

    // Exactly ONE task exists for the thread — the 409 is what prevents a
    // duplicate that would orphan the first task's session link.
    const tasksRes = await fetch(apiUrl('/api/tasks'))
    const { tasks } = await tasksRes.json() as { tasks: Array<{ id: string; title: string }> }
    expect(tasks.filter((t) => t.title.includes('promote me twice')).map((t) => t.id)).toEqual([taskId])
  })

  it('deletes a thread (stop + archive + forget)', async () => {
    const { thread } = await (await post(`/api/sessions/${PARENT}/side-threads`, {
      question: 'delete me',
    })).json() as { thread: { id: string; threadSessionId: string } }

    const delRes = await fetch(apiUrl(`/api/sessions/${PARENT}/side-threads/${thread.id}`), {
      method: 'DELETE',
    })
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toEqual({ ok: true })
    expect(mocks.terminateSession).toHaveBeenCalledWith(thread.threadSessionId, { force: true, by: 'walnut', why: 'side_thread_ended' })
    expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBe(true)

    const view = await (await fetch(apiUrl(`/api/sessions/${PARENT}/side-threads`)))
      .json() as { threads: Array<{ id: string }> }
    expect(view.threads.map((t) => t.id)).not.toContain(thread.id)
  })

  it('202s a digest request and enqueues the tagged summary ask on the THREAD', async () => {
    const { SIDE_THREAD_DIGEST_MESSAGE, SIDE_THREAD_DIGEST_REPLY_MARKER } =
      await import('../../src/core/sessions/side-thread-digest.js')
    const { thread } = await (await post(`/api/sessions/${PARENT}/side-threads`, {
      question: 'summarize me later',
    })).json() as { thread: { id: string; threadSessionId: string } }

    const sends: Array<{ sessionId: string; message: string }> = []
    bus.subscribe('digest-send-observer', (event: BusEvent) => {
      if (event.name !== EventNames.SESSION_SEND) return
      const d = event.data as { sessionId: string; message: string }
      sends.push({ sessionId: d.sessionId, message: d.message })
    }, { global: true, interest: [EventNames.SESSION_SEND] })

    const res = await post(`/api/sessions/${PARENT}/side-threads/${thread.id}/digest`, {})
    // 202, not 200: the summary itself is still being written when this answers —
    // the route must never wait on the model.
    expect(res.status).toBe(202)
    // The marker rides the response so the client can identify the summary instead
    // of trusting "the newest message" — and so the prompt stays its only source.
    expect(await res.json()).toEqual({
      requested: true,
      threadSessionId: thread.threadSessionId,
      replyMarker: SIDE_THREAD_DIGEST_REPLY_MARKER,
    })
    expect(SIDE_THREAD_DIGEST_MESSAGE).toContain(SIDE_THREAD_DIGEST_REPLY_MARKER)
    // Observed as a GLOBAL listener: a second 'session-runner' subscriber would
    // replace the fake runner (subscribers are keyed by name).
    await new Promise((r) => setTimeout(r, 50))
    expect(sends).toEqual([{
      sessionId: thread.threadSessionId, message: SIDE_THREAD_DIGEST_MESSAGE,
    }])
    bus.unsubscribe('digest-send-observer')
  })

  /** The refusals are the CONTRACT, not the button's disabled prop: this route is
   *  reachable by anything (a second tab holding a stale status, a script). Each 409
   *  must also carry a message worth showing the user verbatim. */
  it('409s a digest for a thread whose process was reaped, without sending', async () => {
    const { thread } = await (await post(`/api/sessions/${PARENT}/side-threads`, {
      question: 'reap me',
    })).json() as { thread: { id: string; threadSessionId: string } }
    await updateSessionRecord(thread.threadSessionId, { process_status: 'stopped' })

    const sends: string[] = []
    bus.subscribe('digest-refuse-observer', (event: BusEvent) => {
      if (event.name !== EventNames.SESSION_SEND) return
      sends.push((event.data as { message: string }).message)
    }, { global: true, interest: [EventNames.SESSION_SEND] })

    const res = await post(`/api/sessions/${PARENT}/side-threads/${thread.id}/digest`, {})
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/inject the full aside instead/)
    await new Promise((r) => setTimeout(r, 50))
    expect(sends.some((m) => m.includes('walnut-side-thread-digest'))).toBe(false)
    bus.unsubscribe('digest-refuse-observer')
  })

  it('404s a digest for an unknown thread', async () => {
    const res = await post(`/api/sessions/${PARENT}/side-threads/sth-nope/digest`, {})
    expect(res.status).toBe(404)
  })

  it('archives a thread (row survives, list still returns it) and restores it', async () => {
    const { thread } = await (await post(`/api/sessions/${PARENT}/side-threads`, {
      question: 'file me away',
    })).json() as { thread: { id: string; threadSessionId: string } }

    const arch = await post(`/api/sessions/${PARENT}/side-threads/${thread.id}/archive`, {})
    expect(arch.status).toBe(200)
    const archBody = await arch.json() as { archived: boolean; archivedAt: string }
    expect(archBody.archived).toBe(true)
    expect(archBody.archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    // The row is STILL THERE — that is the difference from DELETE — and carries the
    // stamp the drawer files it by.
    const listed = await (await fetch(apiUrl(`/api/sessions/${PARENT}/side-threads`))).json() as {
      threads: Array<{ id: string; question?: string; archivedAt?: string }>
    }
    const row = listed.threads.find((t) => t.id === thread.id)
    expect(row?.question).toBe('file me away')
    expect(row?.archivedAt).toBe(archBody.archivedAt)

    const restored = await post(`/api/sessions/${PARENT}/side-threads/${thread.id}/restore`, {})
    expect(restored.status).toBe(200)
    const after = await (await fetch(apiUrl(`/api/sessions/${PARENT}/side-threads`))).json() as {
      threads: Array<{ id: string; archivedAt?: string }>
    }
    expect(after.threads.find((t) => t.id === thread.id)?.archivedAt).toBeUndefined()
  })

  it('promoting a FILED thread un-files it (a task must not own a dead session)', async () => {
    const { thread } = await (await post(`/api/sessions/${PARENT}/side-threads`, {
      question: 'this aside turned into real work',
    })).json() as { thread: { id: string; threadSessionId: string } }
    await post(`/api/sessions/${PARENT}/side-threads/${thread.id}/archive`, {})
    expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBe(true)

    const promoted = await post(`/api/sessions/${PARENT}/side-threads/${thread.id}/promote`, {})
    expect(promoted.status).toBe(200)

    // Promote is strictly stronger than restore: the stamp is gone and the session
    // is live again, so the new task has something it can actually work.
    const listed = await (await fetch(apiUrl(`/api/sessions/${PARENT}/side-threads`))).json() as {
      threads: Array<{ id: string; archivedAt?: string }>
    }
    expect(listed.threads.find((t) => t.id === thread.id)?.archivedAt).toBeUndefined()
    const record = await getSessionByClaudeId(thread.threadSessionId)
    expect(record?.archived).toBeFalsy()
    expect(record?.taskId).toBeTruthy()
  })

  it('404s archiving or restoring an unknown thread', async () => {
    expect((await post(`/api/sessions/${PARENT}/side-threads/sth-nope/archive`, {})).status).toBe(404)
    expect((await post(`/api/sessions/${PARENT}/side-threads/sth-nope/restore`, {})).status).toBe(404)
  })

  it('404s deleting an unknown thread', async () => {
    const res = await fetch(apiUrl(`/api/sessions/${PARENT}/side-threads/sth-nope`), {
      method: 'DELETE',
    })
    expect(res.status).toBe(404)
  })
})
