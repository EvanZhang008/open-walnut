/**
 * A burst of host_http or host_mcp_call calls past the 4 a task may run at once waits for its
 * places (src/core/hosts/place-line.ts) and every call is answered; no more than 4 run at a time.
 *
 * MACHINE SAFETY: no process, file or network; the caller, the grant and the link are stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ now: 0, most: 0, holdMs: 10, dialFails: false }))
vi.mock('../../../src/core/hosts/host-exec.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/hosts/host-exec.js')>()
  return {
    ...real,
    callerOf: async () => ({ sid: 'sess-1', taskId: 't-1', taskTitle: 'a task', host: 'devbox' }),
    targetHost: async (h: string) => h,
    grantFor: async () => 'g-1',
    assertStillGranted: async () => 'g-1',
    redact: async (text: string) => ({ text, redacted: 0 }),
    dial: async () => {
      if (state.dialFails) throw new real.HostExecError('away', 503, 'host_offline')
      return {
        send: async (cmd: string, payload: Record<string, unknown>) => {
          state.most = Math.max(state.most, ++state.now)
          await new Promise((r) => setTimeout(r, state.holdMs))
          state.now--
          return cmd === 'http.request'
            ? { ok: true, status: 200, statusText: 'OK', url: payload.url, headers: {}, contentType: 'text/plain', body: '', bodyBytes: 0, truncated: false, ms: 1 }
            : { ok: true, running: false, callId: payload.callId, server: payload.server, tool: payload.tool, text: 'done', ms: 1 }
        },
      }
    },
  }
})
vi.mock('../../../src/core/hosts/exec-grants.js', () => ({ noteRun: async () => undefined }))
vi.mock('../../../src/core/hosts/host-mcp-images.js', () => ({ saveCallImages: async () => [] }))
vi.mock('../../../src/core/leader/switch/doors.js', () => ({ accountDoorsGuarded: () => false, outwardDoorRefusal: () => null }))

import { httpOnHost, resetHostHttpForTest } from '../../../src/core/hosts/host-http.js'
import { hostMcpCall, resetHostMcpForTest } from '../../../src/core/hosts/host-mcp.js'

const calls: Array<[string, () => Promise<Record<string, unknown>>]> = [
  ['host_http', () => httpOnHost({ host: 'macbox', url: 'http://127.0.0.1:8080/health' }, 'sess-1')],
  ['host_mcp_call', () => hostMcpCall({ host: 'macbox', server: 'notes', tool: 'list' }, 'sess-1')],
]

beforeEach(() => {
  Object.assign(state, { now: 0, most: 0, dialFails: false })
  resetHostHttpForTest()
  resetHostMcpForTest()
})

describe.each(calls)('a burst of %s', (_name, call) => {
  it('is answered whole, four at a time', async () => {
    const got = await Promise.allSettled(Array.from({ length: 11 }, call))
    expect(got.filter((g) => g.status === 'rejected')).toEqual([])
    expect(state.most).toBe(4)
  })

  it('gives its places back when the host cannot be reached', async () => {
    state.dialFails = true
    const got = await Promise.allSettled(Array.from({ length: 6 }, call))
    expect(got.map((g) => (g as PromiseRejectedResult).reason?.code)).toEqual(Array(6).fill('host_offline'))
    state.dialFails = false
    await expect(call()).resolves.toBeTruthy()
  })
})
