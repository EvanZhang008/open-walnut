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
import { cardOpenLine, cardTagLine } from '../../../src/lib/card-tag.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setCardStream } from '../../../src/core/org/card-stream-switch.js'
import { noteLinesSpoken } from '../../../src/core/org/lines-spoken.js'
import { unpairedOf } from '../../../src/core/org/turn-unpaired.js'
import { splitInternalLines } from '../../../src/lib/internal-lines.js'

const NODE = 'mill-verdict-node'
const state: { file: ThreadsFile; rows: AnswerRow[]; quotedOn: boolean } = { file: emptyThreads(NODE), rows: [], quotedOn: true }

vi.mock('../../../src/core/org/reply-card-switch.js', async (orig) => ({ ...(await orig<object>()), replyTagOn: async () => true, replyTagNow: () => true }))
vi.mock('../../../src/core/org/thread-hand-quote.js', async (orig) => ({ ...(await orig<object>()), handQuotedOn: async () => state.quotedOn }))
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
const { quoteSettleDecision } = await import('../../../src/core/org/thread-hand-quote.js')
const { QUOTE_MARK_MAX_MS } = await import('../../../src/core/org/thread-hand-quote-settle.js')
const { ownQuestionOf } = await import('../../../src/core/org/thread-question.js')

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

/** The id of the first message of thread `id`. */
const firstMessage = (id: string): string => state.file.threads.find((t) => t.id === id)!.messages[0]!.id

/**
 * His words on a thread of their own, `ago` ms back, holding words under them, and the mark a quoted
 * hand-off of session `sid` left on it `markAgo` ms back (thread-hand-quote.ts listByQuote). `opener`:
 * an older question of his opened the thread first, and these words came later on it. The ids.
 */
function quotedOn(text: string, o: { ago?: number; markAgo?: number; sid?: string; opener?: string } = {}): { thread: string; message: string } {
  const at = (ms: number) => new Date(Date.now() - (o.ago ?? 120_000) + ms).toISOString()
  let f = state.file
  let thread: string
  if (o.opener) {
    const first = fileMessage(f, { text: o.opener, via: 'chat', at: new Date(Date.now() - 86_400_000).toISOString(), sid: SID })
    f = first.file
    thread = first.thread.id
  }
  const a = fileMessage(f, { text, via: 'chat', at: at(0), sid: SID, ...(o.opener ? { threadId: thread! } : {}) } as never)
  thread = a.thread.id
  f = setAnswers(a.file, new Map([[a.message.id, { text: 'I passed it to the helper task.', at: at(1000) }]])).file
  f = updateThread(f, thread, { state: 'working' }, `task:${NODE}`, at(2000), undefined, { line: true }).file
  const mark = { task: 'mill-helper', sid: o.sid ?? SID, at: new Date(Date.now() - (o.markAgo ?? 30_000)).toISOString(), messages: [a.message.id] }
  state.file = { ...f, threads: f.threads.map((t) => (t.id === thread ? { ...t, handQuoted: [mark] } : t)) }
  return { thread, message: a.message.id }
}

const hang = (ms: number) => new Promise<string>((r) => setTimeout(() => r('"opens at ten on Sundays" => YES'), ms))

beforeEach(() => {
  __resetAnsweredCheck()
  resetHeldCards()
  state.rows = [{ role: 'assistant', text: REPLY, timestamp: new Date().toISOString() }]
  state.quotedOn = true
})
afterEach(() => { setAnsweredJudgeOverride(null); __setCheckDeadline(null) })

describe('each way the check can end: the threads it judged', () => {
  const CASES: Array<{ name: string; set: () => void; after?: () => string; judged: 'thread' | 'none'; marked?: number }> = [
    { name: 'no model (background AI off: every test run, or the user\'s setting)', set: () => setAnsweredJudgeOverride(null), judged: 'none' },
    { name: 'the list call fails', set: () => setAnsweredJudgeOverride(async () => { throw new Error('model down') }), judged: 'none' },
    { name: 'the list call says nothing readable', set: () => setAnsweredJudgeOverride(async () => 'I think the reply is about the mill.'), judged: 'none' },
    // Review 2026-12-04, nit: a number past the list is a malformed verdict, not NONE for every question.
    { name: 'the list call names a number past the list', set: () => setAnsweredJudgeOverride(async () => 'ANSWERED: 5'), judged: 'none' },
    { name: 'the list call names none', set: () => setAnsweredJudgeOverride(async () => 'NONE'), judged: 'thread' },
    { name: 'named, the second read says NO', set: () => setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => '"-" => NO'), judged: 'thread' },
    { name: 'named, the second read confirms: answered', set: () => setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => '"opens at ten on Sundays" => YES'), judged: 'thread', marked: 1 },
    { name: 'named, the second read fails', set: () => setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => { throw new Error('model down') }), judged: 'none' },
    { name: 'named, the second read says nothing readable', set: () => setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => 'Hard to say.'), judged: 'none' },
    { name: 'named, the check runs out of time before the second read answers', set: () => { __setCheckDeadline(200); setAnsweredJudgeOverride(async () => 'ANSWERED: 1', () => hang(1500)) }, judged: 'none' },
    { name: 'the turn\'s only words are the agent acknowledgement line: no reply of the node\'s, nothing judged', set: () => { setAnsweredJudgeOverride(async () => { throw new Error('never asked') }); state.rows = [{ role: 'assistant', text: '<walnut-turn status="agent-ack"/>', timestamp: new Date().toISOString() }] }, judged: 'none' },
    { name: 'short holding words: read by the model like any reply, which names none', set: () => { setAnsweredJudgeOverride(async () => 'NONE'); state.rows = [{ role: 'assistant', text: 'On it.', timestamp: new Date().toISOString() }] }, judged: 'thread' },
    { name: 'no reply of the turn in the transcript (or its read timed out)', set: () => { setAnsweredJudgeOverride(async () => 'NONE'); state.rows = [] }, judged: 'none' },
    { name: 'his question is no question of this turn (not a candidate)', set: () => setAnsweredJudgeOverride(async () => 'NONE'), after: () => new Date(Date.now() - 60_000).toISOString(), judged: 'none' },
  ]
  for (const c of CASES) {
    it(c.name, async () => {
      const id = waiting()
      c.set()
      const v = await checkTurn(c.after?.())
      expect(v.read).toEqual(c.judged === 'thread' ? [id] : [])
      // The verdict is kept per message too: his question's.
      expect(v.messages).toEqual(c.judged === 'thread' ? [firstMessage(id)] : [])
      expect(v.marked).toBe(c.marked ?? 0)
    })
  }

  // Review 2026-12-04, S1: under 40 code points counted as no answer, so a real answer of 32 Chinese
  // characters moved the thread and was then held as holding words.
  it('a short real answer in Chinese is read, not taken for holding words: answered', async () => {
    const id = waiting()
    const SHORT = '\u4fee\u597d\u4e86\uff0c\u63d0\u4ea4 abc1234 \u5df2\u7ecf\u4e0a\u7ebf\uff0c\u5237\u65b0\u9875\u9762\u5c31\u80fd\u770b\u5230\u65b0\u6309\u94ae\u3002'
    expect(Array.from(SHORT).length).toBeLessThan(40)
    state.rows = [{ role: 'assistant', text: SHORT, timestamp: new Date().toISOString() }]
    setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => '"\u5237\u65b0\u9875\u9762\u5c31\u80fd\u770b\u5230\u65b0\u6309\u94ae" => YES')
    const v = await checkTurn()
    expect(v.marked).toBe(1)
    expect(v.read).toEqual([id])
    expect(state.file.threads.find((t) => t.id === id)!.messages[0]!.answer).toMatchObject({ text: SHORT, judged: true })
  })

  it('short holding words: the model is asked, and its NONE is the verdict', async () => {
    waiting()
    let calls = 0
    setAnsweredJudgeOverride(async () => { calls++; return 'NONE' })
    state.rows = [{ role: 'assistant', text: 'On it.', timestamp: new Date().toISOString() }]
    await checkTurn()
    expect(calls).toBe(1)
  })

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

describe('his words a quoted hand-off of this turn named are judged, whatever their shape or turn (review 2026-12-04, M1)', () => {
  const REQUEST = 'Please grease the mill wheel axle before the Sunday opening.'
  beforeEach(() => { state.file = emptyThreads(NODE) })

  it('a request (no question): the list call names none, so the verdict is no answer, on that message', async () => {
    const q = quotedOn(REQUEST)
    setAnsweredJudgeOverride(async () => 'NONE')
    const v = await checkTurn()
    expect(v.messages).toEqual([q.message])
    expect(v.read).toEqual([q.thread])
    expect(v.marked).toBe(0)
  })

  it('a request the reply did itself: answered, his message holds the reply, as a question\'s would', async () => {
    const q = quotedOn(REQUEST)
    state.rows = [{ role: 'assistant', text: 'I greased the mill wheel axle myself this morning, both bearings, before the Sunday opening.', timestamp: new Date().toISOString() }]
    setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => '"I greased the mill wheel axle myself this morning" => YES')
    const v = await checkTurn()
    expect(v.marked).toBe(1)
    expect(v.messages).toEqual([q.message])
    const t = state.file.threads.find((x) => x.id === q.thread)!
    expect(t.state).toBe('answered')
    expect(t.messages.find((m) => m.id === q.message)!.answer).toMatchObject({ judged: true })
  })

  it('words of an earlier turn: judged all the same (the quote is this turn\'s)', async () => {
    const q = quotedOn(REQUEST, { ago: 3 * 3600_000 })
    setAnsweredJudgeOverride(async () => 'NONE')
    expect((await checkTurn(new Date(Date.now() - 60_000).toISOString())).messages).toEqual([q.message])
  })

  it('a later message of an existing thread: that message is judged, never the old question that opened it', async () => {
    const q = quotedOn(REQUEST, { opener: 'When does the old mill by the river open on Sundays?' })
    const inputs: string[] = []
    setAnsweredJudgeOverride(async (input) => { inputs.push(input); return 'NONE' })
    const v = await checkTurn(new Date(Date.now() - 600_000).toISOString())
    expect(v.messages).toEqual([q.message])
    expect(inputs.join('\n')).toContain('He asked: Please grease the mill wheel axle')
  })

  it('beside a question of the turn: one list call reads both, the quoted words first; each gets its own verdict', async () => {
    const id = waiting()
    const q = quotedOn(REQUEST)
    let calls = 0
    setAnsweredJudgeOverride(async (input) => { calls++; expect(input.indexOf('mill wheel axle')).toBeLessThan(input.indexOf('old mill by the river opens')); return 'NONE' })
    const v = await checkTurn()
    expect(calls).toBe(1)
    expect([...v.messages].sort()).toEqual([q.message, firstMessage(id)].sort())
  })

  it('his question of the turn that the turn quoted: read though no chat row matches his words (the node quoted them)', async () => {
    // No holding words under it and no row of his in the transcript read (a Walnut notice batched after
    // his words breaks the row's match): only the quote shows the node read it.
    const at = new Date(Date.now() - 60_000).toISOString()
    const a = fileMessage(emptyThreads(NODE), { text: QUESTION, via: 'chat', at, sid: SID })
    const mark = { task: 'mill-helper', sid: SID, at: new Date(Date.now() - 30_000).toISOString(), messages: [a.message.id] }
    state.file = { ...a.file, threads: a.file.threads.map((t) => (t.id === a.thread.id ? { ...t, handQuoted: [mark] } : t)) }
    setAnsweredJudgeOverride(async () => 'NONE')
    expect((await checkTurn()).messages).toEqual([a.message.id])
  })

  it('a mark another session made, or one made after the turn ended: not this turn\'s, nothing judged', async () => {
    quotedOn(REQUEST, { sid: 'sid-other' })
    quotedOn('Please sweep the flour loft above the mill stones today.', { markAgo: -60_000 })
    setAnsweredJudgeOverride(async () => 'NONE')
    expect((await checkTurn()).messages).toEqual([])
  })

  // Review 2026-12-04 round 2, R2-M1: marks made while the switch was on stay after it is turned off
  // (nothing takes them then); with it off the check reads them never, as main.
  it('the switch off, a mark left from when it was on: not read, no model call, nothing written', async () => {
    const q = quotedOn(REQUEST)
    state.quotedOn = false
    let calls = 0
    setAnsweredJudgeOverride(async () => { calls++; return 'ANSWERED: 1' }, async () => '"opens at ten on Sundays" => YES')
    const before = JSON.stringify(state.file)
    const v = await checkTurn()
    expect(calls).toBe(0)
    expect(v).toEqual({ marked: 0, read: [], messages: [] })
    expect(JSON.stringify(state.file)).toBe(before)
    expect(state.file.threads.find((t) => t.id === q.thread)!.state).toBe('working')
  })

  // Round 3, S2: a mark past its life (the settle drops it, but this read can come first, as when the
  // switch comes back on after more than that) is not read: no model call, nothing written under it.
  it('a quoted mark older than its life: not read, no model call, nothing written', async () => {
    const q = quotedOn(REQUEST, { ago: QUOTE_MARK_MAX_MS + 120_000, markAgo: QUOTE_MARK_MAX_MS + 30_000 })
    let calls = 0
    setAnsweredJudgeOverride(async () => { calls++; return 'ANSWERED: 1' }, async () => '"opens at ten on Sundays" => YES')
    const before = JSON.stringify(state.file.threads.find((t) => t.id === q.thread)!.messages)
    const v = await checkTurn()
    expect(calls).toBe(0)
    expect(v.messages).not.toContain(q.message)
    expect(JSON.stringify(state.file.threads.find((t) => t.id === q.thread)!.messages)).toBe(before)
  })

  // Round 2, R2-S1: his question of the turn and a later quoted message on ONE thread are two
  // candidates, each with its own verdict; before, only the question was asked about, and its
  // verdict was credited to the quoted message too.
  describe('his question and a later quoted request on one thread', () => {
    const SIGN = 'Also please ask the miller to fix the broken sign at the gate.'
    /** The thread: his question this turn, then the request he added, quoted to a helper. */
    function both(): { thread: string; question: string; request: string } {
      const at = (ms: number) => new Date(Date.now() - 200_000 + ms).toISOString()
      const a = fileMessage(emptyThreads(NODE), { text: QUESTION, via: 'chat', at: at(0), sid: SID })
      const b = fileMessage(a.file, { text: SIGN, via: 'chat', at: at(60_000), sid: SID, threadId: a.thread.id } as never)
      const f = updateThread(b.file, a.thread.id, { state: 'working' }, `task:${NODE}`, at(70_000), undefined, { line: true }).file
      const mark = { task: 'mill-helper', sid: SID, at: at(80_000), messages: [b.message.id] }
      state.file = { ...f, threads: f.threads.map((t) => (t.id === a.thread.id ? { ...t, handQuoted: [mark] } : t)) }
      state.rows = [{ role: 'user', text: QUESTION, timestamp: at(500) }, { role: 'user', text: SIGN, timestamp: at(60_500) }, state.rows.at(-1)!]
      return { thread: a.thread.id, question: a.message.id, request: b.message.id }
    }
    /** The list call's stand-in: it names the entry whose "He asked" line holds `words`. */
    const names = (words: string, inputs: string[]) => async (input: string) => {
      inputs.push(input)
      const n = [...input.matchAll(/^(\d+)\. Thread: [^\n]*\n {3}He asked: ([^\n]*)/gm)].find((m) => m[2]!.includes(words))?.[1]
      return n ? `ANSWERED: ${n}` : 'NONE'
    }
    const answerOf = (id: string, msg: string) => state.file.threads.find((t) => t.id === id)!.messages.find((m) => m.id === msg)!.answer
    const marks = (id: string) => state.file.threads.find((t) => t.id === id)!.handQuoted ?? []

    it('the lead did the request in plain words and left the question open: the request answered, the question not; it stays', async () => {
      const t = both()
      const DID = 'I asked the miller myself and he fixed the broken sign at the gate this morning.'
      state.rows[2] = { role: 'assistant', text: DID, timestamp: new Date().toISOString() }
      const inputs: string[] = []
      setAnsweredJudgeOverride(names('broken sign', inputs), async () => '"he fixed the broken sign at the gate" => YES')
      const v = await checkTurn()
      // Both read in one list, each its own entry.
      expect(inputs).toHaveLength(1)
      expect([...inputs[0]!.matchAll(/^\d+\. Thread: /gm)]).toHaveLength(2)
      expect([...v.messages].sort()).toEqual([t.question, t.request].sort())
      expect(answerOf(t.thread, t.request)).toMatchObject({ text: DID, judged: true })
      expect(answerOf(t.thread, t.question)?.judged).toBeUndefined()
      expect(quoteSettleDecision(state.file.threads.find((x) => x.id === t.thread), marks(t.thread))).toMatchObject({ move: false, stay: 'answered' })
      // Round 3, S1: the question nobody answered still waits, so the thread keeps its state and stays his
      // question's thread; before, it was written answered and lost that protection.
      const after = state.file.threads.find((x) => x.id === t.thread)!
      // What isQuestionThread reads with its switch on: his own question, in a state that still waits.
      expect(after.state).toBe('working')
      expect(ownQuestionOf(after)?.id).toBe(t.question)
      expect(answerOf(t.thread, t.question)).toBeUndefined()
    })

    it('the reverse: the question answered, the request only handed on: the question answered, the request not', async () => {
      const t = both()
      const inputs: string[] = []
      setAnsweredJudgeOverride(names('old mill by the river', inputs), async () => '"opens at ten on Sundays" => YES')
      const v = await checkTurn()
      expect([...v.messages].sort()).toEqual([t.question, t.request].sort())
      expect(answerOf(t.thread, t.question)).toMatchObject({ text: REPLY, judged: true })
      expect(answerOf(t.thread, t.request)?.judged).toBeUndefined()
    })

    it('neither answered: both judged no answer, nothing written', async () => {
      const t = both()
      setAnsweredJudgeOverride(async () => 'NONE')
      const v = await checkTurn()
      expect([...v.messages].sort()).toEqual([t.question, t.request].sort())
      expect(answerOf(t.thread, t.request)).toBeUndefined()
      expect(answerOf(t.thread, t.question)).toBeUndefined()
    })
  })

  it('no turn handed to the check (a restart): nothing judged, quoted or not', async () => {
    quotedOn(REQUEST)
    setAnsweredJudgeOverride(async () => 'NONE')
    expect((await checkTurnVerdict(NODE, SID, Date.now(), Date.now(), Promise.resolve(undefined))).messages).toEqual([])
  })
})

describe('with the card stream in force too: a turn that opens cards still judges a thread no line names (review round 2, L3)', () => {
  const REQUEST = 'Please grease the mill wheel axle before the Sunday opening.'
  const OTHER = 'th-aaaaaaaaaaaa'
  // The reply opened another thread's words and closed them: its rows hide the two lines.
  const opened = (text: string) => [{ role: 'assistant', text, timestamp: new Date().toISOString(), hidden: `${cardOpenLine(OTHER)}\n${cardTagLine(OTHER)}` }]
  const streamOn = (on: boolean) => { setReplyIsCard(on); setOneMatter(on); setCardStream(on) }
  beforeEach(() => { state.file = emptyThreads(NODE); streamOn(true) })
  afterEach(() => streamOn(false))

  it('a quoted thread the turn never names: the same reply judged as main judges it, and its no answer is the verdict', async () => {
    const q = quotedOn(REQUEST)
    state.rows = opened(REPLY)
    let read = ''
    setAnsweredJudgeOverride(async (input) => { read = input; return 'NONE' })
    const v = await checkTurn()
    expect(read).toContain(REPLY)
    expect(v.messages).toEqual([q.message])
    expect(v.read).toEqual([q.thread])
  })

  it('confirmed answered with no text outside every pair: nothing is filed whole under it, and no verdict moves it', async () => {
    const q = quotedOn(REQUEST)
    state.rows = opened(REPLY)
    setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => '"opens at ten on Sundays" => YES')
    const v = await checkTurn()
    expect(v.marked).toBe(0)
    expect(v.messages).toEqual([])
    expect(state.file.threads.find((t) => t.id === q.thread)!.messages.find((m) => m.id === q.message)!.answer?.text).not.toBe(REPLY)
  })

  // Review round 3: the turn's text outside every pair is the only text that can answer a thread it
  // never opened (ReplyTurn.unpaired, handed by its end): filed on a "yes" as main files the reply.
  const PAIRED = 'The pond pump runs again.'
  const unpairedTurn = (unpaired: string) => checkTurnVerdict(NODE, SID, Date.now(), Date.now(), Promise.resolve({ ...replyTurnOf(SID, {}, Date.now()), unpaired }))
  const answerOf = (q: { thread: string; message: string }) => state.file.threads.find((t) => t.id === q.thread)!.messages.find((m) => m.id === q.message)!.answer

  it('text outside every pair and a "yes": that text is his answer, judged, the thread answered, as main', async () => {
    const q = quotedOn(REQUEST)
    state.rows = opened(`${PAIRED}\n\n${REPLY}`)
    setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => '"opens at ten on Sundays" => YES')
    const v = await unpairedTurn(REPLY)
    expect(v.marked).toBe(1)
    expect(v.messages).toContain(q.message)
    expect(answerOf(q)).toMatchObject({ text: REPLY, judged: true })
    expect(answerOf(q)?.text).not.toContain(PAIRED)
    expect(state.file.threads.find((t) => t.id === q.thread)!.state).toBe('answered')
  })

  it('text outside every pair and a "no": its verdict, nothing filed, as main', async () => {
    const q = quotedOn(REQUEST)
    state.rows = opened(`${PAIRED}\n\n${REPLY}`)
    setAnsweredJudgeOverride(async () => 'NONE')
    const v = await unpairedTurn(REPLY)
    expect(v.messages).toEqual([q.message])
    expect(answerOf(q)?.text).not.toBe(REPLY)
    expect(answerOf(q)?.judged).toBeUndefined()
  })

  it('two quoted threads both "yes" on the same text outside the pairs: whose it is cannot be told, so neither takes it and neither has a verdict', async () => {
    const a = quotedOn(REQUEST)
    const b = quotedOn('Please check when the old mill by the river opens on Sundays.')
    state.rows = opened(`${PAIRED}\n\n${REPLY}`)
    setAnsweredJudgeOverride(async () => 'ANSWERED: 1, 2', async () => '"opens at ten on Sundays" => YES')
    const v = await unpairedTurn(REPLY)
    expect(v.marked).toBe(0)
    expect(v.messages).not.toContain(a.message)
    expect(v.messages).not.toContain(b.message)
    for (const q of [a, b]) {
      expect(answerOf(q)?.text).not.toBe(REPLY)
      expect(answerOf(q)?.judged).toBeUndefined()
    }
  })

  it('a quoted thread answered inside its own pair: its line speaks for it, so the check leaves it to the line, as today', async () => {
    const q = quotedOn(REQUEST)
    state.rows = [{ role: 'assistant', text: REPLY, timestamp: new Date().toISOString(), hidden: `${cardOpenLine(q.thread)}\n${cardTagLine(q.thread)}` }]
    noteLinesSpoken(NODE, [q.thread])
    setAnsweredJudgeOverride(async () => { throw new Error('never asked') })
    const v = await checkTurn()
    expect(v.read).toEqual([])
    expect(v.marked).toBe(0)
  })

  it('a turn whose only words are the agent acknowledgement line: unchanged, nothing judged (the known gap)', async () => {
    quotedOn(REQUEST)
    state.rows = [{ role: 'assistant', text: '<walnut-turn status="agent-ack"/>', timestamp: new Date().toISOString() }]
    setAnsweredJudgeOverride(async () => { throw new Error('never asked') })
    expect((await checkTurn()).read).toEqual([])
  })
})

// 2026-12-16 review of the misanswer fix: with the reply as the card and plain end lines (no opening), a
// reply whose line names another thread is no one's whole answer, and the words after its last line are
// the only text the check may file under a thread no line names (turn-unpaired.ts unpairedOf, by the rule
// thread-answer-rows.ts turnNamesThreads uses), on a confirmed "yes" only.
describe('the reply as the card, end lines only: the words after the last line are the only text the check may file', () => {
  const REQUEST = 'Please grease the mill wheel axle before the Sunday opening.'
  const PROGRESS = 'The pond pump is half cleaned out.'
  const REPLIED = `${PROGRESS}\n${cardTagLine('th-0123456789ab', 'working')}\n\n${REPLY}`
  const switchesOn = (on: boolean) => { setReplyIsCard(on); setOneMatter(on); setCardStream(false) }
  beforeEach(() => {
    state.file = emptyThreads(NODE)
    switchesOn(true)
    const r = splitInternalLines(REPLIED)
    state.rows = [{ role: 'assistant', text: r.text, timestamp: new Date().toISOString(), ...(r.hidden ? { hidden: r.hidden } : {}) }]
  })
  afterEach(() => switchesOn(false))
  // The turn as its end hands it on (reply-card.ts turnEndedWith): its text outside every part read by the real reader.
  const endedTurn = () => checkTurnVerdict(NODE, SID, Date.now(), Date.now(), Promise.resolve({ ...replyTurnOf(SID, {}, Date.now()), unpaired: unpairedOf({ reply: REPLIED }) }))
  const answerOf = (q: { thread: string; message: string }) => state.file.threads.find((t) => t.id === q.thread)!.messages.find((m) => m.id === q.message)!.answer

  it('a "yes": the words below the last line are his answer, judged, never the other thread\'s part', async () => {
    const q = quotedOn(REQUEST)
    setAnsweredJudgeOverride(async () => 'ANSWERED: 1', async () => '"opens at ten on Sundays" => YES')
    const v = await endedTurn()
    expect(v.marked).toBe(1)
    expect(answerOf(q)).toMatchObject({ text: REPLY, judged: true })
    expect(answerOf(q)?.text).not.toContain(PROGRESS)
  })

  it('a "no": its verdict, nothing filed', async () => {
    const q = quotedOn(REQUEST)
    setAnsweredJudgeOverride(async () => 'NONE')
    const v = await endedTurn()
    expect(v.messages).toEqual([q.message])
    expect(answerOf(q)?.judged).toBeUndefined()
    expect(answerOf(q)?.text).not.toContain(PROGRESS)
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
    // A turn that opened its threads' words (threads_card_stream): its "no" is a verdict; a "yes" with no text outside the pairs, or two, writes nothing.
    'if (!whole) { judgedOn(v, sure?.no ?? []); return 0; }': 'verdict',
    'if (!prose) { judgedOn(v, open); return 0; }': 'verdict',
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
    for (const [line, kind] of Object.entries(RETURNS)) if (kind === 'verdict' && line !== 'return done?.marked ? 1 : 0;') expect(line).toContain('judgedOn(v, ')
    const end = body.slice(body.indexOf('await judge(listed, prose, taskId)'))
    expect(end).toMatch(/if \(listRead\) judgedOn\(v, /)
    expect(end).toMatch(/judgedOn\(v, \[\.\.\.\(sure\?\.no \?\? \[\]\)/)
    // judgedOn keeps the verdict by thread and by message, in one place.
    expect(src.slice(src.indexOf('function judgedOn('), src.indexOf('async function checkOnce('))).toMatch(/v\.read\.push\(c\.thread\.id\); v\.messages\.push\(\.\.\.shownIds\(c\)\);/)
    // No verdict line is no verdict: the list call says whether it read one.
    expect(src.slice(src.indexOf('async function judge('), src.indexOf('async function confirmNamed('))).toMatch(/read: readAnsweredVerdict\(text, cands\.length\) !== null/)
  })
})
