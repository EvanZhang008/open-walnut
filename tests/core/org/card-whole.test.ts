/**
 * A card that asks the user carries what it refers to (src/core/org/card-whole.ts; 2026-11-30: a
 * card waiting on him said, in effect, "answering one of the three questions is enough", and the
 * three questions stood only in the thread's opener, which his card does not show). The model is
 * stubbed (the read seam `whole`, thread-audit-call.ts): these tests hold what it reads, how its
 * answer is read, that a gap is told once and never holds the card, and that no answer tells nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cardFaceText, cardKey, clearWholeVerdicts, gapLine, GAP_TOLD_MS, htmlText, judgeCardWhole, readCardAtDoor, readWholeAnswer, threadFace,
  WHOLE_CAP_MS, wholeSig, wholeUnderLock, type CardFace, type WholeDoor,
} from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { THREADS_BY_RUN } from '../../../src/core/experimental.js'
import { log } from '../../../src/logging/index.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'

/** What a door tells of the card; the write itself is never refused by this read. */
const gapOf = async (...a: Parameters<typeof readCardAtDoor>): Promise<string | null> => {
  const r = await readCardAtDoor(...a)
  expect(r.refusal).toBeNull()
  return r.gap ?? null
}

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

/**
 * The experiment threads_card_whole, as each test sets it (on unless a test turns it off). The config
 * a test run reads (THREADS_BY_RUN, as config-manager.ts withRunExperiments marks it): the other parts
 * of Threads keep the rule from before the one set, so only this switch is on.
 */
let switchOn = true
beforeEach(() => { switchOn = true; setExperimentConfigReader(async () => ({ experimental: { threads_card_whole: switchOn, [THREADS_BY_RUN]: true } })) })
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
    expect(await gapOf(face(`The spring planting is ready. Answer one of these and I go on:\n${QUESTIONS}`), 'thread', 't1', 'th-a')).toBeNull()
    expect(reads).toHaveLength(1)
    expect(cardOf(reads[0]!)).toContain('2. Water the seedlings by hand or by drip line?')
  })

  it('"answer one of the three questions" with no questions on the card is told, in words naming them', async () => {
    stubJudge()
    const why = await gapOf(face(POINTING), 'thread', 't1', 'th-a')
    expect(why).toBe(gapLine('thread', 'the three questions'))
    expect(why).toMatch(/^his card shows its title, question, summary and buttons, and read alone it leaves unsaid: the three questions\. Write that in the summary \(reply\)/)
  })

  it('options count as content: the same words with the choices as buttons pass', async () => {
    stubJudge()
    const buttons = [{ label: 'The tulip bed first', recommended: true }, { label: 'Hand watering first' }, { label: 'The compost bin first' }]
    expect(await gapOf(face(POINTING, buttons), 'thread', 't1', 'th-a')).toBeNull()
    expect(cardOf(reads[0]!)).toContain('- [Hand watering first]')
  })

  it('a page named with no path is told; with its path it passes', async () => {
    stubJudge()
    expect(await gapOf(face('Approve the order of the beds as set out in the planting plan page?'), 'letter', 't1', 'th-a')).toMatch(/leaves unsaid: the planting plan page/)
    expect(await gapOf(face('Approve the order of the beds in the planting plan page /home/user/garden/plan.html?'), 'letter', 't1', 'th-a')).toBeNull()
  })

  it('each door names where the content goes; a letter, which cannot be edited, names no fix', () => {
    expect(gapLine('report', 'the list')).toMatch(/the list\. Write that in ask_more/)
    expect(gapLine('choice', 'the list')).toMatch(/Write that in the choice's title or its options/)
    expect(gapLine('letter', 'the list')).toMatch(/leaves unsaid: the list\.$/)
  })

  it('a timeout, a failing model, an unreadable answer or no model tells nothing', async () => {
    vi.useFakeTimers()
    setAuditReadOverride('whole', () => new Promise<string>(() => {}))
    const pending = gapOf(face(POINTING), 'thread', 't1', 'th-a')
    await vi.advanceTimersByTimeAsync(WHOLE_CAP_MS + 50)
    expect(await pending).toBeNull()
    vi.useRealTimers()
    setAuditReadOverride('whole', async () => { throw new Error('model down') })
    expect(await gapOf(face(POINTING), 'thread', 't1', 'th-a')).toBeNull()
    setAuditReadOverride('whole', async () => 'It looks fine to me.')
    expect(await gapOf(face(POINTING), 'thread', 't1', 'th-a')).toBeNull()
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
})

describe('what is kept, and what is read again', () => {
  it('a card read WHOLE is kept by its signature: the same card asks no second call', async () => {
    stubJudge()
    const f = face(`Pick one:\n${QUESTIONS}`)
    expect(await gapOf(f, 'thread', 't1', 'th-a')).toBeNull()
    expect(await gapOf({ ...f }, 'report', 't1', 'th-a')).toBeNull()
    expect(reads).toHaveLength(1)
    expect(wholeSig(f)).toBe(wholeSig({ ...f }))
  })

  // 2026-11-30: a lead's card was refused seven times running, every time wrongly, and the decision did
  // not reach the user. Every door, read from the source so a new one is held too: the write goes as
  // given, and its author is told once.
  it('a card is told its gap once, whatever its words after, and never held, at every door', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('../../../src/core/org/card-whole.ts', import.meta.url), 'utf8')
    const doors = [.../export type WholeDoor = ([^;]+);/.exec(source)![1]!.matchAll(/'([a-z]+)'/g)].map((m) => m[1] as WholeDoor)
    expect(doors.length).toBeGreaterThanOrEqual(4)
    setAuditReadOverride('whole', async (input) => { reads.push(input); return `MISSING: something else each time ${reads.length}` })
    for (const door of doors) {
      reads = []
      const answers: Array<string | null> = []
      for (let i = 0; i < 4; i++) answers.push(await gapOf(face(`${POINTING} Wording ${i}.`), door, 't1', `card-of-${door}`))
      expect(answers.map(Boolean), door).toEqual([true, false, false, false])
      // Once told, no write of that card waits on a read again.
      expect(reads, door).toHaveLength(1)
    }
  })

  it('the mark kept with the card says what the read came to; a card told is read again after GAP_TOLD_MS', async () => {
    stubJudge()
    const read = (s: string) => readCardAtDoor(face(s), 'thread', 't1', 'th-a')
    expect((await read(POINTING)).mark).toMatchObject({ verdict: 'missing', missing: 'the three questions', told: true })
    expect((await read(`${POINTING} Two.`)).mark).toMatchObject({ verdict: 'through' })
    const realNow = Date.now.bind(Date)
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + GAP_TOLD_MS + 1_000)
    try { expect((await read(`${POINTING} Three.`)).gap).toMatch(/the three questions/) } finally { clock.mockRestore() }
    expect((await readCardAtDoor(face(`Pick one:\n${QUESTIONS}`), 'thread', 't1', 'th-b')).mark).toMatchObject({ verdict: 'whole' })
  })

  it('a gap is logged with what was missing', async () => {
    stubJudge()
    const info = vi.spyOn(log.task, 'info')
    await gapOf(face(POINTING), 'report', 't1', 't1')
    const row = info.mock.calls.find((c) => c[0] === 'card whole: judged')
    expect(row?.[1]).toMatchObject({ taskId: 't1', ref: 't1', door: 'report', verdict: 'missing', missing: 'the three questions' })
    expect(cardKey('report', 't1')).toBe('report:t1')
  })

  it('a read under way is shared: two callers of one card make one call', async () => {
    let answer: (s: string) => void = () => {}
    let calls = 0
    setAuditReadOverride('whole', () => { calls++; return new Promise<string>((r) => { answer = r }) })
    const f = face(POINTING)
    const a = gapOf(f, 'thread', 't1', 'th-a')
    const b = gapOf(f, 'thread', 't1', 'th-a')
    await vi.waitFor(() => expect(calls).toBe(1))
    answer('MISSING: the three questions')
    expect(await a).toMatch(/the three questions/)
    expect(await b).toMatch(/the three questions/)
    expect(calls).toBe(1)
  })

  it('the experiment off: no door reads a card, no call is made', async () => {
    stubJudge()
    switchOn = false
    expect(await gapOf(face(POINTING), 'thread', 't1', 'th-a')).toBeNull()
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

