/**
 * What a session did last, while the Mac was away, is what the Mac shows when it is back, on real processes:
 * this process is the Mac's server, the companion is a child with the Mac's session runtime in it, the sessions
 * are mock CLIs there. Each says its turn ended, whatever came before it:
 *
 *   stopped from the phone and written to again      it answered, and it is idle
 *   the same, and its process ended after the answer  its turn is over all the same
 *   its process ended after its turn, never stopped   the same
 *   one of the Mac's own from before                  stopped there and written to again
 *   one of the Mac's own whose process ended there
 *
 * And one stopped with nothing after it stays stopped. One the Mac started the moment before it left is written to
 * from the phone all the while: its machine names it, no copy does yet.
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
vi.mock('../../src/constants.js', () => createMockConstants('walnut-own-machine-turn-end'))
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, setProjectMetadata } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'

let base = ''; let isolation: SshIsolation | null = null; let replica: CloudBoxReplica; let primaryPort = 0
let proxy: net.Server | null = null; let macAway = false
const sockets = new Set<net.Socket>()
const macLeaves = () => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }
const call = async (port: number, method: string, p: string, body?: unknown, token?: string): Promise<{ status: number; body: any }> => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const phone = (method: string, p: string, body?: unknown) => call(replica.port, method, p, body, replica.tokens.phone)
const mac = (method: string, p: string, body?: unknown) => call(primaryPort, method, p, body)
const stream = (sid: string) => { try { return fs.readFileSync(replica.streamFile(sid), 'utf-8') } catch { return '' } }
async function waitFor<T>(fn: () => Promise<T> | T, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms; let last: unknown
  while (Date.now() < end) { try { const v = await fn(); if (v) return v as NonNullable<T> } catch (e) { last = e } await new Promise((r) => setTimeout(r, 200)) }
  throw new Error(`timed out: ${what} ${String(last ?? '')}\n${replica?.diagnostics() ?? ''}`)
}
const leads = async () => JSON.stringify((await phone('GET', '/api/leader')).body.leading ?? []).includes(CLOUD_BOX_HOST_ALIAS)
const boxHolds = (part: string): boolean => {
  const walk = (dir: string): boolean => {
    let names: fs.Dirent[] = []
    try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return false }
    return names.some((d) => { const f = path.join(dir, d.name); if (d.isDirectory()) return walk(f); try { return fs.readFileSync(f, 'latin1').includes(part) } catch { return false } })
  }
  return walk(path.join(replica.box.data, 'cache', 'replica')) || walk(path.join(replica.box.data, 'tasks'))
}
/** Words the mock CLI answers and stays for; any other words it answers and then ends. */
const stays = (words: string) => `snapshot-clean-turn:${words}`
const results = (sid: string) => stream(sid).split('"type":"result"').length - 1

/** One session in the phone's hands: the turns it is given there, in order. */
interface Row { task: string; sid: string }
let n = 0
async function say(sid: string, text: string): Promise<void> {
  const before = results(sid)
  const id = `qm-mobile-row-${++n}`
  await waitFor(async () => (await phone('POST', `/api/v1/sessions/${sid}/messages`, { messageId: id, text })).status < 300, 30_000, `"${text}" to be taken`)
  await waitFor(() => results(sid) > before, 60_000, `an answer to "${text}"`)
}
async function stop(sid: string): Promise<void> {
  expect(await phone('POST', `/api/v1/sessions/${sid}/terminate`, {})).toMatchObject({ status: 200, body: { status: 'terminated' } })
}
async function startFrom(where: 'phone' | 'mac', title: string, words: string): Promise<Row> {
  const c = where === 'phone' ? phone : mac
  const task = where === 'phone' ? String((await phone('POST', '/api/v1/tasks', { title, project: 'Garden' })).body.task.id) : (await addTask({ title, project: 'Garden' })).task.id
  const r = await waitFor(async () => { const a = await c('POST', `/api/v1/tasks/${task}/start`, { message: words }); return a.status < 300 ? a : Promise.reject(new Error(JSON.stringify(a))) }, 120_000, `${title} to start`)
  const sid = (r.body.sessionId as string | undefined) ?? await waitFor(async () => (await getTask(task)).session_id, 60_000, 'its session')
  await waitFor(() => results(sid) > 0, 60_000, `the first answer of ${title}`)
  return { task, sid }
}

beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-own-end-'))
  replica = await startCloudBoxReplica(base, undefined, { env: { WALNUT_IN_PROCESS_DAEMON: '1', MOCK_CLAUDE_QUEUE_MIDTURN: '1', MOCK_CLAUDE_READ_NOTES: '1', WALNUT_LEADER_TAKEOVER_MS: '15000', WALNUT_LEADER_TICK_MS: '300' } })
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
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\nexperimental:\n  companion_own_machine: true\n  companion_starts_sessions: true\nsession_limits:\n  __cloudbox__: 10\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
}, 420_000)
afterAll(async () => { try { await stopServer() } catch { /* down */ } macLeaves(); proxy?.close(); await replica?.stop(); isolation?.restore() }, 60_000)

describe('the Mac, back, shows what a session did last', () => {
  it('a turn that ran to its end is a finished turn, whatever came before it', async () => {
    await refreshCloudBoxHost()
    await setProjectMetadata('Garden', { default_host: CLOUD_BOX_HOST_ALIAS, default_cwd: path.join(replica.box.projects, 'alpha') })
    const rows: Record<string, Row> = {}
    for (const name of ['own, stopped and written to', 'own, its process ended']) rows[name] = await startFrom('mac', name, stays('first'))
    for (const part of [...Object.values(rows).map((r) => r.sid), 'companion_starts_sessions', `"default_host":"${CLOUD_BOX_HOST_ALIAS}"`]) await waitFor(() => boxHolds(part), 120_000, `the companion's own copy of ${part}`)
    await waitFor(() => fs.readFileSync(path.join(replica.box.data, 'cache', 'journal', 'drains.json'), 'utf8').includes('task-start-primary'), 120_000, 'the Mac\'s first read of the companion\'s journal')
    for (const r of Object.values(rows)) await waitFor(async () => (await getTask(r.task)).phase === 'NEED_ACTION', 60_000, 'its first turn to be over on the Mac')

    // One more, started the moment before it leaves: no copy has its name yet, its machine does.
    const late = (await addTask({ title: 'started as the Mac left', project: 'Garden' })).task.id
    await waitFor(() => boxHolds(late), 60_000, 'the companion\'s copy of the task')
    const lateSid = await waitFor(async () => (await mac('POST', `/api/v1/tasks/${late}/start`, { message: stays('first') })).body.sessionId as string, 60_000, 'its session to start')
    rows['started as the Mac left'] = { task: late, sid: lateSid }
    macLeaves()
    const copied = boxHolds(lateSid)
    await waitFor(leads, 90_000, 'the companion to lead its machine')
    for (const name of ['stopped and written to', 'stopped, written to, its process ended', 'its process ended', 'stopped alone']) rows[name] = await startFrom('phone', name, name === 'its process ended' ? 'count the beds' : stays('first'))
    expect(copied, 'its name had reached no copy').toBe(false)
    await waitFor(() => results(lateSid) > 0, 60_000, 'its first answer')
    await say(lateSid, stays('again'))
    for (const [name, r] of Object.entries(rows)) {
      if (name.includes('stopped')) await stop(r.sid)
      if (name.includes('written to')) await say(r.sid, name.includes('process ended') ? 'count the rows' : stays('again'))
      if (name === 'own, its process ended') await say(r.sid, 'count the rows')
    }

    macAway = false
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead again')
    await waitFor(async () => { for (const r of Object.values(rows)) if (!(await getSessionByClaudeId(r.sid))) return false; return true }, 180_000, 'the Mac to take them over')
    const shown = async () => {
      const all = (await mac('GET', '/api/v1/tasks')).body.tasks as any[]
      const out: Record<string, unknown> = {}
      for (const [name, r] of Object.entries(rows)) { const t = all.find((x) => x.id === r.task), s = await getSessionByClaudeId(r.sid); out[name] = [t?.phase, t?.user_status?.kind ?? t?.user_status?.state, s?.process_status, s?.stopRequest?.state ?? null, s?.status_changed_by ?? null] }
      return out
    }
    const finished = Object.entries(rows).filter(([name]) => name !== 'stopped alone')
    const of = (now: Record<string, unknown>, name: string) => now[name] as [phase: string, status: string, process: string, stop: string | null, by: string | null]
    // A stop made there is settled once the host's journal is read to its end, after the turns are handed back.
    await waitFor(async () => { const now = await shown(); return finished.every(([name]) => of(now, name)[0] === 'NEED_ACTION' && of(now, name)[1] !== 'stuck' && of(now, name)[3] !== 'pending') }, 150_000, 'every finished turn to read as one, and each stop to be settled')
      .catch(async (err: Error) => { throw new Error(`${JSON.stringify(await shown(), null, 1)}\n${err.message.slice(0, 300)}`) })
    const now = await shown()
    // What came after a stop ended by itself: the session says that, and not the older stop.
    expect(of(now, 'stopped, written to, its process ended'), JSON.stringify(now, null, 1)).toEqual(['NEED_ACTION', expect.any(String), 'stopped', 'confirmed', 'snapshot'])
    expect((await getSessionByClaudeId(rows['stopped alone']!.sid))?.process_status).toBe('stopped')
  }, 900_000)
})
