/**
 * The CLI's own follow-up turn (a background task's notification woke it) ends with no result event
 * (src/providers/claude-code-session.ts, the task-notification result branch), so the runner says
 * its end with its words: session:turn-settled, source 'followup-result', its result text
 * (sessions/turn-end-announcers.ts). 2026-12-03: three such replies with card lines were never read;
 * one ended while a detached command still ran (no idle, no settle at all), two ended the cycle to
 * idle (a settle with no words). A follow-up that completes a withheld turn sends that turn's
 * result instead, and says nothing more. Invented data.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants())
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import type { BusEvent } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { SESSION_COLUMNS } from '../../src/core/session-db.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const SID = '5e55104a-0000-4000-8000-00000000f011'
const LINE = '<walnut-card thread="th-0000000000f1" state="answered"/>'
const FOLLOWUP = `The soil test came back: pH 6.4, so the beds need no lime this year.\n\n${LINE}`

const init = () => JSON.stringify({ type: 'system', subtype: 'init', session_id: SID, cwd: '/tmp', model: 'mock-model', tools: [], mcp_servers: [], permissionMode: 'default' })
const said = (text: string) => JSON.stringify({ type: 'assistant', message: { id: `msg_${text.length}`, type: 'message', role: 'assistant', model: 'mock-model', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }, session_id: SID })
const result = (text: string, more: Record<string, unknown> = {}) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 900, num_turns: 1, result: text, session_id: SID, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, ...more })
const followup = (text: string, more: Record<string, unknown> = {}) => result(text, { origin: { kind: 'task-notification' }, ...more })
const state = (s: 'running' | 'idle') => JSON.stringify({ type: 'system', subtype: 'session_state_changed', session_id: SID, state: s })
const started = (id: string, backgrounded: boolean) => JSON.stringify({ type: 'system', subtype: 'task_started', session_id: SID, task_id: id, task_type: backgrounded ? 'local_bash' : 'local_agent', ...(backgrounded ? { is_backgrounded: true } : {}) })
const finished = (id: string) => JSON.stringify({ type: 'system', subtype: 'task_notification', session_id: SID, task_id: id, status: 'completed' })

function running(): ClaudeCodeSession {
  const s = new ClaudeCodeSession('task-followup', 'test-project')
  ;(s as unknown as { _transport: unknown })._transport = { isRemote: true, hasPipe: true, processName: 'claude', pid: null, outputFile: null, host: null, fileSize: 0, imageCache: new Map(), lastEventAt: 0, tailOffset: 0 }
  ;(s as unknown as { _active: boolean })._active = true
  ;(s as unknown as { _processStatus: string })._processStatus = 'running'
  ;(s as unknown as { claudeSessionId: string }).claudeSessionId = SID
  return s
}
const feed = (s: ClaudeCodeSession, lines: string[]) => { for (const l of lines) (s as unknown as { handleStreamLine(line: string): void }).handleStreamLine(l) }
/** Lines with their stream positions (the daemon's `v`, each line's end offset), as a read of the stream file gives them. */
const feedAt = (s: ClaudeCodeSession, lines: Array<[number, string]>) => { for (const [v, l] of lines) (s as unknown as { handleStreamLine(line: string, v?: number): void }).handleStreamLine(l, v) }

let ends: Array<{ name: string; data: Record<string, unknown> }> = []
beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  ends = []
  bus.subscribe('turn-end-probe', (e: BusEvent) => {
    if (e.name === EventNames.SESSION_RESULT || e.name === EventNames.SESSION_TURN_SETTLED) ends.push({ name: e.name, data: e.data as Record<string, unknown> })
  }, { global: true })
})
afterEach(async () => {
  await endKeptWork()
  bus.clear()
  await new Promise((r) => setImmediate(r))
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

/** The follow-up ends said (a withheld result's own end, source 'withheld-result', is counted apart: withheldEnds). */
const settles = () => ends.filter((e) => e.name === EventNames.SESSION_TURN_SETTLED && e.data.source !== 'withheld-result')
const withheldEnds = () => ends.filter((e) => e.name === EventNames.SESSION_TURN_SETTLED && e.data.source === 'withheld-result')
const results = () => ends.filter((e) => e.name === EventNames.SESSION_RESULT)

describe('a follow-up turn of the CLI\'s own ends with its words', () => {
  it('after a settled turn with nothing left running (the cycle closes to idle): one settle with its text, no second result', () => {
    const s = running()
    feed(s, [init(), said('I asked a helper to run the soil test.'), result('I asked a helper to run the soil test.')])
    expect(results()).toHaveLength(1)
    feed(s, [state('running'), said(FOLLOWUP), followup(FOLLOWUP)])
    expect(results()).toHaveLength(1)
    expect(settles()).toEqual([{ name: EventNames.SESSION_TURN_SETTLED, data: expect.objectContaining({ sessionId: SID, source: 'followup-result', result: FOLLOWUP }) }])
    // It names the runner's turn it ended, so its words are read once within that turn only (review round 2, MF1).
    expect(settles()[0].data.turnGen).toBe(s.turnGen)
    expect(s.processStatus).toBe('idle')
  })

  it('while a detached command still runs (the session stays running, no idle comes): its end is said all the same', () => {
    const s = running()
    feed(s, [init(), started('bg-cmd', true), said('Started the long soak in the background.'), result('Started the long soak in the background.')])
    expect(results()).toHaveLength(1)
    feed(s, [state('running'), said(FOLLOWUP), followup(FOLLOWUP)])
    expect(s.processStatus).toBe('running')
    expect(settles().map((e) => e.data.result)).toEqual([FOLLOWUP])
    expect(results()).toHaveLength(1)
  })

  it('while the user turn is withheld for a subagent still running: a reply with no card line is not said; the follow-up that completes it sends the result only', () => {
    const s = running()
    feed(s, [init(), started('agent-a', false), started('agent-b', false), said('Two helpers are on it.'), result('Two helpers are on it.')])
    expect(results()).toHaveLength(0)
    // The user turn's own reply holds no card line: its withheld end is not said, and the turn's later ends read it (announceOwnEnd 'withheld').
    expect(withheldEnds()).toEqual([])
    feed(s, [finished('agent-a'), said(FOLLOWUP), followup(FOLLOWUP)])
    expect(settles().map((e) => e.data.result)).toEqual([FOLLOWUP])
    const LAST = `Both helpers are done: the beds are ready.\n\n${LINE}`
    feed(s, [finished('agent-b'), said(LAST), followup(LAST)])
    expect(results()).toHaveLength(1)
    expect(results()[0].data.result).toBe(LAST)
    expect(settles()).toHaveLength(1)
  })

  it('a follow-up that failed, or said nothing, says no end', () => {
    const s = running()
    feed(s, [init(), said('Done.'), result('Done.')])
    feed(s, [state('running'), followup('Please run /login', { is_error: true })])
    feed(s, [state('running'), followup('')])
    expect(settles()).toEqual([])
  })

  it('a follow-up end with work still held open says so (withheld); one that closes the cycle does not', () => {
    const d = running()
    feed(d, [init(), started('agent-a', false), started('agent-b', false), said('Two helpers are on it.'), result('Two helpers are on it.')])
    feed(d, [finished('agent-a'), said(FOLLOWUP), followup(FOLLOWUP)])
    expect(settles().at(-1)?.data).toMatchObject({ source: 'followup-result', withheld: true })
    ends = []
    const b = running()
    feed(b, [init(), started('bg-cmd', true), said('Started the soak.'), result('Started the soak.')])
    feed(b, [state('running'), said(FOLLOWUP), followup(FOLLOWUP)])
    expect(settles().at(-1)?.data).toMatchObject({ source: 'followup-result', withheld: true })
    ends = []
    const c = running()
    feed(c, [init(), said('On it.'), result('On it.')])
    feed(c, [state('running'), said(FOLLOWUP), followup(FOLLOWUP)])
    expect(settles().at(-1)?.data.withheld).toBeUndefined()
  })
})

describe('a follow-up end is said once, however often the stream is read again (review round 1, M1)', () => {
  const turn: Array<[number, string]> = [[10, init()], [20, said('I asked a helper to run the soil test.')], [30, result('I asked a helper to run the soil test.')]]
  const follow: Array<[number, string]> = [[50, state('running')], [60, said(FOLLOWUP)], [70, followup(FOLLOWUP)], [80, state('idle')]]

  it('no withheld turn open: the follow-up end moves the consumed watermark, and a new read from it says nothing new', () => {
    const s = running()
    feedAt(s, [...turn, ...follow])
    expect(settles()).toHaveLength(1)
    expect(s.consumedOffset).toBe(70)
    // A new runner after a restart, its watermark seeded from the record, reads the lines again.
    const again = running()
    ;(again as unknown as { _consumedOffset: number })._consumedOffset = s.consumedOffset
    feedAt(again, follow)
    expect(settles()).toHaveLength(1)
  })

  it('the same runner reads the lines of a follow-up inside a withheld turn again (a re-stream): said once', () => {
    const s = running()
    const held: Array<[number, string]> = [[10, init()], [12, started('agent-a', false)], [14, started('agent-b', false)], [20, said('Two helpers are on it.')], [30, result('Two helpers are on it.')]]
    const back: Array<[number, string]> = [[40, finished('agent-a')], [50, said(FOLLOWUP)], [60, followup(FOLLOWUP)]]
    feedAt(s, [...held, ...back])
    expect(settles()).toHaveLength(1)
    // The withheld turn is still open: its watermark does not move past it.
    expect(s.consumedOffset).toBeLessThan(30)
    feedAt(s, back)
    expect(settles()).toHaveLength(1)
  })

  it('a new runner reading a withheld turn again says no follow-up end an earlier read said (the attach\'s said window)', () => {
    const lines: Array<[number, string]> = [[10, init()], [12, started('agent-a', false)], [14, started('agent-b', false)], [20, said('Two helpers are on it.')], [30, result('Two helpers are on it.')], [40, finished('agent-a')], [50, said(FOLLOWUP)], [60, followup(FOLLOWUP)]]
    const again = running()
    ;(again as unknown as { _saidWindow: { upTo: number; last: number } })._saidWindow = { upTo: 61, last: 5 }
    feedAt(again, lines)
    expect(settles()).toEqual([])
  })
})

describe('a follow-up end said inside a withheld turn is not said again after a restart (review round 2, S1)', () => {
  const held: Array<[number, string]> = [[10, init()], [12, started('agent-a', false)], [14, started('agent-b', false)], [20, said('Two helpers are on it.')], [30, result('Two helpers are on it.')]]
  const back: Array<[number, string]> = [[40, finished('agent-a')], [50, said(FOLLOWUP)], [60, followup(FOLLOWUP)]]

  it('the mark is kept on the record; a new runner seeded from it reads the withheld turn again from the old watermark and says nothing', async () => {
    await createSessionRecord(SID, 'task-followup', 'test-project', WALNUT_HOME)
    const s = running()
    feedAt(s, [...held, ...back])
    expect(settles()).toHaveLength(1)
    await vi.waitFor(async () => { expect((await getSessionByClaudeId(SID))?.followupSaidV).toBe(60) })
    // The server restarts: a new runner, seeded from the record as attachToExisting does, no said window.
    const again = running()
    ClaudeCodeSession.seedWatermarks(again, (await getSessionByClaudeId(SID))!)
    feedAt(again, [...held, ...back])
    expect(settles()).toHaveLength(1)
    // A later follow-up of the same turn is its own end, and is said.
    feedAt(again, [[70, finished('agent-b')], [80, said('Both are done.')], [90, followup('Both are done.')]])
    expect(results()).toHaveLength(1)
  })

  it('a record an older version wrote (no mark) seeds nothing: the follow-up end is said, as before', () => {
    const again = running()
    ClaudeCodeSession.seedWatermarks(again, { consumedOffset: undefined })
    feedAt(again, [...held, ...back])
    expect(settles().map((e) => e.data.result)).toEqual([FOLLOWUP])
  })

  it('a record with the mark is read by code that does not know it: no column, a payload key every version merges back as it is', async () => {
    expect(SESSION_COLUMNS).not.toContain('followup_said_v')
    await createSessionRecord(SID, 'task-followup', 'test-project', WALNUT_HOME)
    // The same path a key this code does not know takes (a newer version's field): kept, and nothing else moves.
    await updateSessionRecord(SID, { followupSaidV: 60, fieldOfANewerVersion: 7 } as never)
    const back = await getSessionByClaudeId(SID)
    expect(back).toMatchObject({ claudeSessionId: SID, taskId: 'task-followup', followupSaidV: 60, fieldOfANewerVersion: 7 })
  })
})

/**
 * A result of the user's turn that comes while background work still runs is withheld; the drain's
 * result carries the LAST reply's words (fullText), so this reply's card lines were read only when no
 * later reply spoke for the same thread (2026-12-04). It is said at its result now, withheld (its card
 * lines only), once per result line, and the drain reads none of its words again.
 */
describe('a withheld result says its end with its words (announceOwnEnd withheld)', () => {
  const WORK = `Two helpers are on the beds now; I will report when both are back.\n\n${LINE}`
  const held: Array<[number, string]> = [[10, init()], [12, started('agent-a', false)], [14, started('agent-b', false)], [20, said(WORK)], [30, result(WORK)]]

  it('said once at its result, withheld, with the runner\'s turn and its line', () => {
    const s = running()
    feedAt(s, held)
    expect(withheldEnds().map((e) => e.data)).toEqual([expect.objectContaining({ sessionId: SID, source: 'withheld-result', result: WORK, withheld: true, v: 30, turnGen: s.turnGen })])
    expect(results()).toHaveLength(0)
    // The same lines read again (a re-stream, a told-line replay): said no more.
    feedAt(s, held)
    expect(withheldEnds()).toHaveLength(1)
  })

  it('kept on the record (followupSaidV): a runner after a restart, seeded from it, says it no more', async () => {
    await createSessionRecord(SID, 'task-followup', 'test-project', WALNUT_HOME)
    feedAt(running(), held)
    await vi.waitFor(async () => { expect((await getSessionByClaudeId(SID))?.followupSaidV).toBe(30) })
    const again = running()
    ClaudeCodeSession.seedWatermarks(again, (await getSessionByClaudeId(SID))!)
    feedAt(again, held)
    expect(withheldEnds()).toHaveLength(1)
  })

  it('not said for an error, a stop, or a result with no words', () => {
    const e = running()
    feed(e, [init(), started('agent-a', false), said('It broke.'), result('It broke.', { is_error: true })])
    const t = running()
    feed(t, [init(), started('agent-a', false), said('Cut short.'), result('Cut short.', { terminal_reason: 'aborted_streaming' })])
    const n = running()
    feed(n, [init(), started('agent-a', false), result('')])
    expect(withheldEnds()).toEqual([])
  })

  it('the drain by idle (no follow-up wrote words) carries the same words: the result is the withheld reply\'s', () => {
    const s = running()
    feed(s, [init(), started('agent-a', false), said(WORK), result(WORK), finished('agent-a'), state('idle')])
    expect(withheldEnds().map((e) => e.data.result)).toEqual([WORK])
    expect(results().map((e) => e.data.result)).toEqual([WORK])
    expect(results()[0].data.turnGen).toBe(withheldEnds()[0].data.turnGen)
  })

  it('the drain by a follow-up carries the last reply\'s words, not the withheld one\'s', () => {
    const s = running()
    const LAST = `Both helpers are back: the beds are dug.\n\n${LINE}`
    feed(s, [init(), started('agent-a', false), said(WORK), result(WORK), finished('agent-a'), said(LAST), followup(LAST)])
    expect(withheldEnds().map((e) => e.data.result)).toEqual([WORK])
    expect(results().map((e) => e.data.result)).toEqual([LAST])
  })
})
