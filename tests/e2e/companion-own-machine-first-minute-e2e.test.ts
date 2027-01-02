/**
 * The cloud companion's own machine in the first minute without the Mac, and after a restart of the companion,
 * on real processes: this process is the Mac's server, the companion is a child with the Mac's session runtime
 * in it, the sessions are mock CLIs there and call through their machine's own socket.
 *
 *   - before the companion leads (its takeover window is far longer than the calls): a session's reads are
 *     answered from the companion's copy and say how old it is, a write is kept, and what only a leader does is
 *     told to ask again in a moment. Until 2026-12-31 every one of them waited for the lead, or 82 s;
 *   - what the person asks of the Mac alone says so: its settings. Their start of a task that runs elsewhere is kept with
 *     its words, and says so (the Mac makes it: tests/e2e/companion-start-words-handover-e2e.test.ts);
 *   - a task a session starts there reads as running to the one that started it, with its session, its
 *     conversation and its line on the phone;
 *   - after a restart the companion leads that machine again at the epoch it held, with no takeover window, and
 *     words sent in between reach the session once.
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
vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-first-minute'))
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, setProjectMetadata } from '../../src/core/task-manager.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'
import { ASK_AGAIN_WORDS } from '../../src/providers/unled-calls-core.js'

let base = ''; let isolation: SshIsolation | null = null; let replica: CloudBoxReplica; let primaryPort = 0
let proxy: net.Server | null = null; let macAway = false
const sockets = new Set<net.Socket>()
const macLeaves = () => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }

const phone = async (method: string, p: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const r = await fetch(`http://127.0.0.1:${replica.port}${p}`, { method, headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await r.text(); let j: any = text; try { j = JSON.parse(text) } catch { /* text */ }
  return { status: r.status, body: j }
}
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
const lead = async (): Promise<{ epoch: number } | undefined> => ((await phone('GET', '/api/leader')).body.leading as Array<{ host: string; epoch: number }> | undefined)?.find((l) => l.host === CLOUD_BOX_HOST_ALIAS)
const startsOwed = () => JSON.parse(fs.readFileSync(path.join(replica.box.data, 'cache', 'journal', 'starts-owed.json'), 'utf8')).starts as unknown[]
const listedTask = async (id: string) => ((await phone('GET', '/api/v1/tasks')).body.tasks as any[]).find((t) => t.id === id)
const listedSession = async (taskId: string) => ((await phone('GET', '/api/v1/sessions')).body.sessions as any[]).find((s) => s.task_id === taskId)

beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-first-minute-'))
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
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\nhosts:\n  devbox:\n    hostname: devbox.invalid\nexperimental:\n  companion_own_machine: true\n  companion_starts_sessions: true\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
}, 420_000)
afterAll(async () => { try { await stopServer() } catch { /* down */ } macLeaves(); proxy?.close(); await replica?.stop(); isolation?.restore() }, 60_000)

describe('the companion\'s own machine, the Mac gone', () => {
  let me = '', mine = '', far = '', knots = '', sid = ''

  it('a session the Mac started there, and the copies', async () => {
    await refreshCloudBoxHost()
    await setProjectMetadata('Sails', { default_host: 'devbox', default_cwd: '/home/user/sails' })
    await setProjectMetadata('Dock', { default_host: CLOUD_BOX_HOST_ALIAS, default_cwd: path.join(replica.box.projects, 'alpha') })
    mine = (await addTask({ title: 'Dock lead', project: 'Dock' })).task.id
    far = (await addTask({ title: 'Mend the mainsail', project: 'Sails' })).task.id
    await waitFor(async () => (await fetch(`http://127.0.0.1:${primaryPort}/api/v1/tasks/${mine}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'snapshot-clean-turn:ready' }) })).ok, 120_000, 'the lead to start')
    me = await waitFor(async () => (await getTask(mine)).session_id, 60_000, 'the lead\'s session')
    await waitFor(() => stream(me).includes('ready'), 60_000, 'the lead\'s turn')
    const copy = (kind: string) => fs.readFileSync(path.join(replica.box.data, 'cache', 'replica', `${kind}.json`), 'utf8')
    await waitFor(() => copy('sessions').includes(me) && Number(JSON.parse(copy('sessions')).asOf) > 0 && copy('config').includes('companion_starts_sessions'), 120_000, 'the companion\'s own copies')
    await waitFor(() => fs.readFileSync(path.join(replica.box.data, 'cache', 'journal', 'drains.json'), 'utf8').includes('task-create'), 120_000, 'the Mac\'s first read of the companion\'s journal')
    // It says that it is this machine's own server at its rounds, before any lead (backup-leader.ts sayOwnServer).
    await waitFor(async () => await listedTask(far) && await listedTask(mine), 60_000, 'both tasks in the companion\'s own copy')
  }, 400_000)

  it('before the companion leads, reads are answered with their age, a write is kept, and the rest is told to ask again', async () => {
    macLeaves()
    const [get, all, history, wrote, start, made] = await Promise.all([
      as(me, 'task_get', { id: far }), as(me, 'task_list', { scope: 'all' }), as(me, 'task_history', { id: far }),
      as(me, 'task_update', { id: far, priority: 'important' }), as(me, 'task_start', { id: far, message: 'snapshot-clean-turn:mended' }),
      as(me, 'task_create', { title: 'Coil the ropes', project: 'Dock', message: 'snapshot-clean-turn:coiled' }),
    ])
    // None waited for the lead: nobody leads yet.
    expect(await lead()).toBeUndefined()
    for (const r of [get, all, history]) expect(r, JSON.stringify(r).slice(0, 600)).toMatchObject({ ok: true, result: { offline: true, as_of: expect.stringMatching(/^\d{4}-/) } })
    expect(get.result.task ?? get.result).toMatchObject({ id: far, title: 'Mend the mainsail' })
    expect(wrote, JSON.stringify(wrote).slice(0, 600)).toMatchObject({ ok: true })
    expect(await listedTask(far)).toMatchObject({ priority: 'important' })
    expect(start, JSON.stringify(start)).toMatchObject({ ok: false, error: { code: 'hub_unreachable', message: expect.stringContaining(ASK_AGAIN_WORDS), retryAfterMs: expect.any(Number) } })
    // A create that starts its task is as a start: none is left made with nobody to start it.
    expect(made, JSON.stringify(made)).toMatchObject({ ok: false, error: { code: 'hub_unreachable', message: expect.stringContaining(ASK_AGAIN_WORDS) } })
    expect(((await phone('GET', '/api/v1/tasks')).body.tasks as any[]).map((t) => t.title)).not.toContain('Coil the ropes')
  }, 120_000)

  it('the person hears what waits for the Mac, and a task marked for them says so', async () => {
    const before = (await phone('GET', '/api/config')).body.config.experimental
    const set = await phone('PUT', '/api/config', { experimental: { companion_own_machine: false } })
    expect(set, JSON.stringify(set)).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'config_writes_need_mac' } } })
    expect((await phone('GET', '/api/config')).body.config.experimental).toEqual(before)
    const start = await phone('POST', `/api/v1/tasks/${far}/start`, { message: 'snapshot-clean-turn:mended' })
    expect(start, JSON.stringify(start)).toMatchObject({ status: 503, body: { error: { code: 'start_not_known', message: expect.stringMatching(/Nothing was started yet\. Your start is kept, and Walnut makes it by itself as soon as it can\./) } } })
    expect(startsOwed()).toMatchObject([{ taskId: far, body: { message: 'snapshot-clean-turn:mended' } }])
    expect(await phone('PATCH', `/api/v1/tasks/${far}`, { phase: 'NEED_ACTION' })).toMatchObject({ status: 200 })
    expect((await listedTask(far)).user_status).toMatchObject({ state: 'needs' })
  }, 60_000)

  it('a task a session starts there runs to everyone who asks', async () => {
    await waitFor(lead, 180_000, 'the companion to lead its machine')
    // The start that was kept above is for devbox, which the Mac alone reaches: still kept with its words, and not made here.
    expect(startsOwed()).toMatchObject([{ taskId: far, body: { message: 'snapshot-clean-turn:mended' } }])
    expect(await listedSession(far)).toBeUndefined()
    const made = await as(me, 'task_create', { title: 'Tie the knots', project: 'Dock', description: 'Tie them', message: 'snapshot-clean-turn:tied' })
    knots = String(made.result?.id)
    expect(made.result?.execution, JSON.stringify(made)).toMatchObject({ state: 'running' })
    sid = String((await waitFor(() => listedSession(knots), 60_000, 'its session in the phone\'s list')).id)
    await waitFor(() => stream(sid).includes('"result":"tied"'), 60_000, 'its first turn')
    const got = await waitFor(async () => { const r = await as(me, 'task_get', { id: knots }); return r.result?.task?.execution?.state === 'idle' ? r : null }, 60_000, 'its state')
    expect(got.result.next).not.toMatch(/Not started/)
    expect((await as(me, 'task_sessions', { id: knots })).result.sessions.map((s: any) => s.session_id)).toEqual([sid])
    expect(JSON.stringify((await as(me, 'task_history', { id: knots })).result.messages)).toContain('tied')
    expect(await phone('GET', `/api/v1/sessions/${sid}/transcript`)).toMatchObject({ status: 200 })
    // Nothing of it waits on the Mac, which never heard of it: its list of waiting messages is whole here. One the Mac started has its list there.
    expect(await phone('GET', `/api/v1/sessions/${sid}/queue`)).toMatchObject({ status: 200, body: { messages: [] } })
    expect(await phone('GET', `/api/v1/sessions/${me}/queue`)).toMatchObject({ status: 503, body: { error: { code: 'bridge_offline' } } })
    const sent = await as(me, 'task_send', { to: knots, text: 'snapshot-clean-turn:and-checked', expect_reply: false })
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { targetSessionId: sid } })
    await waitFor(() => stream(sid).includes('and-checked'), 60_000, 'the message')
    // A start with no words says how to write to it.
    expect(await as(me, 'task_start', { id: knots })).toMatchObject({ ok: false, error: { api: { status: 409, code: 'session_exists' }, message: expect.stringContaining('task_send') } })
    const noted = await as(me, 'task_note_write', { id: knots, content: 'Bowlines only.', mode: 'append' })
    expect(noted.ok, JSON.stringify(noted)).toBe(true)
    expect((await as(me, 'task_get', { id: knots, fields: ['note'] })).result.not_in_this_answer).toContain('an addition to the note')
  }, 400_000)

  it('after a restart it leads that machine again at the same epoch, and the words sent meanwhile arrive once', async () => {
    const held = (await lead())!.epoch
    await replica.restart()
    expect(await listedSession(knots)).toMatchObject({ id: sid })
    expect(await phone('GET', `/api/v1/sessions/${sid}`)).toMatchObject({ status: 200 })
    const said = await phone('POST', `/api/v1/sessions/${sid}/messages`, { messageId: 'qm-mobile-first-minute-1', text: 'snapshot-clean-turn:mind-the-end' })
    expect(said.status, JSON.stringify(said)).toBeLessThan(300)
    // At the epoch it held: a takeover would have raised it.
    expect(await waitFor(lead, 60_000, 'the companion to lead its machine again')).toMatchObject({ epoch: held })
    await waitFor(() => stream(sid).includes('"result":"mind-the-end"'), 60_000, 'the person\'s words')
    expect(stream(sid).split('"result":"mind-the-end"')).toHaveLength(2)
  }, 200_000)
})
