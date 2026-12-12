/**
 * A tangent the reply marks apart gets its own card (experiment threads_apart_own_card,
 * src/core/org/reply-card-apart.ts), on a real server and the real card-line path
 * (tests/helpers/reply-card-flow.ts). QA r23 (2026-12-12): his message right after his last one is
 * filed on that one's card by timing; the reply's line for that card says another title and
 * apart="<why>" (under= a parent with threads_followup_joins on, or apart alone off). Before: the
 * tangent stayed one more box on that card. Now it leaves for a card of its own, with the line.
 *
 * The review's blockers of the first try (87c99255bb), each a case here:
 *   B1 a line that restates its card's title and reason moves nothing;
 *   B2 a decision line kept apart is written once, on the new card (the Stop check holds it);
 *   B3 the card left keeps a record the chat's rule follows, and a second application of the same
 *      lines (an end heard twice, a restart) splits nothing again nor writes the tangent onto it.
 * Review r27 M2: the same under= with apart= line again is one hang, never a split (its reason is stored).
 * Round 2 (review r23-B3 round 1): M-b a line held for its split still has its under= tried at the
 * Stop check, so a bad one holds the turn and the session fixes it; L-a the Done check reads that
 * line on the new card at the turn's end, never against the card it was filed on.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI, the model's reads. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-apart-own-card-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// Walnut's own grouping reads nothing here: the session's lines are what is watched.
vi.mock('../../src/core/org/thread-layers-auto.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/org/thread-layers-auto.js')>()),
  noteTurnPlaced: async () => {},
}))

import { readThreads } from '../../src/core/org/threads-store.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { followUpJoinsNow, threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { listTasksByIds } from '../../src/core/task-manager.js'
import { apartOutTo } from '../../src/core/org/reply-thread.js'
import { setDoneJudgeOverride, setDoneReadTimes } from '../../src/core/org/done-has-result.js'
import { doneLateSettled } from '../../src/core/org/done-read.js'
import { cliTakesAndAnswers, filedUnder, flow, setTag, say, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f023'

async function switches(joins: boolean, own = true, done = false): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_matter: true, threads_layers: true, threads_followup_joins: joins, threads_apart_own_card: own, threads_done_has_result: done })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true); expect(threadsLayersNow()).toBe(true); expect(followUpJoinsNow()).toBe(joins) }, { timeout: 5000 })
}
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
/** The open thread holding his message with these words. */
const holding = async (text: string) => (await threads()).find((t) => !t.mergedInto && !t.closed && t.messages.some((m) => m.text === text))
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: filedUnder(rows[0]) } }
const line = (id: string, more = '') => `<walnut-card thread="${id}" state="answered"${more}/>`
const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
const leaves = (text: string, from: string) => vi.waitFor(async () => expect((await holding(text))?.id).not.toBe(from), { timeout: 20_000, interval: 200 })

let bed = ''

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  setAuditReadOverride('join', async (input) => [...input.matchAll(/^(\d+)\. A:/gm)].map(([, i]) => `${i} UNSURE: not read`).join('\n'))
  await startFlow({ sid: SID, title: 'Allotment helper', project: 'Allotment' })
  // His messages minutes apart are one conversation, as in production (the flow turns the join off).
  process.env.WALNUT_THREAD_JOIN_SECS = '180'
  await switches(true)
  const { rows, id } = await asks('How deep should I dig the new carrot bed?')
  bed = id
  const reply = `Two spades deep, and take the stones out.\n\n${line(bed, ' title="Carrot bed digging"')}`
  expect((await stopHook(reply)).decision).toBeUndefined()
  await turnEnds(rows, reply)
  await settled(bed)
}, 60_000)
afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  setAuditReadOverride('join', null)
  _resetOrgEnabledForTesting()
  await stopFlow()
})

/** A separate piece of work of the bed (its own sub-card, titled), then his message right after it, filed there by timing. */
async function seedThen(seedAsk: string, seedTitle: string, next: string, seedApart = true): Promise<{ seed: string; rows: Awaited<ReturnType<typeof cliTakesAndAnswers>> }> {
  const { rows, id: seed } = await asks(seedAsk)
  await turnEnds(rows, `Ordered.\n\n${line(seed, ` title="${seedTitle}" under="${bed}"${seedApart ? ' apart="placing an order with the seed shop"' : ''}`)}`)
  await settled(seed)
  expect((await thread(seed)).branchOf?.id).toBe(bed)
  await say(next)
  const after = await cliTakesAndAnswers()
  // The shape QA met: his message went to the seed card for coming right after his message there.
  expect(filedUnder(after[0]!)).toBe(seed)
  expect((await holding(next))?.id).toBe(seed)
  return { seed, rows: after }
}

describe('a tangent the reply marks apart is its own card', () => {
  it('follow-up joins on: under= with apart= and a new title: a sub-card of its own; the card left keeps a record the chat follows, and a second application splits nothing again (B3)', async () => {
    const tangent = 'Also the shed door wants a new coat of paint.'
    const { seed, rows } = await seedThen('Can you also order the seed for the bed?', 'Carrot seed order', tangent)
    const reply = `Paint it on a dry morning, two thin coats.\n\n${line(seed, ` title="Shed door paint" under="${bed}" apart="painting the shed is its own job"`)}`
    expect((await stopHook(reply)).decision).toBeUndefined()
    await turnEnds(rows, reply)
    await leaves(tangent, seed)
    const own = (await holding(tangent))!
    await vi.waitFor(async () => expect((await thread(own.id)).title).toBe('Shed door paint'), { timeout: 20_000, interval: 200 })
    expect((await thread(own.id)).branchOf?.id).toBe(bed)
    expect(own.messages.map((m) => m.text)).toEqual([tangent])
    expect(own.messages[0]!.joined).toBeUndefined()
    // The seed card keeps its own subject and title, without his tangent, and the record names the new card.
    const left = await thread(seed)
    expect(left.messages.some((m) => m.text === tangent)).toBe(false)
    expect(left.title).toBe('Carrot seed order')
    expect(left.branchOf?.id).toBe(bed)
    expect(left.apartOut?.map((e) => e.to)).toEqual([own.id])
    // The chat card's rule for that line (web hidden-card-lines-model.ts threadNow) opens the new card.
    expect(apartOutTo(left, { title: 'Shed door paint', apart: 'painting the shed is its own job' })).toBe(own.id)
    // B3: the same lines applied again (an end heard twice, a late end after a restart): nothing more moves, the seed card keeps its title.
    const count = (await threads()).length
    const task = (await listTasksByIds([flow.taskId]))[0]!
    await applyReplyCards({ task, sessionId: SID, reply, endedAt: new Date().toISOString() })
    expect((await threads()).length).toBe(count)
    expect((await thread(seed)).title).toBe('Carrot seed order')
    expect((await thread(seed)).apartOut?.length).toBe(1)
    expect((await holding(tangent))?.id).toBe(own.id)
  }, 120_000)

  it('follow-up joins off: apart= alone with a new title: a card of its own', async () => {
    await switches(false)
    try {
      const tangent = 'Also the compost heap wants turning this week.'
      const { seed, rows } = await seedThen('Can you order the fence posts too?', 'Fence posts', tangent, false)
      await turnEnds(rows, `Turn it once with a fork, then cover it.\n\n${line(seed, ' title="Compost turning" apart="turning the compost is another matter"')}`)
      await leaves(tangent, seed)
      const own = (await holding(tangent))!
      expect(own.branchOf).toBeUndefined()
      await vi.waitFor(async () => expect((await thread(own.id)).title).toBe('Compost turning'), { timeout: 20_000, interval: 200 })
      const left = await thread(seed)
      expect(left.messages.some((m) => m.text === tangent)).toBe(false)
      expect(left.title).toBe('Fence posts')
    } finally { await switches(true) }
  }, 120_000)

  it('B1: a line that restates its card\'s title and reason leaves his follow-up where it was filed', async () => {
    const more = 'Make it the early variety please.'
    const { seed, rows } = await seedThen('Can you order the onion sets as well?', 'Onion sets', more)
    await turnEnds(rows, `Early variety it is.\n\n${line(seed, ` title="Onion sets" under="${bed}" apart="placing an order with the seed shop"`)}`)
    await new Promise((r) => setTimeout(r, 1500))
    expect((await holding(more))?.id).toBe(seed)
    expect((await thread(seed)).apartOut).toBeUndefined()
  }, 120_000)

  // Review r27 M2: an untitled line once split any card with no reason stored, and a session's under= with apart= stored none.
  it('M2: a line with under= and apart= given again with the same reason is one hang: his message joined by time on that subject stays', async () => {
    const why = 'a second piece of work of the bed'
    const { rows, id: seed } = await asks('Can you also order the netting for the bed?')
    const placing = `Ordered.\n\n${line(seed, ` under="${bed}" apart="${why}"`)}`
    expect((await stopHook(placing)).decision).toBeUndefined()
    await turnEnds(rows, placing)
    await settled(seed)
    expect((await thread(seed)).branchOf?.id).toBe(bed)
    expect((await thread(seed)).apart?.reason, 'the hang stores its reason').toBe(why)
    // His next message on that subject, filed on the card by timing.
    const more = 'Make the netting the fine mesh one.'
    await say(more)
    const after = await cliTakesAndAnswers()
    expect(filedUnder(after[0]!)).toBe(seed)
    expect((await thread(seed)).messages.find((m) => m.text === more)?.joined).toBe('recent')
    const again = `Fine mesh it is.\n\n${line(seed, ` under="${bed}" apart="${why}"`)}`
    expect((await stopHook(again)).decision).toBeUndefined()
    await turnEnds(after, again)
    await new Promise((r) => setTimeout(r, 1500))
    expect((await holding(more))?.id).toBe(seed)
    expect((await thread(seed)).apartOut).toBeUndefined()
    expect((await thread(seed)).branchOf?.id).toBe(bed)
  }, 120_000)

  it('B2: a decision line kept apart is put up once, on the new card, never on the card it was filed on', async () => {
    // Not a question: with threads_each_question a question opens its own card, never a join by timing.
    const tangent = 'Also we want a water butt for the shed.'
    const { seed, rows } = await seedThen('Can you order the leek seedlings?', 'Leek seedlings', tangent)
    const reply = `A 200 litre butt fits by the shed.\n\n<walnut-card thread="${seed}" state="needs" title="Water butt" apart="a water butt is a purchase of its own" ask="Buy the 200 litre water butt?" summary="One fits by the shed downpipe." options="Buy it; Wait till spring" kind="spending" why="it costs money"/>`
    expect((await stopHook(reply)).decision).toBeUndefined()
    // The Stop check held the line for the turn's end: nothing is up on the seed card yet.
    expect((await thread(seed)).state).not.toBe('needs')
    await turnEnds(rows, reply)
    await leaves(tangent, seed)
    const own = (await holding(tangent))!
    await vi.waitFor(async () => expect((await thread(own.id)).state).toBe('needs'), { timeout: 20_000, interval: 200 })
    expect((await thread(seed)).state).not.toBe('needs')
    // One decision for the ask, on the new card only.
    expect((await threads()).filter((t) => t.state === 'needs' && JSON.stringify(t).includes('Buy the 200 litre water butt?')).map((t) => t.id)).toEqual([own.id])
  }, 120_000)

  it('the switch off: today\'s behavior, his message stays on the card it was filed on', async () => {
    await switches(true, false)
    try {
      const tangent = 'Also the gate hinge squeaks.'
      const { seed, rows } = await seedThen('Can you order the bean poles?', 'Bean poles', tangent)
      await turnEnds(rows, `Oil it.\n\n${line(seed, ` title="Gate hinge" under="${bed}" apart="the gate is its own small job"`)}`)
      await new Promise((r) => setTimeout(r, 1500))
      expect((await holding(tangent))?.id).toBe(seed)
    } finally { await switches(true) }
  }, 120_000)

  it('M-b: a line held for its split still has its under= tried at the Stop check: a bad one holds the turn, the fixed one splits', async () => {
    const tangent = 'Also the rhubarb crowns want splitting this autumn.'
    const { seed, rows } = await seedThen('Can you order the garlic cloves?', 'Garlic cloves', tangent)
    const bad = `Split them in November.\n\n${line(seed, ' title="Rhubarb splitting" under="th-0a1b2c3d4e5f" apart="splitting the rhubarb is its own job"')}`
    const held = await stopHook(bad)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`${seed} was not put under another thread`)
    // The trial ran on a copy: nothing moved, and the refusal names the card the session wrote, never the copy's new one.
    expect((await holding(tangent))?.id).toBe(seed)
    expect(held.reason).toMatch(new RegExp(`hang ${seed} under`))
    const fixed = `Split them in November.\n\n${line(seed, ` title="Rhubarb splitting" under="${bed}" apart="splitting the rhubarb is its own job"`)}`
    expect((await stopHook(fixed)).decision).toBeUndefined()
    await turnEnds(rows, fixed)
    await leaves(tangent, seed)
    const own = (await holding(tangent))!
    await vi.waitFor(async () => expect((await thread(own.id)).branchOf?.id).toBe(bed), { timeout: 20_000, interval: 200 })
  }, 120_000)

  it('L-a: the Done check reads a held line on its new card at the turn\'s end, never against the card it was filed on', async () => {
    const judged: string[] = []
    setDoneReadTimes({ capMs: 10_000, stopWaitMs: 300 })
    setDoneJudgeOverride(async (input) => {
      judged.push(...input.split('\n').filter((l) => l.startsWith('{')).map((l) => (JSON.parse(l) as { id: string }).id))
      return ''
    })
    await switches(true, true, true)
    try {
      const tangent = 'Also the greenhouse glass has a crack.'
      const { seed, rows } = await seedThen('Can you order the pea netting?', 'Pea netting', tangent)
      const reply = `Tape it for now and order a pane.\n\n${line(seed, ` title="Greenhouse pane" under="${bed}" apart="the greenhouse repair is its own job" summary="Tape the crack, and a new pane is on order from the glazier."`)}`
      expect((await stopHook(reply)).decision).toBeUndefined()
      expect(judged).not.toContain(seed)
      await turnEnds(rows, reply)
      await leaves(tangent, seed)
      const own = (await holding(tangent))!
      await doneLateSettled(SID)
      await vi.waitFor(() => expect(judged).toContain(own.id), { timeout: 20_000, interval: 200 })
      expect(judged).not.toContain(seed)
    } finally {
      setDoneJudgeOverride(null)
      setDoneReadTimes()
      await switches(true)
    }
  }, 120_000)
})
