/**
 * The lookup of a decision he answered on a card (src/core/ask-repeat.ts): how his answer is read
 * from a thread record, the certainty levels (id, words, alike), the answers the model reads for the
 * meaning level, the 7-day window, the privacy rule
 * on the lookup's inputs, and the line's text and bytes. Pure parts only; the doors are held by
 * tests/e2e/ask-repeat-answered.test.ts. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { answersFor, answersOn, meaningCandidates, privacyAllows, repeatIn, repeatLevel, repeatLine, type HisAnswer } from '../../src/core/ask-repeat.js'
import { askedFirst, openOn, openStatusAsks, openWordsCount } from '../../src/core/ask-open.js'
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

describe('how sure the new ask repeats it', () => {
  it('id: the decision id the card held for certain', () => {
    expect(repeatLevel({ text: 'Something else entirely about compost', decisionId: 'ak-11aa22' }, answer())).toBe('id')
    expect(repeatLevel({ text: 'Something else entirely about compost', decisionId: 'ak-11aa22' }, answer({ certain: false }))).toBeNull()
  })

  it('words: the same question word for word (case and spaces aside), his choice among the new choices', () => {
    expect(repeatLevel({ text: `  ${ASK.toUpperCase()} ` }, answer())).toBe('words')
    expect(repeatLevel({ text: ASK, options: ['Water tonight', 'wait for the RAIN'] }, answer())).toBe('words')
    // New choices that leave his out: nothing by the words, word for word or alike; the model's to judge.
    expect(repeatLevel({ text: ASK, options: ['Water tonight', 'Water at dawn'] }, answer())).toBeNull()
    expect(repeatLevel({ text: 'Should we water the tomato beds tonight, or wait for the forecast rain to do it for us?', options: ['Water tonight', 'Water at dawn'] }, answer())).toBeNull()
    expect(repeatLevel({ text: 'Should we water the tomato beds tonight, or wait for the forecast rain to do it for us?', options: ['Water tonight', 'Wait for the rain'] }, answer())).toBe('alike')
  })

  it('the same question and choices are the same decision, whatever words he answered in; a pick with words beside it is that pick', () => {
    const options = ['Water tonight', 'Wait for the rain']
    expect(repeatLevel({ text: ASK, options }, answer({ chose: 'Neither, the beds are fine', options }))).toBe('words')
    expect(repeatLevel({ text: ASK, options: ['Wait for the rain', 'Water at dawn'] }, answer({ chose: 'Wait for the rain\nbut look on Friday', pick: 'Wait for the rain', options }))).toBe('words')
    expect(repeatLevel({ text: ASK, options: ['Water tonight', 'Water at dawn'] }, answer({ pick: 'Wait for the rain', options }))).toBeNull()
  })

  it('the writer\'s own answer: by the id it names itself, or the question and choices word for word; never by likeness', () => {
    const options = ['Water tonight', 'Wait for the rain']
    const own = answer({ own: true, options, pick: 'Wait for the rain' })
    const alike = 'Should we water the tomato beds tonight, or wait for the forecast rain to do it for us?'
    expect(repeatLevel({ text: ASK, options }, own)).toBe('words')
    // Other choices, though his is among them; no choices; a wording that is not the question; words that only resemble it.
    expect(repeatLevel({ text: ASK, options: [...options, 'Water at dawn'] }, own)).toBeNull()
    expect(repeatLevel({ text: ASK }, own)).toBeNull()
    expect(repeatLevel({ text: ASK, options, beside: true }, own)).toBeNull()
    expect(repeatLevel({ text: alike, options }, own)).toBeNull()
    // An old record that does not hold its choices is not certain.
    expect(repeatLevel({ text: ASK }, answer({ own: true }))).toBeNull()
    // Its id counts as its own word only, never as one Walnut kept for a later question that shares its words.
    expect(repeatLevel({ text: alike, decisionId: 'ak-11aa22' }, own)).toBeNull()
    expect(repeatLevel({ text: alike, decisionId: 'ak-11aa22', said: true }, own)).toBe('id')
    expect(repeatLevel({ text: ASK, yesNo: true }, answer({ own: true, options: ['Yes', 'No'], pick: 'No', chose: 'No' }))).toBe('words')
  })

  it('a card (certain): another task\'s answer too counts only by the question and choices word for word', () => {
    const a = answer({ options: ['Wait for the rain', 'Water tonight'], pick: 'Wait for the rain' })
    const card = (text: string, options?: string[]) => repeatLevel({ text, options, certain: true }, a)
    expect(card(`  ${ASK.toUpperCase()}`, ['wait for the rain', 'Water tonight'])).toBe('words')
    expect(card(ASK, ['Wait for the rain', 'Buy a sprinkler'])).toBeNull()
    expect(card(ASK)).toBeNull()
    expect(card('Should we water the tomato beds tonight, or wait for the forecast rain to do it?', ['Wait for the rain', 'Water tonight'])).toBeNull()
    // A record too old to say its choices is certain of nothing.
    expect(repeatLevel({ text: ASK, options: ['Wait for the rain', 'Water tonight'], certain: true }, answer())).toBeNull()
  })

  it('a wording read exactly (a card\'s summary): never alike', () => {
    expect(repeatLevel({ text: 'Should we water the tomato beds tonight, or wait for the forecast rain to do it for us?', exact: true }, answer())).toBeNull()
    expect(repeatLevel({ text: ASK, exact: true }, answer())).toBe('words')
  })

  it('alike: the same content words in the same order, framing words aside', () => {
    expect(repeatLevel({ text: 'Should we water the tomato beds tonight, or wait for the forecast rain to do it for us?' }, answer())).toBe('alike')
  })

  it.each([
    'Do not water the tomato beds tonight, or wait for the forecast rain to do it?',
    'Order more seed potatoes for the north plot?',
    // Shares "wait" and a shape, nothing else: the looser likeness of one task's own ask called these alike.
    'Drill the orchard well deeper this spring, or wait a season?',
    // The same decision in other words is the model's to judge, never the words'.
    'Tomato beds: is it better to let the forecast rain do the watering?',
  ])('another decision, or other words: nothing by the words (%s)', (text) => {
    expect(repeatLevel({ text }, answer())).toBeNull()
  })

  it('the surest first, then the newest; none older than 7 days', () => {
    const older = answer({ threadId: 'th-000001', at: ago(40) })
    const newer = answer({ threadId: 'th-000002', at: ago(2) })
    expect(repeatIn({ text: ASK }, [older, newer], NOW)?.answer.threadId).toBe('th-000002')
    const byId = answer({ threadId: 'th-000003', decision: 'ak-33cc44', ask: 'Different words', at: ago(50) })
    expect(repeatIn({ text: ASK, decisionId: 'ak-33cc44' }, [newer, byId], NOW)?.answer.threadId).toBe('th-000003')
    expect(repeatIn({ text: ASK }, [answer({ at: ago(7 * 24 + 1) })], NOW)).toBeNull()
    expect(repeatIn({ text: ASK }, [answer({ at: ago(7 * 24 - 1) })], NOW)?.level).toBe('words')
  })
})

describe('a decision waiting on him now in another team', () => {
  const waiting = (over: Partial<OrgThread> = {}): OrgThread => answeredCard({ state: 'needs', needsAt: ago(3), messages: [], ...over })

  it('a card in needs: its question, nothing chosen, since it began to ask', () => {
    expect(openOn('node-a', [waiting()])).toEqual([{ node: 'node-a', threadId: 'th-a1b2c3', title: 'Tomato beds watering', ask: ASK, decision: 'open', certain: false, chose: '', open: true, at: ago(3), tasks: ['node-a'] }])
    // The question is the card's summary when it has no ask of its own, else its title.
    expect(openOn('node-a', [waiting({ ask: undefined, reply: 'Decision: water the beds tonight?' })])[0]?.ask).toBe('water the beds tonight?')
    // Known by its title only: marked, so only the model reads it.
    expect(openOn('node-a', [waiting({ ask: undefined, reply: undefined })])[0]).toMatchObject({ ask: 'Tomato beds watering', byTitle: true })
    // A card he snoozed still holds its decision: he put it off, he is not asked it again elsewhere.
    // Since it began to ask, else since it was made: a later change of the card never makes it the later asker.
    expect(openOn('node-a', [waiting({ needsAt: undefined, createdAt: ago(9), updatedAt: ago(1) })])[0]?.at).toBe(ago(9))
    expect(openOn('node-a', [waiting({ snoozed: { until: new Date(NOW + 3600_000).toISOString(), at: ago(1) } } as Partial<OrgThread>)])).toHaveLength(1)
    // Put aside now, it says so (ask-standing.ts sameTaskKeepers); a snooze that ran out says nothing.
    const until = (ms: number) => openOn('node-a', [waiting({ snoozed: { until: new Date(Date.now() + ms).toISOString(), at: new Date(Date.now() - 60_000).toISOString() } } as Partial<OrgThread>)])[0]?.snoozed
    expect([until(3600_000), until(-1000)]).toEqual([true, undefined])
  })

  it.each([
    ['answered or working', { state: 'working' }],
    ['closed', { closed: { at: ago(1), by: 'human' } }],
    ['holding a task\'s own question', { reportAsk: { id: 'ak-77aa88', ask: ASK } }],
    ['a letter\'s card', { letter: { id: 'lt-1' } }],
    ['a Board choice\'s card', { choice: { id: 'ch-1' } }],
    ['a pointer to another task\'s ask', { askOwner: { task: 'node-c', at: ago(1) } }],
    ['moved away', { movedTo: { task: 'node-c', title: 'x', at: ago(1), by: 'human' } }],
  ])('a card %s is not waiting on him here', (_name, over) => {
    expect(openOn('node-a', [waiting(over as Partial<OrgThread>)])).toEqual([])
  })

  it('a task\'s own question on his Needs you, while its status shows it as its own', () => {
    const t = (over: Record<string, unknown> = {}) => ({ id: 'task-w', title: 'Watering', phase: 'IN_PROGRESS', user_status: { state: 'needs', source: 'session' }, status_report: { state: 'needs', ask: ASK, at: ago(2) }, ...over }) as unknown as Task
    expect(openStatusAsks([t()])).toEqual([{ node: 'task-w', threadId: '', title: 'Watering', ask: ASK, decision: 'open', certain: false, chose: '', open: true, at: ago(2), tasks: ['task-w'] }])
    for (const over of [{ phase: 'COMPLETE' }, { user_status: { state: 'working' } }, { user_status: { state: 'needs', source: 'thread' } }, { status_report: { state: 'working', at: ago(2) } }, { status: 'done' }]) expect(openStatusAsks([t(over)])).toEqual([])
  })

  it('the same words or alike words, whatever the new choices; never by an id; for 14 days', () => {
    const open = answer({ open: true, chose: '', decision: 'open', certain: false, at: ago(10 * 24) })
    expect(repeatLevel({ text: ASK, options: ['Water tonight', 'Water at dawn'] }, open)).toBe('words')
    expect(repeatLevel({ text: 'Should we water the tomato beds tonight, or wait for the forecast rain to do it for us?' }, open)).toBe('alike')
    expect(repeatLevel({ text: 'Order more seed potatoes for the north plot?', decisionId: 'open' }, open)).toBeNull()
    expect(repeatIn({ text: ASK }, [open], NOW)?.answer.open).toBe(true)
    // One he answered comes before one still waiting, at the same level.
    expect(repeatIn({ text: ASK }, [open, answer({ threadId: 'th-000009', at: ago(40) })], NOW)?.answer.threadId).toBe('th-000009')
    expect(meaningCandidates([{ text: ASK }], [open], 8, NOW)).toHaveLength(1)
    expect(repeatIn({ text: ASK }, [{ ...open, at: ago(15 * 24) }], NOW)).toBeNull()
  })

  it('too few words, or a card known only by its title: never by the words', () => {
    const short = answer({ open: true, chose: '', decision: 'open', certain: false, ask: 'Proceed now?' })
    expect(repeatLevel({ text: 'Proceed now?' }, short)).toBeNull()
    // The same two words he answered are still his answer: that record holds a choice.
    expect(repeatLevel({ text: 'Proceed now?' }, answer({ ask: 'Proceed now?' }))).toBe('words')
    expect(repeatLevel({ text: ASK }, answer({ open: true, chose: '', decision: 'open', certain: false, byTitle: true }))).toBeNull()
    expect(openWordsCount(ASK, {})).toBe(true)
  })

  it('the one that asked first keeps its ask: its own open ask, no later, in the same or alike words', () => {
    const theirs = answer({ open: true, chose: '', decision: 'open', certain: false, at: ago(2) })
    const mine = (at: string, ask = ASK) => answer({ open: true, chose: '', decision: 'open', certain: false, node: 'task-w', threadId: '', at, ask })
    expect(askedFirst([ASK], [mine(ago(5))], theirs)).toBe(true)
    expect(askedFirst(['Should we water the tomato beds tonight, or wait for the forecast rain to do it for us?'], [mine(ago(5))], theirs)).toBe(true)
    // Asked after theirs, another question of its own, or nothing of its own: theirs is held against it.
    expect(askedFirst([ASK], [mine(ago(1))], theirs)).toBe(false)
    expect(askedFirst([ASK], [mine(ago(5), 'Order more seed potatoes for the north plot?')], theirs)).toBe(false)
    expect(askedFirst([ASK], [], theirs)).toBe(false)
    // Its own ask said more clearly is still its ask (one task's ask over time), and a time that cannot be read is not first.
    expect(askedFirst(['Water the tomato beds tonight, or wait for the forecast rain to do the watering for us?'], [mine(ago(5))], theirs)).toBe(true)
    expect(askedFirst([ASK], [mine('not a time')], theirs)).toBe(false)
    // Its own status ask in words of its own, still under the decision id it holds; another id is another decision.
    const status = { ...mine(ago(5), 'Is the bed dry enough to leave?'), statusId: 'ask-0a0b0c0d' }
    expect(askedFirst([ASK], [status], theirs, ['ask-0a0b0c0d'])).toBe(true)
    expect(askedFirst([ASK], [status], theirs, ['ask-0a0b0c0e'])).toBe(false)
    expect(askedFirst([ASK], [{ ...status, at: ago(1) }], theirs, ['ask-0a0b0c0d'])).toBe(false)
  })

  it('the line: where it is asked, since when, what it asks, and to leave it to that place', () => {
    const line = repeatLine({ level: 'words', answer: answer({ open: true, chose: '', decision: 'open', certain: false, node: '5f0c2a8e-1111-4222-8333-444455556666' }) }, 'Vegetable garden lead')
    expect(line).toContain('The user is already asked this on the card "Tomato beds watering" (th-a1b2c3) of Vegetable garden lead (5f0c2a8e-1111-4222-8333-444455556666), since')
    expect(line).toContain(`: "${ASK}". If yours is that decision, do not ask it again: his answer there is yours too. Ask that task for it (task_send: it owes you a reply once he answers) and wait on that.`)
    expect(line).not.toMatch(/he (?:chose|wrote) /)
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(640)
    const status = repeatLine({ level: 'meaning', answer: answer({ open: true, chose: '', decision: 'open', certain: false, threadId: '', node: 'task-w' }) }, 'Watering')
    expect(status).toContain('The user is already asked what looks like this decision on the Needs you of Watering (task-w), since')
    expect(status).toContain('Read it first (task_get).')
  })
})

describe('the answers the model reads for the meaning level', () => {
  const pump = answer({ threadId: 'th-00000c', title: 'Greenhouse pump', ask: 'Restart the greenhouse pump now, or wait for the timer?', chose: 'Wait for the timer', at: ago(30) })
  const beds = answer({ threadId: 'th-00000d', at: ago(2) })
  const hedge = answer({ threadId: 'th-00000e', title: 'Hedge', ask: 'Trim the hedge on Monday?', chose: 'Yes', at: ago(1) })

  it('the ones sharing the most words with the new ask first, then the newest, at most max; none shared, not listed', () => {
    const asks = [{ text: 'Shall the pump in the greenhouse get a firmware update and a restart?' }]
    const vents = answer({ threadId: 'th-00000a', title: 'Vents', ask: 'Open the greenhouse vents at noon?', chose: 'Yes', at: ago(1) })
    const door = answer({ threadId: 'th-00000b', title: 'Door', ask: 'Paint the greenhouse door?', chose: 'Yes', at: ago(3) })
    expect(meaningCandidates(asks, [beds, hedge, door, vents, pump], 8, NOW).map((a) => a.threadId)).toEqual(['th-00000c', 'th-00000a', 'th-00000b'])
    expect(meaningCandidates(asks, [beds, hedge, door, vents, pump], 1, NOW).map((a) => a.threadId)).toEqual(['th-00000c'])
    // Nothing he answered shares a word with the new ask: an empty list, so the model is not called.
    expect(meaningCandidates(asks, [beds, hedge], 8, NOW)).toEqual([])
  })

  it('CJK words count by pairs; an answer older than 7 days is never listed', () => {
    // "Restart the pump at a convenient time?" answered "wait for the update"; the new ask: "install the update and restart the pump?" (test data only).
    const zh = answer({ threadId: 'th-00000f', title: '\u6c34\u6cf5', ask: '\u8981\u4e0d\u8981\u627e\u4e2a\u65b9\u4fbf\u7684\u65f6\u5019\u91cd\u542f\u6c34\u6cf5\uff1f', chose: '\u7b49\u66f4\u65b0\u81ea\u5df1\u91cd\u542f', at: ago(30) })
    const asks = [{ text: '\u8981\u4e0d\u8981\u88c5\u66f4\u65b0\u5e76\u91cd\u542f\u6c34\u6cf5\uff1f' }]
    expect(meaningCandidates(asks, [hedge, zh], 1, NOW).map((a) => a.threadId)).toEqual(['th-00000f'])
    expect(meaningCandidates(asks, [{ ...zh, at: ago(7 * 24 + 1) }], 8, NOW)).toEqual([])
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

  it('an answer on the writer\'s own Threads needs no such rule, and says it is its own; an open ask there is not held against it', () => {
    const all = [answer({ node: 'w', threadId: 'th-00000a', tasks: ['w'], pick: 'Wait for the rain', options: ['Water now', 'Wait for the rain'] }), answer({ node: 'node-a', threadId: 'th-00000b' }), answer({ node: 'w', threadId: 'th-00000c', open: true })]
    expect(answersFor(task('w'), all, byId(task('w'), task('node-a')), PROJECTS).map((a) => [a.threadId, a.own])).toEqual([['th-00000a', true], ['th-00000b', undefined]])
    // Words of his that pick nothing, written to the writer: not held against its own next ask, and still told to a task that writes for it.
    const CHOICES = ['Water now', 'Wait for the rain']
    const words = [answer({ node: 'w', threadId: 'th-00000d', tasks: ['w'], options: CHOICES }), answer({ node: 'node-a', threadId: 'th-00000b' })]
    expect(answersFor(task('w'), words, byId(task('w'), task('node-a')), PROJECTS).map((a) => a.threadId)).toEqual(['th-00000b'])
    expect(answersFor(task('w'), words, byId(task('w'), task('node-a')), PROJECTS, 'node-a').map((a) => [a.threadId, a.own])).toEqual([['th-00000d', true], ['th-00000b', undefined]])
    // Not while the writer has not answered them; nor words under a question that offered no choices: those are his answer.
    for (const held of [{ options: CHOICES, unanswered: true as const }, { options: [] }, {}]) {
      expect(answersFor(task('w'), [answer({ node: 'w', threadId: 'th-00000e', tasks: ['w'], ...held })], byId(task('w')), PROJECTS).map((a) => a.own)).toEqual([true])
    }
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
    for (const [a, said] of [[answer({ chose: framed('Leave them'), pick: 'Leave them' }), 'he chose "Leave them"'], [answer({ chose: framed('Only the south row') }), 'he wrote "Only the south row"']] as const) {
      const line = repeatLine({ level: 'words', answer: a }, 'Vegetable garden lead')
      expect(line).toContain(said)
      expect(line).not.toContain('Answer to')
      console.info(`REFUSAL ${Buffer.byteLength(line)} bytes: ${line}`)
    }
  })

  // 2026-12-27: "wait, let me think about it first", typed under a question, was told as `he chose`; and a condition under a
  // choice was cut off at 80 characters.
  it('words of his that pick no choice are what he wrote, with what to do when they decide nothing; a long condition stays whole', () => {
    const line = repeatLine({ level: 'words', answer: answer({ chose: 'wait, let me think about it first' }) }, 'Vegetable garden lead')
    expect(line).toContain('he wrote "wait, let me think about it first"')
    expect(line).not.toContain('he chose')
    expect(line).not.toContain('act on his choice')
    expect(line).toContain('if it decides nothing (he asked to wait, or asked back), ask it.')
    console.info(`REFUSAL typed ${Buffer.byteLength(line)} bytes: ${line}`)
    const condition = `Wait for the rain\nbut only if the forecast still says rain at six, and ${'water the two beds by the wall by hand '.repeat(3)}first`
    const whole = repeatLine({ level: 'words', answer: answer({ chose: condition, pick: 'Wait for the rain' }) }, 'Vegetable garden lead')
    expect(whole).toContain('by hand first"')
    // Told by ids alone, nothing of his words is said, so nothing is said about acting on them.
    expect(repeatLine({ level: 'words', answer: answer({ chose: 'wait' }) }, 'Vegetable garden lead', false)).toContain('act on his choice')
  })

  it('names the card, its node, when, and his choice; one line, bytes bounded (English)', () => {
    const answer = (over: Partial<HisAnswer> = {}): HisAnswer => answerOf({ pick: 'Wait for the rain', ...over })
    const line = repeatLine({ level: 'words', answer: answer({ node: '5f0c2a8e-1111-4222-8333-444455556666' }) }, 'Vegetable garden lead')
    expect(line).toContain('"Tomato beds watering" of Vegetable garden lead (5f0c2a8e-1111-4222-8333-444455556666)')
    expect(line).toContain(`at ${ago(20).slice(5, 16).replace('T', ' ')} UTC: asked "${ASK}", he chose "Wait for the rain"`)
    expect(line).not.toContain('thread_get')
    expect(line).not.toContain('\n')
    expect(line.startsWith('The user already answered this on the card')).toBe(true)
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(640)
    // Alike words or the model's word: said as a likeness, never as a fact.
    for (const level of ['alike', 'meaning'] as const) {
      const likeness = repeatLine({ level, answer: answer() }, 'Vegetable garden lead')
      expect(likeness.startsWith('The user answered what looks like this decision on the card')).toBe(true)
      expect(likeness).toContain('Read that card first (thread_get).')
    }
    // A long question is cut: the line stays bounded.
    expect(Buffer.byteLength(repeatLine({ level: 'meaning', answer: answer({ ask: `${'Which bed gets the compost this week '.repeat(20)}?` }) }, 'Vegetable garden lead'))).toBeLessThanOrEqual(820)
  })

  it('for a reader that may not be told the words: the ids and the call that reads them, nothing else', () => {
    const node = '5f0c2a8e-1111-4222-8333-444455556666', words = [ASK, 'Tomato beds watering', 'Wait for the rain', 'Vegetable garden lead']
    const answered = repeatLine({ level: 'words', answer: answer({ node }) }, 'Vegetable garden lead', false)
    expect(answered).toContain(`The user already answered this on the card th-a1b2c3 of the task ${node} at ${ago(20).slice(5, 16).replace('T', ' ')} UTC (thread_get {"id":"th-a1b2c3","task":"${node}"} reads it). If yours is that decision, do not ask it again`)
    const open = answer({ node, open: true, chose: '', decision: 'open', certain: false })
    const card = repeatLine({ level: 'words', answer: open }, 'Vegetable garden lead', false)
    expect(card).toContain(`The user is already asked this on the card th-a1b2c3 of the task ${node}, since`)
    const status = repeatLine({ level: 'words', answer: { ...open, threadId: '' } }, 'Vegetable garden lead', false)
    expect(status).toContain(`on the Needs you of the task ${node}, since`)
    expect(status).toContain(`(task_get {"id":"${node}"} reads it)`)
    for (const line of [answered, card, status]) {
      for (const w of words) expect(line).not.toContain(w)
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(640)
    }
  })

  it('CJK words: bytes bounded', () => {
    // "Tomato beds watering" and "wait for the rain", in Chinese (test data only).
    const zh = answer({ node: '5f0c2a8e-1111-4222-8333-444455556666', title: '\u756a\u8304\u82d7\u5e8a\u6d47\u6c34', chose: '\u7b49\u96e8\u81ea\u5df1\u6d47' })
    const line = repeatLine({ level: 'alike', answer: zh }, '\u83dc\u56ed\u8d1f\u8d23\u4eba')
    expect(line).toContain('\u7b49\u96e8\u81ea\u5df1\u6d47')
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(720)
  })
})
