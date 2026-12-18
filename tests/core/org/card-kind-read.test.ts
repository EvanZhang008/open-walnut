/**
 * The kind and words reads of a card handed to the user as his own decision (experiment needs_his_kinds_only,
 * src/core/org/card-kind-read.ts): beside the gap read at every door that names a kind of his (card-whole.ts
 * cardNotWholeRefusal; a turn end's own ask lines are not a door, see docs/reference/user-status.md). The reads are stubbed through the
 * thread check's seams (`whole`, `kind`, `words`). The invented set (tests/helpers/card-kind-cases.ts) is checked for
 * its shape here: a class added for a new kind of card that is not his fails this file until it has its cases, its
 * fix and its line in the rules.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-kind-read'))

import '../../../src/core/config-manager.js'
import { cardNotWholeRefusal, clearWholeVerdicts, LET_THROUGH_AFTER, type CardFace } from '../../../src/core/org/card-whole.js'
import {
  KIND_CLASSES, KIND_FIXES, KIND_RULES, MEASURED_RULES_SHA, NOT_HIS_YES, PRESS_LEAD, WORDS_RULES, kindCardText, readKindAnswer, readWordsAnswer,
} from '../../../src/core/org/card-kind-read.js'
import { USER_KINDS } from '../../../src/core/org/user-kind.js'
import { createHash } from 'node:crypto'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js'
import { log } from '../../../src/logging/index.js'
import { KIND_CASES } from '../../helpers/card-kind-cases.js'

const TASK = 'garden-task'
const FACE: CardFace = {
  title: 'Check whether readings were lost in the 20-second gap?', question: 'Check whether readings were lost in the 20-second gap?',
  summary: 'When the sensor hub restarts nothing reads the sensors for about 20 seconds. Finding out means reading its logs. If you want, I will check.',
  buttons: [{ label: 'Check it (recommended)' }, { label: 'Leave it' }],
}
const CLAIM = { kind: 'user_own', why: 'he decides what the team spends time on' }
const WHOLE = 'He picks from: "Check it", "Leave it"\nWHOLE'

let kindOn = true
let inputs: Record<string, string[]> = {}
let rows: Array<{ msg: string; data: Record<string, unknown> }> = []
function reads(kind: string, words = 'NO_WORDS', whole = WHOLE): void {
  for (const [read, answer] of [['whole', whole], ['kind', kind], ['words', words]] as const) {
    setAuditReadOverride(read, async (input) => { (inputs[read] ??= []).push(input); return answer })
  }
}
const unmarked = (input: string) => input.replace(/<<[0-9a-f]{16}>>/g, '<<marker>>')

beforeEach(() => {
  kindOn = true
  setExperimentConfigReader(async () => ({ experimental: { threads_card_whole: true, needs_his_kinds_only: kindOn } }))
  inputs = {}; rows = []
  vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { rows.push({ msg, data: data ?? {} }) }) as never)
})
afterEach(() => {
  for (const r of ['whole', 'kind', 'words'] as const) setAuditReadOverride(r, null)
  clearWholeVerdicts(); vi.restoreAllMocks()
})

describe('the rules, the switch and the invented set', () => {
  it('the experiment is registered, off by default, with its own switch and a short summary', () => {
    const e = EXPERIMENTAL_FEATURES.find((x) => x.id === 'needs_his_kinds_only')!
    expect(e).toMatchObject({ default: false, ownSwitchOnly: true })
    expect(e.summary!.length).toBeLessThanOrEqual(120)
  })

  it('every class of a card that is not his has its rule line, its fix and at least two invented cards', () => {
    for (const cls of KIND_CLASSES) {
      expect(KIND_RULES, cls).toContain(`${cls}:`)
      expect(KIND_FIXES[cls]?.length ?? 0, cls).toBeGreaterThan(20)
      expect(KIND_CASES.filter((c) => c.expect === 'YOURS' && c.cls === cls).length, cls).toBeGreaterThanOrEqual(2)
    }
    expect(KIND_CASES.filter((c) => c.expect === 'PRESS').length).toBeGreaterThanOrEqual(2)
    expect(KIND_CASES.filter((c) => c.expect === 'HIS').length).toBeGreaterThanOrEqual(8)
    for (const w of ['NO_WORDS', 'WRITTEN', 'MISSING_TEXT', 'MISSING_LINK'] as const) expect(KIND_CASES.some((c) => c.words === w), w).toBe(true)
    expect(new Set(KIND_CASES.map((c) => c.name)).size).toBe(KIND_CASES.length)
    // Every one of the user's kinds (user-kind.ts USER_KINDS: a new kind fails here) has a card that is his and asks
    // a real decision, never only a press.
    for (const kind of USER_KINDS) expect(KIND_CASES.some((c) => c.expect === 'HIS' && c.claim.kind === kind && (c.face.buttons?.length ?? 0) > 1), kind).toBe(true)
  })

  it('the prompts are the ones measured: a change to either is measured again on the fast model, and its numbers written', () => {
    // docs/reference/user-status.md "Only his own kinds" holds the numbers; the replay is the invented set and a private one.
    expect(createHash('sha256').update(`${KIND_RULES}\0${WORDS_RULES}`).digest('hex').slice(0, 16)).toBe(MEASURED_RULES_SHA)
  })

  it('the card read carries the asker\'s line and his latest words; the words read never the asker\'s line', async () => {
    const text = kindCardText(FACE, { ...CLAIM, his: ['one', 'two', 'three', 'let us not do this'] })
    expect(text).toContain('The asker says it is his (user_own): he decides what the team spends time on')
    expect(text).toContain('His own latest words on this card:\n- two\n- three\n- let us not do this')
    reads('HIS')
    await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-gap', { claim: CLAIM })
    expect(inputs.kind![0]).toContain(KIND_RULES)
    expect(inputs.kind![0]).toContain('The asker says it is his')
    expect(inputs.words![0]).toContain(WORDS_RULES)
    expect(inputs.words![0]).not.toContain('The asker says it is his')
  })
})

describe('the answers, read strictly', () => {
  it('kind: HIS, PRESS, every class of YOURS, and garbage', () => {
    expect(readKindAnswer('Thinking first.\nHIS')).toEqual({ verdict: 'his' })
    expect(readKindAnswer('**PRESS:** Touch ID on the Mac')).toEqual({ verdict: 'press', what: 'Touch ID on the Mac' })
    for (const cls of KIND_CLASSES) expect(readKindAnswer(`YOURS: ${cls}: pick the short alias itself`)).toEqual({ verdict: 'yours', cls, what: 'pick the short alias itself' })
    expect(readKindAnswer('YOURS: <CHECK>: one two three four five six seven eight nine ten eleven twelve thirteen')).toEqual({ verdict: 'yours', cls: 'CHECK', what: 'one two three four five six seven eight nine ten eleven twelve' })
    for (const bad of [null, '', 'maybe', 'HIS, mostly', 'YOURS', 'YOURS: OTHER: a thing', 'YOURS: CHECK:', 'PRESS:', 'HIS\nbut not sure']) expect(readKindAnswer(bad), String(bad)).toEqual({ verdict: 'none' })
  })

  it('words: NO_WORDS, WRITTEN, MISSING of text, link or both, and garbage', () => {
    expect(readWordsAnswer('NO_WORDS')).toEqual({ verdict: 'no_words' })
    expect(readWordsAnswer('WRITTEN.')).toEqual({ verdict: 'written' })
    expect(readWordsAnswer('MISSING: TEXT - only a summary of the reply')).toEqual({ verdict: 'missing', text: true, link: false, what: 'only a summary of the reply' })
    expect(readWordsAnswer('MISSING: LINK')).toEqual({ verdict: 'missing', text: false, link: true, what: '' })
    expect(readWordsAnswer('MISSING: TEXT, LINK - no draft, no thread')).toEqual({ verdict: 'missing', text: true, link: true, what: 'no draft, no thread' })
    for (const bad of [null, '', 'MISSING', 'MISSING: WORDS', 'WRITTEN mostly', 'HIS']) expect(readWordsAnswer(bad), String(bad)).toEqual({ verdict: 'none' })
  })
})

describe('at the door, beside the gap read', () => {
  it('switch off or no kind named: no kind or words read, and the gap read is byte for byte the same', async () => {
    const gap: Record<string, string[]> = {}
    for (const [on, claim] of [[false, CLAIM], [true, undefined], [true, CLAIM]] as const) {
      kindOn = on; inputs = {}; clearWholeVerdicts()
      reads('HIS')
      expect((await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-gap', claim ? { claim } : {})).refusal).toBeNull()
      gap[`${on}:${!!claim}`] = (inputs.whole ?? []).map(unmarked)
      expect(inputs.kind?.length ?? 0, `${on} ${!!claim}`).toBe(on && claim ? 1 : 0)
      expect(inputs.words?.length ?? 0).toBe(on && claim ? 1 : 0)
    }
    expect(gap['true:true']).toEqual(gap['false:true'])
    expect(gap['true:false']).toEqual(gap['false:true'])
  })

  it('YOURS is sent back with its class, what fixes it and the count; a card he must decide goes on to the gap read', async () => {
    reads('YOURS: CHECK: read the hub logs itself')
    const why = (await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-gap', { claim: CLAIM })).refusal!
    expect(why).toMatch(/^Not handed to the user: it is yours to decide, not one of his own kinds \(CHECK: read the hub logs itself\)\. Instead, read or try it yourself/)
    expect(why).toContain(`This is refusal 1 of ${LET_THROUGH_AFTER} for this card`)
    expect(why).toContain(NOT_HIS_YES)
    expect(rows.find((r) => r.msg === 'card kind: read' && r.data.read === 'kind')!.data).toMatchObject({ verdict: 'yours', class: 'CHECK', used: true, refusals: 1 })
    expect(JSON.stringify(rows)).not.toContain('read the hub logs')
    clearWholeVerdicts(); reads('HIS')
    expect((await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-gap', { claim: CLAIM })).refusal).toBeNull()
  })

  it('PRESS: decide it, then hand him only the press, in his language too', async () => {
    reads('PRESS: Touch ID on the Mac to save the settings file')
    const why = (await cardNotWholeRefusal(FACE, 'report', TASK, TASK, { claim: { kind: 'permissions', why: 'the settings file is guarded by Touch ID' } })).refusal!
    expect(why).toMatch(/^Not put on the user: the decision in it is yours/)
    expect(why).toContain(PRESS_LEAD)
    expect(why).toContain('in the language you write to him')
    expect(why).toContain('with one button for when it is done')
    expect(why).toContain(NOT_HIS_YES)
  })

  it('a step in his name without its words or link is sent back; written out, it goes on', async () => {
    reads('HIS', 'MISSING: TEXT, LINK - only three points of the reply')
    const why = (await cardNotWholeRefusal(FACE, 'letter', TASK, TASK, { claim: { kind: 'outward', why: 'a reply in his name' } })).refusal!
    expect(why).toMatch(/^Not sent to the user: it sends words in his name, and his card does not carry the exact words that will go out and the full link of where they go \(only three points of the reply\)\./)
    expect(why).toContain('word for word as they will go out and in the language they go out in')
    clearWholeVerdicts(); reads('HIS', 'WRITTEN')
    expect((await cardNotWholeRefusal(FACE, 'letter', TASK, 'other-sender', { claim: { kind: 'outward', why: 'a reply in his name' } })).refusal).toBeNull()
  })

  it('the kind read refuses before the gap read\'s MISSING and the words read, as one refusal in the card\'s one row', async () => {
    reads('YOURS: CHOICE: pick the short alias', 'MISSING: TEXT', 'He picks from: not written: the fix\nMISSING: which fix')
    const first = (await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-order', { claim: CLAIM })).refusal!
    expect(first).toMatch(/it is yours to decide.*CHOICE/)
    expect(first).toContain(`This is refusal 1 of ${LET_THROUGH_AFTER} for this card`)
  })

  it('a card is sent back at most twice in all, whichever reads refuse it', async () => {
    reads('YOURS: CHOICE: pick the short alias')
    const r1 = (await cardNotWholeRefusal({ ...FACE, summary: 'one' }, 'thread', TASK, 'th-all', { claim: CLAIM })).refusal!
    reads('HIS', 'MISSING: TEXT - only the points')
    const r2 = (await cardNotWholeRefusal({ ...FACE, summary: 'two' }, 'thread', TASK, 'th-all', { claim: CLAIM })).refusal!
    reads('HIS', 'NO_WORDS', 'He picks from: not written: the beds\nMISSING: which beds')
    const r3 = (await cardNotWholeRefusal({ ...FACE, summary: 'three' }, 'thread', TASK, 'th-all', { claim: CLAIM })).refusal
    expect(r1).toContain('refusal 1 of 2')
    expect(r2).toMatch(/sends words in his name[\s\S]*refusal 2 of 2/)
    expect(r3).toBeNull()
  })

  it('two hand-ins that share one read count it once', async () => {
    reads('YOURS: CHECK: read the logs itself')
    const [a, b] = await Promise.all([1, 2].map(() => cardNotWholeRefusal(FACE, 'thread', TASK, 'th-shared', { claim: CLAIM })))
    expect(a!.refusal).toContain('refusal 1 of 2')
    expect(b!.refusal).toContain('refusal 1 of 2')
  })

  it('a hand-in every read lets through ends the row', async () => {
    reads('YOURS: CHECK: read the logs itself')
    expect((await cardNotWholeRefusal({ ...FACE, summary: 'a' }, 'thread', TASK, 'th-ends', { claim: CLAIM })).refusal).toContain('refusal 1 of 2')
    reads('HIS')
    expect((await cardNotWholeRefusal({ ...FACE, summary: 'b' }, 'thread', TASK, 'th-ends', { claim: CLAIM })).refusal).toBeNull()
    reads('YOURS: CHECK: read the logs itself')
    expect((await cardNotWholeRefusal({ ...FACE, summary: 'c' }, 'thread', TASK, 'th-ends', { claim: CLAIM })).refusal).toContain('refusal 1 of 2')
  })

  it('a card refused twice goes as written on its third hand-in, whatever its words', async () => {
    reads('YOURS: OWN_STEP: open the subtask itself')
    for (let i = 1; i <= LET_THROUGH_AFTER; i++) expect((await cardNotWholeRefusal({ ...FACE, summary: `${FACE.summary} (${i})` }, 'thread', TASK, 'th-row', { claim: CLAIM })).refusal, `hand-in ${i}`).toMatch(/OWN_STEP/)
    expect((await cardNotWholeRefusal({ ...FACE, summary: `${FACE.summary} (third)` }, 'thread', TASK, 'th-row', { claim: CLAIM })).refusal).toBeNull()
    expect(rows.filter((r) => r.msg === 'card kind: read' && r.data.read === 'kind').map((r) => r.data.used)).toEqual([true, true, false])
  })

  it('no answer, an unreadable one or a failed read lets the card go', async () => {
    for (const answer of ['', 'maybe yours', 'YOURS: SOMETHING: x']) {
      clearWholeVerdicts(); reads(answer, answer)
      expect((await cardNotWholeRefusal(FACE, 'thread', TASK, `th-${answer.length}`, { claim: CLAIM })).refusal, answer).toBeNull()
    }
    clearWholeVerdicts()
    setAuditReadOverride('whole', async () => WHOLE)
    setAuditReadOverride('kind', async () => { throw new Error('boom') })
    setAuditReadOverride('words', async () => { throw new Error('boom') })
    expect((await cardNotWholeRefusal(FACE, 'thread', TASK, 'th-fail', { claim: CLAIM })).refusal).toBeNull()
  })
})
