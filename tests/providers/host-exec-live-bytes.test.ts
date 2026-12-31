/**
 * `outputBytes` in every job answer is where the log is now, for a detached run too: such a run
 * writes its own log, so the daemon counted none of its bytes until it ended, and answered
 * outputBytes 0 while it ran. A read at the log's end then told its reader to go on from offset 0,
 * and a script that followed it printed the whole output again (2026-12-15, through a host's
 * gateway, on the third read of `echo one; sleep 40; echo two; sleep 40; echo three`).
 *
 * The class: an answer of the daemon (run, read, stop, list) built from a job's view, and the
 * server's own answer (jobAnswer) of a host that still says 0. The ratchet at the end fails when a
 * new answer in host-exec-core.ts builds a job's view without its live size.
 *
 * MACHINE SAFETY: every path is a temp dir; the commands are echo and sleep; every signal goes to a
 * process group this file started (pid > 1).
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { createHostExec } from '../../src/providers/host-exec-core.js'
import { jobAnswer } from '../../src/core/hosts/host-exec.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-live-bytes-')))
const home = path.join(root, 'home')
const TASK = 'live-bytes-task-1'
const PATH = guardedPath([], '/usr/bin:/bin')
fs.mkdirSync(home, { recursive: true })
const cores: Array<ReturnType<typeof createHostExec>> = []

afterAll(() => {
  for (const c of cores) c.close()
  if (root.includes('walnut-host-exec-live-bytes-')) fs.rmSync(root, { recursive: true, force: true })
})

function core(stateDir: string) {
  const c = createHostExec({
    spawn, killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
    shell: '/bin/sh', home, taskDirRoot: path.join(root, 'tasks'), stateDir, env: { PATH, HOME: home }, promptProbe: null,
  })
  cores.push(c)
  return c
}

async function until<T>(f: () => Promise<T>, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  const t0 = Date.now()
  for (;;) {
    const v = await f()
    if (ok(v)) return v
    if (Date.now() - t0 > ms) throw new Error(`not reached in ${ms} ms; last: ${JSON.stringify(v)}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

type Answer = { running: boolean; output: string; offset: number; nextOffset: number; outputBytes: number; jobId: string }

describe('outputBytes while a run still writes', () => {
  for (const kind of ['detached', 'with pipes'] as const) {
    it(`a ${kind} run: run, read, list and stop answers name the log's size, never less than a read reached`, async () => {
      const c = core(path.join(root, kind === 'detached' ? 's-detached' : 's-pipes'))
      const jobId = kind === 'detached' ? 'hx-live-bytes-detached' : 'hx-live-bytes-pipes'
      const started = await c.run({ jobId, taskId: TASK, command: 'echo one; sleep 30; echo two', background: true, endGroup: true, ...(kind === 'detached' ? { detach: true } : {}) }) as unknown as Answer & { detached?: boolean }
      expect(started.detached === true).toBe(kind === 'detached')
      const tail = await until(() => c.read({ jobId, taskId: TASK }) as Promise<Answer>, (a) => a.output === 'one\n')
      expect(tail).toMatchObject({ running: true, output: 'one\n', nextOffset: 4, outputBytes: 4 })
      // The read at the log's end, as a reader that follows nextOffset makes it: nothing new, and the log is 4 bytes.
      const atEnd = await c.read({ jobId, taskId: TASK, offset: 4, wait: 300 }) as Answer
      expect(atEnd).toMatchObject({ running: true, output: '', offset: 4, nextOffset: 4, outputBytes: 4 })
      const listed = (await c.list({ taskId: TASK })).jobs.find((j) => j.jobId === jobId)
      expect(listed?.outputBytes).toBe(4)
      // An asker that only counts the runs going on gets those alone.
      expect((await c.list({ running: true })).jobs.map((j) => j.jobId)).toEqual([jobId])
      const stopped = await c.kill({ jobId, taskId: TASK }) as unknown as Answer
      expect(stopped.outputBytes).toBe(4)
      const end = await until(() => c.read({ jobId, taskId: TASK, wait: 3_000 }) as Promise<Answer>, (a) => !a.running)
      expect(end.outputBytes).toBe(end.nextOffset)
      expect((await c.list({ running: true })).jobs).toEqual([])
      expect((await c.list({})).jobs.map((j) => j.jobId)).toContain(jobId)
    }, 30_000)
  }
})

describe('the server\'s answer of a host that still says 0', () => {
  it('a running read names the log as at least where it ended, so `more` and the quiet read never point back to 0', async () => {
    const atEnd = await jobAnswer('buildbox', 'hx-old-host-01', { running: true, output: '', offset: 4, nextOffset: 4, outputBytes: 0, detached: true }, { fromOffset: true })
    expect(atEnd.outputBytes).toBe(4)
    expect(atEnd.more).toBeUndefined()
    const tail = await jobAnswer('buildbox', 'hx-old-host-01', { running: true, output: 'one\n', offset: 0, nextOffset: 4, outputBytes: 0, detached: true })
    expect(tail.outputBytes).toBe(4)
    // A host that counts right is read as it says: a capped read short of the log's end says more follows.
    const capped = await jobAnswer('buildbox', 'hx-new-host-01', { running: true, output: 'one\n', offset: 0, nextOffset: 4, outputBytes: 12 }, { fromOffset: true })
    expect(capped).toMatchObject({ outputBytes: 12, more: true })
  })
})

describe('ratchet: every daemon answer reads a job through its live view', () => {
  it('host-exec-core.ts builds a job\'s view in one place only', () => {
    const src = fs.readFileSync(new URL('../../src/providers/host-exec-core.ts', import.meta.url), 'utf8')
    // jobView (the sync shape) is called once: inside view(), after the log's size was read.
    expect(src.match(/\bjobView\(/g) ?? []).toHaveLength(1)
    // The behaviour tests above hold what view() does; a missed await fails the type check.
  })
})
