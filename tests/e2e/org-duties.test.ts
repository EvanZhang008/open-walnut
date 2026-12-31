/**
 * The org's duty switches end to end, on a real server (src/core/org/duties/, /api/v1/org/duties):
 *   - the registry is listed, a VP's switch turns on and off and the node carries it
 *   - an unknown duty, a task that is no org node, and a bad body are refused
 *   - a node with reflection on is one the reflection pass reads (nodesWithDuty); off, it is not
 *   - the node's nightly note reaches its session queue framed as Walnut's note, never as the
 *     user's own words, and its file holds what he wrote to the team
 * Only the Claude CLI is mocked (no session is started here).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-org-duties'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { nodesWithDuty } from '../../src/core/org/duties/node-duties.js'
import { reflectionPass } from '../../src/core/org/reflection/runner.js'
import { REFLECT_HOW, REFLECT_HOW_SHORT } from '../../src/core/org/reflection/nightly.js'

let server: HttpServer
let port: number

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://localhost:${port}/api/v1${p}`, {
    method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
})

afterAll(async () => {
  await stopServer()
})

describe('org duties', () => {
  it('lists the registry, switches a VP\'s duty on and off, and refuses what is no switch', async () => {
    const list = await api<{ duties: Array<{ id: string; name: string; roles: string[] }> }>('GET', '/org/duties')
    expect(list.status).toBe(200)
    expect(list.json.duties.map((d) => d.id)).toContain('reflection')

    const vp = await api<{ task: { id: string } }>('POST', '/org/vps', { name: 'Lagoon' })
    expect(vp.status).toBe(201)
    const id = vp.json.task.id
    expect((await getTask(id)).org_duties).toBeUndefined()
    expect((await nodesWithDuty('reflection')).map((t) => t.id)).not.toContain(id)

    const on = await api<{ task: { org_duties?: Record<string, { on: boolean; by?: string }> } }>('PUT', `/org/nodes/${id}/duties/reflection`, { on: true })
    expect(on.status).toBe(200)
    expect(on.json.task.org_duties?.reflection).toMatchObject({ on: true, by: 'human' })
    expect((await getTask(id)).org_duties?.reflection?.on).toBe(true)
    expect((await nodesWithDuty('reflection')).map((t) => t.id)).toContain(id)
    // The same switch again writes nothing new: the first stamp stays.
    const firstAt = (await getTask(id)).org_duties?.reflection?.at
    await api('PUT', `/org/nodes/${id}/duties/reflection`, { on: true })
    expect((await getTask(id)).org_duties?.reflection?.at).toBe(firstAt)

    const off = await api<{ task: { org_duties?: Record<string, { on: boolean }> } }>('PUT', `/org/nodes/${id}/duties/reflection`, { on: false })
    expect(off.json.task.org_duties?.reflection?.on).toBe(false)
    expect((await nodesWithDuty('reflection')).map((t) => t.id)).not.toContain(id)

    expect((await api('PUT', `/org/nodes/${id}/duties/no-such-duty`, { on: true })).status).toBe(404)
    expect((await api('PUT', `/org/nodes/${id}/duties/reflection`, { on: 'yes' })).status).toBe(400)
    const { task: plain } = await addTask({ title: 'A plain task', project: 'Lagoon', source: 'local' })
    expect((await api('PUT', `/org/nodes/${plain.id}/duties/reflection`, { on: true })).status).toBe(404)
  })

  it('sends a VP its team\'s day once, as Walnut\'s note, with his words read from their real stores', async () => {
    const node = await addTask({ title: 'Pier VP', project: 'Pier', source: 'local' }).then((r) => r.task)
    const { task } = await addTask({ title: 'Upgrade the pier page', project: 'Pier', source: 'local' })
    const sid = 'sess-duty-day'
    await createSessionRecord(sid, node.id, 'Pier VP', WALNUT_HOME)
    await updateTaskRaw(node.id, { org_role: 'lead', session_id: sid, phase: 'IN_PROGRESS' })
    // Last evening: a read made now comes after its note.
    const evening = new Date(); evening.setDate(evening.getDate() - 1); evening.setHours(23, 50, 0, 0)
    const from = (hours: number) => new Date(evening.getTime() + hours * 3600_000).toISOString()
    await fs.mkdir(path.join(WALNUT_HOME, 'user-asks'), { recursive: true })
    await fs.writeFile(path.join(WALNUT_HOME, 'user-asks', `${task.id}.json`), JSON.stringify({
      version: 1, taskId: task.id, asks: [{ id: 'ua-1', at: from(-1), text: 'The list starts at the bottom, start it at the top', via: 'chat', state: 'open' }],
    }))
    const { openNodeThread } = await import('../../src/core/org/threads-store.js')
    const card = await openNodeThread(node.id, { title: 'The pier lamp', from: 'node', state: 'needs', text: 'Which lamp goes on the pier?', options: ['Green', 'White'], user_kind: 'user_own', user_kind_why: 'It is his own pier' } as never, 'node' as never)
    await api('PUT', `/org/nodes/${node.id}/duties/reflection`, { on: true })
    expect(await reflectionPass(evening.getTime())).toBe(1)
    expect(await reflectionPass(evening.getTime() + 60_000)).toBe(0)
    const rows = (await getQueue(sid)).filter((m) => m.message.includes('wrote to your team since the last note'))
    expect(rows).toHaveLength(1)
    // Framed: the session reads it as a note from Walnut, never as the user's own words.
    expect(rows[0]!.message).toMatch(/<walnut-message[^>]*kind="peer-note"/)
    expect(rows[0]!.message).toContain('Walnut (org-reflection)')
    // His Needs you holds the lead's own card: the note names it for the lead to check.
    expect(rows[0]!.message).toMatch(new RegExp(`Your own \\(${node.id}, card ${card!.id}[^)]*\\): Which lamp goes on the pier\\?`))
    const file = /own words \(1 in 1 task\): (\S+)/.exec(rows[0]!.message)![1]!
    expect(await fs.readFile(file, 'utf-8')).toContain('The list starts at the bottom, start it at the top')
    // Reported checked by the code on its line, the card is in no later note.
    const code = /Which lamp goes on the pier\?.* \[([0-9a-f]{8})\]/.exec(rows[0]!.message)![1]!
    expect((await api('POST', `/org/nodes/${node.id}/asks-checked`, { checked: [] })).status).toBe(400)
    // Not read since the note: not taken, and told what to read. Another session's read, or the person's, is not the lead's.
    const thread = `/tasks/${node.id}/threads/${card!.id}`
    expect((await api('GET', thread)).status).toBe(200)
    expect((await api('POST', `/org/nodes/${node.id}/asks-checked`, { checked: [code] })).json).toMatchObject({ checked: [], not_opened: [{ code, read: `thread_get {"id":"${card!.id}"}` }] })
    expect((await api('GET', thread, undefined, sid)).status).toBe(200)
    // A card on another task is read under that task; the task's own fields, which other ops ask for, show no question.
    const { updateReflectionState } = await import('../../src/core/org/reflection/state.js')
    const told = (hash: string, askedAt: { task: string; card?: string }) => updateReflectionState(node.id, (s) => { s.askedTold![hash] = from(0); s.askedAt![hash] = askedAt })
    await told('aaaaaaaa1', { task: task.id, card: 'th-aaaaaaaaaaaa' })
    await told('bbbbbbbb1', { task: task.id })
    await api('GET', `/tasks/${task.id}`, undefined, sid)
    expect((await api('POST', `/org/nodes/${node.id}/asks-checked`, { checked: ['aaaaaaaa', 'bbbbbbbb'] })).json).toMatchObject({ checked: [], not_opened: [
      { code: 'aaaaaaaa', read: `thread_get {"id":"th-aaaaaaaaaaaa","task":"${task.id}"}` }, { code: 'bbbbbbbb', read: `task_get {"id":"${task.id}"}` },
    ] })
    // The route task_get reads, by the start of the id.
    expect((await fetch(`http://localhost:${port}/api/tasks/${task.id.slice(0, -1)}`, { headers: { 'x-walnut-caller-sid': sid } })).status).toBe(200)
    expect((await api('POST', `/org/nodes/${node.id}/asks-checked`, { checked: ['bbbbbbbb'] })).json).toEqual({ checked: ['bbbbbbbb'], unknown: [] })
    expect((await api('POST', `/org/nodes/${node.id}/asks-checked`, { checked: [code, 'nope'] })).json).toEqual({ checked: [code], unknown: ['nope'] })
    // Two hours on: only his new words, and the instructions this conversation holds in their short form.
    expect(rows[0]!.message).toContain(REFLECT_HOW)
    await fs.writeFile(path.join(WALNUT_HOME, 'user-asks', `${task.id}.json`), JSON.stringify({
      version: 1, taskId: task.id, asks: [
        { id: 'ua-1', at: from(-1), text: 'The list starts at the bottom, start it at the top', via: 'chat', state: 'open' },
        { id: 'ua-2', at: from(1), text: 'And make the pier bell quieter', via: 'chat', state: 'open' },
      ],
    }))
    expect(await reflectionPass(evening.getTime() + 2 * 3600_000)).toBe(1)
    const next = (await getQueue(sid)).filter((m) => m.message.includes('wrote to your team since the last note')).at(-1)!
    expect(next.message).toContain(REFLECT_HOW_SHORT)
    expect(next.message).not.toContain(REFLECT_HOW)
    expect(next.message).not.toContain('Which lamp')
    const nextFile = /own words \(1 in 1 task\): (\S+)/.exec(next.message)![1]!
    const words = await fs.readFile(nextFile, 'utf-8')
    expect(words).toContain('And make the pier bell quieter')
    expect(words).not.toContain('The list starts at the bottom')
  })
})
