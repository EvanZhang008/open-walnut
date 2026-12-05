/**
 * A host_exec that names its own job_id and is refused before it sent anything (host-exec-resend.ts):
 * a first call is refused exactly as before, with no word of a job and no probe; a resend, an id this server
 * already sent to a host, asks the host for its run before the slot, the time check and the dial and answers
 * it, and a refusal that could not ask names the id, so an agent never reads "nothing ran" for a run the host
 * holds (2026-12-05 review).
 *
 * MACHINE SAFETY: the link, task and config are stand-ins; no socket or process. The grant module is
 * real for the read check (assertMayRead) and a stand-in for the rest. Files are under a temp home.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-exec-resend'))

const stand = vi.hoisted(() => ({
  /** What the host answers an exec.read of the job id. */
  read: 'running' as 'running' | 'unknown_job' | 'unreachable',
  /** What the host answers exec.run. */
  run: 'ok' as 'ok' | 'busy' | 'cwd_missing',
  sent: [] as string[],
  /** The grant check that refuses: 'letter' (grantFor, a letter waits for the user), 'late' (the look right before the send), or none. */
  refuse: null as null | 'letter' | 'late',
  /** With refuse 'late': the look (the Nth call of assertStillGranted) from which it refuses. */
  lateFrom: 1,
  lateCalls: 0,
  /** The host is not reached at all. */
  linkDown: false,
  /** The read check is the real one (no grant of this task exists in the temp home, so it refuses); else a stand-in that allows. */
  realRead: false,
}))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async () => {
    if (stand.linkDown) throw new Error('connection refused')
    return {
      hasCapability: () => true,
      send: async (cmd: string) => {
        stand.sent.push(cmd)
        if (cmd === 'exec.read') {
          if (stand.read === 'unreachable') throw new Error('link closed')
          return stand.read === 'running' ? { ok: true, running: true, output: 'first run output\n', offset: 0, nextOffset: 17 } : { ok: false, code: 'unknown_job', error: 'unknown job' }
        }
        if (cmd === 'exec.run' && stand.run === 'cwd_missing') return { ok: false, code: 'cwd_missing', error: 'the kept directory is gone' }
        if (cmd === 'exec.run' && stand.run === 'busy') return { ok: false, code: 'busy', error: 'the host runs too many commands' }
        return { ok: true, running: false, exitCode: 0, output: '' }
      },
      recheckQuiet: () => Promise.resolve('heard'),
    }
  },
}))
vi.mock('../../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: (h: string) => h }))
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({ resolveCaller: async () => ({ kind: 'session', record: { taskId: 't-resend', claudeSessionId: 's-resend', host: 'devbox' } }) }))
vi.mock('../../../src/core/task-manager.js', () => ({ getTask: async () => ({ title: 'Resend' }) }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: { macbox: {}, devbox: {} } }) }))
vi.mock('../../../src/core/hosts/joined-twins.js', () => ({ joinedAliasOf: () => () => null, foundTwinAliasOf: () => () => null }))
// keep: true reads the task's kept directory: here, one the host no longer has.
vi.mock('../../../src/core/hosts/host-exec-keep.js', async () => ({ ...(await vi.importActual<object>('../../../src/core/hosts/host-exec-keep.js')), keptState: async () => ({ gen: 'g1', dir: '/kept/dir' }) }))
vi.mock('../../../src/core/hosts/host-exec-prompts.js', () => ({ promptRefusal: async () => null }))
vi.mock('../../../src/core/hosts/host-exec-jobs.js', () => ({ startedRun: () => undefined, noteStarted: async () => {} }))
vi.mock('../../../src/core/hosts/host-exec-grant.js', async () => {
  const real = await vi.importActual<typeof import('../../../src/core/hosts/host-exec-grant.js')>('../../../src/core/hosts/host-exec-grant.js')
  const { HostExecError } = await import('../../../src/core/hosts/host-exec-target.js')
  const letter = async () => {
    if (stand.refuse === 'letter') throw new HostExecError('Walnut asked the user for a grant to use macbox (letter hl-1): wait for the answer.', 403, 'exec_grant_required', { letterId: 'hl-1' })
    return 'xg-resend'
  }
  const late = async () => {
    if (stand.refuse === 'late' && ++stand.lateCalls >= stand.lateFrom) throw new HostExecError('The user revoked this task\'s grant to use macbox.', 403, 'exec_grant_revoked')
    return 'xg-resend'
  }
  const mayRead = (...a: Parameters<typeof real.assertMayRead>) => (stand.realRead ? real.assertMayRead(...a) : Promise.resolve())
  const watch = (...a: Parameters<typeof real.readStopWatch>) => (stand.realRead ? real.readStopWatch(...a) : Promise.resolve({ stopped: new Promise<never>(() => {}), off: () => {} }))
  return { ...real, GRANT_ID_RE: /^xg-[A-Za-z0-9-]{4,64}$/, grantFor: letter, pinnedGrant: letter, assertStillGranted: late, isOwnHost: async () => false, assertMayRead: mayRead, readStopWatch: watch }
})

import { execOnHost, HostExecError, resetHostExecForTest } from '../../../src/core/hosts/host-exec.js'
import { resetSentIdsForTest, sentIdOf } from '../../../src/core/hosts/host-exec-sent-ids.js'
import { refusedBeforeSend, withHeldJobLineIfRefused } from '../../../src/core/hosts/host-exec-resend.js'

let n = 0
const newId = () => `hx-resend-${String(++n).padStart(4, '0')}`
const call = (id: string, extra: Record<string, unknown> = {}) => execOnHost({ host: 'macbox', command: 'sleep 5', job_id: id, ...extra } as never, 's-resend')
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as HostExecError)
/** A server restart: its memory of runs and sent ids is gone, the ids on disk stay. */
const restart = () => { resetHostExecForTest(); resetSentIdsForTest() }
/** A first call that went out: the id is on record. */
async function sentFirst(id: string): Promise<void> {
  await call(id)
  expect(stand.sent.filter((c) => c === 'exec.run')).toHaveLength(1)
  restart()
  stand.sent = []
}

beforeEach(() => { stand.read = 'running'; stand.run = 'ok'; stand.sent = []; stand.refuse = null; stand.lateFrom = 1; stand.lateCalls = 0; stand.linkDown = false; stand.realRead = false; restart() })

describe('a first call under its own job_id that is refused before it sent anything', () => {
  it('keeps the grant letter\'s refusal untouched: no probe, no word of a job that never existed', async () => {
    stand.realRead = true // the real read check would refuse a probe with a grant-missing error naming the job
    stand.refuse = 'letter'
    const err = await failure(call(newId()))
    expect(err).toMatchObject({ code: 'exec_grant_required', status: 403, data: { letterId: 'hl-1' } })
    expect(err!.message).not.toContain('hx-resend')
    expect(err!.data).not.toHaveProperty('jobId')
    expect(stand.sent).toEqual([])
  })

  it('keeps a refusal after the grant check, an offline host included, as it was', async () => {
    stand.refuse = 'late'
    expect(await failure(call(newId()))).toMatchObject({ code: 'exec_grant_revoked' })
    stand.refuse = null
    stand.linkDown = true
    const err = await failure(call(newId()))
    expect(err).toBeInstanceOf(HostExecError)
    expect(err!.message).not.toContain('host_exec_read')
    expect(stand.sent).toEqual([])
  })

  it('a call with no job_id is refused as before', async () => {
    stand.refuse = 'letter'
    expect(await failure(execOnHost({ host: 'macbox', command: 'sleep 5' } as never, 's-resend'))).toMatchObject({ code: 'exec_grant_required' })
    expect(stand.sent).toEqual([])
  })
})

describe('a resend: an id this server already sent', () => {
  it('after this server\'s restart answers the run the host holds, past a grant look that would refuse, and starts nothing', async () => {
    const id = newId()
    await sentFirst(id)
    // The look right before a send (and the slot, the time check, the dial) is never reached: the host is asked first.
    stand.refuse = 'late'
    const out = await call(id)
    expect(out).toMatchObject({ jobId: id, running: true, sameJob: true })
    expect(stand.sent).toContain('exec.read')
    expect(stand.sent).not.toContain('exec.run')
  })

  it('a host that no longer holds the run says so, and nothing runs again', async () => {
    const id = newId()
    await sentFirst(id)
    stand.read = 'unknown_job'
    expect(await failure(call(id))).toMatchObject({ code: 'job_gone' })
    expect(stand.sent).not.toContain('exec.run')
  })

  it('names the id when the host cannot be asked or was not reached', async () => {
    const id = newId()
    await sentFirst(id)
    stand.read = 'unreachable'
    const unasked = await failure(call(id))
    expect(unasked!.message).toContain(`job_id ${id}`)
    expect(unasked!.message).toContain('host_exec_read')
    expect(unasked!.data).toMatchObject({ jobId: id, heldJobAsked: true })
    stand.linkDown = true
    const offline = await failure(call(id))
    expect(offline!.message).toContain(`job_id ${id}`)
    expect(stand.sent.filter((c) => c === 'exec.read')).toHaveLength(1)
  })

  it('names the id on the grant letter\'s refusal too, and keeps the letter\'s data', async () => {
    const id = newId()
    await sentFirst(id)
    stand.refuse = 'letter'
    const err = await failure(call(id))
    expect(err).toMatchObject({ code: 'exec_grant_required', data: { letterId: 'hl-1', jobId: id } })
    expect(err!.message).toContain(`job_id ${id}`)
    expect(stand.sent).toEqual([])
  })

  it('a read the real grant check refuses (the grant is gone) names the job and that it keeps running', async () => {
    const id = newId()
    await sentFirst(id)
    stand.realRead = true
    const err = await failure(call(id))
    expect(err).toMatchObject({ code: 'exec_grant_missing', data: { jobId: id } })
    expect(err!.message).toContain(id)
    expect(stand.sent).not.toContain('exec.run')
  })

  it('a run the host refused (busy) was never sent: the same id runs afresh later, with no word of a job', async () => {
    const id = newId()
    stand.run = 'busy'
    const refused = await failure(call(id))
    expect(refused).toBeInstanceOf(HostExecError)
    // Decided on entry: this call's own send wrote the id down, and that never makes it a resend.
    expect(refused!.message).not.toContain(id)
    expect(await sentIdOf(id)).toBeUndefined()
    restart()
    stand.run = 'ok'
    stand.sent = []
    await call(id)
    expect(stand.sent).toContain('exec.run')
  })
})

describe('the retry in a fresh directory when the kept one is gone (keep: true)', () => {
  it('refused by the last grant look before it goes: nothing ran, so the id is taken back', async () => {
    const id = newId()
    stand.run = 'cwd_missing'
    // The looks before the first send pass (slot, dial, the last look); the retry's look refuses.
    stand.refuse = 'late'
    stand.lateFrom = 5
    const err = await failure(call(id, { keep: true }))
    expect(err).toMatchObject({ code: 'exec_grant_revoked' })
    expect(stand.sent.filter((c) => c === 'exec.run')).toHaveLength(1)
    expect(await sentIdOf(id)).toBeUndefined()
    expect(err!.message).not.toContain(id)
  })
})

describe('withHeldJobLineIfRefused', () => {
  const refusal = () => new HostExecError('There was not time to start the command; nothing ran.', 503, 'host_offline')
  it('adds the line to a refusal before the run, never to one that may have started it or to a bad request', () => {
    const started = new HostExecError('lost', 503, 'host_offline', { mayHaveStarted: true, jobId: 'hx-a' })
    expect(refusedBeforeSend(started)).toBe(false)
    expect(refusedBeforeSend(refusal())).toBe(true)
    expect(refusedBeforeSend(new HostExecError('bad', 400, 'bad_request'))).toBe(false)
    expect(withHeldJobLineIfRefused(started, 'hx-a', 'macbox').message).toBe('lost')
    expect(withHeldJobLineIfRefused(refusal(), 'hx-a', 'macbox').message).toContain('job_id hx-a')
  })
})
