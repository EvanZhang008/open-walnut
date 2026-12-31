/**
 * The lookup of a decision he answered on a card (src/core/ask-repeat.ts): how his answer is read
 * from a thread record, that a write names it by its id alone, the 7-day window, the privacy rule
 * on the lookup's inputs, and the line's text and bytes. Pure parts only; the doors are held by
 * tests/e2e/ask-repeat-answered.test.ts. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { answerNamed, answersFor, answersOn, inWindow, namesAnswered, privacyAllows, repeatLine, type HisAnswer } from '../../src/core/ask-repeat.js'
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
  node: 'node-a', threadId: 'th-a1b2c3', title: 'Tomato beds watering', ask: ASK, decision: 'ak-11aa22', certain: true,
  chose: 'Wait for the rain', at: ago(20), tasks: ['node-a'], ...over,
})

describe('his answer, read from the thread record', () => {
  it('his press on a card that still holds the decision: the card\'s question and his words', () => {
    const [a] = answersOn('node-a', [answeredCard()])
    expect(a).toMatchObject({ node: 'node-a', threadId: 'th-a1b2c3', ask: ASK, decision: 'ak-11aa22', certain: true, chose: 'Wait for the rain', tasks: ['node-a'] })
  })

  it('the task\'s own question held on the card: its words as placed', () => {
    const t = answeredCard({ askId: undefined, reportAsk: { id: 'ask-77cc88', at: ago(25), ask: 'Mulch the strawberries now?' } }, { answers: { ask_id: 'ask-77cc88' } })
    expect(answersOn('node-a', [t])[0]).toMatchObject({ ask: 'Mulch the strawberries now?', decision: 'ask-77cc88', certain: true })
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
    ['a card that waits on him again', { state: 'needs' }, {}],
    ['a card that asked again after his words (a reworded ask keeps its id)', { needsAt: ago(10) }, {}],
    ['he asked back', {}, { text: 'Which beds do you mean?' }],
    // "Which beds?" ending in the full-width mark (test data only).
    ['he asked back, the full-width mark', {}, { text: '\u54ea\u51e0\u5757\u5730\uff1f' }],
    ['words typed in one box of the card', {}, { re: 'ta-0000aa' }],
  ])('%s: no answer of his', (_name, over, msg) => {
    expect(answersOn('node-a', [answeredCard(over as Partial<OrgThread>, msg)])).toEqual([])
  })

  it('asked before his words and not since: his answer', () => {
    expect(answersOn('node-a', [answeredCard({ needsAt: ago(25) })])).toHaveLength(1)
  })

  it('an id given by likeness of words is held, but not for certain', () => {
    expect(answersOn('node-a', [answeredCard({ askIdByWords: 'ak-11aa22' })])[0]?.certain).toBe(false)
  })

  describe('asked anew on another card of the same task', () => {
    const OPTIONS = ['Water tonight', 'Wait for the rain'].map((label) => ({ label }))
    /** He picked there: his message keeps the question and choices it took off the card. */
    const first = answeredCard({}, { took: { ask: ASK, askId: 'ak-11aa22', needsAt: ago(25), options: OPTIONS } })
    const second = (over: Partial<OrgThread> = {}) => ({ id: 'th-d4e5f6', title: 'No rain came', state: 'needs', ask: ASK, options: OPTIONS, askId: 'ak-33cc44', needsAt: ago(5), createdAt: ago(6), updatedAt: ago(5), messages: [], ...over }) as unknown as OrgThread
    it.each<[string, Partial<OrgThread>, boolean]>([
      ['the same question and choices, later: his old answer is void', {}, false],
      ['the same id, held for certain, in other words', { ask: 'Do the tomatoes need the hose now?', askId: 'ak-11aa22' }, false],
      ['that id by likeness of words only', { ask: 'Do the tomatoes need the hose now?', askId: 'ak-11aa22', askIdByWords: 'apart:ak-11aa22' }, true],
      ['asked before he answered', { needsAt: ago(22) }, true],
      ['other choices', { options: [{ label: 'Water at dawn' }, { label: 'Leave them' }] } as Partial<OrgThread>, true],
      ['closed since', { closed: { at: ago(1), by: 'human' } } as Partial<OrgThread>, true],
      ['it waits on him no more', { state: 'working' }, true],
    ])('%s', (_name, over, stands) => {
      expect(answersOn('node-a', [first, second(over)]).map((a) => a.threadId)).toEqual(stands ? ['th-a1b2c3'] : [])
    })
  })

  it('kept per parsed list: the same list is read once', () => {
    const list = [answeredCard()]
    expect(answersOn('node-a', list)).toBe(answersOn('node-a', list))
  })
})

describe('a write names the decision he answered', () => {
  it('by the id the card held for certain, said by its writer', () => {
    expect(namesAnswered({ id: 'ak-11aa22', said: true }, answer())).toBe(true)
    // Walnut minted these in lower case; a writer may send another.
    expect(namesAnswered({ id: 'ASK-11AA22', said: true }, answer({ decision: 'ask-11aa22' }))).toBe(true)
  })

  it('with no id, by the very same words on the writer\'s own card that he answered or wrote back to', () => {
    const again = { words: ` ${ASK.toUpperCase()}` }
    expect(namesAnswered(again, answer({ own: true, pick: 'Wait for the rain' }))).toBe(true)
    expect(namesAnswered(again, answer({ own: true, marked: true, certain: false }))).toBe(true)
    expect(namesAnswered(again, answer({ own: true })), 'words of his nobody marked').toBe(true)
    for (const over of [{ pick: 'Wait for the rain' }, { own: true as const, acked: true as const }, { own: true as const, pick: 'Wait for the rain', ask: `${ASK} Or on Friday?` }]) expect(namesAnswered(again, answer(over))).toBe(false)
  })

  it.each<[string, { id?: string | null; said?: boolean }, Partial<HisAnswer>]>([
    ['an id the card had by likeness of words', { id: 'ak-11aa22', said: true }, { certain: false }],
    ['an id Walnut kept for the writer, not its own word', { id: 'ak-11aa22' }, {}],
    ['another id', { id: 'ak-99ff00', said: true }, {}],
    ['no id', { said: true }, {}],
    ['a card that holds none', { id: '', said: true }, { decision: '' }],
  ])('not by %s', (_name, named, over) => {
    expect(namesAnswered(named, answer(over))).toBe(false)
  })

  it('the newest answer to it in the last 7 days', () => {
    const named = { id: 'ak-11aa22', said: true }
    const older = answer({ threadId: 'th-000001', at: ago(40) })
    const newer = answer({ threadId: 'th-000002', at: ago(2) })
    const other = answer({ threadId: 'th-000003', decision: 'ak-33cc44', at: ago(1) })
    expect(answerNamed(named, [older, newer, other], NOW)?.threadId).toBe('th-000002')
    expect(answerNamed(named, [answer({ at: ago(7 * 24 + 1) })], NOW)).toBeNull()
    expect(answerNamed(named, [answer({ at: ago(7 * 24 - 1) })], NOW)?.threadId).toBe('th-a1b2c3')
  })

  it('an answer dated ahead, or with no time, is in no window', () => {
    for (const at of [ago(-1), 'not a time']) expect(inWindow(answer({ at }), NOW)).toBe(false)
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

  it('an answer on the writer\'s own Threads needs no such rule, and says it is its own', () => {
    const all = [answer({ node: 'w', threadId: 'th-00000a', tasks: ['w'], pick: 'Wait for the rain', options: ['Water now', 'Wait for the rain'] }), answer({ node: 'node-a', threadId: 'th-00000b' })]
    expect(answersFor(task('w'), all, byId(task('w'), task('node-a')), PROJECTS).map((a) => [a.threadId, a.own])).toEqual([['th-00000a', true], ['th-00000b', undefined]])
    // Words of his that pick nothing, written to the writer: told to it too, answered or not.
    const CHOICES = ['Water now', 'Wait for the rain'], mine = (over: Partial<HisAnswer>) => answer({ node: 'w', threadId: 'th-00000d', tasks: ['w'], ...over })
    for (const over of [{ options: CHOICES }, { options: CHOICES, unanswered: true as const }, { options: [] }, {}]) expect(answersFor(task('w'), [mine(over)], byId(task('w')), PROJECTS).map((a) => a.own)).toEqual([true])
    // His Acknowledge said nothing: told to a task that writes for it alone.
    expect(answersFor(task('w'), [mine({ options: CHOICES, acked: true })], byId(task('w')), PROJECTS)).toEqual([])
    expect(answersFor(task('w'), [mine({ options: CHOICES, acked: true })], byId(task('w'), task('node-a')), PROJECTS, 'node-a').map((a) => a.own)).toEqual([true])
    // The privacy rule still runs on another's; the shared list is never marked.
    expect(answersFor(task('w'), all, byId(task('w'), task('node-a', { router_area_id: 'home' } as never)), PROJECTS).map((a) => a.threadId)).toEqual(['th-00000a'])
    expect(all.some((a) => a.own)).toBe(false)
  })

  it('another area, or a card task gone from the store: nothing', () => {
    expect(privacyAllows(task('w'), { tasks: ['node-a'] }, byId(task('w'), task('node-a', { router_area_id: 'home' } as never)), PROJECTS)).toBe(false)
    expect(privacyAllows(task('w'), { tasks: ['gone'] }, byId(task('w')), PROJECTS)).toBe(false)
  })
})

describe('the line', () => {
  const answerOf = answer
  it('names his choice alone: the option, or what he typed without the frame a card sends it in (2026-12-27)', () => {
    const framed = (choice: string) => `Answer to "${ASK}": ${choice}`
    for (const [a, said] of [[answer({ chose: framed('Leave them'), pick: 'Leave them' }), 'he chose "Leave them"'], [answer({ chose: framed('Only the south row') }), 'wrote: "Only the south row"']] as const) {
      const line = repeatLine(a, 'Vegetable garden lead')
      expect(line).toContain(said)
      expect(line).not.toContain('Answer to')
      console.info(`REFUSAL ${Buffer.byteLength(line)} bytes: ${line}`)
    }
  })

  // 2026-12-27: a reply typed under a question that only put off the decision was told as `he chose`; and a condition under a
  // choice was cut off at 80 characters.
  it('words of his that pick no choice are quoted, with no word on what they decide; a long condition stays whole', () => {
    const wait = answer({ chose: 'wait, let me think about it first' }), at = `${ago(20).slice(5, 16).replace('T', ' ')} UTC`
    const line = repeatLine(wait, 'Vegetable garden lead', true, undefined, ASK, 'sent again as it is, it goes through')
    expect(line).toBe(`The user was asked this on card ${wait.threadId} of ${wait.node} at ${at} and wrote: "wait, let me think about it first". Act on that, or ask again if it still needs them: sent again as it is, it goes through.`)
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(250)
    // Asked in other words, the card's question is named; long words are cut, with the call that reads them whole.
    expect(repeatLine(wait, 'Vegetable garden lead', true, undefined, 'Water the beds today?')).toContain(`was asked "${ASK}" on card`)
    expect(repeatLine(answer({ chose: 'by hand '.repeat(60) }), 'Vegetable garden lead')).toContain(`..." (whole: thread_get {"id":"${wait.threadId}"`)
    expect(repeatLine(answer({ chose: 'Acknowledged', acked: true }), 'Vegetable garden lead')).toContain('and acknowledged it with no choice. Act on that')
    console.info(`REFUSAL typed ${Buffer.byteLength(line)} bytes: ${line}`)
    const condition = `Wait for the rain\nbut only if the forecast still says rain at six, and ${'water the two beds by the wall by hand '.repeat(3)}first`
    const whole = repeatLine(answer({ chose: condition, pick: 'Wait for the rain' }), 'Vegetable garden lead')
    expect(whole).toContain('by hand first"')
  })
  it('a card closed on his words: its reader is told them and judges, one who may not be told them learns where they are, and a close with no words says he answered nothing', () => {
    const shut = answer({ chose: 'The late sowing. And close this card', closed: true }), line = repeatLine(shut, 'Vegetable garden lead')
    expect(line).toContain('He wrote: "The late sowing. And close this card"')
    expect(line).not.toContain('without')
    const kept = repeatLine(shut, 'Vegetable garden lead', false)
    expect(kept).not.toContain('sowing')
    expect(kept).toContain(shut.threadId)
    expect(repeatLine(answer({ chose: '', closed: true }), 'Vegetable garden lead')).toContain('without answering its question')
  })

  it('of an answer that stands: act on it, and the ways on it is given; one line, bytes bounded', () => {
    const line = repeatLine(answerOf({ pick: 'Wait for the rain', node: '5f0c2a8e-1111-4222-8333-444455556666' }), 'Vegetable garden lead', true, 'The two ways on.')
    expect(line).toMatch(/he chose "Wait for the rain"\. Act on it, only for what that card asked\. The two ways on\.$/)
    expect(line).not.toContain('If yours')
  })

  it('names the card, its node, when, and his choice; one line, bytes bounded (English)', () => {
    const answer = (over: Partial<HisAnswer> = {}): HisAnswer => answerOf({ pick: 'Wait for the rain', ...over })
    const line = repeatLine(answer({ node: '5f0c2a8e-1111-4222-8333-444455556666' }), 'Vegetable garden lead')
    expect(line).toContain('"Tomato beds watering" of Vegetable garden lead (5f0c2a8e-1111-4222-8333-444455556666)')
    expect(line).toContain(`at ${ago(20).slice(5, 16).replace('T', ' ')} UTC: asked "${ASK}", he chose "Wait for the rain"`)
    expect(line).not.toContain('thread_get')
    expect(line).not.toContain('\n')
    expect(line.startsWith('The user already answered this on the card')).toBe(true)
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(640)
    // A long question is cut: the line stays bounded.
    expect(Buffer.byteLength(repeatLine(answer({ ask: `${'Which bed gets the compost this week '.repeat(20)}?` }), 'Vegetable garden lead'))).toBeLessThanOrEqual(820)
  })

  it('for a reader that may not be told the words: the ids and the call that reads them, nothing else', () => {
    const node = '5f0c2a8e-1111-4222-8333-444455556666'
    const line = repeatLine(answer({ node }), 'Vegetable garden lead', false)
    expect(line).toBe(`The user was asked this on card th-a1b2c3 of ${node} at ${ago(20).slice(5, 16).replace('T', ' ')} UTC and wrote back (thread_get {"id":"th-a1b2c3","task":"${node}"} reads it). Act on that, or ask again if it still needs them.`)
    const picked = repeatLine(answer({ node, pick: 'Wait for the rain' }), 'Vegetable garden lead', false)
    expect(picked).toContain(`The user already answered this on the card th-a1b2c3 of the task ${node}`); expect(picked).not.toContain('Wait for the rain')
    for (const w of [ASK, 'Tomato beds watering', 'Wait for the rain', 'Vegetable garden lead']) expect(line).not.toContain(w)
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(640)
  })

  it('CJK words: bytes bounded', () => {
    // "Tomato beds watering" and "wait for the rain", in Chinese (test data only).
    const zh = answer({ node: '5f0c2a8e-1111-4222-8333-444455556666', title: '\u756a\u8304\u82d7\u5e8a\u6d47\u6c34', chose: '\u7b49\u96e8\u81ea\u5df1\u6d47' })
    const line = repeatLine(zh, '\u83dc\u56ed\u8d1f\u8d23\u4eba')
    expect(line).toContain('\u7b49\u96e8\u81ea\u5df1\u6d47')
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(720)
  })
})
