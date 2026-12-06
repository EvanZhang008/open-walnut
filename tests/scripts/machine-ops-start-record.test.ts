/**
 * machine-ops.ts recordStart and stillOurs when a start key cannot be read (a Mac's ps that did not run, mac-proc.ts throws): the
 * process runs already, so its line is written anyway (tick null, tickError), and a pid whose key is unknown is never signalled
 * (stillOurs answers false, never throws: stopOne then sends no signal rather than failing half-way).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { startRecordForTest } from '../../scripts/leader-switch/machine-ops.js'

const kids: ChildProcess[] = []
const dirs: string[] = []
const saved = { ...process.env }
afterEach(() => {
  for (const k of kids.splice(0)) try { k.kill('SIGKILL') } catch { /* gone */ }
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  for (const k of ['WALNUT_REHEARSAL_PROC', 'WALNUT_PS_PROGRAM', 'WALNUT_REHEARSAL_PIDS']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
})

describe('a start whose key cannot be read is recorded, and its pid is not signalled', () => {
  it('writes the line with tick null and the reason, lists the pid as the run\'s, and stillOurs says no without throwing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msr-'))
    dirs.push(dir)
    const pids = path.join(dir, 'pids.jsonl')
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    kids.push(child)
    // The Mac's code path, with a ps that cannot run (as the sandbox refused /bin/ps).
    process.env.WALNUT_REHEARSAL_PROC = 'darwin'
    process.env.WALNUT_PS_PROGRAM = path.join(dir, 'no-such-ps')
    process.env.WALNUT_REHEARSAL_PIDS = pids
    expect(() => startRecordForTest.recordStart('sleeper', child.pid, ['sleep', '30'])).not.toThrow()
    const line = JSON.parse(fs.readFileSync(pids, 'utf8').trim()) as { pid: number; tick: number | null; tickError?: string; what: string }
    expect(line).toMatchObject({ pid: child.pid, tick: null, what: 'sleeper' })
    expect(line.tickError).toMatch(/no-such-ps/)
    expect(startRecordForTest.recordedPids()).toContain(child.pid)
    expect(startRecordForTest.stillOurs(child.pid!)).toBe(false)
    // Still running: nothing signalled it.
    expect(() => process.kill(child.pid!, 0)).not.toThrow()
  })
})
