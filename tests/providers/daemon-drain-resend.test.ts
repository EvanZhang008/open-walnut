/**
 * A request in flight to a daemon shutting down for a swap waits for the next daemon and goes
 * on by itself (2026-11-10: a 6.6 MB attachment stopped at 0% with "internal daemon error handling
 * upload.part: Daemon is shutting down; retry after reconnecting" and a Retry button, in the
 * second a deploy replaced the Mac's daemon). The loop itself, then the server's connection to
 * a daemon end to end (a refusal, the socket closing, the next daemon), then the bridge.
 */
import { EventEmitter } from 'node:events'
import { createServer } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('daemon-drain-resend', { CLOUD_MODE: true }))
import {
  RESEND_AFTER_ANY_LOSS, RESEND_LOST_BY_ID, neverTaken, DRAIN_RESEND_EXEMPT, DRAIN_RESEND_MAX_MS, DRAIN_WAIT_SLICE_MS, daemonSwapExpected, expectDaemonSwap, isDaemonDrainRefusal, resendThroughSwap, resendsAfter, wakeHostLink, waitHostLink, type SwapLink,
} from '../../src/providers/daemon-drain-resend.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { SWAP_AHEAD_EVENT } from '../../src/providers/daemon-repeatable-commands.js'
import { attachBridge, bridgeRequest, closeAllBridges } from '../../src/web/ws/bridge-registry.js'

const REFUSAL = (cmd: string) => ({ ok: false, error: `internal daemon error handling ${cmd}: Daemon is shutting down; retry after reconnecting` })

/** A link that answers from a script: each entry is a reply, or an error to throw. */
function scripted(steps: Array<Record<string, unknown> | Error>, opts: { swap?: boolean; redials?: boolean } = {}) {
  let refusedAt = 0
  const tries: number[] = []
  const link: SwapLink<Record<string, unknown>> = {
    once: async () => {
      tries.push(Date.now())
      const step = steps.shift()
      if (!step) throw new Error('script ran out')
      if (step instanceof Error) throw step
      return step
    },
    failure: (err) => ((err as { kind?: string }).kind === 'no-link' ? 'no-link' : (err as { kind?: string }).kind === 'lost' ? 'lost' : null),
    swapUnderway: () => opts.swap === true || Date.now() - refusedAt < 60_000,
    ...(opts.redials === undefined ? {} : { redials: () => opts.redials! }),
    noteRefusal: () => { refusedAt = Date.now() },
    waitLink: (ms) => waitHostLink('test-link', ms, () => false),
  }
  return { link, tries }
}
const fail = (kind: 'no-link' | 'lost' | 'other') => Object.assign(new Error(kind), { kind })

afterEach(() => { closeAllBridges(); vi.useRealTimers() })

describe('the resend loop', () => {
  it('reads the drain refusal by its words or its kind, never another error', () => {
    expect(isDaemonDrainRefusal(REFUSAL('upload.part'))).toBe(true)
    expect(isDaemonDrainRefusal({ ok: false, error: 'upload.part failed: Daemon is shutting down; retry after reconnecting', code: 'shutting_down' })).toBe(true)
    expect(isDaemonDrainRefusal({ ok: false, error: 'internal daemon error handling upload.part: The Walnut server here is shutting down; retry after reconnecting' })).toBe(true)
    expect(isDaemonDrainRefusal({ ok: false, errorKind: 'daemon_draining' })).toBe(true)
    expect(isDaemonDrainRefusal({ ok: false, error: 'Daemon has active operations; retry after they finish' })).toBe(false)
    expect(isDaemonDrainRefusal({ ok: false, error: 'not found' })).toBe(false)
    expect(isDaemonDrainRefusal({ ok: true, error: 'Daemon is shutting down; retry after reconnecting' })).toBe(false)
    expect(isDaemonDrainRefusal(null)).toBe(false)
  })

  it('sends a refused command again and answers what the next daemon says', async () => {
    const { link, tries } = scripted([REFUSAL('upload.part'), { ok: true, path: '/tmp/x' }])
    const pending = resendThroughSwap('upload.part', link, 30_000)
    setTimeout(() => wakeHostLink('test-link'), 20)
    expect(await pending).toEqual({ ok: true, path: '/tmp/x' })
    expect(tries).toHaveLength(2)
  })

  it('a refusal, then no link while the old daemon exits, then the new daemon: the command goes through', async () => {
    const { link, tries } = scripted([REFUSAL('fs.read'), fail('no-link'), fail('no-link'), { ok: true, content: 'x' }])
    const pending = resendThroughSwap('fs.read', link, 30_000)
    const wakes = setInterval(() => wakeHostLink('test-link'), 15)
    try {
      expect(await pending).toEqual({ ok: true, content: 'x' })
    } finally { clearInterval(wakes) }
    expect(tries).toHaveLength(4)
  })

  it('a reply lost in the swap is sent again only for a command the same done twice', async () => {
    expect(resendsAfter('fs.read', 'lost')).toBe(true)
    // A part the old daemon may still be appending is asked again by the browser, not here.
    expect(resendsAfter('upload.part', 'lost')).toBe(false)
    expect(resendsAfter('send', 'lost')).toBe(false)
    expect(resendsAfter('send', 'refused')).toBe(true)
    const again = scripted([fail('lost'), { ok: true }], { swap: true })
    setTimeout(() => wakeHostLink('test-link'), 10)
    expect(await resendThroughSwap('fs.read', again.link, 30_000)).toEqual({ ok: true })
    const once = scripted([fail('lost'), { ok: true }], { swap: true })
    await expect(resendThroughSwap('send', once.link, 30_000)).rejects.toThrow('lost')
    expect(once.tries).toHaveLength(1)
  })

  it('a read lost with no swap known of waits for a link that comes back by itself, and for no other', async () => {
    const wakes = setInterval(() => wakeHostLink('test-link'), 15)
    try {
      const back = scripted([fail('lost'), fail('no-link'), { ok: true, running: false }], { redials: true })
      expect(await resendThroughSwap('exec.read', back.link, 30_000)).toEqual({ ok: true, running: false })
      expect(back.tries).toHaveLength(3)
      for (const redials of [false, undefined]) {
        const gone = scripted([fail('lost'), { ok: true }], { redials })
        await expect(resendThroughSwap('exec.read', gone.link, 30_000)).rejects.toThrow('lost')
        expect(gone.tries).toHaveLength(1)
      }
      // What may have changed something stays lost; a read its caller has a copy for, or one that never went out, fails at once.
      for (const cmd of Object.keys(RESEND_AFTER_ANY_LOSS)) expect(resendsAfter(cmd, 'lost'), cmd).toBe(true)
      for (const [cmd, why] of [['send', 'lost'], ['exec.run', 'lost'], ['fs.read', 'lost'], ['exec.read', 'no-link']] as const) {
        const once = scripted([fail(why), { ok: true }], { redials: true })
        await expect(resendThroughSwap(cmd, { ...once.link, had: () => true }, 30_000)).rejects.toThrow(why)
        expect(once.tries).toHaveLength(1)
      }
    } finally { clearInterval(wakes) }
  })

  it('a run lost in a swap goes to the next daemon only where the host keeps its runs by id', async () => {
    const wakes = setInterval(() => wakeHostLink('test-link'), 15)
    const keeps = (yes: boolean) => ({ had: (cap: string) => yes && cap === RESEND_LOST_BY_ID['exec.run'] })
    try {
      // 2026-12-27 14:46:08Z: refused, sent again, and the old daemon closed its sockets under it.
      const run = scripted([REFUSAL('exec.run'), fail('lost'), fail('no-link'), { ok: true, running: true }])
      expect(await resendThroughSwap('exec.run', { ...run.link, ...keeps(true) }, 30_000)).toEqual({ ok: true, running: true })
      const old = scripted([REFUSAL('exec.run'), fail('lost'), { ok: true }])
      await expect(resendThroughSwap('exec.run', { ...old.link, ...keeps(false) }, 30_000)).rejects.toThrow('lost')
      expect(old.tries).toHaveLength(2)
      // A command the host knows by no id is never sent again once lost.
      const send = scripted([REFUSAL('send'), fail('lost'), { ok: true }])
      await expect(resendThroughSwap('send', { ...send.link, ...keeps(true) }, 30_000)).rejects.toThrow('lost')
      expect(send.tries).toHaveLength(2)
    } finally { clearInterval(wakes) }
  })

  it('a request no daemon took says so; one that was lost on its way, or answered with another error, does not', async () => {
    const end = async (steps: Array<Record<string, unknown> | Error>) => {
      const s = scripted(steps)
      return neverTaken(await resendThroughSwap('send', s.link, 120).then(() => null, (e: unknown) => e))
    }
    expect(await end([REFUSAL('send'), ...Array.from({ length: 10 }, () => fail('no-link'))])).toBe(true)
    expect(await end([fail('lost')])).toBe(false)
    expect(await end([REFUSAL('send'), fail('other')])).toBe(false)
    // Refused to the end of the caller's time: the refusal says it, unless a copy was lost before it.
    const last = async (steps: Array<Record<string, unknown> | Error>) => neverTaken(await resendThroughSwap('exec.run', { ...scripted(steps, { swap: true }).link, had: () => true }, 120))
    expect(await last(Array.from({ length: 10 }, () => REFUSAL('exec.run')))).toBe(true)
    expect(await last([fail('lost'), ...Array.from({ length: 10 }, () => REFUSAL('exec.run'))])).toBe(false)
  })

  it('no link and no swap fails at once, as before', async () => {
    const { link, tries } = scripted([fail('no-link')])
    await expect(resendThroughSwap('fs.read', link, 30_000)).rejects.toThrow('no-link')
    expect(tries).toHaveLength(1)
  })

  it('a command about the old daemon itself gets its refusal', async () => {
    for (const cmd of Object.keys(DRAIN_RESEND_EXEMPT)) {
      const { link, tries } = scripted([REFUSAL(cmd)])
      expect(await resendThroughSwap(cmd, link, 30_000)).toEqual(REFUSAL(cmd))
      expect(tries).toHaveLength(1)
    }
  })

  it('is bounded by the caller\'s own timeout: past it the last answer stands', async () => {
    // A daemon that refuses for ever: only the caller's 150 ms can end the loop, so a loop that
    // ignored it would outlast the test.
    let refusals = 0
    const endless: SwapLink<Record<string, unknown>> = {
      once: async () => { refusals++; return REFUSAL('fs.ls') },
      failure: () => null, swapUnderway: () => true, noteRefusal: () => {},
      waitLink: (ms) => waitHostLink('endless-link', ms, () => false),
    }
    expect(await resendThroughSwap('fs.ls', endless, 150)).toEqual(REFUSAL('fs.ls'))
    expect(refusals).toBeGreaterThanOrEqual(1)
    const gone = scripted([REFUSAL('fs.ls'), ...Array.from({ length: 10 }, () => fail('no-link'))])
    await expect(resendThroughSwap('fs.ls', gone.link, 150)).rejects.toThrow('no-link')
    // Each later try waits only for what is left of the caller's time.
    const budgets: number[] = []
    let n = 0
    await resendThroughSwap('fs.ls', {
      once: async (budget) => { budgets.push(budget); return n++ === 0 ? REFUSAL('fs.ls') : { ok: true } },
      failure: () => null, swapUnderway: () => true, noteRefusal: () => {},
      waitLink: (ms) => waitHostLink('budget-link', ms, () => false),
    }, 400)
    expect(budgets[0]).toBe(400)
    expect(budgets[1]).toBeLessThan(400)
  })

  it('a link that reads up while its socket still closes never spins the loop', async () => {
    let tries = 0
    const started = Date.now()
    await expect(resendThroughSwap('fs.read', {
      once: async () => { tries++; throw fail('no-link') },
      failure: () => 'no-link', swapUnderway: () => true, noteRefusal: () => {},
      // Always "up": the wait returns at once.
      waitLink: () => Promise.resolve(),
    }, 500)).rejects.toThrow('no-link')
    expect(Date.now() - started).toBeGreaterThanOrEqual(400)
    expect(tries).toBeLessThan(15)
  })

  it('a swap that ends while a request waits ends its wait at the next look', async () => {
    let swap = true
    setTimeout(() => { swap = false }, 50)
    const waits: number[] = []
    // The caller allows the longest resend there is (three minutes), longer than any test may run:
    // a wait that did not look again after its slice would outlast the test.
    await expect(resendThroughSwap('fs.read', {
      once: async () => { throw fail('no-link') },
      failure: () => 'no-link', swapUnderway: () => swap, noteRefusal: () => {},
      waitLink: (ms) => { waits.push(ms); return waitHostLink('ending-swap', ms, () => false) },
    }, DRAIN_RESEND_MAX_MS)).rejects.toThrow('no-link')
    // One slice, not the whole wait.
    expect(waits).toEqual([DRAIN_WAIT_SLICE_MS])
  })
})

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      if (typeof addr === 'object' && addr) { const p = addr.port; srv.close(() => resolve(p)) } else srv.close(() => reject(new Error('no port')))
    })
  })
}

/** The commands these tests send; the connect's own (hello, the pushes) are answered and not counted. */
const UNDER_TEST = new Set(['upload.part', 'fs.read', 'fs.stat', 'exec.read'])

/**
 * A daemon on `port`: `draining` refuses the commands under test the way the real drain does, then closes;
 * `cut` closes under them with no word; `leaving` says it goes for its update and serves on.
 */
function daemon(port: number, mode: 'draining' | 'serving' | 'cut' | 'leaving', seen: string[], waits: number[] = []): WebSocketServer {
  const wss = new WebSocketServer({ port, host: '127.0.0.1' })
  wss.on('connection', (ws: WebSocket) => {
    ws.on('message', (raw) => {
      const cmd = JSON.parse(raw.toString()) as { id?: number; cmd?: string; offset?: number; wait?: number }
      if (typeof cmd.id !== 'number') return
      if (!UNDER_TEST.has(String(cmd.cmd))) { ws.send(JSON.stringify({ id: cmd.id, ok: true, pong: true, version: 'test', capabilities: [] })); return }
      seen.push(`${mode}:${cmd.cmd}`)
      if (cmd.wait) waits.push(cmd.wait)
      if (mode === 'cut') { ws.close(); return }
      if (mode === 'leaving') ws.send(JSON.stringify({ ev: SWAP_AHEAD_EVENT }))
      if (mode === 'draining') {
        ws.send(JSON.stringify({ id: cmd.id, ...REFUSAL(String(cmd.cmd)) }))
        setTimeout(() => ws.close(), 50)
        return
      }
      ws.send(JSON.stringify({ id: cmd.id, ok: true, path: '/staged/file.tiff', offset: cmd.offset }))
    })
  })
  return wss
}

describe('the server connection to a daemon through a swap', () => {
  const closers: Array<() => Promise<void>> = []
  afterEach(async () => { for (const close of closers.splice(0)) await close() })
  const keep = (wss: WebSocketServer) => {
    closers.push(() => new Promise<void>((r) => { for (const client of wss.clients) client.terminate(); wss.close(() => r()) }))
    return wss
  }

  it('an upload part the old daemon refused is saved by the new one, with no error to the caller', async () => {
    const seen: string[] = []
    const [oldPort, newPort] = [await freePort(), await freePort()]
    keep(daemon(oldPort, 'draining', seen))
    keep(daemon(newPort, 'serving', seen))
    const conn = new DaemonConnection('swap-host', { hostname: '127.0.0.1', user: undefined, port: undefined })
    closers.push(async () => { conn.disconnect() })
    await conn.connectDirect(`ws://127.0.0.1:${oldPort}`)
    const part = conn.send('upload.part', { uploadId: 'up-1', offset: 0, data: 'AAAA' }, 5_000)
    // The old daemon closes; the new one comes up a moment later (the reconnect).
    await vi.waitFor(() => expect(conn.connected).toBe(false), { timeout: 5_000, interval: 20 })
    await conn.connectDirect(`ws://127.0.0.1:${newPort}`)
    expect(await part).toMatchObject({ ok: true, path: '/staged/file.tiff', offset: 0 })
    expect(seen).toEqual(['draining:upload.part', 'serving:upload.part'])
  })

  it('a command sent while the old daemon has gone and the new one is not up yet waits for it', async () => {
    const seen: string[] = []
    const [oldPort, newPort] = [await freePort(), await freePort()]
    keep(daemon(oldPort, 'draining', seen))
    keep(daemon(newPort, 'serving', seen))
    const conn = new DaemonConnection('swap-host-2', { hostname: '127.0.0.1', user: undefined, port: undefined })
    closers.push(async () => { conn.disconnect() })
    await conn.connectDirect(`ws://127.0.0.1:${oldPort}`)
    const first = conn.send('fs.read', { path: '/a' }, 5_000)
    await vi.waitFor(() => expect(conn.connected).toBe(false), { timeout: 5_000, interval: 20 })
    // In the gap: no link, a swap under way.
    const gap = conn.send('fs.stat', { path: '/b' }, 5_000)
    await conn.connectDirect(`ws://127.0.0.1:${newPort}`)
    expect(await first).toMatchObject({ ok: true })
    expect(await gap).toMatchObject({ ok: true })
    expect(seen).toEqual(['draining:fs.read', 'serving:fs.read', 'serving:fs.stat'])
  })

  it('a request in the gap of an announced restart (no refusal seen yet) waits for the next daemon', async () => {
    const seen: string[] = []
    const newPort = await freePort()
    keep(daemon(newPort, 'serving', seen))
    const conn = new DaemonConnection('swap-host-3', { hostname: '127.0.0.1', user: undefined, port: undefined })
    closers.push(async () => { conn.disconnect() })
    expectDaemonSwap('daemon:swap-host-3')
    const gap = conn.send('upload.part', { uploadId: 'up-3', offset: 0, data: 'AAAA' }, 5_000)
    await conn.connectDirect(`ws://127.0.0.1:${newPort}`)
    expect(await gap).toMatchObject({ ok: true })
    // The link that came up ends the announcement: a later gap fails at once again.
    expect(daemonSwapExpected('daemon:swap-host-3')).toBe(false)
  })

  it('a wait on a run whose link closed with no word of a swap is asked again of the next server, for what is left of it', async () => {
    const seen: string[] = [], waits: number[] = []
    const [oldPort, newPort] = [await freePort(), await freePort()]
    keep(daemon(oldPort, 'cut', seen, waits))
    keep(daemon(newPort, 'serving', seen, waits))
    const conn = new DaemonConnection('cut-host', { hostname: '127.0.0.1', user: undefined, port: undefined })
    closers.push(async () => { conn.disconnect() })
    await conn.connectDirect(`ws://127.0.0.1:${oldPort}`)
    const read = conn.send('exec.read', { jobId: 'hx-1', wait: 20_000 }, 25_000)
    await vi.waitFor(() => expect(conn.connected).toBe(false), { timeout: 5_000, interval: 5 })
    expect(conn.swapUnderway).toBe(false)
    await conn.connectDirect(`ws://127.0.0.1:${newPort}`)
    expect(await read).toMatchObject({ ok: true })
    expect(seen).toEqual(['cut:exec.read', 'serving:exec.read'])
    expect(waits[1]).toBeLessThan(waits[0]!)
  })

  it('a read under a link this server closes for good fails at once', async () => {
    const port = await freePort()
    const wss = new WebSocketServer({ port, host: '127.0.0.1' })
    keep(wss)
    const asked: string[] = []
    wss.on('connection', (ws: WebSocket) => ws.on('message', (raw) => {
      const cmd = JSON.parse(raw.toString()) as { id?: number; cmd?: string }
      if (cmd.cmd === 'exec.read') { asked.push(cmd.cmd); return }
      if (typeof cmd.id === 'number') ws.send(JSON.stringify({ id: cmd.id, ok: true, pong: true, version: 'test', capabilities: [] }))
    }))
    const conn = new DaemonConnection('closed-host', { hostname: '127.0.0.1', user: undefined, port: undefined })
    await conn.connectDirect(`ws://127.0.0.1:${port}`)
    const read = conn.send('exec.read', { jobId: 'hx-1', wait: 60_000 }, 65_000)
    const said = expect(read).rejects.toThrow(/connection closed/)
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 5_000, interval: 5 })
    conn.disconnect()
    await said
  }, 10_000)

  it('a server that says it goes for its update is updating from then on, though it refused nothing', async () => {
    const seen: string[] = []
    const port = await freePort()
    keep(daemon(port, 'leaving', seen))
    const conn = new DaemonConnection('leaving-host', { hostname: '127.0.0.1', user: undefined, port: undefined })
    closers.push(async () => { conn.disconnect() })
    await conn.connectDirect(`ws://127.0.0.1:${port}`)
    expect(conn.hostUpdating).toBe(false)
    expect(await conn.send('fs.stat', { path: '/a' }, 5_000)).toMatchObject({ ok: true })
    expect(conn.hostUpdating).toBe(true)
  })

  it('with no swap a host that is not connected still fails at once', async () => {
    const conn = new DaemonConnection('down-host', { hostname: '127.0.0.1', user: undefined, port: undefined })
    await expect(conn.send('fs.read', { path: '/a' }, 1_000)).rejects.toThrow(/not connected/)
  })
})

class Peer extends EventEmitter {
  readyState = 1
  sent: Array<{ id: number; cmd: string }> = []
  send(raw: string): void { this.sent.push(JSON.parse(raw)) }
  close(code = 1000): void { this.readyState = 3; this.emit('close', code, Buffer.alloc(0)) }
  frame(value: Record<string, unknown>): void { this.emit('message', Buffer.from(JSON.stringify(value))) }
}
function peer(): Peer {
  const current = new Peer()
  attachBridge(current as never, 'bridge-swap-peer')
  current.frame({ ev: 'hello', hostAlias: 'swap-peer', sids: [] })
  return current
}

describe('the bridge through a swap', () => {
  it('a part the old daemon refused over the bridge is saved once the new daemon dials in', async () => {
    const old = peer()
    const part = bridgeRequest('swap-peer', 'upload.part', { uploadId: 'up-2', offset: 0, data: 'AAAA' })
    await vi.waitFor(() => expect(old.sent).toHaveLength(1))
    old.frame({ id: old.sent[0].id, ...REFUSAL('upload.part') })
    old.close()
    const next = peer()
    await vi.waitFor(() => expect(next.sent.filter((f) => f.cmd === 'upload.part')).toHaveLength(1), { timeout: 5_000, interval: 20 })
    const resent = next.sent.find((f) => f.cmd === 'upload.part')!
    next.frame({ id: resent.id, ok: true, path: '/staged/b.tiff' })
    expect(await part).toMatchObject({ ok: true, path: '/staged/b.tiff' })
  })

  it('a bridge that is gone with no swap fails at once, as before', async () => {
    await expect(bridgeRequest('nobody', 'fs.read', {})).rejects.toThrow(/No live bridge/)
  })
})
