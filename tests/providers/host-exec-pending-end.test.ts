/**
 * A host_exec run still on its way to the spawn when the daemon ends its runs (a forced update, a
 * plain shutdown's resumable runs, a rollback's detached runs) never spawns, and the shutdown's
 * drain (untilEnded) waits for it. Its start is off the event loop since 2026-12-14 (a stall flight
 * record of the server's loop had openSync, writeFileSync and appendFileSync under a run's start),
 * so it sits across up to a dozen awaits before it is in `jobs`; before that change it was in
 * `jobs` in the turn of its call, and endForUpdate, endForRollback and untilEnded walk `jobs`.
 * Each await of the way is held here in turn (the file call under it, made to wait for the test),
 * the end comes while it is held, and the run must be refused (daemon_going) with nothing spawned.
 * The same holds for a plugin script that would start detached.
 *
 * Also here: a run's log appends, so output still queued for it never lands on the note an update
 * writes at its end; and output queued for the log past its bound pauses the run's pipes.
 *
 * MACHINE SAFETY: every path is a temp dir; the spawn is a fake that starts `sh -c 'exit 0'` (or
 * `printf`/`head` of /dev/zero for the log tests) whatever it was asked; no real host is touched.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn as realSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'

/** One file call held until the test lets it go: the first that `match` takes while it is armed. */
const gate = vi.hoisted(() => {
  const g = {
    match: null as null | ((call: string, p: unknown, a: unknown[]) => boolean),
    reached: null as null | (() => void),
    release: Promise.resolve() as Promise<void>,
    /** fs.write calls held while on (the run log's output), let go by letWrites. */
    holdWrites: false,
    writes: [] as Array<() => void>,
    writeSeen: null as null | (() => void),
    /** Arms the gate; resolves once a call it matches is held. `go` lets it (and every later one) through. */
    arm(match: (call: string, p: unknown, a: unknown[]) => boolean): { held: Promise<void>; go: () => void } {
      let go = () => {}
      g.release = new Promise<void>((r) => { go = r })
      const held = new Promise<void>((r) => { g.reached = r })
      g.match = match
      return { held, go }
    },
    /** True when this call is the one to hold (and disarms). */
    take(call: string, p: unknown, a: unknown[]): boolean {
      if (!g.match || !g.match(call, p, a)) return false
      g.match = null
      g.reached?.()
      return true
    },
    letWrites() { g.holdWrites = false; for (const w of g.writes.splice(0)) w() },
  }
  return g
})

function gatedFs<T extends Record<string, unknown>>(real: T, kind: 'fs' | 'promises'): T {
  const out: Record<string, unknown> = { ...real }
  for (const [k, f] of Object.entries(real)) {
    if (typeof f !== 'function' || /^[A-Z]/.test(k) || k.endsWith('Sync')) continue
    const fn = f as (...a: unknown[]) => unknown
    if (kind === 'promises') {
      out[k] = async (...a: unknown[]) => {
        if (gate.take(k, a[0], a)) await gate.release
        return fn.apply(real, a)
      }
    } else if (k === 'write') {
      out[k] = (...a: unknown[]) => {
        if (!gate.holdWrites) return fn.apply(real, a)
        gate.writes.push(() => fn.apply(real, a))
        gate.writeSeen?.()
      }
    } else if (k === 'open' || k === 'realpath') {
      // Node's callback form.
      out[k] = (...a: unknown[]) => {
        if (!gate.take(k, a[0], a)) return fn.apply(real, a)
        void gate.release.then(() => fn.apply(real, a))
      }
    }
  }
  return out as T
}

vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>()
  const promises = gatedFs(real.promises as unknown as Record<string, unknown>, 'promises')
  const wrapped = { ...gatedFs(real as unknown as Record<string, unknown>, 'fs'), promises }
  return { ...wrapped, default: wrapped }
})
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<Record<string, unknown>>()
  const wrapped = gatedFs(real, 'promises')
  return { ...wrapped, default: wrapped }
})

const { createHostExec } = await import('../../src/providers/host-exec-core.js')
type HostExecDeps = Parameters<typeof createHostExec>[0]
const { guardedPath } = await import('../setup/exec-guard.js')

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-pending-end-')))
const home = path.join(root, 'home')
fs.mkdirSync(home, { recursive: true })
const cores: Array<ReturnType<typeof createHostExec>> = []
const groups = new Set<number>()
afterAll(() => {
  gate.match = null
  gate.letWrites()
  for (const c of cores) c.close()
  for (const g of groups) { if (g > 1) { try { process.kill(-g, 'SIGKILL') } catch { /* gone */ } } }
  if (root.includes('walnut-host-exec-pending-end-')) fs.rmSync(root, { recursive: true, force: true })
})

type Line = Record<string, unknown>
const auditOf = (stateDir: string): Line[] => {
  try { return fs.readFileSync(path.join(stateDir, 'host-exec-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) } catch { return [] }
}

let n = 0
/** A fresh daemon's host_exec, its spawns recorded (each starts `sh -c 'exit 0'`, whatever was asked). */
async function fresh(extra: Partial<HostExecDeps> = {}) {
  const at = path.join(root, `d${++n}`)
  const stateDir = path.join(at, 'state')
  const taskDirRoot = path.join(at, 'tasks')
  const spawned: string[][] = []
  const c = createHostExec({
    spawn: ((cmd: string, args: string[], opts: SpawnOptions) => {
      spawned.push([cmd, ...args])
      const child = realSpawn('/bin/sh', ['-c', 'exit 0'], opts)
      if (child.pid) groups.add(child.pid)
      return child
    }) as HostExecDeps['spawn'],
    killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
    shell: '/bin/sh', home, taskDirRoot, stateDir, env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home }, promptProbe: null,
    ...extra,
  })
  cores.push(c)
  // The first look an adopter takes at its start (the audit, the registry) is over.
  await c.list()
  return { c, stateDir, taskDirRoot, spawned }
}

const TASK = 'pending-end-task'
const p = (x: unknown) => (typeof x === 'string' ? x : '')

/** Each await of a run's way to its spawn, by the file call under it (or the Mac's guard looks). */
interface Hold { at: string; mac?: 'clt' | 'stub'; until?: true; match?: (call: string, file: string, place: { stateDir: string; taskDir: string }, a: unknown[]) => boolean }
const HOLDS: Hold[] = [
  { at: 'the cwd\'s realpath', match: (c, f) => c === 'realpath' && f === home },
  { at: 'the cwd\'s stat', match: (c, f) => c === 'stat' && f === home },
  { at: 'the task directory\'s mkdir', match: (c, f, w) => c === 'mkdir' && f === w.taskDir },
  { at: 'the marker\'s read', match: (c, f) => c === 'readFile' && f.endsWith('.walnut-task.json') },
  { at: 'the marker\'s write', match: (c, f) => c === 'writeFile' && f.includes('.walnut-task.json.') },
  { at: 'the marker\'s rename', match: (c, f) => c === 'rename' && f.includes('.walnut-task.json.') },
  { at: 'the Mac\'s Command Line Tools check', mac: 'clt' },
  { at: 'the Mac\'s install-dialog stub look', mac: 'stub' },
  { at: 'the earlier daemons\' audit (recall)', match: (c, f, w) => (c === 'stat' || c === 'open') && f === path.join(w.stateDir, 'host-exec-audit.jsonl') },
  { at: 'the wait_for file\'s look before the run', until: true, match: (c, f, w) => c === 'stat' && f === path.join(w.taskDir, 'ready') },
  { at: 'the log directory\'s mkdir', match: (c, f, w) => c === 'mkdir' && f === path.join(w.taskDir, 'host-exec') },
  { at: 'the run log\'s open', match: (c, f) => c === 'open' && /[\\/]host-exec[\\/][^\\/]+\.log$/.test(f) },
  { at: 'the audit directory\'s mkdir (the start line)', match: (c, f, w) => c === 'mkdir' && f === w.stateDir },
  { at: 'the start line\'s append', match: (c, f, w) => c === 'appendFile' && f === path.join(w.stateDir, 'host-exec-audit.jsonl') },
]

/** The Mac's guard looks, held by the gate as a file call is. */
function macDeps(hold: Hold): Partial<HostExecDeps> {
  if (!hold.mac) return {}
  const held = async <T>(call: string, v: T): Promise<T> => { if (gate.take(call, null, [])) await gate.release; return v }
  return {
    // A git first on the PATH outside /usr/bin: no install dialog's stub, the run goes on.
    platform: 'darwin', runPath: () => '/opt/own-tools/bin:/usr/bin:/bin',
    cltInstalled: () => (hold.mac === 'clt' ? held('cltInstalled', true) : Promise.resolve(false)),
    cltFs: { exists: () => held('cltExists', true), readlink: () => null },
  }
}

const ENDS = [
  { name: 'a forced update', kind: {}, end: (c: Awaited<ReturnType<typeof fresh>>['c']) => c.endForUpdate('the Walnut server on this host is being replaced by an update') },
  { name: 'a plain shutdown (its resumable runs)', kind: { resumable: true }, end: (c: Awaited<ReturnType<typeof fresh>>['c']) => c.endForUpdate('resumable runs end with this daemon', 'resumable') },
  { name: 'a rollback (its detached runs)', kind: { detach: true, endGroup: true, background: true }, end: (c: Awaited<ReturnType<typeof fresh>>['c']) => c.endForRollback() },
] as const

describe('a run still pending when the daemon ends its runs', () => {
  for (const e of ENDS) {
    describe(e.name, () => {
      for (const hold of HOLDS) {
        it(`never spawns when held at ${hold.at}, and the drain waits for it`, async () => {
          const d = await fresh(macDeps(hold))
          const taskDir = path.join(d.taskDirRoot, TASK)
          const place = { stateDir: d.stateDir, taskDir }
          const g = gate.arm(hold.mac
            ? (call) => call === (hold.mac === 'clt' ? 'cltInstalled' : 'cltExists')
            : (call, file, a) => hold.match!(call, p(file), place, a))
          const command = hold.mac ? 'git --version' : 'echo never'
          const run = d.c.run({ jobId: `hx-pend-${n}`, taskId: TASK, command, cwd: home, ...e.kind, ...(hold.until ? { until: { file: '$WALNUT_TASK_DIR/ready' }, background: true } : {}) })
            .then(() => null, (err: Error & { code?: string }) => err)
          await g.held
          // Pending: counted, not spawned.
          expect(d.c.running()).toBe(1)
          expect(d.spawned).toEqual([])
          e.end(d.c)
          let drained = false
          const drain = d.c.untilEnded(60_000).then(() => { drained = true })
          // The drain waits for the run still on its way (a macrotask later it has not resolved).
          await new Promise((r) => setTimeout(r, 0))
          expect(drained).toBe(false)
          g.go()
          const err = await run
          await drain
          expect(err?.code, `the run's answer when held at ${hold.at}`).toBe('daemon_going')
          expect(d.spawned).toEqual([])
          expect(d.c.running()).toBe(0)
          // A start line it wrote is followed by an end line saying nothing ran.
          const mine = auditOf(d.stateDir).filter((l) => l.jobId === `hx-pend-${n}`)
          expect(mine.map((l) => l.event)).toEqual(mine.length ? ['start', 'end'] : [])
          if (mine.length) expect(mine[1].error).toMatch(/nothing ran/)
        })
      }
    })
  }

  it('a run of another kind than the end names still starts (a plain shutdown leaves a run that holds an update)', async () => {
    const d = await fresh()
    const g = gate.arm((call, file) => call === 'appendFile' && p(file).endsWith('host-exec-audit.jsonl'))
    const run = d.c.run({ jobId: 'hx-pend-other', taskId: TASK, command: 'echo runs', cwd: home })
    await g.held
    d.c.endForUpdate('resumable runs end with this daemon', 'resumable')
    g.go()
    const r = await run
    expect(r.exitCode).toBe(0)
    expect(d.spawned).toHaveLength(1)
  })
})

describe('a plugin script still pending when the daemon ends its runs', () => {
  for (const end of ['a forced update (stopAll)', 'a rollback'] as const) {
    for (const at of ['realpath', 'stat'] as const) {
      it(`a detached one held at the cwd's ${at} never starts at ${end}`, async () => {
        const d = await fresh()
        const g = gate.arm((call, file) => call === at && file === home)
        const script = d.c.script({ script: 'echo never', scriptId: `hs-pend-${at}-${end.length}`, detach: true, cwd: home })
          .then(() => null, (err: Error & { code?: string }) => err)
        await g.held
        const counted = end === 'a rollback' ? d.c.endForRollback() : d.c.endForUpdate('the Walnut server on this host is being replaced by an update')
        expect(counted).toBe(1)
        g.go()
        const err = await script
        expect(err?.code).toBe('daemon_going')
        expect(d.spawned).toEqual([])
      })
    }
  }
})

describe('a run\'s log', () => {
  it('keeps the note an update writes at its end when the run\'s output is still queued for it', async () => {
    const d = await fresh({
      spawn: ((cmd: string, args: string[], opts: SpawnOptions): ChildProcess => {
        const child = realSpawn('/bin/sh', ['-c', 'printf "queued output\\n"; sleep 30'], opts)
        if (child.pid) groups.add(child.pid)
        return child
      }) as HostExecDeps['spawn'],
    })
    gate.holdWrites = true
    const seen = new Promise<void>((r) => { gate.writeSeen = r })
    const r = await d.c.run({ jobId: 'hx-pend-note', taskId: TASK, command: 'printf queued', cwd: home, background: true })
    await seen
    gate.writeSeen = null
    expect(d.c.endForUpdate('NOTE: ended by an update')).toBe(1)
    gate.letWrites()
    await d.c.untilEnded(60_000)
    const log = fs.readFileSync(r.logFile, 'utf8')
    expect(log).toContain('queued output\n')
    expect(log).toContain('[walnut] NOTE: ended by an update\n')
  })

  it('pauses the run\'s pipes while its output queued for the log is past the bound', async () => {
    const d = await fresh({
      spawn: ((cmd: string, args: string[], opts: SpawnOptions): ChildProcess => {
        const child = realSpawn('/bin/sh', ['-c', 'head -c 8000000 /dev/zero'], opts)
        if (child.pid) groups.add(child.pid)
        return child
      }) as HostExecDeps['spawn'],
    })
    gate.holdWrites = true
    const r = await d.c.run({ jobId: 'hx-pend-bound', taskId: TASK, command: 'head', cwd: home, background: true })
    const bytes = async () => (await d.c.list()).jobs.find((j) => j.jobId === r.jobId)!.outputBytes
    // Past the bound the pipes pause in the same read that went over it: no read comes after, so
    // the count is the bound and that one read (Bun reads 256 KiB at most), however long one looks,
    // and the child waits on its full pipe (it cannot have printed its 8 MB and exited).
    await vi.waitFor(async () => expect(await bytes()).toBeGreaterThan(1024 * 1024), { timeout: 60_000, interval: 20 })
    const view = (await d.c.list()).jobs.find((j) => j.jobId === r.jobId)!
    expect(view.outputBytes).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(view.shellExited).toBeUndefined()
    gate.letWrites()
    const done = await d.c.read({ jobId: r.jobId, wait: 60_000 })
    expect(done.running).toBe(false)
    expect(fs.statSync(r.logFile).size).toBe(8_000_000)
  })
})
