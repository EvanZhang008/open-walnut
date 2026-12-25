/**
 * Threads only (Task.threads_only, experiment threads_modes; 2026-11-30, the user: "thread only
 * mode ... no need to reply to this text directly, what it replies is the thread information"). On
 * a real server: the + menu's switch stores it and refuses a value that is no boolean; under the
 * experiment the task's prompt says he reads its answers on the thread cards, and a running session
 * hears it (the versioned Threads block); the experiment off or Threads off, the prompt is the
 * plain one again; Off clears it. Only the Claude CLI is mocked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-threads-only'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { ORG_THREADS_OFF_LINE, ORG_THREADS_ONLY_LINE_REPLY, TASK_THREADS_OFF_LINE, defaultInstructions } from '../../src/core/sessions/session-context.js'
import { instructionNoticeFor } from '../../src/core/sessions/instruction-notice.js'
import { setThreadsModes } from '../../src/core/org/keeps-threads.js'

/** The head of the rules a task's session reads with Threads on, and set to Threads only (which wording runs is the prompt tests' to say). */
const TASK_RULES = 'he turned Threads on for it, so you keep them.'
const TASK_ONLY_RULES = 'he set Threads only for it, so you keep them.'

let base = ''
let taskId = ''

async function patch(body: Record<string, unknown>): Promise<Response> {
  return fetch(`${base}/api/tasks/${taskId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Spring break trip', project: 'Home' })).task.id
})

afterAll(async () => {
  setThreadsModes(false)
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('Threads only', () => {
  it('the switch stores it, and refuses a value that is no boolean', async () => {
    expect((await patch({ threads_only: 'yes' })).status).toBe(400)
    expect((await patch({ threads_on: true, threads_only: true })).status).toBe(200)
    const task = await getTask(taskId)
    expect(task.threads_on).toBe(true)
    expect(task.threads_only).toBe(true)
  })

  it('under the experiment the prompt says he reads its answers on the cards, and a running session hears it', async () => {
    setThreadsModes(false)
    const task = await getTask(taskId)
    const onPrompt = defaultInstructions(task)
    expect(onPrompt).toContain(TASK_RULES.trim())
    expect(onPrompt).not.toContain('Threads only')
    setThreadsModes(true)
    const onlyPrompt = defaultInstructions(task)
    expect(onlyPrompt).toContain(TASK_ONLY_RULES.trim())
    expect(onlyPrompt).not.toContain(TASK_RULES.trim())
    // Where he reads an answer, said only to such a task.
    expect(onlyPrompt).toContain('his page shows its threads, not your chat')
    expect(onPrompt).not.toContain('his page shows its threads, not your chat')
    const notice = instructionNoticeFor({ appliedAppendSystemPrompt: onPrompt, engine: 'claude-code' } as never, task, { ignoreTold: false })
    expect(notice).toContain('he set Threads only for it')
  })

  it('Off from any other way (threads_on false alone) clears it too', async () => {
    expect((await patch({ threads_on: true, threads_only: true })).status).toBe(200)
    expect((await patch({ threads_on: false })).status).toBe(200)
    expect((await getTask(taskId)).threads_only).toBeUndefined()
  })

  it('Off clears it: the prompt says Threads are off, and On again is plain On', async () => {
    setThreadsModes(true)
    expect((await patch({ threads_on: false, threads_only: null })).status).toBe(200)
    let task = await getTask(taskId)
    expect(task.threads_only).toBeUndefined()
    expect(defaultInstructions(task)).toContain(TASK_THREADS_OFF_LINE.trim())
    expect((await patch({ threads_on: true, threads_only: null })).status).toBe(200)
    task = await getTask(taskId)
    expect(defaultInstructions(task)).toContain(TASK_RULES.trim())
  })
})

// Main and a lead too, under the experiment (2026-11-30, the design the user agreed: "leader 也能关").
describe('a leader\'s Threads modes', () => {
  it('Off: its prompt says so, its thread routes answer threads_off; the experiment off, it keeps them', async () => {
    const lead = (await addTask({ title: 'Home VP', project: 'Home', source: 'local', org_role: 'lead' } as never)).task
    const res = await fetch(`${base}/api/tasks/${lead.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: false, threads_only: null }) })
    expect(res.status).toBe(200)
    const off = await getTask(lead.id)
    setThreadsModes(false)
    expect(defaultInstructions(off)).not.toContain(ORG_THREADS_OFF_LINE.trim())
    expect((await fetch(`${base}/api/v1/tasks/${lead.id}/threads`)).status).toBe(200)
    setThreadsModes(true)
    const prompt = defaultInstructions(off)
    expect(prompt).toContain(ORG_THREADS_OFF_LINE.trim())
    expect(prompt).not.toContain('Your Threads (')
    const refused = await fetch(`${base}/api/v1/tasks/${lead.id}/threads`)
    expect(refused.status).toBe(409)
    expect(JSON.stringify(await refused.json())).toContain('threads_off')
    // Only: its own rules stay, and the Threads only block joins them.
    await fetch(`${base}/api/tasks/${lead.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: true, threads_only: true }) })
    const only = defaultInstructions(await getTask(lead.id))
    expect(only).toContain(ORG_THREADS_ONLY_LINE_REPLY.trim())
    expect(only).toContain('Your Threads (')
    expect(only).not.toContain(ORG_THREADS_OFF_LINE.trim())
    setThreadsModes(false)
  })
})

// The phone's route (frozen /api/v1, additive 2026-12-01): the same switch, and the rows it reads
// the mode from carry it for Main and a lead too, never for a router.
describe('the phone\'s /api/v1', () => {
  async function v1Patch(id: string, body: Record<string, unknown>): Promise<Response> {
    return fetch(`${base}/api/v1/tasks/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  }
  async function listed(id: string): Promise<Record<string, unknown> | undefined> {
    const body = await (await fetch(`${base}/api/v1/tasks`)).json() as { tasks: Record<string, unknown>[] }
    return body.tasks.find((t) => t.id === id)
  }

  it('PATCH takes threads_only, refuses a value that is no boolean, and null clears it', async () => {
    const id = (await addTask({ title: 'Phone trip', project: 'Home' })).task.id
    expect((await v1Patch(id, { threads_only: 'yes' })).status).toBe(400)
    // threads_only alone is an updatable field (no "at least one field" refusal).
    const only = await v1Patch(id, { threads_on: true, threads_only: true })
    expect(only.status).toBe(200)
    const row = (await only.json() as { task: Record<string, unknown> }).task
    expect(row.threads_on).toBe(true)
    expect(row.threads_only).toBe(true)
    expect((await getTask(id)).threads_only).toBe(true)
    expect((await listed(id))?.threads_only).toBe(true)
    const on = await v1Patch(id, { threads_on: true, threads_only: null })
    expect(on.status).toBe(200)
    expect((await on.json() as { task: Record<string, unknown> }).task.threads_only).toBeUndefined()
    expect((await getTask(id)).threads_only).toBeUndefined()
    expect((await v1Patch(id, { threads_only: false })).status).toBe(200)
  })

  it('a lead\'s row says its mode; a router\'s never carries the switch', async () => {
    const lead = (await addTask({ title: 'Phone VP', project: 'Home', source: 'local', org_role: 'lead' } as never)).task
    const res = await v1Patch(lead.id, { threads_on: true, threads_only: true })
    expect(res.status).toBe(200)
    expect((await res.json() as { task: Record<string, unknown> }).task.threads_only).toBe(true)
    const row = await listed(lead.id)
    expect(row?.threads_on).toBe(true)
    expect(row?.threads_only).toBe(true)
    await v1Patch(lead.id, { threads_on: false, threads_only: null })
    expect((await listed(lead.id))?.threads_on).toBe(false)
    const { projectTask } = await import('../../src/core/task-projection.js')
    const router = projectTask({ ...(await getTask(lead.id)), org_role: 'router', threads_on: true, threads_only: true } as never)
    expect(router.threads_on).toBeUndefined()
    expect(router.threads_only).toBeUndefined()
  })
})
