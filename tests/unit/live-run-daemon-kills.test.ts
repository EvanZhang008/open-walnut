/**
 * The live tests' SIGKILL check (daemonKillOf, tests/helpers/live-run.ts) judges a daemon log line
 * by what it records, never by the word alone.
 *
 * 2026-12-12: the signal audit (src/providers/daemon-signal-audit.ts) began logging every
 * `process.kill` a daemon makes with its outcome. A reap's group SIGKILL for the MCP servers a CLI
 * may leave behind goes to a group that is already empty, so its line reads `signal: SIGKILL,
 * error: ESRCH`: it reached no process. The check matched the word, and every live test that
 * stops a mock CLI failed its cleanup after all its tests passed. The audit lines here come from
 * the audit itself, on a fake `process`, so a change of its fields shows here first.
 */
import { describe, expect, it } from 'vitest'
import { installSignalAudit } from '../../src/providers/daemon-signal-audit.js'
import { daemonKillOf } from '../helpers/live-run.js'

/** A daemon log line as the daemon writes it (logMsg in daemon-standalone.ts: one JSON object). */
const daemonLine = (level: string, msg: string, data: Record<string, unknown> = {}) =>
  JSON.stringify({ ts: '2026-12-12T00:00:00.000Z', level, msg, instanceId: 'd-1-test', ...data })

/** The audit's line for one kill on a fake process whose kill answers `outcome`. */
function auditLine(pid: number, signal: string, outcome: 'delivered' | 'ESRCH' | 'EPERM'): string {
  const lines: string[] = []
  const proc = {
    kill: (_pid: number, _sig?: string | number): boolean => {
      if (outcome === 'delivered') return true
      throw Object.assign(new Error(`kill ${outcome}`), { code: outcome })
    },
  }
  installSignalAudit(proc, {
    fs: { readFileSync: () => { throw new Error('not read') }, existsSync: () => false },
    readFile: async () => '',
    platform: 'darwin', // no /proc reads: the line names the pid and the stack
    log: (level, msg, data) => { lines.push(daemonLine(level, msg, data)) },
  })
  try { proc.kill(pid, signal) } catch { /* the audit rethrows what kill threw */ }
  const sent = lines.filter((l) => JSON.parse(l).msg === 'signal sent')
  expect(sent, 'the audit writes one line per signal').toHaveLength(1)
  return sent[0]!
}

describe('daemonKillOf: a SIGKILL counts only when it may have reached a process', () => {
  it('a group SIGKILL that reached no process (ESRCH) is no kill', () => {
    const line = auditLine(-345, 'SIGKILL', 'ESRCH')
    expect(JSON.parse(line)).toMatchObject({ signal: 'SIGKILL', error: 'ESRCH', group: true })
    expect(daemonKillOf(line)).toBeNull()
  })

  it('a delivered SIGKILL counts, with each stack frame by its file name', () => {
    const hit = daemonKillOf(auditLine(-345, 'SIGKILL', 'delivered'))
    expect(hit).not.toBeNull()
    const by = (JSON.parse(hit!) as { by: string[] }).by
    expect(by.length).toBeGreaterThan(0)
    expect(by.some((f) => f.includes('live-run-daemon-kills.test.ts'))).toBe(true)
    expect(by.every((f) => !/\(\//.test(f)), 'no frame keeps its directory').toBe(true)
  })

  it('a SIGKILL refused for another reason (EPERM) still counts', () => {
    expect(daemonKillOf(auditLine(345, 'SIGKILL', 'EPERM'))).not.toBeNull()
  })

  it('other signals the audit logs are not kills', () => {
    expect(daemonKillOf(auditLine(-345, 'SIGTERM', 'delivered'))).toBeNull()
    expect(daemonKillOf(auditLine(-345, 'SIGINT', 'ESRCH'))).toBeNull()
  })

  it('the stop ladder and the idle scan count as before, and so does a line that is not JSON', () => {
    expect(daemonKillOf(daemonLine('warn', 'kill sequence: SIGKILL', { sid: 's', pid: 345 }))).not.toBeNull()
    expect(daemonKillOf(daemonLine('info', 'idle scan: cleaning dead session process group', { sid: 's', pid: 345 }))).not.toBeNull()
    expect(daemonKillOf('SIGKILL sent to 345')).not.toBeNull()
    expect(daemonKillOf(daemonLine('info', 'session stopped', { sid: 's' }))).toBeNull()
    expect(daemonKillOf('')).toBeNull()
  })
})
