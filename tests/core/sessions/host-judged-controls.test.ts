/**
 * The controls a leader hands whole to the host that runs a session (host-judged-controls.ts):
 * a stop goes as one `lifecycle` call to that host. An in-place rewind goes the same way, and the
 * cuts the host answers are in the leader's row at once. A model or effort pick goes the same way
 * too, and nothing of it is written here. Each of them waits here first for a hand-over of the
 * session to its host that has not ended. The mode change: host-judged-mode.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  proxy: null as null | { host?: string; call: ReturnType<typeof vi.fn> },
  rows: new Map<string, Record<string, unknown>>(),
  updates: [] as Array<[string, Record<string, unknown>]>,
  /** The row store refuses its next conditional write. */
  failWrite: false,
  /** Sessions whose hand-over to their host has not ended, with what the wait for it answers (true: it ended). */
  pending: new Map<string, () => Promise<boolean>>(),
  /** The waits for a hand-over that were asked: the session and the limit. */
  waits: [] as Array<[string, number]>,
  /** This server's own stop (session-lifecycle.ts), for a session no host runs any more. */
  leaderStop: (..._args: unknown[]): unknown => { throw new Error('this server\'s own stop was not expected') },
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
  terminateSession: async (...args: unknown[]) => m.leaderStop(...args),
}))
// The hand-over of a start or a resume to its host (providers/host-handover.ts): which sessions have one that has not ended.
vi.mock('../../../src/providers/host-handover.js', () => ({
  handOverUnsettled: (sid: string) => m.pending.has(sid),
  handOverEnded: async (sid: string, waitMs: number) => {
    m.waits.push([sid, waitMs])
    const ended = await m.pending.get(sid)!()
    if (ended) m.pending.delete(sid)
    return ended
  },
}))
// The sentence that names a host reads the hosts config: the host's key stands for its name here.
vi.mock('../../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: async (host: string) => host }))

import {
  HAND_OVER_WAIT_MS, HostNeedsUpdateError, PICK_VIA_COMPANION_WAIT_MS, STOP_HAND_OVER_WAIT_MS, changeEffortOnHost,
  changeModelOnHost, olderHostPickRefusal, onJudgingHost, rewindInPlaceOnHost, terminateOnHost,
} from '../../../src/core/sessions/host-judged-controls.js'
import { FORWARD_TARGET_TIMEOUT_MS } from '../../../src/web/v1-forward/policy.js'
import { SessionControlError } from '../../../src/core/sessions/session-controls.js'
import { HOST_SESSIONS_OFF, HostCallError, NOT_OWN_SESSION } from '../../../src/core/session-channel/host-api.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
import { _resetSessionCommandGateForTesting, noteHostTakesChecks } from '../../../src/core/sessions/session-command-gate.js'

/** A promise and the hands that settle it. */
function gate<T>() {
  let open!: (v: T) => void
  let fail!: (e: unknown) => void
  const wait = new Promise<T>((resolve, reject) => { open = resolve; fail = reject })
  return { wait, open, fail }
}

beforeEach(() => {
  m.pending.clear()
  m.waits = []
  m.leaderStop = () => { throw new Error('this server\'s own stop was not expected') }
})

describe('host-judged controls', () => {
  beforeEach(() => {
    m.proxy = { call: vi.fn() }
    m.rows.clear()
    m.updates = []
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

  it('a session no host runs any more: a stop of it is this server\'s own, and a call named for its host is refused', async () => {
    m.proxy = null
    const own = vi.fn(async () => ({ status: 'terminated', sessionId: 's1' }))
    m.leaderStop = own
    expect(await terminateOnHost('s1', { force: true })).toEqual({ status: 'terminated', sessionId: 's1' })
    expect(own).toHaveBeenCalledWith('s1', { force: true })
    await expect(onJudgingHost('s1', 'terminateSession', [{}])).rejects.toThrow(/not run by a host/)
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

describe('a stop or a rewind whose host does not hold the session yet', () => {
  beforeEach(() => {
    m.proxy = { call: vi.fn() }
    m.rows.clear()
    m.updates = []
  })

  it('a stop its host is not ready for stopped nothing, and says so; any other failure there comes back as it is', async () => {
    for (const error of [NOT_OWN_SESSION, HOST_SESSIONS_OFF]) {
      m.proxy!.call.mockRejectedValue(new HostCallError('terminateSession', 'devbox', error))
      const err = await terminateOnHost('s1', { force: true }).catch((e: unknown) => e) as SessionControlError
      expect(err).toBeInstanceOf(SessionControlError)
      expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
      expect(err.message).toMatch(/nothing was stopped/)
      expect(err.message).not.toMatch(/terminateSession|devbox|not_own_session|host_runs_sessions_off/)
    }
    const failure = new HostCallError('terminateSession', 'devbox', 'the session store is locked')
    m.proxy!.call.mockRejectedValue(failure)
    await expect(terminateOnHost('s1', { force: true })).rejects.toBe(failure)
    expect(m.updates).toEqual([])
  })

  it('a rewind its host is not ready for went nowhere, and says so', async () => {
    for (const error of [NOT_OWN_SESSION, HOST_SESSIONS_OFF]) {
      m.proxy!.call.mockRejectedValue(new HostCallError('rewindSessionInPlace', 'devbox', error))
      const err = await rewindInPlaceOnHost('s1', { messageUuid: 'u3' }).catch((e: unknown) => e) as SessionControlError
      // Never "not confirmed": that one keeps the words of the rewind owed, as if it may have gone back.
      expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
      expect(err.message).toMatch(/nothing went back/)
      expect(err.message).not.toMatch(/rewindSessionInPlace|devbox|not_own_session|host_runs_sessions_off/)
    }
  })
})

describe('a step on a session whose hand-over to its host has not ended', () => {
  beforeEach(() => {
    m.proxy = { host: 'devbox', call: vi.fn() }
    m.rows.clear()
    m.updates = []
  })

  it('a session with no hand-over on its way is asked of its host at once', async () => {
    m.proxy!.call.mockResolvedValue({ status: 'terminated', sessionId: 's1' })
    await terminateOnHost('s1', {})
    m.proxy!.call.mockResolvedValue({ effort: 'low', appliedLive: false, overridden: false })
    await changeEffortOnHost('s1', 'low')
    expect(m.waits).toEqual([])
    expect(m.proxy!.call).toHaveBeenCalledTimes(2)
  })

  it('a hand-over still unanswered at the limit: the host is asked all the same, and one not ready is said so', async () => {
    m.pending.set('s1', async () => false)
    m.proxy!.call.mockRejectedValueOnce(new HostCallError('terminateSession', 'devbox', NOT_OWN_SESSION))
    await expect(terminateOnHost('s1', { force: true })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(m.proxy!.call).toHaveBeenCalledTimes(1)
  })

  it('a stop waits less than a mode change, so its host\'s own stop still answers inside the page\'s wait', async () => {
    const answered = gate<boolean>()
    m.pending.set('s1', () => answered.wait)
    m.proxy!.call.mockResolvedValue({ status: 'terminated', sessionId: 's1' })
    const stop = terminateOnHost('s1', { force: true })
    await vi.waitFor(() => expect(m.waits).toEqual([['s1', STOP_HAND_OVER_WAIT_MS]]))
    expect(m.proxy!.call).not.toHaveBeenCalled()
    answered.open(true)
    expect(await stop).toMatchObject({ status: 'terminated' })
    // The page gives a stop 15 s (web/src/api/client.ts), and the host's own stop can take 10 (session-stop.ts).
    expect(STOP_HAND_OVER_WAIT_MS + 10_000).toBeLessThan(15_000)
    expect(HAND_OVER_WAIT_MS).toBeLessThan(15_000)
  })

  it('a hand-over taken back while a stop waited: the session is stopped here', async () => {
    const answered = gate<boolean>()
    m.pending.set('s1', () => answered.wait)
    const own = vi.fn(async () => ({ status: 'terminated', sessionId: 's1' }))
    m.leaderStop = own
    const proxy = m.proxy!
    const stop = terminateOnHost('s1', { force: true, by: 'human' })
    await vi.waitFor(() => expect(m.waits).toHaveLength(1))
    m.proxy = null
    answered.open(true)
    expect(await stop).toEqual({ status: 'terminated', sessionId: 's1' })
    expect(own).toHaveBeenCalledWith('s1', { force: true, by: 'human' })
    expect(proxy.call).not.toHaveBeenCalled()
  })

  it('a pick waits a third of the wait it was given, and the link waits for what is left of it', async () => {
    const model = { model: 'sonnet', cliModel: 'sonnet', appliedLive: true }
    m.proxy!.call.mockResolvedValue(model)
    for (const [given, limit] of [[undefined, HAND_OVER_WAIT_MS], [PICK_VIA_COMPANION_WAIT_MS, PICK_VIA_COMPANION_WAIT_MS / 3]] as const) {
      m.waits = []
      m.pending.set('s1', async () => true)
      expect(await changeModelOnHost('s1', 'sonnet', 'person', given)).toEqual(model)
      expect(m.waits).toEqual([['s1', limit]])
      const linkWait = m.proxy!.call.mock.calls.at(-1)![3] as number
      const whole = given ?? 60_000
      expect(linkWait).toBeLessThanOrEqual(whole)
      // The hand-over's wait is at most a third of the whole: the pick itself keeps the rest.
      expect(linkWait).toBeGreaterThanOrEqual(whole - limit)
    }
    // An effort pick the same way.
    m.waits = []
    m.pending.set('s1', async () => true)
    m.proxy!.call.mockResolvedValue({ effort: 'low', appliedLive: false, overridden: false })
    await changeEffortOnHost('s1', 'low', PICK_VIA_COMPANION_WAIT_MS)
    expect(m.waits).toEqual([['s1', PICK_VIA_COMPANION_WAIT_MS / 3]])
  })

  it('a hand-over taken back while a pick or a rewind waited: nothing changed, said in words a person reads', async () => {
    for (const step of [
      () => changeModelOnHost('s1', 'sonnet', 'person'),
      () => changeEffortOnHost('s1', 'low'),
      () => rewindInPlaceOnHost('s1', { messageUuid: 'u3' }),
    ]) {
      const proxy = { host: 'devbox', call: vi.fn() }
      m.proxy = proxy
      const answered = gate<boolean>()
      m.pending.set('s1', () => answered.wait)
      m.waits = []
      const asked = step().catch((e: unknown) => e)
      await vi.waitFor(() => expect(m.waits).toHaveLength(1))
      m.proxy = null
      answered.open(true)
      const err = await asked as SessionControlError
      expect(err).toBeInstanceOf(SessionControlError)
      expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
      expect(proxy.call).not.toHaveBeenCalled()
    }
  })

  it('a rewind waits for the hand-over too, then goes to the host with its own long wait', async () => {
    m.pending.set('s1', async () => true)
    m.proxy!.call.mockResolvedValue({ result: { status: 'rewound', mode: 'in-place', sessionId: 's1' }, inPlaceRewinds: [] })
    await rewindInPlaceOnHost('s1', { messageUuid: 'u3' })
    expect(m.waits).toEqual([['s1', HAND_OVER_WAIT_MS]])
    expect(m.proxy!.call).toHaveBeenCalledWith('rewindSessionInPlace', [{ messageUuid: 'u3' }], 'lifecycle', 180_000)
  })
})
