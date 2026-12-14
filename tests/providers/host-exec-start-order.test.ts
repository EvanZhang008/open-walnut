/**
 * A host_exec run's start is off the event loop (src/providers/host-exec-core.ts start, the task
 * directory's marker, the audit line, the run log; 2026-12-14: a stall flight record of the
 * server's loop had appendFileSync under audit, openSync under openRunLog and writeFileSync under
 * writeMarker below a run's start). What the change could break, held here: the start line is in
 * the audit and the run log is there (open) before the child is spawned, lines keep their order,
 * the whole output is in the log when the run answers, a refused spawn's end line is written
 * before its answer, and a detached run an earlier daemon left is adopted exactly once however
 * many reads ask for it at the same moment.
 *
 * MACHINE SAFETY: every path is a temp dir; the commands are sh builtins (echo, printf, exit) and sleep.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { createHostExec, type HostExecDeps } from '../../src/providers/host-exec-core.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-start-order-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const TASK = 'start-order-task'
fs.mkdirSync(home, { recursive: true })
const cores: Array<ReturnType<typeof createHostExec>> = []
const groups = new Set<number>()

afterAll(async () => {
  for (const c of cores) c.close()
  for (const g of groups) { if (g > 1) { try { process.kill(-g, 'SIGKILL') } catch { /* gone */ } } }
  if (root.includes('walnut-host-exec-start-order-')) fs.rmSync(root, { recursive: true, force: true })
})

type Line = Record<string, unknown>
const auditOf = (stateDir: string): Line[] => {
  try { return fs.readFileSync(path.join(stateDir, 'host-exec-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) } catch { return [] }
}

function core(stateDir: string, extra: Partial<HostExecDeps> = {}) {
  const c = createHostExec({
    spawn, killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
    shell: '/bin/sh', home, taskDirRoot, stateDir, env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home }, promptProbe: null, ...extra,
  })
  cores.push(c)
  return c
}

describe('a host_exec run\'s start', () => {
  it('writes its start line and opens its log before the spawn, and its output is whole when it answers', async () => {
    const stateDir = path.join(root, 'state-order')
    const seen: Array<{ lastLine: Line | undefined; log: string | null; stdio: unknown }> = []
    const c = core(stateDir, {
      spawn: (cmd, args, opts) => {
        const lines = auditOf(stateDir)
        const last = lines[lines.length - 1]
        const log = typeof last?.logFile === 'string' ? last.logFile : null
        seen.push({ lastLine: last, log: log && fs.existsSync(log) ? log : null, stdio: opts.stdio })
        const child = spawn(cmd, args, opts)
        if (child.pid) groups.add(child.pid)
        return child
      },
    })
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`)
    const r = await c.run({ jobId: 'hx-order-1', taskId: TASK, command: `for i in $(seq 0 199); do echo "line $i"; done; exit 3`, cwd: home })
    expect(r.exitCode).toBe(3)
    expect(seen).toHaveLength(1)
    expect(seen[0].lastLine).toMatchObject({ event: 'start', jobId: 'hx-order-1', taskId: TASK })
    // The log is made before the child can write a byte to it.
    expect(seen[0].log).toBe(r.logFile)
    // The task directory and its marker were made first, too.
    expect(fs.existsSync(path.join(taskDirRoot, TASK, '.walnut-task.json'))).toBe(true)
    // Every byte is in the log by the time the run answers, in the order it was printed.
    expect(fs.readFileSync(r.logFile, 'utf8')).toBe(lines.join('\n') + '\n')
    const mine = auditOf(stateDir).filter((l) => l.jobId === 'hx-order-1').map((l) => l.event)
    expect(mine).toEqual(['start', 'end'])
    expect(auditOf(stateDir).find((l) => l.jobId === 'hx-order-1' && l.event === 'end')).toMatchObject({ exitCode: 3, bytes: Buffer.byteLength(lines.join('\n') + '\n') })
  })

  it('a detached run: its log is open in append mode for the child, and its lines keep their order', async () => {
    const stateDir = path.join(root, 'state-detach')
    let atSpawn: { lastLine: Line | undefined; fd: unknown } | null = null
    const c = core(stateDir, {
      spawn: (cmd, args, opts) => {
        const lines = auditOf(stateDir)
        atSpawn = { lastLine: lines[lines.length - 1], fd: Array.isArray(opts.stdio) ? opts.stdio[1] : null }
        const child = spawn(cmd, args, opts)
        if (child.pid) groups.add(child.pid)
        return child
      },
    })
    const r = await c.run({ jobId: 'hx-order-detach', taskId: TASK, command: 'echo first; echo second', cwd: home, detach: true, endGroup: true })
    expect(r.exitCode).toBe(0)
    expect(atSpawn!.lastLine).toMatchObject({ event: 'start', jobId: 'hx-order-detach', detach: true })
    expect(typeof atSpawn!.fd).toBe('number')
    expect(fs.readFileSync(r.logFile, 'utf8')).toBe('first\nsecond\n')
    const events = auditOf(stateDir).filter((l) => l.jobId === 'hx-order-detach').map((l) => l.event)
    expect(events[0]).toBe('start')
    expect(events[1]).toBe('spawned')
    expect(events[events.length - 1]).toBe('end')
    expect(events.filter((e) => e === 'end')).toHaveLength(1)
  })

  it('runs at once keep each one\'s lines in order, and a second run of a live id is refused', async () => {
    const stateDir = path.join(root, 'state-many')
    const c = core(stateDir)
    const ids = Array.from({ length: 6 }, (_, i) => `hx-order-many-${i}`)
    // Both calls are checked off the loop, so either may reach the id first: exactly one runs, the other is refused.
    const same = await Promise.all([
      c.run({ jobId: 'hx-order-same', taskId: TASK, command: 'sleep 0.3', cwd: home }).catch((e: Error & { code?: string }) => e),
      c.run({ jobId: 'hx-order-same', taskId: TASK, command: 'sleep 0.3', cwd: home }).catch((e: Error & { code?: string }) => e),
    ])
    const refused = same.filter((r): r is Error & { code?: string } => r instanceof Error)
    expect(refused.map((e) => e.code)).toEqual(['job_exists'])
    expect(same.filter((r) => !(r instanceof Error)).map((r) => (r as { exitCode: number | null }).exitCode)).toEqual([0])
    const runs = await Promise.all(ids.map((jobId, i) => c.run({ jobId, taskId: TASK, command: `echo ${i}`, cwd: home })))
    expect(runs.map((r) => r.output)).toEqual(ids.map((_, i) => `${i}\n`))
    const audit = auditOf(stateDir)
    for (const id of [...ids, 'hx-order-same']) expect(audit.filter((l) => l.jobId === id).map((l) => l.event), id).toEqual(['start', 'end'])
  })

  it('a run still starting counts at once (an update waits for it), and a list shows it once, as this daemon\'s', async () => {
    const stateDir = path.join(root, 'state-starting')
    const c = core(stateDir)
    const started = c.run({ jobId: 'hx-order-starting', taskId: TASK, command: 'sleep 0.5', cwd: home, background: true })
    // In the same turn as the call, as when every step before the spawn was synchronous.
    expect(c.holding()).toBe(1)
    expect(c.running()).toBe(1)
    const lists = await Promise.all(Array.from({ length: 6 }, () => c.list({ taskId: TASK })))
    await started
    lists.push(await c.list({ taskId: TASK }))
    for (const l of lists) {
      const mine = l.jobs.filter((j) => j.jobId === 'hx-order-starting')
      expect(mine.length).toBeLessThanOrEqual(1)
      for (const j of mine) expect(j.daemonEnded).toBeUndefined()
    }
    expect(lists[lists.length - 1].jobs.filter((j) => j.jobId === 'hx-order-starting')).toHaveLength(1)
    await c.read({ jobId: 'hx-order-starting', taskId: TASK, wait: 5_000 })
    expect(c.holding()).toBe(0)
  })

  it('a spawn that fails writes its end line before it answers, so the same id may run next', async () => {
    const stateDir = path.join(root, 'state-fail')
    let fail = true
    const c = core(stateDir, {
      spawn: (cmd, args, opts) => {
        if (fail) { fail = false; throw new Error('no shell here') }
        const child = spawn(cmd, args, opts)
        if (child.pid) groups.add(child.pid)
        return child
      },
    })
    await expect(c.run({ jobId: 'hx-order-fail', taskId: TASK, command: 'echo hi', cwd: home })).rejects.toThrow('could not start the shell: no shell here')
    expect(auditOf(stateDir).filter((l) => l.jobId === 'hx-order-fail').map((l) => l.event)).toEqual(['start', 'end'])
    const r = await c.run({ jobId: 'hx-order-fail', taskId: TASK, command: 'echo hi', cwd: home })
    expect(r.output).toBe('hi\n')
  })
})

describe('an orphan detached run', () => {
  it('is adopted once, however many reads and lists ask for it at the same moment', async () => {
    const stateDir = path.join(root, 'state-orphan')
    const first = core(stateDir)
    const started = await first.run({ jobId: 'hx-orphan-1', taskId: TASK, command: 'sleep 1.5; echo done', cwd: home, detach: true, endGroup: true, background: true })
    expect(started.running).toBe(true)
    // That daemon goes; a new one on the same state dir follows what it left.
    first.close()
    const next = core(stateDir)
    const asks = await Promise.all([
      ...Array.from({ length: 8 }, () => next.read({ jobId: 'hx-orphan-1', taskId: TASK })),
      next.list({ taskId: TASK }),
      next.list({ taskId: TASK }),
    ])
    for (const a of asks.slice(0, 8)) expect(a).toMatchObject({ jobId: 'hx-orphan-1' })
    const done = await next.read({ jobId: 'hx-orphan-1', taskId: TASK, wait: 10_000 }) as { running: boolean; exitCode: number | null; output: string }
    expect(done).toMatchObject({ running: false, exitCode: 0, output: 'done\n' })
    const adopted = auditOf(stateDir).filter((l) => l.jobId === 'hx-orphan-1' && l.event === 'adopted')
    expect(adopted).toHaveLength(1)
  })
})
