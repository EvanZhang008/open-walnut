/**
 * By conversation, the next answer an agent writes to a question he asked stands in that question's item (2026-12-25:
 * written as the thread's summary, as every card line is, it came on top as an "Update" with no question of his, and his
 * question stayed days down with the older answer). The write and the read
 * are the store's own; what is drawn is the page's. Invented garden data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-time-written-answer'))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import * as store from '../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { status5Of, type Status5Thread } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { byConversation } from '../../web/src/components/org/thread-time-model'

const NOW = Date.now()
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ID = 'th-000000000001'
const ASKED = 'Why does the gate not shut?', FIRST = 'The latch is worn, a new one is ordered.', NEXT = 'The new latch is on and the gate shuts.'
const question = { id: 'tm-000000000001', at: at(240), text: ASKED, via: 'chat', readsNothing: true, req: 1, answer: { text: FIRST, at: at(200) },
  replies: [{ name: 'A1', n: 1, id: 'rp-000000000001', at: at(200), filedAt: at(200), kind: 'answer', from: 'summary', text: FIRST }] }
const STORED: Array<[string, string, object]> = [
  ['a thread with no summary', 'node-a', {}],
  ['a thread whose summary is the first answer', 'node-b', { reply: FIRST, replyAt: at(200) }],
  ['the same, written as a reply', 'node-c', { reply: FIRST, replyAt: at(200), replyIs: 'reply' }],
]

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
})

const drawn = async (node: string) => byConversation(
  (await store.readThreads(node)).threads.map((t) => ({ ...t, status5: status5Of(t as unknown as Status5Thread, Date.now()) })) as unknown as OrgThread[],
  new Set(), Date.now(), { everyAck: true, status: true, once: true, decision: (t) => ({ stored: t, decides: false }) })

describe('the next answer to a question with one he has not read', () => {
  it.each(STORED)('on %s: one item with his question and both, as new as the newest; read, it is one item still', async (_what, node, more) => {
    await fsp.writeFile(`${WALNUT_HOME}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [{ id: ID, title: 'Gate', titled: true, state: 'answered', createdAt: at(300), updatedAt: at(200), messages: [question], ...more }] }))
    const sent = new Date().toISOString()
    await store.patchThread(node, ID, { reply: NEXT, state: 'answered' }, 'agent')
    const [item, ...others] = await drawn(node)
    expect(others).toEqual([])
    expect(item!.b!.messages.map((m) => m.text)).toEqual([ASKED])
    expect([item!.b!.text, ...(item!.b!.more ?? []).map((r) => r.text)]).toEqual([FIRST, NEXT])
    expect(item!.read).toBe(false)
    expect(item!.at >= sent, 'as new as the answer that just came').toBe(true)
    await store.patchThread(node, ID, { ack_answers: [item!.b!.ack!, ...(item!.b!.also ?? [])] }, 'human')
    const after = await drawn(node)
    expect(after.map((c) => [c.id, c.read])).toEqual([[item!.id, true]])
  })
})
