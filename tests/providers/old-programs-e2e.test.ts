/**
 * `host.oldPrograms` ('old-programs-v1') on two session daemons booted for real under one temp HOME: the second one of
 * the same Walnut is found from the machine's own process list and its instance lock, and no longer once it ended.
 *
 * Each leaving duty is also turned on in a real one and read back from the files it wrote: the look reads what the
 * daemon really keeps, not what a test wrote where the look expects it. And a server that holds its runtimes inside it,
 * as a companion's does, finds the session program an earlier start left beside it.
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
import { LEAVING_DUTIES, type LeavingDutyId } from '../../src/providers/daemon-leave.js'
import { walnutKeyOf } from '../../src/providers/daemon-serves.js'

const BUN: string | undefined = testBun()
const IN_SERVER = path.resolve(__dirname, 'fixtures/old-programs-in-server.ts')
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
const WALNUT_ID = 'aaaabbbbccccdddd0000111122223333'
/** The uptime and start ticks are read in hundredths of a second, each on its own. */
const TICK_SLACK = 1_000
const procs: ChildProcess[] = []
const dirs: string[] = []

/** `args` run by bun as the process manager of `dir` under `home`; its first line of output that `read` takes. */
function run<T>(home: string, dir: string, args: string[], read: (out: string) => T | null): Promise<{ proc: ChildProcess; said: T }> {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const env = {
    // Nothing of the session or server this test runs in: a daemon refuses a production dir to a session's child.
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPEN_)?WALNUT_/.test(k))),
    OPEN_WALNUT_HOME: path.join(home, '.open-walnut'), SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, WALNUT_DAEMON_DIR: dir,
    WALNUT_STREAMS_DIR: `${dir}-streams`, WALNUT_LEGACY_STREAMS_DIR: path.join(home, 'no-legacy'), WALNUT_SPAWN_JOURNAL: path.join(home, 'spawn-journal.jsonl'),
  }
  const proc = spawn(BUN!, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  procs.push(proc)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 40_000)
    let out = ''
    proc.stdout!.on('data', (chunk) => { out += chunk; const said = read(out); if (said !== null) { clearTimeout(timer); resolve({ proc, said }) } })
    onDaemonEarlyExit(proc, { daemonDir: dir }, (err) => { clearTimeout(timer); reject(err) })
  })
}

async function boot(home: string, dir: string): Promise<{ proc: ChildProcess; port: number }> {
  const { proc, said } = await run(home, dir, [STANDALONE, '--start'], (out) => /^\d+$/m.exec(out)?.[0] ?? null)
  return { proc, port: Number(said) }
}

async function link(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
  let id = 0
  const call = (cmd: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve) => {
    const mine = ++id
    const on = (raw: Buffer) => { const v = JSON.parse(String(raw)); if (v.id === mine) { ws.off('message', on); resolve(v) } }
    ws.on('message', on)
    ws.send(JSON.stringify({ ...cmd, id: mine }))
  })
  return { call, close: () => ws.close() }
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
    const { call, close } = await link(main.port)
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
    close()
  }, 120_000)

  it('reads each leaving duty from the file a real daemon keeps it in, on and off', async () => {
    const root = fs.realpathSync(fs.mkdtempSync('/tmp/wop-'))
    dirs.push(root)
    const home = path.join(root, 'h')
    const walnut = path.join(home, '.open-walnut')
    const dir = path.join(home, '.cache/open-walnut')
    const { port } = await boot(home, dir)
    const { call, close } = await link(port)
    expect((await call({ cmd: 'leader.configure', home: walnut, walnutId: WALNUT_ID })).ok).toBe(true)
    const sha256 = 'a'.repeat(64)
    const bundles = String((await call({ cmd: 'jobs.status', home: walnut })).dir ?? path.join(home, '.open-walnut/tmp/plugin-jobs'))
    const on: Record<LeavingDutyId, Record<string, unknown>> = {
      triggers: { config: { version: 1, triggers: [{ id: 't1', name: 'made up', everyMs: 3_600_000, check: { run: 'true' } }] } },
      jobs: { spec: { v: 1, home: walnut, walnutId: WALNUT_ID, jobs: [{ plugin: 'demo', job: 'tick', kind: 'every', everyMs: 86_400_000, bundle: { sha256, file: path.join(bundles, 'bundles', `${sha256}.mjs`) }, config: {}, host: 'here' }] } },
      follower: { spec: { v: 1, home: walnut, walnutId: WALNUT_ID, command: '/bin/sleep', args: ['300'], cwd: root, env: {}, log: path.join(root, 'f.log'), port: 1, settings: {} } },
      bridge: { enabled: true, url: 'ws://127.0.0.1:1', token: 'made-up', hostAlias: 'here' },
    }
    const bases = { dir, state: dir, tmp: path.join(home, '.open-walnut/tmp') }
    for (const [id, duty] of Object.entries(LEAVING_DUTIES) as Array<[LeavingDutyId, (typeof LEAVING_DUTIES)[LeavingDutyId]]>) {
      const file = path.join(bases[duty.kept.base], duty.kept.file(walnutKeyOf(walnut)))
      const kept = () => { try { return duty.kept.on(JSON.parse(fs.readFileSync(file, 'utf8'))) } catch { return false } }
      expect(await call({ home: walnut, ...on[id], cmd: duty.cmd }), id).toMatchObject({ ok: true })
      await expect.poll(kept, { message: `${id}: on in ${file}`, timeout: 10_000 }).toBe(true)
      expect(await call({ ...duty.off(walnut, WALNUT_ID), cmd: duty.cmd }), id).toMatchObject({ ok: true })
      await expect.poll(kept, { message: `${id}: off in ${file}`, timeout: 10_000 }).toBe(false)
    }
    close()
  }, 120_000)

  it('a server that holds its runtimes inside it finds the session program left in the dir of the paired Walnut', async () => {
    const root = fs.realpathSync(fs.mkdtempSync('/tmp/wop-'))
    dirs.push(root)
    const home = path.join(root, 'h')
    const tunnel = path.join(home, '.local/state/open-walnut/primary-daemon')
    const paired = path.join(`${tunnel}.by-device`, 'device-1', 'daemon')
    fs.mkdirSync(paired, { recursive: true, mode: 0o700 })
    const old = await boot(home, tunnel)
    const { said } = await run(home, path.join(home, '.cache/open-walnut'), [IN_SERVER, paired], (out) => {
      const line = /^\{"main".*\}$/m.exec(out)
      return line ? JSON.parse(line[0]) as { main: number; beside: number } : null
    })
    // Asked through either runtime: the old program, and never the other runtime of the same server.
    const links = await Promise.all([link(said.main), link(said.beside)])
    for (const { call } of links) {
      expect((await call({ cmd: 'leader.configure', home: '/made-up/.open-walnut', walnutId: WALNUT_ID })).ok).toBe(true)
      expect(await call({ cmd: 'host.oldPrograms' })).toMatchObject({ checked: true, found: [{ kind: 'program', pid: old.proc.pid, dir: tunnel }] })
    }
    await gone(old.proc)
    for (const { call, close } of links) {
      expect(await call({ cmd: 'host.oldPrograms' })).toMatchObject({ checked: true, found: [] })
      close()
    }
  }, 120_000)
})
