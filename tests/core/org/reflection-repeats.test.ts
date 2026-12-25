/**
 * One complaint of his is one finding (2026-12-25, the user's lead: a day's 40 findings were about 25 complaints, one
 * sentence of his recorded up to four times). Seen again, by the judge's reading, it is added to its first
 * finding: no second entry, pain, rule or correction. All data below is invented.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-repeats'))

import type { Task } from '../../../src/core/types.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { reflectForNode, type ReflectDeps } from '../../../src/core/org/reflection/pipeline.js'
import { dayLines } from '../../../src/core/org/reflection/nightly.js'
import { readPains } from '../../../src/core/org/reflection/pains-store.js'
import type { Finding } from '../../../src/core/org/reflection/judge.js'
import { readDayEntries, reflectionDayFileOf, type DayEntry } from '../../../src/core/org/reflection/records.js'
import { addsNothing, complaintSeen, type FoundBefore } from '../../../src/core/org/reflection/repeats.js'
import { localDate, updateReflectionState } from '../../../src/core/org/reflection/state.js'

const START = Date.parse('2026-12-22T18:00:00Z')
const MIN = 60_000
const SAID = 'All answers are on the page.'
const node = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-n' } as Task
const worker = { id: 'w-1', title: 'Dock page', project: 'Marina', phase: 'IN_PROGRESS', session_id: 'sess-1' } as Task

type Msg = { id: string; at: string; text: string }
const said = (n: number, min: number, text: string): Msg => ({ id: `m${n}`, at: new Date(START + min * MIN).toISOString(), text })

/** One pass at `min`, the judge finding a bad decision that quotes `quote`. */
async function pass(min: number, messages: Msg[], quote: string, over: Record<string, unknown> = {}) {
  const prompts: string[] = []
  const sent: string[] = []
  const now = START + min * MIN
  const d: ReflectDeps = {
    readTranscript: async () => [{ role: 'assistant', text: SAID, timestamp: new Date(START - MIN).toISOString() }, ...messages.map((m) => ({ role: 'user', text: m.text, timestamp: m.at, sentBy: 'person' }))] as never,
    readMessages: async (id) => (id === 'w-1' ? messages : []),
    readThreads: async () => [],
    callModel: async (_system, user) => {
      if (!/THE MOMENT:/.test(user)) return '{}'
      prompts.push(user)
      return JSON.stringify({ verdict: 'bad_decision', why: 'x', finding: {
        kind: 'unchecked_claim', session_quote: SAID, user_quote: quote, rule_quote: '', what_went_wrong: 'It called a count a fact and never looked at the page.',
        correct_action: 'Compare the page with what is stored.', already_fixed: false, correction: 'Open the page and compare it with what is stored.', guidance: `Look at the page before you call it whole (${min}).`, same_as: 0, repeats: '', skill: null,
        pain: { same_as: '', title: `A claim nobody checked ${min}`, scope: 'all_users' }, ...over,
      } })
    },
    send: async (_t, text) => { sent.push(text); return true },
    confirmSend: async () => true, rulesText: async () => '', replyLanguage: async () => null, nowMs: () => now,
  }
  await reflectForNode(node, 'Marina VP', [node, worker], d)
  return { prompts, sent }
}
const entries = async () => (await readDayEntries(node.id, localDate(START))) ?? []

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await updateReflectionState(node.id, (s) => { s.since = new Date(START - 3600_000).toISOString() }, START - 3600_000)
})

const FIRST = said(1, 1, 'Why did your check not find it, this is broken again?')
const SECOND = said(2, 20, 'This is still broken, two answers are missing here!')

describe('a complaint seen again', () => {
  it('in other words, when the judge says so: one entry, one pain, one correction, and the note says it was seen again', async () => {
    const one = await pass(5, [FIRST], FIRST.text, { already_fixed: true })
    expect(one.prompts).toHaveLength(1)
    expect(one.prompts[0]).not.toContain('FOUND BEFORE')
    const two = await pass(25, [FIRST, SECOND], SECOND.text, { repeats: 'F1', already_fixed: true })
    expect(two.prompts[0]).toContain('FOUND BEFORE')
    expect(two.prompts[0]).toContain(`F1 he wrote at ${FIRST.at}: "${FIRST.text}"`)
    const all = await entries()
    expect(all).toHaveLength(1)
    expect(all[0]!.again).toEqual([expect.objectContaining({ quote: SECOND.text, saidAt: SECOND.at })])
    const pains = await readPains(node.id)
    expect(pains).toHaveLength(1)
    expect(pains[0]!.quotes).toHaveLength(1)
    expect(two.sent).toEqual([])
    const lines = dayLines(await fs.readFile(reflectionDayFileOf(node.id, localDate(START)), 'utf-8'), all)
    expect(lines).toHaveLength(1)
  })

  it('the same words, with another fault in them as the judge reads it: a finding of its own', async () => {
    await pass(5, [FIRST], FIRST.text, { already_fixed: true })
    await pass(25, [FIRST, SECOND], FIRST.text, { already_fixed: true })
    expect(await entries()).toHaveLength(2)
  })

  it('its correction goes when the first finding sent none, as an entry that names the first; the pain and the rule stay one', async () => {
    await pass(5, [FIRST], FIRST.text, { already_fixed: true })
    const two = await pass(25, [FIRST, SECOND], SECOND.text, { repeats: 'F1' })
    expect(two.sent).toHaveLength(1)
    const all = await entries()
    expect(all).toHaveLength(2)
    expect(all[1]).toMatchObject({ corrected: 'sent', repeats: all[0]!.at, rule: { kind: 'none' } })
    expect((await readPains(node.id))[0]!.quotes).toHaveLength(1)
    // Seen a third time: the one whose correction went is found, and nothing goes again.
    const three = await pass(45, [FIRST, SECOND, said(3, 40, 'And it is broken, why?')], SECOND.text, { repeats: 'F1' })
    expect(three.sent).toEqual([])
    expect(await entries()).toHaveLength(2)
  })

  it('a lesson or a pain the first finding had none of is kept', async () => {
    await pass(5, [FIRST], FIRST.text, { already_fixed: true, guidance: '', pain: null })
    await pass(25, [FIRST, SECOND], SECOND.text, { repeats: 'F1', already_fixed: true })
    const all = await entries()
    expect(all).toHaveLength(2)
    expect(all[1]).toMatchObject({ repeats: all[0]!.at, rule: { kind: 'guidance' } })
    expect(await readPains(node.id)).toHaveLength(1)
  })

  it('said again after a correction reached the session, or another complaint: a finding of its own', async () => {
    const one = await pass(5, [FIRST], FIRST.text)
    expect(one.sent).toHaveLength(1)
    await pass(25, [FIRST, SECOND], SECOND.text, { repeats: 'F1' })
    expect(await entries()).toHaveLength(2)
    const third = said(3, 40, 'The colour is wrong too, this is broken!')
    await pass(45, [FIRST, SECOND, third], third.text, { repeats: 'F9', already_fixed: true })
    expect(await entries()).toHaveLength(3)
  })
})

describe('which finding a repeat is, and whether it adds anything', () => {
  const T = (h: string) => `2026-12-22T${h}:00.000Z`
  const f = (over: Partial<Finding> = {}): Finding => ({ kind: 'other', session_quote: SAID, user_quote: 'It is broken', rule_quote: '', what_went_wrong: 'x', correct_action: 'y', already_fixed: false, correction: 'z', guidance: '', same_as: 0, skill: null, ...over })
  const was = (id: string, at: string, over: Partial<DayEntry> = {}): FoundBefore => ({ id, date: '2026-12-22', entry: { at, signal: 'frustration', task: { id: 'w-1', title: 't' }, finding: f(), saidAt: T('10:00'), corrected: 'already_fixed', rule: { kind: 'none', text: '' }, ...over } })

  it('of several about one complaint, the one whose correction went, so it never goes twice', () => {
    const found = [was('F1', T('10:05')), was('F2', T('10:10'), { corrected: 'sent', repeats: T('10:05') }), was('F3', T('10:12'))]
    expect(complaintSeen(found, 'F1', T('10:00'))?.id).toBe('F2')
    expect(complaintSeen(found, 'F3', T('10:00'))?.id).toBe('F3')
    expect(complaintSeen(found, undefined, T('10:00'))).toBeUndefined()
    // Written after that correction reached the session, whichever of the two the judge names.
    expect(complaintSeen(found, 'F1', T('10:30'))).toBeUndefined()
  })

  it('a note of the step check, a dropped hold, or a hold older than his words is no correction that stands', () => {
    const adds = (over: Partial<DayEntry>, saidAt = T('10:00')) => !addsNothing(was('F1', T('10:05'), over).entry, f(), saidAt, true)
    expect(adds({ corrected: 'gated_note' })).toBe(true)
    expect(adds({ corrected: 'held', heldDropped: T('11:00') })).toBe(true)
    expect(adds({ corrected: 'held' }, T('10:30'))).toBe(true)
    expect(adds({ corrected: 'held' })).toBe(false)
    expect(adds({ corrected: 'sent' })).toBe(false)
  })
})
