/**
 * The link to a task's pod is cut under the two long steps of its open, over real links: while the
 * newest commits are relayed to it, and while its copy is set up. The open goes on in the same pod,
 * each step's work is done once, and the start is told once.
 *
 * What's real: two session daemons (the pod, and the machine the code is on), each over a home of its
 * own, the daemon links with a TCP cut in the pod's, git, the scripts, the relay, the manager. Stood in
 * for: the cluster (a controller over an in-memory driver), the invite, and Claude Code's check.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'

const h = vi.hoisted(() => ({ row: async () => {}, dial: async (_h: string) => {}, poked: 0 }))
vi.mock('../../src/constants.js', () => createMockConstants())
vi.mock('../../src/core/net/net-invites.js', () => ({ makeInvite: async () => ({ id: 'i1', expiresAt: Date.now() + 600_000, link: 'ticket', command: '' }) }))
vi.mock('../../src/core/net/net-mac.js', () => ({ syncNet: async () => { await h.row(); return {} } }))
vi.mock('../../src/core/sessions/start-queue.js', async (orig) => ({ ...await orig<object>(), pokeStarts: () => { h.poked++ } }))
vi.mock('../../src/core/hosts/host-connect-action.js', async (orig) => ({ ...await orig<object>(), connectHostNow: async (host: string) => { await h.dial(host) } }))
vi.mock('../../src/core/pods/host.js', async (orig) => ({ ...await orig<object>(), describePod: async () => {}, learnPod: async () => {}, claudeNotReady: async () => null }))

import { WALNUT_HOME } from '../../src/constants.js'
import type { Task } from '../../src/core/types.js'
import { getConfig, updateConfig } from '../../src/core/config-manager.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { driveOpen } from '../../src/core/pods/manager.js'
import { setPodsTransportForTest } from '../../src/core/pods/client.js'
import { PodController } from '../../src/pods/controller.js'
import type { DriverPod, PodDriver } from '../../src/pods/driver.js'
import { DaemonConnection, isDaemonConnected, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { startDaemonTwin, type DaemonTwin } from '../helpers/daemon-twin.js'

const DEV = 'devbox'
let isolation: SshIsolation, podTwin: DaemonTwin, devTwin: DaemonTwin, podHome: string, devHome: string, taskId: string, POD: string
let sha: string, origin: string, work: string

/** The pod's port behind a TCP hop this test can cut. */
const open = new Set<net.Socket>()
let cut = false, through = 0
let onBytes: ((n: number) => void) | null = null
const hop = net.createServer((c) => {
  if (cut) { c.destroy(); return }
  const up = net.connect(podTwin.port, '127.0.0.1')
  for (const s of [c, up]) { open.add(s); s.on('error', () => {}); s.on('close', () => { open.delete(s); c.destroy(); up.destroy() }) }
  c.on('data', (d) => { through += d.length; onBytes?.(through) })
  c.pipe(up); up.pipe(c)
})
const cutFor = (ms: number) => { cut = true; for (const s of open) s.destroy(); setTimeout(() => { cut = false }, ms) }

const pods = new Map<string, DriverPod>()
const opens: string[] = []
const driver: PodDriver = {
  backend: 'one', capabilities: [], list: async () => [...pods.values()],
  open: async (name, r) => { opens.push(name); pods.set(name, { name, taskId: r.taskId, state: 'awake', createdAt: new Date().toISOString() }) },
  sleep: async (n) => { pods.get(n)!.state = 'asleep' }, wake: async (n) => { pods.get(n)!.state = 'awake' }, close: async (n) => { pods.delete(n) },
  loadNote: async () => null, saveNote: async () => {},
}
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' }).trim()

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  isolation = isolateFromRealSsh(path.join(WALNUT_HOME, 'ssh-isolation'))
  podHome = path.join(WALNUT_HOME, 'pod-home'); devHome = path.join(WALNUT_HOME, 'dev-home')
  origin = path.join(WALNUT_HOME, 'origin'); work = path.join(devHome, 'marina')
  for (const d of [podHome, devHome, origin]) await fs.mkdir(d, { recursive: true })
  git(origin, 'init', '-q', '-b', 'main')
  await fs.writeFile(path.join(origin, 'a.txt'), 'a\n')
  git(origin, 'add', '.'); git(origin, 'commit', '-qm', 'one')
  git(devHome, 'clone', '-q', origin, work)
  // Newer than the remote, and it does not compress: a relay of some seconds.
  await fs.writeFile(path.join(work, 'big.bin'), crypto.randomBytes(48 * 1024 * 1024))
  git(work, 'add', '.'); git(work, 'commit', '-qm', 'two')
  sha = git(work, 'rev-parse', 'HEAD')

  const none = { mockCli: path.join(podHome, 'no-cli.mjs') }
  podTwin = await startDaemonTwin({ home: podHome, ...none })
  devTwin = await startDaemonTwin({ home: devHome, ...none })
  await new Promise<void>((r) => hop.listen(0, '127.0.0.1', r))
  const port = (hop.address() as net.AddressInfo).port
  const dial = async (host: string, url: string) => {
    if (isDaemonConnected(host)) return
    const conn = new DaemonConnection(host, { hostname: `${host}.invalid` })
    conn.connect = () => conn.connectDirect(url)
    // Its redial after a drop goes the same way: there is no ssh here.
    ;(conn as unknown as { reconnect: () => Promise<void> }).reconnect = () => conn.connectDirect(url)
    await conn.connectDirect(url)
    setPooledConnectionForTest(host, conn)
  }
  h.dial = (host) => dial(host, `ws://127.0.0.1:${port}`)

  await updateConfig({ experimental: { task_pods: true }, hosts: { [DEV]: { hostname: `${DEV}.invalid`, enabled: true } }, pods: { repos: [{ name: 'marina', url: origin, setup: 'echo run >> ~/setup-runs; sleep 6; touch ready' }], backends: [{ id: 'one', host: 'c1' }] } } as never)
  await dial(DEV, devTwin.url)
  const { task } = await addTask({ title: 'Paint the pier', project: 'Marina' } as never) as unknown as { task: { id: string } }
  taskId = task.id
  POD = `pod-${taskId}`.toLowerCase()
  h.row = async () => { const hosts = (await getConfig()).hosts ?? {}; if (!hosts[POD]) await updateConfig({ hosts: { ...hosts, [POD]: { hostname: `${POD}.invalid`, enabled: true, pod: { backend: 'one', task: taskId } } } } as never) }
  const c = new PodController(driver, { maxAwake: 5, monthUsd: 100, awakeUsdPerHour: 0, keptUsdPerGbMonth: 0 })
  setPodsTransportForTest({ token: async () => 'x'.repeat(40), http: async (_h, req) => {
    const [, , , name, verb] = new URL(req.url).pathname.split('/')
    const v = !verb ? await c.status() : verb === 'open' ? await c.open(name, JSON.parse(req.body!)) : await c[verb as 'sleep'](name)
    return { status: 200, body: JSON.stringify(v) }
  } })
}, 90_000)

afterAll(async () => {
  setPodsTransportForTest(null)
  setPooledConnectionForTest(POD, null); setPooledConnectionForTest(DEV, null)
  for (const s of open) s.destroy()
  hop.close()
  await podTwin?.stop(); await devTwin?.stop()
  isolation?.restore()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the link to a pod is cut while it is opened', () => {
  it('under the relay of the newest commits and under its setup: the open goes on, each done once', async () => {
    const now = new Date().toISOString()
    await updateTaskRaw(taskId, () => ({ start_queue: { wait_for_pod: true }, pod: { backend: 'one', name: POD, at: now, opened_at: now, state: 'wanted', wants: 'open' } }) as never)
    const cuts: string[] = []
    onBytes = (n) => { if (!cuts.length && n > 12 * 1024 * 1024) { cuts.push('relay'); cutFor(5_000) } }
    const seen = new Set<string>()
    const watch = setInterval(() => {
      void getTask(taskId).then((t) => { const p = t?.pod; if (p) seen.add(p.state) })
      // Its setup says it began: cut again, longer than the rest of it takes.
      if (cuts.length === 1) void fs.access(path.join(podHome, 'setup-runs')).then(() => { if (cuts.length === 1) { cuts.push('setup'); cutFor(9_000) } }, () => {})
    }, 200)
    const cfg = (await getConfig()).pods!.repos![0]
    let pod: NonNullable<Task['pod']>
    try {
      await driveOpen(taskId, { repo: cfg, from: { host: DEV, cwd: work } } as never)
      pod = (await getTask(taskId))!.pod!
      // The open leaves its setup going (START_SETUP): it runs on under the second cut, and ends.
      await vi.waitFor(() => fs.access(path.join(pod.cwd!, 'ready')), { timeout: 20_000, interval: 200 })
    } finally { clearInterval(watch) }
    expect(cuts, JSON.stringify(pod)).toEqual(['relay', 'setup'])
    expect(pod).toMatchObject({ backend: 'one', state: 'awake', ready_at: expect.any(String) })
    expect(pod.note).toBeUndefined()
    expect(opens).toEqual([POD])
    expect(seen.has('failed')).toBe(false)
    await vi.waitFor(() => expect(h.poked).toBe(1))
    expect(git(pod.cwd!, 'rev-parse', 'HEAD')).toBe(sha)
    expect(await fs.readFile(path.join(podHome, 'setup-runs'), 'utf8')).toBe('run\n')
  }, 55_000)
})
