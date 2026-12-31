/**
 * host_exec's line through the whole call (src/core/hosts/host-exec.ts execOnHost, 2026-12-18
 * review): a call whose caller left while it waited at a full cap never runs, and a second call
 * with the same job_id while the first still waits answers with the first one's run, never a
 * second run under the same id.
 *
 * MACHINE SAFETY: the link is a stand-in object; no socket, process or file. The run path's
 * caller, task, config, grant and job record are stand-ins too. Fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-exec-line-calls'))

const stand = vi.hoisted(() => ({ runs: [] as string[] }))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async () => ({
    hasCapability: () => true,
    send: async (cmd: string, params: Record<string, unknown>) => {
      if (cmd === 'exec.run') { stand.runs.push(String(params.jobId)); return { ok: true, running: false, exitCode: 0, output: '' } }
      return { ok: false }
    },
    recheckQuiet: () => Promise.resolve('heard'),
  }),
}))
vi.mock('../../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: (h: string) => h }))
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({ resolveCaller: async () => ({ kind: 'session', record: { taskId: 't-line', claudeSessionId: 's-line', host: 'devbox' } }) }))
vi.mock('../../../src/core/task-manager.js', () => ({ getTask: async () => ({ title: 'Line calls' }) }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: { macbox: {}, devbox: {}, 'pod-check-1': { pod: {} } } }) }))
vi.mock('../../../src/core/hosts/joined-twins.js', () => ({ joinedAliasOf: () => () => null, foundTwinAliasOf: () => () => null }))
vi.mock('../../../src/core/hosts/host-exec-prompts.js', () => ({ promptRefusal: async () => null }))
vi.mock('../../../src/core/hosts/host-exec-jobs.js', () => ({ startedRun: () => undefined, noteStarted: async () => {} }))
vi.mock('../../../src/core/hosts/host-exec-grant.js', () => ({
  GRANT_ID_RE: /^xg-[A-Za-z0-9-]{4,64}$/, grantFor: async () => 'xg-line', pinnedGrant: async () => 'xg-line', assertStillGranted: async () => 'xg-line', isOwnHost: async () => false,
}))

import { execOnHost, resetHostExecForTest } from '../../../src/core/hosts/host-exec.js'
import { MAX_RUNNING_PER_TASK, MAX_WAITING_PER_TASK, release, running } from '../../../src/core/hosts/host-exec-slots.js'

/** The task's four places, held by runs that end only when a test says so. */
function fillTaskCap(): void {
  for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) {
    running.set(`hx-hold-${i}`, { taskId: 't-line', owner: 't-line', host: 'macbox', until: Date.now() + 60 * 60_000, at: 0, waitOnly: false })
  }
}

beforeEach(() => { vi.useFakeTimers(); stand.runs = []; resetHostExecForTest() })
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(60_000)
  vi.useRealTimers()
  resetHostExecForTest()
})

describe('host_exec calls in the line', () => {
  it('a call to a pod runs at once while its caller\'s four places are taken on other hosts', async () => {
    fillTaskCap()
    const onPod = execOnHost({ host: 'pod-check-1', command: 'echo pod' }, 's-line')
    const onMac = execOnHost({ host: 'macbox', command: 'echo mac' }, 's-line').then(() => null, (e: unknown) => e)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await onPod).toMatchObject({ running: false, exitCode: 0 })
    expect(stand.runs).toHaveLength(1)
    // The other hosts' limit still holds.
    await vi.advanceTimersByTimeAsync(180_000)
    expect(await onMac).toMatchObject({ status: 429, code: 'busy' })
    expect(stand.runs).toHaveLength(1)
  })

  it('a call whose caller left while it waited never runs, and its place goes to no one', async () => {
    fillTaskCap()
    const gone = new AbortController()
    const left = execOnHost({ host: 'macbox', command: 'echo gone' }, 's-line', { signal: gone.signal }).then(() => null, (e: unknown) => e)
    await vi.advanceTimersByTimeAsync(2_000)
    gone.abort()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await left).toMatchObject({ status: 499, code: 'caller_gone' })
    release('hx-hold-0')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(stand.runs).toEqual([])
    expect(running.size).toBe(MAX_RUNNING_PER_TASK - 1)
  })

  it('the same job_id again while its first call waits: one run, and the second call answers with it', async () => {
    fillTaskCap()
    const params = { host: 'macbox', command: 'echo once', job_id: 'hx-same-0001' }
    const first = execOnHost(params, 's-line')
    const again = execOnHost(params, 's-line')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(stand.runs).toEqual([])
    release('hx-hold-0')
    await vi.advanceTimersByTimeAsync(3_000)
    const [a, b] = await Promise.all([first, again])
    expect(stand.runs).toEqual(['hx-same-0001'])
    expect(a).toMatchObject({ jobId: 'hx-same-0001' })
    expect(b).toMatchObject({ jobId: 'hx-same-0001', sameJob: true })
  })

  it('a call that only waits starts at once while its task\'s places for work are full; a full set of its waits says so', async () => {
    fillTaskCap()
    const poll = await execOnHost({ host: 'macbox', command: 'tail --pid=1 -f x', job_id: 'hx-poll-0001', resumable: true, background: true }, 's-line')
    expect(poll).toMatchObject({ jobId: 'hx-poll-0001' })
    expect(stand.runs).toEqual(['hx-poll-0001'])
    for (let i = 0; i < MAX_WAITING_PER_TASK; i++) running.set(`hx-wait-${i}`, { taskId: 't-line', owner: 't-line', host: 'macbox', until: Date.now() + 60 * 60_000, at: 0, waitOnly: true })
    const full = execOnHost({ host: 'macbox', command: 'tail -f y', job_id: 'hx-poll-0002', resumable: true, background: true }, 's-line').then(() => null, (e: unknown) => e)
    await vi.advanceTimersByTimeAsync(30_000)
    const err = await full as { status: number; message: string; data: { cap: string; ownPace?: boolean } }
    expect(err).toMatchObject({ status: 429, code: 'busy', data: { cap: 'task-waits' } })
    expect(err.data.ownPace).toBeUndefined()
    expect(err.message).toContain(`already runs ${MAX_WAITING_PER_TASK} host_exec commands that only wait`)
  })
})
