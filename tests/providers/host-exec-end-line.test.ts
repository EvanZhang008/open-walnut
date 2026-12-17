/**
 * A host_exec run reads ended only once its end line is in the audit
 * (src/providers/host-exec-core.ts endJob).
 *
 * 2026-12-16: the run read ended first (`endedAt`) and its end line was appended to the audit
 * after, off the event loop. A second process manager that read the audit in between found a start
 * line with no end line, which reads as a run that ended with its process manager (`daemonEnded`,
 * host-exec-recall.ts), not as it ended (its exit code, its deadline, a host_exec_stop): two
 * answers for one run. tests/providers/host-exec-recall.test.ts "answers a run that hit its
 * deadline, and one host_exec_stop ended, field for field too" was red now and then, and is red on
 * that code once the end line is appended 400 ms late.
 *
 * The class: every way a run a process manager follows comes to its end. For each, the end line's
 * append is held here (the audit's appendFile waits on a gate the test opens: no clock), and until
 * the gate opens the process manager that runs the job answers it as still running, everywhere it
 * answers (a read, the list, the counts), so no second process manager can read from the audit an
 * end that differs from one already answered. Once it answers ended, a second core on the same
 * state dir reads the same run, field for field. (In one process the second core takes the first
 * for a process manager that is gone, so before the line is there it can only read `daemonEnded`:
 * what is held is that the first has not answered an end by then.)
 *
 * The same holds for why a detached run was stopped (host-exec-core.ts stop). 2026-12-17: a
 * host_exec_stop was answered `killed: true` and the run signalled while its `stopping` line was
 * only asked of the audit; a process manager killed before the append left a run the next one
 * read as ended by a signal nobody asked for (`killed: false`). Found by
 * tests/providers/host-exec-kill-fuzz.test.ts. Here the `stopping` line's append is held the same
 * way: until it is on disk no signal is sent and no answer says the stop.
 *
 * The ratchet at the end holds the shape: one function makes a run read ended, after its line, and
 * one function stops a run, after its `stopping` line when the run is detached.
 *
 * MACHINE SAFETY: every path is a temp dir; the commands are sh builtins and sleep; every signal
 * goes to a process group this file started (pid > 1).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { createHostExec, type HostExecDeps } from '../../src/providers/host-exec-core.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-end-line-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const TASK = 'end-line-task-1'
fs.mkdirSync(home, { recursive: true })
const cores: Array<ReturnType<typeof createHostExec>> = []
const groups = new Set<number>()

afterEach(() => { vi.restoreAllMocks() })
afterAll(() => {
  for (const c of cores) c.close()
  for (const g of groups) { if (g > 1) { try { process.kill(-g, 'SIGKILL') } catch { /* gone */ } } }
  if (root.includes('walnut-host-exec-end-line-')) fs.rmSync(root, { recursive: true, force: true })
})

type Core = ReturnType<typeof createHostExec>
function core(stateDir: string, extra: Partial<HostExecDeps> = {}): Core {
  const c = createHostExec({
    spawn: (cmd, args, opts) => { const child = spawn(cmd, args, opts); if (child.pid) groups.add(child.pid); return child },
    killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
    shell: '/bin/sh', home, taskDirRoot, stateDir, env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home }, promptProbe: null, ...extra,
  })
  cores.push(c)
  return c
}

type Line = Record<string, unknown>
const auditOf = (stateDir: string): Line[] => {
  try { return fs.readFileSync(path.join(stateDir, 'host-exec-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) } catch { return [] }
}
const endLines = (stateDir: string, jobId: string): Line[] => auditOf(stateDir).filter((l) => l.jobId === jobId && l.event === 'end')
const stoppingLines = (stateDir: string, jobId: string): Line[] => auditOf(stateDir).filter((l) => l.jobId === jobId && l.event === 'stopping')

/**
 * Takes the append of every line of one event (`end`, `stopping`) of the audit in `stateDir`:
 * `asked(jobId)` resolves once that run's line is in the append's hands (decided, not on disk),
 * and `then` says what the append does with it: wait for `open()`, fail, or never come back.
 */
function lineAppends(stateDir: string, event: 'end' | 'stopping', then: 'held' | 'fails' | 'hangs') {
  const file = path.join(stateDir, 'host-exec-audit.jsonl')
  const append = fsp.appendFile.bind(fsp) as (...a: unknown[]) => Promise<void>
  let open: () => void = () => {}
  const gate = new Promise<void>((r) => { open = r })
  const seen = new Map<string, { at: Promise<void>; tell: () => void }>()
  const of = (jobId: string) => {
    let s = seen.get(jobId)
    if (!s) { let tell = () => {}; const at = new Promise<void>((r) => { tell = r }); s = { at, tell }; seen.set(jobId, s) }
    return s
  }
  vi.spyOn(fsp, 'appendFile').mockImplementation((async (...a: unknown[]) => {
    let line: Line | null = null
    try { line = a[0] === file ? JSON.parse(String(a[1])) as Line : null } catch { /* not a line */ }
    if (line?.event === event && typeof line.jobId === 'string') {
      of(line.jobId).tell()
      if (then === 'fails') throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
      if (then === 'hangs') return new Promise<void>(() => {})
      await gate
    }
    return append(...a)
  }) as typeof fsp.appendFile)
  return { asked: (jobId: string) => of(jobId).at, open: () => open() }
}
const endLineAppends = (stateDir: string, then: 'held' | 'fails' | 'hangs') => lineAppends(stateDir, 'end', then)

/**
 * A core whose signals are written down as they are sent, each with what was on disk of the run's
 * stop at that moment (its `stopping` lines in the audit, its registry entry's reason), and whose
 * detached wrappers are known by their pid.
 */
function watchedCore(stateDir: string, jobId: string, extra: Partial<HostExecDeps> = {}) {
  const wrappers: ChildProcess[] = []
  const signals: Array<{ pid: number; signal: NodeJS.Signals | 0; lines: unknown[]; entry: string | null }> = []
  const entryReason = (): string | null => {
    try { return /^stopping=(.*)$/m.exec(fs.readFileSync(path.join(stateDir, 'detached', `host-exec-${jobId}.run`), 'utf8'))?.[1] ?? null } catch { return null }
  }
  const c = core(stateDir, {
    spawn: (cmd, args, opts) => {
      const child = spawn(cmd, args, opts)
      if (child.pid) groups.add(child.pid)
      if (args.includes('walnut-detached')) wrappers.push(child)
      return child
    },
    killGroup: (pid, signal) => {
      if (signal !== 0) signals.push({ pid, signal, lines: stoppingLines(stateDir, jobId).map((l) => l.why), entry: entryReason() })
      if (pid > 1) process.kill(-pid, signal)
    },
    ...extra,
  })
  return { core: c, wrappers, signals }
}
const DETACHED = { command: 'echo started; sleep 30', detach: true, endGroup: true, background: true }

const KINDS: Array<{ name: string; id: string; req: Record<string, unknown>; end?: (c: Core, jobId: string) => unknown; reads: Record<string, unknown> }> = [
  { name: 'exits by itself', id: 'hx-end-exit-01', req: { command: 'echo done; exit 3' }, reads: { exitCode: 3, timedOut: false, killed: false } },
  { name: 'hits its deadline', id: 'hx-end-deadline-01', req: { command: 'echo started; sleep 30', timeoutMs: 300 }, reads: { timedOut: true, killed: false } },
  { name: 'is stopped by host_exec_stop', id: 'hx-end-stop-01', req: { command: 'echo started; sleep 30' }, end: (c, jobId) => c.kill({ jobId, taskId: TASK }), reads: { killed: true, timedOut: false } },
  { name: 'is ended by a forced update', id: 'hx-end-update-01', req: { command: 'echo started; sleep 30' }, end: (c) => c.endForUpdate('forced by this test'), reads: { daemonEnded: true, killed: false } },
  { name: 'runs detached and exits by itself', id: 'hx-end-detached-01', req: { command: 'echo done; exit 4', detach: true, endGroup: true }, reads: { exitCode: 4, detached: true } },
  { name: 'runs detached and is ended by a rollback', id: 'hx-end-rollback-01', req: { command: 'echo started; sleep 30', detach: true, endGroup: true }, end: (c) => c.endForRollback(), reads: { endedBy: 'rollback', daemonEnded: true, killed: false } },
]

describe('a run reads ended only once its end line is in the audit, however it ended', () => {
  for (const kind of KINDS) {
    it(`a run that ${kind.name}: running in every answer while its end line is on its way, then read the same by a second core`, async () => {
      const stateDir = path.join(root, kind.id)
      const appends = endLineAppends(stateDir, 'held')
      const first = core(stateDir)
      await first.run({ jobId: kind.id, taskId: TASK, background: true, ...kind.req })
      await kind.end?.(first, kind.id)
      // How it ended is decided, and its end line is not on disk.
      await appends.asked(kind.id)
      expect(endLines(stateDir, kind.id)).toEqual([])
      expect(await first.read({ jobId: kind.id, taskId: TASK })).toMatchObject({ running: true, exitCode: null })
      expect((await first.list({ taskId: TASK })).jobs.find((j) => j.jobId === kind.id)).toMatchObject({ running: true })
      expect(first.running()).toBe(1)
      expect(first.active()).toHaveLength(1)
      // A stop, an update and a rollback asked for now change nothing of how it ended: its line says it already.
      await first.kill({ jobId: kind.id, taskId: TASK })
      expect(first.endForUpdate('too late to end it')).toBe(0)
      expect(first.endForRollback()).toBe(0)

      appends.open()
      const ended = await first.read({ jobId: kind.id, taskId: TASK, wait: 60_000 })
      expect(ended).toMatchObject({ running: false, ...kind.reads })
      expect(endLines(stateDir, kind.id)).toHaveLength(1)
      expect(first.running()).toBe(0)
      // Field for field, as the process manager that ran it answers it.
      expect(await core(stateDir).read({ jobId: kind.id, taskId: TASK })).toEqual(ended)
    }, 60_000)
  }
})

describe('the end line\'s append is never the run\'s fate', () => {
  it('the append fails (a full disk): the run ends as it ended, with one warning; a second core can only read it as ended with its process manager', async () => {
    const stateDir = path.join(root, 'append-fails')
    const warned: Array<{ message: string; fields?: Record<string, unknown> }> = []
    const appends = endLineAppends(stateDir, 'fails')
    const first = core(stateDir, { warn: (message, fields) => { warned.push({ message, fields }) } })
    await first.run({ jobId: 'hx-end-enospc-01', taskId: TASK, command: 'echo done; exit 3', background: true })
    await appends.asked('hx-end-enospc-01')
    const ended = await first.read({ jobId: 'hx-end-enospc-01', taskId: TASK, wait: 60_000 })
    expect(ended).toMatchObject({ running: false, exitCode: 3, output: 'done\n' })
    expect(first.running()).toBe(0)
    expect(warned).toHaveLength(1)
    expect(warned[0].fields).toMatchObject({ jobId: 'hx-end-enospc-01', why: expect.stringContaining('ENOSPC') })
    expect(endLines(stateDir, 'hx-end-enospc-01')).toEqual([])
    expect(await core(stateDir).read({ jobId: 'hx-end-enospc-01', taskId: TASK })).toMatchObject({ running: false, exitCode: null, daemonEnded: true })
  }, 60_000)

  it('the append never comes back (the file pool is not answering): the run reads ended once it waited its time, with one warning', async () => {
    const stateDir = path.join(root, 'append-hangs')
    const warned: Array<{ message: string; fields?: Record<string, unknown> }> = []
    const appends = endLineAppends(stateDir, 'hangs')
    const first = core(stateDir, { endLineWaitMs: 100, warn: (message, fields) => { warned.push({ message, fields }) } })
    await first.run({ jobId: 'hx-end-hangs-01', taskId: TASK, command: 'echo done; exit 3', background: true })
    await appends.asked('hx-end-hangs-01')
    // The read waits on the run's end itself: it answers when the run ends, however long that is.
    const ended = await first.read({ jobId: 'hx-end-hangs-01', taskId: TASK, wait: 60_000 })
    expect(ended).toMatchObject({ running: false, exitCode: 3 })
    expect(warned).toHaveLength(1)
    expect(warned[0].fields).toMatchObject({ jobId: 'hx-end-hangs-01', why: 'not appended within 100 ms' })
  }, 60_000)
})

describe('why a detached run is stopped is on disk before the run is signalled and before any answer says so', () => {
  it('a host_exec_stop: while its `stopping` line is on its way the stop is not answered, no signal is sent and every answer reads `killed: false`; then it is stopped, and a second core reads the same', async () => {
    const stateDir = path.join(root, 'stop-held')
    const id = 'hx-stop-held-01'
    const appends = lineAppends(stateDir, 'stopping', 'held')
    const { core: first, wrappers, signals } = watchedCore(stateDir, id)
    await first.run({ jobId: id, taskId: TASK, ...DETACHED })
    let answered = false
    const stopped = first.kill({ jobId: id, taskId: TASK }).then((v) => { answered = true; return v })
    // The stop is decided, and its line is not on disk.
    await appends.asked(id)
    expect(stoppingLines(stateDir, id)).toEqual([])
    expect(await first.read({ jobId: id, taskId: TASK })).toMatchObject({ running: true, killed: false, timedOut: false })
    expect((await first.list({ taskId: TASK })).jobs.find((j) => j.jobId === id)).toMatchObject({ running: true, killed: false })
    expect(signals).toEqual([])
    expect(answered).toBe(false)

    appends.open()
    expect(await stopped).toMatchObject({ jobId: id, killed: true })
    // The signal went to the run's own group, once the audit and the run's registry entry both said why.
    expect(wrappers).toHaveLength(1)
    expect(signals[0]).toEqual({ pid: wrappers[0]!.pid, signal: 'SIGTERM', lines: ['asked'], entry: 'asked' })
    const ended = await first.read({ jobId: id, taskId: TASK, wait: 60_000 })
    expect(ended).toMatchObject({ running: false, killed: true, timedOut: false })
    expect(await core(stateDir).read({ jobId: id, taskId: TASK })).toEqual(ended)
  }, 60_000)

  it('its deadline: while its `stopping` line is on its way no signal is sent and every answer reads `timedOut: false`; then it is stopped, and a second core reads the same', async () => {
    const stateDir = path.join(root, 'deadline-held')
    const id = 'hx-stop-deadline-01'
    const appends = lineAppends(stateDir, 'stopping', 'held')
    const { core: first, wrappers, signals } = watchedCore(stateDir, id)
    await first.run({ jobId: id, taskId: TASK, ...DETACHED, timeoutMs: 300 })
    await appends.asked(id)
    expect(stoppingLines(stateDir, id)).toEqual([])
    expect(await first.read({ jobId: id, taskId: TASK })).toMatchObject({ running: true, timedOut: false, killed: false })
    expect(signals).toEqual([])

    appends.open()
    const ended = await first.read({ jobId: id, taskId: TASK, wait: 60_000 })
    expect(ended).toMatchObject({ running: false, timedOut: true, killed: false })
    expect(signals[0]).toEqual({ pid: wrappers[0]!.pid, signal: 'SIGTERM', lines: ['timeout'], entry: 'timeout' })
    expect(await core(stateDir).read({ jobId: id, taskId: TASK })).toEqual(ended)
  }, 60_000)

  it('the run ends by itself while its `stopping` line is on its way: nothing is signalled, and the stop is answered with the run\'s end, never as stopped', async () => {
    const stateDir = path.join(root, 'stop-held-ended')
    const id = 'hx-stop-ended-01'
    const flag = path.join(root, 'stop-held-ended.go')
    const appends = lineAppends(stateDir, 'stopping', 'held')
    const { core: first, signals } = watchedCore(stateDir, id)
    // It runs until the flag file is there, then exits 5.
    await first.run({ jobId: id, taskId: TASK, ...DETACHED, command: `echo started; while [ ! -e '${flag}' ]; do sleep 0.05; done; exit 5` })
    let answered = false
    const stopped = first.kill({ jobId: id, taskId: TASK }).then((v) => { answered = true; return v })
    await appends.asked(id)
    fs.writeFileSync(flag, '')
    // Its shell exited by itself, seen here, while the stop still waits for its line.
    await vi.waitFor(async () => expect(await first.read({ jobId: id, taskId: TASK })).toMatchObject({ running: true, shellExited: true, killed: false }), { timeout: 30_000, interval: 20 })
    expect(answered).toBe(false)
    appends.open()
    expect(await stopped).toMatchObject({ running: false, exitCode: 5, killed: false })
    expect(signals).toEqual([])
    const ended = await first.read({ jobId: id, taskId: TASK })
    expect(ended).toMatchObject({ running: false, exitCode: 5, killed: false })
    expect(await core(stateDir).read({ jobId: id, taskId: TASK })).toEqual(ended)
  }, 60_000)

  it('the line\'s append fails (a full disk): the run is stopped all the same, the stop answered, with one warning', async () => {
    const stateDir = path.join(root, 'stop-fails')
    const id = 'hx-stop-enospc-01'
    const warned: Array<{ message: string; fields?: Record<string, unknown> }> = []
    lineAppends(stateDir, 'stopping', 'fails')
    const { core: first, wrappers, signals } = watchedCore(stateDir, id, { warn: (message, fields) => { warned.push({ message, fields }) } })
    await first.run({ jobId: id, taskId: TASK, ...DETACHED })
    expect(await first.kill({ jobId: id, taskId: TASK })).toMatchObject({ jobId: id, killed: true })
    expect(signals[0]).toMatchObject({ pid: wrappers[0]!.pid, signal: 'SIGTERM', lines: [] })
    expect(warned).toHaveLength(1)
    expect(warned[0]!.message).toMatch(/stopped before why is on disk/)
    expect(warned[0]!.fields).toMatchObject({ jobId: id, stop: 'asked', why: expect.stringContaining('ENOSPC') })
    // Its end line is appended as ever, and says the stop.
    const ended = await first.read({ jobId: id, taskId: TASK, wait: 60_000 })
    expect(ended).toMatchObject({ running: false, killed: true })
    expect(await core(stateDir).read({ jobId: id, taskId: TASK })).toEqual(ended)
    expect(warned).toHaveLength(1)
  }, 60_000)

  it('the line\'s append never comes back: the run is stopped once the stop waited its time, with a warning', async () => {
    const stateDir = path.join(root, 'stop-hangs')
    const id = 'hx-stop-hangs-01'
    const warned: Array<{ message: string; fields?: Record<string, unknown> }> = []
    const appends = lineAppends(stateDir, 'stopping', 'hangs')
    const { core: first, wrappers, signals } = watchedCore(stateDir, id, { endLineWaitMs: 100, warn: (message, fields) => { warned.push({ message, fields }) } })
    await first.run({ jobId: id, taskId: TASK, ...DETACHED })
    const stopped = first.kill({ jobId: id, taskId: TASK })
    await appends.asked(id)
    expect(signals).toEqual([])
    expect(await stopped).toMatchObject({ jobId: id, killed: true })
    expect(signals[0]).toMatchObject({ pid: wrappers[0]!.pid, signal: 'SIGTERM', lines: [] })
    expect(warned[0]!.fields).toEqual({ jobId: id, stop: 'asked', why: 'not written within 100 ms' })
    // The audit takes its lines one at a time, so the end line waits behind the one that never
    // came back: the run reads ended once that waited its time too.
    expect(await first.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, killed: true })
    expect(warned.map((w) => w.fields?.why)).toEqual(['not written within 100 ms', 'not appended within 100 ms'])
  }, 60_000)

  it('a process manager that is going (a rollback) signals in the same turn: it has no time to wait in, and no answer tells that stop', async () => {
    const stateDir = path.join(root, 'stop-daemon')
    const id = 'hx-stop-daemon-01'
    lineAppends(stateDir, 'stopping', 'hangs')
    const { core: first, wrappers, signals } = watchedCore(stateDir, id, { endLineWaitMs: 100 })
    await first.run({ jobId: id, taskId: TASK, ...DETACHED })
    expect(first.endForRollback()).toBe(1)
    expect(signals.map((s) => [s.pid, s.signal])).toEqual([[wrappers[0]!.pid, 'SIGTERM']])
    expect(await first.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, endedBy: 'rollback', daemonEnded: true, killed: false })
  }, 60_000)
})

describe('ratchet: one function makes a run read ended, after its end line', () => {
  const providers = path.resolve(__dirname, '../../src/providers')
  const members = fs.readdirSync(providers).filter((f) => /^host-exec-[\w-]+\.ts$/.test(f)).sort()
  const read = (f: string): string => fs.readFileSync(path.join(providers, f), 'utf8')
  /** The text of a function declared in `src` from its head to the line that closes it at the head's indent. */
  const bodyOf = (src: string, head: string): string => {
    const from = src.indexOf(head)
    expect(from, head).toBeGreaterThanOrEqual(0)
    const indent = /[ ]*$/.exec(src.slice(0, from))![0]
    const to = src.indexOf(`\n${indent}}\n`, from)
    expect(to, `the end of ${head}`).toBeGreaterThan(from)
    return src.slice(from, to)
  }

  it('the members are the host_exec modules of the process manager', () => {
    for (const f of ['host-exec-core.ts', 'host-exec-recall.ts', 'host-exec-adopt.ts', 'host-exec-job.ts']) expect(members).toContain(f)
  })

  it('endedAt is set on a job in one place, endJob, after the end line\'s append was awaited', () => {
    const sets = members.flatMap((f) => [...read(f).matchAll(/\.endedAt\s*=(?!=)/g)].map(() => f))
    expect(sets, 'a second place that makes a run read ended: end it through endJob (host-exec-core.ts), which waits for its end line').toEqual(['host-exec-core.ts'])
    const body = bodyOf(read('host-exec-core.ts'), 'async function endJob(')
    const decided = body.indexOf('job.ending = true')
    const awaited = body.indexOf('await endLineWritten(audit(line))')
    expect(decided).toBeGreaterThan(0)
    expect(awaited).toBeGreaterThan(decided)
    // Everything an answer reads as the run's end comes after the line, and so do the waiters' wakes.
    for (const after of ['job.endedAt = endedAt', 'job.exitCode = ', 'job.signal = ', 'adopter.ended(', 'job.waiters.splice(0)']) expect(body.indexOf(after), after).toBeGreaterThan(awaited)
    // What the line says is taken before the await, in the turn the end was decided in.
    expect(body.indexOf('const line = {')).toBeGreaterThan(decided)
    expect(body.indexOf('const line = {')).toBeLessThan(awaited)
  })

  it('every way a followed run ends goes through follow\'s endOf, which calls endJob and nothing else ends a job', () => {
    const src = read('host-exec-core.ts')
    // endJob: its declaration, and its one call, in endOf.
    expect(src.match(/\bendJob\(/g) ?? []).toHaveLength(2)
    const endOf = bodyOf(src, 'async function endOf(')
    expect(endOf).toContain('await endJob(job, who, end, size)')
    // endOf: its declaration, and the shell watch's onEnd.
    expect(src.match(/\bendOf\(/g) ?? []).toHaveLength(2)
    expect(src).toContain('onEnd: (ended) => { void endOf(ended) }')
    // follow is how a run started here and one adopted from an earlier process manager are both followed.
    expect(read('host-exec-adopt.ts')).toMatch(/void d\.follow\(job, child,/)
  })

  it('a job is built ended only from the audit\'s own lines (host-exec-recall.ts)', () => {
    for (const f of members.filter((m) => m !== 'host-exec-recall.ts' && m !== 'host-exec-job.ts')) {
      const src = read(f)
      // As a property it is only ever null (a run just started, a run just adopted), never a time and never shorthand.
      expect((src.match(/\bendedAt\s*:/g) ?? []).length, f).toBe((src.match(/\bendedAt: null\b/g) ?? []).length)
      expect(src, f).not.toMatch(/[{,]\s*endedAt\s*[,}]/)
    }
  })

  it('every end line is awaited where it is written: a run that never started, and endJob\'s', () => {
    const lines = members.flatMap((f) => read(f).split('\n').filter((l) => /event: 'end'/.test(l) && !/^\s*(\/\/|\*)/.test(l)).map((l) => `${f}: ${l.trim().slice(0, 60)}`))
    expect(lines).toHaveLength(3)
    // Two of a run that never started (nothing ran: its end is written before its answer)...
    expect(lines.filter((l) => /^host-exec-core\.ts: await audit\(\{ event: 'end', jobId: id, \.\.\.who, error: /.test(l))).toHaveLength(2)
    // ... and the one endJob builds and awaits.
    expect(lines.filter((l) => /^host-exec-core\.ts: event: 'end', jobId: job\.id,/.test(l))).toHaveLength(1)
  })

  it('once how it ended is decided, nothing changes it: a stop, an update, a rollback and a dialog ask `over` first', () => {
    const src = read('host-exec-core.ts')
    expect(src).toContain('const over = (j: Job): boolean => j.endedAt !== null || j.ending === true')
    expect(bodyOf(src, 'async function stop(j: Job,')).toMatch(/^\s*if \(over\(j\) \|\| j\.pid === null\) return$/m)
    expect(bodyOf(src, 'async function stop(j: Job,')).toContain('if (!over(j)) { try { deps.killGroup(pid, \'SIGKILL\') }')
    expect(bodyOf(src, 'function endOneForUpdate(')).toMatch(/^\s*if \(over\(j\) \|\| /m)
    expect(bodyOf(src, 'function endOneForRollback(')).toMatch(/^\s*if \(over\(j\) \|\| /m)
    expect(src).toMatch(/\(blocked\) => \{\n\s*if \(over\(job\)\) return\n\s*job\.blocked = blocked/)
    // The fields the end line carries are written nowhere else once a run is over.
    const writes = [...src.matchAll(/\b\w+\.(timedOut|killed|blocked|endedBy) = /g)].map((m) => m[0])
    expect(writes.sort()).toEqual(['j.endedBy = ', 'j.killed = ', 'j.timedOut = ', 'job.blocked = '].sort())
  })

  it('a stop tells nothing and signals nothing before a detached run\'s `stopping` line was awaited, and a host_exec_stop is answered after its stop', () => {
    const src = read('host-exec-core.ts')
    // One place writes the line: stop.
    const lines = members.flatMap((f) => read(f).split('\n').filter((l) => /event: 'stopping'/.test(l) && !/^\s*(\/\/|\*)/.test(l)).map(() => f))
    expect(lines).toEqual(['host-exec-core.ts'])
    const body = bodyOf(src, 'async function stop(j: Job,')
    const asked = body.indexOf("audit({ event: 'stopping', jobId: j.id, why }), adopter.stopping(j.id, why)")
    const awaited = body.indexOf('await endLineWritten(written)')
    expect(asked).toBeGreaterThan(0)
    expect(awaited).toBeGreaterThan(asked)
    // Only a process manager that is going does not wait.
    expect(body.slice(asked, awaited)).toMatch(/\n\s*if \(why !== 'daemon'\) \{\n\s*const failed = $/)
    // What an answer tells of the stop, and every signal, come after the line.
    for (const after of ['j.timedOut = true', 'j.killed = true', 'j.signalled = true', "deps.killGroup(pid, 'SIGKILL')", "deps.killGroup(pid, 'SIGTERM')"]) expect(body.indexOf(after), after).toBeGreaterThan(awaited)
    // It is the only place that signals a run's group with a stop's flags, and its callers are these.
    expect(src.match(/(?<![\w.])stop\(j(ob)?, '/g) ?? []).toHaveLength(5)
    expect(src.match(/void stop\(j(ob)?, '(timeout|blocked|daemon)'/g) ?? []).toHaveLength(4)
    const stopJob = bodyOf(src, 'async function stopJob(')
    expect(stopJob.indexOf("await stop(j, 'asked')")).toBeGreaterThan(0)
    expect(stopJob.indexOf('return await view(j)')).toBeGreaterThan(stopJob.indexOf("await stop(j, 'asked')"))
  })
})
