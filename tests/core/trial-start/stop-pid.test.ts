/** stopPid (src/core/trial-start/process.ts): a stop that cannot happen is an error, never a wait without an end. */
import { spawn, type ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { alive, stopPid } from '../../../src/core/trial-start/process.js'

const real = process.kill.bind(process)
let child: ChildProcess | null = null
const start = async (script = 'setInterval(() => {}, 1000); console.log("up")') => {
  child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] })
  await new Promise((r) => child!.stdout!.once('data', r))
  return child.pid!
}
/** Every signal but 0 answered as `answer` says; signal 0 is the real one. */
const answering = (answer: () => true) => vi.spyOn(process, 'kill').mockImplementation((pid, sig) => (sig === 0 ? real(pid, 0) : answer()))
const failing = (code: string) => (): true => { throw Object.assign(new Error(`kill ${code}`), { code }) }

afterEach(() => { vi.restoreAllMocks(); child?.kill('SIGKILL'); child = null })

describe('stopPid', () => {
  it('stops a process with SIGTERM', async () => {
    const pid = await start()
    expect(await stopPid(pid, 10_000)).toEqual({ killed: false })
    expect(alive(pid)).toBe(false)
  })
  it('says a refused signal at once, naming the pid and the reason', async () => {
    const pid = await start()
    answering(failing('EPERM'))
    const t0 = Date.now()
    await expect(stopPid(pid, 60_000)).rejects.toThrow(new RegExp(`process ${pid} could not be stopped \\(SIGTERM\\): kill EPERM`))
    expect(Date.now() - t0).toBeLessThan(5_000)
  })
  it('takes a process gone between the look and the signal for stopped', async () => {
    const pid = await start()
    answering(() => { real(pid, 'SIGKILL'); return failing('ESRCH')() })
    expect(await stopPid(pid, 10_000)).toEqual({ killed: false })
  })
  it('gives up on a process that outlives its SIGKILL', async () => {
    const pid = await start()
    answering(() => true)
    await expect(stopPid(pid, 100, 200)).rejects.toThrow(new RegExp(`process ${pid} is still there 0.2 s after its SIGKILL`))
  })
})
