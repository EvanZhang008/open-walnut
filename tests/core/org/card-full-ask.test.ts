/**
 * A card that asks him says so (experiment threads_ask_is_needs, src/core/org/card-ask.ts, read from card-full.ts
 * readAnswered; 2026-12-06, round 13): a card written as a result whose own words ask him to decide or give something
 * its work waits on is found by a read of its own, started beside the gap read and never waited on past it, and its
 * writer is told the two ways out. The gap read is byte for byte the same with the switch on or off (the ask question
 * inside it moved its verdict). Both reads are stubbed through the thread check's seams (`whole`, `ask`, `confirm`).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-full-ask'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { askGap, askIsNeedsOn, askNote, cardFullSettled, clearCardFull, FULL_ANSWERED_RULES, FULL_ASK_RULES, fullNote, opCardRead, readAnswered } from '../../../src/core/org/card-full.js'
import { ASK_CAP_MS, ASK_KINDS, ASK_RULES, ASK_SYSTEM, askInput, readAsk, readAskAnswer } from '../../../src/core/org/card-ask.js'
import { CONFIRM_RULES } from '../../../src/core/org/card-full-confirm.js'
import { clearWholeVerdicts } from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { emptyThreads, openThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { ridingKeys } from '../../../src/core/sessions/status-riding.js'
import { USER_KINDS } from '../../../src/core/org/user-kind.js'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js'
import { log } from '../../../src/logging/index.js'
import { ASK_CASES, ID_CASES } from '../../helpers/card-full-cases.js'

const AT = '2026-12-06T10:00:00.000Z'
const TASK = 'bakery-task'
const SID = 'bakery-session'
/** A session no other test tells. */
const QUIET = 'bakery-quiet-session'
const ASKS = 'The card reader is set up, but its first sign-in sent a code to your phone. Send me that code and I finish the setup.'
const WHAT = 'the six-digit sign-in code sent to his phone'
const answered = (reply: string, title = 'Bakery card reader'): OrgThread =>
  openThread(emptyThreads('vp'), { title, text: 'Set up the card reader.', from: 'task', state: 'answered', reply }, `task:${TASK}`, AT).thread

let askOn = true
let wholeInputs: string[] = []
let askInputs: string[] = []
let gapInputs: string[] = []
let rows: Array<{ msg: string; data: Record<string, unknown> }> = []
/** The gap read's answer, the ask read's (`ask` seam, `wait` ms late) and the gap confirm's (`confirm` seam). */
function reads(first: string, opts: { ask?: string | (() => Promise<string>); gap?: string } = {}): void {
  setAuditReadOverride('whole', async (input) => { wholeInputs.push(input); return first })
  setAuditReadOverride('ask', async (input) => { askInputs.push(input); return typeof opts.ask === 'function' ? opts.ask() : opts.ask ?? `ASKS: INPUT: ${WHAT}` })
  setAuditReadOverride('confirm', async (input) => { gapInputs.push(input); return opts.gap ?? 'NEEDED: NAME_OR_CODE' })
}
const WHOLE = 'Cannot place: nothing\nWHOLE'
/** A read's input with its random marker made one fixed word. */
const unmarked = (input: string) => input.replace(/<<[0-9a-f]{16}>>/g, '<<marker>>')

beforeEach(async () => {
  askOn = true
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: true, threads_card_whole: true, threads_ask_is_needs: askOn } }))
  wholeInputs = []; askInputs = []; gapInputs = []; rows = []
  vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { rows.push({ msg, data: data ?? {} }) }) as never)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(async () => {
  await cardFullSettled()
  setAuditReadOverride('whole', null); setAuditReadOverride('confirm', null); setAuditReadOverride('ask', null)
  clearWholeVerdicts(); clearCardFull(); resetToldRefusals(); vi.restoreAllMocks()
})
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('the rules and the switch', () => {
  it('the experiment is registered, off by default, with its own switch and a short summary', () => {
    const e = EXPERIMENTAL_FEATURES.find((x) => x.id === 'threads_ask_is_needs')!
    expect(e).toMatchObject({ default: false, ownSwitchOnly: true })
    expect(e.summary!.length).toBeLessThanOrEqual(120)
  })

  it('needs threads_card_full too: with it off no card is read at all', async () => {
    expect(await askIsNeedsOn()).toBe(true)
    setExperimentConfigReader(async () => ({ experimental: { threads_card_full: false, threads_ask_is_needs: true } }))
    expect(await askIsNeedsOn()).toBe(false)
  })

  it('the ask read has a prompt of its own under its byte cap; the gap rules hold no ask question', () => {
    // Sent on every answered read while the switch is on, in a read of its own: 1,910 bytes (2026-12-06).
    expect(Buffer.byteLength(ASK_RULES)).toBeLessThanOrEqual(1_910)
    expect(ASK_RULES).toMatch(/When unsure, answer NO_ASK\./)
    expect(ASK_SYSTEM).toMatch(/ASKS or NO_ASK/)
    for (const kind of ASK_KINDS) expect(ASK_RULES.split(`${kind} (`).length - 1, kind).toBe(1)
    for (const rules of [FULL_ANSWERED_RULES, FULL_ASK_RULES, CONFIRM_RULES]) expect(rules).not.toMatch(/NO_ASK|Asks him/)
    const m = '<<0011223344556677>>'
    expect(askInput(`a card ${m}`, m)).toBe(`${ASK_RULES}\n\n${m} card\na card \n${m} end`)
  })
})

describe('the gap read is the same with the switch on or off', () => {
  it('byte for byte, on the same card: only the ask read is added', async () => {
    const inputs: Record<string, string[]> = {}
    for (const on of [false, true]) {
      askOn = on
      clearWholeVerdicts(); clearCardFull(); wholeInputs = []; askInputs = []
      reads(WHOLE)
      await readAnswered({ taskId: TASK, before: undefined, after: answered(ASKS), door: 'thread_update' })
      await cardFullSettled()
      inputs[String(on)] = wholeInputs.map(unmarked)
      expect(askInputs, `switch ${on ? 'on' : 'off'}`).toHaveLength(on ? 1 : 0)
    }
    expect(inputs.true).toHaveLength(1)
    expect(Buffer.from(inputs.true![0]!)).toEqual(Buffer.from(inputs.false![0]!))
    expect(inputs.true![0]).toContain(FULL_ANSWERED_RULES)
  })
})

describe('the answer, read strictly', () => {
  it('ASKS with a kind and its words, NO_ASK, or none from its last line', () => {
    expect(readAskAnswer(`Reasoning.\nASKS: INPUT: ${WHAT}`)).toEqual({ verdict: 'asks', kind: 'INPUT', what: WHAT })
    expect(readAskAnswer('**ASKS:** <DECISION>: which bed gets the roses')).toEqual({ verdict: 'asks', kind: 'DECISION', what: 'which bed gets the roses' })
    expect(readAskAnswer('ASKS: OTHER: a thing')).toEqual({ verdict: 'asks', what: 'a thing' })
    expect(readAskAnswer('NO_ASK')).toEqual({ verdict: 'no_ask' })
    expect(readAskAnswer('NO_ASK: an offer only')).toEqual({ verdict: 'no_ask' })
    for (const bad of [null, '', 'ASKS', 'ASKS: INPUT', 'ASKS: INPUT:', 'maybe', `ASKS: INPUT: ${WHAT}\nnot sure`]) expect(readAskAnswer(bad), String(bad)).toEqual({ verdict: 'none' })
  })

  it('logs ids, its verdict, its kind and ms: never the card or the model\'s words', async () => {
    reads('', { ask: `Because the code is his.\nASKS: INPUT: ${WHAT}` })
    expect(await readAsk({ card: ASKS, taskId: TASK, ref: 'th-a' })).toMatchObject({ verdict: 'asks', kind: 'INPUT', what: WHAT, called: true })
    const row = rows.find((r) => r.msg === 'card full: ask read')!
    expect(row.data).toMatchObject({ taskId: TASK, ref: 'th-a', verdict: 'asks', kind: 'INPUT' })
    expect(JSON.stringify(row.data)).not.toMatch(/code|phone|Because/)
  })

  it('a failure of the read tells nothing and never throws', async () => {
    reads('', { ask: async () => { throw new Error('model down') } })
    expect(await readAsk({ card: ASKS, taskId: TASK })).toMatchObject({ verdict: 'none' })
    expect(ASK_CAP_MS).toBeGreaterThan(0)
  })
})

describe('an answered card a session wrote, the switch on', () => {
  it('an ask found: its writer is told what it asks and the two ways out, never pushed to one', async () => {
    reads(WHOLE)
    const t = answered(ASKS)
    const r = await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })
    // The gap's telling (none) and the ask's, apart.
    expect(r).toEqual({ note: null, verdict: 'whole', ask: { note: askNote(t.id, WHAT, false, 'INPUT'), sig: expect.any(String), gap: askGap(WHAT) } })
    expect(askInputs).toHaveLength(1)
    expect(askInputs[0]).toContain(ASKS)
    expect(gapInputs).toHaveLength(0)
    const note = askNote(t.id, WHAT)
    expect(note).toContain(`its own words ask him: ${WHAT}.`)
    // (1) his own kind of decision: before him as one, with what, the options, the kind and why; (2) else decide and say.
    expect(note).toContain(`user_kind ${USER_KINDS.join(', ')}`)
    expect(note).toContain(`thread_update {"id":"${t.id}","state":"needs","ask":"...","options":[...],"user_kind":"...","user_kind_why":"..."} with no reply, for its words are on his card: what he decides, the options, the kind and why`)
    expect(note).toContain('If it is not, decide it yourself and say on the card what you chose')
    expect(note).not.toMatch(/\bmust\b|\bshould\b|Hand it to him/)
    // The card is the reply itself: its decision line, and the next reply.
    expect(askNote(t.id, WHAT, true)).toContain('its decision line (state="needs" with ask and options, user_kind and user_kind_why)')
    expect(askNote(t.id, WHAT, true)).toContain('say in your next reply for it what you chose')
    // Something only he can give (INPUT): it cannot be decided; the other way out is getting it another way.
    const input = askNote(t.id, WHAT, false, 'INPUT')
    expect(input).toContain('If only he can give it (user_kind user_info, or another of his own kinds: outward,')
    expect(input).toContain(': what he gives, the options, the kind and why. If you can get it another way, do that and say on the card how you got it')
    expect(input).not.toMatch(/decide it yourself|\bmust\b|\bshould\b/)
  })

  it('a gap and an ask on one card: one telling holds both', async () => {
    reads('Cannot place: CR-1\nMISSING: what CR-1 changes')
    const t = answered(`CR-1 fix. ${ASKS}`)
    const r = await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })
    // Two tellings, each in its own record: the gap's as before, the ask's beside it.
    expect(r).toMatchObject({ note: fullNote(t.id, 'what CR-1 changes'), verdict: 'missing', gap: 'what CR-1 changes', ask: { note: askNote(t.id, WHAT, false, 'INPUT'), gap: askGap(WHAT) } })
    expect([askInputs.length, gapInputs.length]).toEqual([1, 2])
    // The call's own answer carries both, the gap's first.
    clearWholeVerdicts(); clearCardFull()
    expect((await opCardRead({ taskId: TASK, by: `task:${TASK}`, before: undefined, after: t, door: 'thread_update' })).card_note).toBe(`${fullNote(t.id, 'what CR-1 changes')}\n${askNote(t.id, WHAT, false, 'INPUT')}`)
  })

  it('rule K takes the gap, never the ask', async () => {
    reads('Cannot place: the 3\nMISSING: which 3 orders', { gap: 'NEEDED: COUNT_MEMBERS' })
    const t = answered(`3 orders left. ${ASKS}`)
    expect(await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })).toMatchObject({ note: null, verdict: 'whole', ask: { note: askNote(t.id, WHAT, false, 'INPUT') } })
  })

  it('an ask read slower than the gap read never delays its result: it is told on its own, riding the next message', async () => {
    let release!: () => void
    const late = new Promise<void>((r) => { release = r })
    reads('Cannot place: CR-1\nMISSING: what CR-1 changes', { ask: async () => { await late; return `ASKS: INPUT: ${WHAT}` } })
    const t = answered(`CR-1 fix. ${ASKS}`)
    const r = await readAnswered({ taskId: TASK, sessionId: SID, before: undefined, after: t, door: 'thread_update' })
    // The gap's result came alone; the ask had not answered.
    expect(r).toMatchObject({ note: fullNote(t.id, 'what CR-1 changes'), verdict: 'missing', gap: 'what CR-1 changes' })
    expect(ridingKeys(SID)).not.toContain(`card-line:${t.id}:asks`)
    release()
    await cardFullSettled()
    // Its own ride key: never in the place of a gap's.
    expect(ridingKeys(SID)).toContain(`card-line:${t.id}:asks`)
    expect(ridingKeys(SID)).not.toContain(`card-line:${t.id}:thin`)
  })

  it('no ask, no answer, an unreadable one or a failure: nothing is told', async () => {
    for (const ask of ['NO_ASK', 'unsure', 'ASKS: INPUT', async () => { throw new Error('model down') }] as const) {
      clearWholeVerdicts(); clearCardFull(); askInputs = []
      reads(WHOLE, { ask })
      expect(await readAnswered({ taskId: TASK, sessionId: QUIET, before: undefined, after: answered(`${ASKS} ${String(ask).slice(0, 8)}`), door: 'thread_update' }), String(ask)).toEqual({ note: null, verdict: 'whole' })
      await cardFullSettled()
    }
    expect(ridingKeys(QUIET)).toEqual([])
  })

  it('told once per ask, in other words too, in a record of its own', async () => {
    reads(WHOLE)
    const t = answered(ASKS)
    const by = `task:${TASK}`
    expect((await opCardRead({ taskId: TASK, by, before: undefined, after: t, door: 'thread_update' })).card_note).toBe(askNote(t.id, WHAT, false, 'INPUT'))
    // The same ask in other words on the card reworded: the same ask, not told again.
    clearWholeVerdicts()
    reads(WHOLE, { ask: `ASKS: INPUT: the sign-in code sent to his phone` })
    expect(await opCardRead({ taskId: TASK, by, before: t, after: { ...t, reply: `${ASKS} Thanks.` }, door: 'thread_update' })).toEqual({ card_whole: true })
  })
})

describe('the switch off', () => {
  it('no ask read is made, whatever the card says', async () => {
    askOn = false
    reads(WHOLE)
    const t = answered(ASKS)
    expect(await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })).toEqual({ note: null, verdict: 'whole' })
    expect(askInputs).toHaveLength(0)
  })
})

describe('the measured sets', () => {
  it('class 2 holds at least six shapes that ask him and six that must never be told, each named by its shape', () => {
    const asks = ASK_CASES.filter((c) => c.expect === 'ASKS').map((c) => c.name)
    const not = ASK_CASES.filter((c) => c.expect === 'NO_ASK').map((c) => c.name)
    expect(asks).toEqual(expect.arrayContaining(['a decision at the end of a result', 'an approval the work waits on', 'which of A or B', 'a code only he can give', 'a question in the first sentence', 'a choice asked in Chinese']))
    expect(not).toEqual(expect.arrayContaining(['an optional offer', 'a pointer to the ask on another card', 'a question quoted from someone', 'a question put to a colleague', 'a rhetorical line', 'a result that ends "have a look"']))
    expect(new Set(ASK_CASES.map((c) => c.name)).size).toBe(ASK_CASES.length)
    // The Chinese case is non-ASCII test data, written as escapes in the file (an ASCII source).
    expect(/[^\u0000-\u007f]/.test(ASK_CASES.find((c) => c.name === 'a choice asked in Chinese')!.face.summary!)).toBe(true)
  })

  it('class 1 holds the two list shapes it tells and the three placed shapes it never tells', () => {
    expect(ID_CASES.filter((c) => c.expect === 'MISSING').length).toBeGreaterThanOrEqual(2)
    expect(ID_CASES.filter((c) => c.expect === 'WHOLE').map((c) => c.name).sort()).toEqual([
      'one review id the title names as one change', 'one review id with its clause and link', 'three review ids, each with its own clause',
    ])
    for (const c of ID_CASES) expect(c.kind, c.name).toBe('answered')
    // Its rule is one clause of the count gap both kinds of card share (the NAME_OR_CODE kind, no switch of its own).
    for (const rules of [FULL_ASK_RULES, FULL_ANSWERED_RULES]) expect(rules.split('A generic word beside an id ("fix", "cleanup", "update", "change", "refactor") says nothing of what it changes either').length - 1).toBe(1)
  })
})
