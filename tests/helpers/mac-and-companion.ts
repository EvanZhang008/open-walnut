/**
 * The Mac's server in the test's own process and the cloud companion as a child, the Mac's link to it through a proxy
 * that a test cuts and gives back, door by door: for the tests of what the two do with one start while both come and go.
 * The companion has the Mac's session runtime in it, the sessions are mock CLIs there. A test file mocks
 * src/constants.js before it imports this.
 */
import { expect } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, setProjectMetadata } from '../../src/core/task-manager.js'
import { listSessions } from '../../src/core/session-tracker.js'
import { COMPANION_HANDOVER_HOST, drainCompanionJournalNow } from '../../src/core/companion-journal-drain.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'
import { runAskedStarts } from '../../src/core/offline-merge/asked-starts.js'
import { journalReadAt, journalWholeAt } from '../../src/core/offline-merge/journals-read.js'
import { tasksBehind } from '../../src/core/replication/copy-behind.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { DaemonConnection, peekDaemonConnection, pushBridgeConfigToHost } from '../../src/providers/daemon-connection.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from './cloud-box-replica.js'
import { isolateFromRealSsh } from './isolate-ssh.js'

/** `/bridge` is both the companion's journal and the link its task queue goes over. */
export const COMPANION_DOOR = '/bridge', MACHINE_DOOR = '/daemon-tunnel'

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** A start carries the session's whole prompt, packed: nothing else the Mac sends that machine at rest comes near. */
const START_BYTES = 5_000
const count = (text: string, part: string): number => text.split(part).length - 1

/**
 * The clocks of both, each through its own test setting: the Mac beats each half second and redials within two, and the
 * companion leads five seconds after the last beat. A test file that takes them mocks SHORT_BREAK_MS (leader/protocol.ts)
 * to less than those five: as in real use, a Mac the companion led for was then away for more than a short break.
 */
const QUICK = { mac: { WALNUT_LEADER_HEARTBEAT_MS: '500', WALNUT_BRIDGE_DIAL_TIMEOUT_MS: '2000' }, companion: { WALNUT_LEADER_TAKEOVER_MS: '5000' } }

/** `quick`: with the clocks above; else the Mac's are those of real use, and the companion leads after 15 s. */
export async function macAndCompanion(o: { quick?: true } = {}) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-own-start-'))
  const env: Record<string, string> = { WALNUT_IN_PROCESS_DAEMON: '1', MOCK_CLAUDE_QUEUE_MIDTURN: '1', MOCK_CLAUDE_READ_NOTES: '1', WALNUT_LEADER_TAKEOVER_MS: '15000', WALNUT_LEADER_TICK_MS: '300', ...(o.quick ? QUICK.companion : {}) }
  const replica: CloudBoxReplica = await startCloudBoxReplica(base, undefined, { env })
  /** From its next restart on, the companion looks this often at what it owes while the Mac answers; 0: as in real use (30 s). */
  const looksEach = (ms: number): void => { env.WALNUT_LEADER_OWED_LOOK_MS = ms ? String(ms) : '' }
  let macAway = false
  const links = {
    /** A door of the companion that stays shut for the Mac after its link is back: the other journal is read first. */
    shut: '',
    /** The link of this machine's own process manager to the restarted companion comes later: until it does, the companion does not lead that machine again. */
    ownLate: false,
    /** The next start the Mac sends that machine is lost on its way, and the Mac's links with it (a start is by far the largest thing sent there). */
    macStartLost: false,
    /** From a start the companion sends that process manager on, what it says (or what that one answers) gets lost on the way; the link looks open. */
    ownMute: '' as '' | 'from a start on' | 'muted' | 'its answers from a start on' | 'unheard',
  }
  const sockets = new Set<net.Socket>()
  const macLeaves = (): void => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }
  /** Its network is back: it dials at once, as after a wake, not at its backoff's next time. */
  const macDials = (): void => { void pushBridgeConfigToHost('__local__'); void peekDaemonConnection(CLOUD_BOX_HOST_ALIAS)?.reconnectNow().catch(() => undefined) }
  const macReturns = (without = ''): void => { links.shut = without; macAway = false; if (o.quick) macDials() }

  const phone = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> => {
    const r = await fetch(`http://127.0.0.1:${replica.port}${p}`, { method, headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await r.text(); let j: any = text; try { j = JSON.parse(text) } catch { /* text */ }
    return { status: r.status, body: j }
  }
  const stream = (sid: string): string => { try { return fs.readFileSync(replica.streamFile(sid), 'utf-8') } catch { return '' } }
  async function waitFor<T>(fn: () => Promise<T> | T, ms: number, what: string, every = 200): Promise<NonNullable<T>> {
    const end = Date.now() + ms; let last: unknown
    while (Date.now() < end) { try { const v = await fn(); if (v) return v as NonNullable<T> } catch (e) { last = e } await new Promise((r) => setTimeout(r, every)) }
    throw new Error(`timed out: ${what} ${String(last ?? '')}\n${replica.diagnostics()}`)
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

  const proxy = net.createServer((client) => {
    client.on('error', () => client.destroy())
    client.once('data', (opening) => {
      client.pause()
      const ofMac = [replica.tokens.mac, replica.tokens.primaryMachine].some((t) => opening.includes(t))
      if (!ofMac && links.ownLate && opening.includes(`GET ${COMPANION_DOOR}`)) { client.destroy(); return }
      if (ofMac && (macAway || (links.shut && opening.includes(links.shut)))) { client.destroy(); return }
      const up = net.connect(replica.port, '127.0.0.1')
      if (ofMac) { sockets.add(client); sockets.add(up) }
      up.write(opening)
      // A connection kept open brings its next call through the same door check.
      client.on('data', (more) => { if (ofMac && links.macStartLost && opening.includes(MACHINE_DOOR) && more.length > START_BYTES) { links.macStartLost = false; macLeaves() } else if (ofMac && links.shut && more.includes(links.shut)) { client.destroy(); up.destroy() } else if (ofMac || links.ownMute !== 'unheard' || !opening.includes(`GET ${COMPANION_DOOR}`)) up.write(more) })
      client.resume()
      up.on('data', (b: Buffer) => {
        if (!ofMac && links.ownMute === 'from a start on' && b.includes('"leader.start"')) links.ownMute = 'muted'
        if (!ofMac && links.ownMute === 'its answers from a start on' && b.includes('"leader.start"')) links.ownMute = 'unheard'
        if (ofMac || links.ownMute !== 'muted' || !opening.includes(`GET ${COMPANION_DOOR}`)) client.write(b)
      })
      up.on('end', () => client.end())
      const end = () => { client.destroy(); up.destroy(); sockets.delete(client); sockets.delete(up) }
      for (const s of [client, up]) { s.on('error', end); s.on('close', end) }
    })
  })
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\nhosts:\n  devbox:\n    hostname: devbox.invalid\nexperimental:\n  companion_own_machine: true\n  companion_starts_sessions: true\nsession_limits:\n  __cloudbox__: 4\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  const isolation = isolateFromRealSsh(base)
  const clocks = DaemonConnection as unknown as { RECONNECT_MAX_DELAY_MS: number }, before = { env: Object.keys(QUICK.mac).map((k) => [k, process.env[k]] as const), redial: clocks.RECONNECT_MAX_DELAY_MS }
  if (o.quick) { Object.assign(process.env, QUICK.mac); clocks.RECONNECT_MAX_DELAY_MS = 2_000 }
  const primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port

  const owesFile = () => path.join(replica.box.data, 'cache', 'journal', 'starts-owed.json')
  const owed = (id: string): any => { try { return JSON.parse(fs.readFileSync(owesFile(), 'utf8')).starts.find((s: any) => s.taskId === id) } catch { return undefined } }
  /** The sessions of that machine whose stream holds `words`, and how often a turn answered them. */
  const ranWith = (words: string): Array<[string, number]> => {
    const dir = path.dirname(replica.streamFile('x'))
    return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => [f.replace('.jsonl', ''), count(fs.readFileSync(path.join(dir, f), 'utf8'), `"result":"${words}"`)] as [string, number]).filter(([, n]) => n > 0)
  }
  /** The start is one of three hours ago: the only thing these tests change by hand, while the companion restarts. */
  const hoursAgo = (): void => { const disk = JSON.parse(fs.readFileSync(owesFile(), 'utf8')); for (const s of disk.starts) s.at -= 3 * 3_600_000; fs.writeFileSync(owesFile(), JSON.stringify(disk)) }

  /** The Mac has a session on that machine, the companion its own copies, and the Mac read its journal. */
  async function ready(): Promise<void> {
    await refreshCloudBoxHost()
    const { task } = await addTask({ title: 'Garden lead', project: 'Garden' })
    await setProjectMetadata('Garden', { default_host: CLOUD_BOX_HOST_ALIAS, default_cwd: path.join(replica.box.projects, 'alpha') })
    await waitFor(async () => (await fetch(`http://127.0.0.1:${primaryPort}/api/v1/tasks/${task.id}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'snapshot-clean-turn:ready' }) })).ok, 120_000, 'the lead to start')
    const lead = await waitFor(async () => (await getTask(task.id)).session_id, 60_000, 'its session')
    for (const part of [lead, 'companion_starts_sessions', `"default_host":"${CLOUD_BOX_HOST_ALIAS}"`]) await waitFor(() => boxHolds(part), 120_000, `the companion's own copy of ${part}`)
    const round = (kind: string): boolean => Number(JSON.parse(fs.readFileSync(path.join(replica.box.data, 'cache', 'replica', `${kind}.json`), 'utf8')).asOf) > 0
    await waitFor(() => round('sessions') && round('config'), 120_000, 'a whole round of its copies')
    await waitFor(() => fs.readFileSync(path.join(replica.box.data, 'cache', 'journal', 'drains.json'), 'utf8').includes('start-owed'), 120_000, 'the Mac\'s first read of the companion\'s journal')
  }
  /** The Mac is away, and the companion leads its machine, its links whole. */
  async function away(): Promise<void> {
    links.ownMute = ''; links.ownLate = false; macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead')
    await macRound()
    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead its machine')
  }
  const task = async (title: string) => String((await phone('POST', '/api/v1/tasks', { title, project: 'Garden' })).body.task?.id)
  /** A start whose command is lost on its way, and a companion that restarts and does not reach its machine. */
  async function lost(title: string, words: string, o: { old?: true } = {}): Promise<string> {
    const id = await task(title)
    links.ownMute = 'from a start on'
    const cut = phone('POST', `/api/v1/tasks/${id}/start`, { message: `snapshot-clean-turn:${words}` }).catch(() => null)
    await waitFor(() => owed(id)?.sentAt, 20_000, 'the start to be on the disk as sent')
    links.ownLate = true
    if (o.old) hoursAgo()
    await replica.restart()
    links.ownMute = ''
    await cut
    return id
  }
  /**
   * The next round of all that gives a start's words on the Mac, over when this resolves: each journal whose door is open
   * read to its end anew, then every start it keeps looked at, and what it gave on its disk.
   */
  async function macRound(): Promise<void> {
    if (links.shut !== COMPANION_DOOR) {
      // One that runs may have read before now: the one after it.
      await drainCompanionJournalNow()
      const from = Date.now()
      await waitFor(async () => { await drainCompanionJournalNow(); return journalWholeAt(COMPANION_HANDOVER_HOST) >= from }, 120_000, 'the Mac to read the companion\'s journal to its end')
    }
    if (links.shut !== MACHINE_DOOR) {
      const link = await waitFor(() => { const c = peekDaemonConnection(CLOUD_BOX_HOST_ALIAS); return c?.connected ? c : null }, 120_000, 'the Mac\'s link to that machine')
      const from = Date.now()
      link.drainJournalSoon()
      await waitFor(() => journalReadAt(CLOUD_BOX_HOST_ALIAS) >= from, 120_000, 'the Mac to read that machine\'s journal')
    }
    await runAskedStarts('the next round')
  }
  /**
   * Nothing said to the session is on its way: no row of it waits on either of the two, and its last line is answered. A
   * Mac that is away gives nothing, and keeps the row of words whose answer it did not hear until it is back.
   */
  async function allAnswered(sid: string): Promise<void> {
    const rows = (): boolean => {
      const dir = path.join(replica.box.data, 'cache', 'send-queue')
      let names: string[] = []
      try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')) } catch { return false }
      return names.some((f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8').includes(sid) } catch { return true } })
    }
    const answered = (): boolean => stream(sid).lastIndexOf('"type":"result"') > stream(sid).lastIndexOf('"subtype":"walnut-injected"')
    await waitFor(async () => !rows() && (macAway || !(await getQueue(sid)).length) && answered(), 60_000, `all that was said to ${sid} to be answered`)
  }
  /**
   * The Mac sent the companion its copy of a task it took, and said with a beat after it that it changed nothing since:
   * gone before that, the companion starts that task only with the Mac (leader/primary-task.ts).
   */
  async function copied(id: string): Promise<void> {
    await waitFor(async () => { const b = await tasksBehind(); return b !== 'many' && !b.includes(id) }, 120_000, 'the companion to have the Mac\'s copy of it')
    const from = Date.now()
    await waitFor(() => {
      const w = JSON.parse(fs.readFileSync(path.join(replica.box.data, 'cache', 'leader', 'companion.json'), 'utf8')).word
      return w.at > from && Array.isArray(w.behind) && !w.behind.includes(id)
    }, 60_000, 'the Mac to have said that its copy is whole')
  }
  const noSecond = async (id: string) => {
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead')
    await macRound()
    expect((await listSessions()).filter((s) => s.taskId === id)).toHaveLength(1)
  }

  return {
    macPort: primaryPort, replica, links, macLeaves, macReturns, phone, stream, waitFor, boxHolds, leads, owed, ranWith, hoursAgo, ready, away, task, lost, noSecond, macRound, allAnswered, copied, looksEach,
    stop: async (): Promise<void> => {
      try { await stopServer() } catch { /* down */ }
      clocks.RECONNECT_MAX_DELAY_MS = before.redial
      for (const [k, v] of before.env) if (v === undefined) delete process.env[k]; else process.env[k] = v
      macLeaves()
      proxy.close()
      await replica.stop()
      isolation.restore()
    },
  }
}
export type MacAndCompanion = Awaited<ReturnType<typeof macAndCompanion>>
