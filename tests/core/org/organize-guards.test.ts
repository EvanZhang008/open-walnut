/**
 * Guard: what an Organize press asks an agent about, and what a write that moves cards is held to.
 *
 *   the cards   over generated threads (every state; replies read and unread; decisions of every kind;
 *               watched, snoozed, stale): no card is named for a close while it holds words he has not
 *               seen or waits on him, and none is named for a merge while it waits on his decision, by
 *               the test's own reading of each. The agent acts on what it is asked about, so the
 *               protection starts here; its ops refuse the rest (thread-node-close, mergeThreads);
 *   guardWrite  refuses a write that breaks each of its three rules (src/core/org/organize/guards.ts).
 * Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-guards'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { exchangesOf, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, unreadReplyOf } from '../../../src/core/org/thread-view.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { ORGANIZE_ACTIONS } from '../../../src/core/org/organize/registry.js'
import { guardWrite, OrganizeGuardError } from '../../../src/core/org/organize/guards.js'
import { partsOf } from '../../../src/core/org/organize/ask.js'
import { storeNumbered } from '../../helpers/numbered-threads.js'

const NODE = 'node-organize-guards'
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.now()
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const DAY = 24 * 60

let seq = 0
const hex = (n: number) => n.toString(16).padStart(8, '0')
/** His message, asked `min` minutes ago, with the node's answer a minute later (or none); `read`: he read it then. */
function q(min: number, asked: string, said?: string, extra: Record<string, unknown> = {}) {
  seq++
  return {
    id: `tm-${hex(seq)}`, at: ago(min), text: asked, via: 'chat', readsNothing: true,
    ...(said ? { answer: { text: said, at: ago(min - 1), part: true } } : {}), ...extra,
  }
}
function thread(title: string, state: string, messages: unknown[], extra: Record<string, unknown> = {}, idle = 60): OrgThread {
  seq++
  return { id: `th-${hex(seq)}`, title, titled: true, state, createdAt: ago(idle + 600), updatedAt: ago(idle), by: `task:${NODE}`, messages, ...extra } as unknown as OrgThread
}
const read = (min: number) => ({ readAt: ago(min - 2) })

/** What makes a generated thread a decision of his, by the fields it was built with (the test's own reading). */
const DECISIONS: Record<string, Record<string, unknown>> = {
  options: { options: [{ label: 'Plant them now' }, { label: 'Wait a week' }] },
  letter: { letter: { id: 'lt-0000aa01', task: 'task-seeds', options: [{ id: 'yes', label: 'Order them' }] } },
  choice: { choice: { board: 'task-board', id: 'ch-0001', options: [{ value: 'a', label: 'North bed' }, { value: 'b', label: 'South bed' }] } },
  askOwner: { askOwner: { task: 'task-pump', at: ago(30), by: `task:${NODE}` } },
  reportAsk: { reportAsk: { id: 'ask-0001', at: ago(30), ask: 'Which pump do we buy?' } },
}

/** Subjects whose titles share telling words in twos, so the finders pair them. */
const SUBJECTS = ['Greenhouse heater trips', 'Compost bins turning', 'Tomato seedlings north bed', 'Water butt tap leak', 'Rose bed pruning']

function generate(): OrgThread[] {
  seq = 0
  const out: OrgThread[] = []
  SUBJECTS.forEach((subject, s) => {
    const base = 200 + s * 40
    // He has seen every reply; nothing waits: what the close action is for. Twice, so the pair is a merge candidate.
    out.push(thread(`${subject} at night`, 'answered', [q(base, 'How does it stand?', 'It is done.', read(base))]))
    out.push(thread(`${subject} again`, 'answered', [q(base - 5, 'And now?', 'Still done.', read(base - 5))]))
    // A reply he has not seen: never closed, and still unseen after a merge.
    out.push(thread(`${subject} report`, 'answered', [q(base - 10, 'What is the result?', 'The result is in.')]))
    // Three replies he has not seen: what compact combines.
    out.push(thread(`${subject} follow up`, 'answered', [
      q(base - 12, 'First?', 'First it tripped.'), q(base - 8, 'Then?', 'Correction: it did not trip.'), q(base - 4, 'Now?', 'Fixed now, in /garden/log.txt.'),
    ]))
    // Seen, then a newer reply unseen, with his follow-up between them.
    out.push(thread(`${subject} second look`, 'answered', [
      q(base - 20, 'Is it ok?', 'It is ok.', read(base - 20)), q(base - 6, 'Still ok?', 'Still ok, checked today.', { via: 'follow-up' }),
    ]))
    // His question with no answer yet, and one on holding words only.
    out.push(thread(`${subject} open question`, 'working', [q(base - 3, 'When is it ready?')]))
    out.push(thread(`${subject} holding`, 'working', [q(base - 3, 'When is it ready?', 'On it.', { answer: { text: 'On it.', at: ago(base - 4), part: true, interim: true } })]))
    // States out of his sight.
    out.push(thread(`${subject} handed on`, 'pending', [q(base - 30, 'Who does it?', 'Handed to the pump task.', read(base - 30))]))
    out.push(thread(`${subject} new item`, 'new', [q(base - 2, 'One more thing for the list.')]))
    // Every kind of decision, each in needs and (where it can stand so) in another state.
    for (const [kind, fields] of Object.entries(DECISIONS)) {
      out.push(thread(`${subject} ${kind} decision`, 'needs', [q(base - 15, 'What do you suggest?', 'Two ways, your call.', read(base - 15))], { ...fields, reply: 'Two ways: now or in a week.', replyAt: ago(base - 16) }))
      if (kind !== 'options') out.push(thread(`${subject} ${kind} held`, 'answered', [q(base - 15, 'What do you suggest?', 'See the ask.', read(base - 15))], fields))
    }
    out.push(thread(`${subject} plain decision`, 'needs', [q(base - 15, 'What now?', 'Your call.')], { reply: 'Decide: repair or replace.', replyAt: ago(base - 16) }))
    // His to keep: watched, snoozed.
    out.push(thread(`${subject} watched`, 'answered', [q(base, 'Done?', 'Done.', read(base))], { watched: { at: ago(50), by: 'human' } }))
    out.push(thread(`${subject} snoozed`, 'answered', [q(base, 'Done?', 'Done.', read(base))], { snoozed: { until: new Date(NOW + 3 * DAY * 60_000).toISOString(), at: ago(50), by: 'human' } }))
    // The node opened it: its first post unseen, and one he acknowledged.
    out.push(thread(`${subject} node post`, 'answered', [], { opener: { text: 'The frost came early this year.', at: ago(base), from: 'node', by: `task:${NODE}` } }))
    out.push(thread(`${subject} node post seen`, 'answered', [], { opener: { text: 'The frost came early.', at: ago(base), from: 'node', by: `task:${NODE}` }, entriesRead: { opener: ago(base) }, reactedAt: ago(base - 1) }))
    // Stale: answered, unread, nothing moved for four days.
    out.push(thread(`${subject} stale result`, 'answered', [q(5 * DAY, 'What came of it?', 'It was fixed last week.')], {}, 4 * DAY))
    // A known mark and an Acknowledge on record.
    const m = q(base, 'Done?', 'Done.', read(base))
    out.push(thread(`${subject} known`, 'answered', [m], { known: { through: m.id, by: 'human', at: ago(base - 2) }, reactedAt: ago(base - 2) }))
    out.push(thread(`${subject} acknowledged`, 'pending', [q(base, 'Done?', 'Half done.', read(base))], { ackedAt: ago(base - 2), ackedResult: false }))
  })
  return out
}

const isDecision = (t: OrgThread): boolean => t.state === 'needs' || !!t.options?.length || !!t.letter || !!t.choice || !!t.askOwner || !!t.reportAsk
/** The test's own reading of "he has not seen words on it": what the card's Acknowledge would read, or a reply for him not known. */
const unseen = (t: OrgThread): boolean => {
  const open = { ...t, closed: undefined } as OrgThread
  return sweepUnseen(open, NOW).length > 0 || exchangesOf(open).some(unreadReplyOf)
}

async function seed(): Promise<ThreadsFile> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: generate() }))
  await storeNumbered(NODE)
  return store.readThreads(NODE)
}

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true, threads_organize: true } })
  setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
})
afterEach(() => {
  setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the cards a press names', () => {
  it('the generated threads hold what the rules are about', async () => {
    const file = await seed()
    expect(file.threads.length).toBe(generate().length)
    // Decisions of every kind survive the store's read, and threads with unseen words and with none both exist.
    for (const kind of ['options', 'letter', 'choice', 'askOwner', 'reportAsk'] as const) expect(file.threads.some((t) => !!t[kind]), kind).toBe(true)
    expect(file.threads.filter(isDecision).length).toBeGreaterThanOrEqual(40)
    expect(file.threads.filter((t) => !isDecision(t) && unseen(t)).length).toBeGreaterThanOrEqual(15)
    expect(file.threads.filter((t) => !isDecision(t) && !unseen(t) && t.state === 'answered').length).toBeGreaterThanOrEqual(10)
  })

  it('no card with words he has not seen, or that waits on him, is named for a close; none that waits on his decision for a merge', async () => {
    const file = await seed()
    const byId = new Map(file.threads.map((t) => [t.id, t] as const))
    const parts = partsOf(ORGANIZE_ACTIONS, file, { now: NOW })
    const named = (id: string) => parts.find((p) => p.action === id)!.cards.map((c) => byId.get(c.thread)!)
    // Each action has cards here, so none of the checks below is empty.
    for (const p of parts) expect(p.cards.length, p.action).toBeGreaterThan(0)
    for (const t of named('close')) expect([unseen(t), isDecision(t), !!t.watched, !!t.snoozed, t.state], t.title).toEqual([false, false, false, false, 'answered'])
    for (const t of named('merge')) expect([isDecision(t), !!t.snoozed, !!t.closed], t.title).toEqual([false, false, false])
    for (const t of named('stale')) expect([isDecision(t), !!t.watched, !!t.snoozed], t.title).toEqual([false, false, false])
    for (const t of named('compact')) expect(t.messages.filter((m) => m.answer && !m.readAt).length, t.title).toBeGreaterThanOrEqual(2)
    // The press reads: nothing on any card changed.
    expect(await store.readThreads(NODE)).toEqual(file)
  }, 60_000)
})

describe('the guard refuses a write that breaks a rule', () => {
  const closeAll = (cur: ThreadsFile): ThreadsFile => ({ ...cur, threads: cur.threads.map((t) => (t.closed ? t : { ...t, closed: { how: 'acked', at: new Date(NOW).toISOString(), by: 'agent' } } as OrgThread)) })

  it('rule 2: a write that closes a thread with unseen words', async () => {
    const before = await seed()
    expect(() => guardWrite(before, closeAll(before), { now: NOW })).toThrow(expect.objectContaining({ name: 'OrganizeGuardError', rule: 'unseen_closed' }))
  })

  it('rule 1: a write that marks an answer read, moves a known mark, or drops a message', async () => {
    const before = await seed()
    const target = before.threads.find((t) => t.messages.some((m) => m.answer && !m.readAt))!
    const marked = { ...before, threads: before.threads.map((t) => (t.id === target.id ? { ...t, messages: t.messages.map((m) => ({ ...m, readAt: new Date(NOW).toISOString() })) } : t)) }
    expect(() => guardWrite(before, marked, { now: NOW })).toThrow(OrganizeGuardError)
    const known = { ...before, threads: before.threads.map((t) => (t.id === target.id ? { ...t, known: { through: t.messages[0]!.id, by: 'agent' as const, at: new Date(NOW).toISOString() } } : t)) }
    expect(() => guardWrite(before, known, { now: NOW })).toThrow(/marks nothing as seen/)
    const dropped = { ...before, threads: before.threads.map((t) => (t.id === target.id ? { ...t, messages: [] } : t)) }
    expect(() => guardWrite(before, dropped, { now: NOW })).toThrow(/removes no message/)
    // A write that changes no mark passes.
    const titled = { ...before, threads: before.threads.map((t) => (t.id === target.id ? { ...t, title: 'Another title' } : t)) }
    expect(() => guardWrite(before, titled, { now: NOW })).not.toThrow()
  })

  it('rule 3: a write that merges a thread waiting on his decision, either side', async () => {
    const before = await seed()
    const decision = before.threads.find((t) => t.state === 'needs')!
    const plain = before.threads.find((t) => !isDecision(t) && t.messages.length > 0)!
    const mergedAway = (from: OrgThread, into: OrgThread): ThreadsFile => ({
      ...before,
      threads: before.threads.map((t) => (t.id === from.id ? { ...t, messages: [], closed: { how: 'dropped' as const, at: new Date(NOW).toISOString(), by: 'human' as const }, mergedInto: { id: into.id, title: into.title, at: new Date(NOW).toISOString(), by: 'human' as const } }
        : t.id === into.id ? { ...t, messages: [...t.messages, ...from.messages] } : t)),
    })
    for (const [from, into] of [[decision, plain], [plain, decision]] as const) {
      let err: unknown
      try { guardWrite(before, mergedAway(from, into), { now: NOW }) } catch (e) { err = e }
      expect(err).toBeInstanceOf(OrganizeGuardError)
      expect((err as OrganizeGuardError).rule).toBe('decision_merged')
    }
  })
})
