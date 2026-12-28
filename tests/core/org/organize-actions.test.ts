/**
 * Organize, the pure parts (experiment threads_organize, src/core/org/organize/): the registry and its
 * words, the switch's entry, which cards each action asks about, by record, the request and its record,
 * the prompts' override rule, the Outdated flag and the guards' readings. No store, no model call, nothing sent.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-actions'))

import { EXPERIMENTAL_FEATURES, keepsOwnSwitch } from '../../../src/core/experimental.js'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import { normalizeThreads, ThreadError, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { ORGANIZE_ACTIONS, actionList, organizeAction } from '../../../src/core/org/organize/registry.js'
import { NEVER_ALWAYS, ORGANIZE_ACTION_IDS, ORGANIZE_ID } from '../../../src/core/org/organize/types.js'
import { closeAction, closeStay } from '../../../src/core/org/organize/close.action.js'
import { CLOSE_WHY, organizeClosedReason } from '../../../src/core/org/organize/closed-words.js'
import { mergeAction, mergedPairs } from '../../../src/core/org/organize/merge.action.js'
import { STALE_PROMPT_DEFAULT, staleAction } from '../../../src/core/org/organize/stale.action.js'
import { compactAction } from '../../../src/core/org/organize/compact.action.js'
import { askMessage, notAskedYet, PART_CARDS_MAX, partsFor, runIdOf, type AskPart, type Target } from '../../../src/core/org/organize/ask.js'
import { ASKED_MAX, ASK_KEEP_MS, RUNS_MAX, askedByNode, askedKey, normalizeAsks, prunedAsks, runOf, validAsks, withRun, type AskRecord } from '../../../src/core/org/organize/ask-record.js'
import { ORGANIZE_PROMPT_MAX, OrganizePromptError, promptOf, promptToStore, storedPrompt, writtenForAgent } from '../../../src/core/org/organize/prompts.js'
import { OUTDATED_WHY_MAX, outdatedHolds, outdatedWhyOf } from '../../../src/core/org/organize/outdated.js'
import { decisionHold, readMarks, titleSaid } from '../../../src/core/org/organize/guards.js'

const NODE = 'node-garden'
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const DAY = 24 * 60
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const CTX = { now: NOW }

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT) })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

let seq = 0
const hex = (n: number) => n.toString(16).padStart(8, '0')
/** His message, asked `min` minutes ago, with the node's answer a minute later (or none). */
function q(min: number, asked: string, said?: string, extra: Record<string, unknown> = {}) {
  seq++
  return { id: `tm-${hex(seq)}`, at: ago(min), text: asked, via: 'chat', readsNothing: true, ...(said ? { answer: { text: said, at: ago(min - 1), part: true } } : {}), ...extra }
}
/** He read the answer of the message asked `min` minutes ago. */
const read = (min: number) => ({ readAt: ago(min - 2) })
/** A thread whose last change was `idle` minutes ago. */
function thread(title: string, state: string, messages: unknown[], extra: Record<string, unknown> = {}, idle = 60): OrgThread {
  seq++
  return { id: `th-${hex(seq)}`, title, titled: true, state, createdAt: ago(idle + 600), updatedAt: ago(idle), by: `task:${NODE}`, messages, ...extra } as unknown as OrgThread
}
/** Answered, and he read its one reply. */
const seen = (title: string, extra: Record<string, unknown> = {}, idle = 60) => thread(title, 'answered', [q(idle + 30, 'How does it stand?', 'It is done.', read(idle + 30))], extra, idle)
/** Answered, with one reply he has not read. */
const unread = (title: string, extra: Record<string, unknown> = {}, idle = 60) => thread(title, 'answered', [q(idle + 30, 'What is the result?', 'The result is in.')], extra, idle)
const fileOf = (threads: OrgThread[], taskId = NODE): ThreadsFile => ({ version: 1, taskId, threads })
const SNOOZED = { snoozed: { until: new Date(NOW + 3 * DAY * 60_000).toISOString(), at: ago(50), by: 'human' } }
const WATCHED = { watched: { at: ago(50), by: 'human' } }
const CLOSED = { closed: { how: 'acked', at: ago(10), by: 'human' } }

/** What makes a thread a decision of his, and why the guard says it waits. */
const DECISIONS: Record<string, { fields: Record<string, unknown>; why: string }> = {
  options: { fields: { options: [{ label: 'Plant them now' }, { label: 'Wait a week' }] }, why: 'it holds choices for you' },
  letter: { fields: { letter: { id: 'lt-0000aa01', task: 'task-seeds', options: [{ id: 'yes', label: 'Order them' }] } }, why: 'it holds a letter' },
  choice: { fields: { choice: { board: 'task-board', id: 'ch-0001', options: [{ value: 'a', label: 'North bed' }, { value: 'b', label: 'South bed' }] } }, why: 'it holds a Board choice' },
  askOwner: { fields: { askOwner: { task: 'task-pump', at: ago(30), by: `task:${NODE}` } }, why: 'a task asks you its decision' },
  reportAsk: { fields: { reportAsk: { id: 'ask-0001', at: ago(30), ask: 'Which pump do we buy?' } }, why: 'it holds a question to you' },
}
const needs = (title: string) => thread(title, 'needs', [q(90, 'What do you suggest?', 'Two ways, your call.', read(90))], { reply: 'Two ways: repair it now or replace it in a week.', replyAt: ago(91) })
/** One decision thread per kind (answered, holding the kind's fields) and one in needs, each with why it waits. */
const decisions = (subject: string): Array<[string, OrgThread, string]> => [
  ['needs', needs(`${subject} needs`), 'it waits on your decision'],
  ...Object.entries(DECISIONS).map(([kind, d]): [string, OrgThread, string] => [kind, seen(`${subject} ${kind}`, d.fields), d.why]),
]

describe('the registry and the switch', () => {
  it('lists compact, close, merge, stale', () => {
    expect([...ORGANIZE_ACTION_IDS]).toEqual(['compact', 'close', 'merge', 'stale'])
    expect(ORGANIZE_ACTIONS.map((a) => a.id)).toEqual(['compact', 'close', 'merge', 'stale'])
  })

  it('every action says what holds of every press first, and its words fit what a saved prompt may hold', () => {
    expect(NEVER_ALWAYS).toEqual(['The press changes no card and marks nothing as seen: it asks the agent that keeps the card.', 'Each agent gets one request per press, never twice.'])
    for (const a of ORGANIZE_ACTIONS) {
      expect(a.never.slice(0, 2), a.id).toEqual(NEVER_ALWAYS)
      expect(a.promptDefault.trim().length, a.id).toBeGreaterThan(0)
      expect(a.promptDefault.length, a.id).toBeLessThanOrEqual(ORGANIZE_PROMPT_MAX)
      // The call that does it is said whatever the prompt says, by the action's own line or its default words.
      expect(`${a.how ?? a.promptDefault}`, a.id).toMatch(/thread_(update|compact) \{/)
    }
  })

  it('the list a client reads carries no function', () => {
    const rows = actionList()
    expect(rows.map((r) => Object.keys(r).sort())).toEqual(rows.map(() => ['id', 'line', 'name', 'never']))
    expect(JSON.parse(JSON.stringify(rows))).toEqual(rows)
    expect(rows.map((r) => r.never)).toEqual(ORGANIZE_ACTIONS.map((a) => [...a.never]))
  })

  it('every line says the agent is asked: no action does the work itself', () => {
    for (const a of ORGANIZE_ACTIONS) expect(a.line, a.id).toMatch(/^Ask each agent /)
    expect(organizeAction('close')!.name).toBe('Close threads you have seen')
  })

  it('the switch is off by default, comes with Threads (in the Threads set, no switch of its own), and never claims one', () => {
    const entry = EXPERIMENTAL_FEATURES.find((f) => f.id === ORGANIZE_ID) as unknown as Record<string, unknown>
    expect(ORGANIZE_ID).toBe('threads_organize')
    expect([entry.default, entry.inThreadsSet]).toEqual([false, true])
    expect(keepsOwnSwitch(ORGANIZE_ID)).toBe(false)
    expect(entry.name).toBe('Organize the Threads view: ask the agents to compact, merge, close and refresh from one key')
    expect(entry.description).not.toContain('keeps its own switch')
    expect((entry.summary as string).length).toBeLessThanOrEqual(120)
  })
})

describe('close', () => {
  const stayOf = (t: OrgThread) => closeStay(t, fileOf([t]), CTX)

  it.each<[string, () => OrgThread, string | null]>([
    ['one answered with every reply read may be closed', () => seen('Compost bins turned'), null],
    ['one already closed', () => seen('Compost closed', CLOSED), 'closed'],
    ['one moved to another node', () => seen('Compost moved', { movedTo: { task: 'task-shed', title: 'Shed', at: ago(10), by: 'human' } }), 'moved'],
    ['one he watches', () => seen('Compost watched', WATCHED), 'watched'],
    ['one he put aside', () => seen('Compost snoozed', SNOOZED), 'snoozed'],
    ['one with a reply he has not read', () => unread('Compost report'), 'unseen'],
    // The settle rule's own check (waitsOnHim) names it before the card's owed check is asked.
    ['one whose question of his has no answer', () => thread('Compost question', 'answered', [q(90, 'Is it turned?', 'It is turned.', read(90)), q(70, 'When is it ready?')]), 'waits'],
    ['one he opened again himself, nothing said since', () => seen('Compost reopened', { reopenedByHim: ago(20) }), 'reopened'],
    ['one still worked on', () => thread('Compost working', 'working', [q(90, 'Is it turned?', 'It is turned.', read(90))]), 'state'],
    ['one handed on', () => thread('Compost pending', 'pending', [q(90, 'Who turns it?', 'Handed to the pump task.', read(90))]), 'state'],
  ])('%s: it stays open, with the stay named, unless it says so', (_name, make, stay) => {
    expect(stayOf(make())).toBe(stay)
  })

  it('a thread waiting on his decision stays open, whatever kind of decision it is', () => {
    for (const [kind, t] of decisions('Seed order')) expect(stayOf(t), kind).toBe('decision')
  })

  it('asks about only what may be closed, oldest change first', () => {
    const [young, old, mid] = [seen('Compost a', {}, 30), seen('Compost b', {}, 300), seen('Compost c', {}, 120)]
    const file = fileOf([young, unread('Compost d', {}, 500), old, needs('Compost e'), mid, seen('Compost f', WATCHED, 900)])
    expect(closeAction.cards(file, CTX).map((t) => t.id)).toEqual([old.id, mid.id, young.id])
  })

  it('the Closed row still names Organize on a close it made itself, with who ran it', () => {
    expect(organizeClosedReason({ settled: 'organize', why: 'x' })).toBe('Closed by Organize: x')
    expect(organizeClosedReason({ settled: 'organize' })).toBe(`Closed by Organize: ${CLOSE_WHY}`)
    expect(organizeClosedReason({ settled: 'organize', why: 'x', pressedBy: 'human' })).toBe('Closed by Organize: x (you ran it)')
    for (const by of ['agent', 'task:abc']) expect(organizeClosedReason({ settled: 'organize', why: 'x', pressedBy: by })).toBe('Closed by Organize: x (an agent ran it)')
    for (const other of [{ settled: 'done', why: 'x' }, { why: 'x' }, {}, null, undefined]) expect(organizeClosedReason(other)).toBeNull()
  })
})

describe('compact', () => {
  const two = (title: string, extra: Record<string, unknown> = {}) => thread(title, 'answered', [q(90, 'First?', 'First it tripped.'), q(70, 'Then?', 'Then it was fixed.')], extra)
  it('asks about a card with two or more replies he has not seen, and no other', () => {
    const both = two('Heater log')
    const file = fileOf([both, unread('Heater result'), seen('Heater done'), two('Heater closed', CLOSED)])
    expect(compactAction.cards(file, CTX).map((t) => t.id)).toEqual([both.id])
  })
})

describe('merge', () => {
  it('asks about the open cards, however unlike their titles read, and never one that waits on his decision, that he put aside or that was split off', () => {
    const [a, b] = [seen('Greenhouse heater trips at night'), unread('Rose bed pruning')]
    const file = fileOf([a, b, ...decisions('Seed order').map(([, t]) => t), seen('Compost aside', SNOOZED), seen('Compost closed', CLOSED), seen('Compost apart', { splitOut: ago(30) })])
    expect(mergeAction.cards(file, CTX).map((t) => t.id)).toEqual([a.id, b.id])
    expect(mergeAction.min).toBe(2)
  })
})

describe('the merges the panel lists', () => {
  const rec = (n: number, min: number, over: Record<string, unknown> = {}) => ({ id: `th-0000cc0${n}`, title: `Seed tray ${n}`, state: 'answered', messages: [], createdAt: ago(99), updatedAt: ago(min), closed: { how: 'dropped', at: ago(min), by: 'agent', told: true }, mergedInto: { id: 'th-0000cc09', title: 'Seed trays washed', at: ago(min), by: 'agent' }, ...over }) as unknown as OrgThread

  it('are the ones an Undo still takes back, newest first, by the card\'s own rule: also out of a kept thread he closed since', () => {
    const moved = (n: number) => q(50, 'And this?', 'Also done.', { ...read(50), mergedFrom: `th-0000cc0${n}` })
    const kept = { ...seen('Seed trays washed'), id: 'th-0000cc09', messages: [q(90, 'Washed?', 'Washed.', read(90)), moved(1), moved(2), moved(4)] } as unknown as OrgThread
    // The third brought nothing that is left; the fourth is his chat message placed on the card.
    const records = [rec(1, 30), rec(2, 5), rec(3, 1), rec(4, 2, { mergeKept: { from: { id: 'th-0000cc04', forNow: ago(3) }, into: {} } })]
    const both = [
      { from: 'th-0000cc02', into: 'th-0000cc09', title: 'Seed tray 2', intoTitle: 'Seed trays washed', at: ago(5) },
      { from: 'th-0000cc01', into: 'th-0000cc09', title: 'Seed tray 1', intoTitle: 'Seed trays washed', at: ago(30) },
    ]
    expect(mergedPairs(fileOf([kept, ...records]), Date.now())).toEqual(both)
    expect(mergedPairs(fileOf([{ ...kept, ...CLOSED } as unknown as OrgThread, ...records]), Date.now())).toEqual(both)
    // It went on to another thread, or is gone from the node: nothing to take it back out of.
    expect(mergedPairs(fileOf([{ ...kept, ...CLOSED, mergedInto: { id: 'th-0000cc08', title: 'Trays', at: ago(1), by: 'agent' } } as unknown as OrgThread, ...records]), Date.now())).toEqual([])
    expect(mergedPairs(fileOf(records), Date.now())).toEqual([])
  })
})

describe('a thread as a refusal names it', () => {
  it('a long title is cut, and a thread with no title is "this thread"', () => {
    expect(titleSaid({ title: `Greenhouse ${'heater '.repeat(20)}` })).toMatch(/^"Greenhouse heater .{20,45}…"$/)
    expect(titleSaid({ title: `Greenhouse ${'heater '.repeat(20)}` }).length).toBeLessThanOrEqual(62)
    expect(titleSaid({ title: '  Compost \n bins ' })).toBe('"Compost bins"')
    expect([titleSaid({ title: ' ' }), titleSaid(undefined)]).toEqual(['this thread', 'this thread'])
  })
})

describe('stale', () => {
  const stale = (title: string, days = 3, extra: Record<string, unknown> = {}) => unread(title, extra, days * DAY)

  it.each<[string, () => OrgThread, boolean]>([
    ['one answered with an unread reply that has not moved for 3 days is stale, even alone', () => stale('Heater result'), true],
    ['one that moved 2 days ago', () => stale('Heater a', 2), false],
    ['one he watches', () => stale('Heater c', 4, WATCHED), false],
    ['one he put aside', () => stale('Heater d', 4, SNOOZED), false],
    ['one waiting on his decision', () => ({ ...needs('Heater e'), updatedAt: ago(4 * DAY) }), false],
    ['one whose replies he has all read', () => seen('Heater f', {}, 4 * DAY), false],
  ])('%s: not stale unless it says so', (_name, make, isStale) => {
    const t = make()
    expect(staleAction.cards(fileOf([t]), CTX).map((c) => c.id)).toEqual(isStale ? [t.id] : [])
  })

  it('a card flagged Outdated is not stale: its agent answered already, and the flag does not move its time', () => {
    const flag = { outdated: { why: 'The heater was replaced in spring.', at: ago(10), by: `task:${NODE}` } }
    const [plain, flagged] = [stale('Heater result'), stale('Heater result of last winter', 4, flag)]
    expect(staleAction.cards(fileOf([plain, flagged]), CTX).map((c) => c.id)).toEqual([plain.id])
    // A flag that no longer stands (the node wrote a summary after it) leaves the card in the pile.
    const lapsed = stale('Heater result this week', 4, { ...flag, reply: 'The heater runs.', replyAt: ago(5) })
    expect(staleAction.cards(fileOf([lapsed]), CTX).map((c) => c.id)).toEqual([lapsed.id])
  })
})

describe('the request', () => {
  const P = (action: AskPart['action'], ...ids: string[]): AskPart => ({ action, cards: ids.map((n) => ({ thread: `th-0000bb0${n}`, title: `Bed ${n}` })) })
  const target = (task: string, ...parts: AskPart[]): Target => ({ task, title: task, session: `sid-${task}`, parts })
  const askedAt = (...rows: Array<[string, string?]>) => new Map(rows.map(([key, at]) => [key, { node: NODE, at: at ?? ago(10) }]))

  it('with the close among the actions, a card asked to be closed is not asked to be updated too', () => {
    const all = [P('close', '1'), P('stale', '1', '2')]
    expect(partsFor(all, ['close', 'stale'])).toEqual([P('close', '1'), P('stale', '2')])
    expect(partsFor(all, ['stale'])).toEqual([P('stale', '1', '2')])
    expect(partsFor([P('close', '1'), P('stale', '1')], ['close', 'stale'])).toEqual([P('close', '1')])
  })

  it('a card asked the same within the hour is left out, whichever node asked; asked something else, it is not', () => {
    const garden = target(NODE, P('stale', '1', '2'), P('compact', '1'))
    const asked = askedAt([askedKey(NODE, 'th-0000bb01', 'stale')], [askedKey('task-other', 'th-0000bb02', 'stale')])
    expect(notAskedYet([garden], ['stale', 'compact'], asked)).toEqual({ targets: [target(NODE, P('stale', '2'), P('compact', '1'))], left: [askedKey(NODE, 'th-0000bb01', 'stale')] })
    expect(notAskedYet([garden], ['stale', 'compact'], new Map())).toEqual({ targets: [garden], left: [] })
    // A task with nothing left is no target; one card alone is nothing to merge.
    expect(notAskedYet([target(NODE, P('stale', '1'))], ['stale'], asked).targets).toEqual([])
    expect(notAskedYet([target(NODE, P('merge', '1'))], ['merge'], new Map()).targets).toEqual([])
  })

  it('replies combined or taken apart since the ask are asked about again: that ask was answered', () => {
    const card = (since?: string): Target => target(NODE, { action: 'compact', cards: [{ thread: 'th-0000bb01', title: 'Bed 1', ...(since ? { since } : {}) }] })
    const asked = askedAt([askedKey(NODE, 'th-0000bb01', 'compact'), ago(10)])
    expect(notAskedYet([card()], ['compact'], asked).targets).toEqual([])
    expect(notAskedYet([card(ago(20))], ['compact'], asked).targets).toEqual([])
    expect(notAskedYet([card(ago(5))], ['compact'], asked).targets).toHaveLength(1)
  })

  it('is one message: why once, then per action its prompt, its call and its cards, a title said once', () => {
    const parts = [P('compact', '1'), { ...P('close', '2'), cards: [{ thread: 'th-0000bb02', title: 'Greenhouse   heater\nresult' }] }, P('merge', '1', '2')]
    const text = askMessage({ compact: { prompt: '  Write one reply.\n', how: 'Call: A.' }, close: { prompt: 'Close what is over.', how: 'Call: B.' }, merge: { prompt: 'One subject twice?' } }, parts, 'human')
    expect(text).toContain('The user asked for your cards to be tidied. You did the work on them, so what to do with each is yours to judge.\n\nWrite one reply.\nCall: A.\n- th-0000bb01 "Bed 1"\n\nClose what is over.\nCall: B.\n- th-0000bb02 "Greenhouse heater result"\n\nOne subject twice?\n- th-0000bb01\n- th-0000bb02\n')
    expect(text).toContain('outcome="threads-stale"')
    expect(text).toContain('2 cards to tidy, no reply needed')
    expect(askMessage({}, [P('stale', '1')], 'task:abc')).toContain('An agent asked for your cards to be tidied.')
    expect(askMessage({}, [P('stale', '1')], 'human')).toContain('1 card to tidy, no reply needed')
    // The update of stale cards closes none and names the outdated flag.
    expect(STALE_PROMPT_DEFAULT).toContain('Close none of these')
    expect(STALE_PROMPT_DEFAULT).toContain('"outdated":"<one line: why it no longer holds>"')
  })

  it('a run id starts with a letter or digit, then letters, digits, dots, dashes, colons and underscores, at most 80 long', () => {
    for (const ok of ['run-1', 'a.b:c_9', '7', 'a'.repeat(80)]) expect(runIdOf(ok), ok).toBe(ok)
    for (const bad of ['', 'a'.repeat(81), 'run 1', '-run', 'run/1', 'run-1\n', 42, null, undefined, ['run-1']]) expect(runIdOf(bad), String(bad)).toBeNull()
  })
})

describe('the record of what was asked', () => {
  const result = (at: string, failed: string[] = []) => ({ agents: 1, cards: 2, unreached: [], sent: [{ task: NODE, title: 'Garden', session: 'sid-garden', cards: 2 }], failed: failed.map((task) => ({ task, title: 'Pond', error: 'no such session' })), at })
  const HOUR = 60

  it('a card stays asked for ASK_KEEP_MS, over the records of every node, and a run answers for as long', () => {
    expect(ASK_KEEP_MS).toBe(HOUR * 60_000)
    const a: AskRecord = { asked: { [askedKey(NODE, 'th-0000bb01', 'stale')]: ago(10), [askedKey(NODE, 'th-0000bb02', 'stale')]: ago(HOUR + 1) }, runs: { 'run-1': { at: ago(10), result: result(ago(10)) }, 'run-0': { at: ago(HOUR + 1), result: result(ago(HOUR + 1)) } } }
    const b: AskRecord = { asked: { [askedKey('task-pond', 'th-0000bb03', 'stale')]: ago(59) }, runs: {} }
    expect([runOf(a, 'run-1', NOW), runOf(a, 'run-0', NOW), runOf(a, 'run-9', NOW), runOf(undefined, 'run-1', NOW)]).toEqual([result(ago(10)), undefined, undefined, undefined])
    // Whose Organize asked a card: the node whose record holds it, the newest ask when two do; never one past the hour.
    const c: AskRecord = { asked: { [askedKey(NODE, 'th-0000bb01', 'stale')]: ago(5), [askedKey(NODE, 'th-0000bb02', 'stale')]: ago(HOUR + 1) }, runs: {} }
    expect([...askedByNode([[NODE, a], ['node-none', undefined], ['task-pond', b]], NOW)].sort()).toEqual([[askedKey(NODE, 'th-0000bb01', 'stale'), { node: NODE, at: ago(10) }], [askedKey('task-pond', 'th-0000bb03', 'stale'), { node: 'task-pond', at: ago(59) }]].sort())
    expect(askedByNode([[NODE, a], ['node-above', c]], NOW).get(askedKey(NODE, 'th-0000bb01', 'stale'))?.node).toBe('node-above')
    expect(askedByNode([['node-above', c], [NODE, a]], NOW).get(askedKey(NODE, 'th-0000bb01', 'stale'))?.node).toBe('node-above')
    expect(askedByNode([['node-above', c]], NOW).has(askedKey(NODE, 'th-0000bb02', 'stale'))).toBe(false)
    expect(prunedAsks(a, NOW)).toEqual({ asked: { [askedKey(NODE, 'th-0000bb01', 'stale')]: ago(10) }, runs: { 'run-1': a.runs['run-1'] } })
    expect(prunedAsks({ asked: { x: ago(HOUR + 5) }, runs: {} }, NOW)).toBeUndefined()
  })

  it('a run is written with the cards it asked; a row that failed is taken off, so it may be asked again', () => {
    const keys = [askedKey(NODE, 'th-0000bb01', 'stale'), askedKey('task-pond', 'th-0000bb03', 'stale')]
    const first = withRun(undefined, { run: 'run-1', result: result(ago(0)), asked: keys, at: ago(0) }, NOW)!
    expect(first).toEqual({ asked: { [keys[0]!]: ago(0), [keys[1]!]: ago(0) }, runs: { 'run-1': { at: ago(0), result: result(ago(0)) } } })
    const after = withRun(first, { run: 'run-1', result: result(ago(0), ['task-pond']), notAsked: [keys[1]!], at: ago(0) }, NOW)!
    expect(after.asked).toEqual({ [keys[0]!]: ago(0) })
    expect(after.runs['run-1']!.result.failed.map((f) => f.task)).toEqual(['task-pond'])
  })

  it('it is bounded: the newest RUNS_MAX runs and ASKED_MAX cards', () => {
    let rec: AskRecord | undefined
    for (let i = 0; i < RUNS_MAX + 5; i++) rec = withRun(rec, { run: `run-${i}`, result: result(ago(HOUR - 1 - i)), asked: [askedKey(NODE, `th-${i}`, 'stale')], at: ago(HOUR - 1 - i) }, NOW)
    expect(Object.keys(rec!.runs).length).toBe(RUNS_MAX)
    expect(rec!.runs[`run-${RUNS_MAX + 4}`]).toBeDefined()
    expect(rec!.runs['run-0']).toBeUndefined()
    expect(ASKED_MAX).toBeGreaterThanOrEqual(1000)
  })

  it('read from the store, only whole rows are kept', () => {
    expect(validAsks({ asked: { a: ago(1), b: 'no time', c: 5 }, runs: { ok: { at: ago(1), result: result(ago(1)) }, bad: { at: ago(1), result: { sent: 'x' } }, worse: 7 } })).toEqual({ asked: { a: ago(1) }, runs: { ok: { at: ago(1), result: result(ago(1)) } } })
    for (const none of [null, undefined, 7, [], {}, { asked: {}, runs: {} }]) expect(validAsks(none)).toBeUndefined()
  })

  it('a run\'s rows not yet confirmed (`unsure`) are kept as they are read from the store; none is no field', () => {
    const row = { task: 'task-pond', title: 'Pond', session: 'sid-pond', cards: 1 }
    const kept = validAsks({ asked: {}, runs: { r: { at: ago(1), result: { ...result(ago(1)), sent: [], unsure: [row, { task: 7 }, null] } } } })!
    expect(kept.runs.r!.result).toEqual({ ...result(ago(1)), sent: [], unsure: [row] })
    expect('unsure' in validAsks({ asked: {}, runs: { r: { at: ago(1), result: { ...result(ago(1)), unsure: [] } } } })!.runs.r!.result).toBe(false)
    expect('unsure' in validAsks({ asked: {}, runs: { r: { at: ago(1), result: result(ago(1)) } } })!.runs.r!.result).toBe(false)
  })

  it('a key names the action, and a stale ask keeps the key the release before wrote', () => {
    expect(askedKey(NODE, 'th-0000bb01', 'stale')).toBe(`${NODE}\nth-0000bb01`)
    expect(askedKey(NODE, 'th-0000bb01', 'close')).toBe(`${NODE}\nth-0000bb01\nclose`)
  })

  it('a file of the release before, with its judged pairs and merge proposals, reads as its asks alone', () => {
    const stale = { asked: { [askedKey(NODE, 'th-0000bb01', 'stale')]: ago(1) }, runs: {} }
    const old = { version: 1, days: { '2026-12-14': { n: 3 } }, nodes: {
      [NODE]: { judged: { 'repeat:a+b': { verdict: 'same', sig: 's', at: ago(1), cards: [] } }, told: {}, organize: { at: ago(1), proposals: [{ from: 'th-0000bb01', into: 'th-0000bb02' }], skipped: {}, stale } },
      'node-none': { judged: {} }, 'node-bad': 7,
    } }
    expect([...normalizeAsks(old)]).toEqual([[NODE, stale]])
    for (const none of [null, 7, {}, { nodes: [] }]) expect([...normalizeAsks(none)]).toEqual([])
  })
})

describe('cards asked before, when one new card came', () => {
  const card = (n: number) => ({ thread: `th-${hex(9000 + n)}`, title: `Bed ${n}` })
  const target = (action: 'merge' | 'close', n: number): Target => ({ task: NODE, title: 'Garden', session: 's', parts: [{ action, cards: Array.from({ length: n }, (_x, i) => card(i)) }] })
  const askedFor = (action: 'merge' | 'close', ns: number[]) => new Map(ns.map((n) => [askedKey(NODE, card(n).thread, action), { at: ago(5), node: NODE }] as const))

  it('a merge names all of them again, the new one first; a close names the new one alone', () => {
    const merge = notAskedYet([target('merge', 3)], ['merge'], askedFor('merge', [0, 1]) as never)
    expect(merge.targets[0].parts[0].cards.map((c) => c.title)).toEqual(['Bed 2', 'Bed 0', 'Bed 1'])
    expect(merge.left).toEqual([])
    expect(notAskedYet([target('close', 3)], ['close'], askedFor('close', [0, 1]) as never).targets[0].parts[0].cards.map((c) => c.title)).toEqual(['Bed 2'])
    // Nothing new: nobody is asked again.
    expect(notAskedYet([target('merge', 2)], ['merge'], askedFor('merge', [0, 1]) as never)).toMatchObject({ targets: [], left: [expect.any(String), expect.any(String)] })
  })

  it('one request names a bounded number of cards; the next press names the rest', () => {
    const first = notAskedYet([target('close', PART_CARDS_MAX + 20)], ['close'], new Map())
    expect(first.targets[0].parts[0].cards).toHaveLength(PART_CARDS_MAX)
    const next = notAskedYet([target('close', PART_CARDS_MAX + 20)], ['close'], askedFor('close', Array.from({ length: PART_CARDS_MAX }, (_x, i) => i)) as never)
    expect(next.targets[0].parts[0].cards.map((c) => c.title)).toEqual(Array.from({ length: 20 }, (_x, i) => `Bed ${PART_CARDS_MAX + i}`))
  })
})

describe('the prompt in force', () => {
  it('a version saved for the small model is not sent to an agent; one saved for the agent, and any stale version, is', () => {
    const old = { text: 'Answer JSON.', at: ago(5), by: 'human' }
    for (const id of ['compact', 'close', 'merge'] as const) {
      expect(writtenForAgent(id, old)).toBeUndefined()
      expect(writtenForAgent(id, { ...old, for: 'agent' })).toMatchObject({ text: 'Answer JSON.' })
    }
    expect(writtenForAgent('stale', old)).toBe(old)
  })

  const DEF = 'Sort the garden cards.\nKeep the seed cards open.'
  const OWN = 'Close only the compost cards.'

  it('with no stored row, or a malformed one, it is the default', () => {
    for (const raw of [undefined, null, 'text', { text: 5 }, { text: '   ' }, { at: ago(5) }]) {
      expect(storedPrompt(raw, DEF)).toBeUndefined()
      expect(promptOf(DEF, raw)).toEqual({ text: DEF, default: DEF, overridden: false })
    }
  })

  it('a stored text is in force, with when and by whom; one equal to the default reads as not overridden, other line endings and outer spaces too', () => {
    expect(promptOf(DEF, { text: OWN, at: ago(5), by: 'human' })).toEqual({ text: OWN, default: DEF, overridden: true, at: ago(5), by: 'human' })
    expect(promptOf(DEF, { text: OWN })).toEqual({ text: OWN, default: DEF, overridden: true })
    for (const text of [DEF, DEF.replace(/\n/g, '\r\n'), `  ${DEF}\n\n`]) expect(promptOf(DEF, { text, at: ago(5), by: 'human' })).toEqual({ text: DEF, default: DEF, overridden: false })
  })

  it('a save of nothing or of the default clears; 4000 characters are kept; 4001, or no string, is refused', () => {
    for (const text of ['', '  \n ', DEF, ` ${DEF.replace(/\n/g, '\r\n')} `]) expect(promptToStore(text, DEF)).toBeNull()
    expect(promptToStore(` ${OWN}\r\nAnd the seed cards.\n`, DEF)).toBe(`${OWN}\nAnd the seed cards.`)
    expect(promptToStore('x'.repeat(ORGANIZE_PROMPT_MAX), DEF)).toBe('x'.repeat(4000))
    expect(() => promptToStore('x'.repeat(4001), DEF)).toThrow(OrganizePromptError)
    expect(() => promptToStore('x'.repeat(4001), DEF)).toThrow(/4001 characters; at most 4000 fit/)
    for (const raw of [42, null, undefined, { text: OWN }]) expect(() => promptToStore(raw, DEF)).toThrow(OrganizePromptError)
  })
})

describe('the Outdated flag', () => {
  const WHY = 'The heater was replaced.'
  const SUMMARY = 'The greenhouse heater was replaced on Monday and holds 18 C at night.'
  /** A thread with a reply he read (known through it), one he has not, and a reaction on record. */
  const heater = (extra: Record<string, unknown> = {}) => {
    const first = q(200, 'Why does the heater trip?', 'The breaker trips when the pump starts with it.', read(200))
    return thread('Greenhouse heater trips at night', 'answered', [first, q(120, 'Is it fixed now?', 'The pump now starts ten minutes later.')], { known: { through: first.id, by: 'human', at: ago(198) }, reactedAt: ago(198), ...extra }, 119)
  }
  const flag = (min: number) => ({ why: WHY, at: ago(min), by: 'task:lead' })
  const codeOf = (run: () => unknown): unknown => { try { run() } catch (e) { return e instanceof ThreadError ? e.code : e } return null }

  it('its why is stored as one line of at most 200 characters; nothing takes it off; a non-string is no value', () => {
    expect([outdatedWhyOf(''), outdatedWhyOf('  \n '), outdatedWhyOf(null)]).toEqual([null, null, null])
    expect([outdatedWhyOf(5), outdatedWhyOf(undefined)]).toEqual([undefined, undefined])
    expect(outdatedWhyOf('  The heater\n  was\treplaced. ')).toBe(WHY)
    expect(outdatedWhyOf('The old heater. '.repeat(30))).toBe('The old heater. '.repeat(30).slice(0, 200))
    expect(OUTDATED_WHY_MAX).toBe(200)
  })

  it('it holds while the card is open and the node wrote nothing on it since', () => {
    const base = { outdated: flag(60), replyAt: ago(90), messages: [{ answer: { at: ago(120) } }, {}] }
    expect([outdatedHolds(base), outdatedHolds({ ...base, replyAt: ago(60) })]).toEqual([true, true])
    for (const gone of [{ closed: { how: 'acked' } }, { replyAt: ago(30) }, { messages: [{ answer: { at: ago(30) } }] }, { outdated: undefined }]) expect(outdatedHolds({ ...base, ...gone }), JSON.stringify(gone)).toBe(false)
  })

  it('flagging stores why, when and who, and changes no other field of the thread', () => {
    const [t, other] = [heater(), seen('Compost bins turned')]
    const before = structuredClone(t)
    const r = updateThread(fileOf([t, other]), t.id, { outdated: `${WHY}\n` }, 'task:lead', ago(0))
    const { outdated, ...rest } = r.thread
    expect(outdated).toEqual({ why: WHY, at: ago(0), by: 'task:lead' })
    // updatedAt, by, state, known, reactedAt and every message with its read mark are as they were.
    expect(rest).toEqual(before)
    expect(r.file.threads).toEqual([{ ...before, outdated }, other])
  })

  it('null or an empty text takes it off, by the node or by a person, and again nothing else moves', () => {
    for (const [value, by] of [[null, 'task:lead'], ['', 'task:lead'], [null, 'human'], ['  ', 'human']] as const) {
      const t = heater({ outdated: flag(60) })
      const { outdated: _was, ...plain } = structuredClone(t)
      const r = updateThread(fileOf([t]), t.id, { outdated: value }, by, ago(0))
      expect(r.thread, `${JSON.stringify(value)} by ${by}`).toEqual(plain)
      expect(r.file.threads).toEqual([plain])
    }
  })

  it('a closed thread takes no flag, and a flag never goes with a close', () => {
    const [closed, open] = [heater(CLOSED), heater()]
    expect(codeOf(() => updateThread(fileOf([closed]), closed.id, { outdated: WHY }, 'task:lead', ago(0)))).toBe('thread_closed')
    expect(codeOf(() => updateThread(fileOf([open]), open.id, { outdated: 'x', close: 'acked' }, 'task:lead', ago(0)))).toBe('bad_input')
    expect(codeOf(() => updateThread(fileOf([open]), open.id, { outdated: 7 as never }, 'task:lead', ago(0)))).toBe('bad_input')
  })

  it('a new summary of the node, written later, ends the flag', () => {
    const t = heater()
    const flagged = updateThread(fileOf([t]), t.id, { outdated: WHY }, 'task:lead', ago(10))
    expect(flagged.thread.outdated).toEqual(flag(10))
    const r = updateThread(flagged.file, t.id, { reply: SUMMARY, state: 'answered' }, 'task:lead', ago(5))
    expect(r.thread.reply).toContain(SUMMARY)
    expect([r.thread.outdated, r.file.threads[0]!.outdated]).toEqual([undefined, undefined])
  })

  it('read from disk, only a whole flag that still stands is kept', () => {
    // Standing; one whose thread got a newer answer; two malformed (no why, no time).
    const raw = [heater({ outdated: flag(60) }), heater({ outdated: flag(150) }), heater({ outdated: { ...flag(60), why: '  ' } }), heater({ outdated: { ...flag(60), at: 'soon' } })]
    const file = normalizeThreads(JSON.parse(JSON.stringify(fileOf(raw))), NODE)
    expect(file.threads.map((t) => t.id)).toEqual(raw.map((t) => t.id))
    expect(file.threads.map((t) => t.outdated)).toEqual([flag(60), undefined, undefined, undefined])
  })
})

describe('the guards, as plain readings', () => {
  it('decisionHold names why each kind of decision waits on him, what the node view adds too, and null for a plain thread', () => {
    for (const [kind, t, why] of decisions('Seed order')) expect(decisionHold(t, fileOf([t]), CTX), kind).toBe(why)
    const [plain, other, working] = [seen('Compost bins turned'), unread('Compost report'), thread('Compost working', 'working', [q(90, 'Is it turned?')])]
    const file = fileOf([plain, other, working])
    for (const t of file.threads) expect(decisionHold(t, file, CTX), t.title).toBeNull()
    // A decision asked in a task, and a question the node holds (thread-settle-run.ts extrasOf), by thread id.
    const asked = { now: NOW, extras: new Map([[plain.id, { askedIn: { task: 'task-pump', title: 'Pump' } } as never]]) }
    expect([decisionHold(plain, file, asked), decisionHold(other, file, asked)]).toEqual(['its decision is asked in a task', null])
    expect(decisionHold(plain, file, { now: NOW, extras: new Map([[plain.id, { heldAsk: { id: 'ask-0002' } }]]) })).toBe('it holds a question to you')
  })

  it('readMarks lists each message with its readAt, each thread with its known mark, and what is unseen', () => {
    const m = q(90, 'Is it turned?', 'It is turned.', read(90))
    const known = { through: m.id, by: 'human', at: ago(88) }
    const [done, fresh] = [thread('Compost bins turned', 'answered', [m], { known, reactedAt: ago(88) }), unread('Compost report')]
    const marks = readMarks(fileOf([done, fresh]))
    expect(Object.fromEntries(marks.messages)).toEqual({ [m.id]: JSON.stringify([ago(88), []]), [fresh.messages[0]!.id]: JSON.stringify([null, []]) })
    expect(Object.fromEntries(marks.threads)).toEqual({ [done.id]: JSON.stringify([known, null, null, null, ago(88), []]), [fresh.id]: JSON.stringify([null, null, null, null, null, []]) })
    expect([...marks.unseen]).toEqual([fresh.messages[0]!.id])
  })
})
