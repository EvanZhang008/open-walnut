/**
 * Each Request a card keeps is served with where it stands (src/core/org/requests-served.ts: says, unread, choices, at_work), read
 * off the card's one status. With threads_layers on, the thread is judged in its tree first and carries its status already
 * (thread-layers-served.ts): the Requests are read off that one, never left without. Both ways, on a real server. Mocked:
 * constants. Garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-requests-served-route-e2e'))

import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { fileThreadMessage, patchThread } from '../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

let server: Server
let root = ''
let task = ''
const get = async (to: string) => (await (await fetch(`${root}${to}`)).json()) as Record<string, any>

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  for (const title of ['Look after the orchard', 'Mend the ladder']) await addTask({ title, source: 'local', project: 'Orchard' })
  const res = await fetch(`${root}/api/v1/org/contact`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: 'Orchard' }) })
  task = ((await res.json()) as { task: { id: string } }).task.id
}, 120_000)
afterAll(async () => { await stopServer() })

describe.each([['on', true], ['off', false]] as const)('threads_layers %s', (_, layers) => {
  it('a Request the agent answered and he has not read says read, with its unread count; his newer question there is at work', async () => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_layers: layers } } as never); await refreshPromptInputs()
    const filed = await fileThreadMessage(task, { text: `How deep do the pear roots go? (${layers})`, via: 'chat', at: new Date().toISOString() })
    const id = filed.thread.id, node = filed.node
    await patchThread(node, id, { state: 'answered', reply: 'About sixty centimetres in this soil.' }, `task:${node}`)
    const one = (await get(`/api/v1/tasks/${node}/threads`)).threads.find((t: { id: string }) => t.id === id)
    const served = (t: Record<string, any>) => [...(t.requests ?? []), ...(t.requests_untitled ?? [])]
    expect(served(one), JSON.stringify(Object.keys(one))).toHaveLength(1)
    expect(served(one)[0]).toMatchObject({ says: 'read', unread: 1, at_work: false })
    await fileThreadMessage(node, { text: 'And the apple roots?', via: 'chat', at: new Date().toISOString(), threadId: id })
    const after = (await get(`/api/v1/tasks/${node}/threads`)).threads.find((t: { id: string }) => t.id === id)
    expect(served(after).some((r: { at_work?: boolean }) => r.at_work === true), JSON.stringify(served(after))).toBe(true)
  }, 60_000)

  it('he picked a choice and the agent wrote nothing since: that Request is at work, never done', async () => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_layers: layers } } as never); await refreshPromptInputs()
    const filed = await fileThreadMessage(task, { text: `Which wood for the gate? (${layers})`, via: 'chat', at: new Date().toISOString() })
    const id = filed.thread.id, node = filed.node
    const asked = await patchThread(node, id, { state: 'needs', ask: 'Oak or larch for the gate?', reply: 'Oak lasts longer; larch is cheaper.', options: [{ label: 'Oak', recommended: true }, { label: 'Larch' }], user_kind: 'user_own', user_kind_why: 'It is his gate.' }, `task:${node}`)
    await fileThreadMessage(node, { text: 'Oak', via: 'chat', at: new Date().toISOString(), threadId: id, answers: { ask_id: asked.askId! } } as never)
    const one = (await get(`/api/v1/tasks/${node}/threads`)).threads.find((t: { id: string }) => t.id === id)
    const served = [...(one.requests ?? []), ...(one.requests_untitled ?? [])]
    expect(served.map((r: { says?: string; at_work?: boolean }) => [r.says, r.at_work]), JSON.stringify(served)).toEqual([['wip', true]])
  }, 60_000)
})
