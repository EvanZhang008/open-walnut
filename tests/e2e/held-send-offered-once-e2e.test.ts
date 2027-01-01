/**
 * A message held on the companion's own machine reaches its target in ONE turn, whoever brings it, on real processes:
 * this process is the primary's server with its own machine's process manager; the target runs on the companion's machine
 * (a companion child process with its session runtime), or on the primary's own; the sender's machine is a process
 * manager of its own whose link to the companion this test holds, so it decides when an offer's answer is lost
 * (tests/helpers/own-machine-rig.ts). What the companion brings goes the companion's road: a send on the target's
 * machine, under the message's id, with the primary away.
 *
 *   - the primary returns while the offer is out, and the answer never comes;
 *   - the process manager restarts before the answer;
 *   - the companion did not deliver it: it arrives all the same, once.
 * Until 2027-01-01 the primary wrote such a message a second time.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from '../helpers/cloud-box-replica.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'
import { BUN, cmd } from '../helpers/follower-twin-rig.js'
import { WALNUT, closeOwnMachines, notLeading, openOwnMachines, ownMachine } from '../helpers/own-machine-rig.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-offered-once'))
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, setProjectMetadata } from '../../src/core/task-manager.js'
import { forgetRelayedHandOut } from '../../src/core/relay-fates.js'
import { markProcessing } from '../../src/core/session-message-queue.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'
import { getConnectedDaemonConnection } from '../../src/providers/daemon-connection.js'
import { runOfflineHandover, type HandoverConnection } from '../../src/core/offline-handover.js'

let base = ''; let isolation: SshIsolation | null = null; let replica: CloudBoxReplica; let primaryPort = 0
let proxy: net.Server | null = null; let macAway = false
const sockets = new Set<net.Socket>()
const macLeaves = () => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }

/** One op as the session `sid` calls it: under an id, and letting its call wait 90 s, as the walnut program there does. */
const as = (sid: string, name: string, args: Record<string, unknown>): Promise<any> => new Promise((resolve, reject) => {
  const s = net.connect(path.join(replica.daemonDirOf(), 'agent-gateway.sock')); let buf = ''
  s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid, waitMs: 90_000, args: { name, args, callId: `oc-${crypto.randomUUID()}` } }) + '\n'))
  s.on('data', (c) => { buf += c.toString('utf8'); const nl = buf.indexOf('\n'); if (nl !== -1) { s.destroy(); resolve(JSON.parse(buf.slice(0, nl))) } })
  s.on('error', reject)
})
const stream = (sid: string) => { try { return fs.readFileSync(replica.streamFile(sid), 'utf-8') } catch { return '' } }
async function waitFor<T>(fn: () => Promise<T> | T, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms; let last: unknown
  while (Date.now() < end) { try { const v = await fn(); if (v) return v as NonNullable<T> } catch (e) { last = e } await new Promise((r) => setTimeout(r, 200)) }
  throw new Error(`timed out: ${what} ${String(last ?? '')}\n${replica?.diagnostics() ?? ''}`)
}

beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-offered-once-'))
  replica = await startCloudBoxReplica(base, undefined, { env: { WALNUT_IN_PROCESS_DAEMON: '1', MOCK_CLAUDE_QUEUE_MIDTURN: '1', MOCK_CLAUDE_READ_NOTES: '1', WALNUT_LEADER_TAKEOVER_MS: '90000', WALNUT_LEADER_TICK_MS: '1000' } })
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
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\nexperimental:\n  companion_own_machine: true\n  companion_starts_sessions: true\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  // The sessions on the primary's own machine run the same mock CLI as the companion's.
  vi.stubEnv('MOCK_CLAUDE_QUEUE_MIDTURN', '1')
  vi.stubEnv('MOCK_CLAUDE_READ_NOTES', '1')
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
}, 420_000)
afterAll(async () => { vi.unstubAllEnvs(); try { await stopServer() } catch { /* down */ } macLeaves(); proxy?.close(); await replica?.stop(); isolation?.restore() }, 60_000)

describe.skipIf(!BUN)('a held message offered to the companion, its answer lost', () => {
  let lead = '', beds = '', bedsSid = '', shed = '', shedSid = ''
  /** The turns the target's session ran with these words, as the stream its process manager keeps has them. */
  const turns = (target: string, words: string): number => {
    const text = target === beds ? stream(bedsSid) : fs.readFileSync(path.join(`${process.env.WALNUT_DAEMON_DIR}-streams`, `${shedSid}.jsonl`), 'utf8')
    return text.split(`"result":"${words}"`).length - 1
  }

  beforeAll(async () => {
    openOwnMachines()
    await refreshCloudBoxHost()
    await setProjectMetadata('Garden', { default_host: CLOUD_BOX_HOST_ALIAS, default_cwd: path.join(replica.box.projects, 'alpha') })
    await fsp.mkdir(path.join(base, 'shed'))
    await setProjectMetadata('Shed', { default_cwd: path.join(base, 'shed') })
    const begin = async (title: string, project: string): Promise<[string, string]> => {
      const { id } = (await addTask({ title, project })).task
      await waitFor(async () => (await fetch(`http://127.0.0.1:${primaryPort}/api/v1/tasks/${id}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'snapshot-clean-turn:ready' }) })).ok, 120_000, `${title}: its start`)
      return [id, await waitFor(async () => (await getTask(id)).session_id, 60_000, `${title}: its session`)]
    }
    let gardener = ''
    ;[gardener, lead] = await begin('Plan the garden', 'Garden')
    ;[beds, bedsSid] = await begin('Water the beds', 'Garden')
    ;[shed, shedSid] = await begin('Tidy the shed', 'Shed')
    expect(gardener).not.toBe('')
    await waitFor(() => stream(lead).includes('ready') && turns(beds, 'ready') > 0 && turns(shed, 'ready') > 0, 120_000, 'the first turns')
  }, 600_000)
  afterAll(closeOwnMachines, 60_000)

  const cases = [
    { name: 'the primary returns while the offer is out', target: () => beds, delivered: true, restarts: false },
    { name: 'the process manager restarts before the answer', target: () => beds, delivered: true, restarts: true },
    { name: 'the companion did not deliver it', target: () => beds, delivered: false, restarts: true },
    { name: 'the companion delivered it to the primary\'s own machine', target: () => shed, delivered: true, restarts: true },
    { name: 'the companion did not deliver it, its target on the primary\'s own machine', target: () => shed, delivered: false, restarts: false },
  ]
  for (const [i, c] of cases.entries()) it(`${c.name}: one turn of the target`, async () => {
    const words = `rows-${i}`, target = c.target()
    let leads = false
    let offers = 0
    const m = await ownMachine({ home: WALNUT_HOME, sid: lead, task: 'mtaskplan-0001', onCall: (f) => {
      if (!leads || f.payload?.name !== 'task_send') return notLeading
      offers++
      return null
    } })
    m.first.close()
    const text = `snapshot-clean-turn:${words}`
    const held = await m.asks('task_send', { to: target, text, expect_reply: false })
    expect(held.reply, JSON.stringify(held)).toMatchObject({ ok: true, result: { held: true } })
    leads = true
    expect(await m.claim()).toMatchObject({ ok: true })
    await waitFor(() => offers > 0, 20_000, 'the offer')
    const messageId = held.reply.result.messageId as string
    if (c.delivered && target === shed) {
      // That machine's process manager keeps its link to the companion while the primary's server is down: the line it writes then.
      const wrote = await getConnectedDaemonConnection('__local__')!.send('send', { sid: shedSid, message: text, uuid: crypto.randomUUID(), markers: [{ message: text, messageId }] })
      expect(wrote, JSON.stringify(wrote)).toMatchObject({ ok: true })
      await waitFor(() => turns(target, words) > 0, 60_000, 'the turn the companion brought')
    } else if (c.delivered) {
      macLeaves()
      await waitFor(async () => (await as(lead, 'task_send', { to: target, text, messageId, expect_reply: false })).ok, 120_000, 'the companion\'s road')
      await waitFor(() => turns(target, words) > 0, 60_000, 'the turn the companion brought')
      macAway = false
      await waitFor(async () => (await as(lead, 'task_get', { id: target })).result?.offline === undefined, 120_000, 'the primary back at the target\'s machine')
    }
    if (c.restarts) await m.restart()
    const back = await m.mac()
    try {
      const conn = { hostKey: 'devbox', journalV2: true, send: (name: string, params: Record<string, unknown> = {}) => cmd(back, { cmd: name, ...params }) } as unknown as HandoverConnection
      const first = await runOfflineHandover(conn)
      if (!c.restarts) {
        // It is at the companion still: nothing is handed out, and the primary knows that something is left.
        expect(first).toMatchObject({ records: 0, pending: true })
        expect(await cmd(back, { cmd: 'leader.claim', home: WALNUT_HOME, walnutId: WALNUT })).toMatchObject({ ok: true })
        const told = m.told.length
        await waitFor(() => m.told.length > told, 60_000, 'the word to drain again')
        expect(await runOfflineHandover(conn)).toMatchObject({ records: 1, replayed: 1 })
      } else expect(first).toMatchObject({ records: 1, replayed: 1 })
      // One more message after it: once that ran, what was ahead of it in the queue has gone or will not go.
      await waitFor(async () => (await fetch(`http://127.0.0.1:${primaryPort}/api/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: target, text: `snapshot-clean-turn:after-${i}` }) })).ok, 60_000, 'a message after it')
      await waitFor(() => turns(target, `after-${i}`) > 0, 90_000, 'the message after it')
      expect(turns(target, words)).toBe(1)
    } finally { back.close() }
  }, 400_000)

  /** The rows of the target's queue on disk. */
  const queued = (): Array<{ id: string; status: string }> => JSON.parse(fs.readFileSync(path.join(WALNUT_HOME, 'session-message-queue.json'), 'utf8')).queues?.[bedsSid] ?? []
  const silences = [
    { name: 'for longer than every ask', words: 'silent-long', restart: false, waitMs: 135_000 },
    { name: 'while the primary restarts with both handed out', words: 'silent-restart', restart: true, waitMs: 0 },
  ]
  for (const c of silences) it(`two wait for a target whose machine is away ${c.name}: each has its one turn`, async () => {
    const { words } = c, next = `${words}-second`, text = `snapshot-clean-turn:${words}`
    let leads = false, offers = 0
    const m = await ownMachine({ home: WALNUT_HOME, sid: lead, task: 'mtaskplan-0001', onCall: (f) => {
      if (!leads || f.payload?.name !== 'task_send') return notLeading
      offers++
      return null
    } })
    m.first.close()
    const held = await m.asks('task_send', { to: beds, text, expect_reply: false })
    expect(held.reply, JSON.stringify(held)).toMatchObject({ ok: true, result: { held: true } })
    expect((await m.asks('task_send', { to: beds, text: `snapshot-clean-turn:${next}`, expect_reply: false })).reply).toMatchObject({ ok: true, result: { held: true } })
    leads = true
    expect(await m.claim()).toMatchObject({ ok: true })
    await waitFor(() => offers > 0, 20_000, 'the offer')
    macLeaves()
    await waitFor(async () => (await as(lead, 'task_send', { to: beds, text, messageId: held.reply.result.messageId, expect_reply: false })).ok, 120_000, 'the companion\'s road')
    await waitFor(() => turns(beds, words) > 0, 60_000, 'the turn the companion brought')
    await m.restart()
    const back = await m.mac()
    try {
      const conn = { hostKey: 'devbox', journalV2: true, send: (name: string, params: Record<string, unknown> = {}) => cmd(back, { cmd: name, ...params }) } as unknown as HandoverConnection
      expect(await runOfflineHandover(conn)).toMatchObject({ records: 2, replayed: 2 })
      if (c.restart) {
        // As a real restart: the old server's loop is over before anything else touches the rows, so what the next one knows
        // is what the disk says. The old one dies with a line handed out and its machine not asked.
        await waitFor(() => queued().length === 2, 30_000, 'both rows on the disk')
        await stopServer()
        expect((await markProcessing(bedsSid)).length, 'the rows handed out').toBeGreaterThan(0)
        forgetRelayedHandOut(queued().map((r) => r.id))
        primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
      }
      // The asks came every 5 s, 24 of them: that they are over is the case.
      await new Promise((r) => setTimeout(r, c.waitMs))
      macAway = false
      await waitFor(async () => (await as(lead, 'task_get', { id: beds })).result?.offline === undefined, 120_000, 'the primary back at the target\'s machine')
      await waitFor(() => turns(beds, next) > 0 || turns(beds, words) > 1, 60_000, 'the second one\'s turn')
      await waitFor(async () => (await fetch(`http://127.0.0.1:${primaryPort}/api/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: beds, text: `snapshot-clean-turn:after-${words}` }) })).ok, 60_000, 'a message after them')
      await waitFor(() => turns(beds, `after-${words}`) > 0, 90_000, 'the message after them')
      const inStream = stream(bedsSid).split('\n').filter((l) => l.includes('"type":"user"') || l.includes('walnut-injected')).filter((l) => l.includes(text) && !l.includes(next))
      expect([turns(beds, words), turns(beds, next)], inStream.map((l) => l.slice(0, 300)).join('\n')).toEqual([1, 1])
      expect(stream(bedsSid)).not.toMatch(new RegExp(`${text}(?!-second)[^\\n]*${next}`))
    } finally { back.close() }
  }, 600_000)
})
