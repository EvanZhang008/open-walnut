/**
 * The words read of a card handed to the user as his own decision (experiment needs_his_kinds_only,
 * src/core/org/card-kind-read.ts): beside the gap read at every door that names a kind of his (card-whole.ts
 * readCardAtDoor). A step that sends words in his name carries those words, or the write is refused. The reads are
 * stubbed through the thread check's seams (`whole`, `words`). Invented cards: tests/helpers/card-kind-cases.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-kind-read'))

import '../../../src/core/config-manager.js'
import { clearWholeVerdicts, readCardAtDoor, type CardFace } from '../../../src/core/org/card-whole.js'
import { LET_THROUGH_AFTER, MEASURED_RULES_SHA, REFUSED_ROW_MS, WORDS_RULES, readWordsAnswer } from '../../../src/core/org/card-kind-read.js'
import { USER_KINDS } from '../../../src/core/org/user-kind.js'
import { createHash } from 'node:crypto'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js'
import { log } from '../../../src/logging/index.js'
import { KIND_CASES } from '../../helpers/card-kind-cases.js'

const TASK = 'garden-task'
const FACE: CardFace = {
  title: 'Tell the club the beds are ready?', question: 'Tell the club the beds are ready?',
  summary: 'The beds are dug. If you say yes, the reply goes to the club in your name.',
  buttons: [{ label: 'Send it (recommended)' }, { label: 'Leave it' }],
}
const CLAIM = { kind: 'outward' }
const WHOLE = 'He picks from: "Send it", "Leave it"\nWHOLE'
const NOT_WRITTEN = 'MISSING: TEXT, LINK - only three points of the reply'

let wordsOn = true
let inputs: Record<string, string[]> = {}
let rows: Array<{ msg: string; data: Record<string, unknown> }> = []
function reads(words: string, whole = WHOLE): void {
  for (const [read, answer] of [['whole', whole], ['words', words]] as const) {
    setAuditReadOverride(read, async (input) => { (inputs[read] ??= []).push(input); return answer })
  }
}
const refusalOf = async (face: CardFace, ref: string, door: 'thread' | 'letter' | 'report' = 'thread') =>
  (await readCardAtDoor(face, door, `${TASK}-${part}`, ref, { claim: CLAIM })).refusal
const worded = (n: string): CardFace => ({ ...FACE, summary: `${FACE.summary} (${n})` })
const unmarked = (input: string) => input.replace(/<<[0-9a-f]{16}>>/g, '<<marker>>')
let part = 0
/** The card's key is its own in each part of a test: a refusal counted in one part is none in the next. */
const forget = () => { clearWholeVerdicts(); part += 1 }

beforeEach(() => {
  wordsOn = true
  setExperimentConfigReader(async () => ({ experimental: { threads_card_whole: true, needs_his_kinds_only: wordsOn } }))
  inputs = {}; rows = []
  vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { rows.push({ msg, data: data ?? {} }) }) as never)
})
afterEach(() => {
  for (const r of ['whole', 'words'] as const) setAuditReadOverride(r, null)
  forget(); vi.restoreAllMocks()
})

describe('the rule, the switch and the invented set', () => {
  it('the experiment is registered, off by default, with its own switch and a short summary', () => {
    const e = EXPERIMENTAL_FEATURES.find((x) => x.id === 'needs_his_kinds_only')!
    expect(e).toMatchObject({ default: false, ownSwitchOnly: true })
    expect(e.summary!.length).toBeLessThanOrEqual(120)
  })

  it('the invented set has every verdict and every kind of his', () => {
    for (const w of ['NO_WORDS', 'WRITTEN', 'MISSING_TEXT', 'MISSING_LINK'] as const) expect(KIND_CASES.some((c) => c.words === w), w).toBe(true)
    expect(new Set(KIND_CASES.map((c) => c.name)).size).toBe(KIND_CASES.length)
    for (const kind of USER_KINDS) expect(KIND_CASES.some((c) => c.claim.kind === kind), kind).toBe(true)
  })

  it('the prompt is the one measured: a change to it is measured again on the fast model, and its numbers written', () => {
    // docs/reference/user-status.md holds the numbers; the replay is the invented set and a private one.
    expect(createHash('sha256').update(WORDS_RULES).digest('hex').slice(0, 16)).toBe(MEASURED_RULES_SHA)
  })

  it('the answers are read strictly', () => {
    expect(readWordsAnswer('NO_WORDS')).toEqual({ verdict: 'no_words' })
    expect(readWordsAnswer('WRITTEN.')).toEqual({ verdict: 'written' })
    expect(readWordsAnswer('MISSING: TEXT - only a summary of the reply')).toEqual({ verdict: 'missing', text: true, link: false, what: 'only a summary of the reply' })
    expect(readWordsAnswer('MISSING: LINK')).toEqual({ verdict: 'missing', text: false, link: true, what: '' })
    expect(readWordsAnswer('MISSING: TEXT, LINK - no draft, no thread')).toEqual({ verdict: 'missing', text: true, link: true, what: 'no draft, no thread' })
    for (const bad of [null, '', 'MISSING', 'MISSING: WORDS', 'WRITTEN mostly', 'HIS']) expect(readWordsAnswer(bad), String(bad)).toEqual({ verdict: 'none' })
  })
})

describe('at the door, beside the gap read', () => {
  it('switch off or no kind named: no words read, and the gap read is byte for byte the same', async () => {
    const gap: Record<string, string[]> = {}
    for (const [on, claim] of [[false, CLAIM], [true, undefined], [true, CLAIM]] as const) {
      wordsOn = on; inputs = {}; forget()
      reads('NO_WORDS')
      expect((await readCardAtDoor(FACE, 'thread', TASK, 'th-gap', claim ? { claim } : {})).refusal).toBeNull()
      gap[`${on}:${!!claim}`] = (inputs.whole ?? []).map(unmarked)
      expect(inputs.words?.length ?? 0, `${on} ${!!claim}`).toBe(on && claim ? 1 : 0)
    }
    expect(gap['true:true']).toEqual(gap['false:true'])
    expect(gap['true:false']).toEqual(gap['false:true'])
  })

  it('a step in his name without its words or link is refused; written out, it goes on', async () => {
    reads(NOT_WRITTEN)
    const why = (await refusalOf(FACE, TASK, 'letter'))!
    expect(why).toMatch(/^Not sent to the user: it sends words in his name, and his card does not carry the exact words that will go out and the full link of where they go \(only three points of the reply\)\./)
    expect(why).toContain('word for word as they will go out and in the language they go out in')
    expect(inputs.words![0]).toContain(WORDS_RULES)
    expect(rows.find((r) => r.msg === 'card words: read')!.data).toMatchObject({ verdict: 'missing', used: true, refusals: 1 })
    expect(JSON.stringify(rows)).not.toContain('three points')
    forget(); reads('WRITTEN')
    expect(await refusalOf(FACE, 'other-sender', 'letter')).toBeNull()
  })

  it('whether the decision was his at all is no model\'s to refuse: a card that sends nothing goes, whatever kind it names', async () => {
    reads('NO_WORDS')
    for (const kind of USER_KINDS) expect((await readCardAtDoor(FACE, 'thread', TASK, `th-${kind}`, { claim: { kind } })).refusal, kind).toBeNull()
  })

  it('a card is refused at most twice in a row, whatever its words, then goes as written; the count is over after its time', async () => {
    reads(NOT_WRITTEN)
    for (let i = 1; i <= LET_THROUGH_AFTER; i++) expect(await refusalOf(worded(`${i}`), 'th-row'), `hand-in ${i}`).toContain(`refusal ${i} of ${LET_THROUGH_AFTER}`)
    expect(await refusalOf(worded('third'), 'th-row')).toBeNull()
    expect(rows.filter((r) => r.msg === 'card words: read').map((r) => r.data.used)).toEqual([true, true, false])
    expect(await refusalOf(worded('other'), 'th-other')).toContain('refusal 1 of 2')
    const realNow = Date.now.bind(Date)
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + REFUSED_ROW_MS + 1_000)
    try { expect(await refusalOf(worded('later'), 'th-row')).toContain('refusal 1 of 2') } finally { clock.mockRestore() }
  })

  it('two hand-ins that share one read count it once, and a card whose words are there ends the row', async () => {
    reads(NOT_WRITTEN)
    const both = await Promise.all([1, 2].map(() => refusalOf(FACE, 'th-shared')))
    for (const why of both) expect(why).toContain('refusal 1 of 2')
    reads('WRITTEN')
    expect(await refusalOf(worded('b'), 'th-shared')).toBeNull()
    reads(NOT_WRITTEN)
    expect(await refusalOf(worded('c'), 'th-shared')).toContain('refusal 1 of 2')
  })

  it('no answer, an unreadable one or a failed read lets the card go', async () => {
    for (const answer of ['', 'maybe missing', 'MISSING: SOMETHING: x']) {
      forget(); reads(answer, answer)
      expect(await refusalOf(FACE, `th-${answer.length}`), answer).toBeNull()
    }
    forget()
    setAuditReadOverride('whole', async () => WHOLE)
    setAuditReadOverride('words', async () => { throw new Error('boom') })
    expect(await refusalOf(FACE, 'th-fail')).toBeNull()
  })
})
