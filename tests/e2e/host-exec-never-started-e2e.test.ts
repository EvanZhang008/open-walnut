/**
 * A host_exec run whose process manager was gone before it told the run to go never ran, and a
 * REAL server tells the task that sent it exactly that (src/core/hosts/host-exec.ts neverStartedOf
 * and sameJob, host-exec-jobs.ts unknownJob): a read or a stop of it says it never started, why,
 * that nothing ran and that it may be run again, and the same job_id sent again runs the command,
 * once. 2026-12-18: the host's process manager said so, the server knew only `unknown_job`, and
 * the same job_id sent again was answered "already ran ... Nothing ran again", so a caller took
 * a command that never ran for run.
 *
 * What is held:
 *   - the read and the stop of such a run carry the host's reason as a field (`neverStarted`) and
 *     in their words, and Walnut's own record of the send goes with them;
 *   - the same job_id sent again runs it: with the lost call's place still held, and on a server
 *     that restarted since (only the id it wrote down is left). (Where the host first says it has
 *     a job by that id, a moment of its process manager's own start, a stand-in link holds it:
 *     tests/core/hosts/host-exec-resend.test.ts.)
 *   - only a run that started is kept from running twice: once it ran, the same id again is that
 *     run (`sameJob`), and runs nothing;
 *   - a read of it and the same job_id sent again at once: the host answers the read first (never
 *     started, as the id then was) and runs the second send, and the run that send started keeps
 *     its place and Walnut's record of it, whether the read's answer gets back while the send is
 *     still on its way or after it (2026-12-18 review: the read's answer took both away, so the
 *     run counted in no cap, and after a restart of the server the same id sent again, past the
 *     hour the host itself refuses an ended run's id, ran the command a second time);
 *   - another task reads none of it: that id is not its job, as before.
 *
 * Real: the server, the op executor, the grants, the record of sent ids, and the host's side: a
 * process manager in a process of its own (tests/helpers/host-exec-core-proc.ts) that kills itself
 * at a named moment of a run's start, and the next one on the same state dir. Fake: only the
 * transport to that host, which hands each exec.* command to the process manager alive there and
 * frames its answer as its daemon does (execFrame); a process manager that is gone is a dropped link.
 * It can hold one answer back on its way from the host until the test lets it go (holdAnswer): the
 * order two answers get back in is set that way, never by a sleep.
 *
 * MACHINE SAFETY: every path is a temp dir; the commands are sh builtins and sleep, each ending by
 * itself (a run that waits for a file gives up after a minute); the only signals are a helper
 * process's SIGKILL of itself and this file's of the helper processes it started (by their handles).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { guardedPath } from '../setup/exec-guard.js'
import { execFrame, startCoreProc, wrapperRuns, wrappersIn, type CoreProc } from '../helpers/host-exec-core-proc-client.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-exec-never-started-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import * as daemonConnections from '../../src/providers/daemon-connection.js'
import { NEVER_TOLD } from '../../src/providers/detached-run.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { resetHostExecForTest } from '../../src/core/hosts/host-exec.js'
import { resetHostJobsForTest, startedRun } from '../../src/core/hosts/host-exec-jobs.js'
import { resetSentIdsForTest, sentIdOf } from '../../src/core/hosts/host-exec-sent-ids.js'
import { running } from '../../src/core/hosts/host-exec-slots.js'
import * as sendCore from '../../src/core/sessions/session-send-core.js'

/** How long a host's process manager refuses the id of a run that ended (host-exec-core.ts KEEP_FINISHED_MS). */
const HOST_KEEPS_ENDED_MS = 60 * 60_000
const SID = 'host-exec-never-started-session'
const OTHER_SID = 'host-exec-never-started-other'
const HOST = 'Gate box'
let server: HttpServer | null = null
let port = 0
let taskId = ''
const hostRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-never-started-e2e-')))
const home = path.join(hostRoot, 'home')
const taskDirRoot = path.join(hostRoot, 'tasks')
const stateDir = path.join(hostRoot, 'state')
const spawnLog = path.join(hostRoot, 'spawned.log')
const PATH = guardedPath([], '/usr/bin:/bin')
const procs: ChildProcess[] = []
/** The process manager on the host now: every exec.* command goes to it. */
let pm: CoreProc | null = null
const sent: Array<{ cmd: string; params: Record<string, unknown> }> = []
/** Answers the link holds back on their way from the host (holdAnswer). */
const holds: Array<{ cmd: string; jobId: string; tellCame: () => void; released: Promise<void> }> = []
/**
 * The next `cmd` about `jobId` that goes to the host is answered by it as ever, and its answer
 * waits at the link: `came` settles once the host gave it, and `release()` lets it through.
 */
function holdAnswer(cmd: string, jobId: string): { came: Promise<void>; release: () => void } {
  let tellCame = () => {}
  const came = new Promise<void>((r) => { tellCame = r })
  let release = () => {}
  const released = new Promise<void>((r) => { release = r })
  holds.push({ cmd, jobId, tellCame, released })
  return { came, release }
}

type Answer = { status: number; body: Record<string, unknown> }
async function api(method: string, p: string, body?: unknown, sid = SID): Promise<Answer> {
  const r = await fetch(`http://127.0.0.1:${port}/api/v1${p}`, {
    method, headers: { 'Content-Type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await r.text()
  return { status: r.status, body: text ? JSON.parse(text) as Record<string, unknown> : {} }
}
const asTask = () => ({ apiBase: `http://127.0.0.1:${port}`, origin: LOCAL_ORIGIN, callerSid: SID })

/** The next process manager on the host's state dir: the one before it, when still there, is killed first (a restart). */
async function processManager(env: Record<string, string> = {}): Promise<CoreProc> {
  if (pm) await pm.kill()
  const d = await startCoreProc({ stateDir, taskDirRoot, home, env: { ...process.env, PATH, HOST_EXEC_PROC_SPAWN_LOG: spawnLog, ...env } })
  procs.push(d.proc)
  pm = d
  return d
}
/** A run's wrapper ended, as its process manager's spawn log names it: no process has its pid with the run's exit file on its command line. */
const wrapperGone = (id: string): Promise<void> => vi.waitFor(() => {
  const w = wrappersIn(spawnLog).find((x) => path.basename(x.exitFile).startsWith(`${id}.`))
  expect(w, `the wrapper of ${id}`).toBeDefined()
  expect(wrapperRuns(w!), `the wrapper ${w!.pid} of ${id} still runs`).toBe(false)
}, { timeout: 30_000, interval: 20 })
const runsOf = (id: string) => sent.filter((m) => m.cmd === 'exec.run' && m.params.jobId === id)
const readsOf = (id: string) => sent.filter((m) => m.cmd === 'exec.read' && m.params.jobId === id)
/** A command that says it ran (one line per run in `counter`) and prints one line. */
const commandOf = (counter: string, said: string) => `echo run >> '${counter}'; echo ${said}`
/** What a read or stop of a run that never started is answered, word for word. */
const neverStartedSaid = (id: string, verb: 'read' | 'stop' = 'read') => `Job ${id} never started on ${HOST}: ${NEVER_TOLD}. Nothing ran, so there is nothing to ${verb}: stop asking for it. `
  + `It may be run again: send its host_exec call once more (with "job_id":"${id}" or without job_id) once what stopped it is gone.`

/**
 * A call whose process manager dies before it tells the run to go: the link drops under the call,
 * the wrapper ends at its gate, and nothing ran. Then the next process manager is there.
 */
async function sendToOneThatDies(id: string, counter: string, said: string, env: Record<string, string>, command = commandOf(counter, said)): Promise<void> {
  const dying = await processManager(env)
  const first = await api('POST', '/hosts/gatebox/exec', { command, job_id: id, background: true })
  expect(first, `the call whose process manager died: ${JSON.stringify(first.body)}`).toMatchObject({ status: 503, body: { code: 'host_offline', mayHaveStarted: true, jobId: id } })
  await dying.exited
  await wrapperGone(id)
  expect(fs.existsSync(counter)).toBe(false)
  await processManager()
}

beforeAll(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  // A current daemon whose runs outlive it (host-exec-detach-v1), in front of the process manager alive now.
  const gatebox = {
    connected: true, hostKey: 'gatebox', connect: async () => {}, taskDirRoot,
    hasCapability: (c: string) => ['host-exec-v1', 'host-exec-v2', 'task-dir-v1', 'host-exec-wait-v1', 'host-exec-group-v1', 'host-exec-detach-v1'].includes(c),
    send: async (cmd: string, params: Record<string, unknown> = {}) => {
      sent.push({ cmd, params })
      if (!cmd.startsWith('exec.')) return { ok: false, error: `${cmd} failed: not in this fake` }
      if (!pm) throw new Error('socket closed')
      const i = holds.findIndex((h) => h.cmd === cmd && h.jobId === params.jobId)
      const hold = i === -1 ? null : holds.splice(i, 1)[0]!
      const answer = await execFrame(pm, cmd, params)
      if (hold) { hold.tellCame(); await hold.released }
      return answer
    },
  }
  // The callers' own host answers nothing.
  const devbox = { connected: true, hostKey: 'devbox', connect: async () => {}, hasCapability: () => false, send: async () => ({ ok: false, error: 'unknown command' }) }
  const fakes: Record<string, unknown> = { gatebox, devbox }
  const real = daemonConnections.getDaemonConnection
  vi.spyOn(daemonConnections, 'getDaemonConnection').mockImplementation(async (key, target) =>
    Object.hasOwn(fakes, key) ? fakes[key] as daemonConnections.DaemonConnection : real(key, target))
  vi.spyOn(sendCore, 'deliverToSession').mockImplementation((async () => ({ ok: true })) as never)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
  await updateConfig({ hosts: { devbox: { hostname: 'devbox.example' }, gatebox: { hostname: 'gatebox.example', label: HOST } } } as never)
  // Two tasks, each with a session on a registered host: they run on another registered host with no letter.
  const task = async (title: string, sid: string): Promise<string> => {
    const r = await api('POST', '/tasks', { title }, '')
    const id = String((r.body.task as { id?: string } | undefined)?.id ?? r.body.id)
    await createSessionRecord(sid, id, '', '/home/me/build', { host: 'devbox', title, initialProcessStatus: 'stopped' } as never)
    return id
  }
  taskId = await task('Deploy from the build box', SID)
  await task('Another task', OTHER_SID)
}, 120_000)

afterAll(async () => {
  for (const p of procs) { try { p.kill('SIGKILL') } catch { /* gone */ } }
  if (server) await stopServer()
  vi.restoreAllMocks()
  resetHostExecForTest()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  if (hostRoot.includes('walnut-never-started-e2e-')) fs.rmSync(hostRoot, { recursive: true, force: true })
})

describe('a host_exec run whose process manager was gone before it told the run to go, through a real server', { retry: 0 }, () => {
  it('a read and a stop of it say it never started, why, that nothing ran and that it may be run again; another task reads none of it; and the same job_id sent again runs it, once', async () => {
    const id = 'hx-e2e-never-told-read-01'
    const counter = path.join(hostRoot, 'read.runs')
    await sendToOneThatDies(id, counter, 'read-case', { HOST_EXEC_PROC_DIE_AT: 'spawned-after' })

    // Another task that runs commands there too, while Walnut still counts the run as the first task's: not its job, as before.
    expect(await api('POST', '/hosts/gatebox/exec', { command: 'true' }, OTHER_SID)).toMatchObject({ status: 200, body: { exitCode: 0 } })
    expect(await api('GET', `/hosts/gatebox/exec/${id}`, undefined, OTHER_SID)).toMatchObject({ status: 409, body: { code: 'job_id_taken' } })

    // Its own task: never started, why, nothing ran, and it may be run again. Without Walnut's memory of
    // having started it (lost at a restart; the id it wrote down stays), a read that waits holds an unknown
    // id for a start still on its way (readOnceKnown): not this one, so the host is asked once.
    resetHostJobsForTest()
    const read = await api('GET', `/hosts/gatebox/exec/${id}?wait_ms=20000`)
    expect(read).toMatchObject({ status: 404, body: { code: 'unknown_job', final: true, jobId: id, neverStarted: NEVER_TOLD } })
    expect(read.body.error).toBe(neverStartedSaid(id))
    expect(read.body).not.toHaveProperty('repeats')
    expect(readsOf(id)).toHaveLength(1)
    // Walnut's own record of that send went with the answer: the id is as one never sent.
    expect(await sentIdOf(id)).toBeUndefined()
    // Asked again, and through the tool: the same, said as a repeat.
    expect(await api('GET', `/hosts/gatebox/exec/${id}`)).toMatchObject({ status: 404, body: { code: 'unknown_job', final: true, neverStarted: NEVER_TOLD, error: neverStartedSaid(id), repeats: 1 } })
    const viaOp = await executeOp('host_exec_read', { host: 'gatebox', job_id: id }, asTask())
    expect(viaOp).toMatchObject({ ok: false, status: 404, code: 'unknown_job' })
    expect(JSON.stringify(viaOp)).toContain(`Job ${id} never started on ${HOST}: ${NEVER_TOLD}. Nothing ran`)
    // A stop of it: the same fact, of a stop.
    expect(await api('POST', `/hosts/gatebox/exec/${id}/stop`)).toMatchObject({ status: 404, body: { code: 'unknown_job', final: true, neverStarted: NEVER_TOLD, error: neverStartedSaid(id, 'stop') } })
    // Another task still reads no such thing: no job of its own, and not a word of why.
    const others = await api('GET', `/hosts/gatebox/exec/${id}`, undefined, OTHER_SID)
    expect(others).toMatchObject({ status: 404, body: { code: 'unknown_job' } })
    expect(others.body).not.toHaveProperty('neverStarted')
    expect(String(others.body.error)).not.toContain('never started')
    expect(fs.existsSync(counter)).toBe(false)

    // What the answer says to do works: the same call again, with its job_id, runs the command.
    const again = await api('POST', '/hosts/gatebox/exec', { command: commandOf(counter, 'read-case'), job_id: id })
    expect(again).toMatchObject({ status: 200, body: { jobId: id, running: false, exitCode: 0, output: 'read-case\n' } })
    expect(again.body).not.toHaveProperty('sameJob')
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    // And now it is a run that started: the same id once more is that run, and runs nothing.
    expect(await api('POST', '/hosts/gatebox/exec', { command: commandOf(counter, 'read-case'), job_id: id })).toMatchObject({ status: 200, body: { jobId: id, sameJob: true, output: 'read-case\n' } })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(runsOf(id)).toHaveLength(2)
  }, 120_000)

  it('the same job_id sent again runs the command and says the earlier send never started: with the lost call\'s place still held, and on a server that restarted since', async () => {
    // 1. Sent again right away: Walnut still holds the lost call's place for the run.
    const held = 'hx-e2e-never-told-resend-01'
    const heldRuns = path.join(hostRoot, 'resend-held.runs')
    await sendToOneThatDies(held, heldRuns, 'held-case', { HOST_EXEC_PROC_DIE_AT: 'spawned-before', HOST_EXEC_PROC_RECORDS: 'line-first' })
    // Another task may not take the id meanwhile, as before.
    expect(await api('POST', '/hosts/gatebox/exec', { command: 'true', job_id: held }, OTHER_SID)).toMatchObject({ status: 409, body: { code: 'job_id_taken' } })
    const again = await api('POST', '/hosts/gatebox/exec', { command: commandOf(heldRuns, 'held-case'), job_id: held })
    expect(again, JSON.stringify(again.body)).toMatchObject({ status: 200, body: { jobId: held, running: false, exitCode: 0, output: 'held-case\n', earlierNeverStarted: NEVER_TOLD } })
    expect(again.body).not.toHaveProperty('sameJob')
    expect(fs.readFileSync(heldRuns, 'utf8')).toBe('run\n')
    // Only a run that started is kept from running twice: this one started, so the id again is that run, and the tool says so.
    const once = await executeOp('host_exec', { host: 'gatebox', command: commandOf(heldRuns, 'held-case'), job_id: held }, asTask()) as { ok: boolean; result: Record<string, unknown> }
    expect(once).toMatchObject({ ok: true, result: { sameJob: true, output: 'held-case\n' } })
    expect(String(once.result.outcome)).toContain('it did not run again')
    expect(fs.readFileSync(heldRuns, 'utf8')).toBe('run\n')
    expect(runsOf(held)).toHaveLength(2)

    // 2. On a server that restarted since: of that send it has only the id it wrote down before it sent it.
    const restarted = 'hx-e2e-never-told-resend-02'
    const restartedRuns = path.join(hostRoot, 'resend-restarted.runs')
    await sendToOneThatDies(restarted, restartedRuns, 'restarted-case', { HOST_EXEC_PROC_DIE_AT: 'spawned-after' })
    resetHostExecForTest()
    resetHostJobsForTest()
    resetSentIdsForTest()
    expect(await sentIdOf(restarted)).toMatchObject({ jobId: restarted, taskId })
    // 2026-12-18: this answered 409 job_gone, "already ran for this task ... Nothing ran again".
    const viaOp = await executeOp('host_exec', { host: 'gatebox', command: commandOf(restartedRuns, 'restarted-case'), job_id: restarted }, asTask()) as { ok: boolean; result: Record<string, unknown> }
    expect(viaOp, JSON.stringify(viaOp)).toMatchObject({ ok: true, result: { jobId: restarted, running: false, exitCode: 0, output: 'restarted-case\n', earlierNeverStarted: NEVER_TOLD } })
    expect(String(viaOp.result.outcome)).toContain(`An earlier call sent this job_id and its run never started there (${NEVER_TOLD}), so nothing ran then: this call ran the command.`)
    expect(fs.readFileSync(restartedRuns, 'utf8')).toBe('run\n')
    expect(runsOf(restarted)).toHaveLength(2)
  }, 180_000)

  /**
   * A run that never started, then a read of it and the same call sent again at once. The host
   * answers the read first (never started, as the id then was), and runs the second send. The
   * read's answer gets back last: `late`, after the send was answered; else while the send's own
   * answer is still on its way. The run goes on until `gate` is there (a minute at most), so what
   * Walnut holds of it is looked at while it runs (`look`; without it only the answers are). Returns
   * the call's command.
   */
  async function readAndSentAgainAtOnce(id: string, counter: string, gate: string, said: string, late: boolean, look = true): Promise<string> {
    const command = `echo run >> '${counter}'; i=0; while [ ! -e '${gate}' ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done; echo ${said}`
    await sendToOneThatDies(id, counter, said, { HOST_EXEC_PROC_DIE_AT: 'spawned-after' }, command)
    const held = { place: () => running.get(id), run: () => startedRun(id), sent: () => sentIdOf(id) }
    // What the lost call left: its place (the run may have started, for all Walnut knows), the run among the task's, the id on disk.
    expect(held.place(), 'the lost call\'s place').toMatchObject({ taskId })
    expect(await held.sent()).toMatchObject({ jobId: id, taskId })
    // The host has found it never told by now: asked of its process manager itself, with a wait, past
    // the server. (For the moment between its adoption there and its wrapper's word being read, a
    // read that does not wait is answered with a run that goes.)
    await expect(pm!.ask('read', { jobId: id, taskId, wait: 20_000 })).rejects.toMatchObject({ code: 'unknown_job', data: { neverStarted: NEVER_TOLD } })

    const readAnswer = holdAnswer('exec.read', id)
    const reading = api('GET', `/hosts/gatebox/exec/${id}`)
    await readAnswer.came
    const runAnswer = late ? null : holdAnswer('exec.run', id)
    const sending = api('POST', '/hosts/gatebox/exec', { command, job_id: id, background: true })
    // The run is on the host: started by it (its answer on its way back), or answered.
    if (runAnswer) await runAnswer.came
    else expect(await sending, 'the same call sent again').toMatchObject({ status: 200, body: { jobId: id, running: true, earlierNeverStarted: NEVER_TOLD } })
    await vi.waitFor(() => expect(fs.readFileSync(counter, 'utf8')).toBe('run\n'), { timeout: 30_000, interval: 20 })

    // The read's answer gets back now. It was true of the id when the host gave it, and it is said as given.
    readAnswer.release()
    const read = await reading
    expect(read).toMatchObject({ status: 404, body: { code: 'unknown_job', final: true, jobId: id, neverStarted: NEVER_TOLD } })
    expect(read.body.error).toBe(neverStartedSaid(id))
    // It took nothing of the run that goes: its place in the caps and the id on disk are that run's.
    if (look) {
      expect(held.place(), 'the place of the run that goes, after the read was answered').toMatchObject({ taskId })
      expect(await held.sent(), 'the id on disk, after the read was answered').toMatchObject({ jobId: id, taskId })
    }
    if (runAnswer) {
      runAnswer.release()
      expect(await sending, 'the same call sent again').toMatchObject({ status: 200, body: { jobId: id, running: true, earlierNeverStarted: NEVER_TOLD } })
    }
    if (look) {
      expect(held.place(), 'the place of the run that goes').toMatchObject({ taskId })
      expect(held.run(), 'the run among its task\'s').toMatchObject({ jobId: id, taskId })
      expect(await held.sent(), 'the id on disk').toMatchObject({ jobId: id, taskId })
    }
    return command
  }
  /** The run that waits for `gate` ends, and its read says so. */
  async function letEnd(id: string, gate: string, said: string): Promise<void> {
    fs.writeFileSync(gate, '')
    expect(await api('GET', `/hosts/gatebox/exec/${id}?wait_ms=30000`)).toMatchObject({ status: 200, body: { jobId: id, running: false, exitCode: 0, output: `${said}\n` } })
  }

  it('a read of it and the same job_id sent again at once: the run the second call starts keeps its place and its record, whether the read is answered while that send is on its way or after it', async () => {
    for (const [n, late] of [false, true].entries()) {
      const id = `hx-e2e-never-told-both-0${n + 1}`
      const counter = path.join(hostRoot, `both-${n + 1}.runs`)
      const gate = path.join(hostRoot, `both-${n + 1}.gate`)
      try {
        const command = await readAndSentAgainAtOnce(id, counter, gate, `both-${n + 1}`, late)
        // While it runs, the id again is that run, and runs nothing.
        expect(await api('POST', '/hosts/gatebox/exec', { command, job_id: id, background: true })).toMatchObject({ status: 200, body: { jobId: id, sameJob: true, running: true } })
      } finally {
        fs.writeFileSync(gate, '')
      }
      await letEnd(id, gate, `both-${n + 1}`)
      expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
      expect(runsOf(id)).toHaveLength(2)
    }
  }, 240_000)

  it('after that, the server restarted and the host an hour past the run\'s end, the same job_id sent again is that run: the command does not run a second time', async () => {
    const id = 'hx-e2e-never-told-kept-01'
    const counter = path.join(hostRoot, 'kept.runs')
    const gate = path.join(hostRoot, 'kept.gate')
    // What the host does by itself with an id whose run ended over an hour ago: one it ran with no call of the server's.
    const hostOnly = { jobId: 'hx-e2e-never-told-host-01', taskId, command: `echo run >> '${path.join(hostRoot, 'host-only.runs')}'`, background: true }
    let command = ''
    try {
      // What Walnut holds of the run is the case above's to look at: here, what its task sees of it afterwards.
      command = await readAndSentAgainAtOnce(id, counter, gate, 'kept-case', true, false)
    } finally {
      fs.writeFileSync(gate, '')
    }
    await letEnd(id, gate, 'kept-case')
    await pm!.ask('run', hostOnly)
    expect(await pm!.ask('read', { jobId: hostOnly.jobId, taskId, wait: 30_000 })).toMatchObject({ running: false, exitCode: 0 })

    // The server restarts: of the run it has only the id it wrote down before it sent it.
    resetHostExecForTest()
    resetHostJobsForTest()
    resetSentIdsForTest()
    // The host, an hour and a minute later: its process manager refuses the id of a run it holds or
    // that ended within the hour, and from then on takes the id for a new run.
    const later = await processManager({ HOST_EXEC_PROC_CLOCK_OFFSET: String(HOST_KEEPS_ENDED_MS + 60_000) })
    await later.ask('run', hostOnly)
    expect(await later.ask('read', { jobId: hostOnly.jobId, taskId, wait: 30_000 })).toMatchObject({ running: false, exitCode: 0 })
    expect(fs.readFileSync(path.join(hostRoot, 'host-only.runs'), 'utf8'), 'the host alone runs an id again once its run ended over an hour ago').toBe('run\nrun\n')

    // So it is Walnut's record that keeps this command from running twice (2026-12-18 review: the read's
    // answer had taken the id off that record, and this call ran the command again).
    const again = await api('POST', '/hosts/gatebox/exec', { command, job_id: id })
    expect(fs.readFileSync(counter, 'utf8'), `the command's runs, the same call sent again being answered ${JSON.stringify(again.body)}`).toBe('run\n')
    expect(again, JSON.stringify(again.body)).toMatchObject({ status: 200, body: { jobId: id, sameJob: true, running: false, exitCode: 0, output: 'kept-case\n' } })
    expect(runsOf(id)).toHaveLength(2)
    expect(await sentIdOf(id), 'the id of the run that ran, on disk').toMatchObject({ jobId: id, taskId })
  }, 240_000)
})
