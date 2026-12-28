/**
 * One rule for whether the CLI took his message's queue row (src/core/org/reply-queued.ts): the
 * fence (queuedUnread) and the live card's held-back words (queueFateOf) read the same placement of
 * the same queue read (queuedLines), so they never disagree. A row the CLI holds (`processing`) for
 * a CLI that reports its queue (`lineTracked`) is taken only on the runner's own word (the CLI
 * started it, or settled it and its removal is on its way: the live card's race, round 2 L4); any
 * other waits, a row marked before its write is registered and every row after a restart included
 * (round 3, R3-1). An untracked one waits while the runner says it was only written (M2). Real queue
 * file and the runner's own line registry. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-queue-taken-rule') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { enqueueMessage, markNextProcessing, markProcessing, removeProcessed, resetCache } from '../../../src/core/session-message-queue.js'
import { awaitAnswer, awaitLine, forgetReleasing, noteReleasing, resetLineConsumption, takeLine } from '../../../src/providers/line-consumption.js'
import { noteEndHeard, noteLinesTaken, resetLinesTakenForTesting, takenBeforeLastEnd } from '../../../src/providers/lines-taken-since.js'
import { parkMessages } from '../../../src/core/session-queue-park.js'
import { composeHinted, renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { emptyThreads, fileMessage, type OrgThread } from '../../../src/core/org/threads-model.js'
import { fenceTurn, notRead, queueFateOf, queuedLines, queuedUnread } from '../../../src/core/org/reply-queued.js'
import { seenUpTo } from '../../../src/core/org/reply-card.js'
import { answeredHere } from '../../../src/core/org/reply-card-decision.js'

const SID = 'a11ce000-0000-4000-8000-00000000f00d'
const WORDS = 'when do the tulip bulbs go in?'

async function oneQuestion(): Promise<{ t: OrgThread; rowId: string }> {
  const at = new Date().toISOString()
  const filed = fileMessage(emptyThreads('garden-node'), { text: WORDS, via: 'chat', sid: SID, at })
  const t = filed.file.threads[0]!
  const row = await enqueueMessage(SID, composeHinted(WORDS, { before: [renderHintBlock('threads', `filed under thread ${t.id} "Tulips"`)], after: [] }), { sentBy: 'person' })
  return { t, rowId: row.id }
}

/** What the fence, the live card and the card line (the newest message the reply saw: status-thread-line.ts upTo) each read. */
async function read(t: OrgThread): Promise<{ unread: boolean; fate: string; taken: boolean | undefined; lineSaw: boolean }> {
  const lines = await queuedLines(SID)
  return { unread: queuedUnread(t, lines, t.messages[0]!), fate: queueFateOf(t, t.messages[0]!, lines), taken: lines.get(t.id)?.[0]?.taken, lineSaw: seenUpTo(t, { queued: lines }) === t.messages[0]!.id }
}

beforeEach(async () => {
  resetCache()
  resetLineConsumption()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(() => { resetLineConsumption(); resetLinesTakenForTesting(); resetCache() })

describe('whether the CLI took his message\'s row: one rule, read by the fence and the live card alike', () => {
  it('still in line: waiting, unread', async () => {
    const { t } = await oneQuestion()
    expect(await read(t)).toEqual({ unread: true, fate: 'waiting', taken: undefined, lineSaw: false })
  })

  it('written into a busy CLI and not taken yet: waiting, unread (M2)', async () => {
    const { t, rowId } = await oneQuestion()
    const rows = await markProcessing(SID)
    expect(rows.map((r) => r.id)).toEqual([rowId])
    awaitLine(SID, 'line-1', rows)
    expect(await read(t)).toEqual({ unread: true, fate: 'waiting', taken: undefined, lineSaw: false })
  })

  // The live card's recording, D1: the line was refused as "he wrote since" while the words were filed.
  it('the CLI took its line and the row has not left yet: taken, read, and the line saw it (the live card\'s race, L4; D1)', async () => {
    const { t } = await oneQuestion()
    const rows = await markProcessing(SID)
    awaitLine(SID, 'line-1', rows)
    takeLine(SID, 'line-1')
    expect(await read(t)).toEqual({ unread: false, fate: 'taken', taken: true, lineSaw: true })
  })

  it('its row left the queue: no line, read, and unsure for the live card', async () => {
    const { t } = await oneQuestion()
    await markProcessing(SID)
    await removeProcessed(SID)
    expect(await read(t)).toEqual({ unread: false, fate: 'unsure', taken: undefined, lineSaw: true })
  })
})

// 2026-12-22: his message held as chat names no thread in its note, so its queue row was skipped: a turn that
// ended with it still in line took it for read and filed it under that turn's thread, unread by the session.
it('his message held as chat, still in line: unread by its row id, and read once the CLI took it', async () => {
  const id = `qm-${Date.now()}-tulips`
  const t = fileMessage(emptyThreads('garden-node'), { text: WORDS, via: 'chat', sid: SID, at: new Date().toISOString(), key: id }).file.threads[0]!
  await enqueueMessage(SID, composeHinted(WORDS, { before: [renderHintBlock('threads', 'his message (#4) is chat until a thread takes it.')], after: [] }), { sentBy: 'person', id })
  const rows = await markProcessing(SID)
  awaitLine(SID, 'line-1', rows)
  expect(queuedUnread(t, await queuedLines(SID), t.messages[0]!)).toBe(true)
  const turn = { sid: SID, upTo: new Date(Date.now() + 1000).toISOString() }
  expect(fenceTurn(turn, { threads: [t] }, await queuedLines(SID)).queued).toEqual([t.messages[0]!.id])
  takeLine(SID, 'line-1')
  expect(queuedUnread(t, await queuedLines(SID), t.messages[0]!)).toBe(false)
})

// Review 2026-12-05 round 3, R3-1: a tracked row the runner cannot vouch for waits, whatever its status says.
describe('a row whose CLI reports its queue: taken only on the runner\'s own word', () => {
  it('a row parked: waiting, unread', async () => {
    const { t } = await oneQuestion()
    const rows = await markProcessing(SID, null, { tracked: true })
    await parkMessages(rows, 'The folder is gone.')
    expect(await read(t)).toEqual({ unread: true, fate: 'waiting', taken: undefined, lineSaw: false })
  })

  it('Q1: marked processing for a write in the middle of a turn, its line not registered yet: waiting, unread', async () => {
    const { t } = await oneQuestion()
    await markProcessing(SID, null, { tracked: true, midTurn: true })
    expect(await read(t)).toEqual({ unread: true, fate: 'waiting', taken: undefined, lineSaw: false })
  })

  it('Q2: written into a busy CLI and registered, then the leader restarts: still waiting, unread', async () => {
    const { t } = await oneQuestion()
    const rows = await markProcessing(SID, null, { tracked: true, midTurn: true })
    awaitLine(SID, 'line-1', rows, 4242)
    expect((await read(t)).unread).toBe(true)
    resetLineConsumption()
    expect(await read(t)).toEqual({ unread: true, fate: 'waiting', taken: undefined, lineSaw: false })
  })

  it('the CLI took its line, its answer pending: taken, and the line saw it', async () => {
    const { t } = await oneQuestion()
    const rows = await markProcessing(SID, null, { tracked: true })
    awaitLine(SID, 'line-1', rows, 4242)
    takeLine(SID, 'line-1')
    awaitAnswer(SID, 'line-1', rows, 4242, 0)
    expect(await read(t)).toEqual({ unread: false, fate: 'taken', taken: true, lineSaw: true })
  })

  it('the CLI answered it, the row\'s removal on its way (D1): taken; once that ends it says nothing more', async () => {
    const { t, rowId } = await oneQuestion()
    await markProcessing(SID, null, { tracked: true })
    noteReleasing(SID, [rowId])
    expect(await read(t)).toEqual({ unread: false, fate: 'taken', taken: true, lineSaw: true })
    forgetReleasing(SID, [rowId])
    expect(await read(t)).toEqual({ unread: true, fate: 'waiting', taken: undefined, lineSaw: false })
  })
})

// 2026-12-28: a turn's words are filed a moment after its end is heard; a line the CLI took in that moment was not read by it.
describe('a line the CLI took after a turn\'s end was heard waits for that end, and for no later one', () => {
  const at = async (t: OrgThread, trace?: string) => queuedUnread(t, await queuedLines(SID, trace ? { trace } : {}), t.messages[0]!)
  const take = async () => {
    const rows = await markProcessing(SID, null, { tracked: true, midTurn: true })
    awaitLine(SID, 'line-1', rows, 4242)
    return () => { noteLinesTaken(SID, takeLine(SID, 'line-1')); awaitAnswer(SID, 'line-1', rows, 4242, 0) }
  }

  it('taken, then gone from the queue: unread by the end before it, read by the next end and by a reader of now', async () => {
    const { t } = await oneQuestion()
    const started = await take()
    noteEndHeard('end-1', SID)
    started()
    expect(await at(t, 'end-1')).toBe(true)
    expect(await at(t)).toBe(false)
    noteEndHeard('end-2', SID)
    expect(await at(t, 'end-2')).toBe(false)
    await removeProcessed(SID)
    expect(await at(t, 'end-1')).toBe(true)
    expect(await at(t, 'end-2')).toBe(false)
  })

  it('taken before the end was heard: read by it', async () => {
    const { t } = await oneQuestion()
    ;(await take())()
    noteEndHeard('end-1', SID)
    expect(await at(t, 'end-1')).toBe(false)
  })

  it('a CLI that never says when it takes a line: written after the end was heard, unread by it', async () => {
    const { t } = await oneQuestion()
    noteEndHeard('end-1', SID)
    await markProcessing(SID)
    await removeProcessed(SID)
    expect(await at(t, 'end-1')).toBe(true)
    expect(await at(t)).toBe(false)
  })

  it('an engine given one message a turn: handed over after the end was heard, unread by it', async () => {
    const { t } = await oneQuestion()
    noteEndHeard('end-1', SID)
    expect(await markNextProcessing(SID)).toHaveLength(1)
    expect(await at(t, 'end-1')).toBe(true)
    await removeProcessed(SID)
    expect(await at(t, 'end-1')).toBe(true)
    noteEndHeard('end-2', SID)
    expect(await at(t, 'end-2')).toBe(false)
  })

  it('a line sent again to a new process after an end: its last take counts', async () => {
    const { t } = await oneQuestion()
    const rows = await markProcessing(SID, null, { tracked: true })
    noteLinesTaken(SID, rows)
    noteEndHeard('end-1', SID)
    noteLinesTaken(SID, rows)
    await removeProcessed(SID)
    expect(await at(t, 'end-1')).toBe(true)
  })

  it('a decision of the same reply: the card is not answered over a question taken after the end, and is by the next end', async () => {
    const { t } = await oneQuestion()
    const started = await take()
    noteEndHeard('end-1', SID)
    started()
    noteEndHeard('end-2', SID)
    const line = { thread: t.id, state: 'answered' as const, part: 'The tulip bulbs go in this week.' }
    expect(await answeredHere([t], SID, [line], await queuedLines(SID, { trace: 'end-1' }))).toEqual([])
    expect(await answeredHere([t], SID, [line], await queuedLines(SID, { trace: 'end-2' }))).toEqual([t.id])
  })

  it('answered since by its own turn: still unseen by the end before it, for the card line, the turn and the part alike', async () => {
    const { t, rowId } = await oneQuestion()
    const started = await take()
    noteEndHeard('end-1', SID)
    started()
    const lines = await queuedLines(SID, { trace: 'end-1' })
    const m = { ...t.messages[0]!, key: rowId, answer: { text: 'This week.', at: new Date().toISOString() } }
    const now = { ...t, messages: [m] } as OrgThread
    expect(queuedUnread(now, lines, m)).toBe(true)
    expect(notRead(lines).unread(now, m)).toBe(true)
    expect(seenUpTo(now, { queued: lines })).toBe('')
    expect(fenceTurn({ sid: SID, upTo: new Date(Date.now() + 1000).toISOString() }, { threads: [now] }, lines).queued).toEqual([m.id])
    // Read as now, its answer says it was read.
    expect(seenUpTo(now, { queued: await queuedLines(SID) })).toBe(m.id)
  })

  it('the lines a turn that ended had read are those taken before the newest end', async () => {
    const { rowId } = await oneQuestion()
    const started = await take()
    noteEndHeard('end-1', SID)
    started()
    expect(takenBeforeLastEnd(SID)).toEqual([])
    noteEndHeard('end-2', SID)
    expect(takenBeforeLastEnd(SID)).toEqual([rowId])
  })

  it('a turn\'s end said again after the next line was taken: that line is not the ended turn\'s', async () => {
    const { rowId } = await oneQuestion()
    const started = await take()
    noteEndHeard('end-1', SID, 7)
    started()
    noteEndHeard('end-1-again', SID, 7)
    expect(takenBeforeLastEnd(SID)).toEqual([])
    noteEndHeard('end-2', SID, 8)
    expect(takenBeforeLastEnd(SID)).toEqual([rowId])
  })

  it('another session\'s end, and an end nobody heard, say nothing', async () => {
    const { t } = await oneQuestion()
    const started = await take()
    noteEndHeard('end-1', 'a11ce000-0000-4000-8000-00000000beef')
    started()
    expect(await at(t, 'end-1')).toBe(false)
    expect(await at(t, 'end-unknown')).toBe(false)
  })
})

// The reviewer's probes, as written (review-r3/r3.probe.test.ts).
describe('r3 probes: a processing row the runner cannot vouch for', () => {
  it('Q1 marked processing for a mid-turn write, not yet registered (injectMidTurn awaits before writeMessage): what does the turn ending now read?', async () => {
    const { t } = await oneQuestion()
    await markProcessing(SID, null, { tracked: true, midTurn: true })
    const r = await read(t)
    expect(r.unread).toBe(true)
  })
  it('Q2 written into a busy CLI, then the leader restarts (registry is memory): what does the next turn end read?', async () => {
    const { t } = await oneQuestion()
    const rows = await markProcessing(SID, null, { tracked: true, midTurn: true })
    awaitLine(SID, 'line-1', rows, 4242)
    resetLineConsumption() // restart: the queue file keeps the row processing, the runner's memory is gone
    const after = await read(t)
    expect(after.unread).toBe(true)
  })
})

