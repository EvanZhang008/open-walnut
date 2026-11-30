/**
 * The daemon's clock for this machine's standby watch (src/providers/daemon-standby-watch.ts): with an injected spawn,
 * process table, signal and clock, over real files in a temp dir. Nothing real is started or signalled here; the
 * real runtime's wiring is tests/providers/daemon-standby-watch-runtime.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonStandbyWatch, HOME_SERVER_LOCK, STANDBY_FOLDER_NAMES, type DaemonStandbyWatchDeps } from '../../src/providers/daemon-standby-watch.js'
import { HANDED_OVER_STANDBY_FILE, handedOverStandbyDir, machineStateDir, standbyWatchFiles } from '../../src/providers/standby-watch-files.js'
import { instanceLockFileOf } from '../../src/core/instance-lock.js'
import { heldServerAt } from '../../src/providers/host-server-core.js'
import { switchFolder, TAKEOVER_ID_PREFIX, targetStateName, writeSwitchFile } from '../../src/core/leader/switch/ticket.js'
import { copyHomeOf } from '../../src/core/leader/switch/takeover.js'
import { switchPointerFile } from '../../src/core/leader/switch/service-start-hook.js'
import { standbyServerFile } from '../../src/core/leader/switch/machine-id.js'
import { targetPaths } from '../../src/core/standby/target-files.js'
import { guardedPath } from '../setup/exec-guard-core.js'

class FakeChild extends EventEmitter {
  constructor(public pid: number | undefined) { super() }
  unref(): void { /* nothing */ }
}

let root = ''
let machineDir = ''
let bin = ''
let standby = ''
let now = 0
let nextPid = 5000
let children: FakeChild[] = []
let spawned: Array<{ command: string; args: string[]; env: Record<string, string>; detached: boolean }> = []
/** pid → start time of the processes that exist. */
let procs = new Map<number, string>()
/** pids that exist but whose start time does not read. */
let unreadable = new Set<number>()
let signals: Array<{ pid: number; signal: string }> = []
let timers: Array<{ id: number; ms: number }> = []
let nextTimer = 1
let logs: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = []

const env = (): Record<string, string> => ({ HOME: path.join(root, 'home'), WALNUT_MACHINE_ID_FILE: path.join(machineDir, 'machine-id'), PATH: guardedPath([bin], ''), BUN_BE_BUN: '1' })

function deps(over: Partial<DaemonStandbyWatchDeps> = {}): DaemonStandbyWatchDeps {
  return {
    fsp: fs.promises,
    env: env(),
    cwd: root,
    spawn: (command, args, opts) => {
      const child = new FakeChild(nextPid++)
      procs.set(child.pid!, `st-${child.pid}`)
      children.push(child)
      spawned.push({ command, args, env: opts.env, detached: opts.detached })
      return child
    },
    startTimeOf: async (pid) => (unreadable.has(pid) ? null : procs.get(pid) ?? null),
    exists: (pid) => procs.has(pid),
    killGroup: (pid, signal) => { signals.push({ pid, signal }) },
    now: () => now,
    setTimer: (_fn, ms) => { const id = nextTimer++; timers.push({ id, ms }); return id },
    clearTimer: (t) => { timers = timers.filter((x) => x.id !== t) },
    logMsg: (level, msg, data) => { logs.push({ level, msg, data }) },
    ...over,
  }
}

const files = () => standbyWatchFiles(env())
function pointTo(dir: string): void {
  fs.mkdirSync(machineDir, { recursive: true })
  fs.writeFileSync(files().pointer, JSON.stringify({ v: 1, standbyDir: dir, at: new Date().toISOString() }))
}
function standbyWithCopy(name = 'standby'): string {
  const dir = path.join(root, name)
  fs.mkdirSync(path.join(dir, 'copy'), { recursive: true })
  return dir
}
function exit(child: FakeChild, code: number | null, signal: string | null = null): void {
  procs.delete(child.pid!)
  child.emit('exit', code, signal)
}
function takeoverState(dir: string, step: string, id = `${TAKEOVER_ID_PREFIX}20261129T000000-abcdef`, at = '2026-11-29T10:00:00.000Z'): void {
  // The switch's own writer, so the names this clock reads are the ones the switch writes.
  writeSwitchFile(dir, targetStateName(id), { id, step, takeover: { record: 7, from: 'mac', by: 'watch' }, handover: 7, log: [{ step, at }] })
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'standby-watch-'))
  machineDir = path.join(root, 'machine')
  bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'walnut'), '#!/bin/sh\n', { mode: 0o755 })
  standby = standbyWithCopy()
  now = 1_000_000
  nextPid = 5000
  children = []
  spawned = []
  procs = new Map()
  unreadable = new Set()
  signals = []
  timers = []
  nextTimer = 1
  logs = []
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('the standby watch clock', () => {
  it('starts `walnut leader watch` once, with the daemon env less BUN_BE_BUN, and records it by pid and start time', async () => {
    pointTo(standby)
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    await w.lookNow()
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.command).toBe(path.join(bin, 'walnut'))
    expect(spawned[0]!.args).toEqual(['leader', 'watch', '--standby-dir', standby])
    expect(spawned[0]!.detached).toBe(true)
    expect(spawned[0]!.env.WALNUT_MACHINE_ID_FILE).toBe(env().WALNUT_MACHINE_ID_FILE)
    expect(spawned[0]!.env.HOME).toBe(env().HOME)
    expect('BUN_BE_BUN' in spawned[0]!.env).toBe(false)
    // It waits for a copy that does not name this machine yet, never ending at once (runLeaderWatch).
    expect(spawned[0]!.env.WALNUT_LEADER_WATCH_WAITS).toBe('1')
    expect(w.status()).toMatchObject({ state: 'running', pid: 5000, standbyDir: standby })
    // The uninstall's reader (stopRecordedServer) reads the same pid file.
    expect(heldServerAt(fs, files().pid)).toEqual({ pid: 5000, startTime: 'st-5000' })
    expect(fs.statSync(files().pid).mode & 0o777).toBe(0o600)
    expect(fs.statSync(files().log).mode & 0o777).toBe(0o600)
    expect(fs.existsSync(files().claim)).toBe(false)
    expect(signals).toEqual([])
  })

  it('starts nothing without a pointer, with a pointer that does not read, a missing folder, a folder with no copy, or a takeover there done', async () => {
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    expect(w.status()).toMatchObject({ state: 'off', why: expect.stringMatching(/no standby pointer/) })
    // The usual case (a leader, a machine that receives nothing) says nothing in the log.
    expect(logs).toEqual([])
    fs.mkdirSync(machineDir, { recursive: true })
    fs.writeFileSync(files().pointer, '{"v":1,"standbyDir":"relative/dir","at":"x"}')
    await w.lookNow()
    expect(w.status().why).toMatch(/does not read/)
    pointTo(path.join(root, 'gone'))
    await w.lookNow()
    expect(w.status().why).toMatch(/does not exist/)
    const bare = path.join(root, 'bare')
    fs.mkdirSync(bare)
    pointTo(bare)
    await w.lookNow()
    expect(w.status().why).toMatch(/holds no copy/)
    pointTo(standby)
    takeoverState(standby, 'done')
    await w.lookNow()
    expect(w.status().why).toMatch(/made this machine the leader/)
    expect(spawned).toEqual([])
  })

  it('a takeover under way or rolled back is no reason to stop watching', async () => {
    pointTo(standby)
    takeoverState(standby, 'rolled-back', `${TAKEOVER_ID_PREFIX}a`)
    takeoverState(standby, 'promote', `${TAKEOVER_ID_PREFIX}b`)
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    expect(spawned).toHaveLength(1)
  })

  it('starts it again after an exit, 5 s doubling to 5 min, and a run of 10 min starts the count again', async () => {
    pointTo(standby)
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    const delays: number[] = []
    for (let i = 0; i < 8; i++) {
      exit(children[children.length - 1]!, 1)
      const st = w.status()
      expect(st.state).toBe('retrying')
      delays.push(st.nextStartAt! - now)
      now = st.nextStartAt! - 1
      await w.lookNow()
      expect(spawned).toHaveLength(i + 1)
      now += 1
      await w.lookNow()
      expect(spawned).toHaveLength(i + 2)
    }
    expect(delays).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000])
    // The same end again and again (a watch whose config is off exits at once) is said once in the daemon's log.
    expect(logs.filter((l) => /the watch ended/.test(l.msg))).toHaveLength(1)
    // A dead child's pid file is gone with it, and the new one names the new child.
    expect(heldServerAt(fs, files().pid).pid).toBe(children[children.length - 1]!.pid)
    now += 10 * 60_000
    exit(children[children.length - 1]!, 1)
    expect(w.status().nextStartAt! - now).toBe(5_000)
  })

  it('a child gone without its exit event (an adopted one) is seen at the next look and started again', async () => {
    pointTo(standby)
    await createDaemonStandbyWatch(deps()).lookNow()
    const w2 = createDaemonStandbyWatch(deps())
    await w2.lookNow()
    expect(w2.status()).toMatchObject({ state: 'running', adopted: true, pid: 5000 })
    procs.delete(5000)
    await w2.lookNow()
    expect(w2.status().state).toBe('retrying')
    now += 5_000
    await w2.lookNow()
    expect(spawned).toHaveLength(2)
    expect(w2.status()).toMatchObject({ state: 'running', pid: 5001 })
  })

  it('a clock started again adopts the watch still running instead of starting a second, and never adopts a reused pid', async () => {
    pointTo(standby)
    const w1 = createDaemonStandbyWatch(deps())
    await w1.lookNow()
    // w1's runtime died without its stop: the child runs on.
    const w2 = createDaemonStandbyWatch(deps())
    await w2.lookNow()
    expect(spawned).toHaveLength(1)
    expect(w2.status()).toMatchObject({ state: 'running', adopted: true, pid: 5000 })
    // A pid whose start time differs is another process now: started anew, never signalled.
    procs.set(5000, 'someone-else')
    const w3 = createDaemonStandbyWatch(deps())
    await w3.lookNow()
    expect(spawned).toHaveLength(2)
    expect(w3.status()).toMatchObject({ state: 'running', pid: 5001 })
    expect(signals).toEqual([])
  })

  it('a live pid whose start time does not read is adopted, never started beside', async () => {
    pointTo(standby)
    await createDaemonStandbyWatch(deps()).lookNow()
    unreadable.add(5000)
    const w2 = createDaemonStandbyWatch(deps())
    await w2.lookNow()
    expect(spawned).toHaveLength(1)
    expect(w2.status()).toMatchObject({ state: 'running', adopted: true })
  })

  it('never two watches: two clocks of one machine looking at once start one between them', async () => {
    pointTo(standby)
    const a = createDaemonStandbyWatch(deps())
    const b = createDaemonStandbyWatch(deps())
    await Promise.all([a.lookNow(), b.lookNow()])
    await Promise.all([a.lookNow(), b.lookNow()])
    expect(spawned).toHaveLength(1)
    expect([a.status().state, b.status().state]).toEqual(['running', 'running'])
  })

  it('a start claim held by another runtime starts nothing; a stale one is removed and the next look starts', async () => {
    pointTo(standby)
    fs.mkdirSync(machineDir, { recursive: true })
    fs.writeFileSync(files().claim, '{}')
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    expect(spawned).toEqual([])
    const old = new Date(Date.now() - 2 * 60_000)
    fs.utimesSync(files().claim, old, old)
    await w.lookNow()
    expect(spawned).toEqual([])
    expect(fs.existsSync(files().claim)).toBe(false)
    await w.lookNow()
    expect(spawned).toHaveLength(1)
  })

  it('ends with the runtime\'s stop: its own child, an adopted one only while its start time matches, and leaves no clock', async () => {
    pointTo(standby)
    const w = createDaemonStandbyWatch(deps())
    w.start()
    expect(timers).toHaveLength(1)
    await w.lookNow()
    expect(timers).toHaveLength(1)
    await w.stop()
    expect(signals).toEqual([{ pid: 5000, signal: 'SIGTERM' }])
    expect(timers).toEqual([])
    // Stopped, it looks no more and starts nothing.
    exit(children[0]!, null, 'SIGTERM')
    await w.lookNow()
    expect(spawned).toHaveLength(1)
    expect(timers).toEqual([])

    signals = []
    await createDaemonStandbyWatch(deps()).lookNow()
    const adopter = createDaemonStandbyWatch(deps())
    await adopter.lookNow()
    expect(adopter.status()).toMatchObject({ adopted: true, pid: 5001 })
    procs.set(5001, 'reused')
    await adopter.stop()
    expect(signals).toEqual([])
  })

  it('a child that runs once it is no longer wanted is ended, and one for the folder the pointer names now starts', async () => {
    pointTo(standby)
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    const other = standbyWithCopy('standby-2')
    pointTo(other)
    await w.lookNow()
    expect(signals).toEqual([{ pid: 5000, signal: 'SIGTERM' }])
    await w.lookNow()
    expect(signals).toHaveLength(1)
    exit(children[0]!, null, 'SIGTERM')
    expect(w.status().state).toBe('off')
    await w.lookNow()
    expect(spawned.map((s) => s.args[3])).toEqual([standby, other])
  })

  it('a watch a runtime that died left running is ended once nothing is wanted (its pointer removed), never a pid whose start time differs or does not read', async () => {
    pointTo(standby)
    // w1's runtime died without its stop: the child runs on, named in the pid file.
    await createDaemonStandbyWatch(deps()).lookNow()
    // The leader turned the experiment off: the receive removed the pointer before any runtime looked again.
    fs.rmSync(files().pointer)
    const w2 = createDaemonStandbyWatch(deps())
    await w2.lookNow()
    expect(signals).toEqual([{ pid: 5000, signal: 'SIGTERM' }])
    expect(logs.some((l) => l.msg === 'standby watch: ending a watch left running, no longer wanted')).toBe(true)
    // Signalled once; its end is seen at the next look, the pid file goes, and nothing starts.
    await w2.lookNow()
    expect(signals).toHaveLength(1)
    procs.delete(5000)
    await w2.lookNow()
    expect(fs.existsSync(files().pid)).toBe(false)
    expect(w2.status().state).toBe('off')
    expect(spawned).toHaveLength(1)
    // A pid file whose pid is another process now, or one whose start time does not read: never signalled.
    for (const [pid, how] of [[6000, 'other'], [6001, 'unreadable']] as const) {
      procs.set(pid, how === 'other' ? 'someone-else' : `st-${pid}`)
      if (how === 'unreadable') unreadable.add(pid)
      fs.writeFileSync(files().pid, JSON.stringify({ pid, startTime: `st-${pid}`, standbyDir: standby }))
      await createDaemonStandbyWatch(deps()).lookNow()
    }
    expect(signals).toHaveLength(1)
  })

  it('once a takeover it began made this machine the leader, the watch that ended is never started again', async () => {
    pointTo(standby)
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    takeoverState(standby, 'done')
    // runLeaderWatch ends by itself: "takeover ... is done: this machine leads".
    exit(children[0]!, 0)
    now += 60 * 60_000
    await w.lookNow()
    await w.lookNow()
    expect(spawned).toHaveLength(1)
    expect(w.status()).toMatchObject({ state: 'off', why: expect.stringMatching(/made this machine the leader/), restarts: 0 })
  })

  it('a done takeover older than the copy\'s current batch (the lead was switched back, a leader sends here again) is no reason', async () => {
    pointTo(standby)
    takeoverState(standby, 'done', undefined, '2026-11-29T10:00:00.000Z')
    fs.writeFileSync(path.join(standby, STANDBY_FOLDER_NAMES.stateFile), JSON.stringify({ current: { batch: 3, committedAt: '2026-11-29T09:00:00.000Z' } }))
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    expect(spawned).toHaveLength(0)
    fs.writeFileSync(path.join(standby, STANDBY_FOLDER_NAMES.stateFile), JSON.stringify({ current: { batch: 9, committedAt: '2026-11-30T09:00:00.000Z' } }))
    await w.lookNow()
    expect(spawned).toHaveLength(1)
  })

  it('a newer copy while the server the takeover started still runs on its home (a late batch of the old leader) is no switch back: no watch beside the leader', async () => {
    pointTo(standby)
    const id = `${TAKEOVER_ID_PREFIX}20261129T000000-fedcba`
    const leaderHome = path.join(root, 'leader-home')
    fs.mkdirSync(leaderHome)
    writeSwitchFile(standby, targetStateName(id), { id, step: 'done', targetHome: leaderHome, takeover: { record: 7, from: 'mac', by: 'watch' }, handover: 7, log: [{ step: 'done', at: '2026-11-29T10:00:00.000Z' }] })
    fs.writeFileSync(path.join(standby, STANDBY_FOLDER_NAMES.stateFile), JSON.stringify({ current: { batch: 9, committedAt: '2026-11-29T10:01:00.000Z' } }))
    // That home's server, as its instance lock names it.
    fs.writeFileSync(path.join(leaderHome, HOME_SERVER_LOCK), JSON.stringify({ pid: 4555, port: 3456 }))
    procs.set(4555, 'st-server')
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    expect(spawned).toHaveLength(0)
    expect(w.status()).toMatchObject({ state: 'off', why: expect.stringMatching(/made this machine the leader/) })
    // That server ended (the lead went back, and nothing serves that home here): the newer copy is watched.
    procs.delete(4555)
    await w.lookNow()
    expect(spawned).toHaveLength(1)
  })

  it('a machine whose handed-over home\'s standby runs (its own watch) gets no second one; a stale standby file is no reason', async () => {
    pointTo(standby)
    // The leader switch's own path for that standby's pid file.
    const file = standbyServerFile(path.join(root, 'old-home'), env())
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ pid: 4321, port: 3456, home: path.join(root, 'old-home') }))
    procs.set(4321, 'st-standby')
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    expect(spawned).toEqual([])
    expect(w.status().why).toMatch(/standby of a handed-over home runs here \(pid 4321\)/)
    procs.delete(4321)
    await w.lookNow()
    expect(spawned).toHaveLength(1)
    // One that starts while the watch runs ends it.
    procs.set(4321, 'st-standby')
    await w.lookNow()
    expect(signals).toEqual([{ pid: 5000, signal: 'SIGTERM' }])
  })

  it('finds the walnut on the PATH past the gateway shim, and starts nothing without one', async () => {
    pointTo(standby)
    const shim = path.join(root, 'shim')
    fs.mkdirSync(shim)
    fs.writeFileSync(path.join(shim, 'walnut'), '#!/bin/sh\n', { mode: 0o755 })
    const none = path.join(root, 'none')
    fs.mkdirSync(none)
    fs.writeFileSync(path.join(none, 'walnut'), 'not executable', { mode: 0o644 })
    const w = createDaemonStandbyWatch(deps({ env: { ...env(), PATH: guardedPath([shim, none, bin], '') }, notTheCli: [shim] }))
    await w.lookNow()
    expect(spawned[0]!.command).toBe(path.join(bin, 'walnut'))

    const lone = createDaemonStandbyWatch(deps({ env: { ...env(), PATH: guardedPath([shim, none], '') }, notTheCli: [shim] }))
    fs.rmSync(files().pid)
    await lone.lookNow()
    expect(spawned).toHaveLength(1)
    expect(lone.status()).toMatchObject({ state: 'retrying', why: expect.stringMatching(/no walnut program/) })
  })

  it('a child whose start time does not read is ended at once and leaves no pid file', async () => {
    pointTo(standby)
    const w = createDaemonStandbyWatch(deps({ startTimeOf: async () => null }))
    await w.lookNow()
    expect(signals).toEqual([{ pid: 5000, signal: 'SIGTERM' }])
    expect(fs.existsSync(files().pid)).toBe(false)
    exit(children[0]!, null, 'SIGTERM')
    expect(w.status().state).toBe('retrying')
  })

  it('a start that fails (no pid, the error event) backs off', async () => {
    pointTo(standby)
    let emitted!: () => void
    const errored = new Promise<void>((r) => { emitted = r })
    const w = createDaemonStandbyWatch(deps({
      spawn: () => { const c = new FakeChild(undefined); queueMicrotask(() => { c.emit('error', new Error('spawn ENOENT')); emitted() }); return c },
    }))
    await w.lookNow()
    await errored
    expect(w.status()).toMatchObject({ state: 'retrying', why: expect.stringMatching(/ENOENT/) })
    expect(signals).toEqual([])
  })

  it('caps its log: an old one is set aside at a start, a growing one is copied aside and emptied in place', async () => {
    pointTo(standby)
    fs.mkdirSync(machineDir, { recursive: true })
    fs.writeFileSync(files().log, 'x'.repeat(64))
    const w = createDaemonStandbyWatch(deps({ maxLogBytes: 32 }))
    await w.lookNow()
    expect(fs.readFileSync(`${files().log}.1`, 'utf8')).toBe('x'.repeat(64))
    expect(fs.statSync(files().log).size).toBe(0)
    fs.appendFileSync(files().log, 'y'.repeat(40))
    await w.lookNow()
    expect(fs.readFileSync(`${files().log}.1`, 'utf8')).toBe('y'.repeat(40))
    expect(fs.statSync(files().log).size).toBe(0)
  })

  it('never signals a pid <= 1, whatever the pid file says', async () => {
    pointTo(standby)
    fs.mkdirSync(machineDir, { recursive: true })
    fs.writeFileSync(files().pid, JSON.stringify({ pid: 1, startTime: 'st-1' }))
    procs.set(1, 'st-1')
    const w = createDaemonStandbyWatch(deps())
    await w.lookNow()
    // Not adopted (a pid <= 1 is never a watch): a new one runs, and the stop signals only it.
    expect(w.status()).toMatchObject({ state: 'running', pid: 5000 })
    await w.stop()
    expect(signals).toEqual([{ pid: 5000, signal: 'SIGTERM' }])
  })
})

describe('the names it reads are the ones the leader switch writes', () => {
  it('the standby folder\'s copy, switch folder, takeover ids and target states', () => {
    expect(copyHomeOf('/s')).toBe(path.join('/s', STANDBY_FOLDER_NAMES.copy))
    expect(switchFolder('/s')).toBe(path.join('/s', STANDBY_FOLDER_NAMES.switchFolder))
    expect(TAKEOVER_ID_PREFIX).toBe(STANDBY_FOLDER_NAMES.takeoverPrefix)
    expect(targetStateName('x')).toBe(`x${STANDBY_FOLDER_NAMES.stateSuffix}`)
    expect(targetPaths('/s').state).toBe(path.join('/s', STANDBY_FOLDER_NAMES.stateFile))
    expect(instanceLockFileOf('/h')).toBe(path.join('/h', HOME_SERVER_LOCK))
  })

  it('its files sit beside the machine id, as the leader switch\'s pointer does, one set per WALNUT_MACHINE_ID_FILE', () => {
    const a = { WALNUT_MACHINE_ID_FILE: '/m/a/machine-id', HOME: '/home/u' }
    expect(standbyWatchFiles(a).pointer).toBe('/m/a/standby-watch.json')
    expect(path.dirname(switchPointerFile(a))).toBe(machineStateDir(a))
    const b = { HOME: '/home/u' }
    expect(standbyWatchFiles(b).pid).toBe('/home/u/.local/state/open-walnut/standby-watch.pid')
    expect(switchPointerFile(b)).toBe('/home/u/.local/state/open-walnut/leader-switch-pointer.json')
    // A handed-over home's standby pid file, as the switch names it, is the one the clock looks for.
    const standbyFile = standbyServerFile('/data/home', a)
    expect(path.dirname(standbyFile)).toBe(handedOverStandbyDir(a))
    expect(path.basename(standbyFile)).toMatch(HANDED_OVER_STANDBY_FILE)
  })
})
