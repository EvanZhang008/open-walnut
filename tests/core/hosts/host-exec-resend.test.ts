/**
 * A host_exec that names its own job_id (a resend of a lost call, after a server restart) and is
 * refused before it sent anything asks the host for that id first: its first run may still go there,
 * and "nothing ran" would send the agent to run the command twice (2026-12-05 review).
 *
 * MACHINE SAFETY: the link, task, config and grant are stand-ins; no socket, process or file.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-exec-resend'))

const stand = vi.hoisted(() => ({
  /** What the host answers an exec.read of the job id. */
  read: 'running' as 'running' | 'unknown_job' | 'unreachable',
  sent: [] as string[],
  refuseGrant: true,
  /** Whether the host's daemon recalls its jobs after its own restart (host-exec-recall-v1). */
  recall: true,
}))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async () => ({
    hasCapability: (c: string) => c !== 'host-exec-recall-v1' || stand.recall,
    send: async (cmd: string) => {
      stand.sent.push(cmd)
      if (cmd === 'exec.read') {
        if (stand.read === 'unreachable') throw new Error('link closed')
        return stand.read === 'running' ? { ok: true, running: true, output: 'first run output\n', offset: 0, nextOffset: 17 } : { ok: false, code: 'unknown_job', error: 'unknown job' }
      }
      return { ok: true, running: false, exitCode: 0, output: '' }
    },
    recheckQuiet: () => Promise.resolve('heard'),
  }),
}))
vi.mock('../../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: (h: string) => h }))
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({ resolveCaller: async () => ({ kind: 'session', record: { taskId: 't-resend', claudeSessionId: 's-resend', host: 'devbox' } }) }))
vi.mock('../../../src/core/task-manager.js', () => ({ getTask: async () => ({ title: 'Resend' }) }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: { macbox: {}, devbox: {} } }) }))
vi.mock('../../../src/core/hosts/joined-twins.js', () => ({ joinedAliasOf: () => () => null, foundTwinAliasOf: () => () => null }))
vi.mock('../../../src/core/hosts/host-exec-prompts.js', () => ({ promptRefusal: async () => null }))
vi.mock('../../../src/core/hosts/host-exec-jobs.js', () => ({ startedRun: () => undefined, noteStarted: async () => {} }))
vi.mock('../../../src/core/hosts/host-exec-grant.js', async () => {
  const { HostExecError } = await import('../../../src/core/hosts/host-exec-target.js')
  const revoked = async () => { if (stand.refuseGrant) throw new HostExecError('The user revoked this task\'s grant to use macbox.', 403, 'exec_grant_revoked') ; return 'xg-resend' }
  return {
    GRANT_ID_RE: /^xg-[A-Za-z0-9-]{4,64}$/, grantFor: revoked, pinnedGrant: revoked, assertStillGranted: revoked, isOwnHost: async () => false,
    assertMayRead: async () => {}, readStopWatch: async () => ({ stopped: new Promise<never>(() => {}), off: () => {} }),
  }
})

import { execOnHost, HostExecError, resetHostExecForTest } from '../../../src/core/hosts/host-exec.js'
import { resetSentIdsForTest } from '../../../src/core/hosts/host-exec-sent-ids.js'
import { heldRunOrRefusal, refusedBeforeSend } from '../../../src/core/hosts/host-exec-resend.js'

const JOB = 'hx-resend-0001'
const call = (extra: Record<string, unknown> = {}) => execOnHost({ host: 'macbox', command: 'sleep 5', job_id: JOB, ...extra } as never, 's-resend')

beforeEach(() => { stand.read = 'running'; stand.sent = []; stand.refuseGrant = true; stand.recall = true; resetHostExecForTest(); resetSentIdsForTest() })

describe('a host_exec under its own job_id that is refused before it sent anything', () => {
  it('answers the run the host holds, never a refusal that says nothing ran, and starts nothing', async () => {
    const out = await call()
    expect(out).toMatchObject({ jobId: JOB, running: true, sameJob: true })
    expect(stand.sent).toContain('exec.read')
    expect(stand.sent).not.toContain('exec.run')
  })

  it('keeps the refusal when the host says it holds no such job (nothing ran)', async () => {
    stand.read = 'unknown_job'
    const err = await call().then(() => null, (e: unknown) => e as HostExecError)
    expect(err).toMatchObject({ code: 'exec_grant_revoked', status: 403 })
    expect(err!.message).not.toContain(JOB)
  })

  it('names the id when the host cannot be asked, so the agent reads the run before running anything again', async () => {
    stand.read = 'unreachable'
    const err = await call().then(() => null, (e: unknown) => e as HostExecError)
    expect(err).toBeInstanceOf(HostExecError)
    expect(err!.message).toContain(`job_id ${JOB}`)
    expect(err!.message).toContain('host_exec_read')
    expect(err!.data).toMatchObject({ jobId: JOB, heldJobAsked: true })
  })

  it('a call with no job_id asks the host nothing and is refused as before', async () => {
    const err = await execOnHost({ host: 'macbox', command: 'sleep 5' } as never, 's-resend').then(() => null, (e: unknown) => e as HostExecError)
    expect(err).toMatchObject({ code: 'exec_grant_revoked' })
    expect(stand.sent).not.toContain('exec.read')
  })
})

describe('heldRunOrRefusal', () => {
  const refusal = () => new HostExecError('There was not time to start the command; nothing ran.', 503, 'host_offline')
  it('replaces only a refusal that came before the send', async () => {
    const started = new HostExecError('lost', 503, 'host_offline', { mayHaveStarted: true, jobId: JOB })
    expect(refusedBeforeSend(started)).toBe(false)
    expect(refusedBeforeSend(refusal())).toBe(true)
    expect(refusedBeforeSend(new HostExecError('bad', 400, 'bad_request'))).toBe(false)
    await expect(heldRunOrRefusal(started, JOB, 'macbox', async () => ({ never: true }))).rejects.toBe(started)
  })
  it('a job the host reports another run\'s leaves the refusal; one it forgot says so', async () => {
    const err = refusal()
    await expect(heldRunOrRefusal(err, JOB, 'macbox', async () => { throw new HostExecError('taken', 409, 'job_id_taken') })).rejects.toBe(err)
    const gone = new HostExecError('gone', 409, 'job_gone', { jobId: JOB })
    await expect(heldRunOrRefusal(refusal(), JOB, 'macbox', async () => { throw gone })).rejects.toBe(gone)
  })
})

describe('a daemon that forgets its jobs when it restarts (no host-exec-recall-v1)', () => {
  const run = (id = 'hx-resend-0002') => execOnHost({ host: 'macbox', command: 'sleep 5', job_id: id } as never, 's-resend')

  it('a resend after this server\'s own restart reads the host and is told the run is gone, never a second run', async () => {
    stand.refuseGrant = false
    stand.recall = false
    await run()
    expect(stand.sent.filter((c) => c === 'exec.run')).toHaveLength(1)
    // The server restarts: its memory is gone, the id is on disk. The daemon there restarted too and holds nothing.
    resetHostExecForTest()
    resetSentIdsForTest()
    stand.read = 'unknown_job'
    const err = await run().then(() => null, (e: unknown) => e as HostExecError)
    expect(err).toMatchObject({ code: 'job_gone' })
    expect(stand.sent.filter((c) => c === 'exec.run')).toHaveLength(1)
  })

  it('a daemon that recalls its jobs keeps no row: its own job_exists answers a resend', async () => {
    stand.refuseGrant = false
    await run('hx-resend-0003')
    resetHostExecForTest()
    resetSentIdsForTest()
    stand.read = 'unknown_job'
    await run('hx-resend-0003')
    expect(stand.sent.filter((c) => c === 'exec.run')).toHaveLength(2)
  })
})
