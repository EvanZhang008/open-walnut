/**
 * host_http after its dial: when the dial waited for the link (its grace after a wake, a hold) past
 * what the caller has left, nothing is sent (the caller has given up, and a send now is a request it
 * never reads), and a send that goes takes only the time left, as host_exec's and host_mcp's starts do.
 *
 * MACHINE SAFETY: no process, file or network; the caller, the grant and the link are stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ dialled: false, after: 60_000, sent: [] as Array<Record<string, unknown>> }))
vi.mock('../../../src/core/hosts/host-exec.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/hosts/host-exec.js')>()
  return {
    ...real,
    callerOf: async () => ({ sid: 'sess-1', taskId: 't-1', taskTitle: 'a task', host: 'devbox' }),
    targetHost: async (h: string) => h,
    grantFor: async () => 'g-1',
    assertStillGranted: async () => 'g-1',
    // 60 s before the dial; what the test says after it.
    budgetLeft: () => (state.dialled ? state.after : 60_000),
    redact: async (text: string) => ({ text, redacted: 0 }),
    dial: async () => {
      state.dialled = true
      return {
        send: async (_cmd: string, payload: Record<string, unknown>) => {
          state.sent.push(payload)
          return { ok: true, status: 200, statusText: 'OK', url: payload.url, headers: {}, contentType: 'text/plain', body: '', bodyBytes: 0, truncated: false, ms: 1 }
        },
      }
    },
  }
})
vi.mock('../../../src/core/hosts/exec-grants.js', () => ({ noteRun: async () => undefined }))

import { httpOnHost, resetHostHttpForTest } from '../../../src/core/hosts/host-http.js'
import type { HostExecError } from '../../../src/core/hosts/host-exec.js'

beforeEach(() => {
  state.dialled = false
  state.after = 60_000
  state.sent = []
  resetHostHttpForTest()
})

describe('host_http after a dial that waited', () => {
  it('sends nothing when the caller has too little left', async () => {
    state.after = 4_000
    const err = await httpOnHost({ host: 'devbox', url: 'http://127.0.0.1:8080/health', timeout_ms: 30_000 }, 'sess-1').then(() => null, (e: HostExecError) => e)
    expect(err?.status).toBe(503)
    expect(err?.code).toBe('host_offline')
    expect(state.sent).toEqual([])
  })

  it('sends with only the time left', async () => {
    state.after = 20_000
    await httpOnHost({ host: 'devbox', url: 'http://127.0.0.1:8080/health', timeout_ms: 30_000 }, 'sess-1')
    expect(state.sent).toHaveLength(1)
    expect(state.sent[0].timeoutMs).toBe(15_000)
  })
})
