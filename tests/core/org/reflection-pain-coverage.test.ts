/**
 * A pain that shows no rule gets the one that covers it, by the model's reading, once a day (2026-12-25: 93 of a lead's
 * 163 pains showed none though its guidance said most of them). One nothing covers keeps showing none. Invented data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-pain-coverage'))

import type { Task } from '../../../src/core/types.js'
import { USER_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { coverPains, readCoverage } from '../../../src/core/org/reflection/pain-coverage.js'
import { addComplaint, renderPain, statusOf, type PainEntry } from '../../../src/core/org/reflection/pains.js'
import { readPains, updatePains } from '../../../src/core/org/reflection/pains-store.js'
import { guidanceFileOf, renderGuidance } from '../../../src/core/org/reflection/records.js'

const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS' } as Task
const evening = (day = 0) => { const d = new Date('2026-12-20T20:00:00Z'); d.setHours(21, 0, 0, 0); return d.getTime() + day * 24 * 3600_000 }
const pain = (id: string, title: string, over: Partial<PainEntry> = {}): PainEntry => ({
  ...addComplaint([], { sameAs: '', title, scope: 'all_users', kind: 'other', quote: { at: '2026-12-19T10:00:00Z', text: 'x', taskId: 'w-1' }, rootCause: 'why' }).entries[0]!, id, ...over,
})
const RULES = ['Name the source of a number.', 'Ask one question a card.']

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', RULES.map((text) => ({ text, from: 'x', date: '2026-12-01' }))))
})

describe('the rule of a pain that shows none', () => {
  it('is the one the model names; a pain with a rule, a waiting lesson or a person\'s hand is not asked about, and none is asked twice in a week', async () => {
    const own = { where: 'docs/x.md', text: 'A rule of its own.' }
    await updatePains(vp.id, vp.title, () => [
      pain('pn-a', 'Two questions on one card'), pain('pn-b', 'The page is slow'), pain('pn-c', 'Has one', { rule: own, test: { file: 'a.test.ts', name: 'x' } }),
      pain('pn-d', 'Waits', { lesson: 'A lesson.', guard: { kind: 'audit' } }), pain('pn-e', 'By hand', { changedBy: 'someone' } as Partial<PainEntry>),
    ], evening())
    const asked: string[] = []
    const model = async (_s: string, user: string) => { asked.push(user); return '{"covered":[{"pain":"P1","rule":2},{"pain":"P9","rule":1},{"pain":"P2","rule":77}],"habit":["P1","P77"]}' }
    const noon = new Date(evening()); noon.setHours(12)
    expect(await coverPains(vp, vp.title, model, noon.getTime())).toBe(0)
    expect(asked).toHaveLength(0)
    expect(await coverPains(vp, vp.title, model, evening())).toBe(1)
    expect(asked[0]).toContain('P1 Two questions on one card')
    expect(asked[0]).toContain('P2 The page is slow')
    expect(asked[0]).not.toMatch(/Has one|Waits/)
    const now = Object.fromEntries((await readPains(vp.id)).map((e) => [e.id, e.rule]))
    expect(now).toEqual({ 'pn-a': { where: 'guidance.md', text: RULES[1] }, 'pn-b': undefined, 'pn-c': own, 'pn-d': undefined, 'pn-e': undefined })
    // One about how an agent went about it asks for no test of anyone; what was read is kept, so it is read once.
    expect(Object.fromEntries((await readPains(vp.id)).map((e) => [e.id, [e.habit, statusOf(e)]]))).toEqual({
      'pn-a': [true, 'rule_only'], 'pn-b': [false, 'unowned'], 'pn-c': [undefined, 'unowned'], 'pn-d': [undefined, 'unowned'], 'pn-e': [false, 'unowned'],
    })
    expect(await coverPains(vp, vp.title, model, evening(1))).toBe(0)
    expect(asked).toHaveLength(1)
    await coverPains(vp, vp.title, async (_s, user) => { asked.push(user); return '{"covered":[]}' }, evening(8))
    expect(asked[1]).toContain('P1 The page is slow')
  })

  it('a rule matched so gives way to a complaint\'s own, and is asked about again once its line is gone', async () => {
    await updatePains(vp.id, vp.title, () => [pain('pn-a', 'Two questions on one card')], evening())
    await coverPains(vp, vp.title, async () => '{"covered":[{"pain":"P1","rule":2}]}', evening())
    const [found] = await readPains(vp.id)
    expect(found).toMatchObject({ rule: { text: RULES[1] }, ruleFound: true })
    const own = { where: 'guidance.md', text: 'Its own rule.' }
    const next = addComplaint([found!], { sameAs: 'pn-a', title: 'x', scope: 'all_users', kind: 'other', quote: { at: '2026-12-21T10:00:00Z', text: 'again', taskId: 'w-1' }, rule: own }).entries[0]!
    expect(next.rule).toEqual(own)
    expect(next.ruleFound).toBeUndefined()
    // The line left the guidance: the next evening asks at once, and none covering it shows none.
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', [{ text: RULES[0]!, from: 'x', date: '2026-12-01' }]))
    await coverPains(vp, vp.title, async () => '{"covered":[]}', evening(1))
    expect((await readPains(vp.id))[0]!.rule).toBeUndefined()
  })

  it('a person\'s change made while the model reads stands; a model that is down costs three calls an evening', async () => {
    await updatePains(vp.id, vp.title, () => [pain('pn-a', 'Two questions on one card')], evening())
    let calls = 0
    for (let i = 0; i < 6; i++) await coverPains(vp, vp.title, async () => { calls++; throw new Error('down') }, evening()).catch(() => {})
    expect(calls).toBe(3)
    await coverPains(vp, vp.title, async () => {
      await updatePains(vp.id, vp.title, (all) => all.map((e) => ({ ...e, changedBy: 'someone' })), evening(1))
      return '{"covered":[{"pain":"P1","rule":2}]}'
    }, evening(1))
    expect((await readPains(vp.id))[0]!.rule).toBeUndefined()
  })

  it('a lesson still waiting is read for habit only: once it is dropped, the rule is looked for at once', async () => {
    await updatePains(vp.id, vp.title, () => [pain('pn-a', 'Two questions on one card', { lesson: 'A lesson.' })], evening())
    const both = async () => '{"covered":[{"pain":"P1","rule":2}],"habit":["P1"]}'
    expect(await coverPains(vp, vp.title, both, evening())).toBe(0)
    expect((await readPains(vp.id))[0]).toMatchObject({ habit: true, lesson: 'A lesson.' })
    await updatePains(vp.id, vp.title, (all) => all.map(({ lesson: _, ...e }) => e), evening(1))
    expect(await coverPains(vp, vp.title, both, evening(1))).toBe(1)
  })

  it('a lead with no guidance file yet is read beside the user\'s own rules', async () => {
    await fs.rm(guidanceFileOf(vp.id))
    await fs.mkdir(path.dirname(USER_FILE), { recursive: true })
    await fs.writeFile(USER_FILE, '- Say the source of a number.\n')
    await updatePains(vp.id, vp.title, () => [pain('pn-a', 'A number came from nowhere')], evening())
    expect(await coverPains(vp, vp.title, async () => '{"covered":[{"pain":"P1","rule":1}],"habit":["P1"]}', evening())).toBe(1)
    expect(statusOf((await readPains(vp.id))[0]!)).toBe('rule_only')
  })

  it('a pain about how an agent went about it asks for no test, until a test or a complaint about the product says otherwise', () => {
    const r = { sameAs: '', title: 'It mixed the draft with what is live', scope: 'all_users' as const, kind: 'other', quote: { at: '2026-12-19T10:00:00Z', text: 'x', taskId: 'w-1' }, rule: { where: 'guidance.md', text: RULES[0]! } }
    const habit = addComplaint([], { ...r, habit: true }).entries[0]!
    expect(statusOf(habit)).toBe('rule_only')
    expect(renderPain(habit)).toContain('no test is asked')
    expect(statusOf(addComplaint([], r).entries[0]!)).toBe('unowned')
    expect(statusOf({ ...habit, status: 'live', test: { file: 'a.test.ts', name: 'x' } })).toBe('live')
    const again = (of: PainEntry, about: boolean | undefined, text: string) => addComplaint([of], { ...r, sameAs: of.id, quote: { ...r.quote, text }, habit: about }).entries[0]!
    expect(statusOf(again(habit, undefined, 'y'))).toBe('rule_only')
    // A habit complaint filed under a pain not read yet leaves it to be read.
    expect(again(addComplaint([], r).entries[0]!, true, 'y').habit).toBeUndefined()
    const product = again(habit, false, 'the page lost it')
    expect(statusOf(product)).toBe('unowned')
    expect(statusOf(again(product, true, 'z'))).toBe('unowned')
  })

  it('an answer that cannot be read holds up no other pain, and one with no habit list says nothing of any', async () => {
    await updatePains(vp.id, vp.title, () => Array.from({ length: 45 }, (_, i) => pain(`pn-${i}`, `Pain ${i}`)), evening())
    await expect(coverPains(vp, vp.title, async (_s, user) => (user.includes('P1 Pain 0\n') || user.includes('P1 Pain 0 ') ? 'no' : '{"covered":[{"pain":"P1","rule":1}]}'), evening())).rejects.toThrow('could not be read')
    const all = await readPains(vp.id)
    expect(all.filter((e) => e.rule).map((e) => e.id)).toEqual(['pn-40'])
    expect(all.every((e) => e.habit === undefined)).toBe(true)
  })

  it('an answer that cannot be read changes nothing, and is asked again the next pass', async () => {
    await updatePains(vp.id, vp.title, () => [pain('pn-a', 'Two questions on one card')], evening())
    await expect(coverPains(vp, vp.title, async () => 'no', evening())).rejects.toThrow('could not be read')
    expect(await coverPains(vp, vp.title, async () => '{"covered":[{"pain":"P1","rule":2}]}', evening())).toBe(1)
    expect(readCoverage('{"covered":"all"}', 1, 1)).toBeNull()
  })
})
