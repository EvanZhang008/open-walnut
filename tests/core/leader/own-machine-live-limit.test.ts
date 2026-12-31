/**
 * The live session number the companion gives its own machine (companion-own-server.ts
 * ownMachineLiveLimit): the primary's number for that machine out of its settings copy, less the
 * companion's own sessions running there, which no other count holds.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const at = vi.hoisted(() => ({ config: null as Record<string, unknown> | null, rows: [] as Array<Record<string, unknown>> }))
vi.mock('../../../src/core/replication/kinds/config.js', () => ({ readConfigCopy: async () => at.config }))
vi.mock('../../../src/core/session-tracker.js', () => ({ sessionRowsWhere: async (f: (s: Record<string, unknown>) => boolean) => at.rows.filter(f) }))

import { ownMachineLiveLimit } from '../../../src/core/leader/companion-own-server.js'
import { CLOUD_BOX_DEFAULT_LIMIT } from '../../../src/core/hosts/cloud-box-host.js'

const running = { process_status: 'running', pid: 41 }

beforeEach(() => { at.config = null; at.rows = [] })

describe('the live session limit of the companion\'s own machine', () => {
  it('is the user\'s number for it, at least 1, and the primary\'s own default without one', async () => {
    expect(await ownMachineLiveLimit()).toBe(CLOUD_BOX_DEFAULT_LIMIT)
    at.config = { session_limits: { __cloudbox__: 5, local: 9 } }
    expect(await ownMachineLiveLimit()).toBe(5)
    at.config = { session_limits: { __cloudbox__: 0 } }
    expect(await ownMachineLiveLimit()).toBe(1)
    at.config = { session_limits: { local: 9 } }
    expect(await ownMachineLiveLimit()).toBe(CLOUD_BOX_DEFAULT_LIMIT)
  })

  it('leaves out the places the companion\'s own live sessions take, and is never below 0', async () => {
    at.config = { session_limits: { __cloudbox__: 3 } }
    at.rows = [running, { process_status: 'stopped', pid: 42 }, { ...running, archived: true }, { process_status: 'idle' }, { ...running, provider: 'embedded' }]
    expect(await ownMachineLiveLimit()).toBe(2)
    at.rows = [running, running, running, running]
    expect(await ownMachineLiveLimit()).toBe(0)
  })
})
