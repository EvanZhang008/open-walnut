/**
 * The reasons read of a card that asks him to decide (experiment threads_card_reasons, src/core/org/card-reasons.ts):
 * a read of its own beside the gap read at every door (card-whole.ts cardNotWholeRefusal), whose GAPS refuses the write
 * in the same row of refusals as the gap read, naming every gap and what fixes each kind. Both reads are stubbed
 * through the thread check's seams (`whole`, `confirm`, `reasons`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-reasons'))

import '../../../src/core/config-manager.js'
import { cardNotWholeRefusal, clearWholeVerdicts, LET_THROUGH_AFTER, type CardFace } from '../../../src/core/org/card-whole.js'
import { FULL_ASK_RULES, FULL_ANSWERED_RULES } from '../../../src/core/org/card-full-rules.js'
import { CONFIRM_RULES } from '../../../src/core/org/card-full-confirm.js'
import { ASK_RULES } from '../../../src/core/org/card-ask.js'
import { REASON_FIXES, REASON_KINDS, REASONS_RULES, REASONS_SYSTEM, reasonsInput, reasonsRefusal, readReasonsAnswer } from '../../../src/core/org/card-reasons.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js'
import { withAnswerBy } from '../../../src/lib/answer-by.js'
import { log } from '../../../src/logging/index.js'
import { REASON_CASES } from '../../helpers/card-full-cases.js'

const TASK = 'garden-task'
const FACE: CardFace = {
  title: 'Order the fruit trees now or in March?', question: 'Order the fruit trees now or in March?',
  summary: 'I recommend ordering the six apple trees now: the nursery raises its prices on 1 March.',
  buttons: [{ label: 'Order now (recommended)', detail: 'I order the six trees today' }, { label: 'Wait for March', detail: 'nothing is ordered until March' }],
}
const WHOLE = 'He picks from: "Order now", "Wait for March"\nWHOLE'
const MISSING = 'He picks from: not written: the trees\nMISSING: which six trees'
const TWO_GAPS = 'GAPS: SOURCE: the nursery price rise on 1 March | SOURCE: no dwarf rootstock after March'

let reasonsOn = true
let wholeInputs: string[] = []
let reasonsInputs: string[] = []
let rows: Array<{ msg: string; data: Record<string, unknown> }> = []
function reads(first: string, reasons: string | (() => Promise<string>)): void {
  setAuditReadOverride('whole', async (input) => { wholeInputs.push(input); return first })
  setAuditReadOverride('confirm', async () => 'NEEDED: NAME_OR_CODE')
  setAuditReadOverride('reasons', async (input) => { reasonsInputs.push(input); return typeof reasons === 'function' ? reasons() : reasons })
}
const unmarked = (input: string) => input.replace(/<<[0-9a-f]{16}>>/g, '<<marker>>')

beforeEach(() => {
  reasonsOn = true
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: true, threads_card_whole: true, threads_card_reasons: reasonsOn } }))
  wholeInputs = []; reasonsInputs = []; rows = []
  vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { rows.push({ msg, data: data ?? {} }) }) as never)
})
afterEach(() => {
  setAuditReadOverride('whole', null); setAuditReadOverride('confirm', null); setAuditReadOverride('reasons', null)
  clearWholeVerdicts(); vi.restoreAllMocks()
})

describe('the rules and the switch', () => {
  it('the experiment is registered, off by default, with its own switch and a short summary', () => {
    const e = EXPERIMENTAL_FEATURES.find((x) => x.id === 'threads_card_reasons')!
    expect(e).toMatchObject({ default: false, ownSwitchOnly: true })
    expect(e.summary!.length).toBeLessThanOrEqual(120)
  })

  it('names each kind once, the never-gaps, and stays out of the other reads\' prompts', () => {
    expect(REASONS_SYSTEM).toMatch(/SOUND or GAPS/)
    for (const kind of REASON_KINDS) expect(REASONS_RULES.split(`\n${kind}: `).length - 1, kind).toBe(1)
    for (const never of ['what the writer did, ran or measured itself, and what that result shows', '"checked <where> <when>"', '"<role> says, not checked"', 'what the writer expects its own design, product or system to do', 'an id, a version, a time, a date or a count the writer states as plain fact about its own work', 'one option that only asks yes or no', 'how the options differ or what each one does']) expect(REASONS_RULES).toContain(never)
    // Another agent's or task's reported work is theirs, even on the writer's own product (round 2 of the replay).
    expect(REASONS_RULES).toMatch(/Work another agent, task or team did counts as theirs even when it is on the writer's own product/)
    expect(REASONS_RULES).toMatch(/When unsure, answer SOUND\./)
    for (const rules of [FULL_ASK_RULES, FULL_ANSWERED_RULES, CONFIRM_RULES, ASK_RULES]) expect(rules).not.toMatch(/\bGAPS\b|SOUND/)
    const m = '<<0011223344556677>>'
    expect(reasonsInput(`a card ${m}`, m)).toBe(`${REASONS_RULES}\n\n${m} card\na card \n${m} end`)
  })

  it('the refusal names every gap and one fix per kind, in the row\'s count', () => {
    const why = reasonsRefusal('thread', [{ kind: 'SOURCE', what: 'the price rise' }, { kind: 'SOURCE', what: 'no stock after March' }], 1)
    for (const w of ['SOURCE: the price rise', 'SOURCE: no stock after March', REASON_FIXES.SOURCE]) expect(why).toContain(w)
    expect(why.split(REASON_FIXES.SOURCE).length - 1).toBe(1)
    expect(why).toMatch(/^Not handed to the user: /)
    expect(why).toContain(`This is refusal 1 of ${LET_THROUGH_AFTER} for this card`)
  })

  it('the invented set has at least two cards per kind that read GAPS and eight that read SOUND', () => {
    for (const kind of REASON_KINDS) expect(REASON_CASES.filter((c) => c.expect === 'GAPS' && c.kind === kind).length, kind).toBeGreaterThanOrEqual(2)
    expect(REASON_CASES.filter((c) => c.expect === 'SOUND').length).toBeGreaterThanOrEqual(8)
    expect(new Set(REASON_CASES.map((c) => c.name)).size).toBe(REASON_CASES.length)
  })
})

describe('the answer, read strictly', () => {
  it('every kind, several gaps in one answer, SOUND, garbage and nothing', () => {
    for (const kind of REASON_KINDS) expect(readReasonsAnswer(`Thinking.\nGAPS: ${kind}: a thing he cannot weigh`)).toEqual({ verdict: 'gaps', gaps: [{ kind, what: 'a thing he cannot weigh' }] })
    expect(readReasonsAnswer(`${TWO_GAPS} | SOURCE: <the spraying day>.`)).toEqual({ verdict: 'gaps', gaps: [
      { kind: 'SOURCE', what: 'the nursery price rise on 1 March' }, { kind: 'SOURCE', what: 'no dwarf rootstock after March' }, { kind: 'SOURCE', what: 'the spraying day' },
    ] })
    // Gaps on lines of their own under GAPS, in bold, cut at 12 words.
    expect(readReasonsAnswer('**GAPS:**\n- SOURCE: one two three four five six seven eight nine ten eleven twelve thirteen\n- source: what he gets')).toEqual({ verdict: 'gaps', gaps: [
      { kind: 'SOURCE', what: 'one two three four five six seven eight nine ten eleven twelve' }, { kind: 'SOURCE', what: 'what he gets' },
    ] })
    expect(readReasonsAnswer('The card sources its facts.\nSOUND')).toEqual({ verdict: 'sound' })
    expect(readReasonsAnswer('**SOUND**')).toEqual({ verdict: 'sound' })
    // A numbered list under GAPS reads as the gaps it numbers.
    expect(readReasonsAnswer('GAPS:\n1. SOURCE: the price rise\n2) SOURCE: the late stock')).toEqual({ verdict: 'gaps', gaps: [{ kind: 'SOURCE', what: 'the price rise' }, { kind: 'SOURCE', what: 'the late stock' }] })
    for (const bad of [null, '', 'maybe', 'GAPS', 'GAPS:', 'GAPS: OTHER: a thing', 'GAPS: NUMBERS: a dropped kind', 'GAPS: SOURCE: a thing | GOAL: a dropped kind', 'GAPS: SOURCE: a thing | nonsense', 'SOUND\nbut not sure', 'SOUND, mostly', 'NO_ASK']) expect(readReasonsAnswer(bad), String(bad)).toEqual({ verdict: 'none' })
  })
})

describe('at the door, beside the gap read', () => {
  it('switch off: no reasons read, and the gap read is byte for byte the one with it on', async () => {
    const inputs: Record<string, string[]> = {}
    for (const on of [false, true]) {
      reasonsOn = on
      clearWholeVerdicts(); wholeInputs = []; reasonsInputs = []
      reads(WHOLE, 'SOUND')
      expect((await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')).refusal).toBeNull()
      inputs[String(on)] = wholeInputs.map(unmarked)
      expect(reasonsInputs, `switch ${on ? 'on' : 'off'}`).toHaveLength(on ? 1 : 0)
    }
    expect(inputs.true).toEqual(inputs.false)
    expect(inputs.true![0]).toContain(FULL_ASK_RULES)
  })

  it('a GAPS verdict refuses with every gap, counts in the shared row, and the third hand-in goes through', async () => {
    reads(WHOLE, TWO_GAPS)
    const first = (await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')).refusal!
    for (const w of ['SOURCE: the nursery price rise on 1 March', 'SOURCE: no dwarf rootstock after March', REASON_FIXES.SOURCE]) expect(first).toContain(w)
    expect(first).toContain(`refusal 1 of ${LET_THROUGH_AFTER}`)
    const reworded = (n: number): CardFace => ({ ...FACE, summary: `${FACE.summary} Reworded ${n}.` })
    expect((await cardNotWholeRefusal(reworded(1), 'thread', TASK, 'th-trees')).refusal).toContain(`refusal 2 of ${LET_THROUGH_AFTER}`)
    const third = await cardNotWholeRefusal(reworded(2), 'thread', TASK, 'th-trees')
    expect(third.refusal).toBeNull()
    expect(third.mark?.verdict).toBe('through')
    expect(reasonsInputs).toHaveLength(2)
    // The log rows keep kinds and counts, never the model's words or the card's.
    const refused = rows.filter((r) => r.msg === 'card whole: reasons refused')
    expect(refused.map((r) => r.data.refusals)).toEqual([1, 2])
    expect(refused[0]!.data.kinds).toEqual({ SOURCE: 2 })
    expect(JSON.stringify(rows)).not.toMatch(/nursery|ordering now|apple|Reworded/)
  })

  it('a card handed in again as it was refused for its reasons goes through with no second read, and ends the row', async () => {
    reads(WHOLE, TWO_GAPS)
    expect((await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')).refusal).toContain(`refusal 1 of ${LET_THROUGH_AFTER}`)
    const again = await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')
    expect(again.refusal).toBeNull()
    expect(again.mark).toMatchObject({ verdict: 'whole', full: true })
    // The gap read's WHOLE was kept and the reasons read did not run again: no model call at all.
    expect(wholeInputs).toHaveLength(1)
    expect(reasonsInputs).toHaveLength(1)
    expect(rows.find((r) => r.msg === 'card full: reasons read skipped')?.data).toMatchObject({ ref: 'th-trees', why: 'handed_in_again' })
    // The row ended: a gap refusal of the card in other words is the first again.
    reads(MISSING, TWO_GAPS)
    expect((await cardNotWholeRefusal({ ...FACE, summary: `${FACE.summary} Reworded.` }, 'thread', TASK, 'th-trees')).refusal).toContain('refusal 1 of')
  })

  it('a card found SOUND is not read again while its gap WHOLE is kept: the hand-in makes no model call', async () => {
    reads(WHOLE, 'SOUND')
    for (let i = 0; i < 3; i++) expect((await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')).refusal).toBeNull()
    expect(wholeInputs).toHaveLength(1)
    expect(reasonsInputs).toHaveLength(1)
    expect(rows.filter((r) => r.msg === 'card full: reasons read skipped').map((r) => r.data.why)).toEqual(['sound_kept', 'sound_kept'])
    // Other words are another card: read again.
    await cardNotWholeRefusal({ ...FACE, summary: `${FACE.summary} Reworded.` }, 'thread', TASK, 'th-trees')
    expect(reasonsInputs).toHaveLength(2)
  })

  it('the read\'s row joins the door\'s on the raw ref and says whether its verdict was used', async () => {
    const readRows = () => rows.filter((r) => r.msg === 'card full: reasons read').map((r) => r.data)
    reads(WHOLE, TWO_GAPS)
    await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')
    expect(rows.find((r) => r.msg === 'card whole: judged')?.data.ref).toBe('th-trees')
    expect(readRows()).toEqual([expect.objectContaining({ ref: 'th-trees', door: 'thread', verdict: 'gaps', used: true })])
    expect(rows.find((r) => r.msg === 'card whole: reasons refused')?.data.ref).toBe('th-trees')
    // The gap read MISSING: the reasons verdict was not used, and its row says so once the read ends.
    rows = []
    reads(MISSING, TWO_GAPS)
    await cardNotWholeRefusal({ ...FACE, summary: 'Other words.' }, 'thread', TASK, 'th-trees')
    await vi.waitFor(() => expect(readRows()).toEqual([expect.objectContaining({ ref: 'th-trees', verdict: 'gaps', used: false })]))
    // Two hand-ins in other words at once, one refusal left in the row: the GAPS that ends second finds the row full
    // and goes through, marked through as the gap read's own race does, its verdict not used.
    rows = []; clearWholeVerdicts()
    reads(WHOLE, TWO_GAPS)
    await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')
    const pair = await Promise.all(['Second words.', 'Third words.'].map((summary) => cardNotWholeRefusal({ ...FACE, summary }, 'thread', TASK, 'th-trees')))
    expect(pair.map((r) => (r.refusal ? 'refused' : r.mark?.verdict)).sort()).toEqual(['refused', 'through'])
    expect(pair.find((r) => r.refusal)!.refusal).toContain(`refusal 2 of ${LET_THROUGH_AFTER}`)
    expect(readRows().map((r) => r.used)).toEqual([true, true, false])
    expect(JSON.stringify(rows)).not.toMatch(/nursery|rootstock|Other words|Third words/)
  })

  it('two hand-ins of the same words at once share one reasons read and one refusal count', async () => {
    reads(WHOLE, TWO_GAPS)
    const both = await Promise.all([cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees'), cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')])
    for (const r of both) expect(r.refusal).toContain(`refusal 1 of ${LET_THROUGH_AFTER}`)
    expect(reasonsInputs).toHaveLength(1)
    expect(rows.filter((r) => r.msg === 'card full: reasons read')).toHaveLength(1)
  })

  it('one row for both reads: a gap refusal then a reasons refusal, then the card goes as written', async () => {
    reads(MISSING, TWO_GAPS)
    expect((await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')).refusal).toContain(`refusal 1 of ${LET_THROUGH_AFTER}`)
    reads(WHOLE, TWO_GAPS)
    const second = (await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')).refusal!
    expect(second).toContain('SOURCE: the nursery price rise on 1 March')
    expect(second).toContain(`refusal 2 of ${LET_THROUGH_AFTER}`)
    expect((await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')).refusal).toBeNull()
  })

  it('the gap read MISSING wins: its refusal alone, the reasons verdict not told beside it', async () => {
    reads(MISSING, TWO_GAPS)
    const why = (await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')).refusal!
    expect(why).toContain('which six trees')
    expect(why).not.toMatch(/SOURCE|nursery price rise|rootstock/)
    expect(rows.filter((r) => r.msg === 'card whole: reasons refused')).toEqual([])
  })

  it('SOUND, no answer in time, an unreadable answer or a failure: the card goes through, and the row ends', async () => {
    reads(MISSING, 'SOUND')
    expect((await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')).refusal).toContain('refusal 1 of')
    // SOUND last: a SOUND is kept, and the same card is not read again.
    for (const answer of ['I am not sure.', async (): Promise<string> => { throw new Error('no model') }, 'SOUND']) {
      reads(WHOLE, answer)
      const r = await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees')
      expect(r.refusal, String(answer)).toBeNull()
      expect(r.mark?.verdict).toBe('whole')
    }
    // The row ended at the first hand-in let through: a gap refusal of the card in other words is the first again.
    reads(MISSING, 'SOUND')
    expect((await cardNotWholeRefusal({ ...FACE, summary: `${FACE.summary} Reworded.` }, 'thread', TASK, 'th-trees')).refusal).toContain('refusal 1 of')
  })

  it('no answer in time: a reasons read past the caller\'s deadline lets the card through on the gap read\'s verdict', async () => {
    let release: () => void = () => {}
    const late = new Promise<void>((r) => { release = r })
    reads(WHOLE, async () => { await late; return TWO_GAPS })
    const r = await withAnswerBy(Date.now() + 3_000, () => cardNotWholeRefusal(FACE, 'thread', TASK, 'th-trees'))
    release()
    expect(r.refusal).toBeNull()
    expect(r.mark?.verdict).toBe('whole')
    expect(rows.find((x) => x.msg === 'card full: reasons read')?.data).toMatchObject({ verdict: 'none', why: 'timeout' })
  })

  it('every door reads it the same way', async () => {
    for (const door of ['thread', 'report', 'letter', 'choice'] as const) {
      clearWholeVerdicts()
      reads(WHOLE, TWO_GAPS)
      expect((await cardNotWholeRefusal(FACE, door, TASK, `on-${door}`)).refusal, door).toContain(REASON_FIXES.SOURCE)
    }
  })
})
