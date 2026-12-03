/**
 * Two daemons dialing the companion's /bridge with ONE host alias and ONE machine token take the
 * bridge from each other (2026-11-29: another person's Walnut service on a shared machine kept a
 * copy of our bridge config; the companion logged "replaced" every 1.5 s). A rotation from our
 * side only (host_bridge_token_rotate) cuts the other one off:
 *
 *   primary (this process, startServer) ──link──▶ MockDaemon = OUR daemon (DaemonConnection 'devbox')
 *        │ mint / delete                              │ bridge.configure → our bridge dialer
 *        ▼                                            ▼
 *   companion (real child process, WALNUT_CLOUD_MODE=1) ◀──/bridge── OUR dialer and THE OTHER one
 *
 * Proved here, on the real companion (its auth.json, its devices routes, its bridge registry):
 *   1. before: both dialers hold the bridge in turn; the companion closes each with 4000 (replaced);
 *   2. the rotation deletes bridge-devbox at the companion and mints a new one, which reaches only
 *      our daemon (its link's bridge.configure); after it, no more "replaced": our dialer stays
 *      connected, the other gets 401 at every redial and backs off (it does not stop), from the same
 *      address as ours, which the companion's failure limit never locks out (one refused token);
 *   3. the host is not banned, and the other names' tokens (bridge-local, bridge-otherbox) still work.
 *
 * The dialers are small WebSocket clients that redial the way the daemon does
 * (daemon-core.ts bridgeRedialStep), on shorter waits. Isolation as in cloud-box-tunnel-e2e: one temp
 * base, fresh auth.json with random tokens, no real ssh, no pid in any fixture.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from '../helpers/cloud-box-replica.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'
import { MockDaemon } from '../helpers/mock-daemon.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-bridge-token-rotate-e2e'))

import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { DaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { getBridgeConfigForHost } from '../../src/integrations/cloud-bridge-config.js'
import { hostRevokedNow } from '../../src/core/session-channel/revoked-hosts.js'
import { bridgeRedialStep } from '../../src/providers/daemon-core.js'

const HOST = 'devbox'
const CLOSE_REPLACED = 4000

let base = ''
let isolation: SshIsolation | null = null
let replica: CloudBoxReplica
let companion = ''
let primaryPort = 0
let daemon: MockDaemon
let conn: DaemonConnection
const dialers: BridgeDialer[] = []

const cache = () => JSON.parse(fs.readFileSync(path.join(WALNUT_HOME, 'sync', 'bridge-tokens.json'), 'utf-8')) as Record<string, string>
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A daemon's bridge dial: hello on open, redial on every close or refusal with the daemon's backoff rule. */
class BridgeDialer {
  replaced = 0
  refused = 0
  opens = 0
  dialsAt: number[] = []
  /** Each wait the backoff rule chose before a redial, and when. */
  waits: Array<{ at: number; ms: number }> = []
  ws: WebSocket | null = null
  private backoff: number
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  constructor(readonly name: string, readonly alias: string, public token: string, private readonly startMs = 100, readonly maxMs = 1_600) {
    this.backoff = startMs
  }

  start(): void { this.dial() }

  /** bridge.configure with a new token: the daemon restarts its dial at once (decideBridgeRestart). */
  configure(token: string): void {
    if (token === this.token) return
    this.token = token
    this.backoff = this.startMs
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    const old = this.ws
    this.ws = null
    old?.terminate()
    this.dial()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    const ws = this.ws
    this.ws = null
    ws?.terminate()
  }

  /** Its link drops (a network blip): the socket ends and the daemon dials again on its backoff. */
  drop(): void { this.ws?.terminate() }

  get open(): boolean { return this.ws?.readyState === WebSocket.OPEN }

  private dial(): void {
    if (this.stopped) return
    this.dialsAt.push(Date.now())
    const ws = new WebSocket(`ws://${companion}/bridge`, { headers: { authorization: `Bearer ${this.token}` } })
    this.ws = ws
    ws.on('unexpected-response', (_q, res) => {
      if (res.statusCode === 401) this.refused++
      res.resume()
      // Its close (after terminate) is this refusal's, not a new drop.
      if (this.ws === ws) this.ws = null
      ws.terminate()
      this.redial()
    })
    ws.on('open', () => {
      this.opens++
      this.backoff = this.startMs
      ws.send(JSON.stringify({ ev: 'hello', hostAlias: this.alias, sids: [], instanceId: this.name, version: 'rotate-e2e' }))
    })
    ws.on('close', (code) => {
      if (code === CLOSE_REPLACED) this.replaced++
      if (this.ws === ws) this.redial()
    })
    ws.on('error', () => { /* a close or a refusal follows */ })
  }

  private redial(): void {
    if (this.stopped || this.timer) return
    const step = bridgeRedialStep({ backoffMs: this.backoff, maxMs: this.maxMs, jitter: 1, sinceDropMs: null, fastWindowMs: 0, fastMaxMs: this.maxMs })
    this.backoff = step.nextBackoffMs
    this.waits.push({ at: Date.now(), ms: step.delayMs })
    this.timer = setTimeout(() => { this.timer = null; this.dial() }, step.delayMs)
  }
}

/** The waits the dialer's backoff chose since `from` (what it waited for, whatever the machine's load added). */
function waitsSince(d: BridgeDialer, from: number): number[] {
  return d.waits.filter((w) => w.at >= from).map((w) => w.ms)
}

/** The waits between a dialer's dials since `from`. */
function gapsSince(d: BridgeDialer, from: number): number[] {
  return d.dialsAt.filter((t) => t >= from).map((t, i, a) => (i ? t - a[i - 1] : 0)).slice(1)
}

/** The newest token the primary pushed to our daemon's link (bridge.configure). */
function pushedToken(): string | undefined {
  const all = daemon.getCommandHistoryFor('bridge.configure')
  return all.length ? all[all.length - 1].payload.token as string | undefined : undefined
}

beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-bridge-rotate-e2e-'))
  isolation = isolateFromRealSsh(base)
  replica = await startCloudBoxReplica(base, undefined, { machineOwner: 'mac-primary' })
  companion = `127.0.0.1:${replica.port}`
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'),
    `version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\nhosts:\n  ${HOST}:\n    hostname: devbox.invalid\n    enabled: false\n`)
  await seedPrimaryPairing(WALNUT_HOME, companion, replica.tokens)
  // This Walnut minted bridge-devbox before (the replica's seeded token), and the other daemon kept a copy.
  const tokens = cache()
  tokens[`bridge-${HOST}`] = replica.tokens.otherMachine
  await fsp.writeFile(path.join(WALNUT_HOME, 'sync', 'bridge-tokens.json'), JSON.stringify(tokens), { mode: 0o600 })
  const server = await startServer({ port: 0, dev: true })
  primaryPort = (server.address() as net.AddressInfo).port

  // Our daemon on the host, linked to this primary: the connect push hands it the bridge config.
  daemon = new MockDaemon()
  await daemon.start()
  daemon.setBridgeConnected(true)
  conn = new DaemonConnection(HOST, { hostname: '127.0.0.1', user: undefined, port: undefined })
  setPooledConnectionForTest(HOST, conn)
  await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
  await vi.waitFor(() => expect(pushedToken()).toBe(replica.tokens.otherMachine), { timeout: 20_000 })
}, 420_000)

afterAll(async () => {
  for (const d of dialers) d.stop()
  try { conn?.disconnect() } catch { /* gone */ }
  setPooledConnectionForTest(HOST, null)
  await daemon?.stop()
  try { await stopServer() } catch { /* already down */ }
  await replica?.stop()
  isolation?.restore()
  if (process.env.DEBUG_BOX) process.stderr.write(replica?.log().slice(-6000) ?? '')
}, 60_000)

describe('two daemons on one bridge alias, cut off from our side by a token rotation', () => {
  let ours: BridgeDialer
  let other: BridgeDialer
  let otherboxToken = ''
  let ids: Record<string, string | undefined> = {}

  it('before: the two take the bridge from each other (the companion closes each as replaced)', async () => {
    // Another name of this Walnut with a token of its own, minted through the companion as usual.
    otherboxToken = (await getBridgeConfigForHost('otherbox')).token!
    ids = Object.fromEntries(replica.devices().map((d) => [d.name, d.id]))
    expect(ids['bridge-otherbox']).toBeTruthy()

    ours = new BridgeDialer('ours', HOST, pushedToken()!)
    other = new BridgeDialer('other', HOST, replica.tokens.otherMachine)
    dialers.push(ours, other)
    ours.start()
    other.start()
    await sleep(3_000)
    process.stderr.write(`[rotate-e2e] before, 3 s: replaced closes ours=${ours.replaced} other=${other.replaced}\n`)
    expect(ours.replaced, 'ours replaced').toBeGreaterThanOrEqual(3)
    expect(other.replaced, 'other replaced').toBeGreaterThanOrEqual(3)
    expect(ours.refused + other.refused).toBe(0)
  }, 30_000)

  it('the rotation: only our daemon gets the new token; no more replaced, the other is refused and backs off', async () => {
    const tRot = Date.now()
    const res = await fetch(`http://127.0.0.1:${primaryPort}/api/v1/hosts/${HOST}/bridge-token/rotate`, { method: 'POST' })
    const body = await res.json() as Record<string, unknown>
    expect(res.status, JSON.stringify(body)).toBe(200)
    expect(body).toMatchObject({ host: HOST, deviceName: `bridge-${HOST}`, phase: 'rotated', links: [HOST] })
    const fresh = cache()[`bridge-${HOST}`]
    expect(fresh).toBeTruthy()
    expect(fresh).not.toBe(replica.tokens.otherMachine)
    // The link's bridge.configure carried it; our daemon restarts its dial with it, as the real one does.
    await vi.waitFor(() => expect(pushedToken()).toBe(fresh), { timeout: 10_000 })
    ours.configure(pushedToken()!)
    await vi.waitFor(() => expect(ours.open).toBe(true), { timeout: 10_000 })
    // Settle: whatever close the switch itself caused is behind us.
    await sleep(1_000)
    const at = { oursReplaced: ours.replaced, otherReplaced: other.replaced, oursOpens: ours.opens, refused: other.refused, dials: other.dialsAt.length }
    await sleep(6_000)

    process.stderr.write(`[rotate-e2e] after, 6 s: replaced closes ours=${ours.replaced - at.oursReplaced} other=${other.replaced - at.otherReplaced}; other refused (401) ${other.refused - at.refused} times, its dial gaps since the rotation ${JSON.stringify(gapsSince(other, tRot))} ms\n`)
    expect(ours.replaced - at.oursReplaced, 'ours replaced after').toBe(0)
    expect(other.replaced - at.otherReplaced, 'other replaced after').toBe(0)
    expect(ours.opens - at.oursOpens, 'ours stayed on one socket').toBe(0)
    expect(ours.open).toBe(true)
    // The other keeps dialing with its copy, is refused each time, and its waits grow (backoff, no stop).
    expect(other.refused - at.refused).toBeGreaterThanOrEqual(3)
    expect(other.open).toBe(false)
    // Its waits grew from the first refusal up to the cap, and it still dials at the cap (the daemon never stops).
    // The waits it chose say so whatever a busy machine adds to them; the dials did wait that long.
    const waits = waitsSince(other, tRot)
    expect(waits[0]).toBeLessThan(waits[waits.length - 1])
    expect(waits.slice(-2), JSON.stringify(waits)).toEqual([other.maxMs, other.maxMs])
    const gaps = gapsSince(other, tRot)
    expect(gaps.slice(-2).every((g) => g >= 1_400), JSON.stringify(gaps)).toBe(true)
    // Still dialing: one more dial comes. A daemon that stopped never dials again and fails this wait.
    const dialed = other.dialsAt.length
    await vi.waitFor(() => expect(other.dialsAt.length).toBeGreaterThan(dialed), { timeout: 15_000 })
    // The companion names our daemon as the one connected now.
    const status = await fetch(`http://${companion}/api/v1/status`, { headers: { Authorization: `Bearer ${replica.tokens.mac}` } })
    const hosts = ((await status.json()) as { bridgeHosts?: Array<{ hostAlias: string; instanceId?: string }> }).bridgeHosts ?? []
    expect(hosts.find((h) => h.hostAlias === HOST)).toBeTruthy()

    // Same address, many 401s: our daemon is not locked out by the companion's failure limit (one
    // refused token counts once a window). Its link drops and it dials again: it is back at once.
    expect(other.refused).toBeGreaterThanOrEqual(3)
    const opensBefore = ours.opens
    const refusedOurs = ours.refused
    ours.drop()
    await vi.waitFor(() => {
      expect(ours.opens).toBe(opensBefore + 1)
      expect(ours.open).toBe(true)
    }, { timeout: 10_000 })
    expect(ours.refused - refusedOurs, 'ours refused after its redial').toBe(0)
    await sleep(1_000)
    expect(ours.open).toBe(true)
  }, 60_000)

  it('the host is not banned, and no other name\'s token was touched', async () => {
    expect(hostRevokedNow(HOST)).toBe(false)
    const door = await (await fetch(`http://127.0.0.1:${primaryPort}/api/host-doors/${HOST}`)).json() as { revoked?: boolean }
    expect(door.revoked).toBe(false)
    const now = Object.fromEntries(replica.devices().map((d) => [d.name, d.id]))
    // bridge-devbox is a new record; bridge-local and bridge-otherbox are the same ones.
    expect(now[`bridge-${HOST}`]).toBeTruthy()
    expect(now[`bridge-${HOST}`]).not.toBe(ids[`bridge-${HOST}`])
    expect(now['bridge-local']).toBe(ids['bridge-local'])
    expect(now['bridge-otherbox']).toBe(ids['bridge-otherbox'])
    expect(cache()['bridge-otherbox']).toBe(otherboxToken)
    expect(cache()['bridge-local']).toBe(replica.tokens.primaryMachine)
    // Both still open the bridge under their own names.
    const otherbox = new BridgeDialer('otherbox', 'otherbox', otherboxToken)
    dialers.push(otherbox)
    otherbox.start()
    await vi.waitFor(() => expect(otherbox.open).toBe(true), { timeout: 10_000 })
    await sleep(500)
    expect(otherbox.refused).toBe(0)
    expect(otherbox.open).toBe(true)
  }, 30_000)
})
