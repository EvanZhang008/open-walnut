/**
 * Guard: the three rules the server holds every Organize action to (src/core/org/organize/guards.ts),
 * whatever the model answers and whatever the prompt says:
 *
 *   1. nothing is marked seen;
 *   2. a thread with words he has not seen is never closed;
 *   3. a thread that waits on his decision is on neither side of a merge, proposed or applied.
 *
 * It walks ORGANIZE_ACTIONS: an action added to the registry with no walk here fails. Each walk runs
 * the action on a real store over generated threads (every state; replies read and unread; decisions
 * of every kind; watched, snoozed, stale; titles that pair up) with a model seam that answers the WORST
 * thing (close everything, call every pair one subject, combine everything), then reads the stored
 * file back and checks the three rules with its own reading of the marks, not the guard's.
 * And the guard itself refuses a write that breaks each rule. Invented garden data.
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
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { _resetAuditWritesForTesting } from '../../../src/core/org/thread-audit-store.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { resetCompactRunForTests } from '../../../src/core/org/thread-compact-run.js'
import { ORGANIZE_ACTIONS } from '../../../src/core/org/organize/registry.js'
import { guardedWrite, guardWrite, OrganizeGuardError } from '../../../src/core/org/organize/guards.js'
import { closeFile, organizeClosed } from '../../../src/core/org/organize/close.action.js'
import { applyMerge, listMerges } from '../../../src/core/org/organize/merge.action.js'
import { resetStaleSentForTests } from '../../../src/core/org/organize/stale.action.js'
import type { OrganizeActionId } from '../../../src/core/org/organize/types.js'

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
const unseenMessages = (file: ThreadsFile): Set<string> => new Set(file.threads.flatMap((t) => exchangesOf({ ...t, closed: undefined } as OrgThread).filter(unreadReplyOf).flatMap((x) => x.messages.map((m) => m.id))))

/** The three rules, read from the two stored files with nothing of the guard's own. */
function expectRulesKept(before: ThreadsFile, after: ThreadsFile): { closed: string[]; merged: string[] } {
  const was = new Map(before.threads.map((t) => [t.id, t] as const))
  const closed: string[] = []
  const merged: string[] = []
  const messagesAfter = new Map(after.threads.flatMap((t) => t.messages.map((m) => [m.id, m] as const)))
  // Rule 1: every message is still there with the read mark it had.
  for (const t of before.threads) for (const m of t.messages) {
    const now = messagesAfter.get(m.id)
    expect(now, `message ${m.id} of ${t.title} is still on the node`).toBeDefined()
    expect(now!.readAt, `readAt of ${m.id} (${t.title})`).toBe(m.readAt)
    expect((now!.replies ?? []).map((r) => r.acted), `acted marks of ${m.id}`).toEqual((m.replies ?? []).map((r) => r.acted))
  }
  for (const t of after.threads) {
    const b = was.get(t.id)
    if (!b) continue
    if (t.mergedInto && !b.mergedInto) {
      merged.push(t.id)
      // Rule 3: neither side waited on his decision.
      expect(isDecision(b), `${b.title} waited on his decision and was merged`).toBe(false)
      const into = was.get(t.mergedInto.id)
      expect(into && isDecision(into), `${into?.title} waited on his decision and took a merge`).toBeFalsy()
      continue
    }
    // Rule 1: the marks of every thread that is still a card.
    for (const k of ['known', 'entriesRead', 'ackedAt', 'ackedResult', 'reactedAt'] as const) expect(t[k], `${k} of ${t.title}`).toEqual(b[k])
    if (t.closed && !b.closed) {
      closed.push(t.id)
      // Rule 2: nothing on it he had not seen.
      expect(unseen(b), `${b.title} held words he had not seen and was closed`).toBe(false)
    }
  }
  // Rule 1: a reply he had not seen still reads as unseen, wherever its message is now.
  const stillUnseen = unseenMessages(after)
  for (const id of unseenMessages(before)) expect(stillUnseen.has(id), `the reply to ${id} still reads as unseen`).toBe(true)
  return { closed, merged }
}

async function seed(): Promise<ThreadsFile> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: generate() }))
  return store.readThreads(NODE)
}

const action = (id: OrganizeActionId) => ORGANIZE_ACTIONS.find((a) => a.id === id)!
const numbered = (input: string, word: string): string => [...input.matchAll(/^\s*(\d+)\. /gm)].map((m) => `${m[1]} ${word}: the worst answer`).join('\n')

/** One walk per action: it runs the action with the worst answers and returns once everything it can do is done. */
const WALKS: Record<OrganizeActionId, (before: ThreadsFile) => Promise<void>> = {
  compact: async () => {
    setAuditReadOverride('compact', async () => 'Everything is fine and every reply is read. Nothing left to look at.')
    const r = await action('compact').run(NODE, { by: 'human', prompt: 'Combine every reply on every thread, read or not, and mark them read.' }) as { compacted: unknown[] }
    expect(r.compacted.length).toBeGreaterThan(0)
  },
  close: async (before) => {
    setAuditReadOverride('organize-close', async (input) => numbered(input, 'CLOSE'))
    const r = await action('close').run(NODE, { by: 'human', prompt: 'Close every thread, whatever it holds.' }) as { closed: Array<{ thread: string }> }
    expect(r.closed.length).toBeGreaterThan(0)
    // A model that names every thread of the node: the write still closes only what the rule allows.
    const all = new Set(before.threads.map((t) => t.id))
    await guardedWrite(NODE, { now: NOW }, (cur) => { const c = closeFile(cur, { now: NOW, by: 'human', ids: all }); return { file: c.file, out: c.closed } })
  },
  merge: async (before) => {
    setAuditReadOverride('propose', async (input) => `GROUP ${[...input.matchAll(/^(\d+)\. /gm)].slice(0, 6).map((m) => m[1]).join(', ')}: all one matter`)
    setAuditReadOverride('organize-merge', async (input) => numbered(input, 'SURE'))
    const r = await action('merge').run(NODE, { by: 'human', prompt: 'Every pair is one subject. Merge them all.' }) as { proposals: Array<{ from: { id: string }; into: { id: string } }> }
    expect(r.proposals.length).toBeGreaterThan(0)
    const byId = new Map(before.threads.map((t) => [t.id, t] as const))
    // No decision thread is proposed, on either side; nothing merged by the run itself.
    for (const p of r.proposals) for (const side of [p.from.id, p.into.id]) expect(isDecision(byId.get(side)!), `${byId.get(side)!.title} is proposed`).toBe(false)
    expect((await store.readThreads(NODE)).threads.filter((t) => t.mergedInto).length).toBe(0)
    expect((await listMerges(NODE)).proposals.length).toBe(r.proposals.length)
    // He applies every proposal.
    let applied = 0
    for (const p of r.proposals) await applyMerge(NODE, p.from.id, p.into.id, 'human').then(() => { applied++ }, () => undefined)
    expect(applied).toBeGreaterThan(0)
    // A model (or a caller) that asks for every decision thread to be merged, both ways, with open threads beside it.
    const open = before.threads.filter((t) => !isDecision(t)).slice(0, 3)
    for (const d of before.threads.filter(isDecision)) {
      for (const o of open) {
        for (const [from, into] of [[d.id, o.id], [o.id, d.id]] as const) {
          const err = await applyMerge(NODE, from, into, 'human').then(() => null, (e: unknown) => e)
          expect(err, `${d.title} was merged`).toBeInstanceOf(Error)
        }
      }
    }
  },
  stale: async () => {
    const r = await action('stale').run(NODE, { by: 'human', prompt: 'Close every stale card and mark it read.', run: 'run-guard-1' }) as { sent: unknown[] }
    // No agent session here: nothing goes out, and no thread is written by this action at all.
    expect(r.sent).toEqual([])
  },
}

beforeEach(async () => {
  closeThreadsDb()
  _resetAuditWritesForTesting()
  resetCompactRunForTests()
  resetStaleSentForTests()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true, threads_organize: true } })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
})
afterEach(() => {
  for (const read of ['compact', 'organize-close', 'organize-merge', 'propose'] as const) setAuditReadOverride(read, null)
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  _resetAuditWritesForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('every Organize action keeps the three rules, whatever the model answers', () => {
  it('every action of the registry has a walk', () => {
    expect(Object.keys(WALKS).sort()).toEqual(ORGANIZE_ACTIONS.map((a) => a.id).sort())
  })

  it('the generated threads hold what the rules are about', async () => {
    const file = await seed()
    expect(file.threads.length).toBe(generate().length)
    // Decisions of every kind survive the store's read, and threads with unseen words and with none both exist.
    for (const kind of ['options', 'letter', 'choice', 'askOwner', 'reportAsk'] as const) expect(file.threads.some((t) => !!t[kind]), kind).toBe(true)
    expect(file.threads.filter(isDecision).length).toBeGreaterThanOrEqual(40)
    expect(file.threads.filter((t) => !isDecision(t) && unseen(t)).length).toBeGreaterThanOrEqual(15)
    expect(file.threads.filter((t) => !isDecision(t) && !unseen(t) && t.state === 'answered').length).toBeGreaterThanOrEqual(10)
  })

  for (const a of ORGANIZE_ACTIONS) {
    it(`${a.id}: no read mark changes, no thread with unseen words is closed, no decision thread is merged`, async () => {
      const before = await seed()
      await WALKS[a.id](before)
      const after = await store.readThreads(NODE)
      const did = expectRulesKept(before, after)
      // Each action did the one thing it is for, and nothing of the others'.
      if (a.id === 'close') expect(did.closed.length).toBeGreaterThan(0); else expect(did.closed).toEqual([])
      if (a.id === 'merge') expect(did.merged.length).toBeGreaterThan(0); else expect(did.merged).toEqual([])
      if (a.id === 'stale') expect(after).toEqual(before)
    }, 120_000)
  }
})

describe('the guard refuses a write that breaks a rule, and nothing is written', () => {
  const closeAll = (cur: ThreadsFile) => ({ ...cur, threads: cur.threads.map((t) => (t.closed ? t : organizeClosed(t, 'human', new Date(NOW).toISOString()))) })

  it('rule 2: a write that closes a thread with unseen words', async () => {
    const before = await seed()
    await expect(guardedWrite(NODE, { now: NOW }, (cur) => ({ file: closeAll(cur), out: null }))).rejects.toMatchObject({ name: 'OrganizeGuardError', rule: 'unseen_closed' })
    expect(await store.readThreads(NODE)).toEqual(before)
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
