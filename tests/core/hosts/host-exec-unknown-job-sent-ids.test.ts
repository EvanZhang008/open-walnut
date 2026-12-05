/**
 * A read of a job the host does not hold (host-exec-jobs.ts unknownJob) consults the record of ids this
 * server sent (host-exec-sent-ids.ts), the same record a resend consults: one job never gets "no record,
 * send it again" from a read and "already ran" from its resend (2026-12-05 review).
 *
 * MACHINE SAFETY: the link, task and config are stand-ins; no socket or process.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-exec-unknown-job'))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async () => ({
    hasCapability: () => true,
    send: async (cmd: string) => (cmd === 'exec.read' ? { ok: false, code: 'unknown_job', error: 'unknown job' } : { ok: true, running: false, exitCode: 0, output: '' }),
    recheckQuiet: () => Promise.resolve('heard'),
  }),
}))
vi.mock('../../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: (h: string) => h }))
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({ resolveCaller: async () => ({ kind: 'session', record: { taskId: 't-unknown', claudeSessionId: 's-unknown', host: 'devbox' } }) }))
vi.mock('../../../src/core/task-manager.js', () => ({ getTask: async () => ({ title: 'Unknown job' }) }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: { macbox: {}, devbox: {} } }) }))
vi.mock('../../../src/core/hosts/joined-twins.js', () => ({ joinedAliasOf: () => () => null, foundTwinAliasOf: () => () => null }))
vi.mock('../../../src/core/hosts/host-exec-prompts.js', () => ({ promptRefusal: async () => null }))
vi.mock('../../../src/core/hosts/host-exec-grant.js', async () => ({
  ...(await vi.importActual<object>('../../../src/core/hosts/host-exec-grant.js')),
  GRANT_ID_RE: /^xg-[A-Za-z0-9-]{4,64}$/, grantFor: async () => 'xg-u', pinnedGrant: async () => 'xg-u', assertStillGranted: async () => 'xg-u', isOwnHost: async () => false,
  assertMayRead: async () => {}, mayTendRuns: async () => {}, readStopWatch: async () => ({ stopped: new Promise<never>(() => {}), off: () => {} }),
}))

import { execOnHost, HostExecError } from '../../../src/core/hosts/host-exec.js'
import { readHostJob } from '../../../src/core/hosts/host-exec-jobs.js'
import { noteSentId, resetSentIdsForTest } from '../../../src/core/hosts/host-exec-sent-ids.js'

beforeEach(() => { resetSentIdsForTest() })
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as HostExecError)

describe('a read of a job the host does not hold', () => {
  it('says this server sent it (it is gone), when only the sent-ids record of an earlier server run knows it', async () => {
    await execOnHost({ host: 'macbox', command: 'true', job_id: 'hx-unknown-001' } as never, 's-unknown')
    resetSentIdsForTest() // the server restarted: only the record on disk is left
    const err = await failure(readHostJob({ host: 'macbox', job_id: 'hx-unknown-001' }, 's-unknown'))
    expect(err).toMatchObject({ code: 'unknown_job' })
    expect(err!.message).toContain('Walnut started it at')
    expect(err!.message).not.toContain('no record of starting it')
  })

  it('says there is no record for an id this server never sent', async () => {
    const err = await failure(readHostJob({ host: 'macbox', job_id: 'hx-unknown-002' }, 's-unknown'))
    expect(err!.message).toContain('no record of starting it')
    await noteSentId({ jobId: 'hx-unknown-003', taskId: 't-unknown', host: 'macbox', command: 'true', startedAt: Date.now() })
    expect((await failure(readHostJob({ host: 'macbox', job_id: 'hx-unknown-003' }, 's-unknown')))!.message).toContain('Walnut started it at')
  })
})
