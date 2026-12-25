/**
 * Organize, the pure parts (experiment threads_organize, src/core/org/organize/): the registry and its
 * words, the switch's entry, each action's rules as plain functions of a file and a time, the prompts'
 * override rule, the Outdated flag and the guards' readings. No store, no model call, nothing sent.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-actions'))

import { EXPERIMENTAL_FEATURES, keepsOwnSwitch } from '../../../src/core/experimental.js'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, sharedAnswers } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { normalizeThreads, ThreadError, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { closedBy, reopened } from '../../../src/core/org/thread-closed-by.js'
import { pairKey, pairSigEitherHash } from '../../../src/core/org/thread-audit-rules.js'
import { ORGANIZE_ACTIONS, actionList, organizeAction } from '../../../src/core/org/organize/registry.js'
import { NEVER_ALWAYS, ORGANIZE_ACTION_IDS, ORGANIZE_ID } from '../../../src/core/org/organize/types.js'
import { closeEligible, closeFile, closeInput, closeStay, organizeClosed, readCloseRead } from '../../../src/core/org/organize/close.action.js'
import { CLOSE_WHY, organizeClosedReason } from '../../../src/core/org/organize/closed-words.js'
import { FOUND_WORDS, KEEPS_WORDS, mergedPairs, mergePairs, mergeRefusal, proposalsOf, readMergePairs, type MergePair } from '../../../src/core/org/organize/merge.action.js'
import { PROPOSALS_MAX, SKIPPED_MAX, readPairLine, shownProposal, skippedStands, validMerges, withoutProposal, withProposals, withSkipped, type OrganizeMerges, type StoredProposal } from '../../../src/core/org/organize/merge-record.js'
import { STALE_PROMPT_DEFAULT, notAskedYet, runIdOf, staleCardsOf, staleMessage, staleRows, type StaleRow, type Target } from '../../../src/core/org/organize/stale.action.js'
import { STALE_ASKED_MAX, STALE_KEEP_MS, STALE_RUNS_MAX, askedByNode, askedKey, askedNow, prunedStale, runOf, validStale, withStaleRun, type StaleRecord } from '../../../src/core/org/organize/stale-record.js'
import { ORGANIZE_PROMPT_MAX, OrganizePromptError, promptOf, promptToStore, storedPrompt } from '../../../src/core/org/organize/prompts.js'
import { OUTDATED_WHY_MAX, outdatedHolds, outdatedWhyOf } from '../../../src/core/org/organize/outdated.js'
import { decisionHold, readMarks, titleSaid, unseenOn } from '../../../src/core/org/organize/guards.js'

const NODE = 'node-garden'
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const DAY = 24 * 60
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const CTX = { now: NOW }

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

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
  it('lists compact, close, merge, stale in the order Run all four runs them; only the request to agents has no undo', () => {
    expect([...ORGANIZE_ACTION_IDS]).toEqual(['compact', 'close', 'merge', 'stale'])
    expect(ORGANIZE_ACTIONS.map((a) => a.id)).toEqual(['compact', 'close', 'merge', 'stale'])
    expect(Object.fromEntries(ORGANIZE_ACTIONS.map((a) => [a.id, a.undo]))).toEqual({ compact: 'each', close: 'each', merge: 'each', stale: 'none' })
  })

  it('every action says the three rules first, then its own, and its default prompt fits what a saved one may hold', () => {
    expect(NEVER_ALWAYS).toEqual(['Marks nothing as seen.', 'Never closes a thread that holds words you have not seen.', 'Never merges a thread that waits on your decision.'])
    for (const a of ORGANIZE_ACTIONS) {
      expect(a.never.slice(0, 3), a.id).toEqual(NEVER_ALWAYS)
      expect(a.never.length, a.id).toBeGreaterThan(3)
      expect(a.promptDefault.trim().length, a.id).toBeGreaterThan(0)
      expect(a.promptDefault.length, a.id).toBeLessThanOrEqual(4000)
    }
  })

  it('the list a client reads carries no function', () => {
    const rows = actionList()
    expect(rows.map((r) => Object.keys(r).sort())).toEqual(rows.map(() => ['id', 'line', 'name', 'never', 'undo']))
    expect(JSON.parse(JSON.stringify(rows))).toEqual(rows)
    expect(rows.map((r) => r.never)).toEqual(ORGANIZE_ACTIONS.map((a) => [...a.never]))
  })

  it.each([
    ['compact', 'Compact replies', 'Turn 2 or more replies you have not seen under one question into one card. It stays yours to acknowledge.'],
    ['merge', 'Merge threads on one subject', 'Propose one card for two threads that tell one subject twice. Nothing merges until you apply.'],
    ['close', 'Close threads you have seen', 'Close threads whose every reply you have seen and that wait on no one.'],
    ['stale', 'Bring stale cards up to date', 'Ask each agent to update the words of cards that have not moved in 3 days, or flag them Outdated.'],
  ])('%s reads "%s" with its one line', (id, name, line) => {
    expect({ name: organizeAction(id)!.name, line: organizeAction(id)!.line }).toEqual({ name, line })
  })

  it('the switch is off by default, comes with Threads (in the Threads set, no switch of its own), and never claims one', () => {
    const entry = EXPERIMENTAL_FEATURES.find((f) => f.id === ORGANIZE_ID) as unknown as Record<string, unknown>
    expect(ORGANIZE_ID).toBe('threads_organize')
    expect([entry.default, entry.inThreadsSet]).toEqual([false, true])
    expect(keepsOwnSwitch(ORGANIZE_ID)).toBe(false)
    expect(entry.name).toBe('Organize the Threads view: compact, merge, close and refresh from one key')
    expect(entry.description).not.toContain('keeps its own switch')
    expect((entry.summary as string).length).toBeLessThanOrEqual(120)
  })
})

describe('close', () => {
  const stayOf = (t: OrgThread) => { const file = fileOf([t]); return closeStay(t, file, CTX, sharedAnswers(file.threads)) }

  it.each<[string, () => OrgThread, string | null]>([
    ['one answered with every reply read may be closed', () => seen('Compost bins turned'), null],
    ['one already closed', () => seen('Compost closed', CLOSED), 'closed'],
    ['one moved to another node', () => seen('Compost moved', { movedTo: { task: 'task-shed', title: 'Shed', at: ago(10), by: 'human' } }), 'moved'],
    ['one he watches', () => seen('Compost watched', WATCHED), 'watched'],
    ['one he put aside', () => seen('Compost snoozed', SNOOZED), 'snoozed'],
    ['one with a reply he has not read', () => unread('Compost report'), 'unseen'],
    // The settle rule's own check (waitsOnHim) names it before the card's owed check is asked.
    ['one whose question of his has no answer', () => thread('Compost question', 'answered', [q(90, 'Is it turned?', 'It is turned.', read(90)), q(70, 'When is it ready?')]), 'waits'],
    ['one still worked on', () => thread('Compost working', 'working', [q(90, 'Is it turned?', 'It is turned.', read(90))]), 'state'],
    ['one handed on', () => thread('Compost pending', 'pending', [q(90, 'Who turns it?', 'Handed to the pump task.', read(90))]), 'state'],
  ])('%s: it stays open, with the stay named, unless it says so', (_name, make, stay) => {
    expect(stayOf(make())).toBe(stay)
  })

  it('a thread waiting on his decision stays open, whatever kind of decision it is', () => {
    for (const [kind, t] of decisions('Seed order')) expect(stayOf(t), kind).toBe('decision')
  })

  it('closeEligible returns only what may be closed, oldest change first', () => {
    const [young, old, mid] = [seen('Compost a', {}, 30), seen('Compost b', {}, 300), seen('Compost c', {}, 120)]
    const file = fileOf([young, unread('Compost d', {}, 500), old, needs('Compost e'), mid, seen('Compost f', WATCHED, 900)])
    expect(closeEligible(file, CTX).map((t) => t.id)).toEqual([old.id, mid.id, young.id])
  })

  it('organizeClosed writes only the close and drops what a close drops', () => {
    const m = q(90, 'Is it turned?', 'It is turned.', read(90))
    const t = thread('Compost bins turned', 'answered', [m], {
      ...SNOOZED, options: [{ label: 'Turn it' }], lineState: ago(80), outdated: { why: 'The bins were moved.', at: ago(70), by: 'task:lead' },
      known: { through: m.id, by: 'human', at: ago(88) }, reactedAt: ago(88),
    })
    const before = structuredClone(t)
    const { closed, ...rest } = organizeClosed(t, 'human', ago(0))
    // A close by rule, as Walnut's other closes are: who pressed the key is kept apart, never in `by`.
    expect(closed).toEqual({ how: 'acked', at: ago(0), by: 'agent', settled: 'organize', why: CLOSE_WHY, pressedBy: 'human' })
    const { snoozed: _s, options: _o, lineState: _l, outdated: _d, ...kept } = before as unknown as Record<string, unknown>
    // Everything else as it was: updatedAt, by, known, reactedAt and every message with its read mark.
    expect(rest).toEqual(kept)
    expect(t).toEqual(before)
  })

  it('organizeClosed keeps the time a status line took his decision off the card, and no other, as a thread_update close does', () => {
    const marks = (extra: Record<string, unknown>) => {
      const t = seen('Compost bins turned', extra)
      return [organizeClosed(t, 'human', ago(0)).lineState, updateThread(fileOf([t]), t.id, { close: 'acked' }, 'human', ago(0)).thread.lineState]
    }
    expect(marks({ needsAt: ago(90), lineState: ago(80) })).toEqual([ago(80), ago(80)])
    // The line moved it before it asked him, or it never asked him: the time says nothing of his decision.
    expect(marks({ needsAt: ago(80), lineState: ago(90) })).toEqual([undefined, undefined])
    expect(marks({ lineState: ago(80) })).toEqual([undefined, undefined])
  })

  it('closeFile closes only the threads that are named and still eligible', () => {
    const [named, unnamed, notSeen] = [seen('Compost a'), seen('Compost b'), unread('Compost c')]
    const file = fileOf([named, unnamed, notSeen])
    const r = closeFile(file, { now: NOW, by: 'human', ids: new Set([named.id, notSeen.id, 'th-0000dead']) })
    // Each closed row carries the close's own time: what a Reopen of exactly this close names.
    expect(r.closed).toEqual([{ thread: named.id, title: 'Compost a', why: CLOSE_WHY, at: ago(0) }])
    expect(r.file.threads[0]!.closed!.at).toBe(r.closed[0]!.at)
    expect(r.file.threads).toEqual([organizeClosed(named, 'human', ago(0)), unnamed, notSeen])
    // Nothing named that may be closed: the file comes back as it was given.
    expect(closeFile(file, { now: NOW, by: 'human', ids: new Set([notSeen.id]) })).toEqual({ file, closed: [], outdatedDropped: 0 })
  })

  it('closeFile counts the Outdated flags its closes took off: a reopen does not bring them back', () => {
    const flag = { outdated: { why: 'The bins were moved to the north bed.', at: ago(10), by: `task:${NODE}` } }
    const [flagged, plain] = [seen('Compost bins by the shed', flag), seen('Compost bins by the gate')]
    const r = closeFile(fileOf([flagged, plain]), { now: NOW, by: 'human', ids: new Set([flagged.id, plain.id]) })
    expect([r.closed.length, r.outdatedDropped]).toEqual([2, 1])
    const closed = r.file.threads.find((t) => t.id === flagged.id)!
    expect(closed.outdated).toBeUndefined()
    expect(reopened(closed, ago(0)).outdated).toBeUndefined()
  })

  it('the model reads numbered cards between marker lines and answers CLOSE or KEEP per line, with its reason', () => {
    const cards = [seen('Compost bins turned'), seen('Seed trays washed')]
    const input = closeInput(cards, 'MARK-7', sharedAnswers(cards), NOW)
    // Each card with the node's latest words on it and their day (tests/core/org/organize-close-read-guard.test.ts walks every shape).
    expect(input.split('\n').slice(0, 4)).toEqual(['MARK-7 cards', '1. Title: Compost bins turned | Latest reply (2026-12-14): It is done.', '2. Title: Seed trays washed | Latest reply (2026-12-14): It is done.', 'MARK-7 end'])
    expect(input.split('\n').at(-1)).toContain('"<number> CLOSE|KEEP: <reason in at most 12 words>"')
    const answer = ['1 CLOSE: done', '**2 KEEP**: a date still to come', '4. close: lower case', '9 CLOSE: out of range', '0 KEEP: no such card', 'nothing here']
    expect(readCloseRead(answer.join('\n'), 4)).toEqual([
      { verdict: 'close', reason: 'done' }, { verdict: 'keep', reason: 'a date still to come' }, null, { verdict: 'close', reason: 'lower case' },
    ])
  })

  it('the Closed row names Organize and the reason the close carries', () => {
    expect(organizeClosedReason({ settled: 'organize', why: 'x' })).toBe('Closed by Organize: x')
    expect(organizeClosedReason({ settled: 'organize' })).toBe(`Closed by Organize: ${CLOSE_WHY}`)
    // Who ran it comes after the reason: him, or an agent (a session, a task).
    expect(organizeClosedReason({ settled: 'organize', why: 'x', pressedBy: 'human' })).toBe('Closed by Organize: x (you ran it)')
    for (const by of ['agent', 'task:abc']) expect(organizeClosedReason({ settled: 'organize', why: 'x', pressedBy: by })).toBe('Closed by Organize: x (an agent ran it)')
    expect(organizeClosedReason(organizeClosed(seen('Compost bins turned'), 'human', ago(0)).closed)).toBe(`Closed by Organize: ${CLOSE_WHY} (you ran it)`)
    for (const other of [{ settled: 'done', why: 'x' }, { why: 'x' }, {}, null, undefined]) expect(organizeClosedReason(other)).toBeNull()
  })

  it.each(['human', 'agent', 'task:abc'] as const)('it is a close by rule when %s pressed the key, and a reopen takes it off', (by) => {
    const t = organizeClosed(seen('Compost bins turned'), by, ago(5))
    expect([t.closed!.by, t.closed!.pressedBy]).toEqual(['agent', by])
    expect(closedBy(t)).toBe('walnut')
    const open = reopened(t, ago(0))
    expect([open.closed, closedBy(open), open.state, open.updatedAt]).toEqual([undefined, null, 'answered', ago(0)])
    expect(open.messages).toEqual(t.messages)
  })
})

describe('merge', () => {
  const night = () => seen('Greenhouse heater trips at night', {}, 100)
  const again = () => seen('Greenhouse heater trips again', {}, 80)

  it('two plain answered threads he has read may be merged, either way; one he put aside is refused on either side', () => {
    const [a, b, aside] = [night(), again(), seen('Greenhouse heater trips again', SNOOZED)]
    expect([mergeRefusal(a, b, fileOf([a, b]), CTX), mergeRefusal(b, a, fileOf([a, b]), CTX)]).toEqual([null, null])
    expect([mergeRefusal(aside, a, fileOf([a, aside]), CTX)?.rule, mergeRefusal(a, aside, fileOf([a, aside]), CTX)?.rule]).toEqual(['refused', 'refused'])
  })

  // What tests/core/org/thread-under-doors-guard.test.ts lists for applyMerge: Apply asks this one check.
  it('two questions of one matter (one hangs under the other) are never merged while layers are on', () => {
    const parent = night()
    const branch = seen('Greenhouse heater trips again', { branchOf: { id: parent.id, at: ago(50), by: 'human' } }, 80)
    const file = fileOf([parent, branch])
    setThreadsLayers(true)
    try {
      const [down, up] = [mergeRefusal(branch, parent, file, CTX), mergeRefusal(parent, branch, file, CTX)]
      expect([down?.rule, up?.rule]).toEqual(['refused', 'refused'])
      expect(down!.why).toMatch(/two questions of one matter/)
    } finally { setThreadsLayers(false) }
    // Layers off: the field decides nothing, as before the experiment.
    expect(mergeRefusal(branch, parent, file, CTX)).toBeNull()
  })

  it('a thread waiting on his decision is refused on either side, by rule "decision"', () => {
    const plain = night()
    for (const [kind, d] of decisions('Greenhouse heater trips')) {
      expect(mergeRefusal(d, plain, fileOf([plain, d]), CTX)?.rule, `${kind} moving`).toBe('decision')
      expect(mergeRefusal(plain, d, fileOf([plain, d]), CTX)?.rule, `${kind} staying`).toBe('decision')
    }
  })

  it('a thread holding a question of his with no answer yet never moves into another: his question stays its own card', () => {
    const plain = night()
    const open = thread('Greenhouse heater trips still', 'working', [q(40, 'Why does it still trip?')])
    expect(mergeRefusal(open, plain, fileOf([plain, open]), CTX)).not.toBeNull()
  })

  it('mergePairs proposes a pair whose titles share telling words, and never a decision thread', () => {
    const [a, b, d, other] = [night(), again(), needs('Greenhouse heater trips decision'), seen('Compost bins turning')]
    const pairs = mergePairs(NODE, fileOf([a, b, d, other]), { ctx: CTX })
    expect(pairs.map((p) => [p.key, p.found])).toEqual([[pairKey(a.id, b.id), 'words']])
    expect([pairs[0]!.from.id, pairs[0]!.into.id].sort()).toEqual([a.id, b.id].sort())
  })

  it('a pair he kept apart is left out while both cards read the same, and proposed again once one changed', () => {
    const [a, b] = [night(), again()]
    const key = pairKey(a.id, b.id)
    const sig = pairSigEitherHash({ a: { thread: a, taskId: NODE }, b: { thread: b, taskId: NODE } })
    const merges: OrganizeMerges = { at: ago(10), proposals: [], skipped: { [key]: { sig, at: ago(10), by: 'human' } } }
    expect(mergePairs(NODE, fileOf([a, b]), { ctx: CTX }).map((p) => p.sig)).toEqual([sig])
    expect(mergePairs(NODE, fileOf([a, b]), { ctx: CTX, merges })).toEqual([])
    const retitled = { ...a, title: 'Greenhouse heater trips every night' }
    expect(mergePairs(NODE, fileOf([retitled, b]), { ctx: CTX, merges }).map((p) => p.key)).toEqual([key])
    // A new summary on the card that stays (one on the card that moves is held by the merge's own sight rule).
    const resummed = { ...a, reply: 'The greenhouse heater trips when the pump starts with it.', replyAt: a.messages[0]!.answer!.at }
    expect(mergePairs(NODE, fileOf([resummed, b]), { ctx: CTX, merges }).map((p) => p.key)).toEqual([key])
  })

  it('the model answer is read per pair: SURE, UNSURE or DIFFERENT, why, and what he keeps', () => {
    const answer = '1 SURE: both about the heater | every message and both summaries\n2 UNSURE: maybe\n3 DIFFERENT: two beds'
    expect(readMergePairs(answer, 4)).toEqual([
      { verdict: 'sure', why: 'both about the heater', keeps: 'every message and both summaries' },
      { verdict: 'unsure', why: 'maybe', keeps: '' }, { verdict: 'different', why: 'two beds', keeps: '' }, null,
    ])
    expect(readPairLine('sure', ' one  heater |  both\nsummaries ')).toEqual({ verdict: 'sure', why: 'one heater', keeps: 'both summaries' })
    expect(readPairLine('Maybe', '')).toEqual({ verdict: 'unsure', why: '', keeps: '' })
  })

  it('proposalsOf drops DIFFERENT, marks SURE, and proposes a pair with no answer as not sure with what the finder saw', () => {
    const pair = (found: MergePair['found']): MergePair => {
      const [from, into] = [again(), night()]
      return { key: pairKey(from.id, into.id), from, into, sig: `sig-${from.id}`, found, c: { key: '', a: { thread: from, taskId: NODE }, b: { thread: into, taskId: NODE }, why: found, score: 1 } }
    }
    const pairs = [pair('words'), pair('named'), pair('task'), pair('meaning')]
    const reads = readMergePairs('1 SURE: both about the heater | both summaries\n2 DIFFERENT: two beds\n4 UNSURE: maybe', 4)
    const card = (t: OrgThread) => ({ id: t.id, title: t.title, task: NODE })
    const row = (p: MergePair, rest: Pick<StoredProposal, 'sure' | 'why' | 'keeps'>) => ({ key: p.key, sig: p.sig, at: ago(0), from: card(p.from), into: card(p.into), ...rest })
    expect(proposalsOf(NODE, pairs, reads, ago(0))).toEqual([
      row(pairs[0]!, { sure: true, why: 'both about the heater', keeps: 'both summaries' }),
      row(pairs[2]!, { sure: false, why: FOUND_WORDS.task, keeps: KEEPS_WORDS }),
      row(pairs[3]!, { sure: false, why: 'maybe', keeps: KEEPS_WORDS }),
    ])
    // No answer at all (a test run, background AI off): every pair, none sure.
    expect(proposalsOf(NODE, pairs, [], ago(0)).map((p) => [p.sure, p.why])).toEqual(pairs.map((p) => [false, FOUND_WORDS[p.found]]))
  })
})

describe('the merge record', () => {
  const card = (n: number) => ({ id: `th-0000aa0${n}`, title: `Seed tray ${n}`, task: NODE })
  const proposal = (key: string, extra: Partial<StoredProposal> = {}): StoredProposal => ({ key, sig: `sig-${key}`, at: ago(20), from: card(1), into: card(2), sure: true, why: 'Both about the seed trays', keeps: KEEPS_WORDS, ...extra })
  const skip = (min: number) => ({ sig: `sig-${min}`, at: ago(min), by: 'human' })
  const M: OrganizeMerges = { at: ago(60), proposals: [proposal('k1'), proposal('k2')], skipped: { k4: skip(30) } }

  it('validMerges leaves malformed rows out and answers undefined when nothing is whole', () => {
    for (const raw of [undefined, null, 'x', [], {}, { proposals: [], skipped: {} }, { proposals: [{ key: 'k1' }], skipped: { k2: { sig: 's' } } }]) expect(validMerges(raw)).toBeUndefined()
    const raw = {
      at: ago(20), skipped: { k4: skip(30), k5: { sig: 's', at: 5 }, k6: null },
      proposals: [proposal('k1', { sure: 'yes' as never, why: 'Both about\n the  seed trays' }), { ...proposal('k2'), from: { id: 'th-1' } }, { ...proposal('k3'), key: 7 }, null],
    }
    expect(validMerges(raw)).toEqual({ at: ago(20), proposals: [proposal('k1', { sure: false })], skipped: { k4: skip(30) } })
    expect(validMerges({ proposals: Array.from({ length: PROPOSALS_MAX + 5 }, (_, i) => proposal(`k${i}`)) })!.proposals.length).toBe(PROPOSALS_MAX)
  })

  it('a new run replaces the proposals and keeps what he skipped; an applied pair leaves; a shown proposal has no key, signature or time', () => {
    expect(withProposals(M, [proposal('new')], ago(0))).toEqual({ at: ago(0), proposals: [proposal('new')], skipped: { k4: skip(30) } })
    // What the node keeps beside its proposals stays through a new run: what the stale action sent.
    const more: OrganizeMerges = { ...M, stale: { asked: { 'task-a\nth-0000aa09': ago(5) }, runs: {} } }
    expect(withProposals(more, [], ago(0))).toEqual({ ...more, at: ago(0), proposals: [] })
    expect(validMerges(JSON.parse(JSON.stringify(more)))).toEqual(more)
    // The list of merges an earlier release kept here: each merge is on its own thread's record.
    expect(validMerges({ ...JSON.parse(JSON.stringify(more)), applied: [{ from: 'th-0000aa01', into: 'th-0000aa02', title: 'Seed trays', at: ago(5), by: 'human' }] })).toEqual(more)
    expect(withProposals(undefined, [], ago(0))).toEqual({ at: ago(0), proposals: [] })
    expect(withoutProposal(M, 'k1')).toEqual({ ...M, proposals: [proposal('k2')] })
    expect(withoutProposal(undefined, 'k1')).toBeUndefined()
    expect(shownProposal(proposal('k1'))).toEqual({ from: card(1), into: card(2), sure: true, why: 'Both about the seed trays', keeps: KEEPS_WORDS })
  })

  it('a skipped pair leaves the proposals and stands while its signature is the same; at most SKIPPED_MAX are kept, the newest', () => {
    expect(withSkipped(M, 'k1', skip(0))).toEqual({ at: ago(60), proposals: [proposal('k2')], skipped: { k4: skip(30), k1: skip(0) } })
    expect(withSkipped(undefined, 'k1', skip(0))).toEqual({ at: ago(0), proposals: [], skipped: { k1: skip(0) } })
    expect([skippedStands(M, 'k4', 'sig-30'), skippedStands(M, 'k4', 'sig-other'), skippedStands(M, 'k1', 'sig-30'), skippedStands(undefined, 'k4', 'sig-30')]).toEqual([true, false, false, false])
    const full: OrganizeMerges = { at: ago(60), proposals: [], skipped: Object.fromEntries(Array.from({ length: SKIPPED_MAX }, (_, i) => [`old-${i}`, skip(i + 1)])) }
    const next = withSkipped(full, 'newest', skip(0)).skipped!
    expect([Object.keys(next).length, !!next.newest, !!next['old-0'], !!next[`old-${SKIPPED_MAX - 1}`]]).toEqual([SKIPPED_MAX, true, true, false])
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

describe('a merge refusal, as a person reads it', () => {
  const night = () => seen('Greenhouse heater trips at night', {}, 100)

  it('a decision thread is named by its title, never by its id; the id is beside the sentence', () => {
    const d = needs('Greenhouse heater trips decision')
    const r = mergeRefusal(d, night(), fileOf([d]), CTX)!
    expect(r).toMatchObject({ rule: 'decision', thread: d.id })
    expect(r.why).toBe('The thread "Greenhouse heater trips decision" stays as it is: it waits on your decision. A thread that waits on your decision is never merged by Organize.')
    expect(r.why).not.toMatch(/th-[0-9a-f]{8}/)
  })

  it('a long title is cut, and a thread with no title is "this thread"', () => {
    expect(titleSaid({ title: `Greenhouse ${'heater '.repeat(20)}` })).toMatch(/^"Greenhouse heater .{20,45}…"$/)
    expect(titleSaid({ title: `Greenhouse ${'heater '.repeat(20)}` }).length).toBeLessThanOrEqual(62)
    expect(titleSaid({ title: '  Compost \n bins ' })).toBe('"Compost bins"')
    expect([titleSaid({ title: ' ' }), titleSaid(undefined)]).toEqual(['this thread', 'this thread'])
  })

  it('a thread that closed since the proposal is refused in words, on either side', () => {
    const [open, shut] = [night(), seen('Greenhouse heater trips again', CLOSED)]
    for (const [from, into] of [[shut, open], [open, shut]] as const) {
      const r = mergeRefusal(from, into, fileOf([open, shut]), CTX)!
      expect(r).toMatchObject({ rule: 'closed', thread: shut.id })
      expect(r.why).toBe('The thread "Greenhouse heater trips again" is closed now, so there is nothing to merge. Reopen it first if the two are still one subject.')
    }
    const gone = seen('Greenhouse heater trips again', { closed: { how: 'dropped', at: ago(5), by: 'human' }, mergedInto: { id: 'th-0000dd01', title: 'Other', at: ago(5), by: 'human' } })
    expect(mergeRefusal(gone, open, fileOf([open, gone]), CTX)!.why).toBe('The thread "Greenhouse heater trips again" is merged into another thread now, so there is nothing to merge.')
  })

  it('every other refusal is a whole sentence with no id in it', () => {
    const aside = seen('Greenhouse heater trips again', SNOOZED)
    const r = mergeRefusal(aside, night(), fileOf([aside]), CTX)!
    expect(r.rule).toBe('refused')
    expect(r.why).toMatch(/^[A-Z].*\.$/)
    expect(r.why).not.toMatch(/th-[0-9a-f]{8}/)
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
    expect(staleCardsOf(fileOf([t]), NOW).map((c) => c.id)).toEqual(isStale ? [t.id] : [])
  })

  it('stale cards come oldest change first, and staleRows groups them by task in the order given, leaving out tasks with none', () => {
    const [d4, d6, d5, pond] = [stale('Heater a', 4), stale('Heater b', 6), stale('Heater c', 5), stale('Pond pump result', 7)]
    const own = fileOf([d4, stale('Heater d', 1), d6, d5])
    expect(staleCardsOf(own, NOW).map((c) => c.id)).toEqual([d6.id, d5.id, d4.id])
    const files = [{ task: { id: NODE, title: 'Garden' }, file: own }, { task: { id: 'task-shed', title: 'Shed' }, file: fileOf([stale('Shed roof', 1)], 'task-shed') }, { task: { id: 'task-pond', title: 'Pond' }, file: fileOf([pond], 'task-pond') }]
    expect(staleRows(files, NOW)).toEqual([
      { task: NODE, title: 'Garden', cards: [d6, d5, d4].map((t) => ({ thread: t.id, title: t.title })) },
      { task: 'task-pond', title: 'Pond', cards: [{ thread: pond.id, title: 'Pond pump result' }] },
    ])
  })

  const ROWS: StaleRow[] = [
    { task: NODE, title: 'Garden', cards: [{ thread: 'th-0000bb01', title: 'Greenhouse   heater\nresult' }, { thread: 'th-0000bb02', title: 'Seed order result' }] },
    { task: 'task-pond', title: 'Pond', cards: [{ thread: 'th-0000bb03', title: 'Pond pump result' }] },
  ]

  it('a card flagged Outdated is not stale: its agent answered already, and the flag does not move its time', () => {
    const flag = { outdated: { why: 'The heater was replaced in spring.', at: ago(10), by: `task:${NODE}` } }
    const [plain, flagged] = [stale('Heater result'), stale('Heater result of last winter', 4, flag)]
    expect(staleCardsOf(fileOf([plain, flagged]), NOW).map((c) => c.id)).toEqual([plain.id])
    // A flag that no longer stands (the node wrote a summary after it) leaves the card in the pile.
    const lapsed = stale('Heater result this week', 4, { ...flag, reply: 'The heater runs.', replyAt: ago(5) })
    expect(staleCardsOf(fileOf([lapsed]), NOW).map((c) => c.id)).toEqual([lapsed.id])
  })

  it('a card asked within the hour is left out of the next press, whichever node asked; a task left with none is dropped', () => {
    const targets: Target[] = [{ row: ROWS[0]!, session: 'sid-garden' }, { row: ROWS[1]!, session: 'sid-pond' }]
    const asked = new Set([askedKey(NODE, 'th-0000bb01'), askedKey('task-pond', 'th-0000bb03'), askedKey('task-other', 'th-0000bb02')])
    expect(notAskedYet(targets, asked)).toEqual({ targets: [{ row: { ...ROWS[0]!, cards: [ROWS[0]!.cards[1]!] }, session: 'sid-garden' }], before: 2, left: [askedKey(NODE, 'th-0000bb01'), askedKey('task-pond', 'th-0000bb03')] })
    expect(notAskedYet(targets, new Set())).toEqual({ targets, before: 0, left: [] })
  })

  it('the request to an agent holds the prompt and each card by id and title, as a threads-stale notification', () => {
    const prompt = 'Bring each card below up to date with how the garden stands now.'
    const text = staleMessage(`  ${prompt}\n`, ROWS[0]!)
    expect(text).toContain(`${prompt}\n\nThe cards:\n- th-0000bb01 "Greenhouse heater result"\n- th-0000bb02 "Seed order result"\n`)
    expect(text).toContain('outcome="threads-stale"')
    expect(text).toContain('2 cards to bring up to date, no reply needed')
    expect(staleMessage(prompt, ROWS[1]!)).toContain('1 card to bring up to date, no reply needed')
    // The default prompt says never to close and names the outdated flag.
    expect(STALE_PROMPT_DEFAULT).toContain('Never close a card for this request, an outdated one included')
    expect(STALE_PROMPT_DEFAULT).toContain('"outdated":"<one line: why it no longer holds>"')
  })

  it('a run id starts with a letter or digit, then letters, digits, dots, dashes, colons and underscores, at most 80 long', () => {
    for (const ok of ['run-1', 'a.b:c_9', '7', 'a'.repeat(80)]) expect(runIdOf(ok), ok).toBe(ok)
    for (const bad of ['', 'a'.repeat(81), 'run 1', '-run', 'run/1', 'run-1\n', 42, null, undefined, ['run-1']]) expect(runIdOf(bad), String(bad)).toBeNull()
  })
})

describe('the stale record', () => {
  const result = (at: string, failed: string[] = []) => ({ agents: 1, cards: 2, unreached: [], sent: [{ task: NODE, title: 'Garden', session: 'sid-garden', cards: 2 }], failed: failed.map((task) => ({ task, title: 'Pond', error: 'no such session' })), at })
  const HOUR = 60

  it('a card stays asked for STALE_KEEP_MS, over the records of every node, and a run answers for as long', () => {
    expect(STALE_KEEP_MS).toBe(HOUR * 60_000)
    const a: StaleRecord = { asked: { [askedKey(NODE, 'th-0000bb01')]: ago(10), [askedKey(NODE, 'th-0000bb02')]: ago(HOUR + 1) }, runs: { 'run-1': { at: ago(10), result: result(ago(10)) }, 'run-0': { at: ago(HOUR + 1), result: result(ago(HOUR + 1)) } } }
    const b: StaleRecord = { asked: { [askedKey('task-pond', 'th-0000bb03')]: ago(59) }, runs: {} }
    expect([...askedNow([a, undefined, b], NOW)].sort()).toEqual([askedKey(NODE, 'th-0000bb01'), askedKey('task-pond', 'th-0000bb03')].sort())
    expect([runOf(a, 'run-1', NOW), runOf(a, 'run-0', NOW), runOf(a, 'run-9', NOW), runOf(undefined, 'run-1', NOW)]).toEqual([result(ago(10)), undefined, undefined, undefined])
    // Whose Organize asked a card: the node whose record holds it, the newest ask when two do; never one past the hour.
    const c: StaleRecord = { asked: { [askedKey(NODE, 'th-0000bb01')]: ago(5), [askedKey(NODE, 'th-0000bb02')]: ago(HOUR + 1) }, runs: {} }
    expect([...askedByNode([[NODE, a], ['node-none', undefined], ['task-pond', b]], NOW)].sort()).toEqual([[askedKey(NODE, 'th-0000bb01'), NODE], [askedKey('task-pond', 'th-0000bb03'), 'task-pond']].sort())
    expect(askedByNode([[NODE, a], ['node-above', c]], NOW).get(askedKey(NODE, 'th-0000bb01'))).toBe('node-above')
    expect(askedByNode([['node-above', c], [NODE, a]], NOW).get(askedKey(NODE, 'th-0000bb01'))).toBe('node-above')
    expect(askedByNode([['node-above', c]], NOW).has(askedKey(NODE, 'th-0000bb02'))).toBe(false)
    expect(prunedStale(a, NOW)).toEqual({ asked: { [askedKey(NODE, 'th-0000bb01')]: ago(10) }, runs: { 'run-1': a.runs['run-1'] } })
    expect(prunedStale({ asked: { x: ago(HOUR + 5) }, runs: {} }, NOW)).toBeUndefined()
  })

  it('a run is written with the cards it asked; a row that failed is taken off, so it may be asked again', () => {
    const keys = [askedKey(NODE, 'th-0000bb01'), askedKey('task-pond', 'th-0000bb03')]
    const first = withStaleRun(undefined, { run: 'run-1', result: result(ago(0)), asked: keys, at: ago(0) }, NOW)!
    expect(first).toEqual({ asked: { [keys[0]!]: ago(0), [keys[1]!]: ago(0) }, runs: { 'run-1': { at: ago(0), result: result(ago(0)) } } })
    const after = withStaleRun(first, { run: 'run-1', result: result(ago(0), ['task-pond']), notAsked: [keys[1]!], at: ago(0) }, NOW)!
    expect(after.asked).toEqual({ [keys[0]!]: ago(0) })
    expect(after.runs['run-1']!.result.failed.map((f) => f.task)).toEqual(['task-pond'])
  })

  it('it is bounded: the newest STALE_RUNS_MAX runs and STALE_ASKED_MAX cards', () => {
    let rec: StaleRecord | undefined
    for (let i = 0; i < STALE_RUNS_MAX + 5; i++) rec = withStaleRun(rec, { run: `run-${i}`, result: result(ago(HOUR - 1 - i)), asked: [askedKey(NODE, `th-${i}`)], at: ago(HOUR - 1 - i) }, NOW)
    expect(Object.keys(rec!.runs).length).toBe(STALE_RUNS_MAX)
    expect(rec!.runs[`run-${STALE_RUNS_MAX + 4}`]).toBeDefined()
    expect(rec!.runs['run-0']).toBeUndefined()
    expect(STALE_ASKED_MAX).toBeGreaterThanOrEqual(1000)
  })

  it('read from the store, only whole rows are kept', () => {
    expect(validStale({ asked: { a: ago(1), b: 'no time', c: 5 }, runs: { ok: { at: ago(1), result: result(ago(1)) }, bad: { at: ago(1), result: { sent: 'x' } }, worse: 7 } })).toEqual({ asked: { a: ago(1) }, runs: { ok: { at: ago(1), result: result(ago(1)) } } })
    for (const none of [null, undefined, 7, [], {}, { asked: {}, runs: {} }]) expect(validStale(none)).toBeUndefined()
  })

  it('a run\'s rows not yet confirmed (`unsure`) are kept as they are read from the store; none is no field', () => {
    const row = { task: 'task-pond', title: 'Pond', session: 'sid-pond', cards: 1 }
    const kept = validStale({ asked: {}, runs: { r: { at: ago(1), result: { ...result(ago(1)), sent: [], unsure: [row, { task: 7 }, null] } } } })!
    expect(kept.runs.r!.result).toEqual({ ...result(ago(1)), sent: [], unsure: [row] })
    expect('unsure' in validStale({ asked: {}, runs: { r: { at: ago(1), result: { ...result(ago(1)), unsure: [] } } } })!.runs.r!.result).toBe(false)
    expect('unsure' in validStale({ asked: {}, runs: { r: { at: ago(1), result: result(ago(1)) } } })!.runs.r!.result).toBe(false)
  })
})

describe('the prompt in force', () => {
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
  it('unseenOn: a reply he has not read is unseen, closed or not; a read one is not', () => {
    const [done, fresh] = [seen('Compost bins turned'), unread('Compost report')]
    const shared = sharedAnswers([done, fresh])
    expect([unseenOn(done, NOW, shared), unseenOn(fresh, NOW, shared), unseenOn({ ...fresh, ...CLOSED } as OrgThread, NOW, shared)]).toEqual([false, true, true])
  })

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
