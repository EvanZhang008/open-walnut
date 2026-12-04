/**
 * What the answered check judged, for the quoted hand-off (threads_hand_quoted; src/core/org/
 * thread-answered-check.ts checkTurnVerdict, thread-hand-quote-settle.ts settleQuotedAfterAnswers): a
 * thread no line spoke for moves only on a verdict, the check having read his quoted message beside
 * the turn's reply and found no answer (or no reply prose at all). The review of 2026-12-04 (C2):
 * the settle moved such a thread whenever the check "ran", and the check returns early from a dozen
 * places, most of which mean it judged nothing; a real plain-words answer then went to the helper.
 *
 *  1. every return of the check, enumerated from the source, is classed as a verdict or none: a new
 *     early return fails until it is classed (and a verdict one records what it judged);
 *  2. each way the check can end, run: what it reports as judged.
 *
 * Mocked: the node's task, the switches, the threads read and write, the transcript read and the model
 * seam (as tests/core/org/thread-answered-check-gate.test.ts). Real: the check and the threads model.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyThreads, fileMessage, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { AnswerRow } from '../../../src/core/org/thread-answers.js'

const NODE = 'mill-verdict-node'
const state: { file: ThreadsFile; rows: AnswerRow[] } = { file: emptyThreads(NODE), rows: [] }

vi.mock('../../../src/core/org/reply-card-switch.js', async (orig) => ({ ...(await orig<object>()), replyTagOn: async () => true, replyTagNow: () => true }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({ ...(await orig<object>()), isFollower: () => false }))
vi.mock('../../../src/core/org/thread-question.js', async (orig) => ({ ...(await orig<object>()), eachQuestionOn: async () => true }))
vi.mock('../../../src/core/task-manager.js', async (orig) => ({ ...(await orig<object>()), getTask: async () => ({ id: NODE, org_role: 'lead' }) }))
vi.mock('../../../src/core/org/threads-store.js', async (orig) => ({
  ...(await orig<object>()),
  readThreads: async () => state.file,
  writeThreadsFor: async (_id: string, fn: (cur: ThreadsFile) => { file: ThreadsFile; out: unknown }) => { const r = fn(state.file); state.file = r.file; return r.out },
}))
vi.mock('../../../src/core/org/thread-answers.js', async (orig) => ({
  ...(await orig<object>()),
  rowsSince: async () => state.rows,
  transcriptSource: async () => ({}),
}))

const { checkTurnVerdict, setAnsweredJudgeOverride, __resetAnsweredCheck, __setCheckDeadline } = await import('../../../src/core/org/thread-answered-check.js')
const { replyTurnOf, resetHeldCards } = await import('../../../src/core/org/reply-card.js')

const SID = 'sid-verdict'
const QUESTION = 'When does the old mill by the river open on Sundays?'
const REPLY = 'The old mill by the river opens at ten on Sundays and closes at four in the afternoon.'

/** The turn ends now; `after`: the end of the turn before it (his question older than that is no question of this turn). */
function checkTurn(after?: string) {
  const turn = replyTurnOf(SID, after ? { status_report: { session_id: SID, turn_ended_at: after } as never } : {}, Date.now())
  return checkTurnVerdict(NODE, SID, Date.now(), Date.now(), Promise.resolve(turn))
}

/** His question, waiting with holding words under it, a few minutes ago. Its thread id. */
function waiting(): string {
  const at = (ms: number) => new Date(Date.now() - 300_000 + ms).toISOString()
  const a = fileMessage(emptyThreads(NODE), { text: QUESTION, via: 'chat', at: at(0), sid: SID })
  let f = setAnswers(a.file, new Map([[a.message.id, { text: 'I am looking into it and will come back with the answer.', at: at(1000) }]])).file
  f = updateThread(f, a.thread.id, { state: 'working' }, `task:${NODE}`, at(2000), undefined, { line: true }).file
  state.file = f
  return a.thread.id
}

const hang = (ms: number) => new Promise<string>((r) => setTimeout(() => r('"opens at ten on Sundays" => YES'), ms))

beforeEach(() => {
  __resetAnsweredCheck()
  resetHeldCards()
  state.rows = [{ role: 'assistant', text: REPLY, timestamp: new Date().toISOString() }]
})
afterEach(() => { setAnsweredJudgeOverride(null); __setCheckDeadline(null) })

describe('each way the check can end: the threads it judged', () => {
  const CASES: Array<{ name: string; set: () => void; after?: () => string; judged: 'thread' | 'none'; marked?: number }> = [
    { name: 'no model (background AI off: every test run, or the user\'s setting)', set: () => setAnsweredJudgeOverride(null), judged: 'none' },
    { name: 'the list call fails', set: () => setAnsweredJudgeOverride(async () => { throw new Error('model down') }), judged: 'none' },
    { name: 'the list call says nothing readable', set: () => setAnsweredJudgeOverride(async () => 'I think the reply is about the mill.'), judged: 'none' },
    { name: 'the list call names none', set: () => setAnsweredJudgeOverride(async () => 'NONE'), judged: 'thread' },
    { name: 'named, the second read says NO', set: () => setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => '"-" => NO'), judged: 'thread' },
    { name: 'named, the second read confirms: answered', set: () => setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => '"opens at ten on Sundays" => YES'), judged: 'thread', marked: 1 },
    { name: 'named, the second read fails', set: () => setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => { throw new Error('model down') }), judged: 'none' },
    { name: 'named, the second read says nothing readable', set: () => setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => 'Hard to say.'), judged: 'none' },
    { name: 'named, the check runs out of time before the second read answers', set: () => { __setCheckDeadline(200); setAnsweredJudgeOverride(async () => 'ANSWERED: 1', () => hang(1500)) }, judged: 'none' },
    { name: 'the turn\'s reply has no prose (holding words too short to judge)', set: () => { setAnsweredJudgeOverride(async () => 'NONE'); state.rows = [{ role: 'assistant', text: 'On it.', timestamp: new Date().toISOString() }] }, judged: 'thread' },
    { name: 'no reply of the turn in the transcript (or its read timed out)', set: () => { setAnsweredJudgeOverride(async () => 'NONE'); state.rows = [] }, judged: 'none' },
    { name: 'his question is no question of this turn (not a candidate)', set: () => setAnsweredJudgeOverride(async () => 'NONE'), after: () => new Date(Date.now() - 60_000).toISOString(), judged: 'none' },
  ]
  for (const c of CASES) {
    it(c.name, async () => {
      const id = waiting()
      c.set()
      const v = await checkTurn(c.after?.())
      expect(v.read).toEqual(c.judged === 'thread' ? [id] : [])
      expect(v.marked).toBe(c.marked ?? 0)
    })
  }

  it('no turn handed to the check (a restart between its end and the check): nothing judged', async () => {
    waiting()
    setAnsweredJudgeOverride(async () => 'NONE')
    expect((await checkTurnVerdict(NODE, SID, Date.now(), Date.now(), Promise.resolve(undefined))).read).toEqual([])
  })

  it('the same reply a second time (a turn end said twice): judged once, nothing judged the second time', async () => {
    const id = waiting()
    setAnsweredJudgeOverride(async () => 'NONE')
    expect((await checkTurn()).read).toEqual([id])
    expect((await checkTurn()).read).toEqual([])
  })
})

describe('every return of the check is classed (from the source)', () => {
  /** Each `return` line of checkOnce, and whether the check reached a verdict there. */
  const RETURNS: Record<string, 'verdict' | 'no verdict' | 'inner'> = {
    'if (isFollower()) return 0;': 'no verdict',
    'if (!(await eachQuestionOn())) return 0;': 'no verdict',
    'if (ambientTestRun() || backgroundAiDisabled()) return 0;': 'no verdict',
    'if (!keepsThreads(await getTask(taskId).catch(() => null))) return 0;': 'no verdict',
    'if (tagged && !turn) return 0;': 'no verdict',
    'if (!open.length) return 0;': 'no verdict',
    'if (!row) return 0;': 'no verdict',
    'if (!prose) { v.read.push(...open.map((c) => c.thread.id)); return 0; }': 'verdict',
    'if (!all.length || judgedBefore(taskId, replyKey(row))) return 0;': 'no verdict',
    'return { file: r.file, out: r.out, ...(r.out.marked ? { changed: { kind, threadId: r.out.marked } } : {}) };': 'inner',
    'return done?.marked ? 1 : 0;': 'verdict',
  }
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/core/org/thread-answered-check.ts'), 'utf8')
  const body = src.slice(src.indexOf('async function checkOnce('), src.indexOf('export function checkTurnVerdict('))

  it('a new return fails until it is listed as a verdict or none', () => {
    const lines = body.split('\n').map((l) => l.trim()).filter((l) => /\breturn\b/.test(l) && !l.startsWith('//') && !l.startsWith('*'))
    expect(lines.sort()).toEqual(Object.keys(RETURNS).sort())
  })

  it('a verdict return records what it judged; the end records the list call\'s, the second read\'s NO and the written answer', () => {
    for (const [line, kind] of Object.entries(RETURNS)) if (kind === 'verdict' && line !== 'return done?.marked ? 1 : 0;') expect(line).toContain('v.read.push(')
    const end = body.slice(body.indexOf('await judge(listed, prose, taskId)'))
    expect(end).toMatch(/if \(listRead\) v\.read\.push\(/)
    expect(end).toMatch(/v\.read\.push\(\.\.\.\(sure\?\.no \?\? \[\]\)/)
    // No verdict line is no verdict: the list call says whether it read one.
    expect(src.slice(src.indexOf('async function judge('), src.indexOf('async function confirmNamed('))).toMatch(/read: named !== null/)
  })
})
