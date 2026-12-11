/**
 * E2E: a restart by handover (experiment restart_handover, src/web/handover/), with real servers:
 * two Walnut server processes on one free port and one temp home (tests/helpers/handover-servers.ts).
 * The new one starts beside the old one (WALNUT_HANDOVER_FROM, as the service launcher starts it),
 * binds the port beside it, and the old one lets go of everything before the new one takes the lock.
 *
 * While it runs: a prober opens a fresh connection every 20 ms and another reuses one keep-alive
 * connection, a page socket reconnects as the web client does, and a writer creates a task every 50 ms.
 * Pass: no refused or reset connection, every answer right (a 503 the handover turned away answered
 * on its one retry), one 4003 close and a reconnect, every task written before and after present,
 * the old server exits 0, the new one holds the instance lock and the next handover works.
 *
 * Also: a new server whose old one has no door fails at once and the old one serves on (the
 * sequential restart still works after it); a new server that dies after it took over is replaced by
 * a plain start that serves everything; and nothing of the home is written before the takeover.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { makeMachine } from '../../scripts/leader-switch/world.js'
import {
  answered, clientRequest, freePort, loop, pageSocket, ready, request, snapshotTree, startSrv, stopSrv, treeChanges, waitUntil, type Srv,
} from '../helpers/handover-servers.js'
import { encode, handoverSocketPath, handoverTokenFile, lineReader, type HandoverMessage } from '../../src/web/handover/protocol.js'

const roots: string[] = []
const servers: Srv[] = []
afterAll(async () => {
  await Promise.all(servers.map((s) => stopSrv(s)))
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true })
})

/** A short root: the door is a unix socket under the home (104 bytes on macOS). */
function world(name: string, port: number, handover = true) {
  const root = fs.mkdtempSync(path.join('/tmp', `ho-${name}-`))
  roots.push(root)
  const m = makeMachine(root, 'm', port)
  fs.mkdirSync(m.home, { recursive: true })
  fs.writeFileSync(path.join(m.home, 'config.yaml'), handover ? 'experimental:\n  restart_handover: true\n' : 'experimental: {}\n')
  return m
}

function run(m: ReturnType<typeof world>, label: string, env: Record<string, string> = {}): Srv {
  const s = startSrv(m, label, env)
  servers.push(s)
  return s
}

const lockPid = (home: string) => (JSON.parse(fs.readFileSync(path.join(home, 'server.lock.json'), 'utf8')) as { pid: number }).pid
const gateLine = (s: Srv) => {
  const line = s.text().split('\n').find((l) => l.includes('handover: the gate is open'))
  const m = line?.match(/"longestHoldMs":(\d+)/)
  return m ? Number(m[1]) : null
}

describe('a restart by handover, real servers', () => {
  it('nothing is refused, one 4003 and a reconnect, every task kept, the new one owns the home; the next handover works too', async () => {
    const port = await freePort()
    const m = world('main', port)
    const a = run(m, 'a')
    expect(await ready(a), a.text().slice(-3000)).toBe(true)
    expect(fs.existsSync(handoverTokenFile(m.home))).toBe(true)

    const keep = new http.Agent({ keepAlive: true, maxSockets: 1 })
    const fresh = loop(20, () => clientRequest(port, { path: '/api/config' }))
    const reused = loop(20, () => clientRequest(port, { path: '/api/config', agent: keep }, true))
    const page = pageSocket(port)
    let n = 0
    const titles: string[] = []
    const writer = loop(50, async () => {
      const title = `handover task ${++n} ${Date.now()}`
      const r = await clientRequest(port, { method: 'POST', path: '/api/tasks', body: { title } })
      if (answered(r)) titles.push(title)
      return r
    })
    // The old one serves the page socket, the probers and the writer before the handover starts.
    await waitUntil(() => page.opens === 1 && fresh.answers.length >= 5 && reused.answers.length >= 5 && titles.length >= 3, 30_000)
    expect(page.opens).toBe(1)

    const handoverAt = Date.now()
    const b = run(m, 'b', { WALNUT_HANDOVER_FROM: String(a.pid) })
    const bReady = await ready(b)
    if (!bReady) await Promise.race([a.exit, new Promise((r) => setTimeout(r, 20_000))])
    expect(bReady, `${b.text().slice(-2000)}\n--- old (alive ${a.alive()}) ---\n${a.text().split('\n').filter((l) => !/GET \/api\/config|task created|emit task|POST \/api\/tasks/.test(l)).slice(-40).join('\n')}`).toBe(true)
    const readyMs = Date.now() - handoverAt
    const aExit = await Promise.race([a.exit, new Promise<null>((r) => setTimeout(() => r(null), 15_000))])
    await new Promise((r) => setTimeout(r, 1_500))
    await Promise.all([fresh.stop(), reused.stop(), writer.stop()])
    page.stop()
    keep.destroy()

    const all = [...fresh.answers, ...reused.answers, ...writer.answers]
    const wrong = all.filter((x) => !answered(x))
    const slowest = Math.max(...all.map((x) => x.ms))
    const held = gateLine(b)
    console.log(`handover e2e: new server ready ${readyMs} ms after its start; gate held up to ${held} ms; slowest answer ${slowest} ms; `
      + `${fresh.answers.length} fresh, ${reused.answers.length} keep-alive, ${writer.answers.length} writes; `
      + `turned away and retried: ${all.filter((x) => x.handover).length}; keep-alive sockets the old one closed (asked again): ${reused.answers.filter((x) => x.error && !x.reset).length}; `
      + `fresh reads reset at the old listener's close (asked again): ${all.filter((x) => x.reset).length}; `
      + `page closes ${JSON.stringify(page.closes.map((c) => ({ code: c.code, reconnectMs: c.reopenedAt ? c.reopenedAt - c.at : null })))}`)
    // Not one refused fresh connection; a reset only as the old listener closed (a read, asked again by
    // the client's quiet retry; a write is never reset here); every answer right by the client's own rule.
    expect(fresh.answers.filter((x) => x.error && !x.reset)).toEqual([])
    expect(all.filter((x) => x.reset).length).toBeLessThanOrEqual(3)
    expect(wrong).toEqual([])
    // A turned-away request is only ever a 503 the handover marked.
    expect(all.filter((x) => x.status !== undefined && (x.status < 200 || x.status >= 300) && !(x.status === 503 && x.handover))).toEqual([])
    // The page's socket closed once, with 4003, and came back.
    expect(page.closes.map((c) => c.code)).toEqual([4003])
    expect(page.closes[0]!.reopenedAt).toBeDefined()
    expect(page.closes[0]!.reopenedAt! - page.closes[0]!.at).toBeLessThan(15_000)
    // The old one exited on its own, cleanly; the new one holds the lock.
    expect(aExit).toEqual({ code: 0, signal: null })
    expect(lockPid(m.home)).toBe(b.pid)
    expect(held).not.toBeNull()
    // Every task written, before, during and after, is there.
    expect(titles.length).toBeGreaterThan(20)
    const list = await request(port, { path: '/api/tasks' })
    expect(list.status).toBe(200)
    expect(titles.filter((t) => !list.body.includes(t))).toEqual([])

    // The steady state: the server that took over is taken over from in turn.
    const c = run(m, 'c', { WALNUT_HANDOVER_FROM: String(b.pid) })
    expect(await ready(c), c.text().slice(-3000)).toBe(true)
    expect(await Promise.race([b.exit, new Promise<null>((r) => setTimeout(() => r(null), 15_000))])).toEqual({ code: 0, signal: null })
    expect(lockPid(m.home)).toBe(c.pid)

    // A new server that dies after it took over: the launcher's put-back is a plain start, which serves everything.
    process.kill(c.pid, 'SIGKILL')
    await c.exit
    const d = run(m, 'd')
    expect(await ready(d), d.text().slice(-3000)).toBe(true)
    const after = await request(port, { path: '/api/tasks' })
    expect(titles.filter((t) => !after.body.includes(t))).toEqual([])
    await stopSrv(d)
  }, 400_000)

  it('an old server with no door: the new one fails at once and the old one serves on; the plain restart still works', async () => {
    const port = await freePort()
    const m = world('nodoor', port, false)
    const a = run(m, 'a')
    expect(await ready(a), a.text().slice(-3000)).toBe(true)
    expect(fs.existsSync(handoverTokenFile(m.home))).toBe(false)
    const fresh = loop(20, () => clientRequest(port, { path: '/api/config' }))
    const b = run(m, 'b', { WALNUT_HANDOVER_FROM: String(a.pid) })
    const bExit = await Promise.race([b.exit, new Promise<null>((r) => setTimeout(() => r(null), 60_000))])
    await fresh.stop()
    expect(bExit?.code).not.toBe(0)
    expect(b.text()).toMatch(/no door/)
    expect(fresh.answers.filter((x) => !answered(x))).toEqual([])
    expect(a.alive()).toBe(true)
    expect(lockPid(m.home)).toBe(a.pid)
    // Today's restart: stop, then start.
    await stopSrv(a)
    const c = run(m, 'c')
    expect(await ready(c), c.text().slice(-3000)).toBe(true)
    expect((await request(port, { path: '/api/config' })).status).toBe(200)
    await stopSrv(c)
  }, 300_000)

  it('nothing of the home is written before the old server let go', async () => {
    const port = await freePort()
    const m = world('ratchet', port)
    // A server of this home ran once (its stores and layout exist), then stopped: the home as a restart finds it.
    const first = run(m, 'first')
    expect(await ready(first), first.text().slice(-3000)).toBe(true)
    await stopSrv(first)
    // A stand-in old server: its door says ok with the pid of a process this test ends later, and never says released.
    const holder = spawn('sleep', ['120'], { stdio: 'ignore' })
    const token = 'ratchet-token-0123456789abcdef'
    fs.mkdirSync(path.dirname(handoverTokenFile(m.home)), { recursive: true, mode: 0o700 })
    fs.writeFileSync(handoverTokenFile(m.home), token, { mode: 0o600 })
    const sock = handoverSocketPath(m.home)
    fs.rmSync(sock, { force: true })
    let wentAt = 0
    const door = net.createServer((s) => {
      s.on('error', () => {})
      s.on('data', lineReader((msg: HandoverMessage) => {
        if (msg.t === 'hello') s.write(encode({ t: 'ok', pid: holder.pid! }))
        if (msg.t === 'go') { wentAt = Date.now(); setTimeout(() => s.destroy(), 1_500) }
      }))
    })
    await new Promise<void>((r) => door.listen(sock, () => r()))
    // Left out: the server's log, the door this test made, and Bun's own transpile cache (HOME is this folder).
    const skip = (rel: string) => rel.endsWith('.log') || rel.startsWith('home/local/handover') || rel.startsWith('.bun/')
    const before = snapshotTree(m.dir, skip)
    const b = run(m, 'b', { WALNUT_HANDOVER_FROM: String(holder.pid) })
    while (!wentAt && b.alive()) await new Promise((r) => setTimeout(r, 20))
    expect(wentAt, b.text().slice(-3000)).toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, 1_000))
    // The new server has booted to its lock, bound the port and said go: it wrote nothing yet.
    const changes = treeChanges(before, snapshotTree(m.dir, skip))
    expect(holder.exitCode).toBeNull()
    expect(changes).toEqual([])
    // The stand-in ends without a word: the new server takes over, as from an old one that hit its bail.
    holder.kill('SIGKILL')
    expect(await ready(b), b.text().slice(-3000)).toBe(true)
    expect(b.text()).toMatch(/ended without saying released/)
    expect(lockPid(m.home)).toBe(b.pid)
    door.close()
    await stopSrv(b)
  }, 300_000)
})
