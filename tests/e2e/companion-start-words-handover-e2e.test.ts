/**
 * The words of a start, on real processes, with the companion and the primary both coming and going
 * (src/core/leader/starts-owed.ts, src/core/offline-merge/asked-starts.ts):
 *
 *   - the Mac took a start, could not make it yet, and went away again: a press with new words starts it on the
 *     companion's machine, the older words first, and the Mac, back once more, takes that one session over;
 *   - a start that went out and is older than two hours when the Mac is back: that machine is asked first. It made it: its
 *     session is the task's, and nothing says otherwise. It did not: the task says so, and keeps the words;
 *   - a list of the Mac from before it took the task takes the row away for a moment: the start is still made, once.
 *
 * This process is the Mac's server, the companion is a child with the Mac's session runtime in it, the sessions are mock
 * CLIs there (as in tests/e2e/companion-starts-handover-e2e.test.ts). In one process, with every order of events:
 * tests/e2e/companion-start-words-e2e.test.ts.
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
vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-start-words-handover'))
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, setProjectMetadata } from '../../src/core/task-manager.js'
import { listSessions } from '../../src/core/session-tracker.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'

let base = ''; let isolation: SshIsolation | null = null; let replica: CloudBoxReplica; let primaryPort = 0
let proxy: net.Server | null = null; let macAway = false
/** A door of the companion that stays shut for the Mac after its link is back: the other journal is read first. */
let shut = ''
/** `/bridge` is both the companion's journal and the link its task queue goes over. */
const COMPANION_DOOR = '/bridge', MACHINE_DOOR = '/daemon-tunnel'
/** The link of this machine's own process manager to the restarted companion comes later: until it does, the companion does not lead that machine again. */
let ownLinkLate = false
/** From a start the companion sends that process manager on, what it says (or what that one answers) gets lost on the way; the link looks open. */
let ownLinkMute: '' | 'from a start on' | 'muted' | 'its answers from a start on' | 'unheard' = ''
const sockets = new Set<net.Socket>()
const macLeaves = () => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }
const macReturns = (without = '') => { shut = without; macAway = false }

const phone = async (method: string, p: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const r = await fetch(`http://127.0.0.1:${replica.port}${p}`, { method, headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await r.text(); let j: any = text; try { j = JSON.parse(text) } catch { /* text */ }
  return { status: r.status, body: j }
}
const stream = (sid: string) => { try { return fs.readFileSync(replica.streamFile(sid), 'utf-8') } catch { return '' } }
const count = (text: string, part: string) => text.split(part).length - 1
async function waitFor<T>(fn: () => Promise<T> | T, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms; let last: unknown
  while (Date.now() < end) { try { const v = await fn(); if (v) return v as NonNullable<T> } catch (e) { last = e } await new Promise((r) => setTimeout(r, 200)) }
  throw new Error(`timed out: ${what} ${String(last ?? '')}\n${replica?.diagnostics() ?? ''}`)
}
/** The copies the companion keeps for itself hold `part`: while the Mac answers, its reads are the Mac's. */
const boxHolds = (part: string): boolean => {
  const walk = (dir: string): boolean => {
    let names: fs.Dirent[] = []
    try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return false }
    return names.some((d) => {
      const f = path.join(dir, d.name)
      if (d.isDirectory()) return walk(f)
      try { return fs.readFileSync(f, 'latin1').includes(part) } catch { return false }
    })
  }
  return walk(path.join(replica.box.data, 'cache', 'replica')) || walk(path.join(replica.box.data, 'tasks'))
}
const leads = async () => JSON.stringify((await phone('GET', '/api/leader')).body.leading ?? []).includes(CLOUD_BOX_HOST_ALIAS)

beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-own-start-'))
  replica = await startCloudBoxReplica(base, undefined, { env: { WALNUT_IN_PROCESS_DAEMON: '1', MOCK_CLAUDE_QUEUE_MIDTURN: '1', MOCK_CLAUDE_READ_NOTES: '1', WALNUT_LEADER_TAKEOVER_MS: '15000', WALNUT_LEADER_TICK_MS: '300' } })
  proxy = net.createServer((client) => {
    client.on('error', () => client.destroy())
    client.once('data', (opening) => {
      client.pause()
      const ofMac = [replica.tokens.mac, replica.tokens.primaryMachine].some((t) => opening.includes(t))
      if (!ofMac && ownLinkLate && opening.includes(`GET ${COMPANION_DOOR}`)) { client.destroy(); return }
      if (ofMac && (macAway || (shut && opening.includes(shut)))) { client.destroy(); return }
      const up = net.connect(replica.port, '127.0.0.1')
      if (ofMac) { sockets.add(client); sockets.add(up) }
      up.write(opening)
      // A connection kept open brings its next call through the same door check.
      client.on('data', (more) => { if (ofMac && shut && more.includes(shut)) { client.destroy(); up.destroy() } else if (ofMac || ownLinkMute !== 'unheard' || !opening.includes(`GET ${COMPANION_DOOR}`)) up.write(more) })
      client.resume()
      up.on('data', (b: Buffer) => {
        if (!ofMac && ownLinkMute === 'from a start on' && b.includes('"leader.start"')) ownLinkMute = 'muted'
        if (!ofMac && ownLinkMute === 'its answers from a start on' && b.includes('"leader.start"')) ownLinkMute = 'unheard'
        if (ofMac || ownLinkMute !== 'muted' || !opening.includes(`GET ${COMPANION_DOOR}`)) client.write(b)
      })
      up.on('end', () => client.end())
      const end = () => { client.destroy(); up.destroy(); sockets.delete(client); sockets.delete(up) }
      for (const s of [client, up]) { s.on('error', end); s.on('close', end) }
    })
  })
  await new Promise<void>((r) => proxy!.listen(0, '127.0.0.1', r))
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\nhosts:\n  devbox:\n    hostname: devbox.invalid\nexperimental:\n  companion_own_machine: true\n  companion_starts_sessions: true\nsession_limits:\n  __cloudbox__: 4\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
}, 420_000)
afterAll(async () => { try { await stopServer() } catch { /* down */ } macLeaves(); proxy?.close(); await replica?.stop(); isolation?.restore() }, 60_000)

const owesFile = () => path.join(replica.box.data, 'cache', 'journal', 'starts-owed.json')
const owed = (id: string): any => { try { return JSON.parse(fs.readFileSync(owesFile(), 'utf8')).starts.find((s: any) => s.taskId === id) } catch { return undefined } }
/** The sessions of that machine whose stream holds `words`, and how often a turn answered them. */
const ranWith = (words: string): Array<[string, number]> => {
  const dir = path.dirname(replica.streamFile('x'))
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => [f.replace('.jsonl', ''), count(fs.readFileSync(path.join(dir, f), 'utf8'), `"result":"${words}"`)] as [string, number]).filter(([, n]) => n > 0)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** The start is one of three hours ago: the only thing these tests change by hand, while the companion restarts. */
const hoursAgo = (): void => { const disk = JSON.parse(fs.readFileSync(owesFile(), 'utf8')); for (const s of disk.starts) s.at -= 3 * 3_600_000; fs.writeFileSync(owesFile(), JSON.stringify(disk)) }

describe('the words of a start, the companion and the Mac both coming and going', () => {
  it('the companion has its own copies, and the Mac read its journal', async () => {
    await refreshCloudBoxHost()
    const { task } = await addTask({ title: 'Garden lead', project: 'Garden' })
    await setProjectMetadata('Garden', { default_host: CLOUD_BOX_HOST_ALIAS, default_cwd: path.join(replica.box.projects, 'alpha') })
    await waitFor(async () => (await fetch(`http://127.0.0.1:${primaryPort}/api/v1/tasks/${task.id}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'snapshot-clean-turn:ready' }) })).ok, 120_000, 'the lead to start')
    const lead = await waitFor(async () => (await getTask(task.id)).session_id, 60_000, 'its session')
    for (const part of [lead, 'companion_starts_sessions', `"default_host":"${CLOUD_BOX_HOST_ALIAS}"`]) await waitFor(() => boxHolds(part), 120_000, `the companion's own copy of ${part}`)
    const round = (kind: string): boolean => Number(JSON.parse(fs.readFileSync(path.join(replica.box.data, 'cache', 'replica', `${kind}.json`), 'utf8')).asOf) > 0
    await waitFor(() => round('sessions') && round('config'), 120_000, 'a whole round of its copies')
    await waitFor(() => fs.readFileSync(path.join(replica.box.data, 'cache', 'journal', 'drains.json'), 'utf8').includes('start-owed'), 120_000, 'the Mac\'s first read of the companion\'s journal')
  }, 400_000)

  /** The Mac is away, and the companion leads its machine, its links whole. */
  async function away(): Promise<void> {
    ownLinkMute = ''; ownLinkLate = false; macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead')
    await sleep(3_000)
    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead its machine')
  }
  const task = async (title: string) => String((await phone('POST', '/api/v1/tasks', { title, project: 'Garden' })).body.task?.id)
  /** A start whose command is lost on its way, and a companion that restarts and does not reach its machine. */
  async function lost(title: string, words: string, o: { old?: true } = {}): Promise<string> {
    const id = await task(title)
    ownLinkMute = 'from a start on'
    const cut = phone('POST', `/api/v1/tasks/${id}/start`, { message: `snapshot-clean-turn:${words}` }).catch(() => null)
    await waitFor(() => owed(id)?.sentAt, 20_000, 'the start to be on the disk as sent')
    ownLinkLate = true
    if (o.old) hoursAgo()
    await replica.restart()
    ownLinkMute = ''
    await cut
    return id
  }
  const noSecond = async (id: string) => {
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead')
    await sleep(5_000)
    expect((await listSessions()).filter((s) => s.taskId === id)).toHaveLength(1)
  }

  it('the Mac took it, could not make it, and went away again: a new press starts it, older words first, one session', async () => {
    await away()
    const id = await lost('Row to be raked', 'raked')
    // The Mac reads the companion's journal, and not that machine's: it waits for its word.
    macReturns(MACHINE_DOOR)
    await waitFor(() => owed(id)?.handed, 120_000, 'the Mac to have taken it')
    await waitFor(() => getTask(id).catch(() => null), 60_000, 'the task to come')
    // Long enough for the companion to have the task as the Mac holds it: a start of a copy that is behind waits for the Mac.
    await sleep(20_000)
    expect([(await getTask(id)).session_id ?? null, (await getTask(id)).last_start ?? null]).toEqual([null, null])
    expect(owed(id), 'still owed').toMatchObject({ body: { message: 'snapshot-clean-turn:raked' } })
    macLeaves()
    // Nothing of it runs before the press: that machine is not linked yet.
    await sleep(2_000)
    const press = phone('POST', `/api/v1/tasks/${id}/start`, { message: 'snapshot-clean-turn:raked-again' })
    ownLinkLate = false
    const r = await press
    expect([200, 503, 504], JSON.stringify(r)).toContain(r.status)
    expect(JSON.stringify(r.body)).not.toContain('kept for your Mac already')
    await waitFor(() => ranWith('raked-again').length > 0, 120_000, 'the new words to be answered')
    macReturns()
    const sid = await waitFor(async () => (await getTask(id)).session_id, 180_000, 'the Mac to take it over')
    await waitFor(() => !owed(id), 120_000, 'nothing to be owed')
    await noSecond(id)
    expect([ranWith('raked'), ranWith('raked-again')]).toEqual([[[sid, 1]], [[sid, 1]]])
    expect(stream(sid).indexOf('"result":"raked"')).toBeLessThan(stream(sid).indexOf('"result":"raked-again"'))
    await phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
  }, 900_000)

  it('older than two hours, and that machine made it: the Mac asks it first, and takes its session', async () => {
    await away()
    const id = await task('Row to be mulched')
    // That machine makes it, and the companion never hears.
    ownLinkMute = 'its answers from a start on'
    const cut = phone('POST', `/api/v1/tasks/${id}/start`, { message: 'snapshot-clean-turn:mulched' }).catch(() => null)
    await waitFor(() => ranWith('mulched').length > 0, 60_000, 'that machine to have made it')
    expect(owed(id)?.sentAt).toBeGreaterThan(0)
    ownLinkLate = true
    hoursAgo()
    await replica.restart()
    ownLinkMute = ''
    await cut
    macReturns(MACHINE_DOOR)
    await waitFor(() => owed(id)?.handed && getTask(id).catch(() => null), 120_000, 'the Mac to have taken it')
    await sleep(8_000)
    expect(JSON.stringify((await getTask(id)).last_start ?? null), 'the Mac says nothing of it before that machine was asked').not.toContain('never started')
    macReturns()
    const sid = await waitFor(async () => (await getTask(id)).session_id, 180_000, 'the Mac to take its session')
    await waitFor(() => !owed(id), 120_000, 'nothing to be owed')
    await noSecond(id)
    expect(ranWith('mulched')).toEqual([[sid, 1]])
    expect((await getTask(id)).last_start?.state ?? 'none').not.toBe('failed')
    ownLinkLate = false
    await phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
  }, 900_000)

  it('older than two hours, and that machine has nothing of it: the task says that it never started, and keeps the words', async () => {
    await away()
    const id = await lost('Row to be edged', 'edged', { old: true })
    macReturns()
    await waitFor(async () => (await getTask(id).catch(() => null))?.last_start?.state === 'failed', 180_000, 'the task to say so')
    const t = await getTask(id)
    expect(t.last_start!.error).toMatch(/^Did not start: .*never started.*Its words are the description of the task\.$/)
    expect(t.description).toBe('snapshot-clean-turn:edged')
    await waitFor(() => !owed(id), 120_000, 'the companion to hear of it')
    expect(ranWith('edged')).toEqual([])
    // And pressed again, the Mac away once more: started there, with the new words.
    await away()
    await waitFor(() => boxHolds('snapshot-clean-turn:edged'), 60_000, 'its copy')
    const r = await phone('POST', `/api/v1/tasks/${id}/start`, { message: 'snapshot-clean-turn:edged-today' })
    expect(JSON.stringify(r.body)).not.toContain('kept for your Mac already')
    // Made there, or kept where the companion's copy of the task is not the newest yet: either way once, with its words.
    expect(r.status === 200 || /Your start is kept/.test(String(r.body.error?.message)), JSON.stringify(r)).toBe(true)
    macReturns()
    const sid = await waitFor(async () => (await getTask(id)).session_id, 180_000, 'the Mac to take it over')
    await waitFor(() => !owed(id) && ranWith('edged-today').length > 0, 120_000, 'its words to be answered, and nothing to be owed')
    await noSecond(id)
    expect([ranWith('edged-today'), ranWith('edged')]).toEqual([[[sid, 1]], []])
    await phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
  }, 900_000)

  it('a list from before the Mac took the task takes its row away for a moment: still owed, and made once', async () => {
    await away()
    const id = await lost('Row to be sown', 'sown')
    macReturns(MACHINE_DOOR)
    await waitFor(() => getTask(id).catch(() => null), 120_000, 'the task to come')
    await waitFor(() => owed(id)?.handed, 60_000, 'the Mac to have taken the start')
    const list = async (entries: unknown[], asOf: number) => (await fetch(`http://127.0.0.1:${replica.port}/bridge/replica`, { method: 'POST', headers: { authorization: `Bearer ${replica.tokens.primaryMachine}`, 'content-type': 'application/json' }, body: JSON.stringify({ op: 'sync', kind: 'tasks', entries, asOf }) })).json() as Promise<Record<string, any>>
    const before = JSON.parse(fs.readFileSync(path.join(replica.box.data, 'cache', 'task-replica.json'), 'utf8')) as { order: string[]; hashes: Record<string, string>; asOf: number }
    const entries = before.order.filter((k) => k !== id).map((k) => ({ k, h: before.hashes[k] ?? 'a'.repeat(12) }))
    let said: unknown
    await waitFor(async () => { const r = await list(entries, before.asOf).catch((e: unknown) => ({ error: String(e) }) as Record<string, unknown>); said = r; return r.removed === 1 }, 60_000, 'the row to go').catch((e: unknown) => { throw new Error(`${JSON.stringify(said)} ${String(e)}`) })
    await sleep(3_000)
    expect(owed(id), 'still owed').toMatchObject({ body: { message: 'snapshot-clean-turn:sown' } })
    macReturns()
    const sid = await waitFor(async () => (await getTask(id)).session_id, 180_000, 'it to be made')
    await waitFor(() => ranWith('sown').length > 0, 90_000, 'its answer')
    await waitFor(() => !owed(id), 120_000, 'nothing to be owed')
    ownLinkLate = false
    await noSecond(id)
    expect(ranWith('sown')).toEqual([[sid, 1]])
  }, 900_000)
})
