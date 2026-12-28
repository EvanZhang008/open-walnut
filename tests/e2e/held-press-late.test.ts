/**
 * A press his page kept while Walnut was away, on a real server (2026-12-28; web/src/api/kept-writes.ts,
 * src/core/org/held-press.ts): sent late with `pressed_ago`, it counts where the card is as he saw it,
 * is refused in plain words where the card moved on, and changes nothing twice. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-held-press-late'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { QUESTION_CHANGED } from '../../src/core/org/box-ref.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let base = ''
let lead = ''
const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString()
const [READ, NEWS, ASKS, MOVED] = ['th-0000000b7e01', 'th-0000000b7e02', 'th-0000000b7e03', 'th-0000000b7e04']
/** How long ago he pressed. */
const AGO = 30 * 60_000
const told = (id: string) => ({ id, title: `Bed ${id.slice(-1)}`, titled: true, state: 'answered', createdAt: at(-90), updatedAt: at(-60), by: 'task:lead', reply: 'The beds are mulched.', replyAt: at(-60),
  messages: [{ id: `tm-${id.slice(3)}`, at: at(-80), text: 'Shall we mulch?', via: 'chat', answer: { text: 'Yes.', at: at(-75), part: true }, readAt: at(-70) }] })
const asking = (id: string) => ({ ...told(id), state: 'needs', needsAt: at(-60), ask: 'Which wood goes on the fence?', askId: 'ask-aaaa11', reply: 'Larch is cheaper.', options: [{ id: 'o1', label: 'Larch' }, { id: 'o2', label: 'Oak' }] })
const read = async (id: string): Promise<OrgThread> => (await store.readThreads(lead)).threads.find((t) => t.id === id)!
const send = (method: string, url: string, body: object, op: string) => fetch(`${base}/api/v1/tasks/${lead}/threads${url}`, { method, headers: { 'content-type': 'application/json', 'x-walnut-op-id': op }, body: JSON.stringify(body) })
const op = (n: number) => `0b7e0000-0000-4000-8000-00000000000${n}`

beforeAll(async () => {
  lead = (await ensureProjectLead('Allotment')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${lead}.json`), JSON.stringify({ version: 1, taskId: lead, threads: [told(READ), told(NEWS), asking(ASKS), asking(MOVED)] }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 60_000)
afterAll(() => stopServer())

describe('a press kept while Walnut was away', () => {
  it('his Acknowledge of a card as he saw it closes it, and the same press again changes nothing', async () => {
    const press = { close: 'acked', pressed_ago: AGO }
    const first = await send('PATCH', `/${READ}`, press, op(1))
    expect(first.status).toBe(200)
    const closed = await read(READ)
    expect(closed.closed).toBeTruthy()
    const again = await send('PATCH', `/${READ}`, press, op(1))
    expect(again.status).toBe(200)
    expect(await read(READ)).toEqual(closed)
  })

  it('the node wrote meanwhile: his Acknowledge and his Snooze leave the card with him', async () => {
    await store.patchThread(lead, NEWS, { reply: 'The beds are mulched, and the left one has a slug.' }, `task:${lead}`)
    for (const [i, body] of [{ close: 'acked' }, { snooze: '4h' }].entries()) {
      const res = await send('PATCH', `/${NEWS}`, { ...body, pressed_ago: AGO }, op(2 + i))
      expect(res.status).toBe(409)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('thread_changed')
    }
    const t = await read(NEWS)
    expect([t.closed, t.snoozedUntil]).toEqual([undefined, undefined])
  })

  it('his pick answers the question he saw while it waits', async () => {
    const res = await send('POST', '', { text: 'Oak', thread: ASKS, ask_id: 'ask-aaaa11', threadPick: 'Oak', key: 'pr-1', pressed_ago: AGO }, op(4))
    expect(res.status).toBeLessThan(300)
    expect((await read(ASKS)).messages.map((m) => m.text)).toEqual(['Shall we mulch?', 'Oak'])
  })

  it('another question took its place: his pick is not put on it, and he is told', async () => {
    await store.patchThread(lead, MOVED, { state: 'needs', ask: 'Who carries the boards in?', reply: 'Two people are free.', options: [{ label: 'Ann' }, { label: 'Oak' }], user_kind: 'spending', user_kind_why: 'one of them costs more' } as never, `task:${lead}`)
    const res = await send('POST', '', { text: 'Oak', thread: MOVED, ask_id: 'ask-aaaa11', threadPick: 'Oak', key: 'pr-2', pressed_ago: AGO }, op(5))
    expect(res.status).toBe(409)
    expect(JSON.stringify(await res.json())).toContain(QUESTION_CHANGED)
    // Words with no option named would answer the new question too.
    expect((await send('POST', '', { text: 'The oak, please', thread: MOVED, key: 'pr-3', pressed_ago: AGO }, op(6))).status).toBe(409)
    const t = await read(MOVED)
    expect(t.messages.map((m) => m.text)).toEqual(['Shall we mulch?'])
    expect(t.state).toBe('needs')
  })
})
