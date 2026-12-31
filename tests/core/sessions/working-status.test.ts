/**
 * A task at work never shows the user words over 3 hours old (src/core/sessions/working-status.ts),
 * with only the CLI faked. A turn that leaves background work running has no end of its own, so the
 * turn-end question never came: 2026-12-25, three busy tasks read 18 to 59 hours behind. The clock is
 * moved, a tick at a time, over a long day of each way a session works.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-working-status'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { addTask, getTask, queryTasksSlimPage, updateTaskRaw } from '../../../src/core/task-manager.js'
import { deriveUserStatus } from '../../../src/core/user-status.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { RECONCILE_EVERY_MS } from '../../../src/core/sessions/status-reconcile.js'
import { WORK_RETRY_MS, WORK_WORDS_MAX_MS, buildWorkingPrompt, hasWorkedSince, readWorkingWords, runWorkingStatus, wordsBehindWork, __resetWorkingStatus } from '../../../src/core/sessions/working-status.js'

const SID = 'working-status-session'
const HOUR = 3_600_000
const START = Date.parse('2026-12-24T06:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

let id = ''
let answers = 0
const ask = vi.fn(async (_question: string): Promise<string> => '')
/** What the live session tells: between turns or not, its last request, what it left running. */
const live = { onlyBackground: true, requestAt: undefined as string | undefined, tasks: [] as Array<{ status: string; taskType?: string }> }

const moveTo = (ms: number) => vi.setSystemTime(ms)
const report = async () => (await getTask(id)).status_report!
/** What the user reads while the session runs, from what is stored. */
const shown = async () => {
  const t = await getTask(id)
  return deriveUserStatus({ phase: t.phase, status: t.status, processStatus: 'running', report: t.status_report, workWords: t.work_words } as never, Date.now())
}
const setReport = (r: object) => updateTaskRaw(id, { status_report: { state: 'working', at: iso(START), turn_ended_at: iso(START), session_id: SID, now: 'Not live yet.', next: 'I land it tonight.', ...r } } as never, { source: 'test' })

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  id = (await addTask({ title: 'Rework the garden plan', project: 'Garden' })).task.id
  await createSessionRecord(SID, id, 'Garden', '/tmp', { process_status: 'running' } as never)
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(SID, {
    sessionId: SID, askSideQuestion: ask, detach: () => {}, kill: () => {}, get active() { return true },
    onlyBackgroundRuns: () => live.onlyBackground, backgroundTasksSnapshot: () => ({ tasks: live.tasks }),
    get promptCache() { return live.requestAt ? { requestAt: live.requestAt } : undefined },
  })
})

afterAll(async () => {
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(SID)
  vi.useRealTimers()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

beforeEach(async () => {
  __resetWorkingStatus()
  moveTo(START)
  answers = 0
  Object.assign(live, { onlyBackground: true, requestAt: iso(START - 1), tasks: [{ status: 'running', taskType: 'local_bash' }] })
  ask.mockReset()
  ask.mockImplementation(async () => `FOR_USER_NOW: Step ${++answers} is live.\nFOR_USER_NEXT: I start step ${answers + 1}.`)
  await updateSessionRecord(SID, { process_status: 'running' })
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', status: 'in_progress', work_words: null, last_session_update: iso(START - 1), updated_at: iso(START) } as never, { source: 'test' })
  await setReport({})
})

describe('a task at work for a long day', () => {
  it.each([
    ['short turns, always with a command left running', (now: number) => { if ((now - START) % (20 * 60_000) === 0) live.requestAt = iso(now) }],
    ['one turn that never ends and hears no message', () => { live.onlyBackground = false }],
    ['a helper that works alone', () => { live.tasks = [{ status: 'running', taskType: 'local_agent' }] }],
    ['turns while the server restarts every half hour', (now: number) => { live.requestAt = iso(now); if ((now - START) % (30 * 60_000) === 0) __resetWorkingStatus() }],
  ])('%s: words never over 3 hours old, and the updated filter finds it all along', async (_name, step) => {
    for (let now = START; now <= START + 14 * HOUR; now += RECONCILE_EVERY_MS) {
      moveTo(now)
      step(now)
      await runWorkingStatus(now)
      expect(now - Date.parse((await shown()).at!)).toBeLessThan(3 * HOUR)
      const page = await queryTasksSlimPage({ time: { basis: 'updated', last: { value: 3, unit: 'hours' } } })
      expect(page.tasks.map((t) => t.id)).toContain(id)
    }
    expect((await shown()).now).toBe(`Step ${answers} is live.`)
    // Asked as rarely as the words' age asks for.
    expect(ask.mock.calls.length).toBeLessThanOrEqual(7)
    expect(await getTask(id)).toMatchObject({ phase: 'IN_PROGRESS', updated_at: iso(START) })
  }, 60_000)
})

describe('one ask', () => {
  const due = async (after = WORK_WORDS_MAX_MS) => { moveTo(START + after); live.requestAt = iso(START + after - 1); return runWorkingStatus() }

  it('renews the words and leaves the report as it was, so an ask he answered does not come back', async () => {
    const asked = { state: 'needs', ask: 'Red or blue?', ask_id: 'ask-abcdef', by: 'task:lead', session_id: 'lead-session', at: iso(START), turn_ended_at: iso(START), now: 'Not live yet.', next: 'You pick.' }
    await setReport(asked)
    const stopped = async () => {
      const t = await getTask(id)
      return deriveUserStatus({ phase: t.phase, status: t.status, processStatus: 'stopped', phaseChangedAt: iso(START + HOUR), personSpokeAt: iso(START + HOUR), report: t.status_report, workWords: t.work_words } as never, Date.now())
    }
    const before = await stopped()
    expect(before.state).not.toBe('needs')
    expect(await due()).toEqual([id])
    expect(await report()).toEqual(asked)
    expect(await shown()).toMatchObject({ state: 'working', now: 'Step 1 is live.', next: 'I start step 2.', at: iso(START + WORK_WORDS_MAX_MS), reportBy: 'self', reportSessionId: SID, line: { text: 'I start step 2.', by: 'self' } })
    // The new words by their own time, the report they stand beside by its own.
    expect(await stopped()).toMatchObject({ state: before.state, at: iso(START + WORK_WORDS_MAX_MS), reportAt: iso(START), now: 'Step 1 is live.' })
  })

  it('a line the session wrote itself hours ago is as old as that call, and gives way', async () => {
    await setReport({ own_write_at: iso(START), at: iso(START + HOUR), now: 'Still testing.' })
    await due()
    expect(await shown()).toMatchObject({ now: 'Step 1 is live.', next: 'I start step 2.' })
  })

  it('the next report\'s words are shown again', async () => {
    await due()
    await setReport({ at: iso(START + 3 * HOUR), now: 'All live.' })
    moveTo(START + 3 * HOUR)
    expect((await shown()).now).toBe('All live.')
  })

  it('an answer that comes after a newer report is not stored', async () => {
    ask.mockImplementationOnce(async () => { await setReport({ at: iso(START + 1), now: 'The turn ended.' }); return 'FOR_USER_NOW: Old.' })
    await due()
    expect((await shown()).now).toBe('The turn ended.')
  })

  it('no answer is tried again inside the 3 hours; one that never left is no try', async () => {
    ask.mockRejectedValueOnce(new Error('side question timed out'))
    expect(await due()).toEqual([id])
    expect(await due(WORK_WORDS_MAX_MS + WORK_RETRY_MS - 1)).toEqual([])
    ask.mockRejectedValueOnce(new Error('side question timed out'))
    expect(await due(WORK_WORDS_MAX_MS + WORK_RETRY_MS)).toEqual([id])
    expect(await due(WORK_WORDS_MAX_MS + 2 * WORK_RETRY_MS)).toEqual([id])
    expect(WORK_WORDS_MAX_MS + 2 * WORK_RETRY_MS).toBeLessThan(3 * HOUR)
    expect((await shown()).now).toBe('Step 1 is live.')
    __resetWorkingStatus()
    await updateTaskRaw(id, { work_words: null }, { source: 'test' })
    ask.mockRejectedValueOnce(Object.assign(new Error('no link to the host'), { notSent: true }))
    expect(await due()).toEqual([])
    expect(await due(WORK_WORDS_MAX_MS + RECONCILE_EVERY_MS)).toEqual([id])
  })

  it('a dev server left running with no request since is not asked', async () => {
    moveTo(START + 9 * HOUR)
    expect(await runWorkingStatus()).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  })

  // Last here: a finished task is not reopened by the next case's raw write.
  it('an answer that comes after the task finished is not stored', async () => {
    ask.mockImplementationOnce(async () => { await updateTaskRaw(id, { phase: 'COMPLETE' }, { source: 'test' }); return 'FOR_USER_NOW: Old.' })
    expect(await due()).toEqual([id])
    expect((await getTask(id)).work_words ?? null).toBeNull()
  })
})

describe('the rules', () => {
  const at = START + WORK_WORDS_MAX_MS
  const judge = (task: object = {}, session: object = {}) => wordsBehindWork(
    { phase: 'IN_PROGRESS', status: 'in_progress', status_report: { state: 'working', at: iso(START) }, ...task } as never,
    { process_status: 'running', startedAt: iso(START - HOUR), ...session } as never, at)

  it('whose words are behind: 2 hours old, none yet, or an own write renewed since', () => {
    expect(judge()).toBe(START)
    expect(judge({ status_report: undefined })).toBe(START - HOUR)
    expect(judge({ status_report: { state: 'working', at: iso(at - 1), own_write_at: iso(START) } })).toBe(START)
    expect(judge({ work_words: { now: 'x', at: iso(START + 1), session_id: SID } })).toBeNull()
    expect(judge({ status_report: { state: 'working', at: iso(START + 1) } })).toBeNull()
    expect(judge({ phase: 'COMPLETE' })).toBeNull()
    for (const s of [{ process_status: 'idle' }, { archived: true }, { lane: 'chat:x' }, { provider: 'embedded' }, { engine: 'codex' }]) expect(judge({}, s)).toBeNull()
  })

  it('a message counts as work; an unknown last request counts once', () => {
    const quiet = { onlyBackground: true, running: ['local_bash'], lastRequestMs: START - 1 }
    expect(hasWorkedSince(quiet, START, false)).toBe(false)
    expect(hasWorkedSince({ ...quiet, lastMessageMs: START + 1 }, START, false)).toBe(true)
    expect(hasWorkedSince({ ...quiet, lastRequestMs: undefined }, START, false)).toBe(true)
    expect(hasWorkedSince({ ...quiet, lastRequestMs: undefined }, START, true)).toBe(false)
  })

  it('asks for this moment in the user\'s language, and reads the two lines', () => {
    const prompt = buildWorkingPrompt('Rework the garden plan', 'Chinese')
    for (const part of ['say what is true now', 'Do not use any tool', 'FOR_USER_NOW', 'FOR_USER_NEXT', 'in Chinese']) expect(prompt).toContain(part)
    expect(prompt).not.toMatch(/FOR_USER_(ASK|STATE|THREAD)/)
    expect(readWorkingWords('**FOR_USER_NOW**\uff1a It is  live.\nFOR_USER_NEXT: none')).toEqual({ now: 'It is live.' })
    expect(readWorkingWords('FOR_USER_NOW:\nFOR_USER_NEXT: I land it.')).toBeNull()
  })
})
