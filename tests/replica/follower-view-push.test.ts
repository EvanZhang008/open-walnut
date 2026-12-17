/**
 * A host's own Walnut server learns its leader is back when the leader claims the lead, not at its
 * next look (`follower-view`, sent by the daemon's leader.claim: daemon-standalone.ts
 * tellFollowerView). 2026-12-16 18:23Z: the Mac took the lead back 22.3 s after its wake and the
 * host's first call it handled came at 27.2 s, the host's links polling every 3 s.
 *
 * The direct link (a host's one Walnut service, follower-link-direct.ts) over a scripted seat, and the
 * socket link (daemon-link.ts) over a stand-in daemon socket; the daemon's send on the claim is pinned
 * by its source (its command switch runs only inside the whole daemon).
 *
 * MACHINE SAFETY: one loopback WebSocket server on a free port and a temp dir; no process.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { createDirectFollowerLink } from '../../src/core/link/follower-link-direct.js'
import { createDaemonLink, type DaemonLink } from '../../src/host-server/daemon-link.js'
import type { FollowerLink } from '../../src/core/link/follower-link.js'
import type { DaemonClient, DaemonFrame, FollowerSeat } from '../../src/providers/daemon-runtime-types.js'

const HOME = '/acme/home'
const WALNUT = 'w-acme'
const view = (holder: 'primary' | 'backup', epoch: number) => ({
  walnutId: WALNUT, home: HOME, epoch, holder, backup: holder === 'backup', primaryConnected: holder === 'primary', primaryHeardAgoMs: 0,
  takeoverMs: 12_000, bridge: { connected: true, companion: null }, settings: {},
})

const links: FollowerLink[] = []
afterEach(() => { for (const l of links.splice(0)) l.stop() })

function read(rel: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, '../..', rel), 'utf8')
}

describe('the leader claiming the lead reaches the host\'s own server at once', () => {
  it('the direct link reads the view on `follower-view`, long before its next look, and hands no such event on', async () => {
    let now = view('backup', 7)
    let onFrame: (f: DaemonFrame) => void = () => {}
    const events: Array<Record<string, unknown>> = []
    const client = { send() {}, async request() { return { ok: true, capabilities: [] } }, close() {} }
    const seat = {
      view: () => now,
      attach: (_h: string, _hello: unknown, f: (x: DaemonFrame) => void) => { onFrame = f; return client as unknown as DaemonClient },
      seatedAs: (c: unknown) => (c === client ? HOME : null),
    } as unknown as FollowerSeat
    // A look an hour apart: only the event can bring the new view in this test's time.
    const link = createDirectFollowerLink({ walnutId: WALNUT, home: HOME, host: 'devbox', pollMs: 3_600_000, log: () => {}, onEvent: (e) => events.push(e), seat: () => seat })
    links.push(link)
    link.start()
    await expect.poll(() => link.view()?.view.holder, { timeout: 2_000 }).toBe('backup')
    now = view('primary', 8)
    onFrame({ ev: 'follower-view', home: HOME } as unknown as DaemonFrame)
    await expect.poll(() => link.view()?.view.holder, { timeout: 1_000 }).toBe('primary')
    expect(link.view()?.view.epoch).toBe(8)
    expect(events).toEqual([])
  })

  it('the socket link reads follower.status on `follower-view`, long before its next poll, and hands no such event on', async () => {
    let now = view('backup', 7)
    const asked: string[] = []
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'follower-view-'))
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    const socks = new Set<WebSocket>()
    wss.on('connection', (ws) => {
      socks.add(ws)
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as { id: number; cmd: string }
        asked.push(m.cmd)
        if (m.cmd === 'follower.hello' || m.cmd === 'follower.status') ws.send(JSON.stringify({ id: m.id, ok: true, ...now }))
        else ws.send(JSON.stringify({ id: m.id, ok: true, capabilities: [] }))
      })
    })
    await new Promise<void>((r) => wss.on('listening', () => r()))
    fs.writeFileSync(path.join(dir, 'daemon.port'), String((wss.address() as { port: number }).port))
    const events: Array<Record<string, unknown>> = []
    let link: DaemonLink | null = null
    try {
      // A poll an hour apart: only the event can bring the new view in this test's time.
      link = createDaemonLink({ daemonDir: dir, walnutId: WALNUT, home: HOME, token: 't', pollMs: 3_600_000, onEvent: (e) => events.push(e), log: () => {} })
      link.start()
      await expect.poll(() => link!.view()?.view.holder, { timeout: 2_000 }).toBe('backup')
      now = view('primary', 8)
      for (const ws of socks) ws.send(JSON.stringify({ ev: 'follower-view', home: HOME }))
      await expect.poll(() => link!.view()?.view.holder, { timeout: 2_000 }).toBe('primary')
      expect(asked).toContain('follower.status')
      expect(events).toEqual([])
    } finally {
      link?.stop()
      for (const ws of socks) ws.terminate()
      await new Promise<void>((r) => wss.close(() => r()))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the daemon sends it to the follower on the primary\'s claim of the lead', () => {
    const daemon = read('src/providers/daemon-standalone.ts')
    const claim = daemon.slice(daemon.indexOf('function cmdLeaderClaim('), daemon.indexOf('function cmdLeaderWitness('))
    expect(claim).toContain('const rec = leaderBook.primaryClaim(cmd.home)')
    expect(claim).toContain('tellFollowerView(rec.home)')
    expect(daemon).toContain("sendEvent(ws, 'follower-view', { home })")
  })
})
