/**
 * A host_exec job outlives the daemon that ran it (src/providers/host-exec-recall.ts).
 * 2026-11-16: a task's test run on a dev box ended, the daemon was updated, and every read of
 * the finished run answered 404 `unknown_job` for half an hour, though its log and its audit end
 * line were on disk. Here one core runs jobs and a second core on the same state dir (the new
 * daemon) answers for them.
 *
 * The class guard: the job a new daemon reads back must answer exactly as the one that ran it
 * did, field for field, so a field added to JobView that the audit does not carry fails here.
 *
 * MACHINE SAFETY: every path is a temp dir; the commands are sh builtins (echo, exit) only.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { testMatcherStart } from '../helpers/wait-matcher.js'
import { createHostExec, READ_BACK_FINISHED_MS, type HostExecDeps } from '../../src/providers/host-exec-core.js'
import { NEVER_TOLD, exitFileOf } from '../../src/providers/detached-run.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-recall-')))
const stateDir = path.join(root, 'state')
const taskDirRoot = path.join(root, 'tasks')
const auditFile = path.join(stateDir, 'host-exec-audit.jsonl')
const TASK = 'recall-task-1'
const cores: Array<ReturnType<typeof createHostExec>> = []

function daemon(extra: Partial<HostExecDeps> = {}) {
  const core = createHostExec({
    spawn, killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
    shell: '/bin/sh', home: root, taskDirRoot, stateDir,
    env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: root }, promptProbe: null, matcher: testMatcherStart(), ...extra,
  })
  cores.push(core)
  return core
}

afterAll(async () => {
  for (const c of cores) {
    for (const j of (await c.list()).jobs) if (j.running) await c.kill({ jobId: j.jobId }).catch(() => {})
    c.close()
  }
  if (root.includes('walnut-host-exec-recall-')) fs.rmSync(root, { recursive: true, force: true })
})

async function ended(core: ReturnType<typeof createHostExec>, jobId: string) {
  const t0 = Date.now()
  for (;;) {
    const j = await core.read({ jobId, taskId: TASK })
    if (!j.running || Date.now() - t0 > 10_000) return j
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** Audit lines as an older or a lost daemon left them (a string goes in as it is: a torn line). */
function appendAudit(lines: Array<Record<string, unknown> | string>): void {
  fs.mkdirSync(stateDir, { recursive: true })
  fs.appendFileSync(auditFile, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n')
}

describe('a job read back after a daemon swap', () => {
  it('answers a finished run exactly as the daemon that ran it did', async () => {
    const before = daemon()
    await before.run({ jobId: 'hx-recall-done-01', taskId: TASK, command: 'echo APPLIED; echo PW_DONE; exit 3', background: true })
    const old = await ended(before, 'hx-recall-done-01')
    expect(old.exitCode).toBe(3)

    const after = daemon()
    const now = await after.read({ jobId: 'hx-recall-done-01', taskId: TASK })
    // Field for field: a JobView field the audit forgets is a regression of this class.
    expect(now).toEqual(old)
    expect(now.output).toContain('PW_DONE')

    // A wait_for over its output holds at once (the 2026-11-16 caller waited on PW_DONE).
    const waited = await after.read({ jobId: 'hx-recall-done-01', taskId: TASK, until: { output: 'PW_DONE' }, wait: 2_000 })
    expect(waited.waitedFor?.matched).toBe('output')

    // Its task lists it; another task neither lists nor reads it.
    expect((await after.list({ taskId: TASK })).jobs.map((j) => j.jobId)).toContain('hx-recall-done-01')
    expect((await after.list({ taskId: 'someone-else' })).jobs.map((j) => j.jobId)).not.toContain('hx-recall-done-01')
    await expect(after.read({ jobId: 'hx-recall-done-01', taskId: 'someone-else' })).rejects.toMatchObject({ code: 'unknown_job' })

    // The same id again never runs a second time; a stop changes nothing; it never counts as running.
    await expect(after.run({ jobId: 'hx-recall-done-01', taskId: TASK, command: 'echo again', background: true })).rejects.toMatchObject({ code: 'job_exists' })
    expect((await after.kill({ jobId: 'hx-recall-done-01', taskId: TASK })).exitCode).toBe(3)
    expect(after.running()).toBe(0)
  })

  it('answers a resumable run (exec.run resumable) field for field too: it still says resumable', async () => {
    const before = daemon()
    await before.run({ jobId: 'hx-recall-resumable-01', taskId: TASK, command: 'echo waited; exit 0', background: true, resumable: true })
    const old = await ended(before, 'hx-recall-resumable-01')
    expect(old).toMatchObject({ running: false, exitCode: 0, resumable: true })
    expect(await daemon().read({ jobId: 'hx-recall-resumable-01', taskId: TASK })).toEqual(old)
  })

  it('answers a run that hit its deadline, and one host_exec_stop ended, field for field too', async () => {
    const before = daemon()
    await before.run({ jobId: 'hx-recall-deadline-01', taskId: TASK, command: 'echo started; sleep 30', background: true, timeoutMs: 300 })
    await before.run({ jobId: 'hx-recall-stopped-01', taskId: TASK, command: 'echo started; sleep 30', background: true })
    await before.kill({ jobId: 'hx-recall-stopped-01', taskId: TASK })
    const deadline = await ended(before, 'hx-recall-deadline-01')
    const stopped = await ended(before, 'hx-recall-stopped-01')
    expect(deadline.timedOut).toBe(true)
    expect(stopped.killed).toBe(true)
    const after = daemon()
    expect(await after.read({ jobId: 'hx-recall-deadline-01', taskId: TASK })).toEqual(deadline)
    expect(await after.read({ jobId: 'hx-recall-stopped-01', taskId: TASK })).toEqual(stopped)
  })

  it('leaves a run whose daemon still lives to that daemon, and tells a forced update from host_exec_stop', async () => {
    const t = Date.now()
    appendAudit([
      { at: new Date(t).toISOString(), event: 'start', jobId: 'hx-recall-alive-01', taskId: TASK, daemonPid: 424242, cwd: root, command: 'x', logFile: path.join(root, 'alive.log') },
      { at: new Date(t).toISOString(), event: 'start', jobId: 'hx-recall-update-01', taskId: TASK, daemonPid: 434343, cwd: root, command: 'x', logFile: path.join(root, 'update.log') },
      { at: new Date(t + 5).toISOString(), event: 'ended-by-update', jobId: 'hx-recall-update-01', taskId: TASK },
      { at: new Date(t + 9).toISOString(), event: 'end', jobId: 'hx-recall-update-01', exitCode: null, signal: 'SIGTERM', timedOut: false, killed: true, ms: 9, bytes: 0 },
    ])
    const alive = new Set([424242])
    const after = daemon({ pidAlive: (pid) => alive.has(pid) })
    await expect(after.read({ jobId: 'hx-recall-alive-01', taskId: TASK })).rejects.toMatchObject({ code: 'unknown_job' })
    alive.clear()
    expect(await after.read({ jobId: 'hx-recall-alive-01', taskId: TASK })).toMatchObject({ running: false, daemonEnded: true })
    expect(await after.read({ jobId: 'hx-recall-update-01', taskId: TASK })).toMatchObject({ running: false, killed: false, signal: 'SIGTERM', daemonEnded: true })
  })

  it('reads a run its daemon never saw end as ended with that daemon, and never holds an update', async () => {
    const dir = path.join(taskDirRoot, TASK, 'host-exec')
    fs.mkdirSync(dir, { recursive: true })
    const logFile = path.join(dir, 'hx-recall-lost-01.log')
    fs.writeFileSync(logFile, 'half way\n')
    appendAudit([{ at: new Date().toISOString(), event: 'start', jobId: 'hx-recall-lost-01', task: TASK, host: 'x', taskId: TASK, cwd: root, command: 'sleep 600', background: true, timeoutMs: 7_200_000, shell: 'bash', logFile, taskDir: path.join(taskDirRoot, TASK) }])
    const after = daemon()
    const j = await after.read({ jobId: 'hx-recall-lost-01', taskId: TASK })
    expect(j).toMatchObject({ running: false, exitCode: null, daemonEnded: true, output: 'half way\n' })
    expect(after.running()).toBe(0)
    expect(after.active()).toEqual([])
  })

  it('reads a detached run whose daemon went before its pid was written by its exit file: ended with that status, not by its daemon', async () => {
    const dir = path.join(taskDirRoot, TASK, 'host-exec')
    fs.mkdirSync(dir, { recursive: true })
    const at = new Date().toISOString()
    const startOf = (jobId: string, logFile: string) => ({ at, event: 'start', jobId, task: TASK, host: 'x', taskId: TASK, cwd: root, command: 'make deploy', background: true, timeoutMs: 7_200_000, shell: 'bash', logFile, taskDir: path.join(taskDirRoot, TASK), detach: true, exitFile: exitFileOf(logFile) })
    // It ran and ended (its wrapper wrote 3); no 'spawned' line reached the audit.
    const ran = path.join(dir, 'hx-recall-nopid-01.log')
    fs.writeFileSync(ran, 'deployed\n')
    fs.writeFileSync(exitFileOf(ran), '3\n')
    // No exit file: as before, ended with its daemon.
    const gone = path.join(dir, 'hx-recall-nopid-02.log')
    fs.writeFileSync(gone, '')
    appendAudit([startOf('hx-recall-nopid-01', ran), startOf('hx-recall-nopid-02', gone)])
    const after = daemon()
    const j = await after.read({ jobId: 'hx-recall-nopid-01', taskId: TASK })
    expect(j).toMatchObject({ running: false, exitCode: 3, output: 'deployed\n' })
    expect(j.daemonEnded).toBeUndefined()
    expect(await after.read({ jobId: 'hx-recall-nopid-02', taskId: TASK })).toMatchObject({ running: false, exitCode: null, daemonEnded: true })
  })

  it('reads an audit line written before the start line named its task and log', async () => {
    const dir = path.join(taskDirRoot, TASK, 'host-exec')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'hx-recall-old-01.log'), 'PW_DONE\n')
    const at = Date.now() - 5_000
    appendAudit([
      { at: new Date(at).toISOString(), event: 'start', jobId: 'hx-recall-old-01', task: TASK, host: '__local__', cwd: root, command: 'x', background: true, timeoutMs: 7_200_000, shell: 'bash' },
      '{"at":"torn',
      { at: new Date(at + 1_000).toISOString(), event: 'end', jobId: 'hx-recall-old-01', task: TASK, host: '__local__', exitCode: 0, signal: null, timedOut: false, killed: false, ms: 1_000, bytes: 8 },
    ])
    const j = await daemon().read({ jobId: 'hx-recall-old-01', taskId: TASK })
    expect(j).toMatchObject({ running: false, exitCode: 0, ms: 1_000, taskId: TASK, output: 'PW_DONE\n' })
    expect(j.daemonEnded).toBeUndefined()
  })

  // 2026-12-15: a test run ended while the Mac that read it slept 80 min; the read at the wake
  // answered unknown_job though the run's end line and log were on disk. A finished run read by its
  // id is answered for up to a day (READ_BACK_FINISHED_MS); it is listed only for the hour, as before.
  it('answers a finished run read by its id for a day, lists it only for the hour, and skips a run that never started', async () => {
    const t = Date.now()
    appendAudit([
      { at: new Date(t).toISOString(), event: 'start', jobId: 'hx-recall-aged-01', taskId: TASK, cwd: root, command: 'x', logFile: path.join(root, 'none.log') },
      { at: new Date(t + 10).toISOString(), event: 'end', jobId: 'hx-recall-aged-01', exitCode: 0, ms: 10, bytes: 0 },
      { at: new Date(t).toISOString(), event: 'start', jobId: 'hx-recall-nospawn-01', taskId: TASK, cwd: root, command: 'x' },
      { at: new Date(t).toISOString(), event: 'end', jobId: 'hx-recall-nospawn-01', error: 'spawn ENOENT' },
    ])
    expect((await daemon().read({ jobId: 'hx-recall-aged-01', taskId: TASK })).exitCode).toBe(0)
    const later = daemon({ now: () => t + 81 * 60_000 })
    expect((await later.read({ jobId: 'hx-recall-aged-01', taskId: TASK })).exitCode).toBe(0)
    expect((await later.list()).jobs.map((j) => j.jobId)).not.toContain('hx-recall-aged-01')
    const nextDay = daemon({ now: () => t + READ_BACK_FINISHED_MS + 61_000 })
    await expect(nextDay.read({ jobId: 'hx-recall-aged-01', taskId: TASK })).rejects.toMatchObject({ code: 'unknown_job', message: expect.stringContaining('answered for up to a day after it ended') })
    await expect(daemon().read({ jobId: 'hx-recall-nospawn-01', taskId: TASK })).rejects.toMatchObject({ code: 'unknown_job' })
  })

  it('the daemon that ran it: past the hour it drops the run from memory, and a read by its id still answers it from the audit', async () => {
    let shift = 0
    const core = daemon({ now: () => Date.now() + shift })
    await core.run({ jobId: 'hx-recall-slept-01', taskId: TASK, command: 'echo SLEPT_DONE; exit 4', background: true })
    expect((await ended(core, 'hx-recall-slept-01')).exitCode).toBe(4)
    // The reader's machine sleeps 81 min; another run's start prunes this daemon's finished jobs.
    shift = 81 * 60_000
    await core.run({ jobId: 'hx-recall-slept-02', taskId: TASK, command: 'echo next', background: true })
    await ended(core, 'hx-recall-slept-02')
    const back = await core.read({ jobId: 'hx-recall-slept-01', taskId: TASK })
    expect(back.exitCode).toBe(4)
    expect(back.output).toContain('SLEPT_DONE')
    expect((await core.list({ taskId: TASK })).jobs.map((j) => j.jobId)).not.toContain('hx-recall-slept-01')
    // Its id is taken only for the hour, as before: a run again under it starts anew.
    await core.run({ jobId: 'hx-recall-slept-01', taskId: TASK, command: 'echo AGAIN', background: true })
    const again = await ended(core, 'hx-recall-slept-01')
    expect(again.exitCode).toBe(0)
    expect(again.output).toContain('AGAIN')
  })

  it('a run with no end line (its daemon stopped under it) is not read back past the hour', async () => {
    const t = Date.now()
    appendAudit([{ at: new Date(t).toISOString(), startedAt: t, timeoutMs: 1_000, event: 'start', jobId: 'hx-recall-noend-01', taskId: TASK, cwd: root, command: 'x', logFile: path.join(root, 'none.log') }])
    const later = daemon({ now: () => t + 3 * 60 * 60_000 })
    await expect(later.read({ jobId: 'hx-recall-noend-01', taskId: TASK })).rejects.toMatchObject({ code: 'unknown_job' })
  })

  it('sees what the old daemon writes after the new one first looked, a line written in two parts included', async () => {
    const after = daemon()
    await after.list()
    const before = daemon()
    await before.run({ jobId: 'hx-recall-late-01', taskId: TASK, command: 'echo late', background: true })
    // While the old daemon runs it, its start line alone is there: the new daemon reads it as its own
    // read would after a crash, never as running here.
    expect(after.running()).toBe(0)
    const old = await ended(before, 'hx-recall-late-01')
    expect(await after.read({ jobId: 'hx-recall-late-01', taskId: TASK })).toEqual(old)

    const t = Date.now()
    const line = JSON.stringify({ at: new Date(t).toISOString(), event: 'start', jobId: 'hx-recall-torn-01', taskId: TASK, cwd: root, command: 'x', logFile: path.join(root, 'torn.log') })
    fs.appendFileSync(auditFile, line.slice(0, 40))
    await expect(after.read({ jobId: 'hx-recall-torn-01', taskId: TASK })).rejects.toMatchObject({ code: 'unknown_job' })
    fs.appendFileSync(auditFile, line.slice(40) + '\n' + JSON.stringify({ at: new Date(t + 5).toISOString(), event: 'end', jobId: 'hx-recall-torn-01', exitCode: 7, ms: 5, bytes: 0 }) + '\n')
    expect((await after.read({ jobId: 'hx-recall-torn-01', taskId: TASK })).exitCode).toBe(7)
  })
})

describe('a detached run on record whose wrapper ended at its gate, read by the next daemon', () => {
  /** The pid of a process of this test that ended and was reaped: nobody's now. */
  const deadPid = (): Promise<number> => new Promise((resolve, reject) => {
    const p = spawn('/bin/sh', ['-c', ':'], { stdio: 'ignore' })
    p.once('error', reject)
    p.once('exit', () => resolve(p.pid!))
  })

  it('every read answers that it never started, however the reads and the daemon\'s own looks overlap, and it is adopted and ended once', async () => {
    // A state of its own: every daemon of this file is one process, and each would take the run for its own to adopt.
    const state = path.join(root, 'state-never-told')
    const audit = path.join(state, 'host-exec-audit.jsonl')
    const dir = path.join(taskDirRoot, TASK, 'host-exec')
    fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(state, { recursive: true })
    const id = 'hx-recall-never-told-01'
    const logFile = path.join(dir, `${id}.log`)
    fs.writeFileSync(logFile, '')
    const [wrapper, starter] = [await deadPid(), await deadPid()]
    const now = Date.now()
    const at = new Date(now).toISOString()
    // As its process manager, killed before the word, and its wrapper left it: a start line, its pid on record, and the wrapper's own word beside its exit file.
    fs.writeFileSync(`${exitFileOf(logFile)}.refused`, `${wrapper}\n`)
    fs.writeFileSync(audit, [
      { at, event: 'start', jobId: id, task: TASK, host: 'x', taskId: TASK, startedAt: now, daemonPid: starter, cwd: root, command: 'make deploy', background: true, timeoutMs: 7_200_000, shell: 'bash', logFile, taskDir: path.join(taskDirRoot, TASK), detach: true, exitFile: exitFileOf(logFile) },
      { at, event: 'spawned', jobId: id, pid: wrapper, daemonPid: starter },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n')
    const linesOf = (event: string) => fs.readFileSync(audit, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.jobId === id && l.event === event)

    const after = daemon({ stateDir: state })
    const read = (wait?: number, taskId = TASK) => after.read({ jobId: id, taskId, ...(wait ? { wait } : {}) }).then((v) => ({ running: v.running, signal: v.signal }), (err: Error & { code?: string; data?: { neverStarted?: unknown } }) => ({ code: err.code, message: err.message, neverStarted: err.data?.neverStarted }))
    // Why is in the words and, for the server, in a field of the answer.
    const NEVER = { code: 'unknown_job', message: `no job ${id} on this host: it never started (${NEVER_TOLD}), so nothing ran and it may be run again`, neverStarted: NEVER_TOLD }
    // At once, as the daemon's first looks at the audit and the registry are still under way; then one after another.
    // 2026-12-18: a look whose list was older than the run's end adopted it again, and a read right after "never started" said it ran.
    expect(await Promise.all(Array.from({ length: 8 }, () => read(5_000)))).toEqual(Array.from({ length: 8 }, () => NEVER))
    for (let i = 0; i < 8; i++) expect(await read()).toEqual(NEVER)
    // Another task's read of the id says none of it: no job of its own, in the words every unknown id gets.
    expect(await read(undefined, 'another-task-1')).toEqual({ code: 'unknown_job', message: expect.stringMatching(new RegExp(`^no job ${id} on this host \\(a finished job `)), neverStarted: undefined })
    expect(linesOf('adopted')).toHaveLength(1)
    const end = linesOf('end')
    expect(end).toHaveLength(1)
    expect(end[0]).toMatchObject({ error: NEVER_TOLD })
    expect('ms' in end[0]!).toBe(false)
    // The id may run again, and does.
    await after.run({ jobId: id, taskId: TASK, command: 'echo again', background: true })
    expect(await ended(after, id)).toMatchObject({ running: false, exitCode: 0, output: 'again\n' })
  })
})

