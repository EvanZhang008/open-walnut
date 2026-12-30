/**
 * The cloud companion runs one Walnut server: the paired Mac's session runtime is inside it, beside
 * the companion's own (src/providers/cloud-tunnel-daemon.ts).
 *
 *   primary (this process) ──TCP proxy──▶ companion (a real child process) ──▶ mock claude CLI
 *
 * One session of the Mac lives through every change of shape, always as the same CLI process:
 *   a companion of before (a daemon program of its own beside the server)
 *     → this build (the server takes the program's dir over, while the Mac is away)
 *     → a restart of this build with the Mac away (the runtime starts with the server)
 *     → back to the program (a companion put back to the build before)
 *
 * Who runs the dir is read from its instance lock, which only a live holder answers. Real pairing,
 * real tunnel, real runtimes; the CLI is the mock. Each server has a home and dirs of its own.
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

vi.mock('../../src/constants.js', () => createMockConstants('walnut-cloudbox-one-service'))

import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'
import { readDaemonInstanceOwner } from '../../src/providers/daemon-instance-lock.js'

let base = ''
let isolation: SshIsolation | null = null
let replica: CloudBoxReplica
let primaryPort = 0
let sid = ''
let cliPid = 0
/** The companion's env, read at each of its boots: '0' is the shape of before (a program of its own). */
const boxEnv: Record<string, string> = {
  WALNUT_IN_PROCESS_DAEMON: '0',
  // A line that lands mid-turn waits and runs next, as in the real CLI (the stand-in drops it otherwise).
  MOCK_CLAUDE_QUEUE_MIDTURN: '1',
}

// The companion's fixed address. While the Mac is away nothing of the Mac's gets through; the box's own
// session runtime dials the same address, and its link stays up, as on a real companion. What a
// connection opens with says whose it is: the Mac's carry one of its two credentials.
const sockets = new Set<net.Socket>()
let proxy: net.Server | null = null
let macAway = false
function macLeaves(): void { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }
function macReturns(): void { macAway = false; for (const s of sockets) s.resume() }
/** Its links still look up, and nothing gets through them: how a Mac that lost its network is seen from here. */
function macFallsSilent(): void { macAway = true; for (const s of sockets) s.pause() }

/** The phone on the companion. */
const phone = (p: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${replica.port}${p}`, {
  ...init, headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json' },
})
const phoneSends = (id: string, text: string) => phone(`/api/v1/sessions/${sid}/messages`, { method: 'POST', body: JSON.stringify({ messageId: id, text: `snapshot-clean-turn:${text}` }) })
/** Where each answer stands in the session's stream, every time it is there. */
const answersOf = (text: string): number[] => [...stream().matchAll(new RegExp(`"result":"${text}"`, 'g'))].map((m) => m.index)

const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${primaryPort}${p}`, init)
const post = (p: string, body: unknown) => api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const stream = () => fs.readFileSync(replica.streamFile(sid), 'utf-8')
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const holderOf = (dir: string) => readDaemonInstanceOwner({ runtimeDir: dir, uid: process.getuid!() })
const registryOf = (dir: string) => { try { return fs.readFileSync(path.join(dir, 'sessions.json'), 'utf-8') } catch { return '' } }

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${String(last)}` : ''}\n${replica?.diagnostics() ?? ''}`)
}

function rpc(method: string, payload: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${primaryPort}/ws`)
    const id = `rpc-${Math.random().toString(36).slice(2)}`
    const t = setTimeout(() => { ws.terminate(); reject(new Error(`rpc timeout ${method}`)) }, 60_000)
    ws.on('open', () => ws.send(JSON.stringify({ type: 'req', id, method, payload })))
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as Record<string, unknown>
      if (m.id === id) { clearTimeout(t); ws.close(); resolve(m) }
    })
    ws.on('error', (e) => { clearTimeout(t); reject(e) })
  })
}

async function turnOnSameCli(text: string): Promise<void> {
  await waitFor(async () => {
    const { hosts } = await (await api('/api/hosts/status')).json() as { hosts?: Array<{ host?: string; connected?: boolean }> }
    return hosts?.find((h) => h.host === CLOUD_BOX_HOST_ALIAS)?.connected
  }, 120_000, 'the Mac connected to Cloud')
  const sent = await rpc('session:send', { sessionId: sid, message: `snapshot-clean-turn:${text}` })
  expect(sent.error).toBeUndefined()
  await waitFor(() => stream().includes(`"result":"${text}"`), 90_000, `the turn "${text}"`)
  expect(alive(cliPid)).toBe(true)
  // The registry names the CLI that took it: the same process all along.
  expect(registryOf(replica.box.tunnelDir)).toContain(`${cliPid}`)
}

/** The one server holds both dirs in its own process, and each side's sessions stay in its own registry. */
async function expectOneService(): Promise<void> {
  const mac = await waitFor(() => holderOf(replica.box.tunnelDir), 60_000, 'a holder of the Mac\'s dir')
  expect(mac).toMatchObject({ pid: replica.serverPid, inProcess: true })
  expect(await holderOf(replica.box.daemonDir)).toMatchObject({ pid: replica.serverPid, inProcess: true })
  expect(registryOf(replica.box.tunnelDir)).toContain(sid)
  expect(registryOf(replica.box.daemonDir)).not.toContain(sid)
}

beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-cloudbox-one-'))
  replica = await startCloudBoxReplica(base, undefined, { env: boxEnv })
  proxy = net.createServer((client) => {
    client.on('error', () => client.destroy())
    client.once('data', (opening) => {
      client.pause()
      const ofMac = [replica.tokens.mac, replica.tokens.primaryMachine].some((t) => opening.includes(t))
      if (ofMac && macAway) { client.destroy(); return }
      const up = net.connect(replica.port, '127.0.0.1')
      if (ofMac) { sockets.add(client); sockets.add(up) }
      up.write(opening)
      client.pipe(up); up.pipe(client)
      const end = () => { client.destroy(); up.destroy(); sockets.delete(client); sockets.delete(up) }
      for (const s of [client, up]) { s.on('error', end); s.on('close', end) }
    })
  })
  await new Promise<void>((r) => proxy!.listen(0, '127.0.0.1', r))
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
}, 420_000)

afterAll(async () => {
  try { await stopServer() } catch { /* already down */ }
  macLeaves()
  proxy?.close()
  // The box's own link is still up: it ends with the box, so nothing waits for the proxy before that.
  await replica?.stop()
  isolation?.restore()
}, 60_000)

describe('the companion runs one Walnut server', () => {
  it('a companion of before: the Mac\'s sessions run under a program of its own', async () => {
    await refreshCloudBoxHost()
    const body = await waitFor(async () => {
      const r = await post('/api/sessions/quick-start', {
        cwd: path.join(replica.box.projects, 'alpha'), host: CLOUD_BOX_HOST_ALIAS, message: 'snapshot-clean-turn:before', overrideReadiness: true,
      })
      return r.status === 200 ? await r.json() as { sessionId?: string } : null
    }, 120_000, 'a session on Cloud')
    sid = body.sessionId!
    await waitFor(() => fs.existsSync(replica.streamFile(sid)) && stream().includes('"result":"before"'), 60_000, 'its first turn')
    const holder = await holderOf(replica.box.tunnelDir)
    expect(holder?.pid).toBeGreaterThan(1)
    expect(holder?.pid).not.toBe(replica.serverPid)
    expect(holder?.inProcess).toBeUndefined()
    cliPid = Number(fs.readFileSync(path.join(`${replica.box.tunnelDir}-streams`, `${sid}.pgid`), 'utf-8').trim())
    expect(alive(cliPid)).toBe(true)
  }, 240_000)

  it('this build takes the program\'s place inside the server, before the Mac is back; the CLI lives on', async () => {
    const program = (await holderOf(replica.box.tunnelDir))!.pid
    macLeaves()
    boxEnv.WALNUT_IN_PROCESS_DAEMON = '1'
    await replica.restart()
    await waitFor(() => !alive(program), 60_000, 'the program to end')
    await expectOneService()
    expect(alive(cliPid)).toBe(true)
    macReturns()
    await turnOnSameCli('one-service')
    await expectOneService()
  }, 300_000)

  it('a restart while the Mac is away: the runtime is back with the server, on the same CLI', async () => {
    const before = replica.serverPid
    macLeaves()
    await replica.restart()
    expect(replica.serverPid).not.toBe(before)
    await expectOneService()
    expect(alive(cliPid)).toBe(true)
    macReturns()
    await turnOnSameCli('after-a-restart')
  }, 300_000)

  for (const [how, goes] of [['gone', macLeaves], ['silent on links that still look up', macFallsSilent]] as const) {
    it(`the Mac ${how}: the phone's words reach the session in the server itself, once, in order, and the Mac adds no copy`, async () => {
      await waitFor(async () => (await phone(`/api/v1/sessions/${sid}`)).status === 200, 120_000, 'the phone to see the session')
      const tag = how.slice(0, 4)
      await waitFor(async () => {
        const { bridgeHosts } = await (await phone('/api/v1/status')).json() as { bridgeHosts?: Array<{ hostAlias: string }> }
        return bridgeHosts?.some((b) => b.hostAlias === CLOUD_BOX_HOST_ALIAS)
      }, 60_000, 'the box\'s own link to its server')
      goes()
      for (const n of [1, 2]) {
        const r = await phoneSends(`qm-mobile-one-${tag}-${n}`, `phone-${tag}-${n}`)
        expect(r.status, await r.text()).toBe(202)
      }
      await waitFor(() => answersOf(`phone-${tag}-2`).length > 0, 45_000, 'both answers with the Mac away')
      await expectOneService()
      macReturns()
      await turnOnSameCli(`after-${tag}`)
      await new Promise((done) => setTimeout(done, 15_000))
      const [first, second] = [answersOf(`phone-${tag}-1`), answersOf(`phone-${tag}-2`)]
      expect([first.length, second.length]).toEqual([1, 1])
      expect(first[0]).toBeLessThan(second[0]!)
    }, 400_000)
  }

  it('put back to the build before: the program takes the dir again, on the same CLI', async () => {
    boxEnv.WALNUT_IN_PROCESS_DAEMON = '0'
    await replica.restart()
    await turnOnSameCli('put-back')
    const holder = await holderOf(replica.box.tunnelDir)
    expect(holder?.pid).not.toBe(replica.serverPid)
    expect(holder?.inProcess).toBeUndefined()
  }, 300_000)
})
