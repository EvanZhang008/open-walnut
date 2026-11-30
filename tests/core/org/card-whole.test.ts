/**
 * A card that asks the user carries what it refers to (src/core/org/card-whole.ts; 2026-11-30: a
 * card waiting on him said, in effect, "answering one of the three questions is enough", and the
 * three questions stood only in the thread's opener, which his card does not show). The model is
 * stubbed (the thread check's read seam `whole`): these tests hold what it reads, how its answer is
 * read, the refusal's words, and that no answer lets the card go. The thread check's read of cards
 * already up (thread-audit-whole.ts) is held here too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cardFaceText, cardKey, cardNotWholeRefusal, clearWholeVerdicts, htmlText, judgeCardWhole, LET_THROUGH_AFTER, notWholeRefusal, readWholeAnswer, REFUSED_ROW_MS, threadFace,
  WHOLE_CAP_MS, wholeSig, wholeUnderLock, type CardFace, type WholeDoor,
} from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { log } from '../../../src/logging/index.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { wholeFindings, WHOLE_PER_PASS } from '../../../src/core/org/thread-audit-whole.js'
import { findingLine, AUDIT_KINDS } from '../../../src/core/org/thread-audit-rules.js'
import { mayWake } from '../../../src/core/org/thread-audit-tell.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const QUESTIONS = '1. Which bed gets the new tulip bulbs?\n2. Water the seedlings by hand or by drip line?\n3. Keep the old compost bin or replace it?'
const POINTING = 'The spring planting is ready to start. Answering one of the three questions is enough for me to go on; I recommend starting with the first.'

/** The card part of what the model reads (between the marker lines). */
const cardOf = (input: string): string => /<<[0-9a-f]+>> card\n([\s\S]*)\n<<[0-9a-f]+>> end/.exec(input)?.[1] ?? ''

/** The model's stand-in: MISSING when the card names the three questions, or a page, it does not carry. */
let reads: string[] = []
function stubJudge(): void {
  setAuditReadOverride('whole', async (input) => {
    reads.push(input)
    const card = cardOf(input)
    if (/three questions/.test(card) && !/^1\. /m.test(card) && !/^- \[/m.test(card)) return 'MISSING: the three questions'
    if (/planting plan page/.test(card) && !/\/[\w.-]+\//.test(card)) return 'MISSING: the planting plan page'
    return 'WHOLE'
  })
}

/** The experiment threads_card_whole, as each test sets it (on unless a test turns it off). */
let switchOn = true
beforeEach(() => { switchOn = true; setExperimentConfigReader(async () => ({ experimental: { threads_card_whole: switchOn } })) })
afterEach(() => { setAuditReadOverride('whole', null); clearWholeVerdicts(); reads = []; vi.useRealTimers(); vi.restoreAllMocks() })

const face = (summary: string, buttons: CardFace['buttons'] = []): CardFace => ({ title: 'Spring planting in the garden', question: 'Which part of the spring planting should I start with?', summary, buttons })

describe('what the model reads', () => {
  it('exactly the card: title, question, summary, buttons with their lines; never the opener when a summary stands', () => {
    const t = threadFace({ title: 'Spring planting', ask: 'Start which part?', reply: POINTING, opener: { text: `The trigger said:\n${QUESTIONS}` }, options: [{ id: 'a', label: 'Start with the tulip bed', detail: 'Bulbs go in this week' }] })
    const text = cardFaceText(t)
    expect(text).toBe(`Title: Spring planting\nQuestion: Start which part?\nSummary:\n${POINTING}\nButtons:\n- [Start with the tulip bed] Bulbs go in this week`)
    expect(text).not.toContain('tulip bulbs?')
    // With no summary the card shows the first line of the first post, and only that.
    expect(cardFaceText(threadFace({ title: 'Spring planting', opener: { text: `Pick one of these:\n${QUESTIONS}` } }))).toBe('Title: Spring planting\nSummary:\nPick one of these:')
  })

  it('a letter body in HTML is read as its text', () => {
    expect(htmlText('<p>Two beds are dug.</p><ul><li>Tulips</li><li>Roses</li></ul>').replace(/\s+/g, ' ').trim()).toBe('Two beds are dug. Tulips Roses')
  })
})

describe('the verdict', () => {
  it('a card that carries what it refers to passes', async () => {
    stubJudge()
    expect(await cardNotWholeRefusal(face(`The spring planting is ready. Answer one of these and I go on:\n${QUESTIONS}`), 'thread', 't1', 'th-a')).toBeNull()
    expect(reads).toHaveLength(1)
    expect(cardOf(reads[0]!)).toContain('2. Water the seedlings by hand or by drip line?')
  })

  it('"answer one of the three questions" with no questions on the card is refused, in words naming them', async () => {
    stubJudge()
    const why = await cardNotWholeRefusal(face(POINTING), 'thread', 't1', 'th-a')
    expect(why).toMatch(/^Not handed to the user: the card refers to the three questions, which is not written on it\./)
    expect(why).toContain('the opener, your chat and other cards are not on it')
    expect(why).toContain('Write that content into the summary (reply), each item on its own line')
  })

  it('options count as content: the same words with the choices as buttons pass', async () => {
    stubJudge()
    const buttons = [{ label: 'The tulip bed first', recommended: true }, { label: 'Hand watering first' }, { label: 'The compost bin first' }]
    expect(await cardNotWholeRefusal(face(POINTING, buttons), 'thread', 't1', 'th-a')).toBeNull()
    expect(cardOf(reads[0]!)).toContain('- [Hand watering first]')
  })

  it('a page named with no path is refused; with its path it passes', async () => {
    stubJudge()
    expect(await cardNotWholeRefusal(face('Approve the order of the beds as set out in the planting plan page?'), 'letter', 't1', 'th-a')).toMatch(/^Not sent to the user: the card refers to the planting plan page/)
    expect(await cardNotWholeRefusal(face('Approve the order of the beds in the planting plan page /home/user/garden/plan.html?'), 'letter', 't1', 'th-a')).toBeNull()
  })

  it('each door names where the content goes', () => {
    expect(notWholeRefusal('report', 'the list')).toMatch(/^Not put on the user: .*into ask_more/)
    expect(notWholeRefusal('choice', 'the list')).toMatch(/^Not added: .*into the choice's title or its options/)
    expect(notWholeRefusal('letter', 'the list')).toMatch(/into the letter's body/)
  })

  it('a timeout, a failing model, an unreadable answer or no model pass the write', async () => {
    vi.useFakeTimers()
    setAuditReadOverride('whole', () => new Promise<string>(() => {}))
    const pending = cardNotWholeRefusal(face(POINTING), 'thread', 't1', 'th-a')
    await vi.advanceTimersByTimeAsync(WHOLE_CAP_MS + 50)
    expect(await pending).toBeNull()
    vi.useRealTimers()
    setAuditReadOverride('whole', async () => { throw new Error('model down') })
    expect(await cardNotWholeRefusal(face(POINTING), 'thread', 't1', 'th-a')).toBeNull()
    setAuditReadOverride('whole', async () => 'It looks fine to me.')
    expect(await cardNotWholeRefusal(face(POINTING), 'thread', 't1', 'th-a')).toBeNull()
    // No seam under a vitest run: background AI is off, no call is made.
    setAuditReadOverride('whole', null)
    expect(await judgeCardWhole(face(POINTING), 't1')).toMatchObject({ verdict: 'unknown', called: false })
  })

  it('the answer is read strictly', () => {
    expect(readWholeAnswer('WHOLE')).toEqual({ whole: true })
    expect(readWholeAnswer('**MISSING:** the three questions')).toEqual({ whole: false, missing: 'the three questions' })
    expect(readWholeAnswer('missing: the list of beds')).toEqual({ whole: false, missing: 'the list of beds' })
    // The answer the rule asks for: what he picks from, then the verdict.
    expect(readWholeAnswer('He picks from: "Which bed gets the bulbs?"\nWHOLE')).toEqual({ whole: true })
    expect(readWholeAnswer('He picks from: not written: the three questions\nLine 2: MISSING: the three questions')).toEqual({ whole: false, missing: 'the three questions' })
    for (const a of ['', 'PASS', 'MISSING:', 'It is whole', 'WHOLE\nbut maybe not', 'a\nb\nc\nWHOLE']) expect(readWholeAnswer(a), a).toBeNull()
  })

  it('the refusal says which refusal in a row it is and when the card goes as written', () => {
    expect(notWholeRefusal('thread', 'the list', 1)).toMatch(/This is refusal 1 of 2 for this card: after refusal 2 its next hand-in goes as written, reworded or not\.$/)
    expect(notWholeRefusal('thread', 'the list', LET_THROUGH_AFTER)).toMatch(/This is refusal 2 of 2 for this card: its next hand-in goes as written, reworded or not\.$/)
    // What a writer most often trips on: a page named by its path is on the card.
    expect(notWholeRefusal('report', 'the plan')).toMatch(/A file or page named by its absolute path or link is on the card\./)
  })
})

describe('what is kept, and what is read again', () => {
  it('a card read WHOLE is kept by its signature: the same card asks no second call', async () => {
    stubJudge()
    const f = face(`Pick one:\n${QUESTIONS}`)
    expect(await cardNotWholeRefusal(f, 'thread', 't1', 'th-a')).toBeNull()
    expect(await cardNotWholeRefusal({ ...f }, 'report', 't1', 'th-a')).toBeNull()
    expect(reads).toHaveLength(1)
    expect(wholeSig(f)).toBe(wholeSig({ ...f }))
  })

  it('a MISSING is never kept: the same card is read again, and goes as written on its third hand-in, logged', async () => {
    stubJudge()
    const info = vi.spyOn(log.task, 'info')
    const f = face(POINTING)
    for (let i = 0; i < LET_THROUGH_AFTER; i++) expect(await cardNotWholeRefusal(f, 'thread', 't1', 'th-a')).toMatch(/the three questions/)
    expect(reads).toHaveLength(LET_THROUGH_AFTER)
    expect(await cardNotWholeRefusal(f, 'thread', 't1', 'th-a')).toBeNull()
    // No call for the let-through: one row naming the card and the reasons.
    expect(reads).toHaveLength(LET_THROUGH_AFTER)
    const rows = info.mock.calls.filter((c) => c[0] === 'card whole: let through after refusals')
    expect(rows).toHaveLength(1)
    expect(rows[0]![1]).toMatchObject({ taskId: 't1', ref: 'th-a', door: 'thread', refusals: LET_THROUGH_AFTER, reasons: ['the three questions', 'the three questions'] })
    // The refusals are the card's, not its wording's: reworded, it goes as written too, with no call.
    expect(await cardNotWholeRefusal(face(`${POINTING} Thanks.`), 'thread', 't1', 'th-a')).toBeNull()
    expect(reads).toHaveLength(LET_THROUGH_AFTER)
    // Another card is read and refused on its own count.
    expect(await cardNotWholeRefusal(face(POINTING), 'thread', 't1', 'th-b')).toMatch(/This is refusal 1 of 2/)
  })

  // 2026-11-30: a lead's card was refused seven times running. It reworded the card after each
  // refusal, as the refusal told it to, so a count kept per wording never reached two, and the
  // decision did not reach the user. Every door: a card is refused at most LET_THROUGH_AFTER times
  // in a row whatever its words. The doors are read from the source, so a new one is held too.
  it('a card reworded after every refusal is refused at most twice in a row, at every door', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('../../../src/core/org/card-whole.ts', import.meta.url), 'utf8')
    const doors = [.../export type WholeDoor = ([^;]+);/.exec(source)![1]!.matchAll(/'([a-z]+)'/g)].map((m) => m[1] as WholeDoor)
    expect(doors.length).toBeGreaterThanOrEqual(4)
    setAuditReadOverride('whole', async (input) => { reads.push(input); return `MISSING: something else each time ${reads.length}` })
    for (const door of doors) {
      reads = []
      const answers: Array<string | null> = []
      for (let i = 0; i < 7; i++) answers.push(await cardNotWholeRefusal(face(`${POINTING} Wording ${i}.`), door, 't1', `card-of-${door}`))
      expect(answers.filter(Boolean), door).toHaveLength(LET_THROUGH_AFTER)
      expect(answers.slice(LET_THROUGH_AFTER).every((a) => a === null), door).toBe(true)
      expect(answers[0], door).toMatch(/This is refusal 1 of 2/)
      expect(answers[1], door).toMatch(/This is refusal 2 of 2/)
      // No model call once it goes as written.
      expect(reads, door).toHaveLength(LET_THROUGH_AFTER)
    }
  })

  it('hand-ins of one card read at the same time never make a third refusal in a row', async () => {
    const answers: Array<(s: string) => void> = []
    setAuditReadOverride('whole', () => new Promise<string>((r) => { answers.push(r) }))
    expect(await (async () => { const first = cardNotWholeRefusal(face(`${POINTING} One.`), 'thread', 't1', 'th-a'); await vi.waitFor(() => expect(answers).toHaveLength(1)); answers[0]!('MISSING: the three questions'); return first })()).toMatch(/refusal 1 of 2/)
    // Two more, with other words each, both under way before either answers.
    const second = cardNotWholeRefusal(face(`${POINTING} Two.`), 'thread', 't1', 'th-a')
    const third = cardNotWholeRefusal(face(`${POINTING} Three.`), 'thread', 't1', 'th-a')
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    answers[1]!('MISSING: the three questions')
    answers[2]!('MISSING: the three questions')
    expect(await second).toMatch(/refusal 2 of 2/)
    expect(await third).toBeNull()
  })

  it('a hand-in read WHOLE ends the row, and a row is over after REFUSED_ROW_MS', async () => {
    let verdict = 'MISSING: the three questions'
    setAuditReadOverride('whole', async (input) => { reads.push(input); return verdict })
    expect(await cardNotWholeRefusal(face(`${POINTING} One.`), 'thread', 't1', 'th-a')).toMatch(/refusal 1 of 2/)
    verdict = 'WHOLE'
    expect(await cardNotWholeRefusal(face(`Pick one:\n${QUESTIONS}`), 'thread', 't1', 'th-a')).toBeNull()
    verdict = 'MISSING: the three questions'
    // The row began again: this is refusal 1, not 2.
    expect(await cardNotWholeRefusal(face(`${POINTING} Two.`), 'thread', 't1', 'th-a')).toMatch(/refusal 1 of 2/)
    expect(await cardNotWholeRefusal(face(`${POINTING} Three.`), 'thread', 't1', 'th-a')).toMatch(/refusal 2 of 2/)
    expect(await cardNotWholeRefusal(face(`${POINTING} Four.`), 'thread', 't1', 'th-a')).toBeNull()
    // Half an hour after its last refusal the card is read again.
    const realNow = Date.now.bind(Date)
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + REFUSED_ROW_MS + 1_000)
    try {
      expect(await cardNotWholeRefusal(face(`${POINTING} Five.`), 'thread', 't1', 'th-a')).toMatch(/refusal 1 of 2/)
    } finally { clock.mockRestore() }
  })

  it('a refusal is logged with what was missing and its place in the row', async () => {
    stubJudge()
    const info = vi.spyOn(log.task, 'info')
    await cardNotWholeRefusal(face(POINTING), 'report', 't1', 't1')
    const row = info.mock.calls.find((c) => c[0] === 'card whole: judged')
    expect(row?.[1]).toMatchObject({ taskId: 't1', ref: 't1', door: 'report', verdict: 'missing', missing: 'the three questions', refusals: 1 })
    expect(cardKey('report', 't1')).toBe('report:t1')
  })

  it('a read under way is shared: two callers of one card make one call', async () => {
    let answer: (s: string) => void = () => {}
    let calls = 0
    setAuditReadOverride('whole', () => { calls++; return new Promise<string>((r) => { answer = r }) })
    const f = face(POINTING)
    const a = cardNotWholeRefusal(f, 'thread', 't1', 'th-a')
    const b = cardNotWholeRefusal(f, 'thread', 't1', 'th-a')
    await vi.waitFor(() => expect(calls).toBe(1))
    answer('MISSING: the three questions')
    expect(await a).toMatch(/the three questions/)
    expect(await b).toMatch(/the three questions/)
    expect(calls).toBe(1)
    // The shared read counts once toward the let-through: one more refusal, then it goes.
    setAuditReadOverride('whole', async () => { calls++; return 'MISSING: the three questions' })
    expect(await cardNotWholeRefusal(f, 'thread', 't1', 'th-a')).not.toBeNull()
    expect(await cardNotWholeRefusal(f, 'thread', 't1', 'th-a')).toBeNull()
    expect(calls).toBe(2)
  })

  it('the experiment off: no door reads a card, no call is made', async () => {
    stubJudge()
    switchOn = false
    expect(await cardNotWholeRefusal(face(POINTING), 'thread', 't1', 'th-a')).toBeNull()
    expect(reads).toHaveLength(0)
    const r = await wholeFindings([{ id: 'th-a', title: 'Garden', state: 'needs', reply: POINTING, createdAt: '2026-11-30T08:00:00.000Z', updatedAt: '2026-11-30T08:00:00.000Z', messages: [] } as OrgThread], 'lead-1', undefined, Date.now())
    expect(r).toMatchObject({ findings: [], calls: 0 })
    expect(reads).toHaveLength(0)
  })

  it('under the lock no model is asked: a card changed since its read goes as written, logged', () => {
    const info = vi.spyOn(log.task, 'info')
    const f = face(POINTING)
    wholeUnderLock(f, wholeSig(f), 't1', 'th-a')
    expect(info).not.toHaveBeenCalled()
    wholeUnderLock(face(`${POINTING} Changed.`), wholeSig(f), 't1', 'th-a')
    expect(info).toHaveBeenCalledWith('card whole: changed under the lock, let through', { taskId: 't1', ref: 'th-a' })
  })
})

describe('the thread check reads the cards already up', () => {
  const at = '2026-11-30T08:00:00.000Z'
  const now = Date.parse(at) + 60_000
  const card = (id: string, reply: string, extra: Partial<OrgThread> = {}): OrgThread => ({ id, title: `Garden card ${id}`, state: 'needs', reply, createdAt: at, updatedAt: at, messages: [], ...extra } as OrgThread)

  it('finds a card waiting on him that refers to what it does not show; keeps the verdict by signature', async () => {
    stubJudge()
    const own = [card('th-a', POINTING), card('th-b', `Pick one:\n${QUESTIONS}`), card('th-c', POINTING, { state: 'answered' }), card('th-d', POINTING, { reportAsk: { id: 'x' } as never })]
    const first = await wholeFindings(own, 'lead-1', undefined, now)
    expect(first.calls).toBe(2)
    expect(first.findings.map((f) => [f.kind, f.key, f.why])).toEqual([['offcard', 'offcard:th-a', 'the three questions']])
    expect(Object.keys(first.marks).sort()).toEqual(['th-a', 'th-b'])
    // The next pass, with the marks kept: no call, the same finding.
    clearWholeVerdicts()
    const again = await wholeFindings(own, 'lead-1', first.marks, now + 60_000)
    expect(again.calls).toBe(0)
    expect(again.findings.map((f) => f.key)).toEqual(['offcard:th-a'])
    // Rewritten whole: judged again, and no finding.
    const fixed = await wholeFindings([card('th-a', `Answer one of these:\n${QUESTIONS}`)], 'lead-1', first.marks, now + 120_000)
    expect(fixed.calls).toBe(1)
    expect(fixed.findings).toEqual([])
  })

  it('at most WHOLE_PER_PASS calls; a card left unjudged keeps a finding told on it standing', async () => {
    stubJudge()
    const own = Array.from({ length: WHOLE_PER_PASS + 2 }, (_, i) => card(`th-${i}`, `${POINTING} (${i})`))
    const r = await wholeFindings(own, 'lead-1', undefined, now)
    expect(r.calls).toBe(WHOLE_PER_PASS)
    expect([...r.unjudged].sort()).toEqual([`offcard:th-${WHOLE_PER_PASS}`, `offcard:th-${WHOLE_PER_PASS + 1}`])
    // No model: nothing found, nothing called fixed.
    setAuditReadOverride('whole', async () => { throw new Error('down') })
    clearWholeVerdicts()
    const none = await wholeFindings([card('th-z', POINTING)], 'lead-1', undefined, now)
    expect(none.findings).toEqual([])
    expect([...none.unjudged]).toEqual(['offcard:th-z'])
  })

  it('its finding names the call that rewrites the card, and wakes the node', () => {
    expect(AUDIT_KINDS).toContain('offcard')
    const f = { kind: 'offcard' as const, key: 'offcard:th-a', thread: { id: 'th-a', title: 'Spring planting', state: 'needs', taskId: 'lead-1' }, why: 'the three questions' }
    const line = findingLine(f, false)
    expect(line).toMatch(/^- offcard: th-a "Spring planting": it refers to the three questions, which his card does not show/)
    expect(line).toContain('never the opener, your chat or other cards')
    expect(line).toContain('thread_update {"id":"th-a","reply":"..."}')
    expect(mayWake([f], new Date().toISOString(), Date.now())).toBe(true)
  })
})
