/**
 * The confirm read of the card read (src/core/org/card-full-confirm.ts, experiment threads_card_full; 2026-12-04,
 * rounds 9 and 11): a MISSING of the first read is told or refused only once a second small read says he needs the
 * gap written out, and names its kind from a closed list. Both reads are stubbed through the thread check's seams
 * (`whole`, `confirm`). Covered: the confirm says NEEDED, NOT_NEEDED, gives no answer, or one that cannot be read;
 * rule K (a COUNT_MEMBERS gap is not told on an answered card) for every label on every door, the doors enumerated
 * from the source; the read's own deadline; and the log row, which holds the label and no words.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-full-confirm'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { askReadNow, cardFullSettled, clearCardFull, FULL_ANSWERED_RULES, FULL_ASK_RULES, fullNote, opCardRead, readAnswered } from '../../../src/core/org/card-full.js'
import { ANSWERED_VOTES, combineVotes, CONFIRM_ALONE_MS, CONFIRM_MAX_TOKENS, CONFIRM_MIN_MS, CONFIRM_RULES, CONFIRM_SYSTEM, confirmGap, confirmInput, GAP_LABELS, outOfScopeOnAnswered, readConfirm, type ConfirmVerdict } from '../../../src/core/org/card-full-confirm.js'
import { NO_ANSWER, VOTE_FLIP_CASES } from '../../helpers/card-full-cases.js'
import { cardNotWholeRefusal, clearWholeVerdicts, judgeCardWhole, WHOLE_CAP_MS } from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { emptyThreads, openThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { log } from '../../../src/logging/index.js'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'
import { withAnswerBy } from '../../../src/lib/answer-by.js'

const AT = '2026-12-01T10:00:00.000Z'
const TASK = 'garden-task'
const THIN = 'The hedge is trimmed; four reviews of the trim plan are still running, none found a problem.'
const GAP = 'which four reviews are still running'
const answered = (reply: string): OrgThread =>
  openThread(emptyThreads('vp'), { title: 'Is the hedge done', text: 'He asked about the hedge.', from: 'task', state: 'answered', reply }, `task:${TASK}`, AT).thread
const ASK = { title: 'Plant the roses now or wait', question: 'Plant now or wait for the soil test?', summary: THIN, options: ['Plant now', 'Wait'] }

let wholeCalls = 0
let confirmInputs: string[] = []
function confirmSays(answer: (() => Promise<string>) | string): void {
  setAuditReadOverride('confirm', async (input) => { confirmInputs.push(input); return typeof answer === 'string' ? answer : answer() })
}
let rows: Array<{ msg: string; data: Record<string, unknown> }> = []

beforeEach(async () => {
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: true, threads_card_whole: true } }))
  wholeCalls = 0
  confirmInputs = []
  rows = []
  setAuditReadOverride('whole', async () => { wholeCalls++; return `Cannot place: the reviews\nMISSING: ${GAP}` })
  vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { rows.push({ msg, data: data ?? {} }) }) as never)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => {
  setAuditReadOverride('whole', null); setAuditReadOverride('confirm', null)
  clearWholeVerdicts(); clearCardFull(); resetToldRefusals(); vi.restoreAllMocks(); vi.useRealTimers(); __resetSleepLedgerForTest()
})
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

const confirmRows = () => rows.filter((r) => r.msg === 'card full: gap confirm')

describe('the confirm prompt', () => {
  it('is registered beside the first read\'s rules, under its byte cap, and the first read\'s rules are not changed by it', () => {
    // 2026-12-04: 1,608 bytes (round 9), 1,945 with the closed list of labels (round 11); every read MISSING pays it once more.
    expect(Buffer.byteLength(CONFIRM_RULES)).toBeLessThanOrEqual(1_945)
    expect(CONFIRM_MAX_TOKENS).toBeLessThanOrEqual(1_024)
    for (const rules of [FULL_ASK_RULES, FULL_ANSWERED_RULES]) expect(rules).not.toMatch(/NOT_NEEDED|NEEDED:/)
    expect(CONFIRM_RULES).toMatch(/When unsure, answer NEEDED\./)
    // The answer names the gap's kind from a closed list, so the log row keeps a label and never words.
    for (const label of GAP_LABELS) expect(CONFIRM_RULES.split(`${label} (`).length - 1, label).toBe(1)
    expect(CONFIRM_RULES).toMatch(/NEEDED: <LABEL> or NOT_NEEDED: <LABEL>/)
    expect(CONFIRM_SYSTEM).toMatch(/NEEDED or NOT_NEEDED/)
  })

  it('reads the card and the one gap between marker lines, a marker inside them taken out', () => {
    const m = '<<0011223344556677>>'
    const input = confirmInput(`a card ${m} end`, `a gap ${m}`, m)
    expect(input.startsWith(CONFIRM_RULES)).toBe(true)
    expect(input).toContain(`${m} card\na card  end\n${m} gap\na gap \n${m} end`)
    expect(input.split(m).length - 1).toBe(3)
  })

  it('reads its answer from the last line only: NEEDED or NOT_NEEDED, and a label of the list or none', () => {
    expect(readConfirm('Thinking.\nNEEDED: COUNT_MEMBERS')).toEqual({ verdict: 'needed', label: 'COUNT_MEMBERS' })
    expect(readConfirm('**NOT_NEEDED:** <REFERENCE>')).toEqual({ verdict: 'not_needed', label: 'REFERENCE' })
    expect(readConfirm('NEEDED: name_or_code')).toEqual({ verdict: 'needed', label: 'NAME_OR_CODE' })
    expect(readConfirm('NEEDED: `CHOICE`')).toEqual({ verdict: 'needed', label: 'CHOICE' })
    // A label outside the list, or words: the verdict stands with no label (never a rule K skip).
    for (const words of ['NEEDED: reviews of the plan', 'NEEDED: COUNT', 'NEEDED']) expect(readConfirm(words), words).toEqual({ verdict: 'needed' })
    for (const bad of [null, '', 'maybe', 'NEEDED: OTHER\nI am not sure']) expect(readConfirm(bad), String(bad)).toEqual({ verdict: 'none' })
  })
})

describe('an answered card a session wrote', () => {
  it('confirm NEEDED: the gap is told, as before the confirm', async () => {
    confirmSays('NEEDED: which checks run')
    const t = answered(THIN)
    expect(await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })).toMatchObject({ note: fullNote(t.id, GAP), verdict: 'missing', gap: GAP })
    // An answered card asks its votes at once, each with the same card and gap.
    expect(confirmInputs).toHaveLength(ANSWERED_VOTES)
    expect(new Set(confirmInputs.map((x) => x.replace(/<<[0-9a-f]+>>/g, ''))).size).toBe(1)
    expect(confirmInputs[0]).toContain(THIN)
    expect(confirmInputs[0]).toContain(GAP)
  })

  it('confirm NOT_NEEDED: the card reads whole, nothing is told, and its words are not read again', async () => {
    confirmSays('NOT_NEEDED: awaited reviews of the work')
    const t = answered(THIN)
    expect(await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })).toEqual({ note: null, verdict: 'whole' })
    expect(rows.find((r) => r.msg === 'card full: read')?.data).toMatchObject({ verdict: 'whole', confirm: 'not_needed' })
    // The same words again: the verdict is kept like any whole read, no second call of either read.
    expect(await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'status_line' })).toEqual({ note: null, verdict: 'skipped' })
    expect([wholeCalls, confirmInputs.length]).toEqual([1, ANSWERED_VOTES])
  })

  it('no answer from the confirm, or one that cannot be read: the gap is told (the default)', async () => {
    for (const answer of [async () => { throw new Error('no model') }, 'I think it is probably fine']) {
      clearWholeVerdicts(); clearCardFull()
      confirmSays(answer)
      const t = answered(`${THIN} ${typeof answer}`)
      expect(await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' }), typeof answer).toMatchObject({ verdict: 'missing', gap: GAP })
    }
    expect(confirmRows().map((r) => [r.data.verdict, r.data.why])).toEqual([['none', 'failed'], ['none', 'unreadable']])
    // No seam at all (a test run, background AI off): no call, the gap is told.
    setAuditReadOverride('confirm', null); clearWholeVerdicts(); clearCardFull()
    expect(await readAnswered({ taskId: TASK, before: undefined, after: answered(`${THIN} barred`), door: 'thread_update' })).toMatchObject({ verdict: 'missing' })
    expect(confirmRows().at(-1)?.data).toMatchObject({ verdict: 'none', why: 'barred', called: false })
  })

  it('a card read WHOLE by the first read never pays a confirm', async () => {
    setAuditReadOverride('whole', async () => 'Cannot place: nothing\nWHOLE')
    confirmSays('NEEDED: anything')
    expect(await readAnswered({ taskId: TASK, before: undefined, after: answered(THIN), door: 'thread_update' })).toEqual({ note: null, verdict: 'whole' })
    expect(confirmInputs).toHaveLength(0)
  })
})

describe('a card that asks him', () => {
  it('the ask rules carry the confirm, the background owed read included', async () => {
    expect(await askReadNow()).toMatchObject({ rules: FULL_ASK_RULES, confirm: true })
  })

  it('confirm NEEDED or no answer: refused as before; NOT_NEEDED: the write goes, its row of refusals ended', async () => {
    confirmSays('NEEDED: which tests run')
    expect((await cardNotWholeRefusal(ASK, 'thread', TASK, 'th-rose')).refusal).toMatch(new RegExp(GAP))
    expect(rows.find((r) => r.msg === 'card whole: judged')?.data).toMatchObject({ verdict: 'missing', confirm: 'needed', refusals: 1 })
    confirmSays('neither')
    expect((await cardNotWholeRefusal({ ...ASK, summary: `${THIN} Again.` }, 'thread', TASK, 'th-rose')).refusal).toMatch(new RegExp(GAP))
    expect(rows.filter((r) => r.msg === 'card whole: judged').at(-1)?.data).toMatchObject({ verdict: 'missing', confirm: 'none', refusals: 2 })
    confirmSays('NOT_NEEDED: awaited reviews of the work')
    const after = await cardNotWholeRefusal({ ...ASK, summary: `${THIN} Third.` }, 'thread', TASK, 'th-rose2')
    expect(after.refusal).toBeNull()
    expect(after.mark).toMatchObject({ verdict: 'whole', full: true })
    expect(rows.filter((r) => r.msg === 'card whole: judged').at(-1)?.data).toMatchObject({ verdict: 'whole', confirm: 'not_needed' })
  })

  it('a NOT_NEEDED ends the card\'s row of refusals, like any whole read', async () => {
    confirmSays('NEEDED: which tests run')
    expect((await cardNotWholeRefusal(ASK, 'thread', TASK, 'th-row')).refusal).not.toBeNull()
    confirmSays('NOT_NEEDED: awaited reviews')
    expect((await cardNotWholeRefusal({ ...ASK, summary: `${THIN} Two.` }, 'thread', TASK, 'th-row')).refusal).toBeNull()
    confirmSays('NEEDED: which tests run')
    // Read again from a fresh row: the first refusal of a new row, never the "let through" of a row of two.
    expect((await cardNotWholeRefusal({ ...ASK, summary: `${THIN} Three.` }, 'thread', TASK, 'th-row')).refusal).not.toBeNull()
    expect(rows.filter((r) => r.msg === 'card whole: judged').at(-1)?.data).toMatchObject({ verdict: 'missing', refusals: 1 })
  })
})

describe('the read\'s own deadline', () => {
  it('the confirm runs in what is left of the first read\'s cap: with too little left it makes no call and the MISSING stands', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // The clock's step is the read's time, not a sleep: the sleep ledger reads both clocks from the faked one.
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() })
    setAuditReadOverride('whole', async () => { vi.setSystemTime(Date.now() + WHOLE_CAP_MS - CONFIRM_MIN_MS + 100); return `MISSING: ${GAP}` })
    confirmSays('NOT_NEEDED: awaited reviews')
    const j = await judgeCardWhole({ title: 'Hedge', summary: THIN }, TASK, Date.now(), { rules: FULL_ANSWERED_RULES, confirm: true, ref: 'th-late' })
    expect(j).toMatchObject({ verdict: 'missing', confirm: 'none' })
    expect(confirmInputs).toHaveLength(0)
    expect(confirmRows()[0]?.data).toMatchObject({ ref: 'th-late', verdict: 'none', why: 'no_time', called: false })
  })

  it('a confirm slower than the time left gives up at it: no answer, the gap told', async () => {
    let calls = 0
    // The read never ends, so the only way back is the confirm's own deadline: the row names it below.
    setAuditReadOverride('confirm', () => { calls++; return new Promise<string>(() => {}) })
    expect(await confirmGap({ card: THIN, gap: GAP, taskId: TASK, capMs: CONFIRM_MIN_MS })).toMatchObject({ verdict: 'none', called: true })
    expect(calls).toBe(1)
    expect(confirmRows()[0]?.data).toMatchObject({ verdict: 'none', why: 'timeout' })
  })

  it('a caller\'s deadline nearer than the cap counts: under CONFIRM_MIN_MS left of it, no call', async () => {
    // 2026-12-04 review: the cap had room, the caller's own deadline did not; a call would start only to time out.
    confirmSays('NOT_NEEDED: OTHER')
    const r = await withAnswerBy(Date.now() + 1_200, () => confirmGap({ card: THIN, gap: GAP, taskId: TASK, capMs: 5_000 }))
    expect(r).toEqual({ verdict: 'none', votes: [], ms: 0, called: false })
    expect(confirmInputs).toHaveLength(0)
  })

  it('a read past the answer limit: its two votes run on their own cap, outside the caller\'s deadline; a 3 s vote still labels the count and nothing is told', async () => {
    // 2026-12-05 (production, 06:03:54Z): a first read of 5.2 s left the confirm 2.8 s of the write's 8 s cap; it gave no
    // answer in time and the gap was told. Here the first read leaves 0.5 s of the cap and the caller's deadline is past.
    vi.useFakeTimers({ toFake: ['Date'] })
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() })
    let finishRead!: () => void
    const readGate = new Promise<void>((r) => { finishRead = r })
    setAuditReadOverride('whole', async () => { await readGate; vi.setSystemTime(Date.now() + WHOLE_CAP_MS - 500); return `MISSING: ${GAP}` })
    const answers = ['NEEDED: REFERENCE', 'NEEDED: COUNT_MEMBERS']
    let n = 0
    // Each vote takes 3 s of the clock (the step is the call's time, not a sleep).
    confirmSays(async () => { vi.setSystemTime(Date.now() + 3_000); return answers[n++]! })
    const t = answered(`${THIN} Late.`)
    const answer = await withAnswerBy(Date.now() + 6_000, async () => {
      const a = await opCardRead({ taskId: TASK, by: `task:${TASK}`, before: undefined, after: t, door: 'thread_update' })
      // The call has answered; the read goes on inside the same request, whose deadline is past by the time the votes start.
      finishRead()
      await cardFullSettled()
      return a
    })
    expect(answer).toEqual({})
    expect(n).toBe(2)
    expect(confirmRows()[0]?.data).toMatchObject({ verdict: 'needed', label: 'COUNT_MEMBERS', alone: true, called: true, votes: [{ verdict: 'needed', label: 'REFERENCE' }, { verdict: 'needed', label: 'COUNT_MEMBERS' }] })
    expect(rows.find((r) => r.msg === 'card full: read')?.data).toMatchObject({ verdict: 'whole', outOfScope: true, votes: [{ verdict: 'needed', label: 'REFERENCE' }, { verdict: 'needed', label: 'COUNT_MEMBERS' }] })
    expect(rows.some((r) => r.msg === 'card full: no session to tell')).toBe(false)
  }, 10_000)

  it('a vote already running when the call stops waiting is left to finish on the cap it started with, and its answer is used', async () => {
    // 2026-12-05 review: the call answers at ANSWER_READ_MS while the votes run; they are not cut there, nor asked again.
    let finishVotes!: () => void
    const votesGate = new Promise<void>((r) => { finishVotes = r })
    const answers = ['NEEDED: REFERENCE', 'NEEDED: COUNT_MEMBERS']
    let n = 0
    confirmSays(async () => { const i = n++; await votesGate; return answers[i]! })
    const t = answered(`${THIN} Running.`)
    expect(await opCardRead({ taskId: TASK, by: `task:${TASK}`, before: undefined, after: t, door: 'thread_update' })).toEqual({})
    expect(n).toBe(2)
    finishVotes()
    await cardFullSettled()
    expect(n).toBe(2)
    // Started while the call still waited: no `alone`, and the answers of both votes decide (out of scope here).
    expect(confirmRows()[0]?.data).toMatchObject({ verdict: 'needed', label: 'COUNT_MEMBERS', called: true })
    expect(confirmRows()[0]?.data).not.toHaveProperty('alone')
    expect(rows.find((r) => r.msg === 'card full: read')?.data).toMatchObject({ verdict: 'whole', outOfScope: true })
  }, 10_000)

  it('a caller still waiting keeps its deadline: under CONFIRM_MIN_MS left of it, no vote is asked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() })
    // The first read fits the caller's deadline and takes 1 s of it: 0.5 s is left for the votes after the answer's margin.
    setAuditReadOverride('whole', async () => { vi.setSystemTime(Date.now() + 1_000); return `MISSING: ${GAP}` })
    confirmSays('NEEDED: COUNT_MEMBERS')
    const j = await withAnswerBy(Date.now() + 3_000, () => judgeCardWhole({ title: 'Hedge', summary: `${THIN} Waited.` }, TASK, Date.now(), { rules: FULL_ANSWERED_RULES, confirm: true, votes: 2, awaited: () => true, ref: 'th-wait' }))
    expect(j).toMatchObject({ verdict: 'missing', confirm: 'none' })
    expect(confirmInputs).toHaveLength(0)
    expect(confirmRows()[0]?.data).toMatchObject({ verdict: 'none', why: 'no_time', called: false })
    expect(confirmRows()[0]?.data).not.toHaveProperty('alone')
  })

  it('nobody waiting: the own cap ends votes that never answer, and the gap stays told', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() })
    // The first read uses up all but 0.5 s of the write's cap: on that cap the votes would not even start.
    setAuditReadOverride('whole', async () => { vi.setSystemTime(Date.now() + WHOLE_CAP_MS - 500); return `MISSING: ${GAP}` })
    let calls = 0
    setAuditReadOverride('confirm', () => { calls++; return new Promise<string>(() => {}) })
    let done: Awaited<ReturnType<typeof judgeCardWhole>> | undefined
    void judgeCardWhole({ title: 'Hedge', summary: `${THIN} Alone.` }, TASK, Date.now(), { rules: FULL_ANSWERED_RULES, confirm: true, votes: 2, awaited: () => false, ref: 'th-alone' }).then((j) => { done = j })
    await vi.advanceTimersByTimeAsync(CONFIRM_ALONE_MS - 200)
    expect(calls).toBe(2)
    expect(done).toBeUndefined()
    await vi.advanceTimersByTimeAsync(400)
    expect(done).toMatchObject({ verdict: 'missing', confirm: 'none' })
    expect(confirmRows()[0]?.data).toMatchObject({ verdict: 'none', why: 'timeout', alone: true, called: true, votes: [{ verdict: 'none' }, { verdict: 'none' }] })
  })

  it('under CONFIRM_MIN_MS no call is made at all', async () => {
    confirmSays('NOT_NEEDED: x')
    expect(await confirmGap({ card: THIN, gap: GAP, taskId: TASK, capMs: CONFIRM_MIN_MS - 1 })).toEqual({ verdict: 'none', votes: [], ms: 0, called: false })
    expect(confirmInputs).toHaveLength(0)
  })
})

describe('the log row', () => {
  it('one per confirm: ids, the verdict, its label; never the card\'s text, the gap\'s words or the model\'s', async () => {
    confirmSays('Weighing the hedge reviews.\nNOT_NEEDED: COUNT_MEMBERS')
    await confirmGap({ card: THIN, gap: GAP, taskId: TASK, ref: 'th-log' })
    confirmSays('NEEDED: the trim plan reviews')
    await confirmGap({ card: THIN, gap: GAP, taskId: TASK, ref: 'th-log' })
    const got = confirmRows()
    expect(got.map((r) => r.data)).toEqual([
      { taskId: TASK, ref: 'th-log', verdict: 'not_needed', label: 'COUNT_MEMBERS', called: true, ms: expect.any(Number) },
      { taskId: TASK, ref: 'th-log', verdict: 'needed', called: true, ms: expect.any(Number) },
    ])
    const text = JSON.stringify(got)
    for (const words of [THIN, GAP, 'hedge', 'trim plan', 'Weighing']) expect(text).not.toContain(words)
  })

  it('with two votes: one row, the combined verdict and label, and each vote\'s verdict, label and ms; no words', async () => {
    const answers = ['Weighing the hedge reviews.\nNEEDED: REFERENCE', 'The trim plan.\nNEEDED: COUNT_MEMBERS']
    let n = 0
    confirmSays(async () => answers[n++]!)
    await confirmGap({ card: THIN, gap: GAP, taskId: TASK, ref: 'th-log2', votes: 2 })
    expect(confirmRows().map((r) => r.data)).toEqual([{
      taskId: TASK, ref: 'th-log2', verdict: 'needed', label: 'COUNT_MEMBERS', called: true, ms: expect.any(Number),
      votes: [{ verdict: 'needed', label: 'REFERENCE', ms: expect.any(Number) }, { verdict: 'needed', label: 'COUNT_MEMBERS', ms: expect.any(Number) }],
    }])
    const text = JSON.stringify(rows)
    for (const words of [THIN, GAP, 'hedge', 'trim plan', 'Weighing']) expect(text).not.toContain(words)
  })
})

/** The doors of each kind, read from the source: a new door is tested here without a list to update. */
const SRC = path.resolve(__dirname, '../../../src')
const unionOf = (file: string, type: string): string[] => {
  const m = new RegExp(`export type ${type} = ([^;]+);`).exec(readFileSync(path.join(SRC, file), 'utf8'))
  return [...(m?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!)
}
const ANSWERED_DOORS = unionOf('core/org/card-full.ts', 'FullDoor')
const ASK_DOORS = unionOf('core/org/card-whole.ts', 'WholeDoor')

describe('rule K: a COUNT_MEMBERS gap is out of scope on an answered card, every other door keeps it', () => {
  it('the rule itself, one vote: NEEDED with COUNT_MEMBERS only', () => {
    for (const label of GAP_LABELS) for (const verdict of ['needed', 'not_needed', 'none'] as const) {
      expect(outOfScopeOnAnswered([{ verdict, label }]), `${verdict} ${label}`).toBe(verdict === 'needed' && label === 'COUNT_MEMBERS')
      expect(combineVotes([{ verdict, label }]), `${verdict} ${label}`).toEqual(verdict === 'none' ? { verdict } : { verdict, label })
    }
    expect(outOfScopeOnAnswered([{ verdict: 'needed' }])).toBe(false)
    expect(outOfScopeOnAnswered([])).toBe(false)
    expect(combineVotes([])).toEqual({ verdict: 'none' })
  })

  it('the rule over two votes, every pair: a NOT_NEEDED reads whole, else any NEEDED COUNT_MEMBERS is out of scope, else NEEDED is told, no answer at all is told', () => {
    const votes: Array<{ verdict: ConfirmVerdict; label?: (typeof GAP_LABELS)[number] }> = [{ verdict: 'none' }, ...(['needed', 'not_needed'] as const).flatMap((verdict) => GAP_LABELS.map((label) => ({ verdict, label })))]
    for (const a of votes) for (const b of votes) {
      const pair = [a, b]
      const name = `${a.verdict}:${a.label ?? '-'} + ${b.verdict}:${b.label ?? '-'}`
      const nn = pair.some((v) => v.verdict === 'not_needed')
      const needed = pair.some((v) => v.verdict === 'needed')
      expect(combineVotes(pair).verdict, name).toBe(nn ? 'not_needed' : needed ? 'needed' : 'none')
      expect(outOfScopeOnAnswered(pair), name).toBe(!nn && pair.some((v) => v.verdict === 'needed' && v.label === 'COUNT_MEMBERS'))
      // The kept label names the count when a NEEDED vote does, else the first NEEDED vote's.
      if (!nn && needed) expect(combineVotes(pair).label, name).toBe(pair.some((v) => v.verdict === 'needed' && v.label === 'COUNT_MEMBERS') ? 'COUNT_MEMBERS' : pair.find((v) => v.verdict === 'needed')!.label)
      // The order of the votes never matters.
      expect(combineVotes([b, a]).verdict, name).toBe(combineVotes(pair).verdict)
      expect(outOfScopeOnAnswered([b, a]), name).toBe(outOfScopeOnAnswered(pair))
    }
  })

  it('the flip cases of the cases file, through the answered read with its two votes: each pair does what it says, and the row keeps both votes', async () => {
    expect(ANSWERED_VOTES).toBe(2)
    // The table holds every outcome, a flip both ways, and a vote with no answer beside an answered one.
    const pairs = VOTE_FLIP_CASES.flatMap((c) => c.pairs)
    expect(new Set(pairs.map((p) => p.outcome))).toEqual(new Set(['told', 'quiet', 'whole']))
    expect(pairs.some((p) => p.outcome === 'quiet' && p.votes[0] === NO_ANSWER)).toBe(true)
    expect(pairs.filter((p) => p.outcome === 'quiet' && p.votes.some((v) => /REFERENCE|OTHER/.test(v))).length).toBeGreaterThanOrEqual(2)
    for (const c of VOTE_FLIP_CASES) for (const p of c.pairs) {
      clearWholeVerdicts(); clearCardFull(); rows = []
      setAuditReadOverride('whole', async () => `Cannot place: the counted things\nMISSING: ${c.gap}`)
      let n = 0
      setAuditReadOverride('confirm', async () => { const v = p.votes[n++]!; if (v === NO_ANSWER) throw new Error('no model'); return `Weighing it.\n${v}` })
      const t = openThread(emptyThreads('vp'), { title: c.face.title!, text: 'He asked how it went.', from: 'task', state: 'answered', reply: c.face.summary! }, `task:${TASK}`, AT).thread
      const r = await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })
      const name = `${c.name}: ${p.votes.join(' + ')}`
      expect(n, name).toBe(2)
      if (p.outcome === 'told') expect(r, name).toMatchObject({ verdict: 'missing', note: fullNote(t.id, c.gap) })
      else expect(r, name).toEqual({ note: null, verdict: 'whole' })
      const read = rows.find((x) => x.msg === 'card full: read')!.data
      expect(!!read.outOfScope, name).toBe(p.outcome === 'quiet')
      const conf = confirmRows()[0]!.data
      expect((conf.votes as unknown[]).length, name).toBe(2)
      // Ids, verdicts, labels and ms only: never the card's words, the gap's or the model's.
      const text = JSON.stringify([conf, read.votes ?? null, p.outcome === 'told' ? null : read])
      for (const words of [c.face.summary!, c.gap, c.face.title!, 'Weighing']) expect(text, name).not.toContain(words)
    }
  })

  it('the doors are found in the source, and each reaches the confirm through one of two paths', () => {
    expect(ANSWERED_DOORS.sort()).toEqual(['card_line', 'decision_since', 'letter', 'status_line', 'thread_create', 'thread_update'])
    expect(ASK_DOORS.sort()).toEqual(['choice', 'letter', 'report', 'thread'])
    // Every read of a card's whole is one of these: the answered read (rule K applies), the ask read at a door and the
    // owed one in the background (askReadNow: never rule K), the thread audit (today's rules, no confirm).
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [])
    const sites = files(SRC).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/(?<!function )\bjudgeCardWhole\(([^\n]*)/g)].map((m) => `${path.relative(SRC, f)}: ${m[1]!.includes('confirm: true') ? 'confirm' : m[1]!.includes('...(full ?? {})') || m[1]!.includes('...(rules ?? {})') ? 'askReadNow' : 'none'}`))
    expect(sites.sort()).toEqual(['core/org/card-full.ts: confirm', 'core/org/card-owed.ts: askReadNow', 'core/org/card-whole.ts: askReadNow', 'core/org/thread-audit-whole.ts: none'])
    // Rule K is applied in one place, the answered read, and never inside the shared read.
    const uses = files(SRC).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/(?<!function )\boutOfScopeOnAnswered\(/g)].map(() => path.relative(SRC, f)))
    expect(uses).toEqual(['core/org/card-full.ts'])
  })

  it('an answered card, at every answered door: told for every label but COUNT_MEMBERS, which reads whole and counts no telling', async () => {
    for (const door of ANSWERED_DOORS) for (const label of GAP_LABELS) {
      clearWholeVerdicts(); clearCardFull()
      confirmSays(`NEEDED: ${label}`)
      const t = answered(`${THIN} ${door} ${label}.`)
      const r = await readAnswered({ taskId: TASK, before: undefined, after: t, door: door as never })
      if (label === 'COUNT_MEMBERS') expect(r, `${door} ${label}`).toEqual({ note: null, verdict: 'whole' })
      else expect(r, `${door} ${label}`).toMatchObject({ note: fullNote(t.id, GAP), verdict: 'missing', gap: GAP })
    }
    const outRows = rows.filter((r) => r.msg === 'card full: read' && r.data.outOfScope)
    expect(outRows).toHaveLength(ANSWERED_DOORS.length)
    for (const r of outRows) expect(r.data).toMatchObject({ verdict: 'whole', confirm: 'needed', label: 'COUNT_MEMBERS' })
    expect(outRows.every((r) => !('missing' in r.data))).toBe(true)
  })

  it('rule K counts no telling and leaves a gap told before as told (sameGap); the same face is not read again', async () => {
    const by = `task:${TASK}`
    const t = answered(`${THIN} Told first.`)
    confirmSays('NEEDED: REFERENCE')
    expect((await opCardRead({ taskId: TASK, by, before: undefined, after: t, door: 'thread_update' })).card_note).toBe(fullNote(t.id, GAP))
    confirmSays('NEEDED: COUNT_MEMBERS')
    const t2 = { ...t, reply: `${THIN} Out of scope.` }
    expect(await opCardRead({ taskId: TASK, by, before: t, after: t2, door: 'thread_update' })).toEqual({ card_whole: true })
    const calls = wholeCalls
    expect(await readAnswered({ taskId: TASK, before: t, after: t2, door: 'status_line' })).toEqual({ note: null, verdict: 'skipped' })
    expect(wholeCalls).toBe(calls)
    // The out-of-scope read is no whole read: the same gap in new words, next, is still the gap told before.
    confirmSays('NEEDED: REFERENCE')
    expect(await opCardRead({ taskId: TASK, by, before: t2, after: { ...t, reply: `${THIN} Third words.` }, door: 'thread_update' })).toEqual({})
    expect(rows.some((r) => r.msg === 'card full: the same gap told already')).toBe(true)
  })

  it('a rule K read keeps a whole read before it: a gap told earlier that comes back after both is told again', async () => {
    // 2026-12-04 review: the rule K read overwrote the whole mark, so the gap that came back was kept quiet by sameGap.
    const by = `task:${TASK}`
    const t = answered(`${THIN} Gap first.`)
    confirmSays('NEEDED: REFERENCE')
    expect((await opCardRead({ taskId: TASK, by, before: undefined, after: t, door: 'thread_update' })).card_note).toBe(fullNote(t.id, GAP))
    setAuditReadOverride('whole', async () => { wholeCalls++; return 'Cannot place: nothing\nWHOLE' })
    const whole = { ...t, reply: `${THIN} Read whole.` }
    expect(await opCardRead({ taskId: TASK, by, before: t, after: whole, door: 'thread_update' })).toEqual({ card_whole: true })
    setAuditReadOverride('whole', async () => { wholeCalls++; return `Cannot place: the reviews\nMISSING: ${GAP}` })
    confirmSays('NEEDED: COUNT_MEMBERS')
    const counted = { ...t, reply: `${THIN} A count.` }
    expect(await opCardRead({ taskId: TASK, by, before: whole, after: counted, door: 'thread_update' })).toEqual({ card_whole: true })
    confirmSays('NEEDED: REFERENCE')
    expect((await opCardRead({ taskId: TASK, by, before: counted, after: { ...t, reply: `${THIN} The gap is back.` }, door: 'thread_update' })).card_note).toBe(fullNote(t.id, GAP))
  })

  it('a card that asks him, at every ask door: refused for every label, COUNT_MEMBERS included', async () => {
    for (const door of ASK_DOORS) for (const label of GAP_LABELS) {
      clearWholeVerdicts()
      confirmSays(`NEEDED: ${label}`)
      const r = await cardNotWholeRefusal({ ...ASK, summary: `${THIN} ${label}.` }, door as never, TASK, `ref-${door}-${label}`)
      expect(r.refusal, `${door} ${label}`).toMatch(new RegExp(GAP))
    }
  })

  it('a card that asks him asks ONE vote at every ask door and in the owed read: a second vote saying COUNT_MEMBERS never reaches it', async () => {
    // 2026-12-05 review: the ask tests fed one answer to every call and never counted the calls; with two votes there,
    // a card he must decide on would lose its gap to any COUNT_MEMBERS vote. The stub answers REFERENCE, then COUNT_MEMBERS.
    const twoAnswers = () => { let n = 0; confirmSays(async () => (n++ === 0 ? 'NEEDED: REFERENCE' : 'NEEDED: COUNT_MEMBERS')) }
    for (const door of ASK_DOORS) {
      clearWholeVerdicts(); confirmInputs = []
      twoAnswers()
      const r = await cardNotWholeRefusal({ ...ASK, summary: `${THIN} one vote ${door}.` }, door as never, TASK, `ref-one-${door}`)
      expect(confirmInputs, door).toHaveLength(1)
      expect(r.refusal, door).toMatch(new RegExp(GAP))
    }
    clearWholeVerdicts(); confirmInputs = []
    twoAnswers()
    const j = await judgeCardWhole({ ...ASK, summary: `${THIN} owed one vote.` }, TASK, Date.now(), { ...(await askReadNow())!, background: true })
    expect(confirmInputs).toHaveLength(1)
    expect(j).toMatchObject({ verdict: 'missing', confirm: 'needed', label: 'REFERENCE' })
  })

  it('the owed read of a card that asks him, in the background: MISSING for every label', async () => {
    const opts = (await askReadNow())!
    for (const label of GAP_LABELS) {
      clearWholeVerdicts()
      confirmSays(`NEEDED: ${label}`)
      const j = await judgeCardWhole({ ...ASK, summary: `${THIN} owed ${label}.` }, TASK, Date.now(), { ...opts, background: true })
      expect(j, label).toMatchObject({ verdict: 'missing', confirm: 'needed', label })
    }
  })

  it('NOT_NEEDED reads whole at every door whatever its label', async () => {
    for (const label of GAP_LABELS) {
      clearWholeVerdicts(); clearCardFull()
      confirmSays(`NOT_NEEDED: ${label}`)
      expect(await readAnswered({ taskId: TASK, before: undefined, after: answered(`${THIN} nn ${label}.`), door: 'card_line' }), label).toEqual({ note: null, verdict: 'whole' })
      expect((await cardNotWholeRefusal({ ...ASK, summary: `${THIN} nn ${label}.` }, 'thread', TASK, `nn-${label}`)).refusal, label).toBeNull()
    }
  })
})
