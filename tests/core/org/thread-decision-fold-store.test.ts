/**
 * A new decision on a card's matter shows as one card (experiment threads_decision_one_card), through
 * the store's one door both entries pass (threads-store.ts openNodeThread): the card line's
 * decision="new" (reply-card-decision.ts applyNeedsCard) and the op's thread_create naming the
 * answered card in `supersedes`. On both ways threads are kept: one card in his view, the answer
 * under the new question, the old card pending and joined once he decides; a refused decision folds
 * nothing and leaves his message unanswered; turned off, the next write brings every folded card
 * back. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-decision-fold-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { addTask } from '../../../src/core/task-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { applyNeedsCard } from '../../../src/core/org/reply-card-decision.js'
import { threadIdNow, type OrgThread } from '../../../src/core/org/threads-model.js'
import { shownToHim } from '../../../src/core/org/thread-view.js'
import { _forgetAnswerBeforeAskForTesting, setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { forgetDecisionOneCard, setDecisionOneCard, setJoinLater } from '../../../src/core/org/thread-one-matter.js'
import type { CardTag } from '../../../src/lib/card-tag.js'

const KIND = { user_kind: 'spending' as const, user_kind_why: 'the dearer choice costs twice the budget he set' }
const POT = 'One big pot or three small ones for the basil?'
const SPOT = 'Windowsill or balcony rail for the basil?'
const SUMMARY = 'Both spots were measured this week: the rail gets six hours of sun, the sill three. Once you pick, I move the basil there today.'
const SINCE = 'Set the pot question aside, as you asked: where it stands decides the pot.'
const HIS = 'Forget pots. Ask me where the basil should stand instead.'

let NODE = ''
const BY = () => `task:${NODE}` as const
const threads = async () => (await store.readThreads(NODE)).threads
const one = async (id: string) => (await threads()).find((t) => t.id === id)!
/** What his Threads show: the open cards his view keeps in sight (thread-view.ts shownToHim). */
const inView = async () => (await threads()).filter((t) => shownToHim(t)).map((t) => t.id)
const openIds = async () => (await threads()).filter((t) => !t.closed).map((t) => t.id)

/** Until the clock reads later than `iso`. */
const clockPast = (iso: string) => vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(iso)), { interval: 1 })

/** The node's card asked him the pot decision; he wrote in it since. */
async function asked(his = HIS): Promise<string> {
  const old = await store.openNodeThread(NODE, { title: 'Basil pots', text: POT, reply: 'Both pots were priced this week: the big one costs less. Once you pick, I order the pots today.', from: 'node', state: 'needs', ask: POT, options: [{ label: 'One big pot', recommended: true }, { label: 'Three small pots' }], ...KIND }, BY())
  // Each step in a later millisecond than the one before, as in real use: a word of his in the ask's
  // own millisecond is not "since" it (thread-return.ts wroteSinceNeeds), and an answer in his word's
  // millisecond is not news after it (thread-view.ts hasThreadNews).
  await clockPast(old.needsAt!)
  const at = new Date().toISOString()
  await store.fileThreadMessage(NODE, { text: his, via: 'follow-up', threadId: old.id, at })
  await clockPast(at)
  expect((await one(old.id)).state).not.toBe('needs')
  return old.id
}
const spotCard = (old: string, more: Partial<CardTag> = {}): CardTag => ({ thread: old, state: 'needs', title: 'Basil spot', ask: SPOT, summary: SUMMARY, options: ['Balcony rail', 'Windowsill'], kind: KIND.user_kind, why: KIND.user_kind_why, since: SINCE, decision: 'new', ...more } as CardTag)

/** The two entries: the reply's card line, and the op's answer then thread_create naming it in supersedes. */
const ENTRIES: Array<[string, (old: string) => Promise<string>]> = [
  ['the card line\'s decision="new"', async (old) => (await applyNeedsCard(NODE, 'sess-garden-fold', spotCard(old))).opened!],
  ['thread_create with supersedes', async (old) => {
    await store.patchThread(NODE, old, { state: 'answered', reply: SINCE }, BY())
    return (await store.openNodeThread(NODE, { title: 'Basil spot', text: SPOT, reply: SUMMARY, from: 'node', state: 'needs', ask: SPOT, options: [{ label: 'Balcony rail', recommended: true }, { label: 'Windowsill' }], ...KIND, supersedes: [old] }, BY(), undefined, { sameSubject: true, author: true })).id
  }],
]

let n = 0
beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _setThreadsExportEveryForTesting(undefined)
  NODE = (await addTask({ title: `Balcony basil helper ${++n}`, project: 'Garden' })).task.id
  setDecisionOneCard(true)
  setJoinLater(true)
})
afterEach(() => { setDecisionOneCard(false); setJoinLater(false); vi.restoreAllMocks() })
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false], ['the database', true]] as const)('a new decision on a card\'s matter, on %s', (_name, onDb) => {
  beforeEach(async () => {
    _resetThreadsBackendForTesting(onDb)
    expect(await useThreadsDb()).toBe(onDb)
  })

  for (const [entry, open] of ENTRIES) {
    it(`${entry}: one card in his view, the answer under the new question; his answer joins them`, async () => {
      const info = vi.spyOn(log.task, 'info')
      const old = await asked()
      const opened = await open(old)
      expect(await inView()).toEqual([opened])
      const kept = await one(opened)
      expect(kept).toMatchObject({ state: 'needs', ask: SPOT })
      expect(kept.reply).toBe(`${SUMMARY}\n\n**Earlier on this card:** ${SINCE}`)
      expect(await one(old)).toMatchObject({ state: 'pending', reply: SINCE, foldedUnder: { into: opened }, joinAfter: { into: opened, by: BY() } })
      expect((await one(old)).messages.map((m) => m.text)).toEqual([HIS])
      expect(info.mock.calls.filter((c) => c[0] === 'thread folded under a new decision')).toEqual([['thread folded under a new decision', { taskId: NODE, from: old, into: opened }]])

      await store.fileThreadMessage(NODE, { text: `Answer to "${SPOT}": Balcony rail`, via: 'follow-up', threadId: opened, at: new Date(Date.now() + 5).toISOString() })
      expect(await openIds()).toEqual([opened])
      expect((await one(opened)).messages.map((m) => m.text)).toEqual([HIS, `Answer to "${SPOT}": Balcony rail`])
      expect(threadIdNow(await store.readThreads(NODE), old)).toBe(opened)
    })
  }

  it('a decision the store refuses folds nothing and leaves his message unanswered on the old card', async () => {
    const old = await asked()
    await expect(applyNeedsCard(NODE, 'sess-garden-fold', spotCard(old, { kind: undefined, why: undefined }))).rejects.toThrow()
    const t = await one(old)
    expect(t.state).not.toBe('answered')
    expect(t.state).not.toBe('pending')
    expect(t.foldedUnder).toBeUndefined()
    expect(t.reply ?? '').not.toContain(SINCE)
    expect((await threads()).filter((x) => x.id !== old && !x.closed)).toHaveLength(0)
  })

  it('a card asked again on its own thread (thread_update) folds nothing: only an open passes the one place', async () => {
    const old = await asked()
    await store.patchThread(NODE, old, { state: 'answered', reply: SINCE }, BY())
    // Another card of the node's, a result, handed to him as a decision naming the answered card.
    const other = await store.openNodeThread(NODE, { title: 'Basil spot', text: 'Measured both spots.', reply: SUMMARY, from: 'node', state: 'answered' }, BY())
    await store.patchThread(NODE, other.id, { state: 'needs', ask: SPOT, reply: SUMMARY, options: [{ label: 'Balcony rail', recommended: true }, { label: 'Windowsill' }], ...KIND, supersedes: [old] } as never, BY())
    expect((await one(old)).foldedUnder).toBeUndefined()
    expect((await one(old)).state).toBe('answered')
    expect((await inView()).sort()).toEqual([old, other.id].sort())
  })

  it('the decision card closed by the node before he decides: the old card comes back into his view', async () => {
    const old = await asked()
    const opened = await ENTRIES[0][1](old)
    // Closed by a write that knows nothing of the fold (any write of the node's threads passes the check).
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === opened ? { ...t, closed: { how: 'dropped' as const, at: new Date().toISOString(), by: BY() } } : t)) }, out: undefined }))
    expect(await inView()).toEqual([old])
    expect(await one(old)).toMatchObject({ state: 'answered', reply: SINCE })
    expect((await one(old)).foldedUnder).toBeUndefined()
  })

  it('the switch never read in this process (a restart before the status sync): a write leaves the fold as it is; read as off, it comes back', async () => {
    const old = await asked()
    const opened = await ENTRIES[0][1](old)
    const stored = await one(old)
    forgetDecisionOneCard()
    await store.markNeedsBuzzed(NODE, opened, new Date().toISOString())
    expect(await one(old)).toEqual(stored)
    expect(await inView()).toEqual([opened])
    setDecisionOneCard(false)
    await store.markNeedsBuzzed(NODE, opened, new Date().toISOString())
    expect(await one(old)).toMatchObject({ state: 'answered', reply: SINCE })
    expect((await one(old)).foldedUnder).toBeUndefined()
    expect((await inView()).sort()).toEqual([old, opened].sort())
  })

  it('switch turned off: the next write of the node brings the folded card back answered, the decision card unchanged', async () => {
    const old = await asked()
    const opened = await ENTRIES[0][1](old)
    const decision = await one(opened)
    const join = (await one(old)).joinAfter
    setDecisionOneCard(false)
    // Any write of that node: the phone buzz mark of another card.
    const other = await store.openNodeThread(NODE, { title: 'Basil soil', text: 'Measured the soil.', reply: 'The potting mix drains well.', from: 'node', state: 'answered' }, BY())
    await store.markNeedsBuzzed(NODE, other.id, new Date().toISOString())
    const back = await one(old)
    expect(back).toMatchObject({ state: 'answered', reply: SINCE })
    expect(back.foldedUnder).toBeUndefined()
    // The join the fold wrote goes with it: off, today's code would never join them.
    expect(join?.into).toBe(opened)
    expect(back.joinAfter).toBeUndefined()
    expect(await inView()).toEqual(expect.arrayContaining([old, opened]))
    expect(await one(opened)).toEqual(decision)
    // Off, a new decision folds nothing: two cards, as today.
    const third = await store.openNodeThread(NODE, { title: 'Basil feed', text: 'Liquid feed or slow pellets?', reply: SUMMARY, from: 'node', state: 'needs', ask: 'Liquid feed or slow pellets?', options: [{ label: 'Liquid feed', recommended: true }, { label: 'Slow pellets' }], ...KIND, supersedes: [other.id], separate_reason: 'the feed is its own decision, apart from the spot' }, BY())
    expect((await one(third.id)).reply).toBe(SUMMARY)
    expect((await one(other.id)).foldedUnder).toBeUndefined()
  })
})

describe('he asks about a decision set aside (threads_answer_before_ask)', () => {
  beforeEach(() => setAnswerBeforeAsk(true))
  afterEach(() => _forgetAnswerBeforeAskForTesting())

  it('the same decision is not opened as another card, a different one is', async () => {
    const old = await asked('How much more do the small ones cost?')
    const again = { title: 'Basil pots, once more', text: POT, reply: 'Both pots were priced this week: the big one costs less. Once you pick, I order the pots today.', from: 'node', state: 'needs' as const, ask: POT, options: [{ label: 'One big pot', recommended: true }, { label: 'Three small pots' }], ...KIND }
    await expect(store.openNodeThread(NODE, again, BY())).rejects.toMatchObject({ code: 'other_open_asks', message: expect.stringContaining(old) })
    expect(await openIds()).toEqual([old])
    const other = await store.openNodeThread(NODE, { ...again, separate_reason: 'These pots are for the porch, not the kitchen' }, BY())
    expect((await openIds()).sort()).toEqual([old, other.id].sort())
  })
})
