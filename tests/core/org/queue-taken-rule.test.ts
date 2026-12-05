/**
 * One rule for whether the CLI took his message's queue row (src/core/org/reply-queued.ts): the
 * fence (queuedUnread) and the live card's held-back words (queueFateOf) read the same placement of
 * the same queue read (queuedLines), so they never disagree. A row the CLI holds (`processing`) is
 * taken unless the runner says its line was only written into the CLI and not taken yet
 * (providers/line-consumption.ts awaitedRowIds): the live card's race (the row the turn took leaves
 * the queue a moment after its words, review round 2, L4) and a line written into a busy CLI (M2)
 * both read right. Real queue file and the runner's own line registry. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-queue-taken-rule') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { enqueueMessage, markProcessing, removeProcessed, resetCache } from '../../../src/core/session-message-queue.js'
import { awaitLine, resetLineConsumption, takeLine } from '../../../src/providers/line-consumption.js'
import { composeHinted, renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { emptyThreads, fileMessage, type OrgThread } from '../../../src/core/org/threads-model.js'
import { queueFateOf, queuedLines, queuedUnread } from '../../../src/core/org/reply-queued.js'
import { seenUpTo } from '../../../src/core/org/reply-card.js'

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
afterEach(() => { resetLineConsumption(); resetCache() })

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
