/**
 * The companion's own machine as its process manager is tested (tests/integration/own-machine-*-twins.test.ts):
 *
 *   test as the primary ==trusted WS==> process manager <==bridge== test as the companion, which is that machine's
 *   own Walnut server ('leader.witness' with ownServer) and leads only when a case says so
 */
import { expect } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { WebSocket } from 'ws'
import { cleanupFollowerTwins, cmd, connectWs, gatewayCall, nextFrameId, spawnFollowerTwin, startMockSession, stopFollowerTwin, waitFor, type Daemon } from './follower-twin-rig.js'
import { startCompanionBridge, type CompanionBridge } from './companion-bridge-rig.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'

export const HOME = '/fixture/marina-home'
export const WALNUT = 'w-marina'
export const TASK = 'mtaskold-0001'
export const SID = '11111111-1111-4111-8111-111111111111'
/** A task of another machine. */
export const FAR = 'mtaskfar-0009'
/** A process manager that hears its primary no more grants the lead after this long. */
const TAKEOVER_MS = 1_500

let base = ''
let n = 0
const started: number[] = []
const bridges: CompanionBridge[] = []
const roads: Array<Awaited<ReturnType<typeof road>>> = []
export type Call = Record<string, any>

/** The primary's road to `port`, which can stop carrying anything either way with its links open, as to a machine asleep. */
async function road(port: () => number) {
  const links: net.Socket[] = []
  const server = net.createServer((client) => {
    const up = net.connect(port(), '127.0.0.1')
    client.pipe(up); up.pipe(client)
    for (const s of [client, up]) { links.push(s); s.on('error', () => s.destroy()); s.on('close', () => { client.destroy(); up.destroy() }) }
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { port: (server.address() as net.AddressInfo).port, asleep: () => { for (const s of links) s.pause() }, awake: () => { for (const s of links) s.resume() }, close: () => { server.close(); for (const s of links) s.destroy() } }
}

/** The machine with a session of the primary on it, the primary's link up, and the companion's word that it is its server. */
export async function ownMachine(o: { onCall: (frame: Call) => Record<string, unknown> | null; env?: Record<string, string>; /** The primary's data home, and its session there, when a real primary drains this machine. */ home?: string; sid?: string; task?: string }) {
  const { home = HOME, sid = SID, task = TASK } = o
  const name = `omu${++n}`
  const asked: Call[] = []
  /** The times the process manager asked the primary to drain its journal. */
  const told: Call[] = []
  const companion = await startCompanionBridge({ onCall: (f) => { asked.push(f); return o.onCall(f) } })
  bridges.push(companion)
  // The gateway's own silence test is long: a primary that says nothing is still the one a call goes to.
  const begin = (): Promise<Daemon> => spawnFollowerTwin({ base, name, takeoverMs: TAKEOVER_MS, quietMs: 60_000, beatMs: 120_000, started, env: { WALNUT_GATEWAY_TIMEOUT_MS: '60000', ...o.env } })
  const d = await begin()
  const way = await road(() => d.port)
  roads.push(way)
  const answers = { on: (_f: Call): Record<string, unknown> | null => ({ result: { who: 'primary' } }) }
  const mac = async (): Promise<WebSocket> => {
    const ws = await connectWs(way.port)
    ws.on('message', (data) => {
      const m = JSON.parse(String(data))
      if (m.ev === 'offline-journal') told.push(m)
      if (m.ev !== 'gateway-request') return
      const a = answers.on(m)
      if (a) ws.send(JSON.stringify({ id: nextFrameId(), cmd: 'gateway-result', relayId: m.relayId, ...a }))
    })
    expect((await cmd(ws, { cmd: 'leader.configure', home, walnutId: WALNUT, backup: true, drains: [...MAC_DRAINS] })).ok).toBe(true)
    return ws
  }
  const first = await mac()
  const bridge = async (ws: WebSocket) => {
    expect((await cmd(ws, { cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${companion.port}/bridge`, token: 't', hostAlias: 'newdev' })).ok).toBe(true)
    await waitFor(() => companion.linked(), 20_000, 'the bridge')
  }
  await bridge(first)
  expect((await cmd(first, { cmd: 'host.slice', slice: {
    v: 1, home, hash: `h-${name}`, asOf: Date.now(), host: '__cloudbox__',
    sessions: [{ sid, taskId: task, title: 'Paint the hull' }],
    tasks: [{ id: task, title: 'Paint the hull', phase: 'IN_PROGRESS', project: 'Acme' }], requests: [], boards: [], boardOf: {},
  } })).ok).toBe(true)
  expect((await startMockSession({ base, name, d, mac: first, sid, home, task })).ok).toBe(true)
  const witness = (epoch?: number) => companion.request('leader.witness', { walnutId: WALNUT, ownServer: true, ...(epoch ? { epoch } : {}) })
  expect((await witness()).ok).toBe(true)
  const asks = (op: string, args: Record<string, unknown>, waitMs = 50_000) => gatewayCall(d, sid, op, args, waitMs) as Promise<{ ms: number; reply: Call }>
  /** What the primary's drain is handed, and whether more comes later. */
  const drain = async (ws: WebSocket) => await cmd(ws, { cmd: 'offline.drain', home, kinds: [...MAC_DRAINS] }) as { records: Call[]; more: boolean }
  const claim = (epoch = 2) => companion.request('leader.claim', { walnutId: WALNUT, epoch, ownServer: true, liveLimit: 4 }) as Promise<Call>
  /** The process manager stops and another run of it starts on the same files. */
  const restart = async () => { await stopFollowerTwin(d); Object.assign(d, await begin()) }
  return { d, way, companion, asked, told, answers, mac, first, witness, asks, drain, claim, restart, bridge, askedOf: (op: string) => asked.filter((f) => f.payload?.name === op) }
}
export const notLeading = { errorCode: 'hub_unreachable', error: 'the cloud companion does not lead this host right now', detail: { why: 'not_leading' } }

export function openOwnMachines(): void { base = fs.mkdtempSync(path.join(os.tmpdir(), 'womu-')) }
export async function closeOwnMachines(): Promise<void> {
  for (const b of bridges) await b.close()
  for (const w of roads) w.close()
  await cleanupFollowerTwins(base, started)
}
