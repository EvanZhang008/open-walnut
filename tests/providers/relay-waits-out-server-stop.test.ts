/**
 * Which relays a stopping server's `server_restarting` answer holds for the next server
 * (src/providers/gateway-core.ts relayWaitsOutServerStop; the daemon's use is covered in
 * daemon-gateway-resend-twins-e2e.test.ts).
 */
import { describe, it, expect } from 'vitest'
import { relayWaitsOutServerStop } from '../../src/providers/gateway-core.js'

const base = { apiCode: 'server_restarting', readable: false, readOnly: true, leftMs: 10_000, minMs: 2_000 }

describe('relayWaitsOutServerStop', () => {
  it('holds a read-only or readable call with time left', () => {
    expect(relayWaitsOutServerStop(base)).toBe(true)
    expect(relayWaitsOutServerStop({ ...base, readOnly: false, readable: true })).toBe(true)
    expect(relayWaitsOutServerStop({ ...base, apiCode: undefined, errorCode: 'server_restarting' })).toBe(true)
    // a write its caller made idempotent by its own run id (host_exec under its job_id)
    expect(relayWaitsOutServerStop({ ...base, readOnly: false, idempotent: true })).toBe(true)
  })
  it('never a call that may change something, one without time left, or another error', () => {
    expect(relayWaitsOutServerStop({ ...base, readOnly: false })).toBe(false)
    expect(relayWaitsOutServerStop({ ...base, readOnly: false, idempotent: false })).toBe(false)
    expect(relayWaitsOutServerStop({ ...base, leftMs: 1_999 })).toBe(false)
    expect(relayWaitsOutServerStop({ ...base, apiCode: 'host_offline' })).toBe(false)
    expect(relayWaitsOutServerStop({ ...base, apiCode: undefined })).toBe(false)
  })
})
