/**
 * The controls a leader hands whole to the host that runs a session (host-judged-controls.ts):
 * a stop and a mode change go as one `lifecycle` call to that host; the leader writes only its own
 * fields and moves the task's slots. An in-place rewind goes the same way, and the cuts the host
 * answers are in the leader's row at once. A model or effort pick goes the same way too, and
 * nothing of it is written here.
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
// The sentence that names a host reads the hosts config: the host's key stands for its name here.
vi.mock('../../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: async (host: string) => host }))

import { HostNeedsUpdateError, PICK_VIA_COMPANION_WAIT_MS, changeEffortOnHost, changeModeOnHost, changeModelOnHost, olderHostPickRefusal, onJudgingHost, rewindInPlaceOnHost, terminateOnHost } from '../../../src/core/sessions/host-judged-controls.js'
import { FORWARD_TARGET_TIMEOUT_MS } from '../../../src/web/v1-forward/policy.js'
import { SessionControlError } from '../../../src/core/sessions/session-controls.js'
import { HOST_SESSIONS_OFF, HostCallError, NOT_OWN_SESSION } from '../../../src/core/session-channel/host-api.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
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

describe('a model or effort pick of a host-run session', () => {
  const model = { model: 'sonnet', cliModel: 'sonnet', appliedLive: true, effectiveModel: 'claude-sonnet-5-6' }
  const effort = { effort: 'low', appliedLive: false, overridden: false }

  beforeEach(() => {
    m.proxy = { host: 'devbox', call: vi.fn() }
    m.rows.clear()
    m.updates = []
  })

  it('goes to the host as one lifecycle call, a model pick with who picked it, and nothing of it is written here', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', judge: 'host', host: 'devbox' })
    m.proxy!.call.mockResolvedValue(model)
    expect(await changeModelOnHost('s1', 'sonnet', 'agent')).toEqual(model)
    expect(m.proxy!.call).toHaveBeenLastCalledWith('changeSessionModel', ['sonnet', 'agent'], 'lifecycle', 60_000)
    // Walnut's own switch names nobody: the host leaves the one-turn mark as it is.
    await changeModelOnHost('s1', 'sonnet', undefined)
    expect(m.proxy!.call).toHaveBeenLastCalledWith('changeSessionModel', ['sonnet', undefined], 'lifecycle', 60_000)
    m.proxy!.call.mockResolvedValue(effort)
    expect(await changeEffortOnHost('s1', 'low')).toEqual(effort)
    expect(m.proxy!.call).toHaveBeenLastCalledWith('changeSessionEffort', ['low'], 'lifecycle', 60_000)
    // A pick that came through the companion waits less (PICK_VIA_COMPANION_WAIT_MS).
    await changeModelOnHost('s1', 'sonnet', 'person', PICK_VIA_COMPANION_WAIT_MS)
    expect(m.proxy!.call).toHaveBeenLastCalledWith('changeSessionModel', ['sonnet', 'person'], 'lifecycle', PICK_VIA_COMPANION_WAIT_MS)
    await changeEffortOnHost('s1', 'low', PICK_VIA_COMPANION_WAIT_MS)
    expect(m.proxy!.call).toHaveBeenLastCalledWith('changeSessionEffort', ['low'], 'lifecycle', PICK_VIA_COMPANION_WAIT_MS)
    // The pick, and an agent pick's one-turn mark, are the host's row's: its row record brings them.
    expect(m.updates).toEqual([])
  })

  it('the wait of a pick that came through the companion ends before the companion gives up on this server', () => {
    // The shorter of the companion's two waits is its forwarded call's (its relay has 30 s): past
    // it the phone hears "your Mac did not answer" about a Mac that was waiting for the host.
    expect(PICK_VIA_COMPANION_WAIT_MS).toBeLessThan(FORWARD_TARGET_TIMEOUT_MS)
  })

  it('a host from before the member answers nothing: the caller goes on as before it', async () => {
    for (const error of ['not_allowed', 'no_such_member']) {
      m.proxy!.call.mockRejectedValue(new HostCallError('changeSessionModel', 'devbox', error))
      expect(await changeModelOnHost('s1', 'sonnet', 'person')).toBeNull()
      m.proxy!.call.mockRejectedValue(new HostCallError('changeSessionEffort', 'devbox', error))
      expect(await changeEffortOnHost('s1', 'low')).toBeNull()
    }
  })

  it('a refusal of the pick on its host (an unknown model, an effort the model does not take) is the same refusal here', async () => {
    const refusal = new SessionControlError('Model "haiku" does not support "max" reasoning effort', 409)
    m.proxy!.call.mockRejectedValue(refusal)
    await expect(changeEffortOnHost('s1', 'max')).rejects.toBe(refusal)
    await expect(changeModelOnHost('s1', 'nope', 'person')).rejects.toBe(refusal)
  })

  it('a host that cannot be asked is said in its own name, never as a pick that was kept', async () => {
    m.proxy!.call.mockRejectedValue(markLinkFailure(new Error('no link to devbox'), 'no-link'))
    for (const pick of [() => changeModelOnHost('s1', 'sonnet', 'person'), () => changeEffortOnHost('s1', 'low')]) {
      const err = await pick().catch((e: unknown) => e)
      expect(err).toBeInstanceOf(SessionControlError)
      expect(err).toMatchObject({ statusCode: 503, extra: { code: 'host_reconnecting', host: 'devbox' } })
    }
  })

  it('a host that is not ready to take the pick changed nothing, and says so', async () => {
    for (const error of [NOT_OWN_SESSION, HOST_SESSIONS_OFF]) {
      m.proxy!.call.mockRejectedValue(new HostCallError('changeSessionModel', 'devbox', error))
      await expect(changeModelOnHost('s1', 'sonnet', 'person')).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
      m.proxy!.call.mockRejectedValue(new HostCallError('changeSessionEffort', 'devbox', error))
      await expect(changeEffortOnHost('s1', 'low')).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    }
  })

  it('a lost answer, a failure on the host and an answer with no result never read as changed', async () => {
    m.proxy!.call.mockRejectedValue(new Error('host call timed out after 60000ms'))
    const lost = await changeModelOnHost('s1', 'sonnet', 'person').catch((e: unknown) => e) as SessionControlError
    expect(lost).toMatchObject({ statusCode: 503, extra: { code: 'host_pick_unconfirmed' } })
    // The call's own words stay in the log: the sentence is one a person reads.
    expect(lost.message).not.toMatch(/timed out|changeSession/)
    m.proxy!.call.mockRejectedValue(new HostCallError('changeSessionEffort', 'devbox', 'the session store is locked'))
    await expect(changeEffortOnHost('s1', 'low')).rejects.toMatchObject({ statusCode: 503, extra: { code: 'host_pick_unconfirmed' } })
    for (const answer of [null, undefined, true, 'sonnet']) {
      m.proxy!.call.mockResolvedValue(answer)
      await expect(changeModelOnHost('s1', 'sonnet', 'person')).rejects.toMatchObject({ statusCode: 502, extra: { code: 'host_pick_unconfirmed' } })
    }
    expect(m.updates).toEqual([])
  })
})

describe('a pick the live apply did not take, on a host from before it kept picks', () => {
  const at = { sessionId: 's1', host: 'devbox' }

  it('no CLI of the session ran to take it: the host needs an update, and nothing changed', async () => {
    for (const failure of [undefined, new HostCallError('applyModel', 'devbox', 'no_live_session'), new HostCallError('applyEffort', 'devbox', 'session not started')]) {
      const err = await olderHostPickRefusal(failure, at)
      expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_needs_update' } })
      expect(err.message).toMatch(/nothing was changed/)
    }
  })

  it('a running CLI that did not confirm it may hold it: not confirmed, never "nothing changed"', async () => {
    // The session object on the host takes the value before it asks its CLI, and writes it with its next turn end.
    const late = [
      new HostCallError('applyModel', 'devbox', 'apply_flag_settings timed out'),
      new HostCallError('applyEffort', 'devbox', 'failed to write apply_flag_settings control_request to session'),
      new Error('host call timed out after 30000ms'),
    ]
    for (const failure of late) {
      const err = await olderHostPickRefusal(failure, at)
      expect(err).toMatchObject({ statusCode: 503, extra: { code: 'host_pick_unconfirmed' } })
      // The call's own words stay in the log.
      expect(err.message).not.toMatch(/apply_flag_settings|timed out|nothing was changed/)
    }
  })

  it('its host away is said in the host\'s name, and a refusal that came back is the same refusal', async () => {
    const away = await olderHostPickRefusal(markLinkFailure(new Error('no link to devbox'), 'no-link'), at)
    expect(away).toMatchObject({ statusCode: 503, extra: { code: 'host_reconnecting', host: 'devbox' } })
    const refusal = new SessionControlError('Can\'t reach devbox right now', 503, { code: 'host_unreachable' })
    expect(await olderHostPickRefusal(refusal, at)).toBe(refusal)
  })
})
