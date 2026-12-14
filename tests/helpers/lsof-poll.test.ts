/**
 * The replica-boot e2e's lsof poll (tests/helpers/lsof-poll.ts): a child that exits between the
 * listing and its lsof is skipped as holding nothing, while a live pid whose lsof fails still fails.
 */
import { describe, it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import { pidExited, pollLsofOnce, type LsofTally } from './lsof-poll.js'

const tally = (): LsofTally => ({ runs: 0, gone: 0, errors: [], held: [] })
const lsofFails = (pid: number): never => { throw new Error(`Command failed: lsof -Fn -p ${pid}`) }

describe('one lsof poll over a process and its children', () => {
  it('skips a child that exited between the listing and its lsof: it holds no files', () => {
    const t = tally()
    pollLsofOnce(100, {
      list: () => [100, 576],
      openPaths: (pid) => (pid === 576 ? lsofFails(pid) : ['/tmp/x/a', '/tmp/y/b']),
      exited: (pid) => pid === 576,
    }, (p) => p.startsWith('/tmp/x/'), t)
    expect(t).toEqual({ runs: 2, gone: 1, errors: [], held: ['/tmp/x/a'] })
  })

  it('still fails a live pid whose lsof fails: no answer is no evidence', () => {
    const t = tally()
    pollLsofOnce(100, {
      list: () => [100, 576],
      openPaths: (pid) => (pid === 576 ? lsofFails(pid) : []),
      exited: () => false,
    }, () => true, t)
    expect(t.errors).toEqual(['576: Command failed: lsof -Fn -p 576'])
    expect(t.runs).toBe(1)
    expect(t.gone).toBe(0)
  })
})

describe('pidExited', () => {
  it('is false for a running process and true once it ended', async () => {
    expect(pidExited(process.pid)).toBe(false)
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    await new Promise((r) => child.once('spawn', r))
    expect(pidExited(child.pid!)).toBe(false)
    const ended = new Promise((r) => child.once('exit', r))
    child.kill('SIGKILL')
    await ended
    // Reaped by now (node waits for its children): no such process.
    expect(pidExited(child.pid!)).toBe(true)
  })
})
