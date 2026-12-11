/**
 * The WS client after a server restart close (1012, src/web/ws/handler.ts closeWss) or a handover's (4003,
 * src/web/handover/quiesce.ts):
 * it reconnects at once, then retries every 250 ms with no backoff growth for up to
 * 20 s, after which the plain backoff resumes; a successful open ends the fast window.
 * RPCs sent while the socket is down wait in the pre-open queue and go out on open.
 *
 * The real WS client over a stand-in WebSocket and fake timers; nothing else is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeSocket {
  readyState: number
  url: string
  sent: string[]
  send(b: string): void
  close(): void
  onopen: (() => void) | null
  onclose: ((ev: { code: number; reason: string }) => void) | null
  onerror: (() => void) | null
  onmessage: ((ev: { data: string }) => void) | null
}

let sockets: FakeSocket[]

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  sockets = []
  const Fake = function (this: unknown, url: string) {
    const s: FakeSocket = {
      readyState: 0, url, sent: [], send(b: string) { s.sent.push(b) }, close: () => {},
      onopen: null, onclose: null, onerror: null, onmessage: null,
    }
    sockets.push(s)
    return s
  } as unknown as typeof WebSocket
  ;(Fake as unknown as { OPEN: number }).OPEN = 1
  vi.stubGlobal('WebSocket', Fake)
  vi.stubGlobal('window', { location: { protocol: 'http:', host: '127.0.0.1:3999', href: 'http://127.0.0.1:3999/', origin: 'http://127.0.0.1:3999', reload: vi.fn() } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function load() {
  const { wsClient } = await import('@/api/ws')
  wsClient.connect()
  open(0)
  return wsClient
}
function open(i: number) { sockets[i]!.readyState = 1; sockets[i]!.onopen?.() }
function close(i: number, code: number) { sockets[i]!.readyState = 3; sockets[i]!.onclose?.({ code, reason: '' }) }
/** A connect attempt the dark port refuses: the browser reports it as a 1006 close. */
function refuse(i: number) { close(i, 1006) }

describe('the WS client on a server restart close (1012)', () => {
  it('reconnects at once, then every 250 ms while the port is dark, and the open ends it', async () => {
    const ws = await load()
    close(0, 1012)
    expect(ws.lastClose).toMatchObject({ code: 1012, codeDesc: 'server restart' })
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(2)
    // Four refused tries: each next one 250 ms later, never longer.
    for (let i = 1; i <= 4; i++) {
      refuse(i)
      await vi.advanceTimersByTimeAsync(249)
      expect(sockets).toHaveLength(i + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(sockets).toHaveLength(i + 2)
    }
    open(5)
    expect(ws.state).toBe('connected')
    // The window ended with the open: a plain drop now waits the reset backoff (1 s).
    refuse(5)
    await vi.advanceTimersByTimeAsync(999)
    expect(sockets).toHaveLength(6)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(7)
  })

  it('after 20 s of refused tries the plain backoff resumes, from 1 s', async () => {
    await load()
    close(0, 1012)
    await vi.advanceTimersByTimeAsync(0)
    const start = Date.now()
    // Refuse every try until a 250 ms step brings no new one: the window ran out.
    for (let guard = 0; guard < 200; guard++) {
      refuse(sockets.length - 1)
      const before = sockets.length
      await vi.advanceTimersByTimeAsync(250)
      if (sockets.length === before) break
    }
    const elapsed = Date.now() - start
    expect(elapsed).toBeGreaterThanOrEqual(20_000)
    expect(elapsed).toBeLessThanOrEqual(20_500) // wall-clock-ok: Date is the fake clock vi.useFakeTimers drives
    expect(sockets.length).toBeGreaterThan(75)
    // Past the window: the next tries wait 1 s, then 2 s.
    const n = sockets.length
    await vi.advanceTimersByTimeAsync(749)
    expect(sockets).toHaveLength(n)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(n + 1)
    refuse(n)
    await vi.advanceTimersByTimeAsync(1999)
    expect(sockets).toHaveLength(n + 1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(n + 2)
  })

  it('an RPC sent while the server restarts waits and goes out once on the new socket', async () => {
    const ws = await load()
    close(0, 1012)
    const p = ws.sendRpc('tasks:list', {})
    await vi.advanceTimersByTimeAsync(0)
    refuse(1)
    await vi.advanceTimersByTimeAsync(250)
    open(2)
    expect(sockets[1]!.sent).toHaveLength(0)
    expect(sockets[2]!.sent).toHaveLength(1)
    const req = JSON.parse(sockets[2]!.sent[0]!) as { id: string; method: string }
    expect(req.method).toBe('tasks:list')
    sockets[2]!.onmessage?.({ data: JSON.stringify({ type: 'res', id: req.id, ok: true, payload: { ok: 1 } }) })
    await expect(p).resolves.toEqual({ ok: 1 })
  })

  it('a handover close (4003) reconnects at once, and a try the new server\'s gate is slow to answer is retried every 250 ms', async () => {
    const ws = await load()
    close(0, 4003)
    expect(ws.lastClose).toMatchObject({ code: 4003, codeDesc: 'server handover (the next version took over)' })
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(2)
    refuse(1)
    await vi.advanceTimersByTimeAsync(250)
    expect(sockets).toHaveLength(3)
    // The RPC sent meanwhile waits for the socket the gate lets through.
    const p = ws.sendRpc('tasks:list', {})
    open(2)
    const req = JSON.parse(sockets[2]!.sent[0]!) as { id: string }
    sockets[2]!.onmessage?.({ data: JSON.stringify({ type: 'res', id: req.id, ok: true, payload: 7 }) })
    await expect(p).resolves.toBe(7)
  })

  it('a plain drop (1006) keeps the growing backoff; 4001 still reconnects at 0 ms with the backoff reset', async () => {
    await load()
    close(0, 1006)
    await vi.advanceTimersByTimeAsync(999)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(2)
    refuse(1)
    await vi.advanceTimersByTimeAsync(1999)
    expect(sockets).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(3)
    open(2)
    close(2, 4001)
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(4)
    // A refused try after a 4001 is not a restart: the reset backoff (1 s), not 250 ms.
    refuse(3)
    await vi.advanceTimersByTimeAsync(250)
    expect(sockets).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(750)
    expect(sockets).toHaveLength(5)
  })
})
