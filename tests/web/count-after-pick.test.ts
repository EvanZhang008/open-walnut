/**
 * The key at the top of a Threads list counts a card exactly while its head says "Needs you", through his pick
 * on a decision and a reload after it. 2026-12-25: a card with a decision and one unread update; he picked, the
 * head said "Needs you" for the update, and the count dropped by one, because the count asked the old read marks
 * (his pick is a message of his with no answer yet, so the card "owes him") and the head the stored acts. Each
 * card is as the store serves it before and after the pick. Invented garden data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-count-after-pick'))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import * as store from '../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { status5Of, type Status5Thread } from '../../src/core/org/thread-status5.js'
import { drawnGroups, groupThreads } from '../../src/core/org/thread-groups.js'
import { listedForHim } from '../../src/core/org/thread-view.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { pageSweep, nextSweepCard, type SweepDrawn } from '../../web/src/components/org/thread-sweep-page-model'

const NOW = Date.now()
const at = (m: number) => new Date(NOW - m * 60_000).toISOString()
const ID = 'th-000000000001'
const NODE = 'node-count-pick'
const ASK = { askId: 'ak-1', ask: 'Now or wait?', options: [{ id: 'a', label: 'Now' }, { id: 'b', label: 'Later' }] }
const asked = (id: string, min: number, text: string, replies: object[], req: number) => ({ id, at: at(min), text, via: 'chat', readsNothing: true, req, replies })
const reply = (n: number, min: number, kind: string, text: string, more = {}) => ({ name: `A${n}`, n, id: `rp-00000000000${n}`, at: at(min), filedAt: at(min), kind, from: kind === 'ask' ? 'ask' : 'summary', text, ...more })
const decision = (n: number) => reply(n, 10, 'ask', 'Now or wait?', { ask: 'Now or wait?', askId: 'ak-1', options: ['Now', 'Later'] })
/** The unread message beside the decision: an update under the same message of his, which his pick reads (request-replied.ts); one under another message of his; the thread's summary said by no reply; and none. */
const CARDS: Array<[string, 'read' | 'wip', object]> = [
  ['an update stored under his message', 'wip', { reply: 'The hose is mended.', replyAt: at(30), messages: [asked('tm-000000000001', 40, 'Dig?', [reply(1, 30, 'update', 'The hose is mended.'), decision(2)], 1)] }],
  ['an update stored under his message, the summary since taken off', 'wip', { messages: [asked('tm-000000000001', 40, 'Dig?', [reply(1, 30, 'update', 'The hose is mended.'), decision(2)], 1)] }],
  ['an update stored under another message of his', 'read', { messages: [asked('tm-000000000002', 45, 'Is the hose mended?', [reply(1, 30, 'update', 'The hose is mended.')], 1), asked('tm-000000000001', 40, 'Dig?', [decision(2)], 2)] }],
  // Those words stand over the question he presses, in the message that asks it (ask-words.ts oneQuestion): his press reads them.
  ['the thread\'s summary, said by no reply', 'wip', { reply: 'The hose is mended.', replyAt: at(30), messages: [asked('tm-000000000001', 40, 'Dig?', [decision(1)], 1)] }],
  ['nothing else', 'wip', { messages: [asked('tm-000000000001', 40, 'Dig?', [decision(1)], 1)] }],
]

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
})

/** The node's rows as the list route serves them, each with its status. */
async function served(): Promise<OrgThread[]> {
  return (await store.readThreads(NODE)).threads.map((t) => ({ ...t, status5: status5Of(t as unknown as Status5Thread, Date.now()) })) as unknown as OrgThread[]
}
const headOf = (t: OrgThread) => (t as unknown as { status5: { thread: string } }).status5.thread
/** The list drawn anew over `rows` (a reload): nothing of his presses is held. */
function drawn(rows: readonly OrgThread[]): SweepDrawn {
  const now = Date.now()
  const listed = new Set(listedForHim(rows as never, now).map((t: { id: string }) => t.id))
  return { groups: drawnGroups(groupThreads(rows as never, now)) as never, rows, held: () => null, shown: (t) => listed.has(t.id), shared: new Set() }
}
const counted = (rows: readonly OrgThread[]) => pageSweep(drawn(rows), undefined, Date.now())

describe('his pick, then a reload', () => {
  it.each(CARDS)('beside %s, the count holds the card exactly while its head says "Needs you"', async (_what, head, card) => {
    const thread = { id: ID, title: 'Basil', titled: true, state: 'needs', createdAt: at(90), updatedAt: at(10), needsAt: at(10), ...ASK, ...card }
    await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [thread] }))
    const before = await served()
    expect(headOf(before[0]!)).toBe('decide')
    expect(counted(before).count.needs).toEqual([ID])
    await store.fileThreadMessage(NODE, { text: 'Later', via: 'follow-up', threadId: ID, at: new Date().toISOString() } as never)
    const after = await served()
    expect(headOf(after[0]!)).toBe(head)
    const sweep = counted(after)
    expect(sweep.count.needs).toEqual(head === 'read' ? [ID] : [])
    expect(nextSweepCard(sweep, null), 'the next key stops there').toBe(head === 'read' ? ID : null)
  })
})
