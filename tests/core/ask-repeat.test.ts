/**
 * The lookup of a decision he answered on a card (src/core/ask-repeat.ts): how his answer is read
 * from a thread record, the certainty levels (id, words, alike), the 7-day window, the privacy rule
 * on the lookup's inputs, and the line's text and bytes. Pure parts only; the doors are held by
 * tests/e2e/ask-repeat-answered.test.ts. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { answersOn, privacyAllows, repeatIn, repeatLevel, repeatLine, type HisAnswer } from '../../src/core/ask-repeat.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'

const NOW = Date.parse('2026-06-10T12:00:00.000Z')
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString()
const ASK = 'Water the tomato beds tonight, or wait for the forecast rain to do it?'

/** A card of node `node` he answered `minAgo` hours ago with `chose`, the card still holding that decision. */
function answeredCard(over: Partial<OrgThread> = {}, msg: Record<string, unknown> = {}): OrgThread {
  return {
    id: 'th-a1b2c3', title: 'Tomato beds watering', ask: ASK, state: 'working', askId: 'ak-11aa22', createdAt: ago(30), updatedAt: ago(20),
    messages: [{ id: 'tm-0a0b0c', at: ago(20), text: 'Wait for the rain', via: 'follow-up', delivery: { state: 'delivered', at: ago(20) }, answers: { ask_id: 'ak-11aa22' }, ...msg }],
    ...over,
  } as OrgThread
}

const answer = (over: Partial<HisAnswer> = {}): HisAnswer => ({
  node: 'node-a', threadId: 'th-a1b2c3', title: 'Tomato beds watering', ask: ASK, askId: 'ak-11aa22', certain: true,
  chose: 'Wait for the rain', at: ago(20), tasks: ['node-a'], ...over,
})

describe('his answer, read from the thread record', () => {
  it('his press on a card that still holds the decision: the card\'s question and his words', () => {
    const [a] = answersOn('node-a', [answeredCard()])
    expect(a).toMatchObject({ node: 'node-a', threadId: 'th-a1b2c3', ask: ASK, askId: 'ak-11aa22', certain: true, chose: 'Wait for the rain', tasks: ['node-a'] })
  })

  it('the task\'s own question held on the card: its words as placed', () => {
    const t = answeredCard({ askId: undefined, reportAsk: { id: 'ask-77cc88', at: ago(25), ask: 'Mulch the strawberries now?' } }, { answers: { ask_id: 'ask-77cc88' } })
    expect(answersOn('node-a', [t])[0]).toMatchObject({ ask: 'Mulch the strawberries now?', askId: 'ask-77cc88', certain: true })
  })

  it.each([
    ['a session\'s reply', {}, { delivery: { state: 'delivered', at: ago(20), by: 'task:node-b' } }],
    ['an agent\'s press (automation, a test run)', {}, { delivery: { state: 'delivered', at: ago(20), by: 'agent' } }],
    ['an import filed as his', {}, { via: 'import' }],
    ['a stale press', {}, { answers: { ask_id: 'ak-11aa22', stale: true } }],
    ['no decision named', {}, { answers: undefined }],
    ['the card asks another decision now', { askId: 'ak-99ff00' }, {}],
    ['a letter\'s card', { letter: { id: 'lt-1' } }, {}],
    ['a Board choice\'s card', { choice: { id: 'ch-1' } }, {}],
    ['a pointer to another task\'s ask', { askOwner: { task: 'node-c' } }, {}],
    ['a card moved away', { movedTo: { task: 'node-c', title: 'x', at: ago(1), by: 'human' } }, {}],
  ])('%s: no answer of his', (_name, over, msg) => {
    expect(answersOn('node-a', [answeredCard(over as Partial<OrgThread>, msg)])).toEqual([])
  })

  it('an id given by likeness of words is held, but not for certain', () => {
    expect(answersOn('node-a', [answeredCard({ askIdByWords: 'ak-11aa22' })])[0]?.certain).toBe(false)
  })

  it('kept per parsed list: the same list is read once', () => {
    const list = [answeredCard()]
    expect(answersOn('node-a', list)).toBe(answersOn('node-a', list))
  })
})

describe('how sure the new ask repeats it', () => {
  it('id: the decision id the card held for certain', () => {
    expect(repeatLevel({ text: 'Something else entirely about compost', decisionId: 'ak-11aa22' }, answer())).toBe('id')
    expect(repeatLevel({ text: 'Something else entirely about compost', decisionId: 'ak-11aa22' }, answer({ certain: false }))).toBeNull()
  })

  it('words: the same question word for word (case and spaces aside), his choice among the new choices', () => {
    expect(repeatLevel({ text: `  ${ASK.toUpperCase()} ` }, answer())).toBe('words')
    expect(repeatLevel({ text: ASK, options: ['Water tonight', 'wait for the RAIN'] }, answer())).toBe('words')
    // Other choices than his: only alike.
    expect(repeatLevel({ text: ASK, options: ['Water tonight', 'Water at dawn'] }, answer())).toBe('alike')
  })

  it('a wording read exactly (a card\'s summary): never alike', () => {
    expect(repeatLevel({ text: 'Should we water the tomato beds tonight, or wait for the forecast rain to do it for us?', exact: true }, answer())).toBeNull()
    expect(repeatLevel({ text: ASK, exact: true }, answer())).toBe('words')
  })

  it('alike: words alike, never more', () => {
    expect(repeatLevel({ text: 'Should we water the tomato beds tonight, or wait for the forecast rain to do it for us?' }, answer())).toBe('alike')
  })

  it.each([
    'Do not water the tomato beds tonight, or wait for the forecast rain to do it?',
    'Order more seed potatoes for the north plot?',
  ])('another decision: nothing (%s)', (text) => {
    expect(repeatLevel({ text }, answer())).toBeNull()
  })

  it('the surest first, then the newest; none older than 7 days', () => {
    const older = answer({ threadId: 'th-000001', at: ago(40) })
    const newer = answer({ threadId: 'th-000002', at: ago(2) })
    expect(repeatIn({ text: ASK }, [older, newer], NOW)?.answer.threadId).toBe('th-000002')
    const byId = answer({ threadId: 'th-000003', askId: 'ak-33cc44', ask: 'Different words', at: ago(50) })
    expect(repeatIn({ text: ASK, decisionId: 'ak-33cc44' }, [newer, byId], NOW)?.answer.threadId).toBe('th-000003')
    expect(repeatIn({ text: ASK }, [answer({ at: ago(7 * 24 + 1) })], NOW)).toBeNull()
    expect(repeatIn({ text: ASK }, [answer({ at: ago(7 * 24 - 1) })], NOW)?.level).toBe('words')
  })
})

describe('the privacy rule, on the lookup\'s inputs', () => {
  const PROJECTS = { Garden: { source: 'local' as const }, Allotment: { source: 'tracker' as never } }
  const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, project: 'Garden', source: 'local', ...over } as Task)
  const byId = (...ts: Task[]) => new Map(ts.map((t) => [t.id, t] as const))

  it('both sides plain, one area: allowed', () => {
    expect(privacyAllows(task('w'), { tasks: ['node-a'] }, byId(task('w'), task('node-a')), PROJECTS)).toBe(true)
  })

  it('(a) a private writer is never told; a private card task\'s words never cross', () => {
    const held = { sync_hold: { target: 'tracker', state: 'chosen', by: 'user', reason: 'Kept local', at: ago(1) } } as Partial<Task>
    expect(privacyAllows(task('w', held), { tasks: ['node-a'] }, byId(task('w', held), task('node-a')), PROJECTS)).toBe(false)
    expect(privacyAllows(task('w'), { tasks: ['node-a', 'sub'] }, byId(task('w'), task('node-a'), task('sub', held)), PROJECTS)).toBe(false)
    // A local task in a project that syncs is local on purpose: private too.
    expect(privacyAllows(task('w'), { tasks: ['node-a'] }, byId(task('w'), task('node-a', { project: 'Allotment', source: 'local' })), PROJECTS)).toBe(false)
  })

  it('(b) words from a project that syncs nowhere never reach a task that syncs out; the other way is allowed', () => {
    const out = task('w', { project: 'Allotment', source: 'tracker' as never })
    expect(privacyAllows(out, { tasks: ['node-a'] }, byId(out, task('node-a')), PROJECTS)).toBe(false)
    const outNode = task('node-a', { project: 'Allotment', source: 'tracker' as never })
    expect(privacyAllows(task('w'), { tasks: ['node-a'] }, byId(task('w'), outNode), PROJECTS)).toBe(true)
  })

  it('another area, or a card task gone from the store: nothing', () => {
    expect(privacyAllows(task('w'), { tasks: ['node-a'] }, byId(task('w'), task('node-a', { router_area_id: 'home' } as never)), PROJECTS)).toBe(false)
    expect(privacyAllows(task('w'), { tasks: ['gone'] }, byId(task('w')), PROJECTS)).toBe(false)
  })
})

describe('the line', () => {
  it('names the card, its node, when, and his choice; one line, bytes bounded (English)', () => {
    const line = repeatLine({ level: 'words', answer: answer({ node: '5f0c2a8e-1111-4222-8333-444455556666' }) }, 'Vegetable garden lead')
    expect(line).toContain('"Tomato beds watering" of Vegetable garden lead (5f0c2a8e-1111-4222-8333-444455556666)')
    expect(line).toContain(`at ${ago(20).slice(5, 16).replace('T', ' ')} UTC: he chose "Wait for the rain"`)
    expect(line).not.toContain('\n')
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(520)
  })

  it('CJK words: bytes bounded', () => {
    // "Tomato beds watering" and "wait for the rain", in Chinese (test data only).
    const zh = answer({ node: '5f0c2a8e-1111-4222-8333-444455556666', title: '\u756a\u8304\u82d7\u5e8a\u6d47\u6c34', chose: '\u7b49\u96e8\u81ea\u5df1\u6d47' })
    const line = repeatLine({ level: 'alike', answer: zh }, '\u83dc\u56ed\u8d1f\u8d23\u4eba')
    expect(line).toContain('\u7b49\u96e8\u81ea\u5df1\u6d47')
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(560)
  })
})
