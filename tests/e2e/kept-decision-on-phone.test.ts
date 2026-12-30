/**
 * The installed phone app on a card that keeps a decision (2026-12-26: it read "Needs you" and drew no choices, for the card was
 * served `answered` with none). Through the real routes: the list and the one thread are served as asking, with the question's own
 * words, whatever plain answer came after; his choice, sent as the app sends it (POST /api/v1/sessions/:id/messages with the
 * thread and the choice's words, no ask id), settles that question; an agent's read asks it too. What is stored stays stored.
 *
 * What's real: server, task store, threads store, the routes, the capture of his words. Mocked: constants; no CLI runs.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-kept-on-phone'))

import { WALNUT_HOME } from '../../src/constants.js'
import { requestResponseNow } from '../../src/core/org/request-response-switch.js'
import { mergeThread, patchThread, readThreads } from '../../src/core/org/threads-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const WHY = 'Larch is cheaper; oak lasts longer.', LATER = 'The soil came today.'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let server: Server, base = ''

const api = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Raw> => {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const json = await res.json().catch(() => ({})) as Raw
  expect(res.status, JSON.stringify(json)).toBeLessThan(300)
  return json
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  await api('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS } })
  await vi.waitFor(() => expect(requestResponseNow()).toBe(true), { timeout: 5000 })
}, 120_000)
afterAll(async () => { if (server) await stopServer(); vi.restoreAllMocks() })

describe.each([['answered', {}, 'Larch or oak for the raised bed?'], ['done', { done: true }, 'Larch or oak for the garden gate?']])('a plain answer written as %s after the question', (how, over, Q) => {
  it('the phone is served the question with its choices, and his choice from it settles that question', async () => {
    const node = (await addTask({ title: `Raised beds ${how}`, project: 'Garden' })).task.id, sid = randomUUID(), id = `th-${how === 'done' ? 'd' : 'a'}00000000001`
    await updateTaskRaw(node, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    await createSessionRecord(sid, node, 'Garden', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped' })
    await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [{ id, title: 'Raised bed', titled: true, state: 'answered', by: `task:${node}`, tno: 1, createdAt: ago(90), updatedAt: ago(80), messages: [{ id: 'tm-000000000001', at: ago(60), text: 'How is the bed?', via: 'chat', req: 1, round: 'A' }] }] }))
    const write = (patch: Raw) => patchThread(node, id, patch as never, `task:${node}`, { sid, host: '__local__' }, { author: true } as never)
    await write({ state: 'needs', ask: Q, reply: WHY, options: ['Larch', 'Oak'], user_kind: 'user_own', user_kind_why: 'It is his garden.' })
    const asked = (await readThreads(node)).threads[0] as Raw
    await write({ state: 'answered', reply: LATER, ...over })
    const kept = (await readThreads(node)).threads[0] as Raw
    expect(kept.state).not.toBe('needs')

    const list = async (headers?: Record<string, string>) => (await api('GET', `/api/v1/tasks/${node}/threads?open=1&answer_max=200`, undefined, headers)).threads.find((t: Raw) => t.id === id) as Raw
    const one = async () => (await api('GET', `/api/v1/tasks/${node}/threads/${id}`)).thread as Raw
    for (const t of [await list(), await one()]) {
      expect(t).toMatchObject({ state: 'needs', ask: Q, askId: asked.askId, reply: WHY, needsAt: asked.needsAt, status5: { thread: 'decide' }, storedAs: { state: kept.state, reply: LATER } })
      expect(t.options.map((o: Raw) => o.label)).toEqual(['Larch', 'Oak'])
    }
    // The app draws the buttons on a list that says so.
    expect((await list()).one_card).toBe(true)
    // The plain answer is still there, a message of its own.
    expect(JSON.stringify((await one()).messages)).toContain(LATER)
    const agents = await list({ 'x-walnut-caller-sid': sid })
    expect(agents, 'an agent reads what is stored').toMatchObject({ state: kept.state, reply: LATER })
    expect(agents).not.toHaveProperty('storedAs')
    expect((await readThreads(node)).threads[0], 'reading stores no asked shape').toEqual(kept)

    await api('POST', `/api/v1/sessions/${sid}/messages`, { text: 'Oak', messageId: `qm-${randomUUID()}`, threadId: id })
    await vi.waitFor(async () => expect(((await readThreads(node)).threads[0] as Raw).messages[0].replies.find((r: Raw) => r.kind === 'ask').acted).toMatchObject({ how: 'choice', pick: { label: 'Oak' } }), { timeout: 15_000, interval: 200 })
    const after = await list()
    expect(after.state).not.toBe('needs')
    expect(after).not.toHaveProperty('storedAs')
    expect(after.options).toBeUndefined()
  }, 60_000)
})

describe('a card that keeps two questions, and an agent that puts one of them again', () => {
  const PAINT = 'Green or white for the door?', SOW = 'When do we sow the carrots?'
  it('with no word of which, it is written and the receipt names the others; the call it gives ends the older one, and his choice then ends the question whole', async () => {
    const node = (await addTask({ title: 'Door and carrots', project: 'Garden' })).task.id, sid = randomUUID(), by = `task:${node}` as const
    await updateTaskRaw(node, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    await createSessionRecord(sid, node, 'Garden', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped' })
    const card = (id: string, title: string, req: number) => ({ id, title, titled: true, state: 'working', by, tno: req, createdAt: ago(90), updatedAt: ago(90), messages: [{ id: `tm-${id.slice(3)}`, at: ago(90), text: title, via: 'chat', req }] })
    await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [card('th-b00000000001', 'The door', 1), card('th-b00000000002', 'The carrots', 2)] }))
    const puts = (id: string, ask: string, options: string[]) => patchThread(node, id, { state: 'needs', ask, reply: 'Both ways work.', options, user_kind: 'user_own', user_kind_why: 'It is his garden.' } as never, by, { sid, host: '__local__' }, { author: true } as never)
    await puts('th-b00000000001', PAINT, ['Green', 'White'])
    const sow = (await puts('th-b00000000002', SOW, ['In April', 'In May'])).askId!
    await mergeThread(node, 'th-b00000000002', 'th-b00000000001', by, { sameDecision: true } as never)
    const now = async () => (await readThreads(node)).threads.find((t) => t.id === 'th-b00000000001') as Raw
    const open = async () => ((await now()).messages as Raw[]).flatMap((m) => m.replies ?? []).filter((r: Raw) => r.kind === 'ask' && !r.acted).map((r: Raw) => r.ask).sort()
    expect(await open()).toEqual([PAINT, SOW])

    const sends = async (body: Raw) => (await api('PATCH', `/api/v1/tasks/${node}/threads/th-b00000000001`, body, { 'x-walnut-caller-sid': sid })) as Raw
    const receipt = await sends({ state: 'needs', ask: SOW, reply: 'The soil is warm now, so both months work.', options: ['In April', 'In May'], user_kind: 'user_own', user_kind_why: 'It is his garden.' })
    expect(await open()).toEqual([PAINT, SOW, SOW])
    for (const part of [`${sow} "${SOW}"`, PAINT, 'thread_update {"id":"th-b00000000001","supersedes":["ask-']) expect(receipt.card_note).toContain(part)

    expect(JSON.stringify(await sends({ supersedes: [sow] }))).not.toContain('took nothing off')
    expect(await open()).toEqual([PAINT, SOW])
    await api('POST', `/api/v1/sessions/${sid}/messages`, { text: 'In April', messageId: `qm-${randomUUID()}`, threadId: 'th-b00000000001' })
    await vi.waitFor(async () => expect(await open()).toEqual([PAINT]), { timeout: 15_000, interval: 200 })
  }, 60_000)
})
