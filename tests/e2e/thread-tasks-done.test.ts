/**
 * A card whose listed tasks are all complete stays open, and its keeper is told, on a real server
 * (src/core/org/thread-tasks-done.ts; 2026-12-29: a lead took a finished task off a card and the sweep
 * at the next start closed it with a step left).
 *
 *   Orchard lead ─ "Orchard fence" (handed on) lists Fence (complete four days ago) and Gate (still open)
 *
 *   1. the lead takes Gate off (PATCH drop_tasks): the card is open and in the same state;
 *   2. the sweep of a server start runs: still open;
 *   3. its session, which held a list from before, is asked by the next whole list whether the matter is
 *      over, once in the 24 messages after.
 *
 * What's real: server, task store, threads store, the sweep. Mocked: constants, the daemon file reader.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-tasks-done'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, completeTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { startThreadAnswers } from '../../src/core/org/thread-answers.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const DAY = 24 * 3600_000
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const CARD = 'th-0000000000fe'
let port = 0, lead = '', fence = '', gate = ''
const SID = '5a1e0000-0000-4000-8000-0000000000fe'
const card = async () => (await readThreads(lead)).threads.find((t) => t.id === CARD)!

/** One message to the lead's session, as a send composes and records it: what its model reads. */
async function say(text: string): Promise<string> {
  const p = await prepareHintedSend(SID, await getSessionByClaudeId(SID), text)
  await p.commit()
  return p.enqueueText
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  port = ((await startServer({ port: 0, dev: true })).address() as AddressInfo).port
  lead = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  fence = (await addTask({ title: 'Fence', project: 'Orchard' })).task.id
  gate = (await addTask({ title: 'Gate', project: 'Orchard' })).task.id
  await updateTaskRaw(lead, { phase: 'IN_PROGRESS', threads_on: true }, { source: 'test' })
  await completeTask(fence)
  await updateTaskRaw(fence, { completed_at: ago(4) }, { source: 'test' })
  await createSessionRecord(SID, lead, 'Orchard')
  await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: [{
    id: CARD, title: 'Orchard fence', titled: true, state: 'pending', tasks: [fence, gate], messages: [], createdAt: ago(9), updatedAt: ago(8), by: `task:${lead}`,
    opener: { text: 'The fence goes up this week.', at: ago(9), from: 'node', by: `task:${lead}`, req: 1, round: 'A', replies: [{ name: 'A1', text: 'The fence goes up this week.', at: ago(9), filedAt: ago(9), kind: 'update', told: true, acted: { at: ago(9), how: 'told' }, from: 'opener' }] },
  } as unknown as OrgThread] }, out: null }))
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a card whose listed tasks are all complete', () => {
  it('stays open when a task is taken off and through the sweep of a start, and its keeper is asked', async () => {
    expect(await say('Good morning.')).toMatch(/Your 1 open threads(?![^]*is complete)/)
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${lead}/threads/${CARD}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ drop_tasks: [gate] }) })
    expect(res.status, await res.clone().text()).toBe(200)
    expect(await card()).toMatchObject({ tasks: [fence], state: 'pending' })

    // The start's own sweep, run now: its timer is taken instead of waited for.
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const { stop } = startThreadAnswers()
    const sweep = timers.mock.calls.find(([, ms]) => ms === 60_000)?.[0] as (() => void) | undefined
    timers.mockRestore()
    expect(sweep, 'the sweep of a start').toBeTypeOf('function')
    const store = await import('../../src/core/org/threads-store.js')
    const swept = vi.spyOn(store, 'sweepClosedThreads')
    sweep!()
    stop()
    await vi.waitFor(() => expect(swept.mock.settledResults[0]?.type).toBe('fulfilled'), { timeout: 10_000 })
    swept.mockRestore()
    // The lead's session got its list before the task went off the card: the next whole list asks, once.
    const texts: string[] = []
    for (let i = 0; i < 24; i++) texts.push(await say('The rain stopped.'))
    const asks = texts.filter((t) => t.includes(`Every task on ${CARD} is complete. Is the matter over?`))
    expect(asks).toHaveLength(1)
    expect((await card()).tasksDoneSaid).toBeTruthy()
    // Read last, so a close the sweep started has had its time.
    const after = await card()
    expect([after.closed, after.state]).toEqual([undefined, 'pending'])
  })
})
