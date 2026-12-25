/**
 * An over-budget line says which socket events and which API answers the page handled during the
 * measure, by name and time (web/src/utils/frame-work.ts), not only that the longest script was the
 * socket's `onmessage` or an answer's promise. Pinned here: the names are the code's own, and the
 * time runs to the end of the script the browser reported, for the steps after a handler are where
 * an answer's work is done.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ROUTE_HEADER } from '../../src/lib/route-header'
import { RPC_METHODS } from '../../web/src/api/rpc-methods'
import { loafRec, readFrameTiming, setFrameTimingForTests } from '../../web/src/utils/frame-timing'
import { noteWork, resetFrameWorkForTests, workFields } from '../../web/src/utils/frame-work'

interface Socket { readyState: number; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; close: () => void; send: (s: string) => void }
let clock = 0
beforeEach(() => { clock = 1_000; resetFrameWorkForTests(); vi.spyOn(performance, 'now').mockImplementation(() => clock) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); setFrameTimingForTests({ event: false, loaf: false }) })

describe('what the page handled during a slow measure', () => {
  it('adds up by name, the longest three first, and leaves out what took no time and what was before or after', () => {
    noteWork('event', 'session:started', 100, 190)
    noteWork('event', 'session:text-delta', 1_000, 1_020)
    noteWork('event', 'session:text-delta', 1_030, 1_050)
    noteWork('rpc', 'session:send', 1_060, 1_150)
    noteWork('event', 'task:updated', 1_160, 1_168)
    noteWork('event', 'config:changed', 1_170, 1_177)
    noteWork('event', 'notes:updated', 1_178, 1_179)
    noteWork('api', 'GET /api/v1/tasks/:id', 1_180, 1_300)
    noteWork('event', 'session:ended', 1_400, 1_500)
    expect(workFields(1_000, 1_350, [])).toEqual({
      wsEvents: ['rpc session:send x1 (90ms)', 'session:text-delta x2 (40ms)', 'task:updated x1 (8ms)'],
      apiAnswers: ['GET /api/v1/tasks/:id x1 (120ms)'],
    })
    expect(workFields(2_000, 2_100, [])).toEqual({})
  })

  it('times each to the end of its script, and two in one script are told apart', () => {
    noteWork('api', 'GET /api/v1/org', 1_002, 1_006)
    noteWork('rpc', 'session:get-queue', 1_201, 1_203)
    noteWork('event', 'session:result', 1_240, 1_244)
    setFrameTimingForTests({ event: false, loaf: true }, [], [loafRec({ startTime: 1_000, duration: 320, scripts: [
      { startTime: 1_000, duration: 150 }, { startTime: 1_200, duration: 100 },
    ] } as unknown as PerformanceEntry)])
    expect(readFrameTiming({ t0: 990, frameAt: 1_310, painted: 1_320 })).toMatchObject({
      apiAnswers: ['GET /api/v1/org x1 (148ms)'],
      wsEvents: ['session:result x1 (60ms)', 'rpc session:get-queue x1 (39ms)'],
    })
  })

  it('says it where the browser reports no frames too, by the handlers\' own time', () => {
    noteWork('event', 'session:result', 1_010, 1_050)
    expect(readFrameTiming({ t0: 1_000, frameAt: 1_060, painted: 1_070 })).toEqual({ wsEvents: ['session:result x1 (40ms)'] })
  })

  it('keeps a fixed number of them', () => {
    for (let i = 0; i < 2_000; i++) noteWork('event', 'session:text-delta', 1_000 + i, 1_000 + i + 1)
    expect(workFields(0, 10_000, [])).toEqual({ wsEvents: ['session:text-delta x512 (512ms)'] })
  })
})

describe('the socket names a frame by what the code holds', () => {
  it('an event the page listens for, a method it calls; any other is `other`', async () => {
    vi.resetModules()
    const sockets: Socket[] = []
    const sent: Array<{ id: string; method: string }> = []
    const Fake = function () {
      const s: Socket = { readyState: 1, onopen: null, onmessage: null, close: () => {}, send: (t) => { sent.push(JSON.parse(t)) } }
      sockets.push(s)
      return s
    } as unknown as typeof WebSocket
    ;(Fake as unknown as { OPEN: number }).OPEN = 1
    vi.stubGlobal('WebSocket', Fake)
    vi.stubGlobal('window', { location: { protocol: 'http:', host: 'localhost' } })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
    const { wsClient } = await import('@/api/ws')
    const { workFields: read } = await import('@/utils/frame-work')
    wsClient.connect()
    const socket = sockets[0]!
    socket.onopen?.()
    const from = clock
    wsClient.onEvent('session:result', () => { clock += 40 })
    // As a terminal's own output: its name ends in a value, here one a pattern could take for a word.
    wsClient.onEvent('terminal:data:zebra-plan', () => { clock += 55 })
    wsClient.subscribeAll((name) => { if (name.startsWith('zebra')) clock += 30 })
    const frame = (f: unknown) => { socket.onmessage!({ data: JSON.stringify(f) }) }
    frame({ type: 'event', name: 'session:result', data: { sessionId: 'zebra' }, seq: 1 })
    frame({ type: 'event', name: 'terminal:data:zebra-plan', data: 'x', seq: 3 })
    frame({ type: 'event', name: 'zebra-app:plan', data: {}, seq: 2 })
    expect(read(from, clock, [])).toEqual({ wsEvents: ['terminal:data x1 (55ms)', 'session:result x1 (40ms)', 'other x1 (30ms)'] })
    const answers = ++clock
    void wsClient.sendRpc('session:get-queue', { sessionId: 'zebra' })
    void wsClient.sendRpc('zebra:plan', {})
    for (const { id, method } of sent.filter((s) => /queue|zebra/.test(s.method))) {
      const parse = JSON.parse
      const slow = vi.spyOn(JSON, 'parse').mockImplementation((t: string) => { clock += method === 'zebra:plan' ? 7 : 20; return parse(t) })
      frame({ type: 'res', id, ok: true, payload: {} })
      slow.mockRestore()
    }
    expect(read(answers, clock, [])).toEqual({ wsEvents: ['rpc session:get-queue x1 (20ms)', 'rpc other x1 (7ms)'] })
    wsClient.disconnect()
  })

  it('a listener\'s name holds a value after two whole words or not at all', () => {
    const web = path.resolve(__dirname, '../../web/src')
    const built: string[] = []
    const wrong: string[] = []
    let literal = 0
    for (const f of fs.readdirSync(web, { recursive: true }).map(String).filter((x) => /\.tsx?$/.test(x))) {
      for (const m of fs.readFileSync(path.join(web, f), 'utf8').matchAll(/\b(?:use|on)\w*Event(?:<[^()]*>)?\(\s*('[^']*'|"[^"]*"|`[^`]*`)(\s*\+)?/g)) {
        const name = m[1]!.slice(1, -1)
        if (m[2] || name.includes('${')) {
          built.push(name)
          if (m[2] || !/^[a-z]+(?:-[a-z]+)*:[a-z]+(?:-[a-z]+)*:\$\{/.test(name)) wrong.push(`${f}: ${name}`)
        } else if (/^_?[a-z]+(?:-[a-z]+)*(?::[a-z]+(?:-[a-z]+)*)?$/.test(name)) literal++
        else wrong.push(`${f}: ${name}`)
      }
    }
    expect(literal).toBeGreaterThan(80)
    expect(built.sort()).toEqual(['terminal:data:${key}', 'terminal:exit:${key}'])
    expect(wrong, 'the line says the first two words of an event (utils/frame-work.ts kindOf): put the value third').toEqual([])
  })

  it('every method the page calls by name is listed, and none that it does not', () => {
    const web = path.resolve(__dirname, '../../web/src')
    const called = new Set<string>()
    for (const f of fs.readdirSync(web, { recursive: true }).map(String).filter((x) => /\.tsx?$/.test(x))) {
      for (const m of fs.readFileSync(path.join(web, f), 'utf8').matchAll(/sendRpc\s*(?:<[^()]*>)?\(\s*'([^']+)'/g)) called.add(m[1]!)
    }
    expect(called.size).toBeGreaterThan(15)
    expect([...RPC_METHODS].sort()).toEqual([...called].sort())
  })
})

describe('a note that fails costs nothing but itself', () => {
  afterEach(() => { vi.doUnmock('@/utils/frame-work'); vi.resetModules() })
  it('an answer with no headers is still the answer, asked for once', async () => {
    const { apiGet } = await import('../../web/src/api/client')
    const asked = vi.fn(async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => '{"a":1}' }))
    vi.stubGlobal('fetch', asked)
    expect(await apiGet('/api/v1/org')).toEqual({ a: 1 })
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('a frame is handled and an answer given when the note throws', async () => {
    vi.resetModules()
    const note = vi.fn(() => { throw new Error('the ring is gone') })
    vi.doMock('@/utils/frame-work', () => ({ noteWork: note, workFields: () => ({}) }))
    const sockets: Socket[] = []
    const Fake = function () { const s: Socket = { readyState: 1, onopen: null, onmessage: null, close: () => {}, send: () => {} }; sockets.push(s); return s } as unknown as typeof WebSocket
    ;(Fake as unknown as { OPEN: number }).OPEN = 1
    vi.stubGlobal('WebSocket', Fake)
    vi.stubGlobal('window', { location: { protocol: 'http:', host: 'localhost' } })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"a":1}', { status: 200 })))
    const { wsClient } = await import('@/api/ws')
    const { apiGet } = await import('@/api/client')
    wsClient.connect()
    sockets[0]!.onopen?.()
    const got: unknown[] = []
    wsClient.onEvent('session:result', (d) => got.push(d))
    expect(() => sockets[0]!.onmessage!({ data: JSON.stringify({ type: 'event', name: 'session:result', data: 1, seq: 1 }) })).not.toThrow()
    expect(got).toEqual([1])
    expect(await apiGet('/api/v1/org')).toEqual({ a: 1 })
    expect(note).toHaveBeenCalledTimes(2)
    wsClient.disconnect()
  })
})

describe('an API answer is named by the server\'s template', () => {
  it('never by the path the page asked for; `unnamed` when the answer names none', async () => {
    const { apiGet } = await import('../../web/src/api/client')
    const headers: Array<Record<string, string>> = [{ [ROUTE_HEADER]: '/api/v1/projects/:name' }, {}]
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"a":1}', { status: 200, headers: { 'Content-Type': 'application/json', ...headers.shift() } })))
    const parse = JSON.parse
    vi.spyOn(JSON, 'parse').mockImplementation((t: string) => { clock += 30; return parse(t) })
    const { workFields: read, resetFrameWorkForTests: reset } = await import('@/utils/frame-work')
    reset()
    const from = clock
    await apiGet('/api/v1/projects/Zebra')
    await apiGet('/api/v1/projects/Zebra', { q: 'zebra' })
    const { apiAnswers } = read(from, clock, []) as { apiAnswers: string[] }
    expect([...apiAnswers].sort()).toEqual(['GET /api/v1/projects/:name x1 (30ms)', 'GET unnamed x1 (30ms)'])
  })
})
