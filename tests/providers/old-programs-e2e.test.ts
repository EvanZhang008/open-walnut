/**
 * `host.oldPrograms` ('old-programs-v1') on two session daemons booted for real under one temp HOME: the second one of
 * the same Walnut is found from the machine's own process list and its instance lock, and no longer once it ended.
 *
 * MACHINE SAFETY: HOME and every dir are temp paths; only the two daemons this test started are signalled.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { testBun } from '../helpers/bun-runtime.js'
import { guardedPath } from '../setup/exec-guard.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { serviceSetRuntimeDir } from '../../src/providers/service-set.js'

const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
const WALNUT_ID = 'aaaabbbbccccdddd0000111122223333'
/** The uptime and start ticks are read in hundredths of a second, each on its own. */
const TICK_SLACK = 1_000
const procs: ChildProcess[] = []
const dirs: string[] = []

function boot(home: string, dir: string): Promise<{ proc: ChildProcess; port: number }> {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const env = {
    // Nothing of the session or server this test runs in: a daemon refuses a production dir to a session's child.
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPEN_)?WALNUT_/.test(k))),
    OPEN_WALNUT_HOME: path.join(home, '.open-walnut'), SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, WALNUT_DAEMON_DIR: dir,
    WALNUT_STREAMS_DIR: `${dir}-streams`, WALNUT_LEGACY_STREAMS_DIR: path.join(home, 'no-legacy'), WALNUT_SPAWN_JOURNAL: path.join(home, 'spawn-journal.jsonl'),
  }
  const proc = spawn(BUN!, [STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  procs.push(proc)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 40_000)
    proc.stdout!.on('data', (chunk) => { const m = String(chunk).trim().match(/^\d+$/m); if (m) { clearTimeout(timer); resolve({ proc, port: Number(m[0]) }) } })
    onDaemonEarlyExit(proc, { daemonDir: dir }, (err) => { clearTimeout(timer); reject(err) })
  })
}

const gone = (p: ChildProcess) => new Promise<void>((resolve) => { if (p.exitCode !== null || p.signalCode !== null) resolve(); else { p.once('exit', () => resolve()); p.kill('SIGKILL') } })

afterEach(async () => {
  await Promise.all(procs.splice(0).map(gone))
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe.skipIf(!BUN)('host.oldPrograms on real daemons', () => {
  it('finds the second program of the same Walnut, and nothing once it ended', async () => {
    const root = fs.realpathSync(fs.mkdtempSync('/tmp/wop-'))
    dirs.push(root)
    const home = path.join(root, 'h')
    const old = serviceSetRuntimeDir(home, WALNUT_ID.slice(0, 16), process.getuid!())
    if (!old.startsWith(root)) dirs.push(old)
    fs.mkdirSync(path.join(home, '.open-walnut-host/walnuts', WALNUT_ID.slice(0, 16)), { recursive: true })
    const before = Date.now()
    const [main, second] = await Promise.all([boot(home, path.join(home, '.cache/open-walnut')), boot(home, old)])
    const ws = new WebSocket(`ws://127.0.0.1:${main.port}`)
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
    let id = 0
    const call = (cmd: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve) => {
      const mine = ++id
      const on = (raw: Buffer) => { const v = JSON.parse(String(raw)); if (v.id === mine) { ws.off('message', on); resolve(v) } }
      ws.on('message', on)
      ws.send(JSON.stringify({ id: mine, ...cmd }))
    })
    expect((await call({ cmd: 'hello' })).capabilities).toContain('old-programs-v1')
    expect(await call({ cmd: 'host.oldPrograms' })).toMatchObject({ ok: true, checked: false })
    expect((await call({ cmd: 'leader.configure', home: path.join(home, '.open-walnut'), walnutId: WALNUT_ID })).ok).toBe(true)
    const found = await call({ cmd: 'host.oldPrograms' })
    expect(found).toMatchObject({ ok: true, checked: true, found: [{ kind: 'program', pid: second.proc.pid, dir: old }] })
    const f = (found.found as Array<{ startedAt: number; togetherMs: number }>)[0]!
    // Read from the kernel's ticks since boot: inside this test's own run, not at boot or the epoch.
    expect(f.startedAt).toBeGreaterThanOrEqual(before - TICK_SLACK)
    expect(f.startedAt).toBeLessThanOrEqual(Date.now() + TICK_SLACK)
    expect(f.togetherMs).toBeLessThanOrEqual(Date.now() - before + TICK_SLACK)
    await gone(second.proc)
    expect(await call({ cmd: 'host.oldPrograms' })).toMatchObject({ ok: true, checked: true, found: [] })
    ws.close()
  }, 120_000)
})
