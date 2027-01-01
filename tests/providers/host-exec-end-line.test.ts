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
 * The ratchet at the end holds the shape: a run reads ended only after its end line (endJob; and
 * endNeverStarted, for a run whose wrapper was never told to go, which is no run at all), and
 * one function stops a run, after its `stopping` line when the run is detached. Its members are
 * the host_exec modules of the process manager by their name and every module that imports the
 * job's type (host-exec-job.ts): a module of another name that builds or ends a job is one too.
 * What it cannot see: a reader that takes a run for ended from another field than `endedAt` (its
 * exit code, an exit file); the behaviour cases above are what holds those.
 *
 * MACHINE SAFETY: every path is a temp dir; the commands are sh builtins and sleep; every signal
 * goes to a process group this file started, and only while that group is still its own
 * (tests/helpers/own-process-group.ts).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { ownGroups } from '../helpers/own-process-group.js'
import { TIMEOUT_LATE_TOLD_MS, createHostExec, type HostExecDeps } from '../../src/providers/host-exec-core.js'
import { NEVER_TOLD, exitFileOf } from '../../src/providers/detached-run.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-end-line-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const TASK = 'end-line-task-1'
fs.mkdirSync(home, { recursive: true })
const cores: Array<ReturnType<typeof createHostExec>> = []
// The groups this file's runs lead: a signal reaches one only while it is still this file's own.
const own = ownGroups(root)

afterEach(() => { vi.restoreAllMocks() })
afterAll(() => {
  for (const c of cores) c.close()
  own.killAll()
  if (root.includes('walnut-host-exec-end-line-')) fs.rmSync(root, { recursive: true, force: true })
})

type Core = ReturnType<typeof createHostExec>
function core(stateDir: string, extra: Partial<HostExecDeps> = {}): Core {
  const c = createHostExec({
    spawn: own.spawn, killGroup: own.killGroup,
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
 * stop at that moment (its `stopping` lines in the audit, its registry entry's reason), whose
 * warnings are written down too (`events` keeps both in the order they came), and whose detached
 * wrappers are known by their pid.
 */
function watchedCore(stateDir: string, jobId: string, extra: Partial<HostExecDeps> = {}) {
  const wrappers: ChildProcess[] = []
  const signals: Array<{ pid: number; signal: NodeJS.Signals | 0; lines: unknown[]; entry: string | null }> = []
  const warned: Array<{ message: string; fields?: Record<string, unknown> }> = []
  const events: string[] = []
  const entryReason = (): string | null => {
    try { return /^stopping=(.*)$/m.exec(fs.readFileSync(path.join(stateDir, 'detached', `host-exec-${jobId}.run`), 'utf8'))?.[1] ?? null } catch { return null }
  }
  const c = core(stateDir, {
    spawn: (cmd, args, opts) => {
      const child = own.spawn(cmd, args, opts)
      if (args.includes('walnut-detached')) wrappers.push(child)
      return child
    },
    killGroup: (pid, signal) => {
      if (signal !== 0) { signals.push({ pid, signal, lines: stoppingLines(stateDir, jobId).map((l) => l.why), entry: entryReason() }); events.push(`signal ${signal}`) }
      own.killGroup(pid, signal)
    },
    warn: (message, fields) => { warned.push({ message, fields }); events.push(`warned ${String(fields?.record ?? 'end line')}: ${String(fields?.why)}`) },
    ...extra,
  })
  return { core: c, wrappers, signals, warned, events }
}
/** Makes every write of one run's registry entry that says why it is stopped fail (a full disk). */
function entryStopWriteFails(stateDir: string, jobId: string): void {
  const target = path.join(stateDir, 'detached', `host-exec-${jobId}.run`)
  const rename = fs.promises.rename.bind(fs.promises) as (...a: unknown[]) => Promise<void>
  vi.spyOn(fs.promises, 'rename').mockImplementation((async (...a: unknown[]) => {
    if (a[1] === target && /^stopping=/m.test(fs.readFileSync(String(a[0]), 'utf8'))) throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' })
    return rename(...a)
  }) as typeof fs.promises.rename)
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
      // The stop is not answered while the run still reads running: it waits for that end. (A stop of
      // a job nobody has, asked after it, goes the same way and further, and is answered: what the
      // first stop had not answered by then, it was waiting with.)
      let stopAnswered = false
      const stopped = first.kill({ jobId: kind.id, taskId: TASK }).then((v) => { stopAnswered = true; return v })
      await expect(first.kill({ jobId: 'hx-end-nobody-01', taskId: TASK })).rejects.toThrow(/no job hx-end-nobody-01/)
      expect(stopAnswered).toBe(false)
      expect(first.endForUpdate('too late to end it')).toBe(0)
      expect(first.endForRollback()).toBe(0)

      appends.open()
      const ended = await first.read({ jobId: kind.id, taskId: TASK, wait: 60_000 })
      expect(ended).toMatchObject({ running: false, ...kind.reads })
      // The late stop is answered with the run's end as it was decided, never as a run still running that it did not stop.
      const lateStop = await stopped
      expect(lateStop).toMatchObject({ jobId: kind.id, running: false, ...kind.reads })
      expect(lateStop.killed).toBe(ended.killed)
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

/**
 * 2026-12-18 review: a run found never told to go was marked so before its end line was in the
 * audit, and a read in between asked the audit why. It told of a start with a pid and no end, so
 * the answer was `no job ... on this host` with no reason: the server took the run for one that
 * had run and was gone ("already ran ... Nothing ran again"), and the command was never run. With
 * the append failing the same held for good, and the run, an orphan to every look, was adopted and
 * ended again every look.
 */
describe('a run found never told to go reads never started from the turn that is decided in, whatever becomes of its end line', () => {
  /** The pid of a process of this test that ended and was reaped: nobody's now. */
  const deadPid = (): Promise<number> => new Promise((resolve, reject) => {
    const p = spawn('/bin/sh', ['-c', ':'], { stdio: 'ignore' })
    p.once('error', reject)
    p.once('exit', () => resolve(p.pid!))
  })
  /** As its process manager, killed before the word, and its wrapper left it: a start line, its pid on record, and the wrapper's own word beside its exit file. */
  async function neverTold(stateDir: string, id: string): Promise<void> {
    const dir = path.join(taskDirRoot, TASK, 'host-exec')
    fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(stateDir, { recursive: true })
    const logFile = path.join(dir, `${id}.log`)
    fs.writeFileSync(logFile, '')
    const [wrapper, starter] = [await deadPid(), await deadPid()]
    const now = Date.now()
    const at = new Date(now).toISOString()
    fs.writeFileSync(`${exitFileOf(logFile)}.refused`, `${wrapper}\n`)
    fs.writeFileSync(path.join(stateDir, 'host-exec-audit.jsonl'), [
      { at, event: 'start', jobId: id, task: TASK, host: 'x', taskId: TASK, startedAt: now, daemonPid: starter, cwd: root, command: 'make deploy', background: true, timeoutMs: 7_200_000, shell: 'bash', logFile, taskDir: path.join(taskDirRoot, TASK), detach: true, exitFile: exitFileOf(logFile) },
      { at, event: 'spawned', jobId: id, pid: wrapper, daemonPid: starter },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  type Said = { running?: boolean; code?: string; message?: string; neverStarted?: unknown }
  const said = (answer: Promise<{ running: boolean }>): Promise<Said> => answer.then(
    (v) => ({ running: v.running }),
    (err: Error & { code?: string; data?: { neverStarted?: unknown } }) => ({ code: err.code, message: err.message, neverStarted: err.data?.neverStarted }),
  )
  const read = (c: Core, id: string, wait?: number, taskId = TASK) => said(c.read({ jobId: id, taskId, ...(wait ? { wait } : {}) }))
  // Why is in the words and, for the server, in a field of the answer.
  const never = (id: string): Said => ({ code: 'unknown_job', message: `no job ${id} on this host: it never started (${NEVER_TOLD}), so nothing ran and it may be run again`, neverStarted: NEVER_TOLD })
  const adoptions = (stateDir: string, id: string): Line[] => auditOf(stateDir).filter((l) => l.jobId === id && l.event === 'adopted')

  it('while its end line is on its way: a read that does not wait says it never started and why, it is in no list, and a stop is answered the same once the line is there', async () => {
    const stateDir = path.join(root, 'never-told-held')
    const id = 'hx-end-never-told-held-01'
    await neverTold(stateDir, id)
    const appends = endLineAppends(stateDir, 'held')
    const c = core(stateDir)
    // Adopted at its first look and found never told: that is decided, and its end line is not on disk.
    await appends.asked(id)
    expect(endLines(stateDir, id)).toEqual([])
    for (let i = 0; i < 4; i++) expect(await read(c, id), `read ${i}`).toEqual(never(id))
    expect(await read(c, id, 5_000)).toEqual(never(id))
    expect((await c.list({ taskId: TASK })).jobs.map((j) => j.jobId)).not.toContain(id)
    // Another task's read says none of it, as of any id that is not its job.
    expect(await read(c, id, undefined, 'another-task-1')).toEqual({ code: 'unknown_job', message: expect.stringMatching(new RegExp(`^no job ${id} on this host \\(a finished job `)), neverStarted: undefined })
    // A stop waits for the end, as of any run whose end is decided, and is answered what the reads are.
    let stopAnswered = false
    const stopped = said(c.kill({ jobId: id, taskId: TASK })).then((v) => { stopAnswered = true; return v })
    await expect(c.kill({ jobId: 'hx-end-nobody-02', taskId: TASK })).rejects.toThrow(/no job hx-end-nobody-02/)
    expect(stopAnswered).toBe(false)

    appends.open()
    expect(await stopped).toEqual(never(id))
    expect(await read(c, id)).toEqual(never(id))
    const end = endLines(stateDir, id)
    expect(end).toHaveLength(1)
    expect(end[0]).toMatchObject({ error: NEVER_TOLD })
    expect('ms' in end[0]!).toBe(false)
    expect(adoptions(stateDir, id)).toHaveLength(1)
  }, 60_000)

  for (const kind of [
    { then: 'fails' as const, name: 'fails (a full disk)', dir: 'never-told-fails', id: 'hx-end-never-told-fails-01', extra: {}, why: expect.stringContaining('ENOSPC') as unknown, again: ', and its id runs again once the audit takes lines' },
    // The audit's lines go one after another: with one that never comes back no later line is written, so no run starts here after it.
    { then: 'hangs' as const, name: 'never comes back (the file pool is not answering)', dir: 'never-told-hangs', id: 'hx-end-never-told-hangs-01', extra: { endLineWaitMs: 100 }, why: 'not appended within 100 ms' as unknown, again: '' },
  ]) {
    it(`its end line's append ${kind.name}: every read and a stop still say it never started, with one warning, and it is adopted once${kind.again}`, async () => {
      const stateDir = path.join(root, kind.dir)
      const { id } = kind
      await neverTold(stateDir, id)
      const warned: Array<{ message: string; fields?: Record<string, unknown> }> = []
      const appends = endLineAppends(stateDir, kind.then)
      const c = core(stateDir, { ...kind.extra, warn: (message, fields) => { warned.push({ message, fields }) } })
      // A read that waits for its end is answered when that is decided, line or no line.
      expect(await read(c, id, 60_000)).toEqual(never(id))
      await appends.asked(id)
      // Every read after it, each of which looks for runs to adopt first: never a job of no kind, never a run that goes.
      for (let i = 0; i < 8; i++) expect(await read(c, id), `read ${i}`).toEqual(never(id))
      expect(await said(c.kill({ jobId: id, taskId: TASK }))).toEqual(never(id))
      expect((await c.list({ taskId: TASK })).jobs.map((j) => j.jobId)).not.toContain(id)
      expect(await read(c, id, undefined, 'another-task-1')).toEqual({ code: 'unknown_job', message: expect.stringMatching(new RegExp(`^no job ${id} on this host \\(a finished job `)), neverStarted: undefined })
      expect(endLines(stateDir, id)).toEqual([])
      expect(warned.map((w) => w.fields)).toEqual([{ jobId: id, why: kind.why }])
      expect(warned[0]!.message).toContain('never started')
      // Not an orphan to the looks since: adopted once, ended once.
      expect(adoptions(stateDir, id)).toHaveLength(1)
      if (!kind.again) return
      // What the answer says holds: the id runs again, here.
      vi.restoreAllMocks()
      await c.run({ jobId: id, taskId: TASK, command: 'echo again', background: true })
      expect(await c.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, exitCode: 0, output: 'again\n' })
    }, 60_000)
  }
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
    lineAppends(stateDir, 'stopping', 'fails')
    const { core: first, wrappers, signals, warned } = watchedCore(stateDir, id)
    await first.run({ jobId: id, taskId: TASK, ...DETACHED })
    expect(await first.kill({ jobId: id, taskId: TASK })).toMatchObject({ jobId: id, killed: true })
    // The registry entry said why by then; the audit did not.
    expect(signals[0]).toEqual({ pid: wrappers[0]!.pid, signal: 'SIGTERM', lines: [], entry: 'asked' })
    expect(warned).toHaveLength(1)
    expect(warned[0]!.message).toMatch(/stopped before why is on disk/)
    expect(warned[0]!.fields).toMatchObject({ jobId: id, stop: 'asked', record: 'audit', why: expect.stringContaining('ENOSPC') })
    // Its end line is appended as ever, and says the stop.
    const ended = await first.read({ jobId: id, taskId: TASK, wait: 60_000 })
    expect(ended).toMatchObject({ running: false, killed: true })
    expect(await core(stateDir).read({ jobId: id, taskId: TASK })).toEqual(ended)
    expect(warned).toHaveLength(1)
  }, 60_000)

  it('the line\'s append never comes back: the run is stopped once the stop waited its time, with a warning that comes before the signal', async () => {
    const stateDir = path.join(root, 'stop-hangs')
    const id = 'hx-stop-hangs-01'
    lineAppends(stateDir, 'stopping', 'hangs')
    const { core: first, wrappers, signals, warned, events } = watchedCore(stateDir, id, { endLineWaitMs: 100 })
    await first.run({ jobId: id, taskId: TASK, ...DETACHED })
    expect(await first.kill({ jobId: id, taskId: TASK })).toMatchObject({ jobId: id, killed: true })
    // No clock is read here: the audit's warning is only given once the stop's wait ran out, and
    // the first signal came after it, with no `stopping` line on disk.
    const signalAt = events.indexOf('signal SIGTERM')
    expect(signalAt).toBeGreaterThan(0)
    expect(events.slice(0, signalAt)).toContain('warned audit: not written within 100 ms')
    expect(signals[0]).toMatchObject({ pid: wrappers[0]!.pid, signal: 'SIGTERM', lines: [] })
    const ofAudit = warned.filter((w) => w.fields?.record !== 'registry')
    expect(ofAudit[0]!.fields).toEqual({ jobId: id, stop: 'asked', record: 'audit', why: 'not written within 100 ms' })
    // The audit takes its lines one at a time, so the end line waits behind the one that never
    // came back: the run reads ended once that waited its time too.
    expect(await first.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, killed: true })
    expect(warned.filter((w) => w.fields?.record !== 'registry').map((w) => w.fields?.why)).toEqual(['not written within 100 ms', 'not appended within 100 ms'])
  }, 60_000)

  it('the registry entry\'s write fails: the run is stopped all the same, with one warning that names the registry', async () => {
    const stateDir = path.join(root, 'stop-entry-fails')
    const id = 'hx-stop-entry-01'
    const { core: first, wrappers, signals, warned } = watchedCore(stateDir, id)
    await first.run({ jobId: id, taskId: TASK, ...DETACHED })
    entryStopWriteFails(stateDir, id)
    expect(await first.kill({ jobId: id, taskId: TASK })).toMatchObject({ jobId: id, killed: true })
    // The audit said why by then; the entry did not.
    expect(signals[0]).toEqual({ pid: wrappers[0]!.pid, signal: 'SIGTERM', lines: ['asked'], entry: null })
    expect(warned).toHaveLength(1)
    expect(warned[0]!.fields).toEqual({ jobId: id, stop: 'asked', record: 'registry', why: "the run's entry could not be written" })
    expect(await first.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, killed: true })
  }, 60_000)

  it('both writes fail: two warnings, one for each, and the run is stopped', async () => {
    const stateDir = path.join(root, 'stop-both-fail')
    const id = 'hx-stop-both-01'
    const { core: first, signals, warned } = watchedCore(stateDir, id)
    await first.run({ jobId: id, taskId: TASK, ...DETACHED })
    lineAppends(stateDir, 'stopping', 'fails')
    entryStopWriteFails(stateDir, id)
    expect(await first.kill({ jobId: id, taskId: TASK })).toMatchObject({ jobId: id, killed: true })
    expect(signals[0]).toMatchObject({ signal: 'SIGTERM', lines: [], entry: null })
    expect(warned.map((w) => w.fields?.record)).toEqual(['audit', 'registry'])
  }, 60_000)

  it('a deadline whose `stopping` line took a second or more: the run\'s end says how late its signal went, and a second core reads the same', async () => {
    const stateDir = path.join(root, 'deadline-late')
    const id = 'hx-stop-late-01'
    const appends = lineAppends(stateDir, 'stopping', 'held')
    // This core's clock: the machine's, plus what the test adds while the line is held.
    let ahead = 0
    const { core: first, signals } = watchedCore(stateDir, id, { now: () => Date.now() + ahead })
    await first.run({ jobId: id, taskId: TASK, ...DETACHED, timeoutMs: 300 })
    await appends.asked(id)
    expect(signals).toEqual([])
    ahead = 5_000
    appends.open()
    const ended = await first.read({ jobId: id, taskId: TASK, wait: 60_000 })
    expect(ended).toMatchObject({ running: false, timedOut: true, killed: false })
    expect(ended.timeoutLateMs).toBeGreaterThanOrEqual(5_000)
    expect(endLines(stateDir, id)[0]).toMatchObject({ timedOut: true, timeoutLateMs: ended.timeoutLateMs })
    expect(await core(stateDir).read({ jobId: id, taskId: TASK })).toEqual(ended)
    // Told only from a second on: a stop that reached the run on time says nothing of it.
    expect(TIMEOUT_LATE_TOLD_MS).toBe(1_000)
  }, 60_000)

  it('a deadline whose `stopping` line was written at once says nothing of a late signal', async () => {
    const stateDir = path.join(root, 'deadline-on-time')
    const id = 'hx-stop-ontime-01'
    // Its clock stands still from the deadline on: whatever the machine takes, the stop is on time by it.
    let frozen: number | null = null
    const { core: first } = watchedCore(stateDir, id, { now: () => frozen ?? Date.now() })
    const appends = lineAppends(stateDir, 'stopping', 'held')
    const started = await first.run({ jobId: id, taskId: TASK, ...DETACHED, timeoutMs: 300 })
    await appends.asked(id)
    frozen = (started.startedAt as number) + 300
    appends.open()
    const ended = await first.read({ jobId: id, taskId: TASK, wait: 60_000 })
    expect(ended).toMatchObject({ running: false, timedOut: true })
    expect('timeoutLateMs' in ended).toBe(false)
    expect('timeoutLateMs' in endLines(stateDir, id)[0]!).toBe(false)
  }, 60_000)

  it('a run found again an hour after its deadline is stopped at once and says nothing of a late signal: the time nobody followed it is no slow write', async () => {
    const stateDir = path.join(root, 'deadline-downtime')
    const id = 'hx-stop-downtime-01'
    const first = core(stateDir)
    const started = await first.run({ jobId: id, taskId: TASK, ...DETACHED, timeoutMs: 60_000 })
    expect(started).toMatchObject({ running: true })
    // Its registry entry names its wrapper's start by now: the next process manager knows the wrapper by it, and may stop it.
    await vi.waitFor(() => expect(fs.readFileSync(path.join(stateDir, 'detached', `host-exec-${id}.run`), 'utf8')).toMatch(/^lstart=.+$/m), { timeout: 30_000, interval: 20 })
    first.close()
    // The next process manager, an hour on by its clock: the run's deadline passed long before it looked.
    const second = core(stateDir, { now: () => Date.now() + 3_600_000 })
    const ended = await second.read({ jobId: id, taskId: TASK, wait: 60_000 })
    expect(ended).toMatchObject({ running: false, timedOut: true, killed: false })
    expect(stoppingLines(stateDir, id)).toHaveLength(1)
    // Late is what the `stopping` write took once the stop was asked, never how long ago the deadline was.
    expect('timeoutLateMs' in ended).toBe(false)
    expect('timeoutLateMs' in endLines(stateDir, id)[0]!).toBe(false)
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

describe('ratchet: a run reads ended only after its end line, from one function for a run that ran and one for a run never told to go', () => {
  const SRC = path.resolve(__dirname, '../../src')
  const providers = path.join(SRC, 'providers')
  const all = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []))
  const JOB_IMPORT = /^\s*import\s[^'"]*from\s+['"][^'"]*\/host-exec-job\.js['"]/m
  /** By name, or by importing the job's type: relative to src/providers when it is there, else to src. */
  const members = all(SRC)
    .filter((f) => (path.dirname(f) === providers && /^host-exec-[\w-]+\.ts$/.test(path.basename(f))) || JOB_IMPORT.test(fs.readFileSync(f, 'utf8')))
    .map((f) => (path.dirname(f) === providers ? path.basename(f) : path.relative(providers, f))).sort()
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

  it('the members are the host_exec modules of the process manager, and whatever else imports the job\'s type', () => {
    for (const f of ['host-exec-core.ts', 'host-exec-recall.ts', 'host-exec-adopt.ts', 'host-exec-job.ts', 'host-exec-line.ts']) expect(members).toContain(f)
    // A module of any other name is one by its import alone, whatever it imports of it.
    expect(JOB_IMPORT.test("import type { Job } from './host-exec-job.js'\n")).toBe(true)
    expect(JOB_IMPORT.test("import { jobView, type Job } from '../providers/host-exec-job.js'\n")).toBe(true)
    expect(JOB_IMPORT.test("// see ./host-exec-job.js\nimport { x } from './host-exec-jobs.js'\n")).toBe(false)
  })

  it('endedAt is set on a job in two places, endJob and (a run whose wrapper was never told to go) endNeverStarted, each after its end line\'s append was awaited', () => {
    const sets = members.flatMap((f) => [...read(f).matchAll(/\.endedAt\s*=(?!=)/g)].map(() => f))
    expect(sets, 'another place that makes a run read ended: end it through endJob (host-exec-core.ts), which waits for its end line').toEqual(['host-exec-core.ts', 'host-exec-core.ts'])
    // A run that was started and never told: no run at all, said by an end line with an error and nothing else, awaited the same way.
    const never = bodyOf(read('host-exec-core.ts'), 'async function endNeverStarted(')
    const neverAwaited = never.indexOf("await endLineWritten(audit({ event: 'end', jobId: job.id, ...who, error: NEVER_TOLD }))")
    expect(never.indexOf('job.ending = true')).toBeGreaterThan(0)
    expect(neverAwaited).toBeGreaterThan(never.indexOf('job.ending = true'))
    for (const after of ['job.endedAt = now()', 'jobs.delete(job.id)', 'adopter.ended(', 'job.waiters.splice(0)']) expect(never.indexOf(after), after).toBeGreaterThan(neverAwaited)
    // It is called in one place: follow's endOf, for a wrapper that said it was refused.
    expect(read('host-exec-core.ts').match(/\bendNeverStarted\(/g) ?? []).toHaveLength(2)
    expect(bodyOf(read('host-exec-core.ts'), 'async function endOf(')).toContain('if (job.detached && (child as DetachedChild).refused) { await endNeverStarted(job, who); settled(); resolve(); return }')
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

  it('every end line is awaited where it is written: a run that never started (refused before its spawn, at its gate, or found never told), and endJob\'s', () => {
    const lines = members.flatMap((f) => read(f).split('\n').filter((l) => /event: 'end'/.test(l) && !/^\s*(\/\/|\*)/.test(l)).map((l) => `${f}: ${l.trim().slice(0, 80)}`))
    expect(lines).toHaveLength(5)
    // Four of a run that never started (nothing ran: its end is written before its answer): three in start (the host's own guards refused it, its spawn failed, its gate), one in endNeverStarted...
    expect(lines.filter((l) => /^host-exec-core\.ts: await endLineWritten\(audit\(\{ event: 'end', jobId: id, \.\.\.who, error: /.test(l))).toHaveLength(3)
    expect(lines.filter((l) => /^host-exec-core\.ts: await endLineWritten\(audit\(\{ event: 'end', jobId: job\.id, \.\.\.who, error: NEVER_/.test(l))).toHaveLength(1)
    // ... and the one endJob builds and awaits.
    expect(lines.filter((l) => /^host-exec-core\.ts: event: 'end', jobId: job\.id,/.test(l))).toHaveLength(1)
  })

  it('once how it ended is decided, nothing changes it: a stop, an update, a rollback and a dialog ask `over` first', () => {
    const src = read('host-exec-core.ts')
    expect(src).toContain('const over = (j: Job): boolean => j.endedAt !== null || j.ending === true')
    const stop = bodyOf(src, 'async function stop(j: Job,')
    expect(stop).toMatch(/^\s*if \(over\(j\) \|\| j\.pid === null\) return$/m)
    // A stop of a run whose end is decided waits for it to read ended, before it asks whether it is over.
    const waits = stop.indexOf('if (j.ending && j.endedAt === null) { await new Promise<void>((resolve) => { j.waiters.push(resolve) }); return }')
    expect(waits).toBeGreaterThan(0)
    expect(waits).toBeLessThan(stop.indexOf('if (over(j) || j.pid === null) return'))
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
    const asked = body.indexOf("const line = audit({ event: 'stopping', jobId: j.id, why })")
    const entry = body.indexOf('const entry = adopter.stopping(j.id, why)')
    const awaited = body.indexOf('const records = await Promise.all([endLineWritten(line), endLineWritten(entry)])')
    expect(asked).toBeGreaterThan(0)
    expect(entry).toBeGreaterThan(asked)
    expect(awaited).toBeGreaterThan(entry)
    // Only a process manager that is going does not wait.
    expect(body.slice(entry, awaited)).toMatch(/\n\s*if \(why !== 'daemon'\) \{\n\s*$/)
    // Each of the two is looked at, and the one that failed or was late is warned of by its name.
    expect(body.slice(awaited)).toMatch(/for \(const \[i, failed\] of records\.entries\(\)\) \{\n\s*if \(!failed\) continue\n[^\n]*record: i === 0 \? 'audit' : 'registry'/)
    // What an answer tells of the stop, and every signal, come after the line.
    for (const after of ['j.timedOut = true', 'j.killed = true', 'j.signalled = true', "deps.killGroup(pid, 'SIGKILL')", "deps.killGroup(pid, 'SIGTERM')"]) expect(body.indexOf(after), after).toBeGreaterThan(awaited)
    // It is the only place that signals a run's group with a stop's flags, and its callers are these.
    expect(src.match(/(?<![\w.])stop\(j(ob)?, '/g) ?? []).toHaveLength(5)
    expect(src.match(/void stop\(j(ob)?, '(timeout|blocked|daemon)'/g) ?? []).toHaveLength(4)
    const stopJob = bodyOf(src, 'async function stopJob(')
    expect(stopJob.indexOf("await stop(j, 'asked')")).toBeGreaterThan(0)
    expect(stopJob.indexOf('return await view(j)')).toBeGreaterThan(stopJob.indexOf("await stop(j, 'asked')"))
  })

  it('a run\'s group is signalled only from the places listed, each for its reason', () => {
    // Every call that signals a group in the modules of a run or a script: by the function it is in.
    const SITES: Record<string, { calls: number; why: string }> = {
      'host-exec-core.ts stop': { calls: 3, why: 'the one stop of a run: after its `stopping` line and entry (above)' },
      'host-exec-group.ts groupHas': { calls: 1, why: 'signal 0: whether a shell that exited left anything in its group' },
      'host-exec-group.ts stopGroup': { calls: 1, why: 'what a shell left in its group once it exited: the run is over, and its end line says leftBehind' },
      'host-exec-group.ts killStill': { calls: 1, why: 'the same, what is still there past its grace' },
      'host-exec-clt.ts loginPath': { calls: 1, why: 'the login shell asked for its PATH, past its time: no run' },
      'host-script-detached.ts follow': { calls: 3, why: 'a script\'s stop (its deadline, its output cap, a rollback): signal 0 then SIGKILL past its grace' },
      'host-script-detached.ts release': { calls: 1, why: 'a wrapper that will not be told to go: it ran nothing' },
      'host-script-core.ts runBoundedScript': { calls: 2, why: 'a script with pipes: its own stop and its group\'s leftovers' },
    }
    const found: Record<string, number> = {}
    for (const f of fs.readdirSync(providers).filter((n) => /^(host-exec-[\w-]+|host-script-[\w-]+|detached-[\w-]+)\.ts$/.test(n)).sort()) {
      const lines = read(f).split('\n')
      let fn = '(top)'
      for (const line of lines) {
        // The innermost named function a line is in, by the last declaration above it at an outer indent.
        const head = /^( {0,4})(?:export )?(?:async )?function (\w+)\(/.exec(line)
        if (head) fn = head[2]!
        if (/^\s*(\/\/|\*)/.test(line)) continue
        const n = (line.match(/\b\w+\.killGroup\(/g) ?? []).length
        if (n) found[`${f} ${fn}`] = (found[`${f} ${fn}`] ?? 0) + n
      }
    }
    expect(found, 'a group is signalled from a new place, or no longer from a listed one: a stop of a detached run goes through stop() (host-exec-core.ts), which writes why first').toEqual(Object.fromEntries(Object.entries(SITES).map(([k, v]) => [k, v.calls])))
    for (const [k, v] of Object.entries(SITES)) expect(v.why.length, k).toBeGreaterThan(20)
  })
})
