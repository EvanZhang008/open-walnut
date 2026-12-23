/**
 * The controls a leader hands whole to the host that runs a session (host-judged-controls.ts):
 * a stop and a mode change go as one `lifecycle` call to that host; the leader writes only its own
 * fields and moves the task's slots. An in-place rewind goes the same way, and the cuts the host
 * answers are in the leader's row at once.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  proxy: null as null | { host?: string; call: ReturnType<typeof vi.fn> },
  rows: new Map<string, Record<string, unknown>>(),
  updates: [] as Array<[string, Record<string, unknown>]>,
  slots: [] as unknown[][],
  /** The row store refuses its next conditional write. */
  failWrite: false,
}))

vi.mock('../../../src/providers/host-judged-runner.js', () => ({ hostJudgedSession: () => m.proxy }))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (sid: string) => m.rows.get(sid) ?? null,
  updateSessionRecord: async (sid: string, u: Record<string, unknown>) => {
    m.updates.push([sid, u])
    const row = { ...(m.rows.get(sid) ?? {}), ...u }
    m.rows.set(sid, row)
    return row
  },
  updateSessionRecordConditionally: async (sid: string, u: Record<string, unknown>, should: (row: Record<string, unknown>) => boolean) => {
    if (m.failWrite) throw new Error('the session store is locked')
    const held = m.rows.get(sid)
    if (!held || !should(held)) return null
    m.updates.push([sid, u])
    const row = { ...held, ...u }
    m.rows.set(sid, row)
    return row
  },
}))
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  reconcileModeSlots: async (...args: unknown[]) => { m.slots.push(args) },
}))

import { HostNeedsUpdateError, changeModeOnHost, onJudgingHost, rewindInPlaceOnHost, terminateOnHost } from '../../../src/core/sessions/host-judged-controls.js'
import { SessionControlError } from '../../../src/core/sessions/session-controls.js'
import { HostCallError } from '../../../src/core/session-channel/host-api.js'
import { _resetSessionCommandGateForTesting, noteHostTakesChecks } from '../../../src/core/sessions/session-command-gate.js'

describe('host-judged controls', () => {
  beforeEach(() => {
    m.proxy = { call: vi.fn() }
    m.rows.clear()
    m.updates = []
    m.slots = []
  })

  it('a stop is the host\'s answer, asked as a lifecycle call', async () => {
    m.proxy!.call.mockResolvedValue({ status: 'terminated', sessionId: 's1', tookMs: 3 })
    expect(await terminateOnHost('s1', { force: true, by: 'person' })).toEqual({ status: 'terminated', sessionId: 's1', tookMs: 3 })
    expect(m.proxy!.call).toHaveBeenCalledWith('terminateSession', [{ force: true, by: 'person' }], 'lifecycle')
  })

  it('a stop the host answered as done is in the leader\'s row at once, so a send right after it meets no stop fence', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', judge: 'host', host: 'devbox', stopRequest: { id: 'st1', requestedAt: '2026-11-24T00:00:00.000Z', state: 'pending' } })
    m.proxy!.call.mockResolvedValue({ status: 'terminated', sessionId: 's1', stopRequest: { id: 'st1', requestedAt: '2026-11-24T00:00:00.000Z', state: 'confirmed' } })
    await terminateOnHost('s1', { force: true })
    expect(m.updates).toEqual([['s1', { stopRequest: { id: 'st1', requestedAt: '2026-11-24T00:00:00.000Z', state: 'confirmed' } }]])
  })

  it('a pending stop, a stop with no record, a later stop already here and a row no host judges are left to the channel', async () => {
    const later = { id: 'st2', requestedAt: '2026-11-24T00:05:00.000Z', state: 'pending' }
    for (const [row, answer] of [
      [{ judge: 'host', host: 'devbox' }, { status: 'pending', sessionId: 's1', stopRequest: { id: 'st1', requestedAt: '2026-11-24T00:00:00.000Z', state: 'pending' } }],
      [{ judge: 'host', host: 'devbox' }, { status: 'terminated', sessionId: 's1' }],
      [{ judge: 'host', host: 'devbox', stopRequest: later }, { status: 'terminated', sessionId: 's1', stopRequest: { id: 'st1', requestedAt: '2026-11-24T00:00:00.000Z', state: 'confirmed' } }],
      [{ host: 'devbox' }, { status: 'terminated', sessionId: 's1', stopRequest: { id: 'st1', requestedAt: '2026-11-24T00:00:00.000Z', state: 'confirmed' } }],
    ] as const) {
      m.rows.set('s1', { claudeSessionId: 's1', ...row })
      m.proxy!.call.mockResolvedValue(answer)
      await terminateOnHost('s1', {})
    }
    expect(m.updates).toEqual([])
  })

  it('a mode change goes to the host; the leader writes its own fields and moves the slots', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', mode: 'bypass', title: 'Old' })
    m.proxy!.call.mockResolvedValue({ mode: 'plan' })
    const row = await changeModeOnHost({ claudeSessionId: 's1', mode: 'bypass' } as never, 's1', 'plan', { title: 'New' })
    expect(m.proxy!.call).toHaveBeenCalledWith('changeSessionModeOf', ['plan'], 'lifecycle')
    // The mode is not written here: the host's row record brings it back.
    expect(m.updates).toEqual([['s1', { title: 'New' }]])
    expect(m.slots).toHaveLength(1)
    expect(m.slots[0].slice(1)).toEqual(['s1', 'bypass', 'plan'])
    expect(row).toMatchObject({ title: 'New', mode: 'plan' })
  })

  it('a mode change with no leader field writes nothing here', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', mode: 'bypass' })
    m.proxy!.call.mockResolvedValue({ mode: 'plan' })
    await changeModeOnHost({ claudeSessionId: 's1', mode: 'bypass' } as never, 's1', 'plan', {})
    expect(m.updates).toEqual([])
  })

  it('a session no host runs is refused', async () => {
    m.proxy = null
    await expect(terminateOnHost('s1', {})).rejects.toThrow(/not run by a host/)
  })

  it('a check (supervision, a line\'s fate, a pending start\'s cancel) goes only to a host that names the checks capability', async () => {
    _resetSessionCommandGateForTesting()
    m.proxy = { host: 'devbox', call: vi.fn().mockResolvedValue(true) }
    for (const member of ['readSessionSupervision', 'lineAlreadyRan', 'cancelPendingStart'] as const) {
      await expect(onJudgingHost('s1', member, [])).rejects.toBeInstanceOf(HostNeedsUpdateError)
    }
    expect(m.proxy.call).not.toHaveBeenCalled()
    // A stop is no check: an older host takes it as before.
    m.proxy.call.mockResolvedValue({ status: 'terminated', sessionId: 's1' })
    await terminateOnHost('s1', { force: true })
    expect(m.proxy.call).toHaveBeenCalledTimes(1)
    noteHostTakesChecks('devbox', true)
    m.proxy.call.mockResolvedValue(true)
    expect(await onJudgingHost('s1', 'lineAlreadyRan', ['u1', []])).toBe(true)
    expect(m.proxy.call).toHaveBeenLastCalledWith('lineAlreadyRan', ['u1', []], 'lifecycle')
  })
})

describe('an in-place rewind of a host-run session', () => {
  const cut = (uuid: string) => ({ uuid, lastUuidAtCommit: `${uuid}-tip`, at: '2026-12-23T00:00:00.000Z' })
  const rewound = { status: 'rewound', mode: 'in-place', sourceSessionId: 's1', sessionId: 's1', title: 'T', sourceArchived: false, restoredPrompt: 'again' }

  beforeEach(() => {
    m.proxy = { host: 'devbox', call: vi.fn() }
    m.rows.clear()
    m.updates = []
    m.failWrite = false
  })

  it('a row write that fails here after the host rewound does not turn its answer into a failure', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', judge: 'host', host: 'devbox' })
    m.proxy!.call.mockResolvedValue({ result: rewound, inPlaceRewinds: [cut('a1')] })
    m.failWrite = true
    // The rewind is done on the host: its row record brings the same cut over the channel.
    expect(await rewindInPlaceOnHost('s1', { messageUuid: 'u3' })).toEqual(rewound)
    expect(m.updates).toEqual([])
  })

  it('goes to the host as one lifecycle call, and the cuts it answers are in the leader\'s row at once', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', judge: 'host', host: 'devbox' })
    m.proxy!.call.mockResolvedValue({ result: rewound, inPlaceRewinds: [cut('a1')] })
    expect(await rewindInPlaceOnHost('s1', { messageUuid: 'u3', restoreFiles: true })).toEqual(rewound)
    // Longer than a call's default wait: the host stops the CLI, reads its transcript twice and respawns it.
    expect(m.proxy!.call).toHaveBeenCalledWith('rewindSessionInPlace', [{ messageUuid: 'u3', restoreFiles: true }], 'lifecycle', 180_000)
    // Only the cuts: the resume point is the host's spawn plumbing, cleared there at the next turn's end.
    expect(m.updates).toEqual([['s1', { inPlaceRewinds: [cut('a1')] }]])
  })

  it('cuts the row already holds (the host\'s own record came first, or a later rewind\'s) are not written back', async () => {
    m.proxy!.call.mockResolvedValue({ result: rewound, inPlaceRewinds: [cut('a1')] })
    for (const row of [
      { judge: 'host', host: 'devbox', inPlaceRewinds: [cut('a1')] },
      { judge: 'host', host: 'devbox', inPlaceRewinds: [cut('a1'), cut('a2')] },
      // A row no host judges (taken back meanwhile) is this server's own to write.
      { host: 'devbox' },
    ]) {
      m.rows.set('s1', { claudeSessionId: 's1', ...row })
      await rewindInPlaceOnHost('s1', { messageUuid: 'u3' })
    }
    expect(m.updates).toEqual([])
  })

  it('a host from before the member is refused as one that needs its update, with nothing written', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', judge: 'host', host: 'devbox' })
    for (const error of ['not_allowed', 'no_such_member']) {
      m.proxy!.call.mockRejectedValue(new HostCallError('rewindSessionInPlace', 'devbox', error))
      const err = await rewindInPlaceOnHost('s1', { messageUuid: 'u3' }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(SessionControlError)
      expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_needs_update' } })
    }
    expect(m.updates).toEqual([])
  })

  it('a refusal of the session on its host (off the chain, the first message) is the same refusal here', async () => {
    const refusal = new SessionControlError('This is the first message of the conversation', 409)
    m.proxy!.call.mockRejectedValue(refusal)
    await expect(rewindInPlaceOnHost('s1', { messageUuid: 'u1' })).rejects.toBe(refusal)
  })

  it('a lost answer, a failure on the host and an answer with no result never read as rewound', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', judge: 'host', host: 'devbox' })
    m.proxy!.call.mockRejectedValue(new Error('host call timed out after 180000ms'))
    await expect(rewindInPlaceOnHost('s1', { messageUuid: 'u3' })).rejects.toMatchObject({ statusCode: 503, extra: { code: 'host_rewind_unconfirmed' } })
    m.proxy!.call.mockRejectedValue(new HostCallError('rewindSessionInPlace', 'devbox', 'Could not read the session transcript to record the rewind'))
    await expect(rewindInPlaceOnHost('s1', { messageUuid: 'u3' })).rejects.toMatchObject({ statusCode: 503, extra: { code: 'host_rewind_unconfirmed' } })
    for (const answer of [null, {}, { result: { status: 'refused' } }, { inPlaceRewinds: [cut('a1')] }]) {
      m.proxy!.call.mockResolvedValue(answer)
      await expect(rewindInPlaceOnHost('s1', { messageUuid: 'u3' })).rejects.toMatchObject({ statusCode: 502, extra: { code: 'host_rewind_unconfirmed' } })
    }
    expect(m.updates).toEqual([])
  })
})
