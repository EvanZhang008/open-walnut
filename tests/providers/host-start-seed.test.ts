/**
 * What a person does to a session before its start is handed to the host that runs it reaches that
 * session (src/providers/host-start-seed.ts), and what they do while the hand-over has not ended
 * or is being taken back waits for it (src/providers/host-handover.ts, host-judged-runner.ts).
 *
 * The bug (2026-12-25): a start on a host takes a moment before the session is the host's (its
 * folder is made ready, its pictures are copied over). A model, an effort or a stop asked in that
 * moment went this server's own way and was answered as done: the start then went as it was read
 * at its beginning, and the host's row of the session put the start's values back. In the
 * hand-over itself the Stop of a turn went to a host that held no session of it yet and was
 * refused in the log only; and in the middle of a take-back a pick was written to a row still
 * marked the host's, where a write of this server is dropped.
 *
 * The harness: tests/helpers/host-start-harness.ts. What a control writes when no CLI of the
 * session runs here is written on the row as that control writes it (session-controls.ts,
 * session-stop.ts), never through a stop's own retries, which outlive a test.
 */
import fs from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-start-seed'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn(), probeDaemonSession: vi.fn(async () => ({ alive: false })) }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { HOST, TASK, WAIT, gate, host, hostStartSetup, hostStartTeardown, seed, start, startHeld, startOf, storeWorkDone, told } from '../helpers/host-start-harness.js'
import { hostStartWorkIdle, routeHostJudgedEvent } from '../../src/providers/host-judged-runner.js'
import { _handOverWaitersForTesting, handOverAnswered, handOverEnded, handOverPending, handStartToHost, takeStartBack } from '../../src/providers/host-handover.js'
import { spillLargePromptToFile } from '../../src/core/sessions/quick-start-spill.js'
import { STOP_PARKED_REASON } from '../../src/core/relay-fates.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { changeSessionMode } from '../../src/core/sessions/session-lifecycle.js'
import { judgeOf } from '../../src/core/sessions/judge-of.js'
import { modeIsUntold } from '../../src/core/sessions/untold-mode.js'
import { EventNames } from '../../src/core/event-bus.js'
import { START_NOT_SENT, type SessionMode } from '../../src/core/types.js'

beforeEach(async () => { await hostStartSetup() })
afterEach(async () => {
  vi.restoreAllMocks()
  await hostStartTeardown()
})

/**
 * The start of `sid`, held where its folder is made ready: it has read its seed and the session is
 * still this server's. `go` lets it on to the hand-over; `prepared` counts the folders made ready.
 */
async function startHeldBeforeHandOver(sid: string, launch?: SessionMode, extra: Record<string, unknown> = {}) {
  const prep = await import('../../src/providers/session-folder-prep.js')
  const real = prep.prepareFolderForHost
  const reached = gate()
  const held = gate()
  vi.spyOn(prep, 'prepareFolderForHost').mockImplementation(async (...a) => { reached.open(); await held.wait; return real(...a) })
  const going = startOf(sid, launch, extra)
  await reached.wait
  return { going, go: held.open }
}

const stopOf = (id: string, state: 'pending' | 'confirmed') => ({ id, requestedAt: new Date().toISOString(), by: 'human' as const, why: 'asked' as const, state })
/** A row as the person's stop leaves it once it is settled. */
const STOPPED = { process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' } as const

describe('a model or an effort picked while a start on a host is being made ready', () => {
  it('is what the start names: the session never starts on the values the start read at its beginning', async () => {
    const sid = '51000000-0000-4000-8000-0000000000a1'
    await seed(sid, 'default')
    const h = await startHeldBeforeHandOver(sid, 'default', { model: 'opus', effort: 'high' })
    // The model and the effort controls, with no CLI of the session here: saved on this server's row and answered as done.
    await updateSessionRecord(sid, { cliModel: 'sonnet' })
    await updateSessionRecord(sid, { effort: 'low' })
    h.go()
    expect((await h.going).claudeSessionId).toBe(sid)
    await hostStartWorkIdle()
    expect(host.starts).toHaveLength(1)
    expect(host.starts[0]!.model).toBe('sonnet')
    expect(host.starts[0]!.effort).toBe('low')
  })

  it('only the one that was picked changes: the other goes as the start named it', async () => {
    const sid = '51000000-0000-4000-8000-0000000000a2'
    await seed(sid, 'default')
    const h = await startHeldBeforeHandOver(sid, 'default', { model: 'opus', effort: 'high' })
    await updateSessionRecord(sid, { effort: 'low' })
    h.go()
    await h.going
    await hostStartWorkIdle()
    expect(host.starts[0]!.model).toBe('opus')
    expect(host.starts[0]!.effort).toBe('low')
  })

  it('what the row said before the start began is not a pick: the start goes as it was asked', async () => {
    const sid = '51000000-0000-4000-8000-0000000000a3'
    await seed(sid, 'default')
    await updateSessionRecord(sid, { cliModel: 'haiku', effort: 'low' })
    await start(sid, 'default', { model: 'opus', effort: 'high' })
    expect(host.starts).toHaveLength(1)
    expect(host.starts[0]!.model).toBe('opus')
    expect(host.starts[0]!.effort).toBe('high')
  })
})

describe('a stop asked while a start on a host is being made ready', () => {
  it.each([
    // The stop coordinator's own states (session-stop.ts): asked and not yet confirmed, and confirmed.
    ['still waiting for its host', (sid: string) => updateSessionRecord(sid, { stopRequest: stopOf('stop-waiting', 'pending') })],
    ['already confirmed', (sid: string) => updateSessionRecord(sid, { stopRequest: stopOf('stop-confirmed', 'confirmed'), ...STOPPED })],
    // An engine whose stop does not go through the coordinator says it on the row alone.
    ['said on the row alone', (sid: string) => updateSessionRecord(sid, { ...STOPPED })],
  ])('%s: the start is not sent, and the session ends stopped by the person, never failed', async (_name, stop) => {
    const sid = '51000000-0000-4000-8000-0000000000b1'
    await seed(sid, 'default')
    const h = await startHeldBeforeHandOver(sid, 'default')
    await stop(sid)
    h.go()
    // The start answers as one that went: whoever asked for it has nothing to report as failed.
    expect(await h.going).toEqual({ claudeSessionId: sid, title: '' })
    await hostStartWorkIdle()
    expect(host.starts).toEqual([])
    const row = (await getSessionByClaudeId(sid))!
    expect(row.process_status).toBe('stopped')
    expect(row.status_reason).toBe('user_terminated')
    expect(row.errorMessage).toBeUndefined()
    // No CLI ran under its id: its next message starts it under that id, never a resume of a
    // transcript nobody wrote (SessionRecord.startRefused).
    expect(row.startRefused?.kind).toBe(START_NOT_SENT)
    // Nothing was handed: the session is this server's, and no hand-over is out.
    expect(row.judge).toBeUndefined()
    expect(handOverPending(sid)).toBe(false)
    expect(judgeOf(sid)).not.toBe('host')
    // Nothing else held the words the start carried: they wait in the chat, with Retry.
    expect(await getQueue(sid)).toEqual([expect.objectContaining({ message: expect.stringContaining('go'), status: 'parked', parkedReason: STOP_PARKED_REASON })])
  })

  it('a long first message is kept whole, not as the name of a file a later send would not bring to the host', async () => {
    const sid = '51000000-0000-4000-8000-0000000000b5'
    const long = 'all of the long words '.repeat(2_000)
    const spill = (await spillLargePromptToFile(long))!
    onTestFinished(() => fs.rm(spill.filePath, { force: true }))
    await seed(sid, 'default')
    const h = await startHeldBeforeHandOver(sid, 'default', { message: spill.promptWithPointer, largePromptFile: { localPath: spill.filePath, originalLength: spill.originalLength } })
    await updateSessionRecord(sid, { stopRequest: stopOf('stop-long', 'confirmed'), ...STOPPED })
    h.go()
    await h.going
    const [row] = await getQueue(sid)
    expect(row!.status).toBe('parked')
    expect(row!.message).toContain(long.trim())
    expect(row!.message).not.toContain(spill.filePath)
  })

  it('a stop still waiting for its host when the start begins: nothing is made ready and nothing is sent', async () => {
    const sid = '51000000-0000-4000-8000-0000000000b2'
    await seed(sid, 'default')
    await updateSessionRecord(sid, { stopRequest: stopOf('stop-first', 'pending') })
    const prepared = vi.spyOn(await import('../../src/providers/session-folder-prep.js'), 'prepareFolderForHost')
    expect(await startOf(sid, 'default')).toEqual({ claudeSessionId: sid, title: '' })
    await hostStartWorkIdle()
    expect(prepared).not.toHaveBeenCalled()
    expect(host.starts).toEqual([])
    expect(await getQueue(sid)).toEqual([expect.objectContaining({ message: expect.stringContaining('go'), status: 'parked' })])
    expect((await getSessionByClaudeId(sid))!.process_status).toBe('stopped')
  })

  it('a stop settled before the start began does not cancel it: that stop was of the session\'s life before', async () => {
    const sid = '51000000-0000-4000-8000-0000000000b3'
    await seed(sid, 'default')
    await updateSessionRecord(sid, { stopRequest: stopOf('stop-of-the-life-before', 'confirmed') })
    await start(sid, 'default')
    expect(host.starts).toHaveLength(1)
    expect((await getSessionByClaudeId(sid))!.judge).toBe('host')
  })

  it('nor does a row a person had ended before the start began', async () => {
    const sid = '51000000-0000-4000-8000-0000000000b4'
    await seed(sid, 'default')
    await updateSessionRecord(sid, { ...STOPPED })
    await start(sid, 'default')
    expect(host.starts).toHaveLength(1)
  })
})

describe('the Stop of a turn pressed while the start is on its way to the host', () => {
  const interrupt = (sid: string) => routeHostJudgedEvent({ name: EventNames.SESSION_INTERRUPT, data: { sessionId: sid }, source: 'web-ui' } as never)

  it('waits for the host\'s answer to the start and interrupts on the host then: never sent to a host that holds no session of it', async () => {
    const sid = '51000000-0000-4000-8000-0000000000c1'
    await seed(sid, 'default')
    const h = await startHeld(sid, 'default')
    const sent = interrupt(sid)
    expect(sent).not.toBeNull()
    await vi.waitFor(() => expect(_handOverWaitersForTesting(sid)).toBe(1), WAIT)
    expect(host.interrupts).toEqual([])
    h.answer()
    await h.going
    await sent
    expect(host.interrupts).toEqual([expect.objectContaining({ sessionId: sid, busSource: 'web-ui' })])
    await hostStartWorkIdle()
  })

  it('a start the host refused meanwhile: no turn of it runs anywhere, and the host is not asked', async () => {
    const sid = '51000000-0000-4000-8000-0000000000c2'
    await seed(sid, 'default')
    const h = await startHeld(sid, 'default', { ok: false, error: 'no claude here', why: 'cli_missing' })
    const sent = interrupt(sid)
    await vi.waitFor(() => expect(_handOverWaitersForTesting(sid)).toBe(1), WAIT)
    h.answer()
    await expect(h.going).rejects.toThrow(/did not start the session/)
    await sent
    expect(host.interrupts).toEqual([])
  })
})

describe('a mode picked while a start the host did not take is being taken back', () => {
  it('waits for the take-back\'s last step and is saved on this server\'s row: never written to a row still marked the host\'s', async () => {
    const sid = '51000000-0000-4000-8000-0000000000d1'
    await seed(sid, 'bypass')
    // The take-back, held at a step between "the session is no longer the host's" and its row saying so.
    const hands = await import('../../src/core/session-channel/handed-sessions.js')
    const realDrop = hands.dropHandsOf
    const reached = gate()
    const held = gate()
    vi.spyOn(hands, 'dropHandsOf').mockImplementation(async (...a) => { reached.open(); await held.wait; return realDrop(...a) })
    const h = await startHeld(sid, 'bypass', { ok: false, error: 'no claude here', why: 'cli_missing' })
    const failed = h.going.then(() => null, (err: unknown) => err)
    h.answer()
    await reached.wait
    expect(handOverPending(sid)).toBe(false)
    expect((await getSessionByClaudeId(sid))!.judge).toBe('host')
    // Still the host's to whoever asks: a write of this server's own would be dropped from that row.
    expect(judgeOf(sid)).toBe('host')
    const picked = changeSessionMode((await getSessionByClaudeId(sid))!, sid, 'plan')
    await vi.waitFor(() => expect(_handOverWaitersForTesting(sid)).toBe(1), WAIT)
    held.open()
    expect(await failed).toBeInstanceOf(Error)
    await picked
    await storeWorkDone()
    const row = (await getSessionByClaudeId(sid))!
    expect(row.judge).toBeUndefined()
    expect(row.mode).toBe('plan')
    // Saved for the session's next start, which names it; the host was never asked.
    expect(modeIsUntold(sid)).toBe(true)
    expect(told(sid)).toEqual([])
    expect(judgeOf(sid)).not.toBe('host')
  })
})

describe('the answer of a mode change of a session its host runs', () => {
  // 2026-12-25: the PATCH answered with this server's row, which takes the new mode only when the
  // host's row of it comes over the channel. The page shows what it is answered: the pill showed
  // the mode before for that moment.
  it('says the mode the host took, before this server\'s row of the session does', async () => {
    const sid = '51000000-0000-4000-8000-0000000000f1'
    await seed(sid, 'default')
    await start(sid, 'default')
    const { patchSession } = await import('../../src/core/sessions/session-lifecycle.js')
    const answered = await patchSession(sid, { mode: 'plan' })
    await storeWorkDone()
    expect(told(sid)).toEqual(['plan'])
    expect(answered.mode).toBe('plan')
    // The fake host sends no row back: this server's row still says the mode the session started in.
    expect((await getSessionByClaudeId(sid))!.mode).toBe('default')
  })
})

describe('the wait for a hand-over\'s end', () => {
  it('ends at its limit while the hand-over is still out, leaves no waiter behind, and a later wait ends with the host\'s answer', async () => {
    const sid = '51000000-0000-4000-8000-0000000000e1'
    await seed(sid, 'default')
    // Nothing is out: no wait at all.
    expect(await handOverEnded(sid, 20_000)).toBe(true)
    await handStartToHost(sid, HOST, 'start', { taskId: TASK })
    const atLimit = handOverEnded(sid, 30)
    expect(_handOverWaitersForTesting(sid)).toBe(1)
    expect(await atLimit).toBe(false)
    expect(_handOverWaitersForTesting(sid)).toBe(0)
    expect(handOverPending(sid)).toBe(true)
    const ended = handOverEnded(sid, 20_000)
    handOverAnswered(sid)
    expect(await ended).toBe(true)
    expect(_handOverWaitersForTesting(sid)).toBe(0)
    await takeStartBack(sid, HOST, true)
    expect((await getSessionByClaudeId(sid))!.judge).toBeUndefined()
  })
})
