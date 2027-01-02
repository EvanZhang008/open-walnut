/**
 * A Stop pressed while the session's host is out of reach is said to whoever pressed it, never answered
 * as done (src/core/sessions/session-lifecycle.ts interruptSession). A session its host runs and judges:
 * tests/providers/host-judged-runner.test.ts. Here: one this server runs on that host.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

const link = vi.hoisted(() => ({ down: false }))
vi.mock('../../src/constants.js', () => createMockConstants('walnut-stop-out-of-reach'))
vi.mock('../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hostLinkDown: (host: string) => host === 'devbox' && link.down,
}))

import { SID, harness, probeSetup, probeTeardown } from '../helpers/runner-probe-harness.js'
import { interruptSession } from '../../src/core/sessions/session-lifecycle.js'
import { keepPersonStop } from '../../src/core/sessions/host-lifecycle.js'
import { personStopNow } from '../../src/core/sessions/person-stop.js'
import { updateSessionRecord } from '../../src/core/session-tracker.js'
import { storeWork } from '../../src/lib/kept-work.js'

async function runningOn(host: string | undefined, status: 'running' | 'idle' = 'running') {
  const h = harness({ running: status === 'running' })
  h.runner.init()
  await h.runner.initialized
  await updateSessionRecord(SID, { host, process_status: status } as never)
  vi.spyOn(h.session, 'interrupt').mockResolvedValue(undefined)
  return h
}

beforeEach(async () => { link.down = false; await probeSetup() })
afterEach(async () => { vi.restoreAllMocks(); await probeTeardown() })

describe('a Stop while the host is out of reach', () => {
  it('is refused in words a person reads, and still keeps Walnut from starting anything new there', async () => {
    await runningOn('devbox')
    link.down = true
    await expect(interruptSession(SID, 'web-ui', 'person')).rejects.toMatchObject({ statusCode: 503, message: expect.stringMatching(/devbox.*Nothing new will start/) })
    await vi.waitFor(async () => expect(await personStopNow(SID)).toMatchObject({ by: 'person' }))
  })

  it('promises an agent nothing it does not keep: only a person\'s Stop holds the session', async () => {
    await runningOn('devbox')
    link.down = true
    await expect(interruptSession(SID, 'api', 'agent')).rejects.toMatchObject({ message: expect.not.stringContaining('Nothing new') })
    expect(await personStopNow(SID)).toBeNull()
  })

  it('is answered as before with the host linked, on this machine, and where no turn runs', async () => {
    await runningOn('devbox')
    await expect(interruptSession(SID, 'web-ui', 'person')).resolves.toMatchObject({ status: 'interrupted' })
    link.down = true
    await updateSessionRecord(SID, { process_status: 'idle' })
    await expect(interruptSession(SID, 'web-ui', 'person')).resolves.toMatchObject({ status: 'interrupted' })
    await updateSessionRecord(SID, { host: undefined, process_status: 'running' } as never)
    await expect(interruptSession(SID, 'web-ui', 'person')).resolves.toMatchObject({ status: 'interrupted' })
  })
})

it('a stop carried to a session is kept there without stopping its turn', async () => {
  const h = await runningOn(undefined)
  await keepPersonStop(SID, 'person', 'turn')
  expect(await personStopNow(SID)).toMatchObject({ by: 'person', how: 'turn' })
  expect(h.session.interrupt).not.toHaveBeenCalled()
})

// Whoever pressed it has the answer while the runner still reads and writes the row: unheld, that work opened the
// session store while a test's end removed it ("disk I/O error").
it('a Stop its caller does not wait for is kept work until it is done', async () => {
  const h = await runningOn(undefined)
  let stopped!: () => void
  vi.spyOn(h.session, 'interrupt').mockReturnValue(new Promise<void>((done) => { stopped = done }))
  await expect(interruptSession(SID, 'web-ui', 'person')).resolves.toMatchObject({ status: 'interrupted' })
  const run = h.runner.interruptOutcome(SID)
  expect(run).toBeDefined()
  expect(storeWork().running.has(run!)).toBe(true)
  stopped()
  await run
  await vi.waitFor(() => expect(storeWork().running.has(run!)).toBe(false))
})
