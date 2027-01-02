/**
 * Sessions of two engines, neither of them Claude Code, on the cloud companion's own machine while the Mac is
 * away, on real processes: this process is the Mac's server, the companion is a child with its own process
 * manager, each session is a real engine worker with a scripted engine. The Mac's link is cut and comes back.
 *
 *   codex   its engine takes words into a running turn
 *   goose   its engine does not, and an interrupt ends its worker
 *   stuck   a goose whose engine never loads a conversation again: only the Mac can go on with it, in a new one
 *
 * Every message, interrupt and stop of the phone happens there, once; the Mac shows each once when it is back,
 * and sends none of them again.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { acpWorkerBundle } from '../helpers/acp-worker-bundle.js'
import { bunRuntime } from '../helpers/bun-runtime.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from '../helpers/cloud-box-replica.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-own-machine-engines'))
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { getSessionsForTask } from '../../src/core/session-tracker.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'

const MOCK_ENGINE = path.resolve(import.meta.dirname, '../providers/mock-acp-agent.mjs')
const ENGINES = ['codex', 'goose'] as const
type Engine = typeof ENGINES[number] | 'stuck'

let base = ''; let isolation: SshIsolation | null = null; let replica: CloudBoxReplica; let primaryPort = 0
const sockets = new Set<net.Socket>(); let proxy: net.Server | null = null; let macAway = false
const macLeaves = () => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }
const macReturns = () => { macAway = false }
const phone = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${replica.port}${p}`, { method, headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await r.text(); let j: any = text; try { j = JSON.parse(text) } catch { /* text */ }
  return { status: r.status, body: j }
}
const mac = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${primaryPort}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: r.status, text: await r.text() }
}
async function waitFor<T>(fn: () => Promise<T> | T, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms; let last: unknown
  while (Date.now() < end) { try { const v = await fn(); if (v) return v as NonNullable<T> } catch (e) { last = e } await new Promise((r) => setTimeout(r, 200)) }
  throw new Error(`timed out: ${what} ${String(last ?? '')}\n${replica?.diagnostics() ?? ''}`)
}
/** Every prompt the engine itself was handed, in order. */
const prompts = (e: Engine): string[] => { try { return fs.readFileSync(path.join(base, `${e}.prompts`), 'utf-8').split('\n').filter(Boolean).map((l) => String(JSON.parse(l).text)) } catch { return [] } }
const given = (e: Engine, words: string) => prompts(e).filter((p) => p.includes(words)).length

/** The engine as its adapter's own command: what it can do, and where it writes down what it was asked. */
function adapterOf(e: Engine): string[] {
  const file = path.join(base, `${e}-adapter.sh`)
  fs.writeFileSync(file, `#!/bin/sh\nexport MOCK_ACP_PROMPT_LOG='${path.join(base, `${e}.prompts`)}'\n${e === 'codex' ? '' : 'export MOCK_ACP_NO_STEERING=1\n'}${e === 'stuck' ? 'export MOCK_ACP_FAIL_LOAD=1\n' : ''}exec '${bunRuntime()}' '${MOCK_ENGINE}'\n`, { mode: 0o755 })
  return ['/bin/sh', file]
}
async function start(name: Engine): Promise<string> {
  sessionRunner.setTestAcpArtifacts({ workerCmd: [bunRuntime(), acpWorkerBundle()], adapterCmd: adapterOf(name) })
  const engine = name === 'stuck' ? 'goose' : name
  const { taskId } = await waitFor(async () => {
    const a = await mac('POST', '/api/sessions/quick-start', { engine, cwd: path.join(replica.box.projects, 'alpha'), host: CLOUD_BOX_HOST_ALIAS, message: 'hello there', overrideReadiness: true })
    return a.status === 200 ? JSON.parse(a.text) as { taskId: string } : Promise.reject(new Error(a.text))
  }, 120_000, `${name} to start`)
  await waitFor(() => given(name, 'hello there') === 1, 60_000, `${name} to get its first words`)
  return waitFor(async () => (await getSessionsForTask(taskId)).find((r) => r.engine === engine)?.claudeSessionId, 30_000, 'its session record')
}
beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-own-eng-'))
  replica = await startCloudBoxReplica(base, undefined, { env: { WALNUT_LEADER_TAKEOVER_MS: '15000', WALNUT_LEADER_TICK_MS: '300' } })
  proxy = net.createServer((client) => {
    client.on('error', () => client.destroy())
    client.once('data', (opening) => {
      client.pause()
      const ofMac = [replica.tokens.mac, replica.tokens.primaryMachine].some((t) => opening.includes(t))
      if (ofMac && macAway) { client.destroy(); return }
      const up = net.connect(replica.port, '127.0.0.1')
      if (ofMac) { sockets.add(client); sockets.add(up) }
      up.write(opening); client.pipe(up); up.pipe(client)
      const end = () => { client.destroy(); up.destroy(); sockets.delete(client); sockets.delete(up) }
      for (const s of [client, up]) { s.on('error', end); s.on('close', end) }
    })
  })
  await new Promise<void>((r) => proxy!.listen(0, '127.0.0.1', r))
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\nexperimental:\n  engine_direct: true\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
}, 420_000)
afterAll(async () => {
  sessionRunner.setTestAcpArtifacts(undefined)
  try { await stopServer() } catch { /* down */ }
  macLeaves(); proxy?.close(); await replica?.stop(); isolation?.restore()
  // An engine's worker outlives the service that started it and ends once its folder is gone.
  if (base) await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}, 60_000)

/** The companion's own copy of the sessions names `sid` (it cannot place a session on a host without it). */
const boxHolds = (sid: string): boolean => {
  const has = (...p: string[]) => { try { return fs.readFileSync(path.join(replica.box.data, 'cache', ...p), 'latin1').includes(sid) } catch { return false } }
  const copied = has('replica', 'home', 'sessions.sqlite') || has('replica', 'home', 'sessions.sqlite-wal')
  return fs.existsSync(path.join(replica.box.data, 'cache', 'replica', 'config.json')) ? copied : has('projections', 'sessions.json')
}
const leads = async () => JSON.stringify((await phone('GET', '/api/leader')).body.leading ?? []).includes(CLOUD_BOX_HOST_ALIAS)
const say = (sid: string, messageId: string, text: string, more: Record<string, unknown> = {}) => phone('POST', `/api/v1/sessions/${sid}/messages`, { messageId, text, ...more })

describe('sessions of other engines on the companion\'s own machine, the Mac away', () => {
  it('are talked to, interrupted, stopped and started again there, each once, and the Mac shows each once', async () => {
    await refreshCloudBoxHost()
    const sids = {} as Record<Engine, string>
    for (const e of [...ENGINES, 'stuck'] as const) sids[e] = await start(e)
    for (const e of [...ENGINES, 'stuck'] as const) {
      await waitFor(async () => (await phone('GET', `/api/v1/sessions/${sids[e]}`)).status === 200, 120_000, 'phone sees it')
      await waitFor(() => boxHolds(sids[e]), 120_000, 'the companion\'s own copy of the session')
    }

    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead its machine')
    for (const e of ENGINES) {
      const sid = sids[e]
      const sent = async (n: number, text: string, more?: Record<string, unknown>) => {
        const r = await say(sid, `qm-mobile-${e}-${n}`, text, more)
        expect(r, `${e} ${text} ${JSON.stringify(r)}`).toEqual({ status: 202, body: { messageId: `qm-mobile-${e}-${n}` } })
        await waitFor(() => given(e, text) === 1, 30_000, `${e} to be given "${text}"`)
      }
      await sent(1, 'count the chairs')
      await sent(1, 'count the chairs')
      await sent(2, 'engine-goes-quiet first')
      expect(await phone('POST', `/api/v1/sessions/${sid}/interrupt`, {})).toMatchObject({ status: 200, body: { status: 'interrupted', wasRunning: true, viaCompanion: true } })
      await sent(3, 'engine-goes-quiet second')
      await sent(4, 'count the tables', { interrupt: true })
      expect(await phone('POST', `/api/v1/sessions/${sid}/terminate`, {})).toMatchObject({ status: 200, body: { status: 'terminated', sessionId: sid } })
      await sent(5, 'count the lamps')
    }
    // The machine cannot start this one: its words and the ones behind them wait for the Mac, and the phone reads so.
    await phone('POST', `/api/v1/sessions/${sids.stuck}/terminate`, {})
    const NOTE = "Only your Mac can start this session again, and it isn't connected right now."
    let held: Awaited<ReturnType<typeof say>> | undefined
    for (const [i, text] of ['count the rugs', 'count the mirrors'].entries()) {
      // The same message asked again is the same one: its answer says what it waits for once the machine said so.
      await waitFor(async () => (held = await say(sids.stuck, `qm-mobile-stuck-${i}`, text)).body.heldNote === NOTE, 60_000, 'the phone to read what it waits for').catch((err: Error) => { throw new Error(`${JSON.stringify(held)} ${err.message}`) })
      expect(held).toMatchObject({ status: 202, body: { queued: true, waitingFor: '' } })
    }
    expect(given('stuck', 'count the')).toBe(0)

    macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead again')
    // They go in through the Mac, in a new conversation, once each and in the order they were sent.
    await waitFor(() => given('stuck', 'count the mirrors') === 1, 120_000, 'the Mac to give the held words')
    await waitFor(async () => (await getQueue(sids.stuck)).length === 0, 60_000, 'its queue to empty')
    expect(prompts('stuck').map((p) => /count the \w+/.exec(p)?.[0]).filter(Boolean)).toEqual(['count the rugs', 'count the mirrors'])
    for (const e of ENGINES) {
      const sid = sids[e]
      // The next words go through the Mac again, after everything it caught up on.
      await waitFor(async () => (await say(sid, `qm-mobile-${e}-6`, 'count the doors')).status < 300, 60_000, 'a send with the Mac back')
      await waitFor(() => given(e, 'count the doors') === 1, 90_000, `${e} to be given the next words`)
      await waitFor(async () => (await getQueue(sid)).length === 0, 60_000, 'nothing to wait on the Mac')
      const shown = await waitFor(async () => { const h = await mac('GET', `/api/sessions/${sid}/history`); return h.text.includes('count the doors') ? h.text : null }, 60_000, 'the Mac\'s history')
      const users = (JSON.parse(shown).messages as Array<{ role: string; text?: string }>).filter((m) => m.role === 'user').map((m) => m.text ?? '')
      const words = ['hello there', 'count the chairs', 'engine-goes-quiet first', 'engine-goes-quiet second', 'count the tables', 'count the lamps', 'count the doors']
      expect(words.map((w) => users.filter((u) => u.includes(w)).length), `${e} ${JSON.stringify(users)}`).toEqual(words.map(() => 1))
      expect(words.map((w) => given(e, w)), e).toEqual(words.map(() => 1))
    }
  }, 900_000)
})
