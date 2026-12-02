/**
 * A standby target behind a REAL session daemon (the standalone twin) and the real walnut CLI
 * on the receiving side (`bun src/cli.ts standby receive ...`, run by the daemon's exec.script):
 * batches arrive whole; a link dropped under a batch, and a daemon killed and started again,
 * are waited out; a receiving process killed at each commit point leaves a whole batch, and
 * the next batch goes on from there; the receiving side never writes its own Walnut home.
 *
 * MACHINE SAFETY: the daemon's HOME, dirs and Walnut home are temp paths; the daemon is
 * SIGKILLed at the end; nothing here reads a real home or makes a network call.
 */
import { afterEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { RemoteStandbyTarget } from '../../../src/core/standby/remote-transport.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
import { runningApply } from '../../../src/core/standby/apply-status.js'
import { standbyStatus, takeBatch, verifyStandby } from '../../../src/core/standby/index.js'
import { testBun } from '../../helpers/bun-runtime.js'
import { leaderPlainFiles, sandbox, seedHome, sha, walk, write, type Sandbox } from './helpers.js'
import { bootStandbyTwin, type StandbyTwin, type StandbyTwinOptions } from './twin-link.js'
import { spawn } from 'node:child_process'
import net from 'node:net'
import { DaemonConnection } from '../../../src/providers/daemon-connection.js'

const BUN = testBun()
const WRITE_PART_RAW = 'fs-write-part-raw-v1'
const ROOT = path.resolve(__dirname, '../../..')
const CLI = [BUN ?? 'bun', path.join(ROOT, 'src/cli.ts')]
const DIE = (point: string) => [BUN ?? 'bun', path.join(__dirname, 'fixtures/receive-and-die.ts'), point]

let sb: Sandbox
let twin: StandbyTwin | null = null
const dbs: Array<{ close: () => unknown }> = []
afterEach(async () => {
  await twin?.stop()
  twin = null
  for (const db of dbs.splice(0)) db.close()
  await sb?.cleanup()
})
const settle = () => new Promise((r) => setTimeout(r, 30))

async function setUp(name: string, opts: StandbyTwinOptions = {}): Promise<StandbyTwin> {
  sb = await sandbox(name)
  dbs.push(...seedHome(sb.home).dbs)
  write(sb.home, 'big/more.bin', crypto.randomBytes(6 * 1024 * 1024))
  await settle()
  twin = await bootStandbyTwin(path.join(sb.root, 'twin'), BUN!, opts)
  return twin
}

// Every apply as a background job on the real daemon (the default runs small batches as one script run).
const place = () => ({ dir: sb.target, spoolDir: path.join(sb.root, 'spool'), applyPollMs: 200, applyLateMs: 3_000, applyJobBytes: 0 })
const target = (t: StandbyTwin, walnut = CLI, linkWaitMs = 30_000, env?: Record<string, string>) =>
  new RemoteStandbyTarget({ connect: () => t.connect(), ...place(), walnut, linkWaitMs, ...(env ? { env } : {}) })
const batch = (r: RemoteStandbyTarget) => takeBatch({ home: sb.home, transport: r, stagingDir: path.join(sb.root, 'staging') })

async function expectCopyIsHome(): Promise<void> {
  for (const rel of leaderPlainFiles(sb.home)) expect(sha(path.join(sb.target, 'copy', rel)), rel).toBe(sha(path.join(sb.home, rel)))
  expect((await verifyStandby(sb.target, { deep: true })).drift).toEqual([])
}

describe.skipIf(!BUN)('a standby target behind a real daemon', () => {
  it('takes batches through the real CLI there, and that side never writes its own Walnut home', async () => {
    const t = await setUp('twin-basic')
    const homeBefore = walk(t.home)
    const walnutHomeBefore = walk(t.walnutHome)
    const r = target(t)
    const first = await batch(r)
    expect(first.ok, first.ok ? '' : first.reason).toBe(true)
    // This daemon reads binary parts ('fs-write-part-raw-v1'): every part went as bytes.
    expect(t.frames.binary).toBeGreaterThan(5)
    expect(r.stats).toMatchObject({ base64Parts: 0 })
    expect(r.stats.rawParts).toBe(t.frames.binary)
    await expectCopyIsHome()
    write(sb.home, 'memory/MEMORY.md', '# second version\n')
    await settle()
    const second = await batch(r)
    expect(second.ok && second.commit).toMatchObject({ batch: 2, written: 1 })
    await expectCopyIsHome()
    const v = await r.verify({ deep: true })
    expect(v.verify.drift).toEqual([])
    expect(walk(t.walnutHome)).toEqual(walnutHomeBefore)
    // Only bun's own transpile cache (this test runs the CLI from source) may appear in HOME. The leader's config has
    // the switchable_leader experiment off, so not even the standby pointer a receive keeps beside the machine id with
    // it on (receive.ts keepStandbyPointer) is written: with the experiment off this machine runs no takeover watch.
    const own = (p: string) => !p.startsWith('.bun/')
    expect(walk(t.home).filter(own)).toEqual(homeBefore.filter(own))
    const pointer = path.join(t.home, '.local', 'state', 'open-walnut', 'standby-watch.json')
    expect(fs.existsSync(pointer)).toBe(false)
    // The leader turns the experiment on: the batch that carries that config in keeps the pointer as it is applied
    // (receive.ts applyNow), and the next one keeps it.
    const config = (on: boolean) => { write(sb.home, 'config.yaml', `experimental:\n  switchable_leader: ${on}\n`) }
    config(true)
    await settle()
    expect((await batch(r)).ok).toBe(true)
    expect(JSON.parse(fs.readFileSync(pointer, 'utf8'))).toMatchObject({ v: 1, standbyDir: path.resolve(sb.target) })
    expect((await batch(r)).ok).toBe(true)
    expect(JSON.parse(fs.readFileSync(pointer, 'utf8'))).toMatchObject({ v: 1, standbyDir: path.resolve(sb.target) })
    // Turned off again: the batch that carries it in removes the pointer at once (the leader's last batch), not a
    // batch later, and the next one keeps none.
    config(false)
    await settle()
    expect((await batch(r)).ok).toBe(true)
    expect(fs.existsSync(pointer)).toBe(false)
    expect((await batch(r)).ok).toBe(true)
    expect(fs.existsSync(pointer)).toBe(false)
  }, 240_000)

  it('waits out a link dropped under a batch, and a daemon killed and started again', async () => {
    const t = await setUp('twin-drop')
    let writes = 0
    const connect = t.connect
    // Drop the socket after the 3rd command of the batch, and kill the daemon after the 8th.
    const wrapped = new RemoteStandbyTarget({
      ...place(), walnut: CLI, linkWaitMs: 60_000,
      connect: async () => {
        const l = await connect()
        return {
          hasCapability: (name: string) => l.hasCapability?.(name) ?? false,
          async send(cmd, params, timeoutMs) {
            const n = ++writes
            if (n === 3) setTimeout(() => t.drop(), 0)
            if (n === 8) { await t.kill(); setTimeout(() => { void t.start() }, 1_000) }
            return l.send(cmd, params, timeoutMs)
          },
        }
      },
    })
    const out = await batch(wrapped)
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    expect(wrapped.stats.resent).toBeGreaterThan(0)
    // The parts cut off by the drop and the kill were binary frames: they went again, and the copy is whole.
    expect(t.frames.binary).toBeGreaterThan(5)
    await expectCopyIsHome()
    expect(walk(sb.target).filter((p) => p.endsWith('.walnut-part'))).toEqual([])
  }, 180_000)

  it('a leader restarted while its apply runs there finds the target busy, then goes on from that batch; the apply ran once', async () => {
    const t = await setUp('twin-restart')
    expect((await batch(target(t))).ok).toBe(true)
    write(sb.home, 'memory/MEMORY.md', '# second version\n')
    await settle()
    const resume = path.join(sb.root, 'resume')
    const applied = path.join(sb.root, 'applied.log')
    const env = { STANDBY_FIXTURE_RESUME: resume, STANDBY_FIXTURE_LOG: applied }
    // The first leader: its link goes for good once its apply runs there (it was killed).
    let gone = false
    const first = new RemoteStandbyTarget({
      ...place(), walnut: DIE('wait:files-built'), linkWaitMs: 1_000, env,
      connect: async () => {
        if (gone) throw new Error('this leader is gone')
        const l = await t.connect()
        return { send: (cmd, params, ms) => (gone ? Promise.reject(markLinkFailure(new Error('this leader is gone'), 'lost')) : l.send(cmd, params, ms)) }
      },
    })
    const firstOut = batch(first)
    const incoming = path.join(sb.target, '.incoming')
    for (let i = 0; i < 600 && (await runningApply(incoming))?.batch !== 2; i++) await new Promise((r) => setTimeout(r, 50))
    expect((await runningApply(incoming))?.batch).toBe(2)
    gone = true
    t.drop()
    expect((await firstOut).ok).toBe(false)
    // The leader after the restart: busy while that apply runs, then it holds batch 2.
    const second = target(t, DIE('-'), 30_000, env)
    const busy = await batch(second)
    expect(!busy.ok && busy.reason).toMatch(/the target is busy: an apply of batch 2 runs there/)
    fs.writeFileSync(resume, '')
    // The apply runs on past its state write (the cleanup, the watch pointer, its answer) and says busy until its status
    // is done: wait for its end, which the next batch's init is judged on, never for the batch the state names.
    for (let i = 0; i < 600 && (await runningApply(incoming)) !== null; i++) await new Promise((r) => setTimeout(r, 100))
    expect(await runningApply(incoming)).toBeNull()
    expect((await standbyStatus(sb.target)).batch).toBe(2)
    write(sb.home, 'memory/MEMORY.md', '# third version\n')
    await settle()
    const next = await batch(second)
    expect(next.ok && next.commit.batch, next.ok ? '' : next.reason).toBe(3)
    expect(fs.readFileSync(applied, 'utf8').trim().split('\n')).toEqual(['2', '3'])
    await expectCopyIsHome()
  }, 180_000)

  // A run of 20 minutes and more, once by hand: STANDBY_LONG_APPLY_MS=1260000 (exec.script's own limit is 10 minutes).
  const LONG = Number(process.env.STANDBY_LONG_APPLY_MS ?? 0)
  it.skipIf(!LONG)('an apply that runs longer than a command may completes as a background job', async () => {
    const t = await setUp('twin-long')
    expect((await batch(target(t))).ok).toBe(true)
    write(sb.home, 'memory/MEMORY.md', '# second version\n')
    await settle()
    const started = Date.now()
    const out = await batch(target(t, DIE(`sleep:files-built:${LONG}`)))
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    expect(Date.now() - started).toBeGreaterThan(LONG)
    expect((await standbyStatus(sb.target)).batch).toBe(2)
    await expectCopyIsHome()
    console.log(`long apply: ${Math.round((Date.now() - started) / 1000)} s for batch 2`)
  }, LONG + 600_000)

  for (const [point, current] of [['files-built', 1], ['mid-swap', 1], ['state-written', 2]] as const) {
    it(`a receiving process killed at ${point} leaves batch ${current} whole, and the next batch goes on`, async () => {
      const t = await setUp(`twin-kill-${point}`)
      expect((await batch(target(t))).ok).toBe(true)
      write(sb.home, 'memory/MEMORY.md', '# second version\n')
      write(sb.home, 'big/more.bin', crypto.randomBytes(6 * 1024 * 1024))
      await settle()
      const dying = target(t, DIE(point))
      const out = await batch(dying)
      // Killed after its state write: the target took the batch, and the leader says so.
      expect(out.ok, out.ok ? '' : out.reason).toBe(current === 2)
      expect((await standbyStatus(sb.target)).batch).toBe(current)
      const next = await batch(target(t))
      expect(next.ok, next.ok ? '' : next.reason).toBe(true)
      await expectCopyIsHome()
      expect(fs.existsSync(path.join(sb.target, '.apply'))).toBe(false)
    }, 180_000)
  }

  // An older server (it sends base64 text only, as trunk before 'fs-write-part-raw-v1') and this daemon:
  // every part is the text frame it always was, byte for byte, and the copy is the home.
  it('an older server that sends base64 only: the text frames are as they were, and the copy is whole', async () => {
    const t = await setUp('twin-old-server', { hideCapabilities: [WRITE_PART_RAW] })
    t.frames.record = true
    const r = target(t)
    expect((await batch(r)).ok).toBe(true)
    write(sb.home, 'memory/MEMORY.md', '# second version\n')
    await settle()
    expect((await batch(r)).ok).toBe(true)
    expect(t.frames.binary).toBe(0)
    expect(r.stats.rawParts).toBe(0)
    expect(t.frames.writePartText.length).toBeGreaterThan(5)
    for (const text of t.frames.writePartText) {
      const f = JSON.parse(text) as Record<string, unknown>
      // The exact frame the base64 sender made: these keys, in this order, the part as base64.
      expect(Object.keys(f)).toEqual(['id', 'cmd', 'path', 'offset', 'data', 'final', 'size', 'sha256'])
      expect(text).toBe(JSON.stringify({ id: f.id, cmd: 'fs.writePart', path: f.path, offset: f.offset, data: f.data, final: f.final, size: f.size, sha256: f.sha256 }))
      expect(typeof f.data === 'string' && Buffer.from(f.data, 'base64').toString('base64') === f.data).toBe(true)
    }
    await expectCopyIsHome()
  }, 180_000)

  // The daemon of an older tree (trunk before 'fs-write-part-raw-v1'), run by hand:
  // STANDBY_OLD_DAEMON_STANDALONE=<that tree>/src/providers/daemon-standalone.ts
  const OLD_DAEMON = process.env.STANDBY_OLD_DAEMON_STANDALONE ?? ''
  it.skipIf(!OLD_DAEMON)('an older daemon there: this server sends it base64 only, and the copy is whole', async () => {
    const t = await setUp('twin-old-daemon', { standalone: OLD_DAEMON })
    const r = target(t)
    expect((await batch(r)).ok).toBe(true)
    write(sb.home, 'memory/MEMORY.md', '# second version\n')
    await settle()
    expect((await batch(r)).ok).toBe(true)
    expect(t.frames.binary).toBe(0)
    expect(r.stats.rawParts).toBe(0)
    expect(r.stats.base64Parts).toBeGreaterThan(5)
    await expectCopyIsHome()
    console.log(`old daemon ${OLD_DAEMON}: ${r.stats.base64Parts} base64 parts, ${t.frames.binary} binary`)
  }, 180_000)

  it('a leader SIGKILLed part way through a batch of binary parts: the next one sends only the chunks not there, and the copy is whole', async () => {
    const t = await setUp('twin-sender-kill')
    for (let i = 0; i < 4; i++) write(sb.home, `big/k${i}.bin`, crypto.randomBytes(2 * 1024 * 1024 + i))
    await settle()
    const spoolDir = path.join(sb.root, 'spool')
    const args = { port: t.port, home: sb.home, target: sb.target, spoolDir, stagingDir: path.join(sb.root, 'staging'), walnut: CLI, slowMs: 150 }
    const child = spawn(BUN!, [path.join(__dirname, 'fixtures/send-and-die.ts'), JSON.stringify(args)], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout!.on('data', (c: Buffer) => { out += c.toString() })
    child.stderr!.on('data', (c: Buffer) => { out += c.toString() })
    const chunksThere = () => (fs.existsSync(sb.target) ? walk(sb.target) : []).filter((p) => p.startsWith('chunks/') && !p.endsWith('.walnut-part'))
    for (let i = 0; i < 600 && chunksThere().length < 4; i++) await new Promise((r) => setTimeout(r, 50))
    const atKill = chunksThere().length
    expect(atKill, out).toBeGreaterThanOrEqual(4)
    child.kill('SIGKILL')
    await new Promise<void>((r) => { if (child.exitCode !== null || child.signalCode !== null) r(); else child.once('exit', () => r()) })
    expect(out).not.toMatch(/outcome/)
    // Its spool folder is still there (named by its pid), and the target holds no batch yet.
    expect(fs.readdirSync(spoolDir).length).toBe(1)
    await expect(standbyStatus(sb.target)).rejects.toThrow(/holds no standby copy/)
    const before = chunksThere().length
    const binaryBefore = t.frames.binary
    const next = new RemoteStandbyTarget({ connect: () => t.connect(), ...place(), walnut: CLI, linkWaitMs: 30_000 })
    const done = await batch(next)
    expect(done.ok, done.ok ? '' : done.reason).toBe(true)
    const all = chunksThere().length
    // Only the chunks not there went (and the upload's part): every part as bytes.
    expect(next.stats.base64Parts).toBe(0)
    expect(t.frames.binary - binaryBefore).toBe(next.stats.rawParts)
    expect(next.stats.rawParts).toBeLessThanOrEqual(all - before + 2)
    expect(next.stats.rawParts).toBeLessThan(all)
    // The dead leader's spool folder was removed by this one; no staging file is left.
    expect(fs.readdirSync(spoolDir).filter((n) => n.startsWith(`${child.pid}-`))).toEqual([])
    expect(walk(sb.target).filter((p) => p.endsWith('.walnut-part'))).toEqual([])
    await expectCopyIsHome()
  }, 180_000)

  // The server's own DaemonConnection as the link, over a TCP forward that counts the bytes going up: this daemon
  // gets binary parts (about one wire byte a payload byte); an older one, run by hand with
  // STANDBY_OLD_DAEMON_STANDALONE=<that tree>/src/providers/daemon-standalone.ts, gets base64 (4/3).
  it('the server\'s DaemonConnection as the link: the parts go up as the daemon there reads them, and the copy is whole', async () => {
    const t = await setUp('twin-real-conn', OLD_DAEMON ? { standalone: OLD_DAEMON } : {})
    let up = 0
    const sockets = new Set<net.Socket>()
    const forward = net.createServer((client) => {
      const to = net.connect(t.port, '127.0.0.1')
      sockets.add(client); sockets.add(to)
      client.on('data', (d: Buffer) => { up += d.length })
      client.pipe(to); to.pipe(client)
      const end = () => { client.destroy(); to.destroy() }
      client.on('error', end); to.on('error', end); client.on('close', end); to.on('close', end)
    })
    await new Promise<void>((r) => forward.listen(0, '127.0.0.1', () => r()))
    const conn = new DaemonConnection('standby-real-conn', { hostname: '127.0.0.1', user: undefined, port: undefined })
    try {
      await conn.connectDirect(`ws://127.0.0.1:${(forward.address() as net.AddressInfo).port}`)
      expect(conn.hasCapability(WRITE_PART_RAW)).toBe(!OLD_DAEMON)
      const r = new RemoteStandbyTarget({ connect: async () => conn, ...place(), walnut: CLI, linkWaitMs: 30_000 })
      const before = up
      const out = await batch(r)
      expect(out.ok, out.ok ? '' : out.reason).toBe(true)
      const overhead = (up - before) / r.stats.sentBytes
      console.log(`real DaemonConnection to ${OLD_DAEMON ? `the older daemon ${OLD_DAEMON}` : 'this daemon'}: ${r.stats.sentBytes} payload bytes, ${up - before} bytes up, overhead ${overhead.toFixed(3)}, raw parts ${r.stats.rawParts}, base64 parts ${r.stats.base64Parts}`)
      if (OLD_DAEMON) {
        expect(r.stats.rawParts).toBe(0)
        expect(overhead).toBeGreaterThan(1.3)
      } else {
        expect(r.stats.base64Parts).toBe(0)
        expect(r.stats.rawParts).toBeGreaterThan(5)
        // Base64 alone is 1.33; the pushes a connection makes meanwhile (skills, the host copy) add a little.
        expect(overhead).toBeLessThan(1.2)
      }
      await expectCopyIsHome()
    } finally {
      conn.disconnect()
      for (const s of sockets) s.destroy()
      forward.close()
    }
  }, 180_000)
})
