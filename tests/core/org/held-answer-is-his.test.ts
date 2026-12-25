/**
 * How a held item (a decision letter, a Board choice) ended is on its thread as one reply, in the words
 * its answer was given in. Where he ended it (he picked, he wrote back, he put the letter away) those are
 * his own words, stored handled: never a message for him to read. The same end by another task in his
 * place is news, and stays his to read. Through the store with the switches of daily use, on both
 * backends, and once more after a word of his opened the thread again. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-held-answer-his'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { choiceOutcome, choiceThreadId, openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import type { HeldKind, HeldOutcome } from '../../../src/core/org/held-thread-model.js'
import { settleHeldInWords, type HisHeldWords } from '../../../src/core/org/held-his-words.js'
import { writeHeldThread } from '../../../src/core/org/held-threads.js'
import { letterThreadId, openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { status5Of, threadStatus } from '../../../src/core/org/thread-status5.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { EARLIER_LABEL } from '../../../src/core/org/thread-reply-view.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

const NODE = 'node-held-his'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const OPTIONS = [{ id: 'a', label: '72 cells' }, { id: 'b', label: '128 cells' }]

const ITEMS: Record<HeldKind, { id: string; open: (cur: ThreadsFile) => { file: ThreadsFile; changed: 'opened' | 'reopened' | null } }> = {
  letter: {
    id: letterThreadId('lt-trays-1'),
    open: (cur) => openLetterThread(cur, { letter: { id: 'lt-trays-1', task: NODE, subject: 'Which seed trays?', detail: 'The budget covers one of them.', options: OPTIONS, createdAt: T0 }, by: `task:${NODE}`, at: at(1) }),
  },
  choice: {
    id: choiceThreadId('board-beds', 'c-trays-1'),
    open: (cur) => openChoiceThread(cur, { choice: { board: 'board-beds', id: 'c-trays-1', task: NODE, title: 'Which seed trays?', options: OPTIONS }, by: `task:${NODE}`, at: at(1) } as Parameters<typeof openChoiceThread>[1]),
  },
}

const read = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const repliesOf = (t: OrgThread) => [t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies))
const unread = (t: OrgThread) => { const { messages } = status5Of(t as never, Date.now()); return repliesOf(t).filter((r) => r.id && messages[r.id] === 'read').map((r) => r.text) }

async function endedBy(kind: HeldKind, outcome: HeldOutcome, words?: HisHeldWords): Promise<OrgThread> {
  const { id, open } = ITEMS[kind]
  await writeHeldThread(NODE, id, open)
  expect(threadStatus(await read(id) as never, Date.now())).toBe('decide')
  await writeHeldThread(NODE, id, (cur) => { const r = settleHeldInWords(cur, id, kind, outcome, words, at(5)); return r && { file: r.file, changed: 'settled' as const } })
  return read(id)
}

describe.each([['the files', false], ['the database', true]])('kept in %s', (_name, database) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: database } })
    _resetThreadsBackendForTesting(database)
    await refreshPromptInputs()
  })
  afterAll(async () => {
    closeThreadsDb()
    _resetThreadsBackendForTesting(undefined)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  const HIS: Array<[string, HeldKind, HeldOutcome, HisHeldWords?]> = [
    ['he picked on a letter', 'letter', { kind: 'his', words: 'You answered: 72 cells' }],
    ['he picked on a Board choice', 'choice', choiceOutcome({ option: 'a', label: '72 cells' })],
    ['he wrote back to a letter', 'letter', { kind: 'his', words: 'You wrote back: \u201cNeither, we sow in the bed.\u201d' }, { text: 'Neither, we sow in the bed.', at: at(5), letter: 'lt-trays-1' }],
    ['he put a letter away', 'letter', { kind: 'moot', words: 'Archived in the inbox: nothing to decide here.', byHim: true }],
  ]
  it.each(HIS)('%s: how it ended is his own word, handled, with nothing to read', async (_what, kind, outcome, words) => {
    const t = await endedBy(kind, outcome, words)
    const said = repliesOf(t).filter((r) => r.text === (outcome as { words: string }).words)
    expect(said).toHaveLength(1)
    expect(said[0]).toMatchObject({ from: 'summary', acted: { how: 'reply' } })
    expect(unread(t)).toEqual([])
    // Opened again by a word of his, it is work, never his own answer to read.
    await store.fileThreadMessage(NODE, { text: 'Order them this week, please.', via: 'follow-up', threadId: t.id, at: at(20) })
    const again = await read(t.id)
    expect(again.closed).toBeUndefined()
    expect(repliesOf(again).find((r) => r.id === said[0]!.id)?.acted).toBeDefined()
    expect(unread(again)).toEqual([])
  })

  it('another task answered it for him: news, his to read', async () => {
    const words = 'Answered for you by Seed orders: 72 cells'
    const t = await endedBy('letter', { kind: 'for_him', words })
    expect(unread(t)).toEqual([words])
    expect(threadStatus(t as never, Date.now())).toBe('read')
  })

  /** The status the server gives each of the node's messages that asks something of him, by its words. */
  const asksHim = (t: OrgThread) => {
    const { messages } = status5Of(t as never, Date.now())
    const words = new Map([[(t.opener as { id?: string }).id, t.opener!.text], ...repliesOf(t).map((r) => [r.id, r.ask ?? r.text] as const)])
    return Object.entries(messages).filter(([, m]) => m === 'read' || m === 'decide').map(([key, m]) => [m, words.get(key)])
  }

  it.each(HIS)('%s, then he writes on it: the item\'s own first line is read with his answer, so it is work', async (_what, kind, outcome, words) => {
    const t = await endedBy(kind, outcome, words)
    await store.fileThreadMessage(NODE, { text: 'Order them this week, please.', via: 'follow-up', threadId: t.id, at: at(20) })
    const again = await read(t.id)
    expect(asksHim(again)).toEqual([])
    expect(threadStatus(again as never, Date.now())).toBe('wip')
  })

  it.each(HIS)('%s, then the node asks something new: it needs him, for the new question alone', async (_what, kind, outcome, words) => {
    const t = await endedBy(kind, outcome, words)
    await store.fileThreadMessage(NODE, { text: 'Order them this week, please.', via: 'follow-up', threadId: t.id, at: at(20) })
    await store.patchThread(NODE, t.id, { state: 'needs', ask: 'Deliver to the shed or the porch?', options: [{ id: 's', label: 'The shed' }, { id: 'p', label: 'The porch' }], user_kind: 'spending', user_kind_why: 'It buys orchard supplies with real money' } as never, 'agent')
    const asked = await read(t.id)
    expect(asksHim(asked)).toEqual([['decide', 'Deliver to the shed or the porch?']])
    expect(threadStatus(asked as never, Date.now())).toBe('decide')
  })

  it('a result another card brings in by a merge is his to read, his own answer beside it is not', async () => {
    const other = await store.fileThreadMessage(NODE, { text: 'Is the bench clear?', via: 'chat', at: at(0) })
    await store.patchThread(NODE, other.thread.id, { state: 'answered', reply: 'The bench is clear; the old pots went to the shed.' } as never, 'agent')
    const t = await endedBy('letter', { kind: 'his', words: 'You answered: 72 cells' })
    await store.fileThreadMessage(NODE, { text: 'Order them this week, please.', via: 'follow-up', threadId: t.id, at: at(20) })
    await store.mergeThread(NODE, other.thread.id, t.id, 'human')
    const joined = await read(t.id)
    expect(asksHim(joined)).toEqual([['read', 'The bench is clear; the old pots went to the shed.']])
    expect(threadStatus(joined as never, Date.now())).toBe('read')
  })

  it('a note of the node\'s under his own words is a message of its own, his to read; his words are not', async () => {
    const note = 'The old pots went to the shed, by the door.'
    const t = await endedBy('letter', { kind: 'his', words: `You answered: 72 cells\n\n${EARLIER_LABEL.en} ${note}` })
    expect(repliesOf(t).find((r) => r.text === 'You answered: 72 cells')?.acted).toMatchObject({ how: 'reply' })
    expect(asksHim(t)).toEqual([['read', note]])
  })
})
