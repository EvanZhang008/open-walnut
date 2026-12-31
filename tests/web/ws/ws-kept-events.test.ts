/**
 * The live socket (src/web/ws/handler.ts broadcastEvent) for the threads a task keeps private: a program's socket (a
 * session's, the CLI's, an automation's) gets each event cut by the threads kept from it (core/org/thread-kept-read.ts),
 * in order; his own socket gets it as it is and at once, never waiting for that cut. Without this, any program on his
 * machine read every private task's question in the stream the page draws from. And what the cut costs per event with
 * 20 such sockets. Made-up garden data; the index of what is kept is handed in.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import { WebSocket } from 'ws'

// While `held` is set, the index of what is kept is not read yet: the cut waits for as long as the test holds it.
const gate = vi.hoisted(() => ({ held: null as Promise<void> | null }))
vi.mock('../../../src/core/org/thread-kept-read.js', async (orig) => ({
  ...(await orig() as object),
  keptIndexFor: async () => {
    if (gate.held) await gate.held
    return { reader: '', nodes: new Set(['mrose0bd-0001']), threads: new Set(['th-aaaaaaaaaaa1']), own: new Set<string>() }
  },
}))

import { attachWss, broadcastEvent, closeWss, programSendsSettled } from '../../../src/web/ws/handler.js'
import { keptListWords } from '../../../src/core/org/thread-kept-read.js'

let server: HttpServer
let port = 0
const EVENT = { taskId: 'mrose0bd-0001', task: { id: 'mrose0bd-0001', title: 'Rose bed', phase: 'IN_PROGRESS', user_status: { state: 'needs', ask: 'Slate or wood for the pond lid?' } } }
const THREAD = { taskId: 'mfence00-0002', thread: { id: 'th-aaaaaaaaaaa1', title: 'Lid over the deep water' } }

beforeAll(async () => {
  server = createServer()
  attachWss(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => { const a = server.address(); port = typeof a === 'object' && a ? a.port : 0; r() }))
})
afterAll(async () => {
  closeWss()
  await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())))
})

interface Sock { ws: WebSocket; got: Array<{ name: string; data: unknown; at: number }> }
async function open(headers: Record<string, string> = {}): Promise<Sock> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers })
  const got: Sock['got'] = []
  ws.on('message', (d) => { const f = JSON.parse(d.toString()) as { type: string; name: string; data: unknown }; if (f.type === 'event' && f.name.startsWith('test:')) got.push({ name: f.name, data: f.data, at: Date.now() }) })
  await new Promise<void>((r, j) => { ws.once('open', () => r()); ws.once('error', j) })
  return { ws, got }
}
const program = () => open({ 'x-walnut-caller-sid': 'a-session' })
const until = (cond: () => boolean) => vi.waitFor(() => expect(cond()).toBe(true), { timeout: 5000 })

describe('the live socket and private threads', () => {
  it('a program\'s socket gets the event without the words of the private task\'s threads; his gets it whole', async () => {
    const [his, prog] = [await open(), await program()]
    broadcastEvent('test:task', EVENT)
    broadcastEvent('test:thread', THREAD)
    await programSendsSettled()
    await until(() => his.got.length >= 2 && prog.got.length >= 2)
    expect(his.got.map((g) => g.data)).toEqual([EVENT, THREAD])
    expect(JSON.stringify(prog.got)).not.toMatch(/Slate or wood|Lid over the deep water/)
    expect(prog.got.map((g) => g.data)).toEqual([
      { taskId: 'mrose0bd-0001', task: { id: 'mrose0bd-0001', title: 'Rose bed', phase: 'IN_PROGRESS', user_status: { state: 'needs' }, kept_private: keptListWords('mrose0bd-0001') } },
      { taskId: 'mfence00-0002', thread: { id: 'th-aaaaaaaaaaa1' }, kept_private: 'Thread th-aaaaaaaaaaa1 is kept private by its task.' },
    ])
    his.ws.close(); prog.ws.close()
  })

  it('his socket never waits for the cut; a program\'s gets its events in order', async () => {
    let release!: () => void
    gate.held = new Promise<void>((r) => { release = r })
    const [his, prog] = [await open(), await program()]
    for (let i = 0; i < 5; i++) broadcastEvent(`test:n${i}`, { n: i })
    // The cut is held for as long as the test likes: his socket has every event, the program's none yet.
    await until(() => his.got.length >= 5)
    expect([his.got.length, prog.got.length]).toEqual([5, 0])
    gate.held = null
    release()
    await programSendsSettled()
    await until(() => prog.got.length >= 5)
    expect(prog.got.map((g) => g.name)).toEqual(['test:n0', 'test:n1', 'test:n2', 'test:n3', 'test:n4'])
    his.ws.close(); prog.ws.close()
  })

  it('one event that cannot be sent stops none after it for programs', async () => {
    const prog = await program()
    broadcastEvent('test:bad', { n: 10n })
    for (let i = 0; i < 3; i++) broadcastEvent(`test:ok${i}`, { n: i })
    await programSendsSettled()
    await until(() => prog.got.length >= 3)
    expect(prog.got.map((g) => g.name)).toEqual(['test:ok0', 'test:ok1', 'test:ok2'])
    prog.ws.close()
  })

  it('every event reaches 20 programs\' sockets, its cost printed', async () => {
    const progs = await Promise.all(Array.from({ length: 20 }, () => program()))
    const N = 200
    const t0 = performance.now()
    for (let i = 0; i < N; i++) broadcastEvent('test:cost', EVENT)
    await programSendsSettled()
    const ms = (performance.now() - t0) / N
    console.log(`kept socket cut: ${ms.toFixed(3)} ms per event for 20 programs' sockets`) // wall-clock-ok: printed for the record, never asserted
    await until(() => progs.every((p) => p.got.length >= N))
    expect(progs.every((p) => p.got.length === N)).toBe(true)
    for (const p of progs) p.ws.close()
  })
})
