/**
 * Real Walnut daemons (the standalone program on bun) each running its own walnut-net, for the
 * host network's end-to-end tests (tests/providers/net-twins-e2e.test.ts, net-restart-e2e.test.ts).
 *
 * Needs the walnut-net binary (scripts/build-walnut-net.sh): WALNUT_NET_TEST_BIN, else
 * dist/daemon-binaries/walnut-net-<platform>-<arch>; NET_BIN is null without one (skip the suite).
 *
 * MACHINE SAFETY: HOME, the daemon dirs and the net state are temp paths under one root; every daemon
 * is SIGKILLed after each case, and every walnut-net pid a case named with `notePid` too (one on a
 * lease outlives its daemon), only while that pid still has the start time it had when it was
 * named; nothing else is signalled (2026-12-13 review: a pid of 0 read from a status between a
 * walnut-net's exit and its restart would have signalled the runner's whole process group).
 */
import { afterAll, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { guardedPath } from '../setup/exec-guard.js'
import { testBun } from './bun-runtime.js'
import { onDaemonEarlyExit } from './daemon-early-exit.js'
import { defaultAdoptIo, processStartOf, stillThere, type ProcStart } from '../../src/providers/net-adopt.js'

export const NET_BIN = (() => {
  const env = process.env.WALNUT_NET_TEST_BIN
  if (env && fs.existsSync(env)) return env
  const built = path.resolve(__dirname, `../../dist/daemon-binaries/walnut-net-${process.platform}-${process.arch}`)
  return fs.existsSync(built) ? built : null
})()

export const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')

export interface Daemon { proc: ChildProcess; ws: WebSocket; port: number; rpc: (cmd: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>> }

export function rpcOn(sock: WebSocket) {
  let rpcId = 1
  return (cmd: Record<string, unknown>, timeoutMs = 60_000): Promise<Record<string, unknown>> => {
    const id = rpcId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('rpc timeout: ' + String(cmd.cmd))), timeoutMs)
      const onMessage = (data: Buffer) => {
        let msg: Record<string, unknown>
        try { msg = JSON.parse(data.toString()) } catch { return }
        if (msg.id === id) { clearTimeout(timer); sock.off('message', onMessage); resolve(msg) }
      }
      sock.on('message', onMessage)
      sock.send(JSON.stringify({ id, ...cmd }))
    })
  }
}

export function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket(url)
    const t = setTimeout(() => { s.terminate(); reject(new Error('ws open timeout')) }, 20_000)
    s.on('open', () => { clearTimeout(t); resolve(s) })
    s.on('error', (e) => { clearTimeout(t); reject(e) })
  })
}

export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

export async function until<T>(f: () => Promise<T | null | undefined | false>, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 200))
  }
}

/** A suite's temp root, its daemons, and its cleanup (registered on the calling test file). */
export function netDaemons(prefix: string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  afterAll(() => { if (root.includes(prefix)) fs.rmSync(root, { recursive: true, force: true }) })
  const live: Daemon[] = []
  /** walnut-net pids a daemon of this suite reported, with their start: ended after each case (one on a lease outlives its daemon). */
  const netPids = new Map<number, ProcStart>()
  /** Note a walnut-net pid to end after the case: only a real pid (an integer over 1) whose start can be read. */
  async function notePid(raw: unknown): Promise<void> {
    const pid = typeof raw === 'number' ? raw : Number.NaN
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || netPids.has(pid)) return
    const start = await processStartOf(pid)
    if (start) netPids.set(pid, start)
  }
  afterEach(async () => {
    for (const d of live.splice(0)) {
      try { d.ws.close() } catch { /* closed */ }
      if (d.proc.exitCode === null && d.proc.signalCode === null) {
        const exited = new Promise<void>((r) => { const t = setTimeout(r, 10_000); d.proc.once('exit', () => { clearTimeout(t); r() }) })
        d.proc.kill('SIGKILL')
        await exited
      }
    }
    for (const [pid, start] of netPids) {
      // Still the process that was noted: never a pid used again by another.
      if (await stillThere(defaultAdoptIo, pid, start)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
    }
    netPids.clear()
  })

  async function boot(dir: string, extra: Record<string, string> = {}): Promise<Daemon> {
    const home = path.join(dir, 'home')
    fs.mkdirSync(home, { recursive: true })
    const env: Record<string, string | undefined> = {
      ...process.env, SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, WALNUT_HOME_OVERRIDE: home,
      WALNUT_DAEMON_DIR: path.join(dir, 'd'), WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
      WALNUT_LEGACY_STREAMS_DIR: path.join(dir, 'no-legacy'), WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
      WALNUT_TASK_DIR_ROOT: path.join(dir, 'state', 'tasks'), WALNUT_NET_BIN: NET_BIN!, ...extra,
    }
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'XDG_STATE_HOME']) delete env[k]
    const proc = spawn(BUN!, [STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 30_000)
      proc.stdout?.on('data', (chunk) => {
        const m = chunk.toString().trim().match(/^\d+$/m)
        if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
      })
      onDaemonEarlyExit(proc, { daemonDir: env.WALNUT_DAEMON_DIR }, (err) => { clearTimeout(timer); reject(err) })
    })
    const ws = await openWs(`ws://127.0.0.1:${port}`)
    const d = { proc, ws, port, rpc: rpcOn(ws) }
    live.push(d)
    return d
  }

  return { root, boot, notePid }
}
