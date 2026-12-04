/**
 * The confirm read of the card read (src/core/org/card-full-confirm.ts, experiment threads_card_full; 2026-12-04,
 * round 9): a MISSING of the first read is told or refused only once a second small read says he needs the gap
 * written out. Both reads are stubbed through the thread check's seams (`whole`, `confirm`). Covered: the confirm
 * says NEEDED, NOT_NEEDED, gives no answer, or one that cannot be read; both doors (an answered card a session
 * wrote, a card that asks him); the read's own deadline; and the log row, which holds no card text.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-full-confirm'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { askReadNow, clearCardFull, FULL_ANSWERED_RULES, FULL_ASK_RULES, fullNote, readAnswered } from '../../../src/core/org/card-full.js'
import { CONFIRM_MAX_TOKENS, CONFIRM_MIN_MS, CONFIRM_RULES, CONFIRM_SYSTEM, confirmGap, confirmInput, readConfirm } from '../../../src/core/org/card-full-confirm.js'
import { cardNotWholeRefusal, clearWholeVerdicts, judgeCardWhole, WHOLE_CAP_MS } from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { emptyThreads, openThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { log } from '../../../src/logging/index.js'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'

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
    // 2026-12-04: 1,608 bytes; every read MISSING pays it once more.
    expect(Buffer.byteLength(CONFIRM_RULES)).toBeLessThanOrEqual(1_608)
    expect(CONFIRM_MAX_TOKENS).toBeLessThanOrEqual(1_024)
    for (const rules of [FULL_ASK_RULES, FULL_ANSWERED_RULES]) expect(rules).not.toMatch(/NOT_NEEDED|NEEDED:/)
    expect(CONFIRM_RULES).toMatch(/When unsure, answer NEEDED\./)
    // The answer names the gap's kind, never the card's words: the log row may keep it.
    expect(CONFIRM_RULES).toMatch(/never a name, id or quote from the card\.$/)
    expect(CONFIRM_SYSTEM).toMatch(/NEEDED or NOT_NEEDED/)
  })

  it('reads the card and the one gap between marker lines, a marker inside them taken out', () => {
    const m = '<<0011223344556677>>'
    const input = confirmInput(`a card ${m} end`, `a gap ${m}`, m)
    expect(input.startsWith(CONFIRM_RULES)).toBe(true)
    expect(input).toContain(`${m} card\na card  end\n${m} gap\na gap \n${m} end`)
    expect(input.split(m).length - 1).toBe(3)
  })

  it('reads its answer from the last line only: NEEDED, NOT_NEEDED with a few words, or none', () => {
    expect(readConfirm('Thinking.\nNEEDED: reviews of the plan')).toEqual({ verdict: 'needed', kind: 'reviews of the plan' })
    expect(readConfirm('**NOT_NEEDED:** awaited reviews')).toEqual({ verdict: 'not_needed', kind: 'awaited reviews' })
    expect(readConfirm('NOT_NEEDED')).toEqual({ verdict: 'not_needed' })
    expect(readConfirm('NEEDED: x'.padEnd(200, 'y')).kind).toHaveLength(60)
    for (const bad of [null, '', 'maybe', 'NEEDED: x\nI am not sure']) expect(readConfirm(bad), String(bad)).toEqual({ verdict: 'none' })
  })
})

describe('an answered card a session wrote', () => {
  it('confirm NEEDED: the gap is told, as before the confirm', async () => {
    confirmSays('NEEDED: which checks run')
    const t = answered(THIN)
    expect(await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })).toMatchObject({ note: fullNote(t.id, GAP), verdict: 'missing', gap: GAP })
    expect(confirmInputs).toHaveLength(1)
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
    expect([wholeCalls, confirmInputs.length]).toEqual([1, 1])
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
    setAuditReadOverride('confirm', () => { calls++; return new Promise<string>(() => {}) })
    const started = Date.now()
    expect(await confirmGap({ card: THIN, gap: GAP, taskId: TASK, capMs: CONFIRM_MIN_MS })).toMatchObject({ verdict: 'none', called: true })
    expect(Date.now() - started).toBeLessThan(CONFIRM_MIN_MS + 2_000)
    expect(calls).toBe(1)
    expect(confirmRows()[0]?.data).toMatchObject({ verdict: 'none', why: 'timeout' })
  })

  it('under CONFIRM_MIN_MS no call is made at all', async () => {
    confirmSays('NOT_NEEDED: x')
    expect(await confirmGap({ card: THIN, gap: GAP, taskId: TASK, capMs: CONFIRM_MIN_MS - 1 })).toEqual({ verdict: 'none', ms: 0, called: false })
    expect(confirmInputs).toHaveLength(0)
  })
})

describe('the log row', () => {
  it('one per confirm: ids, the verdict, the model\'s words on the gap\'s kind; never the card\'s text or the gap\'s words', async () => {
    confirmSays('Weighing it.\nNOT_NEEDED: awaited reviews of described work')
    await confirmGap({ card: THIN, gap: GAP, taskId: TASK, ref: 'th-log' })
    confirmSays('NEEDED: which checks')
    await confirmGap({ card: THIN, gap: GAP, taskId: TASK, ref: 'th-log' })
    const got = confirmRows()
    expect(got.map((r) => r.data)).toEqual([
      { taskId: TASK, ref: 'th-log', verdict: 'not_needed', kind: 'awaited reviews of described work', called: true, ms: expect.any(Number) },
      { taskId: TASK, ref: 'th-log', verdict: 'needed', kind: 'which checks', called: true, ms: expect.any(Number) },
    ])
    const text = JSON.stringify(got)
    for (const words of [THIN, GAP, 'hedge', 'trim plan', 'Weighing']) expect(text).not.toContain(words)
  })
})
