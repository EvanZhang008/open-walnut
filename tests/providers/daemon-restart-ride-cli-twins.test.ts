/**
 * The daemon's own `walnut` CLI (daemon-standalone.ts) against a scripted gateway socket: the answers a
 * stopping daemon gives, a long `walnut wait`, an env-less lookup, and a mark no
 * call may trust (daemon-restart-mark.ts).
 *
 * The real-daemon half (a daemon stops, the next one answers) is
 * daemon-restart-ride-twins-e2e.test.ts; this file pins what a CLI does with each
 * answer, which a real daemon gives only in a window too short to aim at.
 *
 * MACHINE SAFETY: HOME, the daemon dir and the socket are temp paths; the only
 * processes are the CLIs this file starts, each ended when its test ends.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { testBun } from '../helpers/bun-runtime.js'
import { guardedPath } from '../setup/exec-guard.js'
import { timeBase } from '../helpers/wall-clock-cures.js'

let root = ''
const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
const command = (...args: string[]): [string, string[]] => [BUN!, [STANDALONE, ...args]]
const WAIT_LINE = 'walnut: the Walnut daemon on this host is restarting; waiting for the next one (up to 90s)'
const STOPPING = { ok: false, error: { code: 'hub_unreachable', message: 'daemon is shutting down; retry after reconnecting', detail: { stopping: true } } }
const procs: ChildProcess[] = []
const servers: net.Server[] = []

const daemonDir = () => path.join(root, 'daemon')
const sockPath = () => path.join(daemonDir(), 'agent-gateway.sock')
const markPath = () => path.join(daemonDir(), 'restarting')
const freshMark = () => fs.writeFileSync(markPath(), String(Math.floor(Date.now() / 1000)))

/** In place of an answer: the server takes the request and goes, its socket closed with no word. */
const BREAKS = { breaks: true }
/** It takes the request and answers nothing. */
const HOLDS = { holds: true }
const CUT_ACT = { ok: true, result: { call_id: 'x', state: 'cut', writes: [{ route: 'POST /api/browser/act', state: 'done', outcome: 'cut' }] } }
const BROWSER = ['browser', 'click', 'e12', '--tab', '1']
const callIdOf = (q: Record<string, unknown>) => String((q.args as { callId?: unknown }).callId)
const closeGateway = () => new Promise<void>((resolve) => servers.pop()!.close(() => resolve()))

/** An answer made when it is asked for, from when the first request came. */
type Says = Record<string, unknown> | ((firstAt: number) => Record<string, unknown>)
/** A gateway that answers the n-th request with answers[n] (the last one from then on), keeping every request. `dies`: it is gone with the call it breaks. */
async function gateway(answers: Says[], delayMs = 0, dies = false): Promise<Array<Record<string, unknown>>> {
  const seen: Array<Record<string, unknown>> = []
  let firstAt = 0
  const server = net.createServer((sock) => {
    let buf = ''
    sock.on('data', (c) => {
      buf += c.toString('utf-8')
      const nl = buf.indexOf('\n')
      if (nl === -1) return
      seen.push(JSON.parse(buf.slice(0, nl)) as Record<string, unknown>)
      firstAt ||= Date.now()
      const next = answers[Math.min(seen.length - 1, answers.length - 1)]
      const said = typeof next === 'function' ? next(firstAt) : next
      if (said === HOLDS) return
      if (said === BREAKS) { if (dies) server.close(); sock.destroy(); return }
      const answer = JSON.stringify(said) + '\n'
      setTimeout(() => sock.end(answer), delayMs)
    })
    sock.on('error', () => { /* the CLI went */ })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(sockPath(), resolve))
  fs.chmodSync(sockPath(), 0o600)
  return seen
}

function cli(args: string[], extra: Record<string, string> = {}, injected = true): Promise<{ out: string; err: string; code: number | null; ms: number }> {
  const [cmd, argv] = command('walnut', ...args)
  return runIn(cmd, argv, { ...(injected ? { WALNUT_AGENT_SOCKET: sockPath(), WALNUT_SESSION_ID: 'external' } : {}), ...extra })
}

function runIn(cmd: string, argv: string[], extra: Record<string, string>): Promise<{ out: string; err: string; code: number | null; ms: number }> {
  const t0 = Date.now()
  const env: Record<string, string | undefined> = {
    ...process.env,
    SHELL: '/bin/sh',
    PATH: guardedPath([], '/usr/bin:/bin'),
    HOME: path.join(root, 'home'),
    WALNUT_DAEMON_DIR: daemonDir(),
    WALNUT_CLI_WAIT_MS: '30000',
    WALNUT_AGENT_SOCKET: undefined,
    WALNUT_SESSION_ID: undefined,
    ...extra,
  }
  const child = spawn(cmd, argv, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  procs.push(child)
  let out = ''
  let err = ''
  child.stdout?.on('data', (c) => { out += c })
  child.stderr?.on('data', (c) => { err += c })
  return new Promise((resolve) => child.on('close', (code) => resolve({ out, err, code, ms: Date.now() - t0 })))
}

afterEach(async () => {
  for (const p of procs.splice(0)) { if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL') }
  for (const s of servers.splice(0)) await new Promise<void>((resolve) => s.close(() => resolve()))
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

function newRoot(): void {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.platform() === 'win32' ? os.tmpdir() : '/tmp', 'wrc-')))
  for (const d of [path.join(root, 'home'), daemonDir()]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
}

const CALL = ['tools', 'call', 'task_send', '{}']

describe.skipIf(!BUN)('a walnut CLI and a daemon restarting, standalone daemon (bun)', () => {
  it('the stopping daemon\'s answers, then the next one\'s: it waits and prints that answer', async () => {
    newRoot()
    freshMark()
    const seen = await gateway([STOPPING, STOPPING, { ok: true, result: { sent: true } }])
    const r = await cli(CALL)
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out)).toEqual({ sent: true })
    expect(seen).toHaveLength(3)
    // stderr is a pipe here, as for an agent: no notice in what it reads back.
    expect(r.err).not.toContain(WAIT_LINE)
  }, 60_000)

  it('a stopping answer with no mark is the answer, at once, and its detail is not printed as a result', async () => {
    newRoot()
    const seen = await gateway([STOPPING, { ok: true, result: { sent: true } }])
    const r = await cli(CALL)
    expect(r.code).toBe(5)
    expect(seen).toHaveLength(1)
    expect(r.out).not.toContain('stopping')
    expect(r.err).toContain('hub_unreachable')
    expect(r.err).not.toContain('restarting; waiting')
  }, 60_000)

  it('a mark that is a FIFO, a link or too big holds no call: no socket fails at once', async () => {
    // The same CLI with no socket and no mark at all, timed on this machine: a planted mark that
    // held the call would ride it while the mark stays fresh (90 s), many times this.
    newRoot()
    const plain = await timeBase(async () => { expect((await cli(CALL)).code).toBe(6) }, 2)
    fs.rmSync(root, { recursive: true, force: true })
    for (const plant of ['fifo', 'link', 'big'] as const) {
      newRoot()
      if (plant === 'fifo') { const mk = spawn('mkfifo', [markPath()]); await new Promise((r) => mk.on('close', r)) }
      if (plant === 'link') { const real = path.join(root, 'real-mark'); fs.writeFileSync(real, String(Math.floor(Date.now() / 1000))); fs.symlinkSync(real, markPath()) }
      if (plant === 'big') fs.writeFileSync(markPath(), String(Math.floor(Date.now() / 1000)) + ' '.repeat(64))
      const r = await cli(CALL)
      expect(r.code, plant).toBe(6)
      expect(r.err, plant).not.toContain('restarting; waiting')
      expect(r.ms, plant).toBeLessThan(10 * plain)
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 90_000)

  it('`walnut wait` polls on through a stopping daemon and a server away, and ends on the answer', async () => {
    newRoot()
    const task = { ok: true, result: { task: { id: 't-1', title: 'x', phase: 'NEED_ACTION' } } }
    const seen = await gateway([STOPPING, { ok: false, error: { code: 'hub_unreachable', message: 'no server' } }, task])
    const r = await cli(['wait', 't-1', '--timeout', '40'])
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out)).toMatchObject({ done: true, phase: 'NEED_ACTION' })
    expect(seen).toHaveLength(3)
  }, 90_000)

  it('a call answered after more than 10 s prints only its answer when its output is captured', async () => {
    // 2026-11-03: the 10 s notice went to stderr, and a script reading `2>&1` parsed it as JSON.
    newRoot()
    await gateway([{ ok: true, result: { sent: true } }], 10_800)
    const r = await cli(CALL)
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out)).toEqual({ sent: true })
    expect(r.err).toBe('')
  }, 60_000)

  // 2026-12-25 02:12Z and three more: a deploy's stop broke the socket under a `host_exec_read`, which failed at once.
  it('a read whose socket broke after it was sent goes again under its id; a write is told what its record says, and is sent once', async () => {
    newRoot()
    const row = (o: Record<string, unknown>) => ({ ok: true, result: { ops: [{ name: 'host_exec_read', readonly: true, ...o }] } })
    const nothingKept = { ok: true, result: { call_id: 'x', state: 'unknown', writes: [], held_since: new Date(Date.now() + 3_600_000).toISOString() } }
    const read = await gateway([BREAKS, nothingKept, row({ resendsLost: true }), { ok: true, result: { running: false } }])
    const r = await cli(['tools', 'call', 'host_exec_read', '{"host":"h","job_id":"hx-abcd"}'])
    expect(r.code, r.err).toBe(0)
    expect(JSON.parse(r.out)).toEqual({ running: false })
    expect(read.map((q) => q.op)).toEqual(['tools.call', 'tools.call', 'tools.list', 'tools.call'])
    expect(callIdOf(read[3])).toBe(callIdOf(read[0]))
    await closeGateway()

    // A deploy hands over: the next server counts `held_since` from before the old one stopped, so from
    // before this call left. 2026-12-25: such a read was followed for its whole wait and failed.
    const overlap = (firstAt: number) => ({ ok: true, result: { ...nothingKept.result, held_since: new Date(firstAt - 1_000).toISOString() } })
    const handed = await gateway([BREAKS, overlap, row({ resendsLost: true }), { ok: true, result: { running: false } }])
    const h = await cli(['tools', 'call', 'host_exec_read', '{"host":"h","job_id":"hx-abcd"}'])
    expect(h.code, h.err).toBe(0)
    expect(handed.map((q) => q.op)).toEqual(['tools.call', 'tools.call', 'tools.list', 'tools.call'])
    await closeGateway()
    // A write there is told at once, read once, and never sent again.
    const lost = await gateway([BREAKS, overlap, row({}), { ok: true, result: { ran: 'twice' } }])
    const l = await cli(CALL)
    expect(l.code).not.toBe(0)
    expect(l.err).toContain(callIdOf(lost[0]))
    expect(lost.map((q) => q.op)).toEqual(['tools.call', 'tools.call', 'tools.list'])
    await closeGateway()

    const write = await gateway([BREAKS, CUT_ACT])
    const w = await cli(CALL)
    expect(w.code).toBe(5)
    const told = (JSON.parse(w.err) as { error: { message: string } }).error.message
    expect(told).toContain('POST /api/browser/act had not ended')
    expect(told).toContain(`op_result {"call_id":"${callIdOf(write[0])}"}`)
    expect(write.filter((q) => (q.args as { name?: string }).name === 'task_send')).toHaveLength(1)
  }, 60_000)

  it('a server that died with no successor on its way holds no call, and one stopped while it waits still names its call', async () => {
    newRoot()
    const plain = await timeBase(async () => { expect((await cli(CALL)).code).toBe(6) }, 2)
    const crashed = await gateway([BREAKS], 0, true)
    const r = await cli(CALL)
    expect(r.code).toBe(6)
    expect(r.err).toContain(callIdOf(crashed[0]))
    expect(r.ms).toBeLessThan(10 * plain)
    fs.rmSync(sockPath(), { force: true })

    // A caller's own limit (a Bash tool's 120 s) ends it while it asks the next server: the call id is printed on the way out.
    const next = await gateway([BREAKS, HOLDS])
    const stopped = cli(CALL)
    await vi.waitFor(() => expect(next).toHaveLength(2), { timeout: 20_000 })
    procs.at(-1)!.kill('SIGTERM')
    const s = await stopped
    expect(s.out + s.err).toContain(callIdOf(next[0]))
  }, 90_000)

  it('`walnut browser` cut by a stop is told what its write did, and with no word of it gets the read that finds out', async () => {
    newRoot()
    const cut = await gateway([BREAKS, CUT_ACT])
    const r = await cli(BROWSER)
    expect(r.code).not.toBe(0)
    expect(r.err + r.out).toContain('POST /api/browser/act had not ended')
    expect(cut.filter((q) => (q.args as { name?: string }).name !== 'op_result')).toHaveLength(1)
    await closeGateway()

    const none = await gateway([BREAKS, { ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } }])
    const n = await cli(BROWSER)
    expect(n.code).not.toBe(0)
    expect(n.err + n.out).toContain(callIdOf(none[0]))
    expect(n.err + n.out).toContain('op_result')
    expect(none.filter((q) => (q.args as { name?: string }).name !== 'op_result')).toHaveLength(1)
    await closeGateway()

    // A trigger check must come back fast: told at once, with nothing followed.
    const check = await gateway([BREAKS])
    const c = await cli(BROWSER, { WALNUT_CHECK_TOKEN: 'made-up-token' })
    expect(c.code).not.toBe(0)
    expect(check).toHaveLength(1)
    await closeGateway()

    // `walnut mcp`, which may have posted something through a server of the user's.
    const mcp = await gateway([BREAKS])
    const m = await cli(['mcp', 'acme', 'tools', 'list'])
    expect(m.code).toBe(5)
    expect(m.err).toContain(callIdOf(mcp[0]))
    expect(m.err).toContain('op_result')
  }, 90_000)

  it('a refusal read back by op_result ends the command as the refusal itself does', async () => {
    newRoot()
    const message = 'Walnut API error (site_denied): this site is off'
    await gateway([{ ok: false, error: { code: 'internal', message } }])
    const direct = await cli(BROWSER)
    await closeGateway()
    await gateway([BREAKS, { ok: true, result: { call_id: 'x', state: 'done', ok: false, message } }])
    const readBack = await cli(BROWSER)
    expect({ code: readBack.code, err: readBack.err }).toEqual({ code: direct.code, err: direct.err })
  }, 60_000)

  it.each([
    { args: ['mcp', 'list'], answer: { ok: true, result: { servers: [] } } },
    { args: CALL, answer: { ok: true, result: { sent: true } } },
    { args: BROWSER, answer: { ok: true, result: { ok: true } } },
  ])('env-less, with no socket yet, `walnut $args.0` waits for the next daemon\'s socket, still checked owner-only', async ({ args, answer }) => {
    newRoot()
    freshMark()
    const run = cli(args, {}, false)
    await new Promise((r) => setTimeout(r, 1_500))
    const seen = await gateway([answer])
    const r = await run
    expect(r.code, r.err).toBe(0)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ sid: 'external' })
    expect(r.err).not.toContain(WAIT_LINE)
    expect(r.ms).toBeGreaterThanOrEqual(1_400)
  }, 60_000)

  it.runIf(process.platform === 'linux')('on a terminal it says once that it waits for the next daemon', async () => {
    newRoot()
    freshMark()
    await gateway([STOPPING, STOPPING, { ok: true, result: { sent: true } }])
    // util-linux `script` gives the CLI a terminal; its stdout and stderr both land in `out`.
    const [cmd, argv] = command('walnut', ...CALL)
    const line = [cmd, ...argv].map((a) => `'${a}'`).join(' ')
    const r = await runIn('script', ['-qec', line, '/dev/null'], { WALNUT_AGENT_SOCKET: sockPath(), WALNUT_SESSION_ID: 'external' })
    expect(r.code).toBe(0)
    expect(r.out.replace(/\r/g, '').split('\n').filter((l) => l === WAIT_LINE)).toHaveLength(1)
    expect(r.out).toContain('"sent": true')
  }, 60_000)
})
