/**
 * Journal v2 on REAL daemon processes, the standalone under bun (plan WP8, rows R13, R24, R30, R31):
 *
 *   test as the Mac ==trusted WS==> daemon (standalone, on bun)
 *   test as the replica ==follower WS (follower.op)==^   ^ agent gateway socket (a session's walnut call)
 *
 * What's real: the daemon processes, their journal files under WALNUT_JOURNAL_DIR, the
 * per-home lock across two processes, SIGKILL between appends, a daemon of the
 * 1fe1fd194 build (generated from `git archive`, run under bun) for the downgrade.
 * The host server is a tiny script the daemon supervises: it only hands the test its
 * follower token, so the test's own socket becomes the follower.
 *
 * Hygiene: every dir is a temp dir; every daemon is stopped by the pid it wrote into
 * its own temp dir, the fake server by the pid it logged; nothing touches a real
 * daemon dir or journal.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { WebSocket } from '#ws'
import { spawn, spawnSync, execFileSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JOURNAL_V2_DRAINS, createOfflineJournal } from '../../src/providers/offline-journal-core.js'
import { createHash, randomBytes } from 'node:crypto'
import { buildSync } from 'esbuild'
import type { HostSlice } from '../../src/providers/offline-host-core.js'
import { OLD_BUILD_SHA, ensureOldBuild, OLD_BUILD_FETCH_MS } from '../helpers/v1-daemon-sources.js'
import { testBun } from '../helpers/bun-runtime.js'

const ROOT = path.resolve(__dirname, '../..')
const HOME = '/fixture/marina-home'
const WALNUT = 'wmarinahost01'
const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const TASK_A = 'mtaskaaa-0001'
const TASK_B = 'mtaskbbb-0002'
const DEVICE = { kind: 'device', deviceId: 'dev-acme-phone', name: 'Acme phone' }
const BUN: string | undefined = testBun()
const COMPILED_FILE = process.env.WALNUT_JOURNAL_TEST_FILE

/** The host server: hands its follower token to the test (FAKE_OUT) and idles. */
const FAKE_SERVER = `
const fs = require('fs')
fs.appendFileSync(process.env.FAKE_OUT, JSON.stringify({ pid: process.pid, token: process.env.WALNUT_FOLLOWER_TOKEN }) + '\\n')
process.on('SIGTERM', () => process.exit(0))
setInterval(() => {}, 1 << 30)
`

/**
 * The mock CLI behind session A (the gateway answers only a session its daemon runs):
 * stream-json on stdout, idle at once, reads and ignores its input. It records its pid
 * so afterAll reaps it (a daemon that stops leaves its CLIs alive, by design).
 */
const MOCK_CLI = `
const fs = require('fs')
const sid = process.argv[2]
fs.appendFileSync(process.argv[3], process.pid + '\\n')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid })
out({ type: 'result', subtype: 'success', is_error: false, result: 'ready', session_id: sid })
out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
process.stdin.on('data', () => {})
setInterval(() => {}, 1 << 30)
`

/** The daemon under test, or the 1fe1fd194 build's for the downgrade and upgrade. */
type Build = 'standalone' | 'old'
interface Daemon { proc: ChildProcess; dir: string; port: number; pid: number; sock: string; build: Build }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(cond: () => boolean, ms: number, label: string): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for ' + label)
    await sleep(50)
  }
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

let base = ''
let oldSource = ''
let oldSidecar = ''
const started: number[] = []
let attempts = 0
const fakePids: number[] = []

/**
 * How often this thread has blocked in the kernel (voluntary context switches, Linux
 * /proc/thread-self/status), or null where no such count exists: read exactly as the daemon reads
 * its own around an append (offline-journal-core.ts threadBlocks), one thread of a Bun process on
 * each side. The process's count (getrusage) is no match: it adds every thread of the runtime.
 */
function threadBlocks(): number | null {
  try {
    const m = /^voluntary_ctxt_switches:\s*(\d+)$/m.exec(fs.readFileSync('/proc/thread-self/status', 'utf8'))
    return m ? Number(m[1]) : null
  } catch { return null }
}

/**
 * What an append asks of the disk by design, done bare beside the journal: take a lock file (create
 * it, write a token), one durable (O_DSYNC) line of a record's size, release the lock (write the free
 * mark over the token, cut to its length, unlink). Sampled right after each daemon append, on the same
 * disk, with the same counter the daemon reads around its own append: how many times this thread
 * blocked in the kernel (threadBlocks; null where it cannot be counted). On a busy disk the lock
 * file's create and unlink wait for the filesystem's journal too, so a bare durable write alone is no
 * match: beside it the daemon's appends blocked 0.58 and 0.69 more times on average with no fault in
 * them (a dev box at load 55, other tests writing). Its wall time is only logged.
 */
function appendShapeBaseline(dir: string): { sample(): { blocks: number | null; ms: number }; close(): void } {
  const file = path.join(dir, 'disk-baseline.ndjson')
  const lockFile = path.join(dir, 'disk-baseline.lock')
  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_DSYNC ?? 0)
  const line = Buffer.from(`${JSON.stringify({ seq: 0, op: 'task_move', pad: 'x'.repeat(240) })}\n`)
  const token = `${process.pid} - ${'0'.repeat(12)}`
  const fd = fs.openSync(file, flags, 0o600)
  return {
    sample(): { blocks: number | null; ms: number } {
      const b0 = threadBlocks()
      const t0 = process.hrtime.bigint()
      const lock = fs.openSync(lockFile, 'wx', 0o600)
      fs.writeSync(lock, token)
      fs.writeSync(fd, line)
      fs.writeSync(lock, 'free', 0)
      fs.ftruncateSync(lock, 4)
      fs.unlinkSync(lockFile)
      fs.closeSync(lock)
      const ms = Number(process.hrtime.bigint() - t0) / 1e6
      const b1 = b0 === null ? null : threadBlocks()
      return { blocks: b0 === null || b1 === null ? null : b1 - b0, ms }
    },
    close(): void {
      fs.closeSync(fd)
      fs.rmSync(file, { force: true })
      fs.rmSync(lockFile, { force: true })
    },
  }
}

/** The 1fe1fd194 daemon (that build's JS daemon), generated by its own getDaemonSource. */
function oldDaemonSource(): string {
  if (oldSource) return oldSource
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-1fe1fd194-'))
  // Fetched first when this clone is shallow (CI's is), and read without a shell pipe,
  // whose status is tar's alone: a failed archive used to extract nothing, silently.
  ensureOldBuild()
  const archive = execFileSync('git', ['-C', ROOT, 'archive', OLD_BUILD_SHA, 'src', 'package.json', 'tsconfig.json'], { maxBuffer: 512 * 1024 * 1024 })
  execFileSync('tar', ['-x', '-C', tree], { input: archive })
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tree, 'node_modules'))
  const out = path.join(tree, 'daemon.cjs')
  execFileSync(process.execPath, ['-e',
    `import('./src/providers/daemon-source.ts').then((m) => require('fs').writeFileSync(${JSON.stringify(out)}, m.getDaemonSource()))`,
  ], { cwd: tree, env: { ...process.env, OPEN_WALNUT_HOME: path.join(tree, 'home'), WALNUT_DAEMON_DIR: path.join(tree, 'run') }, stdio: 'pipe', timeout: 120_000 })
  oldSource = fs.readFileSync(out, 'utf8')
  // The trigger sidecar that build shipped beside its script (scripts/build-daemon.sh).
  const sidecar = path.join(tree, 'trigger-check-core.cjs')
  buildSync({ entryPoints: [path.join(tree, 'src/providers/trigger-check-sidecar.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: sidecar, logLevel: 'silent' })
  oldSidecar = fs.readFileSync(sidecar, 'utf8')
  fs.rmSync(tree, { recursive: true, force: true })
  return oldSource
}

async function spawnDaemon(dir: string, build: Build, journalDir: string | null, extraEnv: NodeJS.ProcessEnv = {}): Promise<Daemon> {
  fs.mkdirSync(dir, { recursive: true })
  for (const f of ['daemon.port', 'daemon.pid']) { try { fs.unlinkSync(path.join(dir, f)) } catch { /* none */ } }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WALNUT_DAEMON_DIR: dir,
    ...(journalDir ? { WALNUT_JOURNAL_DIR: journalDir } : {}),
    WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
    WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
    WALNUT_GATEWAY_TIMEOUT_MS: '3000',
    // The fill below reaches the limit at 1,000 records (a real daemon holds 10,000:
    // offline-host-core.ts OFFLINE_MAX_RECORDS; the test-only knob is ignored in the real dir).
    WALNUT_TEST_OFFLINE_MAX_RECORDS: '1000',
  }
  delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID; delete env.VITEST_POOL_ID
  delete env.WALNUT_DAEMON_STATE_DIR
  if (!journalDir) delete env.WALNUT_JOURNAL_DIR
  Object.assign(env, extraEnv)
  if (build === 'standalone' && COMPILED_FILE) {
    env.HOME = path.join(dir, 'home')
    env.OPEN_WALNUT_HOME = path.join(dir, 'home', '.open-walnut')
    env.WALNUT_RUNTIME_DIR = path.join(dir, 'runtime')
    fs.mkdirSync(env.HOME, { recursive: true })
  }
  let proc: ChildProcess
  if (build === 'standalone') {
    const command = COMPILED_FILE ?? BUN!
    const args = COMPILED_FILE ? ['__daemon', '--start'] : [path.join(ROOT, 'src/providers/daemon-standalone.ts'), '--start']
    proc = spawn(command, args, { env, stdio: ['ignore', 'ignore', process.env.DEBUG_DAEMON ? 'pipe' : 'ignore'], cwd: ROOT })
  } else {
    // That build shipped its script with the trigger sidecar beside it (scripts/build-daemon.sh).
    const script = path.join(dir, 'daemon-old.cjs')
    fs.writeFileSync(script, oldDaemonSource(), { mode: 0o755 })
    fs.writeFileSync(path.join(dir, 'trigger-check-core.cjs'), oldSidecar)
    proc = spawn(BUN!, [script, '--start'], { env, stdio: ['ignore', 'ignore', process.env.DEBUG_DAEMON ? 'pipe' : 'ignore'] })
  }
  if (process.env.DEBUG_DAEMON) proc.stderr?.on('data', (b) => process.stderr.write(`[${build}] ` + b.toString()))
  const sock = path.join(dir, 'agent-gateway.sock')
  await waitFor(() => fs.existsSync(path.join(dir, 'daemon.port')) && fs.existsSync(sock) && fs.existsSync(path.join(dir, 'daemon.pid')), 60_000, `${build} daemon`)
  const pid = parseInt(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8').trim(), 10)
  started.push(pid)
  return { proc, dir, sock, build, pid, port: parseInt(fs.readFileSync(path.join(dir, 'daemon.port'), 'utf8').trim(), 10) }
}

async function stopDaemon(d: Daemon, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  try { process.kill(d.pid, signal) } catch { /* gone */ }
  await waitFor(() => !alive(d.pid), 20_000, 'daemon exit')
}

function connectWs(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    const t = setTimeout(() => reject(new Error('ws connect timeout')), 5000)
    ws.once('open', () => { clearTimeout(t); resolve(ws) })
    ws.once('error', (e) => { clearTimeout(t); reject(e) })
  })
}

let cmdId = 1
function cmd(ws: WebSocket, body: Record<string, unknown>): Promise<Record<string, any>> {
  const id = cmdId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { ws.off('message', on); reject(new Error(`cmd ${body.cmd} timed out`)) }, 20_000)
    const on = (data: WebSocket.Data) => {
      try { const m = JSON.parse(data.toString()); if (m.id === id) { clearTimeout(t); ws.off('message', on); resolve(m) } } catch { /* not json */ }
    }
    ws.on('message', on)
    ws.send(JSON.stringify({ id, ...body }))
  })
}

function gateway(sock: string, sid: string, name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const s = net.connect(sock)
    let buf = ''
    const t = setTimeout(() => { s.destroy(); reject(new Error('gateway timeout')) }, 15_000)
    s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid, args: { name, args } }) + '\n'))
    s.on('data', (c) => {
      buf += c.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1) { clearTimeout(t); s.destroy(); resolve(JSON.parse(buf.slice(0, nl))) }
    })
    s.on('error', (e) => { clearTimeout(t); reject(e) })
  })
}

/** Session A runs in daemon `d` (started over the Mac's socket `ws`), idle. */
async function startSession(d: Daemon, ws: WebSocket): Promise<void> {
  const mock = path.join(base, 'mock-cli.cjs')
  if (!fs.existsSync(mock)) fs.writeFileSync(mock, MOCK_CLI)
  const r = await cmd(ws, {
    cmd: 'start', sid: A, cwd: d.dir, message: 'init',
    args: [process.execPath, mock, A, path.join(base, 'mock-pids.txt')],
    origin: { home: HOME, task: TASK_A },
  })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  await waitFor(() => {
    try { return fs.readFileSync(path.join(d.dir, 'streams', `${A}.jsonl`), 'utf8').includes('"state":"idle"') } catch { return false }
  }, 20_000, 'session A idle')
}

/** A gateway call that waits out a daemon still adopting session A after a restart. */
async function gatewayAdopted(sock: string, name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const end = Date.now() + 20_000
  for (;;) {
    const r = await gateway(sock, A, name, args)
    if (r.ok || r.error?.code !== 'unknown_caller' || Date.now() > end) return r
    await sleep(200)
  }
}

function slice(): HostSlice {
  return {
    v: 1, home: HOME, hash: 'h1', asOf: Date.now(), host: 'devbox',
    sessions: [{ sid: A, taskId: TASK_A, title: 'Leader work' }],
    tasks: [
      { id: TASK_A, title: 'Leader work', phase: 'IN_PROGRESS', project: 'Acme', updated_at: '2026-10-14T09:00:00.000Z' },
      { id: TASK_B, title: 'Worker', phase: 'IN_PROGRESS', project: 'Acme', parent_task_id: TASK_A },
    ],
    requests: [],
  }
}

/** The Mac connects: describes its Walnut (with or without drains) and pushes the copy. */
async function macConnects(d: Daemon, drains: string[] | null): Promise<WebSocket> {
  const ws = await connectWs(d.port)
  const conf = await cmd(ws, { cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: false, ...(drains ? { drains } : {}) })
  expect(conf.ok, JSON.stringify(conf)).toBe(true)
  expect((await cmd(ws, { cmd: 'host.slice', slice: slice() })).ok).toBe(true)
  return ws
}

/** The Mac drains everything (kinds when new, upTo when old), acking each batch. */
async function macDrains(ws: WebSocket, kinds: string[] | null, onBatch?: (n: number) => Promise<void>): Promise<Array<Record<string, any>>> {
  const all: Array<Record<string, any>> = []
  for (let round = 0; round < 50; round++) {
    const r = await cmd(ws, { cmd: 'offline.drain', home: HOME, ...(kinds ? { kinds } : {}) })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const recs = (r.records ?? []) as Array<Record<string, any>>
    if (!recs.length) break
    expect(typeof r.now).toBe('number')
    all.push(...recs)
    const ack = kinds ? { seqs: recs.map((x) => x.seq) } : { upTo: Math.max(...recs.map((x) => x.seq)) }
    expect((await cmd(ws, { cmd: 'offline.ack', home: HOME, ...ack })).ok).toBe(true)
    if (onBatch) await onBatch(round)
  }
  return all
}

/** The daemon starts the fake host server for this Walnut; its token makes `follower` the follower. */
async function followerSocket(d: Daemon, mac: WebSocket, out: string): Promise<WebSocket> {
  const fake = path.join(base, 'fake-server.cjs')
  fs.writeFileSync(fake, FAKE_SERVER)
  const spec = {
    v: 1, home: HOME, walnutId: WALNUT, command: process.execPath, args: [fake], cwd: base,
    env: { FAKE_OUT: out }, log: path.join(base, `server-${d.build}.log`), port: 41_235, settings: { expose: { enabled: false } },
  }
  const r = await cmd(mac, { cmd: 'server.configure', home: HOME, spec })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return helloFollower(d, out)
}

async function helloFollower(d: Daemon, out: string): Promise<WebSocket> {
  await waitFor(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8').trim().length > 0, 30_000, 'the host server token')
  const ws = await connectWs(d.port)
  // A daemon that restarted the server (instead of adopting it) hands it a new token: take the latest.
  let hello: Record<string, any> = {}
  for (let attempt = 0; attempt < 40; attempt++) {
    const lines = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    for (const l of lines) if (typeof l.pid === 'number' && fakePids.indexOf(l.pid) === -1) fakePids.push(l.pid)
    hello = await cmd(ws, { cmd: 'follower.hello', walnutId: WALNUT, home: HOME, token: lines[lines.length - 1].token })
    if (hello.ok) return ws
    await sleep(250)
  }
  throw new Error('follower.hello refused: ' + JSON.stringify(hello))
}

/** `measure`: the daemon adds what the append cost (appendMs, appendCpuMs, appendIo), for this test only. */
function op(follower: WebSocket, name: string, args: Record<string, unknown>, opId: string, actor: Record<string, unknown> = DEVICE, measure = false): Promise<Record<string, any>> {
  return cmd(follower, { cmd: 'follower.op', op: name, args, actor, opId, ...(measure ? { measure: true } : {}) })
}

beforeAll(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'jv2-')) })
// A shallow clone fetches the old build here, never inside a test's own budget.
beforeAll(() => ensureOldBuild(), OLD_BUILD_FETCH_MS)

afterAll(() => {
  // The mock CLIs these daemons ran for the test (each recorded its own pid), then the rest.
  let mocks: number[] = []
  try { mocks = fs.readFileSync(path.join(base, 'mock-pids.txt'), 'utf8').split('\n').map((l) => parseInt(l, 10)).filter((n) => n > 1) } catch { /* none started */ }
  for (const pid of [...mocks, ...fakePids, ...started]) { if (pid > 1 && alive(pid)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } } }
  try { fs.rmSync(base, { recursive: true, force: true }) } catch { /* best effort */ }
})

describe.skipIf(!BUN)('standalone daemon: journal v2', () => {
  it('follower.op and gateway appends interleaved, SIGKILL between appends, restart: a drain returns each once, in order; at 1,000 records each append asks the disk for exactly the designed work, blocks no more often at its floor than that work done bare, the appending thread CPU p99 under 2 ms', async () => {
    // Fresh dirs per attempt: CI retries a failed test (--retry=2), and a retry on
    // the first attempt's dirs found its 1,000 records and failed on them instead.
    const n = ++attempts
    const jdir = path.join(base, `j1-${n}`)
    let d = await spawnDaemon(path.join(base, `d1-${n}`), 'standalone', jdir)
    const out = path.join(base, `fake1-${n}.jsonl`)
    let mac = await macConnects(d, JOURNAL_V2_DRAINS)
    await startSession(d, mac)
    let follower = await followerSocket(d, mac, out)
    // The Mac goes away (its socket closes): follower writes and gateway writes are journaled.
    mac.close()
    await sleep(300)
    expect((await cmd(follower, { cmd: 'follower.status' })).journal).toMatchObject({ records: 0 })
    const want: Array<{ via: string; key: string }> = []
    for (let i = 0; i < 40; i++) {
      if (i === 14 || i === 27) {
        // SIGKILL between two appends; the next daemon on the same dirs takes over.
        follower.close()
        await stopDaemon(d, 'SIGKILL')
        d = await spawnDaemon(d.dir, 'standalone', jdir)
        follower = await helloFollower(d, out)
      }
      if (i % 2 === 0) {
        const r = await op(follower, 'task_move', { id: TASK_B, anchor: null, tier: `t${i}` }, `op-seq-${i}`)
        expect(r.ok, JSON.stringify(r)).toBe(true)
        // What an append cost is this test's alone: an answer that did not ask for it carries none.
        expect(Object.keys(r).filter((k) => k.startsWith('append'))).toEqual([])
        want.push({ via: 'follower', key: `op-seq-${i}` })
      } else {
        // Session A's CLI outlived the SIGKILL; the next daemon adopts it.
        const r = await gatewayAdopted(d.sock, 'task_update', { id: TASK_B, title: `g${i}` })
        expect(r.ok, JSON.stringify(r)).toBe(true)
        want.push({ via: 'gateway', key: `g${i}` })
      }
    }
    // A lost answer retried with the same op id appends nothing.
    expect(await op(follower, 'task_move', { id: TASK_B, anchor: null, tier: 't0' }, 'op-seq-0')).toMatchObject({ ok: true, duplicate: true })
    const status = await cmd(follower, { cmd: 'follower.status' })
    expect(status.journal).toMatchObject({ records: 40, drainable: 40 })
    expect(status.drainablePending).toBe(40)
    const pend = await cmd(follower, { cmd: 'follower.pending', sinceSeq: 0 })
    expect(pend.records).toHaveLength(40)
    // The append budget at a full journal: fill to 1,000 and read what each of the daemon's own appends cost.
    const costs: number[] = []
    const cpus: number[] = []
    const processCpus: number[] = []
    const blocks: Array<number | undefined> = []
    const works: string[] = []
    const baseBlocks: Array<number | null> = []
    const baseMs: number[] = []
    const baseline = appendShapeBaseline(jdir)
    try {
      for (let i = 40; i < 1000; i++) {
        // Many phones: the write budget is per device (30 a minute), the limit per Walnut.
        const r = await op(follower, 'task_move', { id: i % 2 ? TASK_A : TASK_B, anchor: null, tier: `f${i}` }, `op-fill-${i}`, { kind: 'device', deviceId: `dev-fill-${i % 48}` }, true)
        expect(r.ok, JSON.stringify(r)).toBe(true)
        if (i >= 500) {
          const { blocks: blocked, ...disk } = r.appendIo as Record<string, number>
          costs.push(r.appendMs as number); processCpus.push(r.appendProcessCpuMs as number)
          if (typeof r.appendCpuMs === 'number') cpus.push(r.appendCpuMs)
          blocks.push(blocked); works.push(JSON.stringify(disk))
          const b = baseline.sample()
          baseBlocks.push(b.blocks); baseMs.push(b.ms)
        }
        if (i % 25 === 0) await sleep(1)
      }
    } finally {
      baseline.close()
    }
    expect(await op(follower, 'task_move', { id: TASK_A, anchor: null }, 'op-over')).toMatchObject({ ok: false, errorKind: 'queue_full' })
    // The budget is the daemon's own work per append (lock, tail re-read, line, O_DSYNC write). An
    // append's wall time is its CPU, plus each time it blocks in the kernel times what the disk takes
    // then. The disk's part is the machine's: on a 4-core CI runner at load 1.5 the CPU p99 stayed
    // 1.0 to 1.2 ms while the wall p99 was 24, 129 and 81 ms (CI run 50700254095, three tries), and a
    // bare durable write beside the journal had a p99 of 9 to 19 ms. On a loaded Linux dev box the
    // time blocked was 20 of the 23 ms wall p99, the run queue 0.5. No same-run wall baseline holds
    // that tail: a stall that meets the append and misses the sample after it decides the p99.
    // So the wall clock is logged, never judged, and the work is judged as counts no machine changes:
    //  - every one of the 500 appends asks the disk for exactly what the design does, by the
    //    journal's own count: one durable write, one file opened (the lock), one unlinked (the lock),
    //    one cut (the lock's free mark, never to zero: ext4 flushes a file cut to zero and written
    //    again when it is closed), nothing renamed, no sleep (no wait for the lock). That was a real
    //    fault: in CI run 39392417001 the lock release cut its file to zero and wrote it again (wall
    //    p99 2.65 to 2.87 ms against 0.71 to 0.84); it now writes over the token and cuts to the
    //    mark's length;
    //  - a wait the journal's counts cannot see (one in the kernel, or outside the journal's own
    //    helpers) shows in how often the appending thread blocked (its voluntary context switches,
    //    Linux only): its floor, the 5th percentile, is no higher than that of the same disk work
    //    done bare beside it, counted the same way on this test's thread (appendShapeBaseline). One
    //    more wait on every append lifts the floor by one; a busy disk adds waits to some appends
    //    only, never to all 500 (at load 87 on 48 cores, 23% of the appends and 25% of the bare
    //    passes stayed at the floor of 2, so the lower quartile sat on that edge on both sides and
    //    one pass more or less there would decide it). Not the fewest: a bare pass now and then
    //    blocks only once (1 or 2 of 500 in three runs at load 53 to 60). Its median is at most one
    //    more than the bare work's: a wait on half the appends lifts it by one, and a busy disk lifts
    //    both sides alike (in five runs at load 4 to 117 the two medians were equal: 2 and 2, and 4
    //    and 4 at load 117). Where the thread's count cannot be read (macOS), these
    //    comparisons are skipped and say so;
    //  - the appending thread's CPU p99 (its time on a CPU, Linux /proc/thread-self/schedstat) stays
    //    under 2 ms below one runnable process per core. Not the process's CPU: the runtime compiles
    //    hot code on threads of its own, and in four runs the same appends of the 1,000 (626, 736,
    //    864, 992) took 3 to 21 ms of process CPU against 0.7 to 1.3 ms on the appending thread; with
    //    BUN_JSC_useConcurrentJIT=0 that time moved onto the appending thread at fixed appends again
    //    (the 863rd: 10.4 and 5.1 ms in two runs). The process figure is logged. Above one process
    //    per core the same code takes more CPU (load 18.5 on 14 cores: p50 tripled, p99 2.28 ms), so
    //    it is not judged; where the thread's time cannot be read (macOS), it is skipped and says so.
    const p = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * q)]
    const hist = (xs: Array<number | string>) => JSON.stringify(xs.reduce<Record<string, number>>((h, x) => ({ ...h, [x]: (h[x] ?? 0) + 1 }), {}))
    const load = os.loadavg()[0]
    const cores = os.cpus().length
    console.log(`[journal-v2-twins] standalone: append wall p50 ${p(costs, 0.5)} p99 ${p(costs, 0.99)} ms (logged, not judged), thread cpu p50 ${p(cpus, 0.5)} p99 ${p(cpus, 0.99)} ms (process cpu p50 ${p(processCpus, 0.5)} p99 ${p(processCpus, 0.99)}) over ${costs.length} appends at 500 to 1,000 records; blocked ${hist(blocks.map(String))} times per append against ${hist(baseBlocks.map(String))} for the same disk work done bare (its wall p50 ${p(baseMs, 0.5).toFixed(3)} p99 ${p(baseMs, 0.99).toFixed(3)} ms); disk work ${hist(works)}; load ${load.toFixed(1)} on ${cores} cores${load < cores ? '' : ' (CPU budget not judged at this load)'}`)
    const designed = JSON.stringify({ flushes: 1, opens: 1, unlinks: 1, renames: 0, truncates: 1, truncatesToZero: 0, sleeps: 0 })
    expect(works.filter((w) => w !== designed), `disk work per append ${hist(works)}`).toEqual([])
    const daemonCounts = blocks.every((b) => typeof b === 'number')
    const hereCounts = baseBlocks.every((b) => typeof b === 'number')
    expect(daemonCounts, 'the daemon and this test read the same per-thread count, or neither does').toBe(hereCounts)
    if (process.platform === 'linux') expect(hereCounts, '/proc/thread-self/status names voluntary_ctxt_switches on Linux').toBe(true)
    if (hereCounts) {
      const blocked = `blocked ${hist(blocks.map(String))} against ${hist(baseBlocks.map(String))}`
      expect(p(blocks as number[], 0.05), blocked).toBeLessThanOrEqual(p(baseBlocks as number[], 0.05))
      expect(p(blocks as number[], 0.5), blocked).toBeLessThanOrEqual(p(baseBlocks as number[], 0.5) + 1)
      console.log(`[journal-v2-twins] blocked p5 ${p(blocks as number[], 0.05)} p50 ${p(blocks as number[], 0.5)} against p5 ${p(baseBlocks as number[], 0.05)} p50 ${p(baseBlocks as number[], 0.5)}`)
    }
    else console.log(`[journal-v2-twins] blocked-per-append comparison skipped on ${process.platform}: no per-thread count of voluntary context switches here (Linux /proc/thread-self/status); the exact disk work and the CPU bound still hold`)
    const threadCpu = cpus.length === costs.length
    if (process.platform === 'linux') expect(threadCpu, '/proc/thread-self/schedstat gives the thread\'s CPU time on Linux').toBe(true)
    if (!threadCpu) console.log(`[journal-v2-twins] CPU budget skipped on ${process.platform}: no per-thread CPU time here (Linux /proc/thread-self/schedstat)`)
    if (threadCpu && load < cores) expect(p(cpus, 0.99)).toBeLessThan(2) // wall-clock-ok: the appending thread's own CPU time per append, not wall clock, judged only below one runnable process per core
    // The Mac is back: one drain round trip at a time, every record once, in append order.
    mac = await macConnects(d, JOURNAL_V2_DRAINS)
    const drained = await macDrains(mac, JOURNAL_V2_DRAINS)
    expect(drained).toHaveLength(1000)
    const seqs = drained.map((r) => r.seq)
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs)
    expect(new Set(seqs).size).toBe(1000)
    const head = drained.slice(0, 40).map((r) => (r.kind === 'task-move' ? { via: 'follower', key: r.opId } : { via: 'gateway', key: r.fields?.title?.value }))
    expect(head).toEqual(want)
    expect(drained.filter((r) => r.kind === 'task-fields').every((r) => r.actor?.sid === A)).toBe(true)
    expect(await macDrains(mac, JOURNAL_V2_DRAINS)).toEqual([])
    mac.close(); follower.close()
    await cmdAfterStop(d)
  }, 240_000)
})

/** Stop the supervised fake server and the daemon. */
/**
 * The Mac stops the host server, then the daemon stops. `drains`: what that Mac drains (an
 * older Mac's configure, without drains, clears them from the book, by design).
 */
async function cmdAfterStop(d: Daemon, drains: string[] | null = null): Promise<void> {
  try {
    const mac = await macConnects(d, drains)
    await cmd(mac, { cmd: 'server.configure', home: HOME, spec: null })
    mac.close()
  } catch { /* the daemon is gone already */ }
  await stopDaemon(d)
}

describe.skipIf(!BUN)('standalone daemon: journal v2 across restarts and processes', () => {
  it('a reboot (new daemon dir, WALNUT_JOURNAL_DIR kept) keeps the journal; the leader book keeps the drains', async () => {
    const jdir = path.join(base, 'j2')
    const d = await spawnDaemon(path.join(base, 'd2a'), 'standalone', jdir)
    const out = path.join(base, 'fake2.jsonl')
    const mac = await macConnects(d, JOURNAL_V2_DRAINS)
    const follower = await followerSocket(d, mac, out)
    mac.close()
    await sleep(300)
    for (let i = 0; i < 5; i++) expect((await op(follower, 'task_move', { id: TASK_A, anchor: null, tier: `r${i}` }, `op-reboot-${i}`)).ok).toBe(true)
    follower.close()
    // The same (new) Mac stops the server: its drains stay on record.
    await cmdAfterStop(d, JOURNAL_V2_DRAINS)
    expect(fs.existsSync(path.join(jdir, 'offline-host'))).toBe(true)
    // Reboot: /tmp is gone (a new daemon dir); the state dir is not.
    const d2 = await spawnDaemon(path.join(base, 'd2b'), 'standalone', jdir)
    const ws = await connectWs(d2.port)
    // Before the Mac says anything, only the persisted book decides this: with its drains
    // on record the five task-move records are handover work (an old Mac's would be none).
    const sl = await cmd(ws, { cmd: 'host.slice', slice: slice() })
    expect(sl, JSON.stringify(sl)).toMatchObject({ ok: true, pendingHandover: true })
    expect((await cmd(ws, { cmd: 'offline.drain', home: HOME, kinds: JOURNAL_V2_DRAINS })).records).toHaveLength(5)
    ws.close()
    const mac2 = await macConnects(d2, JOURNAL_V2_DRAINS)
    const drained = await macDrains(mac2, JOURNAL_V2_DRAINS)
    expect(drained.map((r) => r.opId)).toEqual([0, 1, 2, 3, 4].map((i) => `op-reboot-${i}`))
    mac2.close()
    await stopDaemon(d2)
  }, 120_000)

  it('OVERLAP: two daemons on one journal dir append interleaved with unique seqs and no loss; the non-owner of daemon.pid refuses', async () => {
    // Fresh dirs per attempt, and both daemons stopped however it ends: a failed attempt
    // left its daemons holding d3a/d3b, so every retry timed out spawning into them
    // (CI run 39591505260).
    const n = ++attempts
    const jdir = path.join(base, `j3-${n}`)
    const spawned: Daemon[] = []
    try {
      const da = await spawnDaemon(path.join(base, `d3a-${n}`), 'standalone', jdir)
      spawned.push(da)
      const db = await spawnDaemon(path.join(base, `d3b-${n}`), 'standalone', jdir)
      spawned.push(db)
      // An older Mac (no drains): v1 op records, which never coalesce.
      for (const d of [da, db]) {
        const m = await macConnects(d, null)
        await startSession(d, m)
        m.close()
      }
      await sleep(300)
      const sent: string[] = []
      await Promise.all([da, db].map(async (d, k) => {
        for (let i = 0; i < 25; i++) {
          const title = `${k ? 'b' : 'a'}${i}`
          const r = await gateway(d.sock, A, 'task_update', { id: TASK_A, title })
          expect(r.ok, JSON.stringify(r)).toBe(true)
          sent.push(title)
        }
      }))
      // daemon.pid of A now names another live process: A is a zombie and refuses writes.
      const pidFile = path.join(da.dir, 'daemon.pid')
      fs.writeFileSync(pidFile, String(process.pid))
      const refused = await gateway(da.sock, A, 'task_update', { id: TASK_A, title: 'zombie' })
      expect(refused).toMatchObject({ ok: false, error: { code: 'journal_unwritable' } })
      fs.writeFileSync(pidFile, String(da.pid))
      const mac = await macConnects(db, null)
      const drained = await macDrains(mac, null)
      expect(drained.map((r) => r.args.title).sort()).toEqual([...sent].sort())
      expect(new Set(drained.map((r) => r.seq)).size).toBe(50)
      mac.close()
    } finally {
      for (const d of spawned) await stopDaemon(d)
    }
  }, 120_000)

  it('LOCKED: a write waits out another process holding the journal lock (600 ms lands), and one held 3 s is still refused as locked', async () => {
    // CI run 39591505260: a write was refused after the lock's 250 ms spin while the
    // other daemon held the lock on a loaded runner. The host now runs a queued write
    // again after 100, 300 and 900 ms (whenUnlocked); a locked refusal writes nothing.
    const n = ++attempts
    const jdir = path.join(base, `j6-${n}`)
    const spawned: Daemon[] = []
    try {
      const d = await spawnDaemon(path.join(base, `d6-${n}`), 'standalone', jdir)
      spawned.push(d)
      const m = await macConnects(d, null)
      await startSession(d, m)
      m.close()
      await sleep(300)
      expect((await gateway(d.sock, A, 'task_update', { id: TASK_A, title: 'before' })).ok).toBe(true)
      const hostDir = path.join(jdir, 'offline-host')
      const journalFile = fs.readdirSync(hostDir).find((f) => /^journal-.+\.ndjson$/.test(f))!
      expect(journalFile).toBeTruthy()
      const lockFile = path.join(hostDir, journalFile.replace(/\.ndjson$/, '.lock'))
      // Another live process's hold (this test's pid, no start time: never judged stale).
      const hold = (ms: number) => {
        fs.writeFileSync(lockFile, `${process.pid} - testhold${ms}`, { flag: 'wx' })
        return new Promise<void>((resolve) => setTimeout(() => { fs.unlinkSync(lockFile); resolve() }, ms))
      }

      const short = hold(600)
      const t0 = Date.now()
      const landed = await gateway(d.sock, A, 'task_update', { id: TASK_A, title: 'after-600' })
      expect(landed.ok, JSON.stringify(landed)).toBe(true)
      expect(Date.now() - t0).toBeGreaterThanOrEqual(550)
      await short

      const long = hold(3_000)
      const refused = await gateway(d.sock, A, 'task_update', { id: TASK_A, title: 'never' })
      expect(refused).toMatchObject({ ok: false, error: { code: 'journal_unwritable', detail: { why: 'locked' } } })
      await long
      expect((await gateway(d.sock, A, 'task_update', { id: TASK_A, title: 'after-release' })).ok).toBe(true)

      // Each landed write once: the retries made no second record, the refused one none.
      const mac = await macConnects(d, null)
      const drained = await macDrains(mac, null)
      expect(drained.map((r) => r.args.title)).toEqual(['before', 'after-600', 'after-release'])
      mac.close()
    } finally {
      for (const d of spawned) await stopDaemon(d)
    }
  }, 120_000)

  it('DOWNGRADE then upgrade (R30, R13c): new, 1fe1fd194, new daemon on the same dirs keeps every record', async () => {
    const jdir = path.join(base, 'j4')
    const dir = path.join(base, 'd4')
    let d = await spawnDaemon(dir, 'standalone', jdir)
    const out = path.join(base, 'fake4.jsonl')
    let mac = await macConnects(d, JOURNAL_V2_DRAINS)
    const follower = await followerSocket(d, mac, out)
    mac.close()
    await sleep(300)
    for (let i = 0; i < 3; i++) expect((await op(follower, 'task_move', { id: TASK_A, anchor: null, tier: `n${i}` }, `op-down-${i}`)).ok).toBe(true)
    follower.close()
    await cmdAfterStop(d)
    // The Mac's bundle is older (an LKG rollback): the 1fe1fd194 daemon runs on the same dir and writes v1.
    d = await spawnDaemon(dir, 'old', jdir)
    const oldMac = await macConnects(d, null)
    await startSession(d, oldMac)
    oldMac.close()
    await sleep(300)
    for (let i = 0; i < 4; i++) expect((await gateway(d.sock, A, 'task_update', { id: TASK_B, title: `old${i}` })).ok).toBe(true)
    expect(fs.readdirSync(path.join(dir, 'offline-host')).some((n) => /^journal-[^.]+\.json$/.test(n))).toBe(true)
    await stopDaemon(d)
    // Upgrade: the new daemon moves the v1 records in at boot; a new Mac drains all seven.
    d = await spawnDaemon(dir, 'standalone', jdir)
    mac = await macConnects(d, JOURNAL_V2_DRAINS)
    const drained = await macDrains(mac, JOURNAL_V2_DRAINS)
    expect(drained.map((r) => (r.kind === 'op' ? r.args.title : r.opId))).toEqual([
      'op-down-0', 'op-down-1', 'op-down-2', 'old0', 'old1', 'old2', 'old3',
    ])
    // Migrated op ids come from each record (a v1 file rewritten later keeps them).
    expect(drained.slice(3).every((r) => /^v1-[0-9a-f]{16}$/.test(r.opId))).toBe(true)
    expect(fs.readdirSync(path.join(dir, 'offline-host')).some((n) => n.endsWith('.json.migrated'))).toBe(true)
    mac.close()
    await stopDaemon(d)
  }, 240_000)
})

describe.skipIf(!BUN)('standalone daemon: the Mac wakes with 500 records queued (R24)', () => {
  it('SIGCONT: the follower keeps writing while the drain runs; a phone write mid-drain lands once and in order; then the Mac answers', async () => {
    const jdir = path.join(base, 'j5')
    const d = await spawnDaemon(path.join(base, 'd5'), 'standalone', jdir)
    const out = path.join(base, 'fake5.jsonl')
    const mac = await macConnects(d, JOURNAL_V2_DRAINS)
    const follower = await followerSocket(d, mac, out)
    // The Mac is stopped (SIGSTOP): its socket stays open and says nothing.
    const sock = (mac as unknown as { _socket: net.Socket })._socket
    sock.pause()
    expect(await op(follower, 'task_move', { id: TASK_A, anchor: null }, 'op-early')).toMatchObject({ ok: false, errorKind: 'leader_answers' })
    let first: Record<string, any> = {}
    const end = Date.now() + 60_000
    while (Date.now() < end) {
      first = await op(follower, 'task_move', { id: TASK_A, anchor: null, tier: 'q0' }, 'op-q-0')
      if (first.ok) break
      await sleep(1000)
    }
    expect(first.ok, JSON.stringify(first)).toBe(true)
    for (let i = 1; i < 500; i++) {
      const r = await op(follower, 'task_move', { id: i % 2 ? TASK_A : TASK_B, anchor: null, tier: `q${i}` }, `op-q-${i}`, { kind: 'device', deviceId: `dev-q-${i % 40}` })
      expect(r.ok, JSON.stringify(r)).toBe(true)
    }
    // SIGCONT: the Mac answers again and drains; the journal stays the one writer until it is empty.
    sock.resume()
    expect((await cmd(mac, { cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: false, drains: JOURNAL_V2_DRAINS })).ok).toBe(true)
    let mid: Record<string, any> = {}
    const drained = await macDrains(mac, JOURNAL_V2_DRAINS, async (round) => {
      // A phone write while the Mac takes the journal: the daemon still journals it (pendingHandover).
      if (round === 0) mid = await op(follower, 'task_move', { id: TASK_B, anchor: null, tier: 'mid' }, 'op-mid')
    })
    expect(mid.ok, JSON.stringify(mid)).toBe(true)
    expect(drained).toHaveLength(501)
    expect(drained.filter((r) => r.opId === 'op-mid')).toHaveLength(1)
    expect(drained[500].opId).toBe('op-mid')
    const seqs = drained.map((r) => r.seq)
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs)
    // The drain ended: the Mac answers, so the follower writes through it again.
    expect(await op(follower, 'task_move', { id: TASK_A, anchor: null }, 'op-late')).toMatchObject({ ok: false, errorKind: 'leader_answers' })
    follower.close()
    mac.close()
    await cmdAfterStop(d)
  }, 240_000)
})

/** Every file under `dir` (recursive) with a hash of its bytes: any rename, write or removal shows. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out[path.relative(dir, p)] = createHash('sha256').update(fs.readFileSync(p)).digest('hex')
    }
  }
  walk(dir)
  return out
}

/** A service daemon's state dir: a v2 journal with pending records, a v1 journal beside its slice, a leader book. */
function seedServiceState(state: string): void {
  const keyOf = (h: string) => createHash('sha1').update(h).digest('hex').slice(0, 16)
  const host = path.join(state, 'offline-host')
  const j = createOfflineJournal({
    fs, path, dir: host, now: () => Date.now(), randomHex: (n) => randomBytes(n).toString('hex'), keyOf,
    sha256: (b) => createHash('sha256').update(b).digest('hex'), log: () => {},
  })
  for (const tier of ['s1', 's2', 's3']) expect(j.append(HOME, { kind: 'task-move', taskId: TASK_A, anchor: null, tier }).ok).toBe(true)
  j.close()
  fs.writeFileSync(path.join(host, `slice-${keyOf(HOME)}.json`), JSON.stringify(slice()))
  fs.writeFileSync(path.join(host, `journal-${keyOf('/fixture/acme-other-home')}.json`), JSON.stringify({
    nextSeq: 2, records: [{ seq: 1, at: Date.now(), kind: 'settings', sid: A, effort: 'low' }], rows: {}, settledCopies: [],
  }))
  fs.writeFileSync(path.join(host, `slice-${keyOf('/fixture/acme-other-home')}.json`), JSON.stringify({ ...slice(), home: '/fixture/acme-other-home' }))
  fs.mkdirSync(path.join(state, 'leader'), { recursive: true })
  fs.writeFileSync(path.join(state, 'leader', `leader-${keyOf(HOME).slice(0, 12)}.json`), JSON.stringify({
    v: 1, home: HOME, walnutId: WALNUT, backup: true, epoch: 4, holder: 'backup', since: Date.now(),
  }))
}

describe.skipIf(!BUN)('standalone daemon: an isolated daemon never reaches the service state dir', () => {
  it('a test daemon that inherited WALNUT_DAEMON_STATE_DIR (no WALNUT_JOURNAL_DIR) leaves that dir untouched', async () => {
    const state = path.join(base, 'service-state')
    seedServiceState(state)
    const before = snapshot(state)
    // The journal, a v1 journal, two slices, a leader record.
    expect(Object.keys(before).length).toBeGreaterThanOrEqual(5)
    const dir = path.join(base, 'iso')
    const d = await spawnDaemon(dir, 'standalone', null, { WALNUT_DAEMON_STATE_DIR: state })
    const ws = await connectWs(d.port)
    // Nothing of the service daemon's journal or leader book is this daemon's.
    expect((await cmd(ws, { cmd: 'offline.drain', home: HOME, kinds: JOURNAL_V2_DRAINS })).records).toEqual([])
    expect((await cmd(ws, { cmd: 'offline.drain', home: '/fixture/acme-other-home' })).records).toEqual([])
    ws.close()
    await stopDaemon(d)
    expect(snapshot(state)).toEqual(before)
  }, 120_000)
})

describe.skipIf(!BUN)('standalone daemon: a run of the binary that is not a daemon writes nothing', () => {
  it('walnut --help, --status and --stop leave the journal dir and the legacy dirs byte-identical', () => {
    const root = path.join(base, 'cli')
    const run = path.join(root, 'run')
    const jdir = path.join(root, 'j')
    seedServiceState(jdir)
    // A legacy slice and leader record (an older daemon's, in the daemon dir) a boot would copy.
    const keyOf = (h: string) => createHash('sha1').update(h).digest('hex').slice(0, 16)
    const legacyHome = '/fixture/acme-legacy-home'
    fs.mkdirSync(path.join(run, 'offline-host'), { recursive: true })
    fs.mkdirSync(path.join(run, 'leader'), { recursive: true })
    fs.writeFileSync(path.join(run, 'offline-host', `slice-${keyOf(legacyHome)}.json`), JSON.stringify({ ...slice(), home: legacyHome }))
    fs.writeFileSync(path.join(run, 'leader', `leader-${keyOf(legacyHome)}.json`), JSON.stringify({
      v: 1, home: legacyHome, walnutId: 'wacmelegacy01', backup: true, epoch: 3, holder: 'backup', since: Date.now(),
    }))
    // An hour-old body no record names: a sweep would take it.
    const orphan = path.join(jdir, 'offline-host', 'blobs', 'b'.repeat(64))
    fs.mkdirSync(path.dirname(orphan), { recursive: true })
    fs.writeFileSync(orphan, 'left by a crash')
    const old = new Date(Date.now() - 2 * 3600_000)
    fs.utimesSync(orphan, old, old)
    const before = { host: snapshot(path.join(run, 'offline-host')), leader: snapshot(path.join(run, 'leader')), j: snapshot(jdir) }
    const env: NodeJS.ProcessEnv = {
      ...process.env, WALNUT_DAEMON_DIR: run, WALNUT_JOURNAL_DIR: jdir,
      WALNUT_STREAMS_DIR: path.join(run, 'streams'), WALNUT_SPAWN_JOURNAL: path.join(run, 'spawn-journal.jsonl'),
    }
    delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID; delete env.VITEST_POOL_ID
    delete env.WALNUT_DAEMON_STATE_DIR
    for (const args of [['--status'], ['--stop'], ['walnut', '--help']]) {
      expect(fs.existsSync(path.join(run, 'daemon.pid'))).toBe(false)
      const r = spawnSync(BUN!, [path.join(ROOT, 'src/providers/daemon-standalone.ts'), ...args], { env, cwd: root, timeout: 60_000, encoding: 'utf8' })
      expect(r.error, `${args.join(' ')}: ${r.stderr}`).toBeUndefined()
      expect(r.signal, `${args.join(' ')}: ${r.stderr}`).toBeNull()
    }
    expect(snapshot(jdir)).toEqual(before.j)
    expect(snapshot(path.join(run, 'offline-host'))).toEqual(before.host)
    expect(snapshot(path.join(run, 'leader'))).toEqual(before.leader)
  }, 180_000)
})

/** Two checks of HOME's task A that never fire (`true` prints nothing); hourly, so no tick runs in the test. */
const TRIGGERS = ['trg-acme-paused', 'trg-acme-other'].map((id) => ({
  id, name: id, everyMs: 3_600_000, check: { run: 'true' },
  deliver: { home: HOME, taskId: TASK_A, prompt: 'The marina watch changed' },
}))

describe.skipIf(!BUN)('standalone daemon: a trigger paused offline under 1fe1fd194 stays paused after the upgrade', () => {
  it('boot arms triggers.json without the trigger the v1 journal paused, before any Mac pushes a set', async () => {
    const dir = path.join(base, 'trg')
    const jdir = path.join(base, 'trg-j')
    // The 1fe1fd194 daemon: the Mac pushes its triggers and leaves; a session pauses one here.
    let d = await spawnDaemon(dir, 'old', jdir)
    const oldMac = await macConnects(d, null)
    const conf = await cmd(oldMac, { cmd: 'triggers.configure', config: { version: 1, triggers: TRIGGERS } })
    expect(conf.ok, JSON.stringify(conf)).toBe(true)
    await startSession(d, oldMac)
    oldMac.close()
    await sleep(300)
    const paused = await gateway(d.sock, A, 'trigger_pause', { id: 'trg-acme-paused' })
    expect(paused.ok, JSON.stringify(paused)).toBe(true)
    const v1 = fs.readdirSync(path.join(dir, 'offline-host')).filter((n) => /^journal-[^.]+\.json$/.test(n))
    expect(v1.length).toBe(1)
    expect(fs.readFileSync(path.join(dir, 'offline-host', v1[0]), 'utf8')).toContain('trigger_pause')
    await stopDaemon(d)
    // The upgrade boot: no Mac, so triggers.json and the journal alone decide what is armed.
    d = await spawnDaemon(dir, 'standalone', jdir)
    const ws = await connectWs(d.port)
    const held = await cmd(ws, { cmd: 'triggers.run', triggerId: 'trg-acme-paused' })
    expect(held.ok, JSON.stringify(held)).toBe(false)
    expect(String(held.error)).toContain('unknown trigger')
    // The other one was armed from triggers.json (the run proves it is armed; its check prints nothing).
    const other = await cmd(ws, { cmd: 'triggers.run', triggerId: 'trg-acme-other' })
    expect(other.ok, JSON.stringify(other)).toBe(true)
    expect(fs.readdirSync(path.join(dir, 'offline-host')).some((n) => n.endsWith('.json.migrated'))).toBe(true)
    ws.close()
    await stopDaemon(d)
  }, 240_000)
})
