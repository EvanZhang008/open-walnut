/**
 * A failed WS RPC whose host is away is the host's answer, not Walnut's error
 * (src/web/ws/rpc-error-level.ts). 2026-12-03: a terminal:open on a quiet clouddev link was logged
 * as "RPC handler error" and rang the Background errors alarm (health.errors{category=api}).
 *
 * The class guard: every code of HOST_AWAY_CODES, in both error shapes a host call throws, is a
 * warn; a new host-away code joins that set (its own ratchet, host-away-503-ratchet.test.ts) and
 * is covered here with no edit. And the handler's catch must ask this classifier.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HOST_AWAY_CODES, SERVER_STOP_CODE } from '../../../src/web/middleware/host-unreachable-answer.js'
import { HostExecError, hostAwayError } from '../../../src/core/hosts/host-exec-target.js'
import { HostReconnectingError } from '../../../src/core/hosts/remote-read-bound.js'
import { SessionControlError } from '../../../src/core/sessions/session-controls.js'
import { StreamOpenTimeoutError } from '../../../src/lib/link-stream.js'
import { hostAnswerCode, hostAnswerHost, rpcErrorLevel } from '../../../src/web/ws/rpc-error-level.js'

describe('rpcErrorLevel', () => {
  it('is a warn for every host-away code, as a HostExecError and as a SessionControlError', () => {
    expect(HOST_AWAY_CODES.size).toBeGreaterThan(0)
    for (const code of HOST_AWAY_CODES) {
      expect(rpcErrorLevel(new HostExecError('away', 503, code, { host: 'clouddev' })), code).toBe('warn')
      expect(rpcErrorLevel(new SessionControlError('away', 503, { code, host: 'clouddev' })), code).toBe('warn')
    }
  })

  it('is a warn for the host-away errors the host calls make', () => {
    expect(rpcErrorLevel(hostAwayError('clouddev stopped answering', { host: 'clouddev' }))).toBe('warn')
    expect(rpcErrorLevel(new HostReconnectingError('clouddev', 'New big clouddev'))).toBe('warn')
  })

  it('is an info line for work the server\'s own stop cut short', () => {
    expect(rpcErrorLevel(new HostExecError('restarting', 503, SERVER_STOP_CODE))).toBe('info')
  })

  it('stays an error for everything else', () => {
    expect(rpcErrorLevel(new Error('Session not found: x'))).toBe('error')
    expect(rpcErrorLevel('a string')).toBe('error')
    expect(rpcErrorLevel(null)).toBe('error')
    // A host-away code on a status other than 503 is not the host's away answer.
    expect(rpcErrorLevel(new HostExecError('bad', 500, 'host_offline'))).toBe('error')
    // A 503 with a code of its own (not a host away) is the route's own failure.
    expect(rpcErrorLevel(new HostExecError('busy', 503, 'daemon_upgrade'))).toBe('error')
    // A bare open timeout says nothing yet: host-terminal.ts asks the link before it is a host away.
    expect(rpcErrorLevel(new StreamOpenTimeoutError('no answer from the terminal on the host within 10s'))).toBe('error')
  })

  it('reads the code and the host from either shape', () => {
    expect(hostAnswerCode(new HostExecError('x', 503, 'host_offline'))).toBe('host_offline')
    expect(hostAnswerCode(new HostReconnectingError('clouddev', 'New big clouddev'))).toBe('host_reconnecting')
    expect(hostAnswerHost(new HostReconnectingError('clouddev', 'New big clouddev'))).toBe('clouddev')
    expect(hostAnswerHost(hostAwayError('x', { host: 'olddev' }))).toBe('olddev')
    expect(hostAnswerHost(new Error('x'))).toBeUndefined()
  })
})

describe('the WS handler', () => {
  it('logs a failed RPC at the level rpcErrorLevel gives, never a bare log.ws.error', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../src/web/ws/handler.ts'), 'utf8')
    const at = src.indexOf('RPC handler error for')
    expect(at).toBeGreaterThan(0)
    const around = src.slice(src.lastIndexOf('} catch (err) {', at), at + 200)
    expect(around).toContain('rpcErrorLevel(err)')
    expect(around).toMatch(/if \(level === 'error'\) log\.ws\.error\(/)
    // The host-away branch is written at its own level, never dropped.
    expect(around).toMatch(/else log\.ws\[level\]\(/)
  })
})
