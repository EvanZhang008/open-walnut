/**
 * A network change the Walnut server sees reaches walnut-net (net-core.ts networkChange, the
 * daemon's `net.recheck`, capability net-recheck-v1).
 *
 * 2026-12-11, a shuttle's Wi-Fi: the server saw the Mac's network change at 17:46:40 and walnut-net
 * logged nothing; the link to a dev host read as linked for about 30 s after its path died, and a
 * Walnut dial put on it hung its full 30 s. walnut-net 0.3.3 (control protocol 4) takes the op
 * `network-change` and dials every member fresh at once (native/walnut-net liveness_tests.rs).
 *
 * No walnut-net is needed: the spawn is a stand-in that answers on the control socket.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { createNetSupervisor, type NetDeps, type NetSupervisor } from '../../src/providers/net-core.js'
import { HUNG_GRACE_MS } from '../../src/providers/net-core-commands.js'
import { ADVERTISED_DAEMON_CAPABILITIES } from '../../src/providers/daemon-capabilities.js'
import { DOOR_CAPABILITIES } from '../../src/providers/daemon-update-gap.js'

const SELF = 'a'.repeat(64)
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wn-net-chg-')))
afterAll(() => { if (root.includes('wn-net-chg-')) fs.rmSync(root, { recursive: true, force: true }) })

let open: NetSupervisor[] = []
afterEach(async () => {
  for (const s of open) await s.stop()
  open = []
})

/** A stand-in walnut-net of control protocol `protocol`: records every op it is sent; a `silent` one takes requests and answers none (hung). */
function fakeNet(protocol: number) {
  const ops: string[] = []
  /** Each start: `silent` answers nothing (hung), `delayMs` answers that late, `exitWith` ends it by itself. */
  const runs: Array<{ pid: number; silent: boolean; delayMs: number; killed: string[]; exitWith: (code: number) => void }> = []
  /** What a start after now is: silent from its first request. */
  const next = { silent: false }
  const spawn: NetDeps['spawn'] = (_cmd, args) => {
    const p = new EventEmitter() as ChildProcess
    const stdout = new PassThrough()
    Object.assign(p, { stdout, stderr: new PassThrough(), stdin: new PassThrough(), pid: 41000 })
    if (args[0] === 'id') {
      setTimeout(() => stdout.write(JSON.stringify({ id: SELF }) + '\n'), 1)
      setTimeout(() => p.emit('exit', 0, null), 20)
      return p
    }
    const cfg = JSON.parse(fs.readFileSync(args[2]!, 'utf8')) as { control: string }
    const run = { pid: 41000 + runs.length, silent: next.silent, delayMs: 0, killed: [] as string[], exitWith: (_code: number) => {} }
    runs.push(run)
    Object.assign(p, { pid: run.pid })
    const server = net.createServer((sock) => {
      sock.setEncoding('utf8')
      sock.on('error', () => {})
      sock.on('data', (d: string) => {
        const req = JSON.parse(d.slice(0, d.indexOf('\n'))) as { op: string }
        ops.push(req.op)
        if (run.silent) return
        const answer = req.op === 'network-change' && protocol >= 4 ? { ok: true, refreshed: 2 } : req.op === 'status' ? { ok: true, peers: [] } : req.op === 'hello' && protocol >= 5 ? { ok: true, protocol, pid: run.pid } : { ok: false, error: `unknown op "${req.op}"` }
        const send = () => { if (!sock.destroyed) sock.end(JSON.stringify(answer) + '\n') }
        if (run.delayMs > 0) setTimeout(send, run.delayMs)
        else send()
      })
    })
    let alive = true
    const end = (code: number | null, sig: string | null) => {
      if (!alive) return
      alive = false; server.close(); fs.rmSync(cfg.control, { force: true }); setTimeout(() => p.emit('exit', code, sig), 5)
    }
    run.exitWith = (code) => end(code, null)
    Object.assign(p, {
      kill: (sig?: string) => {
        run.killed.push(sig ?? 'SIGTERM')
        end(null, sig ?? 'SIGTERM')
        return true
      },
    })
    server.listen(cfg.control, () => stdout.write(JSON.stringify({ event: 'ready', id: SELF, protocol }) + '\n'))
    return p
  }
  return { spawn, ops, runs, next }
}

/** The supervisor's clock, moved on by a test so a walnut-net is past its grace (HUNG_GRACE_MS). */
const clock = { shift: 0 }
afterEach(() => { clock.shift = 0 })

async function running(name: string, protocol: number) {
  const dir = path.join(root, name)
  const portFile = path.join(dir, 'daemon.port')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(portFile, '1\n')
  const fake = fakeNet(protocol)
  const s = createNetSupervisor({ spawn: fake.spawn, stateDir: path.join(dir, 'net'), portFile, bin: () => '/fake/walnut-net', now: () => Date.now() + clock.shift })
  open.push(s)
  const r = await s.configure({ relayMode: 'none', members: [] })
  expect(r.running).toBe(true)
  return { s, ops: fake.ops, runs: fake.runs, next: fake.next }
}

describe('a network change reaches walnut-net', () => {
  it('a walnut-net of protocol 4 is sent network-change and says how many members it dialled fresh', async () => {
    const { s, ops } = await running('p4', 4)
    expect(await s.networkChange()).toEqual({ sent: true, refreshed: 2 })
    expect(ops).toContain('network-change')
  })

  it('an older walnut-net (protocol 3) is left alone, and none running is not waited for', async () => {
    const { s, ops } = await running('p3', 3)
    expect(await s.networkChange()).toEqual({ sent: false, why: 'walnut-net is older than the network-change op' })
    expect(ops).not.toContain('network-change')
    await s.stopChild()
    // None running answers from its state at once, never by waiting for one to start.
    expect(await s.networkChange()).toEqual({ sent: false, why: 'walnut-net is not running' })
  })

  it('the daemon takes net.recheck under a capability the server checks, beside the host network it needs', () => {
    expect(ADVERTISED_DAEMON_CAPABILITIES).toContain('net-recheck-v1')
    // Without the WebSocket door there is no walnut-net to tell (net-v1 is left out there too).
    expect(DOOR_CAPABILITIES.has('net-recheck-v1')).toBe(true)
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
    expect(src).toContain("'net.recheck': hostLocal('net.recheck', (cmd) => netSupervisor.networkChange(cmd)),")
    // The look after a wake (`wake: true`) under its own capability: an older daemon would send the cue.
    expect(ADVERTISED_DAEMON_CAPABILITIES).toContain('net-wake-check-v1')
    expect(DOOR_CAPABILITIES.has('net-wake-check-v1')).toBe(true)
  })
})

// 2026-12-16 18:22Z: walnut-net hung through a sleep's dark wakes. After the full wake the hold needed
// two missed looks 5 s apart to end it (16 s on), and links came back 19.4 s after the wake. The look
// after a signal ends a hung one sooner, but only on two misses (the cue waits on iroh's own network
// check, so one slow answer is no proof), never one just started or ended, by the process it looked at.
describe('the look after a signal ends only a hung walnut-net', () => {
  it('no answer to the cue nor to the hello after it ends it by its own pid; the next is up after the backoff', async () => {
    const { s, runs } = await running('hung-net', 4)
    clock.shift = HUNG_GRACE_MS + 1_000
    runs[0]!.silent = true
    expect(await s.networkChange()).toMatchObject({ sent: false, restarted: true, ready: true })
    expect(runs[0]!.killed).toEqual(['SIGTERM'])
    expect(runs).toHaveLength(2)
    expect(await s.status()).toMatchObject({ running: true, pid: runs[1]!.pid })
    // The next one answers the next signal as before.
    expect(await s.networkChange()).toEqual({ sent: true, refreshed: 2 })
  }, 30_000)

  it('one that answers 3.5 s late, after a network change or a wake, is not ended', async () => {
    const { s, runs, ops } = await running('slow', 5)
    clock.shift = HUNG_GRACE_MS + 1_000
    runs[0]!.delayMs = 3_500
    // The cue times out (3 s), the hello after it is answered: late, not hung.
    expect(await s.networkChange()).toEqual({ sent: false, why: 'walnut-net answered late' })
    // A wake's look is a hello with room for it.
    expect(await s.networkChange({ wake: true })).toEqual({ sent: false, why: 'a wake: walnut-net answered' })
    expect(runs[0]!.killed).toEqual([])
    expect(runs).toHaveLength(1)
    expect(ops.filter((o) => o === 'hello')).toHaveLength(2)
  }, 30_000)

  it('a walnut-net just started (or just ended) is spared: signals that keep coming end it at most once', async () => {
    const { s, runs, next } = await running('flap', 4)
    // Just started: no answer, yet never judged.
    runs[0]!.silent = true
    await expect(s.networkChange()).rejects.toThrow(/did not answer/)
    expect(runs[0]!.killed).toEqual([])
    // Past its grace: ended once; the next one is hung too and comes right after an end: spared.
    clock.shift = HUNG_GRACE_MS + 1_000
    next.silent = true
    expect(await s.networkChange()).toMatchObject({ restarted: true })
    await expect(s.networkChange()).rejects.toThrow(/did not answer/)
    await expect(s.networkChange({ wake: true })).rejects.toThrow(/did not answer/)
    expect(runs.map((r) => r.killed)).toEqual([['SIGTERM'], []])
  }, 40_000)

  it('ends only the process it looked at: one a restart swapped in during the looks is left alone', async () => {
    const { s, runs, next, ops } = await running('swap', 4)
    clock.shift = HUNG_GRACE_MS + 1_000
    runs[0]!.silent = true
    next.silent = true
    const look = s.networkChange()
    // The cue reached the walnut-net the look is about.
    await vi.waitFor(() => expect(ops).toContain('network-change'))
    // A new config: walnut-net exits 75 and the supervisor starts the next one at once.
    runs[0]!.exitWith(75)
    await vi.waitFor(() => expect(runs).toHaveLength(2))
    // Past the grace of that start and end too, so only the recorded process keeps it from ending.
    clock.shift += HUNG_GRACE_MS + 1_000
    expect(await look).toEqual({ sent: false, why: 'walnut-net was replaced or is stopping, so it was not ended' })
    expect(runs[1]!.killed).toEqual([])
  }, 30_000)
})
