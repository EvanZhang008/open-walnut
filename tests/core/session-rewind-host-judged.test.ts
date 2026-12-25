/**
 * An in-place rewind of a session its host runs and judges (src/core/sessions/session-rewind.ts,
 * "A session its host runs and judges").
 *
 * 2026-12-23: the leader ran the rewind's commit itself. Both fields it writes are the host's
 * (sessions/session-row-owner.ts), so the write was left out of the host's row and the rewind
 * answered `rewound` with nothing rewound: the message still in the history, the CLI back at the
 * abandoned turn. Held here from both ends, with the session tracker a plain map so every write
 * of the row is seen:
 *
 *   LEADER  the whole in-place rewind is one call to the host. Nothing of the row is written
 *           here and this server's CLI is never asked; his words in the task and this server's
 *           history of the session are dropped only once the rewind is known to have happened
 *           (the host's answer, or its row with that rewind's own cut), never after a refusal,
 *           and never for another rewind's cut.
 *   HOST    the same entry point there commits the cut on its own row, and leaves his words in
 *           the task to its leader (the task store on a host is a copy).
 *   PROBE   the daemon asked about a transcript is the one on the machine that holds it: on the host
 *           a history read names the session by the host's own key, and its own daemon is `__local__`.
 *
 * The real leader and host, a real CLI double and the browser are
 * tests/e2e/host-judged-session-rewind-e2e.test.ts and
 * tests/e2e/browser/host-judged-session-parity.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

const m = vi.hoisted(() => ({
  records: new Map<string, Record<string, unknown>>(),
  patches: [] as Array<{ sessionId: string; patch: Record<string, unknown> }>,
  judge: 'host' as 'host' | 'here',
  ownOnThisHost: false,
  history: [] as Array<{ msgId: string; role: string; text: string; lineUuid?: string }>,
  order: [] as string[],
  probe: null as null | { hasCapability(cap: string): boolean; send: (...args: unknown[]) => Promise<Record<string, unknown>> },
  /** The daemon links the probe asked the pool for, in order. */
  links: [] as string[],
  /** This server is a host's own (a replica with WALNUT_HOST_KEY). */
  replica: false,
}))

vi.mock('../../src/core/server-role.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isHostReplica: () => m.replica,
}))

vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: vi.fn(async (sessionId: string) => m.records.get(sessionId)),
  updateSessionRecord: vi.fn(async (sessionId: string, patch: Record<string, unknown>) => {
    m.patches.push({ sessionId, patch })
    const rec = m.records.get(sessionId)
    if (rec) Object.assign(rec, patch)
  }),
}))
vi.mock('../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConnectedDaemonConnection: (key: string) => { m.links.push(key); return m.probe },
}))
vi.mock('../../src/core/sessions/session-lifecycle.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readProviderSessionHistory: vi.fn(async () => ({ messages: m.history })),
}))
vi.mock('../../src/core/sessions/judge-of.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  judgeOf: () => m.judge,
  taskSideOnLeader: () => m.ownOnThisHost,
}))
const onHost = vi.hoisted(() => ({ rewindInPlaceOnHost: vi.fn() }))
vi.mock('../../src/core/sessions/host-judged-controls.js', () => onHost)
const words = vi.hoisted(() => ({ dropRewoundWords: vi.fn(async () => {}) }))
vi.mock('../../src/core/sessions/user-asks.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dropRewoundWords: words.dropRewoundWords,
}))
const history = vi.hoisted(() => ({ invalidateSessionHistoryCaches: vi.fn(async () => {}) }))
vi.mock('../../src/core/session-history.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  invalidateSessionHistoryCaches: history.invalidateSessionHistoryCaches,
}))

import { previewSessionRewind, probeRewindViaDaemon, rewindSessionToMessage } from '../../src/core/sessions/session-rewind.js'
import { _resetRewoundWordsOwedForTesting, REWOUND_WORDS_OWED_MS, settleRewoundWords } from '../../src/core/sessions/rewind-words-owed.js'
import { SessionControlError } from '../../src/core/sessions/session-controls.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'

const U1 = '0199bb01-0000-4000-8000-000000000001'
const U2 = '0199bb01-0000-4000-8000-000000000002'
const U3 = '0199bb01-0000-4000-8000-000000000003'
const SID = 'rw-host-judged'
/** The cut the host's rewind to U2 records on its row: at the row before it, U1. */
const CUT = { uuid: U1, lastUuidAtCommit: U3, at: '2026-12-23T00:00:00.000Z' }
/** The cut of a rewind to U3: at the row before that one, U2. */
const CUT_TO_U3 = { uuid: U2, lastUuidAtCommit: U3, at: '2026-12-23T00:01:00.000Z' }
const UNCONFIRMED = () => new SessionControlError('The rewind did not finish on the host that runs this session', 503, { code: 'host_rewind_unconfirmed' })

/** The host's daemon, answering the chain gate and the commit anchor (no transcript crosses): the row before the one asked about. */
function probeAnswers(): void {
  m.probe = {
    hasCapability: (cap) => cap === 'rewind-probe-v1',
    send: vi.fn(async (_cmd: unknown, args: unknown) => ({
      ok: true, found: true, onChain: true, lastUuidAtCommit: U3, trailingQueueKeys: [], targetQueueKeys: [],
      resumeAnchorUuid: (args as { uuid?: string })?.uuid === U3 ? U2 : U1,
    })),
  }
}

beforeEach(() => {
  m.records.clear()
  m.patches.length = 0
  m.order.length = 0
  m.links.length = 0
  m.replica = false
  _resetRewoundWordsOwedForTesting()
  m.judge = 'host'
  m.ownOnThisHost = false
  m.history = [
    { msgId: U1, role: 'user', text: 'first' },
    { msgId: U2, role: 'user', text: 'second' },
    { msgId: U3, role: 'user', text: 'third' },
  ]
  m.records.set(SID, { claudeSessionId: SID, cwd: '/proj/host-judged', engine: 'claude', taskId: 'task-1', title: 'A session', host: 'devbox', judge: 'host' })
  vi.restoreAllMocks()
  probeAnswers()
  onHost.rewindInPlaceOnHost.mockReset()
  words.dropRewoundWords.mockReset().mockImplementation(async () => { m.order.push('words') })
  history.invalidateSessionHistoryCaches.mockReset().mockImplementation(async () => { m.order.push('history') })
  vi.spyOn(sessionRunner, 'getOrAttachLiveSession').mockResolvedValue(undefined)
  vi.spyOn(sessionRunner, 'reinitialize').mockResolvedValue(undefined)
})

describe('the leader\'s half', () => {
  const hostResult = { status: 'rewound', mode: 'in-place', sourceSessionId: SID, sessionId: SID, title: 'A session', host: 'devbox', sourceArchived: false }

  it('hands the whole rewind to the host and writes nothing of the row here', async () => {
    onHost.rewindInPlaceOnHost.mockImplementation(async () => { m.order.push('host'); return hostResult })
    const result = await rewindSessionToMessage(SID, { messageUuid: U2, mode: 'in-place', restoreFiles: true })

    expect(onHost.rewindInPlaceOnHost).toHaveBeenCalledWith(SID, { messageUuid: U2, restoreFiles: true })
    // The cut and the resume point are the host's fields: a write of them here is left out of the row.
    expect(m.patches).toEqual([])
    // The CLI is the host's too: not asked for its files, not stopped, not started from here.
    expect(sessionRunner.getOrAttachLiveSession).not.toHaveBeenCalled()
    expect(sessionRunner.reinitialize).not.toHaveBeenCalled()
    // This server's own part, after the host answered.
    expect(m.order).toEqual(['host', 'history', 'words'])
    expect(words.dropRewoundWords).toHaveBeenCalledWith('task-1', SID, expect.objectContaining({ text: 'second' }))
    expect(history.invalidateSessionHistoryCaches).toHaveBeenCalledWith(SID, 'devbox')
    // The message goes back to the input box, from the row this server read.
    expect(result).toMatchObject({ status: 'rewound', mode: 'in-place', sessionId: SID, taskId: 'task-1', restoredPrompt: 'second' })
  })

  it('the default mode is in place, and conversation only', async () => {
    onHost.rewindInPlaceOnHost.mockResolvedValue(hostResult)
    await rewindSessionToMessage(SID, { messageUuid: U2 })
    expect(onHost.rewindInPlaceOnHost).toHaveBeenCalledWith(SID, { messageUuid: U2 })
  })

  it('his words that could not be dropped do not turn a rewind the host carried out into a failure', async () => {
    onHost.rewindInPlaceOnHost.mockResolvedValue(hostResult)
    words.dropRewoundWords.mockRejectedValue(new Error('the task store is locked'))
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).resolves.toMatchObject({ status: 'rewound', sessionId: SID })
    expect(history.invalidateSessionHistoryCaches).toHaveBeenCalledWith(SID, 'devbox')
  })

  it('a refusal or a lost answer leaves this side as it was', async () => {
    for (const failure of [new SessionControlError('This is the first message of the conversation', 409), UNCONFIRMED()]) {
      onHost.rewindInPlaceOnHost.mockRejectedValue(failure)
      await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).rejects.toBe(failure)
    }
    expect(m.patches).toEqual([])
    expect(words.dropRewoundWords).not.toHaveBeenCalled()
    expect(history.invalidateSessionHistoryCaches).not.toHaveBeenCalled()
  })

  it('a lost answer owes his words: they are dropped once the host\'s row brings that rewind\'s cut, and only then', async () => {
    onHost.rewindInPlaceOnHost.mockRejectedValue(UNCONFIRMED())
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).rejects.toMatchObject({ statusCode: 503 })
    expect(words.dropRewoundWords).not.toHaveBeenCalled()
    // A record of the row with the cuts it had: nothing says the host rewound it.
    expect(await settleRewoundWords({ claudeSessionId: SID })).toBe(false)
    // One more cut, at another row: a rewind to another message, or the host's own cut for a CLI
    // that died before its first turn. Not this rewind's.
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT_TO_U3] })).toBe(false)
    expect(words.dropRewoundWords).not.toHaveBeenCalled()
    // Its row with this rewind's own cut: the host did carry it out.
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT_TO_U3, CUT] })).toBe(true)
    expect(words.dropRewoundWords).toHaveBeenCalledTimes(1)
    expect(words.dropRewoundWords).toHaveBeenCalledWith('task-1', SID, expect.objectContaining({ text: 'second' }))
    // Owed once.
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT_TO_U3, CUT] })).toBe(false)
    expect(words.dropRewoundWords).toHaveBeenCalledTimes(1)
  })

  it('a cut the row held before the rewind was asked is an earlier rewind\'s, even at the same row', async () => {
    // He went back to U2 once already: that cut is on the row. The same rewind again gets no answer.
    m.records.set(SID, { ...m.records.get(SID)!, inPlaceRewinds: [CUT] })
    onHost.rewindInPlaceOnHost.mockRejectedValue(UNCONFIRMED())
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).rejects.toMatchObject({ statusCode: 503 })
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT] })).toBe(false)
    expect(words.dropRewoundWords).not.toHaveBeenCalled()
    // A second cut at that row is the new one.
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT, { ...CUT, at: '2026-12-23T00:02:00.000Z' }] })).toBe(true)
    expect(words.dropRewoundWords).toHaveBeenCalledTimes(1)
  })

  it('a rewind that got no answer and did not happen takes no words when a later rewind to another message does', async () => {
    // To U2: no answer, and the host never rewound it.
    onHost.rewindInPlaceOnHost.mockRejectedValueOnce(UNCONFIRMED())
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).rejects.toMatchObject({ statusCode: 503 })
    // To U3, the later message: carried out. Only its words go: U2's ask stays in the task.
    onHost.rewindInPlaceOnHost.mockResolvedValueOnce(hostResult)
    await expect(rewindSessionToMessage(SID, { messageUuid: U3 })).resolves.toMatchObject({ status: 'rewound' })
    expect(words.dropRewoundWords).toHaveBeenCalledTimes(1)
    expect(words.dropRewoundWords).toHaveBeenCalledWith('task-1', SID, expect.objectContaining({ text: 'third' }))
    // The host's row record of that rewind: nothing more is owed, to either.
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT_TO_U3] })).toBe(false)
    expect(words.dropRewoundWords).toHaveBeenCalledTimes(1)
  })

  it('the host\'s row record that comes before its answer drops his words then, once', async () => {
    onHost.rewindInPlaceOnHost.mockImplementation(async () => {
      // The record of the host's row comes over the channel while the call still waits (session-tracker.ts).
      expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT] })).toBe(true)
      m.order.push('host')
      return hostResult
    })
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).resolves.toMatchObject({ status: 'rewound' })
    // Dropped when the cut landed, before the answer: what he sends once the session is back is not taken with it.
    expect(m.order).toEqual(['words', 'host', 'history'])
    expect(words.dropRewoundWords).toHaveBeenCalledTimes(1)
  })

  it('a row record that comes while a call that will get no answer still waits drops his words', async () => {
    onHost.rewindInPlaceOnHost.mockImplementation(async () => {
      expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT] })).toBe(true)
      throw UNCONFIRMED()
    })
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).rejects.toMatchObject({ statusCode: 503 })
    expect(words.dropRewoundWords).toHaveBeenCalledTimes(1)
    expect(words.dropRewoundWords).toHaveBeenCalledWith('task-1', SID, expect.objectContaining({ text: 'second' }))
  })

  it('a refusal owes nothing: a cut at that row that comes later is another rewind\'s', async () => {
    onHost.rewindInPlaceOnHost.mockRejectedValue(new SessionControlError('This is the first message of the conversation', 409))
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).rejects.toMatchObject({ statusCode: 409 })
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT] })).toBe(false)
    expect(words.dropRewoundWords).not.toHaveBeenCalled()
  })

  it('a retry the host refuses, the first rewind still under way there, leaves the first one owed', async () => {
    // The link dropped before the host's answer: it is still rewinding.
    onHost.rewindInPlaceOnHost.mockRejectedValueOnce(UNCONFIRMED())
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).rejects.toMatchObject({ statusCode: 503 })
    // He tries again, and the host refuses the second while the first runs.
    onHost.rewindInPlaceOnHost.mockRejectedValueOnce(new SessionControlError('This session is being rewound already.', 409, { code: 'rewind_under_way' }))
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).rejects.toMatchObject({ statusCode: 409 })
    expect(words.dropRewoundWords).not.toHaveBeenCalled()
    // The first one's cut lands: his words of that turn go, once.
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT] })).toBe(true)
    expect(words.dropRewoundWords).toHaveBeenCalledTimes(1)
    expect(words.dropRewoundWords).toHaveBeenCalledWith('task-1', SID, expect.objectContaining({ text: 'second' }))
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT] })).toBe(false)
  })

  it('his words wait for the host\'s row a few minutes, not for ever', async () => {
    onHost.rewindInPlaceOnHost.mockRejectedValue(UNCONFIRMED())
    await expect(rewindSessionToMessage(SID, { messageUuid: U2 })).rejects.toMatchObject({ statusCode: 503 })
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT] }, Date.now() + REWOUND_WORDS_OWED_MS + 1_000)).toBe(false)
    expect(await settleRewoundWords({ claudeSessionId: SID, inPlaceRewinds: [CUT] })).toBe(false)
    expect(words.dropRewoundWords).not.toHaveBeenCalled()
  })

  it('one in-place rewind of a session at a time: a second is refused while the first is under way', async () => {
    let answer!: (result: unknown) => void
    onHost.rewindInPlaceOnHost.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    const first = rewindSessionToMessage(SID, { messageUuid: U2 })
    await vi.waitFor(() => expect(onHost.rewindInPlaceOnHost).toHaveBeenCalledTimes(1))
    await expect(rewindSessionToMessage(SID, { messageUuid: U3 })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'rewind_under_way' } })
    // The host was asked once: the second never reached it.
    expect(onHost.rewindInPlaceOnHost).toHaveBeenCalledTimes(1)
    answer(hostResult)
    await expect(first).resolves.toMatchObject({ status: 'rewound', sessionId: SID })
    // Over: the next one is taken.
    onHost.rewindInPlaceOnHost.mockResolvedValue(hostResult)
    await expect(rewindSessionToMessage(SID, { messageUuid: U3 })).resolves.toMatchObject({ status: 'rewound', sessionId: SID })
    expect(onHost.rewindInPlaceOnHost).toHaveBeenCalledTimes(2)
  })

  it('a message the session cannot go back to is refused here, before the host is asked', async () => {
    await expect(rewindSessionToMessage(SID, { messageUuid: '0199bb01-0000-4000-8000-00000000ffff' })).rejects.toMatchObject({ statusCode: 404 })
    expect(onHost.rewindInPlaceOnHost).not.toHaveBeenCalled()
  })
})

describe('the host\'s half', () => {
  beforeEach(() => {
    // The same row on the host that runs it: judged here, its task side the leader's.
    m.judge = 'here'
    m.ownOnThisHost = true
  })

  it('commits the cut and the resume point on its own row and starts its CLI again', async () => {
    const result = await rewindSessionToMessage(SID, { messageUuid: U2, mode: 'in-place' }, 'host-lifecycle')

    expect(onHost.rewindInPlaceOnHost).not.toHaveBeenCalled()
    expect(m.patches).toHaveLength(1)
    expect(m.patches[0].patch.pendingResumeSessionAt).toBe(U1)
    expect(m.patches[0].patch.inPlaceRewinds).toEqual([{ uuid: U1, lastUuidAtCommit: U3, at: expect.any(String) }])
    expect(sessionRunner.reinitialize).toHaveBeenCalledWith(SID)
    expect(result).toMatchObject({ status: 'rewound', mode: 'in-place', sessionId: SID, restoredPrompt: 'second' })
  })

  it('leaves his words in the task to its leader: the task store here is a copy', async () => {
    await rewindSessionToMessage(SID, { messageUuid: U2, mode: 'in-place' }, 'host-lifecycle')
    expect(words.dropRewoundWords).not.toHaveBeenCalled()
    // Its own parse of the transcript is dropped: the next read answers without the turn.
    expect(history.invalidateSessionHistoryCaches).toHaveBeenCalledWith(SID, 'devbox')
  })
})

describe('the daemon asked about a transcript is the one on the machine that holds it', () => {
  // The pool holds a host's own daemon as `__local__` alone. A history read on that host names the
  // session by the name its files are read by, the host's own key: asked by it, no link was found,
  // and a rewound transcript past the reader's ceiling was shown with the turn that was taken back.
  const keyBefore = process.env.WALNUT_HOST_KEY
  const cuts = [{ uuid: U1, lastUuidAtCommit: U3 }]
  afterEach(() => {
    if (keyBefore === undefined) delete process.env.WALNUT_HOST_KEY
    else process.env.WALNUT_HOST_KEY = keyBefore
  })

  it('on the host that runs the session, the host\'s own key reaches its own daemon', async () => {
    m.replica = true
    process.env.WALNUT_HOST_KEY = 'devbox'
    expect(await probeRewindViaDaemon({ sessionId: SID, cwd: '/proj/host-judged', host: 'devbox' }, { cuts })).toMatchObject({ found: true })
    expect(m.links).toEqual(['__local__'])
  })

  it('a session of another machine is asked of that machine, from a leader and from a host', async () => {
    // A leader: its own sessions name no host; a host's is asked of that host.
    await probeRewindViaDaemon({ sessionId: SID, host: undefined }, { cuts })
    await probeRewindViaDaemon({ sessionId: SID, host: 'devbox' }, { cuts })
    // A host: a session of another one keeps its name.
    m.replica = true
    process.env.WALNUT_HOST_KEY = 'devbox'
    await probeRewindViaDaemon({ sessionId: SID, host: 'otherbox' }, { cuts })
    expect(m.links).toEqual(['__local__', 'devbox', 'otherbox'])
  })
})

/**
 * 2026-12-24: after a rewind the input box held `<walnut-message kind="notification" …>` beside what
 * he wrote: the line of his message also held a notice Walnut sent with it, and the whole line went
 * back. Sent again from the box, Walnut's words would go out as his. And a line the CLI drained from
 * several sends is one row per send, the rewind's id on its last row: when that was the notice, the
 * box got the notice alone, and a second message of his in the line never came back.
 * The class is every answer of a rewind that carries `restoredPrompt`: the preview, in place here,
 * in place on its host, a copy (tests/core/session-rewind-pending-resume.test.ts).
 */
describe('what a rewind gives back to the input box is his words alone', () => {
  const NOTICE = '<walnut-message kind="notification" from="Walnut" outcome="moved" note="a task of yours moved, not a work request">\nThe task "Prune the roses" moved to the Garden project.\n</walnut-message>'
  const HIS = 'water the ferns twice a week'
  const SEND_1 = '0199bb01-0000-4000-8000-0000000000a1'
  const hostResult = { status: 'rewound', mode: 'in-place', sourceSessionId: SID, sessionId: SID, title: 'A session', host: 'devbox', sourceArchived: false }
  /** The rows of the line U2 was written on, in place of the one row the history holds for it. */
  const lineOfU2 = (...rows: Array<{ msgId: string; text: string; lineUuid?: string }>): void => {
    m.history = m.history.flatMap((r) => (r.msgId === U2 ? rows.map((row) => ({ role: 'user', ...row })) : [r]))
  }
  /** What each answer of a rewind to U2 gives back: the preview, the leader of a host's session, the host itself. */
  const givenBack = async (): Promise<Array<string | undefined>> => {
    const preview = await previewSessionRewind(SID, U2)
    onHost.rewindInPlaceOnHost.mockResolvedValue(hostResult)
    const leader = await rewindSessionToMessage(SID, { messageUuid: U2 })
    m.judge = 'here'
    m.ownOnThisHost = true
    const host = await rewindSessionToMessage(SID, { messageUuid: U2, mode: 'in-place' }, 'host-lifecycle')
    return [preview.restoredPrompt, leader.restoredPrompt, host.restoredPrompt]
  }

  it('a notice in the same row as his words, in front of them or after, stays out of the box', async () => {
    lineOfU2({ msgId: U2, text: `${NOTICE}\n\n${HIS}` })
    expect(await givenBack()).toEqual([HIS, HIS, HIS])
  })

  it('a notice the CLI drained into his line as its last send: his message comes back, not the notice', async () => {
    lineOfU2({ msgId: SEND_1, lineUuid: U2, text: HIS }, { msgId: U2, text: NOTICE })
    expect(await givenBack()).toEqual([HIS, HIS, HIS])
  })

  it('two messages of his drained into one line both come back, and both count as leaving', async () => {
    lineOfU2({ msgId: SEND_1, lineUuid: U2, text: HIS }, { msgId: U2, text: 'and mist the orchid' })
    const both = `${HIS}\n\nand mist the orchid`
    // first, HIS, its second send, third: the line's two rows and the one after it go.
    expect(await previewSessionRewind(SID, U2)).toMatchObject({ restoredPrompt: both, droppedMessages: 3 })
    expect(await givenBack()).toEqual([both, both, both])
  })

  it('a line Walnut wrote with no envelope, or one with no words of his, gives nothing back and the preview does not say it will', async () => {
    for (const text of [NOTICE, '[Walnut auto-retry \u2014 automated message, not from the user] The last turn ended early. Go on.']) {
      m.judge = 'host'
      m.ownOnThisHost = false
      m.history = m.history.map((r) => (r.msgId === U2 ? { msgId: U2, role: 'user', text } : r))
      expect(await previewSessionRewind(SID, U2)).not.toHaveProperty('restoredPrompt')
      expect(await givenBack()).toEqual([undefined, undefined, undefined])
    }
  })

  it('a host on an older version answers with the whole row: the leader hands on his words alone', async () => {
    lineOfU2({ msgId: U2, text: `${HIS}\n\n${NOTICE}` })
    onHost.rewindInPlaceOnHost.mockResolvedValue({ ...hostResult, restoredPrompt: `${HIS}\n\n${NOTICE}` })
    expect((await rewindSessionToMessage(SID, { messageUuid: U2 })).restoredPrompt).toBe(HIS)
    // The leader's own copy of the rows may be behind: the host's answer is read by the same rule.
    lineOfU2({ msgId: U2, text: NOTICE })
    expect((await rewindSessionToMessage(SID, { messageUuid: U2 })).restoredPrompt).toBe(HIS)
    onHost.rewindInPlaceOnHost.mockResolvedValue({ ...hostResult, restoredPrompt: NOTICE })
    expect(await rewindSessionToMessage(SID, { messageUuid: U2 })).not.toHaveProperty('restoredPrompt')
  })

  it('a line that is his whole goes back as it is', async () => {
    expect(await givenBack()).toEqual(['second', 'second', 'second'])
  })

  it('every restoredPrompt a rewind answers with is made by the one function that reads his part', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/core/sessions/session-rewind.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
    // The one function reads each row by the sender rule.
    expect(src).toMatch(/function promptOf\([^)]*\)[^{]*\{\s*const his = line\.map\(\(m\) => personWordsOf\(m\)\)/)
    // Each value written under that key is promptOf(...) itself, or the one name bound to nothing else.
    const values = [...src.matchAll(/\brestoredPrompt:\s*([^,}\n]+)/g)].map((v) => v[1]!.trim()).filter((v) => v !== 'fromHost')
    expect(values.length).toBeGreaterThanOrEqual(4)
    expect(values.filter((v) => v !== 'promptOf(line)' && v !== 'back'), 'answer restoredPrompt with promptOf(line): his words alone').toEqual([])
    expect(src).toMatch(/const back = promptOf\(line\) \?\? promptOf\(fromHost === undefined \? \[\] : \[\{ role: 'user', text: fromHost, timestamp: '' \}\]\);/)
    // A host's answer is never handed on as it came: its restoredPrompt is taken out before the rest is spread.
    expect(src).not.toMatch(/\.\.\.result\b/)
  })
})
