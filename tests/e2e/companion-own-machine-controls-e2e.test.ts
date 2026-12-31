/**
 * A person's controls of sessions on the cloud companion's own machine while the Mac is away, on real
 * processes: this process is the Mac's server, the companion is a child with its own process manager, and
 * the sessions are mock CLIs there. The link of the Mac is cut and comes back.
 *
 *   Stop, Interrupt, Interrupt and send   the machine itself does them once the companion leads it
 *   a queued message, removed / reworded  the Mac queues both: when it is back the first is never sent, the
 *                                         second goes once, in its new words
 *   before the companion leads            nothing is done, and the phone is told so
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from '../helpers/cloud-box-replica.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-own-machine-controls'))
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'
import { personStopNow } from '../../src/core/sessions/person-stop.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'

let base = ''; let isolation: SshIsolation | null = null; let replica: CloudBoxReplica; let primaryPort = 0
const sockets = new Set<net.Socket>(); let proxy: net.Server | null = null; let macAway = false
const macLeaves = () => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }
const macReturns = () => { macAway = false }
const phone = async (method: string, p: string, body?: unknown) => {
  const t = Date.now()
  const r = await fetch(`http://127.0.0.1:${replica.port}${p}`, { method, headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await r.text(); let j: any = text; try { j = JSON.parse(text) } catch { /* text */ }
  return { status: r.status, body: j, ms: Date.now() - t }
}
const post = (p: string, body: unknown) => fetch(`http://127.0.0.1:${primaryPort}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const stream = (sid: string) => { try { return fs.readFileSync(replica.streamFile(sid), 'utf-8') } catch { return '' } }
async function waitFor<T>(fn: () => Promise<T> | T, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms; let last: unknown
  while (Date.now() < end) { try { const v = await fn(); if (v) return v as NonNullable<T> } catch (e) { last = e } await new Promise((r) => setTimeout(r, 200)) }
  throw new Error(`timed out: ${what} ${String(last ?? '')}\n${replica?.diagnostics() ?? ''}`)
}
async function start(message: string): Promise<string> {
  const b = await waitFor(async () => { const r = await post('/api/sessions/quick-start', { cwd: path.join(replica.box.projects, 'alpha'), host: CLOUD_BOX_HOST_ALIAS, message, overrideReadiness: true }); return r.status === 200 ? await r.json() as { sessionId?: string } : null }, 120_000, 'start')
  return b.sessionId!
}
beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-own-ctl-'))
  replica = await startCloudBoxReplica(base, undefined, { env: { MOCK_CLAUDE_QUEUE_MIDTURN: '1', WALNUT_LEADER_TAKEOVER_MS: '15000', WALNUT_LEADER_TICK_MS: '300' } })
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
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
}, 420_000)
afterAll(async () => { try { await stopServer() } catch { /* down */ } macLeaves(); proxy?.close(); await replica?.stop(); isolation?.restore() }, 60_000)

/**
 * The companion's own copy of the sessions names `sid`. While the Mac answers, the phone's reads are the Mac's,
 * so a 200 there does not say so; a session whose copy never got here before the Mac left is one the companion
 * cannot place on a host, and its controls go the Mac's way.
 */
const boxHolds = (sid: string): boolean => {
  const has = (...p: string[]) => { try { return fs.readFileSync(path.join(replica.box.data, 'cache', ...p), 'latin1').includes(sid) } catch { return false } }
  const copied = has('replica', 'home', 'sessions.sqlite') || has('replica', 'home', 'sessions.sqlite-wal')
  return fs.existsSync(path.join(replica.box.data, 'cache', 'replica', 'config.json')) ? copied : has('projections', 'sessions.json')
}
const count = (text: string, part: string) => text.split(part).length - 1
const leads = async () => JSON.stringify((await phone('GET', '/api/leader')).body.leading ?? []).includes(CLOUD_BOX_HOST_ALIAS)

describe('a person\'s controls of sessions on the companion\'s own machine, the Mac away', () => {
  it('act there, on the session named, and the Mac takes each once when it is back', async () => {
    await refreshCloudBoxHost()
    const [a, b, c] = [await start('snapshot-long-turn:900000'), await start('snapshot-long-turn:900000'), await start('snapshot-long-turn:900000')]
    for (const s of [a, b, c]) {
      await waitFor(() => stream(s).includes('"state":"running"'), 60_000, 'running')
      await waitFor(async () => (await phone('GET', `/api/v1/sessions/${s}`)).status === 200, 120_000, 'phone sees it')
      await waitFor(() => boxHolds(s), 120_000, 'the companion\'s own copy of the session')
    }
    await waitFor(async () => JSON.stringify((await phone('GET', '/api/v1/status')).body).includes(CLOUD_BOX_HOST_ALIAS), 60_000, 'box link')

    macLeaves()
    // Two of his messages in the Mac's queue, which it had not sent when its link went.
    await enqueueMessage(c, 'removed words', { id: 'qm-mobile-own-1', sentBy: 'person', source: 'phone', relayTaken: true })
    await enqueueMessage(c, 'first words', { id: 'qm-mobile-own-2', sentBy: 'person', source: 'phone', relayTaken: true })

    // Nobody leads yet: told so, and nothing happened to any of them.
    expect((await phone('POST', `/api/v1/sessions/${a}/interrupt`, {})).status).toBe(503)
    expect(count(stream(a), '"type":"result"')).toBe(0)

    await waitFor(leads, 60_000, 'the companion to lead its machine')
    const ended = await phone('POST', `/api/v1/sessions/${a}/interrupt`, {})
    expect(ended, JSON.stringify(ended)).toMatchObject({ status: 200, body: { status: 'interrupted', sessionId: a, wasRunning: true, viaCompanion: true } })
    await waitFor(() => count(stream(a), '"type":"result"') === 1, 10_000, 'its turn to end')
    expect(count(stream(b), '"type":"result"') + count(stream(c), '"type":"result"')).toBe(0)

    const sent = await phone('POST', `/api/v1/sessions/${b}/messages`, { messageId: 'qm-mobile-own-3', text: 'snapshot-clean-turn:after-it', interrupt: true })
    expect(sent.status, JSON.stringify(sent)).toBeLessThan(300)
    await waitFor(() => stream(b).includes('after-it'), 30_000, 'the words that came with it')

    const gone = await phone('DELETE', `/api/v1/sessions/${c}/queue/qm-mobile-own-1`)
    expect(gone, JSON.stringify(gone)).toMatchObject({ status: 200, body: { ok: true } })
    const reworded = await phone('PATCH', `/api/v1/sessions/${c}/queue/qm-mobile-own-2`, { text: 'second words' })
    expect(reworded, JSON.stringify(reworded)).toMatchObject({ status: 200, body: { ok: true } })

    macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead again')
    // His interrupt keeps that session waiting for him; the one he spoke to goes on.
    await waitFor(async () => (await personStopNow(a))?.by === 'person', 60_000, 'the Mac to know of the interrupt')
    expect(await personStopNow(b)).toBeNull()
    await waitFor(async () => !(await getQueue(c)).some((m) => m.id === 'qm-mobile-own-1'), 60_000, 'the removed message to leave the queue')
    // His next message to it sends what waits.
    await waitFor(async () => (await phone('POST', `/api/v1/sessions/${c}/messages`, { messageId: 'qm-mobile-own-4', text: 'and go on' })).status < 300, 60_000, 'a send with the Mac back')
    await waitFor(() => stream(c).includes('qm-mobile-own-2'), 60_000, 'the reworded message to go')
    await waitFor(() => stream(c).includes('qm-mobile-own-4'), 60_000, 'the next one to go')
    const said = stream(c)
    expect(said).toContain('second words')
    expect(said).not.toContain('first words')
    expect(said).not.toContain('removed words')
    expect(count(said, '"walnutMessageId":"qm-mobile-own-2"')).toBe(1)

    // Stop ends the process of the session named and no other's (the Mac away again).
    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead again')
    expect(await phone('POST', `/api/v1/sessions/${b}/terminate`, {})).toMatchObject({ status: 200, body: { status: 'terminated', sessionId: b } })
    expect(await phone('POST', `/api/v1/sessions/${c}/interrupt`, {})).toMatchObject({ status: 200, body: { wasRunning: true } })
    macReturns()
  }, 600_000)
})
