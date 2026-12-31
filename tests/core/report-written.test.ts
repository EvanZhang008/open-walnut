/**
 * The time shown beside a task's words is when they were written (src/core/report-written.ts), however
 * often and by whomever its report is stored again. 2026-12-31: a task's sentence of the day before
 * ("signed in, nothing for you to do") read as written just now, after a turn that said nothing new, and
 * covered the newer words that the sign-in had ended. Only the transcript read is faked.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-report-written'))
const buildSessionTranscript = vi.fn()
vi.mock('../../src/core/session-projection.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buildSessionTranscript: (...a: unknown[]) => buildSessionTranscript(...a),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { changeReportAsk, setTaskReport } from '../../src/core/sessions/report-set.js'
import { keptReport } from '../../src/core/sessions/turn-end-ask.js'
import { keepOwnTurnWrite } from '../../src/core/sessions/own-ask-write.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { ownShownAsk } from '../../src/core/same-ask-tree.js'
import { agentStatusView, deriveUserStatus, type StatusReport } from '../../src/core/user-status.js'
import { askWrittenAt, statusReportAt, withWrittenTimes } from '../../src/core/report-written.js'
import { latestLine } from '../../src/core/task-deliverable.js'

const SID = 'report-written-session'
const HOUR = 3_600_000
const NOW = Date.now()
const iso = (ms: number) => new Date(ms).toISOString()
const WROTE = iso(NOW - 20 * HOUR)
const OLD = { now: 'Both machines are signed in.', next: 'I watch the sign-in; nothing for you to do.' }
const WAITING = { state: 'waiting', waiting_kind: 'time', waiting_on: 'the next sign-in check', ...OLD, at: WROTE, turn_ended_at: WROTE, session_id: SID } as StatusReport

let id = ''
const stored = async () => (await getTask(id)).status_report!
const shown = async (over: object = {}) => {
  const t = await getTask(id)
  return deriveUserStatus({ phase: t.phase, status: t.status, processStatus: 'idle', report: t.status_report, workWords: t.work_words, ...over } as never, NOW)
}

beforeAll(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  id = (await addTask({ title: 'Watch the garden sign-in', project: 'Garden' })).task.id
  await createSessionRecord(SID, id, 'Garden', '/tmp')
})
afterAll(() => { fs.rmSync(WALNUT_HOME, { recursive: true, force: true }) })
beforeEach(async () => {
  buildSessionTranscript.mockReset()
  await updateTaskRaw(id, { status_report: null, work_words: null } as never, { source: 'test' })
  await updateTaskRaw(id, { status_report: WAITING, phase: 'WAITING', wait_until: iso(NOW + HOUR) }, { source: 'test' })
})

describe('a report stored again with the same sentences', () => {
  /** Each way a report is stored over the one before while nobody wrote a new sentence. */
  const again: Array<[string, () => Promise<unknown>]> = [
    ['a turn that wrote nothing, whose answer asked an ask that is refused', async () => {
      buildSessionTranscript.mockResolvedValue({ messages: [{ role: 'user', text: 'team note' }, { role: 'assistant', text: '<walnut-turn status="agent-ack"/>' }] })
      const answer = readStatusReport(['FOR_USER_STATE: needs-you', 'FOR_USER_ASK: Sign in again on your laptop?', 'FOR_USER_ASK_OWN: credentials: only you hold the key',
        'FOR_USER_ASK_KIND: yes-no', 'FOR_USER_ASK_ID: none', 'FOR_USER_NOW: The sign-in ended.', 'FOR_USER_NEXT: You sign in.'].join('\n'))!
      expect(await applyStatusAnswer(id, SID, answer, NOW)).toBe(true)
    }],
    ['a change of its ask', () => changeReportAsk(id, (r) => ({ ...r, ask_distinct: true, at: iso(NOW) }))],
    ['a writer added later that knows nothing of times', () => updateTaskRaw(id, (cur) => ({ status_report: { ...cur.status_report!, state: 'working', at: iso(NOW) } }), { source: 'test' })],
    ['a writer that builds it anew', () => updateTaskRaw(id, { status_report: { state: 'waiting', waiting_on: 'another check', ...OLD, at: iso(NOW) } }, { source: 'test' })],
  ]
  it.each(again)('%s: the words keep their time, and the look at them is checkedAt', async (_name, store) => {
    await store()
    const report = await stored()
    expect(Date.parse(report.at)).toBeGreaterThanOrEqual(NOW)
    expect(report.now).toBe(OLD.now)
    const s = await shown()
    expect(s).toMatchObject({ at: WROTE, checkedAt: report.at, reportAt: report.at })
    expect(statusReportAt(s)).toBe(report.at)
    // What an agent reads of it in a list and in task_get.
    expect(agentStatusView({ phase: 'WAITING', user_status: s })).toMatchObject({ now: OLD.now, at: WROTE, checkedAt: report.at })
    expect(latestLine(await getTask(id))).toContain(WROTE.slice(0, 16).replace('T', ' '))
  })

  it('stored a second and a third time, the time is still that of the first', async () => {
    for (const h of [3, 2, 1]) await updateTaskRaw(id, (cur) => ({ status_report: { ...cur.status_report!, at: iso(NOW - h * HOUR) } }), { source: 'test' })
    expect((await shown()).at).toBe(WROTE)
  })

  it('newer words said while it worked stay shown: a report that only kept older ones is no newer word', async () => {
    const said = iso(NOW - 2 * HOUR)
    await updateTaskRaw(id, { work_words: { now: 'The sign-in ended at noon.', at: said, session_id: SID } } as never, { source: 'test' })
    await updateTaskRaw(id, (cur) => ({ status_report: keptReport({ state: 'needs', at: iso(NOW) }, cur.status_report!) }), { source: 'test' })
    expect(await shown()).toMatchObject({ now: 'The sign-in ended at noon.', at: said, reportAt: iso(NOW) })
  })

  it('words a day old read as old although the report was stored just now', async () => {
    const old = iso(NOW - 30 * HOUR)
    await updateTaskRaw(id, { status_report: null } as never, { source: 'test' })
    await updateTaskRaw(id, { status_report: { ...WAITING, at: old } }, { source: 'test' })
    await updateTaskRaw(id, (cur) => ({ status_report: { ...cur.status_report!, at: iso(NOW) } }), { source: 'test' })
    expect(await shown()).toMatchObject({ at: old, stale: true })
  })
})

describe('a new sentence', () => {
  it('has the time of its report, and one kept beside it keeps its own', async () => {
    await updateTaskRaw(id, (cur) => ({ status_report: { ...cur.status_report!, waiting_kind: 'outside', now: 'The laptop is signed out.', at: iso(NOW) } }), { source: 'test' })
    expect((await stored()).written).toEqual({ next: WROTE, waiting_on: WROTE })
    const s = await shown()
    expect(s.at).toBe(iso(NOW))
    expect(s).not.toHaveProperty('checkedAt')
    expect(s).not.toHaveProperty('reportAt')
    // Its own line is what it waits on, written before.
    expect(s.line).toMatchObject({ text: WAITING.waiting_on, at: WROTE })
  })

  it('said beside a sentence repeated word for word is a newer word than what was said at work between', async () => {
    await updateTaskRaw(id, { work_words: { now: 'The sign-in ended.', next: 'You sign in.', at: iso(NOW - 2 * HOUR), session_id: SID } } as never, { source: 'test' })
    await updateTaskRaw(id, { status_report: { ...WAITING, next: 'I check again tonight.', at: iso(NOW) } }, { source: 'test' })
    expect(await shown()).toMatchObject({ now: OLD.now, next: 'I check again tonight.', at: WROTE, checkedAt: iso(NOW) })
  })

  it('a new question beside kept words is dated by itself, and is no word a day old', async () => {
    const old = iso(NOW - 30 * HOUR)
    await updateTaskRaw(id, { status_report: null } as never, { source: 'test' })
    await updateTaskRaw(id, { status_report: { ...WAITING, at: old } }, { source: 'test' })
    await updateTaskRaw(id, { status_report: { state: 'needs', ask: 'Which gate opens first?', ask_kind: 'text', ...OLD, at: iso(NOW), session_id: SID } }, { source: 'test' })
    const s = await shown({ phase: 'NEED_ACTION' })
    expect(s).toMatchObject({ state: 'needs', source: 'session', at: old })
    expect(s).not.toHaveProperty('stale')
    expect(askWrittenAt(s)).toBe(iso(NOW))
    // A status read from this very report that asks nothing is derived: the ask is not on him.
    const task = await getTask(id)
    expect(ownShownAsk({ ...task, user_status: { state: 'waiting', at: old, reportAt: iso(NOW) } } as never)).toBeNull()
    expect(ownShownAsk({ ...task, user_status: { state: 'waiting', at: old } } as never)).toBe('Which gate opens first?')
  })

  it('the session sets its report itself: new words, new time', async () => {
    await setTaskReport(id, { state: 'waiting', waiting_kind: 'time', waiting_on: 'the evening check', next: 'You sign in tonight.' } as never, null as never)
    const r = await stored()
    expect(r.written).toBeUndefined()
    expect((await shown()).at).toBe(r.at)
  })

  it('a turn end that adds where the work stands to the session\'s own write dates that sentence alone', () => {
    const own = { state: 'working', next: 'I land it.', at: WROTE } as StatusReport
    expect(withWrittenTimes(keepOwnTurnWrite(own, { state: 'working', now: 'Tests pass.', at: iso(NOW) }), own)).toMatchObject({ at: iso(NOW), written: { next: WROTE } })
  })
})

describe('the code', () => {
  const root = path.resolve(__dirname, '../../src')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.ts$/.test(e.name) ? [path.join(dir, e.name)] : []))
  const counts = (re: RegExp): Record<string, number> => Object.fromEntries(files(root).flatMap((f) => {
    const n = (fs.readFileSync(f, 'utf8').match(re) ?? []).length
    return n ? [[path.relative(root, f), n]] : []
  }))

  it('stores no report past the writer that times it', () => {
    // A field set on a row by hand, not through updateTaskRaw's patch: these keep the stored report's `at`.
    expect(counts(/\.status_report = /g), 'store it with updateTaskRaw, or show here that it leaves `at` as it is')
      .toEqual({ 'core/phase.ts': 1, 'core/task-manager.ts': 4 })
  })

  it('takes the time of a status\'s words for nothing else', () => {
    expect(counts(/\buser_status[?!]?\.at\b(?!')/g), 'statusReportAt says which report a status was read from, askWrittenAt when its question was written')
      .toEqual({ 'core/task-query.ts': 1, 'core/same-ask-tree.ts': 2 })
  })
})
