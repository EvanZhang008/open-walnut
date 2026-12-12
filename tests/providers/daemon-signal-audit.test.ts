/**
 * Every signal the process manager sends is logged with what it reached (daemon-signal-audit.ts),
 * so the next CLI that ends on a SIGTERM nobody asked for names its sender, or proves the sender
 * was another process (2026-12-10 to 12-12: five CLIs on a dev host, sender unknown).
 *
 * MACHINE SAFETY: no real signal is sent. The wrapped `kill` is a fake object's; the one real
 * /proc read is of this test's own pid.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import { installSignalAudit, readSignalTarget } from '../../src/providers/daemon-signal-audit.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

const STAT = '8087 (claude (x) y) S 1 8087 8087 0 -1 4194560 1 0 0 0 1 2 0 0 20 0 9 0 54323250 1000 100'
const fakeProc = () => {
  const calls: Array<[number, string | number | undefined]> = []
  return { calls, proc: { kill: (pid: number, signal?: string | number) => { calls.push([pid, signal]); if (pid === 99999) { const e = new Error('kill ESRCH') as NodeJS.ErrnoException; e.code = 'ESRCH'; throw e } return true } } }
}
const files: Record<string, string> = {
  '/proc/8087/stat': STAT,
  '/proc/8087/cmdline': 'claude\0-p\0--resume\0abc\0',
}
const readFileSync = (p: string) => { if (p in files) return files[p]!; throw new Error('ENOENT') }

describe('installSignalAudit', () => {
  it('logs a signal with the target it reached, read before it went out', () => {
    const { proc, calls } = fakeProc()
    const log = vi.fn()
    expect(installSignalAudit(proc, { readFileSync, platform: 'linux', log })).toBe(true)

    proc.kill(-8087, 'SIGTERM')

    expect(calls).toEqual([[-8087, 'SIGTERM']])
    const line = log.mock.calls.find((c) => c[1] === 'signal sent')![2]
    expect(line).toMatchObject({ pid: 8087, group: true, signal: 'SIGTERM', target: { startTime: '54323250', ppid: 1, pgid: 8087, command: 'claude -p --resume abc' } })
    expect(Array.isArray(line.by) && line.by.length).toBeTruthy()
  })

  it('a bare kill(pid) is the SIGTERM it sends; a 0 probe is not logged', () => {
    const { proc } = fakeProc()
    const log = vi.fn()
    installSignalAudit(proc, { readFileSync, platform: 'linux', log })
    proc.kill(8087, 0)
    expect(log).not.toHaveBeenCalled()
    proc.kill(8087)
    expect(log.mock.calls[0]![2]).toMatchObject({ pid: 8087, group: false, signal: 'SIGTERM' })
  })

  it('a signal that failed is logged with its error and still throws', () => {
    const { proc } = fakeProc()
    const log = vi.fn()
    installSignalAudit(proc, { readFileSync, platform: 'linux', log })
    expect(() => proc.kill(99999, 'SIGKILL')).toThrow('ESRCH')
    expect(log.mock.calls[0]![2]).toMatchObject({ pid: 99999, signal: 'SIGKILL', error: 'ESRCH', target: null })
  })

  it('wraps once per process, and a log that throws never stops the signal', () => {
    const { proc, calls } = fakeProc()
    expect(installSignalAudit(proc, { readFileSync, platform: 'linux', log: () => { throw new Error('disk full') } })).toBe(true)
    expect(installSignalAudit(proc, { readFileSync, platform: 'linux', log: vi.fn() })).toBe(false)
    expect(proc.kill(8087, 'SIGINT')).toBe(true)
    expect(calls).toEqual([[8087, 'SIGINT']])
  })

  it('a loop that signals is counted, not written line by line', () => {
    const { proc } = fakeProc()
    const log = vi.fn()
    let t = 1_000_000
    installSignalAudit(proc, { readFileSync, platform: 'linux', log, now: () => t })
    for (let i = 0; i < 130; i++) proc.kill(8087, 'SIGTERM')
    expect(log.mock.calls.filter((c) => c[1] === 'signal sent')).toHaveLength(120)
    t += 60_000
    proc.kill(8087, 'SIGTERM')
    expect(log.mock.calls.find((c) => c[1] === 'signal sent: lines not written in the last minute')![2]).toEqual({ dropped: 10 })
  })
})

describe('readSignalTarget', () => {
  it('reads nothing off Linux', () => {
    expect(readSignalTarget(8087, { readFileSync, platform: 'darwin' })).toBeNull()
  })
  it.runIf(process.platform === 'linux')('reads this process from /proc', () => {
    const t = readSignalTarget(process.pid, { readFileSync: (p, enc) => fs.readFileSync(p, enc), platform: 'linux' })
    expect(t?.startTime).toMatch(/^\d+$/)
    expect(t?.ppid).toBe(process.ppid)
  })
})

describe('guard: the process manager audits its signals from its start', () => {
  it('installs the audit before it adopts or reaps any session', () => {
    const src = daemonRuntimeText()
    const at = src.indexOf('installSignalAudit(process')
    expect(at, 'daemon-standalone.ts must install the signal audit').toBeGreaterThan(-1)
    const reconcile = src.indexOf('await reconcileRegistry()')
    expect(reconcile).toBeGreaterThan(-1)
    expect(at).toBeLessThan(reconcile)
  })
})
