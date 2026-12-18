/**
 * A read of a job the host does not hold (host-exec-jobs.ts unknownJob) consults the record of ids this
 * server sent (host-exec-sent-ids.ts), the same record a resend consults: one job never gets "no record,
 * send it again" from a read and "already ran" from its resend (2026-12-05 review).
 *
 * And what the host's "never started" takes away of that record (forgetNeverStarted): only what a
 * send that was over before the host was asked wrote down, of the asking task on that host. 2026-12-18
 * review: it took whatever was under the id, so a read answered beside the same call sent again
 * took the place and the id of the run that call had just started, and another task's use of the id.
 * Through a real server and real process managers: tests/e2e/host-exec-never-started-e2e.test.ts.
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
import { forgetNeverStarted, noteStarted, readHostJob, startedRun } from '../../../src/core/hosts/host-exec-jobs.js'
import { noteSentId, resetSentIdsForTest, sentIdOf } from '../../../src/core/hosts/host-exec-sent-ids.js'
import { running, sendBegins } from '../../../src/core/hosts/host-exec-slots.js'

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

describe('what the host\'s "never started" takes away of Walnut\'s own record of an id', () => {
  const ME = { taskId: 't-unknown', host: 'macbox' }
  /** As a send that is over left them: its place in the caps, the run among its task's, and the id on disk. */
  async function wroteDown(jobId: string, of: { taskId: string; host: string }, at: number): Promise<void> {
    running.set(jobId, { ...of, owner: of.taskId, until: at + 60 * 60_000, at, waitOnly: false, startedAt: at })
    noteStarted({ jobId, ...of, command: 'make deploy', startedAt: at })
    await noteSentId({ jobId, ...of, command: 'make deploy', startedAt: at })
  }
  const held = async (jobId: string) => ({ place: running.has(jobId), run: startedRun(jobId) !== undefined, id: (await sentIdOf(jobId)) !== undefined })
  const ALL = { place: true, run: true, id: true }
  const NONE = { place: false, run: false, id: false }
  // A send that was over ten seconds ago.
  const sentAt = () => Date.now() - 10_000

  it('takes what a send that was over before the host was asked wrote down', async () => {
    const at = sentAt()
    await wroteDown('hx-never-rec-001', ME, at)
    await forgetNeverStarted('hx-never-rec-001', ME, at + 5_000)
    expect(await held('hx-never-rec-001')).toEqual(NONE)
    // The id on disk went too: a restart of the server does not bring it back.
    resetSentIdsForTest()
    expect(await sentIdOf('hx-never-rec-001')).toBeUndefined()
  })

  it('leaves what was written down since the host was asked: that is the run the host started after it answered', async () => {
    const at = sentAt()
    await wroteDown('hx-never-rec-002', ME, at)
    await forgetNeverStarted('hx-never-rec-002', ME, at - 5_000)
    expect(await held('hx-never-rec-002')).toEqual(ALL)
    // Asked in the same millisecond: not known to be before, so it stays (the next answer that says so takes it).
    await forgetNeverStarted('hx-never-rec-002', ME, at)
    expect(await held('hx-never-rec-002')).toEqual(ALL)
    // One of the three written since is enough: the run is noted when its send is over, after its place and its id.
    await wroteDown('hx-never-rec-003', ME, at)
    noteStarted({ jobId: 'hx-never-rec-003', ...ME, command: 'make deploy', startedAt: at + 8_000 })
    await forgetNeverStarted('hx-never-rec-003', ME, at + 5_000)
    expect(await held('hx-never-rec-003')).toEqual(ALL)
    running.delete('hx-never-rec-002')
    running.delete('hx-never-rec-003')
  })

  it('leaves everything while a call is sending the id, however old what is written under it, and takes it once that call is over', async () => {
    const at = sentAt()
    await wroteDown('hx-never-rec-004', ME, at)
    const first = sendBegins('hx-never-rec-004')
    const second = sendBegins('hx-never-rec-004')
    await forgetNeverStarted('hx-never-rec-004', ME, at + 5_000)
    expect(await held('hx-never-rec-004')).toEqual(ALL)
    // One of two calls is over (said twice, which counts once): the other still sends it.
    first()
    first()
    await forgetNeverStarted('hx-never-rec-004', ME, at + 5_000)
    expect(await held('hx-never-rec-004')).toEqual(ALL)
    second()
    await forgetNeverStarted('hx-never-rec-004', ME, at + 5_000)
    expect(await held('hx-never-rec-004')).toEqual(NONE)
  })

  it('leaves another task\'s use of the id, and this task\'s on another host', async () => {
    const at = sentAt()
    await wroteDown('hx-never-rec-005', { taskId: 't-other', host: 'macbox' }, at)
    await forgetNeverStarted('hx-never-rec-005', ME, at + 5_000)
    expect(await held('hx-never-rec-005')).toEqual(ALL)
    await wroteDown('hx-never-rec-006', { taskId: 't-unknown', host: 'devbox' }, at)
    await forgetNeverStarted('hx-never-rec-006', ME, at + 5_000)
    expect(await held('hx-never-rec-006')).toEqual(ALL)
    running.delete('hx-never-rec-005')
    running.delete('hx-never-rec-006')
  })
})
